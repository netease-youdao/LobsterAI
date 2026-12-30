package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteSyncRecoveryTest {
    private val device = RemoteDesktop("a", "Computer", null, null, "online", null,
        true, true, true, true, protocolVersion = 1, capabilities = setOf("session.create", "session.continue"))
    private val session = RemoteSessionSummary("s", "a", "Computer", "", "", "", "succeeded",
        runId = "r2", controlVersion = "5", runStatusVersion = "3", latestSeq = "18",
        runPresence = RemoteRunPresence.PRESENT)
    private val caps = RemoteControlCapabilities(true, 1024)
    private val version = RemoteReadViewVersion("18", "1", "2", "3")
    private val user = RemoteMessageItem("u2", "3", "1", "user", "same", false, runId = "r2")
    private val reply = RemoteMessageItem("a2", "4", "1", "assistant", "answer", false,
        blocks = listOf(RemoteContentBlock("text", "answer", null)), status = "complete",
        contentState = "complete", runId = "r2")
    private val head = RemoteMessagePage(listOf(user, reply), "older", session, snapshotSeq = "18")

    @Test fun sameNamedComputerLabelsRemainDistinctAfterReorderingAndOldSessionsCannotOverrideThem() {
        val second = device.copy(id = "b", name = "Computer.local")
        val denied = second.copy(id = "denied", hasReadAccess = false)
        val devices = listOf(second, denied, device)
        val firstName = RemoteDeviceSelection.label(device, devices)
        val secondName = RemoteDeviceSelection.label(second, devices)
        assertNotEquals(firstName.compactDrawerDeviceName(), secondName.compactDrawerDeviceName())
        assertEquals(secondName, RemoteDeviceSelection.label(second, devices.reversed()))
        val history = RemoteDeviceSelection.filterOptions(devices,
            listOf(session.copy(deviceName = "old"), session.copy(deviceId = denied.id))).toMap()
        assertEquals(mapOf(device.id to firstName, second.id to secondName), history)
        assertEquals(device.displayName, RemoteDeviceSelection.label(device, listOf(device, denied)))
    }

    @Test fun doNotRetargetADraftOrAnOldConversationToTheOtherComputer() {
        val other = device.copy(id = "b")
        for (items in listOf(listOf(other), listOf(device.copy(hasReadAccess = false), other),
            listOf(device.copy(blockReason = "DEVICE_RETIRED"), other),
            listOf(device.copy(connectionStatus = "unknown"), other))) {
            val selected = RemoteDeviceSelection.homeTarget("a", items, pinned = true)
            assertEquals("a", selected)
            assertNull(RemoteDeviceSelection.homeExecutionDevice(selected, items))
            assertEquals(other, RemoteDeviceSelection.homeExecutionDevice("b", items))
        }
        assertEquals("b", RemoteDeviceSelection.homeTarget(null, listOf(other), pinned = false))
        assertNotNull(RemoteSendPolicy.unavailableReason(session, other, caps, null))
        assertNull(RemoteSendPolicy.unavailableReason(session, device, caps, null))
        for (blocked in listOf(device.copy(grantActive = false), device.copy(hasReadAccess = false),
            device.copy(hasControlAccess = false), device.copy(blockReason = "DEVICE_RETIRED"))) {
            assertNotNull(RemoteSendPolicy.unavailableReason(session, blocked, caps, null))
        }
    }

    @Test fun unknownShortDisconnectAndStaleErrorsDoNotAssertOffline() {
        val offline = device.copy(connectionStatus = "offline")
        val unknown = device.copy(connectionStatus = "unknown")
        assertEquals("正在确认电脑连接状态", conversationLockedMessage(offline, true, confirming = true))
        assertEquals("设备离线，无法继续对话", conversationLockedMessage(offline, true))
        assertEquals("连接状态未知", conversationLockedMessage(unknown, true))
        assertEquals("连接状态未知", RemoteSendPolicy.unavailableReason(session, unknown, caps, null))
        assertNull(desktopReadNotice(unknown, 47001))
        assertNull(desktopReadNotice(device, 47001))
        assertTrue(shouldRecoverDesktopRead(unknown, device, 47001, true))
        assertEquals("电脑已移除", conversationLockedMessage(offline.copy(blockReason = "DEVICE_RETIRED"), true))
        assertEquals(DesktopTaskAvailability.READY,
            DesktopTaskAvailability.resolve(device.copy(syncStatus = "error"), true, false, false, true))
    }

    @Test fun terminalRunRejectsLateWaitingAndModelResponsesWithoutExcludingTheNextTurn() {
        val pager = RemoteHistoryPagination()
        assertTrue(pager.acceptHead(head, version))
        for (state in listOf("waiting_local", "waiting_approval", "running", "queued")) {
            for (statusVersion in listOf("2", "3")) {
                val old = session.copy(runStatus = state, runStatusVersion = statusVersion,
                    inputModel = RemoteInputModel("old", "1", "old", null))
                assertFalse(pager.acceptHead(head.copy(session = old), version))
                assertFalse(pager.acceptHead(head.copy(session = old.copy(controlVersion = "6"), historySeq = "19"),
                    version.copy(readSeq = "19")))
            }
        }
        assertFalse(pager.acceptHead(head.copy(session = session.copy(runId = "r1")), version))
        assertFalse(pager.acceptHead(head.copy(session = session.copy(deviceId = "b")), version))
        assertTrue(pager.acceptHead(head.copy(session = session.copy(runStatus = "queued", runId = "r3",
            controlVersion = "6", runStatusVersion = "1", latestSeq = "19"), historySeq = "19"),
            version.copy(readSeq = "19")))
    }

    @Test fun completedReplyBeatsADelayedThinkingStepButDoesNotHideAMissingAnswer() {
        val late = reply.copy(id = "engine", ordinal = "5", runId = null, status = "streaming",
            blocks = listOf(RemoteContentBlock("thinking", "engine", null)))
        val missing = listOf(user, late)
        assertTrue(RemoteDetailRefreshPolicy.needsFinalReply(session, missing))
        assertFalse(RemoteActivityPresentation.showsStreamingIndicator(late, session, user))
        val rows = listOf(user, reply, late)
        assertFalse(RemoteDetailRefreshPolicy.needsFinalReply(session, rows))
        assertNull(RemoteActivityPresentation.conversationStatusNotice(session, rows, emptyList(), emptyList()))
        assertNull(RemoteDetailRefreshPolicy.intervalMillis(session, rows))
        assertFalse(RemoteActivityPresentation.isActive(rows, session, user))
        assertTrue(RemoteSessionReadState.canMarkDisplayed(session, rows, "18", true, true, false))
        assertEquals(RemoteAgentActivityPhase.SUCCEEDED,
            remoteAgentActivitySnapshot(session, rows, emptyList(), null, false, false, false).phase)
        assertTrue(RemoteDetailRefreshPolicy.needsFinalReply(session, listOf(user, reply.copy(runId = "r1"))))
        assertTrue(RemoteDetailRefreshPolicy.needsFinalReply(session,
            listOf(user, reply.copy(blocks = listOf(RemoteContentBlock("text", " ", null))))))
    }

    @Test fun staleHistoryAndToolPagesCannotResurrectAReplacedBranchOrAdvanceTheCursor() {
        val pager = RemoteHistoryPagination()
        assertTrue(pager.acceptHead(head, version))
        pager.refresh(head, version, false, emptyList(), head.items.size, 1)
        val old = head.copy(historySeq = "17", items = listOf(reply.copy(id = "deleted")))
        assertFalse(pager.acceptsPage(old, version.copy(readSeq = "17")))
        assertFalse(pager.acceptsPage(old, version))
        assertFalse(pager.acceptsPage(head, version.copy(activeSnapshotVersion = "1")))
        assertFalse(pager.acceptsPage(head, version.copy(readerGeneration = "0")))
        assertEquals("older", pager.cursor)
        assertTrue(pager.acceptsPage(head, version))
        assertTrue(pager.acceptsPage(head.copy(historySeq = "19"), version.copy(readSeq = "19")))
        pager.resetBaseline()
        assertFalse(pager.acceptsPage(old, null))
        assertTrue(pager.acceptsPage(RemoteMessagePage(emptyList(), null), null))
    }

    @Test fun olderRunStatusCannotOverwriteThePersistentHeadDuringAControlRefresh() {
        fun body(id: String, version: String, status: String) = JSONObject().put("run",
            JSONObject().put("runId", id).put("statusVersion", version).put("status", status))
        val done = body("r2", "2", "succeeded").put("controlVersion", "6")
        assertTrue(RemoteCacheMigrationPolicy.regressesRun(done,
            body("r2", "1", "running").put("controlVersion", "7")))
        assertTrue(RemoteCacheMigrationPolicy.regressesRun(done, body("r2", "2", "queued")))
        assertFalse(RemoteCacheMigrationPolicy.regressesRun(done, done))
        assertFalse(RemoteCacheMigrationPolicy.regressesRun(done, body("r3", "1", "queued")))
        assertFalse(RemoteCacheMigrationPolicy.regressesRun(JSONObject(), done))
    }

    @Test fun repeatedPromptsAndReversedDeliveryKeepBothTurnsAndTheirOwnFiles() {
        fun answer(row: RemoteMessageItem, file: String) = row.copy(blocks = row.blocks +
            RemoteContentBlock("artifact", null, file, artifactId = file, availability = "ready"))
        val a1 = answer(reply.copy(id = "a1", ordinal = "2", runId = "r1"), "first.docx")
        val a2 = answer(reply, "second.pptx")
        val u1 = user.copy(id = "u1", ordinal = "1", runId = "r1")
        var messages = emptyList<RemoteMessageItem>()
        for (row in listOf(u1, a2, user, a1, a2, u1)) {
            messages = RemoteMessageMerge.readView(messages, RemoteMessagePage(listOf(row), null))
        }
        assertEquals(listOf(u1, a1, user, a2), messages)
        val replies = RemoteConversationTimeline.entries(messages, emptyList())
            .filterIsInstance<RemoteConversationEntry.Response>()
        assertEquals(listOf("first.docx", "second.pptx"),
            replies.map { RemoteConversationArtifacts.blocks(it.values).single().name })
    }

    @Test fun deletedAndUnauthorizedSessionsStayHiddenAcrossCachedAndReplayedLists() {
        val rows = listOf(session, session.copy(id = "other"), session.copy(id = "foreign", deviceId = "b"))
        assertEquals(listOf("other"), RemoteCatalogRows.visible(rows, setOf(session.id), listOf(device)).map { it.id })
        assertEquals(rows.drop(1), RemoteCatalogRows.visible(rows, setOf(session.id), null))
        assertTrue(RemoteCatalogRows.visible(rows, emptySet(), listOf(device.copy(hasReadAccess = false))).isEmpty())
        assertEquals(rows.take(2), RemoteCatalogRows.visible(rows, emptySet(), listOf(device)))
    }

    @Test fun brokenOrIncompleteAgentCatalogDoesNotProveRemovalOrPermitTasks() {
        val row = JSONObject().put("agentId", "custom").put("version", "1")
        fun parse(rows: JSONArray?) = RemoteCatalogRows.agents(JSONObject().put("syncStatus", "ready")
            .put("items", rows)) {
            RemoteAgentCatalogItem(it.getString("agentId"), "same", null, "owned", it.getString("version"),
                true, true, "workspace", null, null, null, null, null)
        }
        assertEquals("ready", parse(JSONArray().put(row)).syncStatus)
        assertNotEquals("ready", parse(null).syncStatus)
        for (bad in listOf(JSONObject().put("agentId", "broken"), JSONObject(), row, "not an agent")) {
            val partial = parse(JSONArray().put(bad).put(row))
            assertNotEquals("ready", partial.syncStatus)
            assertEquals("custom", partial.items.single().id)
            assertFalse(DrawerAgentPolicy.directory("a", partial, emptyMap(), emptyList(), true).single().canCreate)
        }
    }

    @Test fun anUnversionedStatusMustNotReopenACompletedRunInTheCache() {
        fun state(id: String, status: String) = JSONObject().put("run",
            JSONObject().put("runId", id).put("status", status))
        val done = state("one", "succeeded")
        done.getJSONObject("run").put("statusVersion", "7")
        assertTrue(RemoteCacheMigrationPolicy.regressesRun(done, state("one", "running")))
        assertTrue(RemoteCacheMigrationPolicy.regressesRun(done, state("one", "queued")))
        assertFalse(RemoteCacheMigrationPolicy.regressesRun(done, state("two", "running")))
        assertFalse(RemoteCacheMigrationPolicy.regressesRun(state("one", "running"), done))
    }

    @Test fun unknownReceiptStatesCannotReleaseAnUnconfirmedSend() {
        val pending = RemotePendingSend("p", "s", "draft", "{}", "accepted", "2", runId = "r")
        for (state in listOf("", "success", "completed", "submitting")) {
            assertEquals(pending, pending.updated(pending.receipt().copy(status = state, statusVersion = "3")))
        }
        assertEquals("applied", pending.updated(pending.receipt().copy(status = "applied", statusVersion = "3")).status)
    }

    @Test fun appliedReceiptWithRunIdOnlyNeedsProjectionReconciliation() {
        val pending = RemotePendingSend("id", "s", "draft", "{}")
        assertTrue(pending.needsReceipt)
        assertTrue(pending.copy(status = "accepted", runId = "r").needsReceipt)
        assertTrue(pending.copy(status = "applied").needsReceipt)
        assertTrue(pending.copy(status = "applied", runId = " ").needsReceipt)
        assertFalse(pending.copy(status = "applied", runId = "r").needsReceipt)
        val create = pending.copy(status = "applied", runId = "r", sessionId = "__new__")
        assertTrue(create.needsReceipt)
        assertFalse(create.copy(createdSessionId = "s").needsReceipt)
        assertFalse(pending.copy(status = "expired").needsReceipt)
        assertFalse(pending.copy(status = "rejected").needsReceipt)
    }

    @Test fun approvalThenVersionConflictAndThrottledFollowupUseOneCommandAndProtectNewDraft() {
        val pending = RemotePendingSend("followup", session.id, "same", "{}")
        val submitted = JSONObject().put("text", pending.text).put("submittedCommandId", pending.id)
        val conflict = RemoteInputConflict.from(session.copy(inputVersion = "4"))
        for (blocked in listOf("waiting_approval", "waiting_local", "running", "reconciling")) {
            assertNotNull(RemoteSendPolicy.unavailableReason(session.copy(runStatus = blocked), device, caps, null))
        }
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "4")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "5", controlVersion = "3")))
        assertFalse(conflict.resolvedBy(session.copy(inputVersion = "5", deviceId = "other")))
        val ready = session.copy(inputVersion = "5")
        assertTrue(conflict.resolvedBy(ready))
        assertNull(RemoteSendPolicy.unavailableReason(ready, device, caps, null))
        assertTrue(pending.ownsSubmittedDraft(submitted))

        var posts = 0
        var reads = 0
        val delays = mutableListOf<Long>()
        val result = RemoteCommandSubmissionPolicy.submitOnce(pending.id, session.id, {}, {},
            submit = { posts++; throw java.io.IOException("response lost") },
            lookup = { id ->
                assertEquals(pending.id, id)
                when (++reads) {
                    1 -> throw RemoteApiException(429, 47011, "busy", retryAfterMs = 1200)
                    2 -> throw RemoteApiException(404, 47016, "not projected")
                    else -> pending.receipt().copy(status = "applied", statusVersion = "4", runId = "r3")
                }
            }, sleep = { delays.add(it) })
        assertEquals(listOf(250L, 1200L, 750L), delays)
        assertEquals(1, posts)
        val recovered = pending.updated(result)
        val repeatedText = JSONObject().put("text", pending.text)
        val next = JSONObject().put("text", pending.text).put("submittedCommandId", "other")
        repeat(5) {
            assertFalse(recovered.ownsSubmittedDraft(repeatedText))
            assertFalse(recovered.ownsSubmittedDraft(next))
            assertFalse(recovered.needsReceipt)
            assertNotNull(RemoteSendPolicy.unavailableReason(ready, device, caps, recovered))
            assertEquals(recovered, recovered.updated(result.copy(status = "accepted", statusVersion = "1")))
        }
        assertNull(RemoteSendPolicy.unavailableReason(ready.copy(runId = "r3"), device, caps, recovered))
    }
}
