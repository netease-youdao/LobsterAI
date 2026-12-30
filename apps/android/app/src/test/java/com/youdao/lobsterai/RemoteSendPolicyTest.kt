package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteSendPolicyTest {
    private val capabilities = RemoteControlCapabilities(true, 16_384)
    private val device = RemoteDesktop(
        id = "desktop", name = "Mac", hostName = null, instanceLabel = null,
        connectionStatus = "online", blockReason = null, remoteEnabled = true,
        grantActive = true, hasReadAccess = true, hasControlAccess = true,
        protocolVersion = 1, capabilities = setOf("session.continue"),
    )
    private val session = RemoteSessionSummary(
        id = "session", deviceId = "desktop", deviceName = "Mac", title = "Title",
        preview = "", updatedAt = "", runStatus = "succeeded", controlVersion = "8",
    )
    private val input = RemoteInputCapabilities(
        schemaVersions = setOf(2), capabilities = setOf("input_attachments_v1"),
        createSupported = true, createAvailable = true, textInput = true,
        fileUpload = true, modelSelection = true, maxTextBytes = 16_384,
        maxAttachments = 10, models = emptyList(),
    )

    @Test fun inputV2RemainsEnabledOnNewerProjectionVersions() {
        assertEquals(true, RemoteSendPolicy.usesCreateInputV2(
            capabilities.copy(projectionVersion = 2), input))
        assertEquals(true, RemoteSendPolicy.usesCreateInputV2(
            capabilities.copy(projectionVersion = 4), input))
        assertEquals(false, RemoteSendPolicy.usesCreateInputV2(
            capabilities.copy(projectionVersion = 1), input))
        assertEquals(false, RemoteSendPolicy.usesCreateInputV2(
            capabilities.copy(projectionVersion = 4), input.copy(createAvailable = false)))
    }

    @Test fun messageInputV2RequiresAvailableSendPurpose() {
        val sendInput = input.copy(sendSupported = true, sendAvailable = true)
        assertEquals(true, RemoteSendPolicy.supportsMessageInputV2(
            capabilities.copy(projectionVersion = 4), sendInput.copy(sendAvailable = false)))
        assertEquals(true, RemoteSendPolicy.usesMessageInputV2(
            capabilities.copy(projectionVersion = 4), sendInput))
        assertEquals(false, RemoteSendPolicy.usesMessageInputV2(
            capabilities.copy(projectionVersion = 1), sendInput))
        assertEquals(false, RemoteSendPolicy.usesMessageInputV2(
            capabilities.copy(projectionVersion = 4), sendInput.copy(sendAvailable = false)))
    }

    @Test fun eligibleOnlyWhenControlAndTerminalRunAreReady() {
        assertNull(RemoteSendPolicy.unavailableReason(session, device, capabilities, null))
        assertEquals("当前任务执行中，可先输入下一步", RemoteSendPolicy.unavailableReason(
            session.copy(runStatus = "running"), device, capabilities, null))
        assertEquals("电脑离线，草稿会保留", RemoteSendPolicy.unavailableReason(
            session, device.copy(connectionStatus = "offline"), capabilities, null))
        assertEquals("会话控制状态尚未同步", RemoteSendPolicy.unavailableReason(
            session.copy(controlVersion = null), device, capabilities, null))
        assertEquals("当前会话暂不可控制", RemoteSendPolicy.unavailableReason(
            session, device.copy(hasControlAccess = false), capabilities, null))
    }

    @Test fun unresolvedCommandBlocksAnotherSend() {
        val pending = RemotePendingSend("id", "session", "hello", "{}", "accepted", "1")
        assertEquals("上一条消息仍在确认中", RemoteSendPolicy.unavailableReason(
            session, device, capabilities, pending))
        assertNull(RemoteSendPolicy.unavailableReason(
            session, device, capabilities, pending.copy(status = "rejected")))
    }

    @Test fun firstTurnStopUsesCreationReceiptUntilRunIsProjected() {
        val waiting = session.copy(runStatus = null, runId = null)
        assertNull(RemoteRunControlResolver.currentRun(waiting, null))
        assertEquals(RemoteControllableRun("first", "queued"),
            RemoteRunControlResolver.currentRun(waiting, null, createRunId = "first"))
        assertEquals(RemoteControllableRun("first", "cancelling"),
            RemoteRunControlResolver.currentRun(waiting.copy(runId = "first", runStatus = "cancelling"), null, "first"))
        assertNull(RemoteRunControlResolver.currentRun(waiting.copy(runId = "first", runStatus = "cancelled"), null, "first"))
    }

    @Test fun runControlUsesAppliedReceiptUntilProjectionCatchesUp() {
        val pending = RemotePendingSend(
            "id", "session", "continue", "{}", status = "applied", statusVersion = "3",
            runId = "new-run",
        )
        assertEquals(RemoteControllableRun("new-run", "queued"), RemoteRunControlResolver.currentRun(
            session.copy(runId = "old-run", runStatus = "succeeded"), pending))
        assertNull(RemoteRunControlResolver.currentRun(
            session.copy(runId = "new-run", runStatus = "succeeded"), pending))
        assertEquals(RemoteControllableRun("new-run", "running"), RemoteRunControlResolver.currentRun(
            session.copy(runId = "new-run", runStatus = "running"), pending))
    }

    @Test fun pendingCommandIsRetainedWhileRunProjectionIsOlder() {
        val pending = RemotePendingSend(
            "command", "session", "continue", "{}", status = "applied", statusVersion = "3",
            runId = "new-run",
        )
        val oldMessage = message("old", "10", "old-run")
        val commandMessage = message("new", "20", "new-run", "command")
        assertEquals(true, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, commandMessage, session.copy(runId = "old-run"), listOf(oldMessage, commandMessage)))
        assertEquals(false, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, commandMessage, session.copy(runId = "new-run"), listOf(oldMessage, commandMessage)))
    }

    @Test fun oldStatusCannotReplaceTerminalResult() {
        val pending = RemotePendingSend("id", "session", "hello", "{}", "applied", "3")
        assertEquals(pending, pending.updated(RemoteCommandResult("id", "received", "2", null, "session")))
        assertEquals(pending, pending.updated(RemoteCommandResult("id", "received", "3", null, "session")))
    }

    @Test fun commandReceiptPersistsRunIdentity() {
        val pending = RemotePendingSend("id", "session", "hello", "{}")
        val updated = pending.updated(RemoteCommandResult(
            "id", "accepted", "1", null, "session", runId = "run-2",
            acceptedAt = "2026-09-17T00:00:00Z",
        ))
        assertEquals("run-2", updated.runId)
        assertEquals("2026-09-17T00:00:00Z", updated.acceptedAt)
    }

    private fun message(id: String, ordinal: String, runId: String, commandId: String? = null) =
        RemoteMessageItem(
            id = id, ordinal = ordinal, revision = "1", role = "user", body = "",
            isReference = false, runId = runId, commandId = commandId,
        )

    @Test fun appliedWithoutProjectionCannotRetireOnReferenceOrPriorRun() {
        val pending = RemotePendingSend("c", "session", "continue", "{}", status = "applied", statusVersion = "3")
        val old = message("old", "9", "r1")
        val current = message("new", "10", "r2", "c")
        val rows = listOf(old, current)
        assertEquals(true, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, current, session.copy(runId = "r1"), rows))
        assertEquals(true, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, current.copy(isReference = true), session.copy(runId = "r2"), rows))
        assertEquals(true, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, current.copy(runId = null), session.copy(runId = "r1"), rows))
        assertEquals(false, RemoteRunControlResolver.commandRunIsNewerThanProjection(
            pending, current, session.copy(runId = "r2"), rows))
        assertEquals("上一条消息仍在确认中", RemoteSendPolicy.unavailableReason(session, device, capabilities, pending))
        assertEquals("上一条消息仍在确认中", RemoteSendPolicy.unavailableReason(session.copy(runId = "r1"),
            device, capabilities, pending.copy(runId = "r2")))
    }

    @Test fun waitingReasonsDifferAndTimeoutIsTerminal() {
        for ((status, reason) in mapOf("waiting_approval" to "任务正在等待确认", "waiting_local" to "等待电脑确认",
            "reconciling" to "正在核对任务状态，请稍候。")) {
            assertEquals(reason, RemoteSendPolicy.unavailableReason(session, device, capabilities, null, status))
        }
        val terminal = session.copy(runId = "r", runStatus = "timed_out")
        assertNull(RemoteRunControlResolver.currentRun(terminal, null))
        assertNull(RemoteSendPolicy.unavailableReason(terminal, device, capabilities, null))
    }
}
