package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteActivityPresentationTest {
    @Test fun thinkingPreviewStripsSignaturesAndFormatsSettledOrStreamingContent() {
        val body = RemoteActivityPresentation.thinkingBody("<signature>hidden</signature>\r\n## **Summary**   text\nnext")
        assertEquals("Summary text", RemoteActivityPresentation.thinkingSummary(body))
        assertEquals("## **Summary** text next", RemoteActivityPresentation.thinkingTail(body))
        assertEquals("", RemoteActivityPresentation.thinkingBody("<signature>incomplete"))
        val emoji = "🐚".repeat(220)
        assertEquals("…" + emoji, RemoteActivityPresentation.thinkingTail("a" + emoji))
    }

    @Test fun initialProjectionWaitUsesExistingGracePeriodAndClearsOnRecovery() {
        for (seconds in listOf(0L, 4L, 19L, 30L, 89L)) {
            assertNull(RemoteActivityPresentation.projectionWaitingMessage(true, true, seconds))
        }
        for (seconds in listOf(90L, 120L)) {
            assertEquals("任务状态暂未更新，请稍后查看。",
                RemoteActivityPresentation.projectionWaitingMessage(true, true, seconds))
            assertNull(RemoteActivityPresentation.projectionWaitingMessage(false, true, seconds))
            assertNull(RemoteActivityPresentation.projectionWaitingMessage(true, false, seconds))
        }
    }

    @Test fun projectionWaitDoesNotMaskConnectivityFailure() {
        for ((network, offline, expected) in listOf(
            Triple(false, false, "连接中断，任务状态暂未更新。"),
            Triple(false, true, "连接中断，任务状态暂未更新。"),
            Triple(true, true, "电脑离线"))) {
            val message = RemoteActivityPresentation.projectionWaitingMessage(true, network, 120, offline)
                ?: RemoteActivityPresentation.interruptionMessage(network, false, "running", 120,
                    desktopOffline = offline)
            assertEquals(expected, message)
        }
    }

    @Test fun emptyStartupFailureUsesSummaryAndDoesNotDuplicateMessages() {
        val failed = session(null, "idle").copy(runStatus = null, localStatus = "error", runPresence = RemoteRunPresence.EXPLICIT_NULL)
        assertTrue(RemoteActivityPresentation.hasStartupFailure(failed))
        assertEquals(RemoteRunFailureNotice("执行失败", "尚未获取错误详情，请在电脑查看。"),
            RemoteActivityPresentation.runFailureNotice(failed, emptyList()))
        assertNull(RemoteActivityPresentation.runFailureNotice(failed, listOf(message(listOf(block("error", "启动失败"))))))
        for (status in listOf(null, "idle", "running", "syncing", "completed")) {
            val healthy = failed.copy(localStatus = status)
            assertFalse(RemoteActivityPresentation.hasStartupFailure(healthy))
            assertNull(RemoteActivityPresentation.runFailureNotice(healthy, emptyList()))
        }
        // A real run retains its own status and notice; the summary must not override it.
        assertFalse(RemoteActivityPresentation.hasStartupFailure(failed.copy(runId = "r1", runStatus = "running")))
        assertNull(RemoteActivityPresentation.runFailureNotice(failed.copy(runId = "r1", runStatus = "running"), emptyList()))
    }

    @Test fun intermediateNoticeFoldsWithWorkBeforeFinalAnswer() {
        val blocks = responseBlocks("tool_input", "tool_output", "notice", "tool_input", "tool_output", "markdown")
        val process = RemoteActivityPresentation.activityBlocks(blocks)
        assertEquals(blocks.take(5), process)
        assertEquals(listOf(blocks.last()), blocks.filterNot { it in process })
        assertTrue(RemoteActivityPresentation.rows(process).contains(blocks[2]))
    }

    @Test fun trailingAndStandaloneNoticesStayVisibleLikeDesktop() {
        val blocks = responseBlocks("tool_input", "tool_output", "notice", "markdown", "notice")
        assertEquals(blocks.take(2), RemoteActivityPresentation.activityBlocks(blocks))
        assertTrue(RemoteActivityPresentation.activityBlocks(responseBlocks("notice")).isEmpty())
    }

    @Test fun intermediateErrorsRemainVisibleDuringFurtherWork() {
        val blocks = responseBlocks("thinking", "error", "notice", "tool_input", "markdown")
        assertEquals(listOf(blocks[0], blocks[2], blocks[3]), RemoteActivityPresentation.activityBlocks(blocks))
    }

    @Test fun noticeMovesIntoProcessWhenLaterWorkArrives() {
        val blocks = responseBlocks("tool_output", "notice", "tool_input")
        assertEquals(blocks.take(1), RemoteActivityPresentation.activityBlocks(blocks.take(2)))
        assertEquals(blocks, RemoteActivityPresentation.activityBlocks(blocks))
    }

    private fun responseBlocks(vararg types: String) = types.mapIndexed { index, type ->
        RemoteResponseBlock("message-$index", block(type,
            if (type == "notice") "本次生成超时，积分已退回。" else type, id = "block-$index"))
    }

    @Test fun failureNoticeOnlyCoversFailedAndInterruptedRuns() {
        for (status in listOf("queued", "running", "succeeded", "cancelled", "reconciling")) {
            assertEquals(null, RemoteActivityPresentation.runFailureNotice(session("r1", status), emptyList()))
        }
        assertEquals(RemoteRunFailureNotice("执行失败", "尚未获取错误详情，请在电脑查看。", terminalRunId = "r1"),
            RemoteActivityPresentation.runFailureNotice(session("r1", "failed"), emptyList()))
        assertEquals(RemoteRunFailureNotice("已中断", null, terminalRunId = "r1"),
            RemoteActivityPresentation.runFailureNotice(session("r1", "interrupted"), emptyList()))
        assertEquals("电脑端执行失败", RemoteActivityPresentation.runFailureNotice(
            session("r1", "failed").copy(runErrorMessage = "  电脑端执行失败  "), emptyList())?.detail)
        assertEquals("尚未获取错误详情，请在电脑查看。", RemoteActivityPresentation.runFailureNotice(
            session("r1", "failed").copy(runErrorMessage = " \n "), emptyList())?.detail)
    }

    @Test fun createDeliveryTracksReceiptUntilMatchingProjection() {
        val awaiting = session(null, "idle").copy(runStatus = null)
        fun label(status: String, run: RemoteSessionSummary = awaiting, expected: String? = null) =
            RemoteActivityPresentation.createDeliveryLabel("create", status, expected, run, emptyList())
        assertEquals("已提交，等待电脑接收", label("accepted"))
        assertEquals("电脑已接收，正在同步进度", label("received"))
        assertEquals("电脑已接收，正在同步进度", label("applied", session("old", "running"), "new"))
        assertEquals("正在核对任务状态", label("reconciling"))
        assertNull(label("applied", session("new", "running")))
        assertNull(label("rejected"))
    }

    @Test fun failureNoticeDeduplicatesOnlyVisibleSameRunErrors() {
        val failed = session("r1", "failed")
        val error = message(listOf(block("error", "出错了")), runId = "r1")
        assertEquals(null, RemoteActivityPresentation.runFailureNotice(failed, listOf(error)))
        for (item in listOf(error.copy(runId = "older"), error.copy(runId = null),
            error.copy(role = "user"), error.copy(isReference = true),
            error.copy(contentState = "desktop_only"), message(listOf(block("text", "普通回复"))))) {
            assertTrue(RemoteActivityPresentation.runFailureNotice(failed, listOf(item)) != null)
        }
        assertTrue(RemoteActivityPresentation.runFailureNotice(failed.copy(runId = null), listOf(error)) != null)
    }

    @Test fun syncInterruptionIsNotAnExecutionFailure() {
        assertEquals("连接中断，任务状态暂未更新。",
            RemoteActivityPresentation.interruptionMessage(false, true, "running", 100))
        assertEquals("消息同步中断，任务状态暂未更新。",
            RemoteActivityPresentation.interruptionMessage(true, true, "running", 90))
        for (seconds in listOf(0L, 89L)) {
            assertNull(RemoteActivityPresentation.interruptionMessage(true, false, "reconciling", seconds))
        }
        assertEquals("任务状态暂未更新，请稍后查看。",
            RemoteActivityPresentation.interruptionMessage(true, false, "reconciling", 90))
    }

    @Test fun desktopOfflineImmediatelySuppressesActivityBeforeTheQuietDeadline() {
        for (status in listOf(null, "queued", "starting", "running", "reconciling")) {
            for (seconds in listOf(0L, 89L, 90L, 3600L)) {
                assertEquals("status=$status seconds=$seconds", "电脑离线",
                    RemoteActivityPresentation.interruptionMessage(true, false, status, seconds,
                        desktopOffline = true))
            }
        }
        assertEquals("电脑离线", RemoteActivityPresentation.interruptionMessage(true, false, null, 0,
            isCreatingSession = true, desktopOffline = true))
        assertEquals("连接中断，任务状态暂未更新。",
            RemoteActivityPresentation.interruptionMessage(false, false, "running", 0, desktopOffline = true))
    }

    @Test fun reconnectRestoresTheSameRunWithoutInventingCompletionOrResending() {
        val running = session("r1", "running")
        for (seconds in listOf(0L, 90L, 3600L)) {
            assertEquals("电脑离线", RemoteActivityPresentation.interruptionMessage(true, false,
                running.runStatus, seconds, desktopOffline = true))
            assertNull(RemoteActivityPresentation.interruptionMessage(true, false,
                running.runStatus, seconds, desktopOffline = false))
        }
        assertEquals("running", running.runStatus)
        assertTrue(RemoteActivityPresentation.awaitsUpdate(false, running.runStatus, false))
        // A real terminal receipt still clears the placeholder through the existing policy.
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted")) {
            assertFalse(RemoteActivityPresentation.awaitsUpdate(false, status, true))
        }
        assertEquals("任务状态暂未更新，请稍后查看。",
            RemoteActivityPresentation.interruptionMessage(true, false, "reconciling", 90,
                desktopOffline = false))
    }

    @Test fun pendingContinuationWaitsForNewRunDespitePreviousCompletion() {
        assertTrue(RemoteActivityPresentation.awaitsUpdate(true, "succeeded", false))
        assertFalse(RemoteActivityPresentation.awaitsUpdate(false, "succeeded", true))
        assertTrue(RemoteActivityPresentation.awaitsUpdate(false, "running", false))
    }

    @Test fun initialSyncIsNotAnInterruption() {
        assertEquals(null,
            RemoteActivityPresentation.interruptionMessage(true, false, null, 0))
        assertEquals(null, RemoteActivityPresentation.interruptionMessage(true, false, null, 0))
    }

    @Test fun creationAndTransientFailuresDoNotFlashWarnings() {
        assertEquals(null, RemoteActivityPresentation.interruptionMessage(true, true, null, 200, isCreatingSession = true))
        assertEquals(null, RemoteActivityPresentation.interruptionMessage(true, true, "running", 89))
        assertEquals("消息同步中断，任务状态暂未更新。",
            RemoteActivityPresentation.interruptionMessage(true, true, "running", 90))
        assertNull(RemoteActivityPresentation.interruptionMessage(true, false, "running", 90))
    }

    @Test fun healthyActivityDoesNotWarnDuringLongThinkingOrToolExecution() {
        for (status in listOf(null, "starting", "queued", "running")) {
            for (seconds in listOf(0L, 89L, 90L, 266L, 600L, 3600L)) {
                assertNull("status=$status, seconds=$seconds",
                    RemoteActivityPresentation.interruptionMessage(true, false, status, seconds))
            }
        }
    }

    @Test fun syncRecoveryRestoresActivityWithoutNewProgress() {
        assertEquals("消息同步中断，任务状态暂未更新。",
            RemoteActivityPresentation.interruptionMessage(true, true, "running", 266))
        assertNull(RemoteActivityPresentation.interruptionMessage(true, false, "running", 266))
        assertNull(RemoteActivityPresentation.interruptionMessage(true, true, "running", 0))
    }

    @Test fun longQuietActivityStillReportsRealConnectionAndReconciliationProblems() {
        for (seconds in listOf(0L, 89L, 90L, 3600L)) {
            assertEquals("连接中断，任务状态暂未更新。",
                RemoteActivityPresentation.interruptionMessage(false, false, "running", seconds))
        }
        for (seconds in listOf(90L, 3600L)) {
            assertEquals("消息同步中断，任务状态暂未更新。",
                RemoteActivityPresentation.interruptionMessage(true, true, "running", seconds))
            assertEquals("任务状态暂未更新，请稍后查看。",
                RemoteActivityPresentation.interruptionMessage(true, false, "reconciling", seconds))
        }
    }

    @Test fun quietActivityEndsWhenTerminalStateArrivesEvenWithStreamingMessage() {
        val streaming = message(emptyList(), "streaming", "r1")
        assertNull(RemoteActivityPresentation.interruptionMessage(true, false, "running", 3600))
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted")) {
            assertFalse(RemoteActivityPresentation.awaitsUpdate(false, status, true))
            assertFalse(RemoteActivityPresentation.showsStreamingIndicator(streaming, session("r1", status)))
            assertFalse(RemoteActivityPresentation.isActive(listOf(streaming), session("r1", status)))
        }
    }

    @Test fun terminalRunOverridesItsStaleStreamingFragment() {
        val streaming = message(emptyList(), "streaming", "r1")
        assertTrue(RemoteActivityPresentation.shouldStreamReply(streaming, session("r1", "running")))
        assertFalse(RemoteActivityPresentation.shouldStreamReply(streaming, session("other", "running")))
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted", "timed_out")) {
            assertFalse(RemoteActivityPresentation.shouldStreamReply(streaming, session("r1", status)))
            assertFalse(RemoteActivityPresentation.isActive(listOf(streaming), session("r1", status)))
            assertFalse(RemoteActivityPresentation.showsStreamingIndicator(streaming, session("r1", status)))
        }
        assertTrue(RemoteActivityPresentation.showsStreamingIndicator(streaming, session("other", "succeeded")))
    }

    @Test fun interruptionMessagesAreLocalized() {
        assertEquals("Waiting for Computer", L10n.source("等待电脑确认", AppLanguage.ENGLISH))
        assertEquals("Task status has not been updated yet. Please check again shortly.",
            L10n.source("任务状态暂未更新，请稍后查看。", AppLanguage.ENGLISH))
        assertEquals("Submitted", L10n.source("已提交", AppLanguage.ENGLISH))
        assertEquals("This task is still in progress.", L10n.source("当前任务尚未结束", AppLanguage.ENGLISH))
        assertEquals("Connection interrupted. Task status has not been updated.",
            L10n.source("连接中断，任务状态暂未更新。", AppLanguage.ENGLISH))
        assertEquals("No new task progress received. Waiting for a status update.",
            L10n.source("暂未收到新的任务进展，等待状态更新。", AppLanguage.ENGLISH))
    }

    @Test
    fun summarizesToolsAndShowsCurrentAction() {
        val thinking = block("thinking", id = "think")
        val read = block("tool_input", "{\"file_path\":\"/tmp/notes.md\"}", "read", "read_file")
        val tool = tool("read", "running")
        val message = message(listOf(thinking, read), status = "streaming")
        assertEquals("读取了 1 个文件", RemoteActivityPresentation.summary(listOf(thinking, read), listOf(tool)))
        assertEquals("正在读取 notes.md", RemoteActivityPresentation.header(
            listOf(thinking, read), listOf(message), listOf(tool), true, "读取了 1 个文件"))
    }

    @Test
    fun formatsRunDurationLikeIos() {
        assertEquals("耗时 59秒", RemoteActivityPresentation.formatDuration(0, 59_999))
        assertEquals("耗时 1分钟", RemoteActivityPresentation.formatDuration(0, 60_000))
        assertEquals("耗时 1分5秒", RemoteActivityPresentation.formatDuration(0, 65_999))
        assertEquals(null, RemoteActivityPresentation.formatDuration(2, 1))
    }

    @Test
    fun durationIncludesTheUserOfEachTurn() {
        val firstUser = timedMessage("1", 0, "user")
        val thinking = timedMessage("2", 12)
        val firstEnd = timedMessage("3", 34)
        val secondUser = timedMessage("4", 100, "user")
        val secondEnd = timedMessage("5", 150)
        val history = listOf(firstUser, thinking, firstEnd, secondUser, secondEnd)
        assertEquals("耗时 34秒", RemoteActivityPresentation.duration(
            listOf(thinking, firstEnd), emptyList(), history))
        assertEquals("耗时 50秒", RemoteActivityPresentation.duration(
            listOf(secondEnd), emptyList(), history))
        assertEquals(java.time.Instant.parse(firstUser.createdAt).toEpochMilli(),
            RemoteActivityPresentation.startMillis(listOf(thinking, firstEnd), emptyList(), history))
        assertEquals(java.time.Instant.parse(secondUser.createdAt).toEpochMilli(),
            RemoteActivityPresentation.startMillis(listOf(secondEnd), emptyList(), history))
    }

    @Test
    fun durationUsesOnlyRelatedToolMessageTimestamps() {
        val user = timedMessage("1", 0, "user")
        val reply = timedMessage("2", 10).copy(blocks = listOf(block("tool_input", id = "call")))
        val related = tool("call", "succeeded").copy(
            startedAt = "2026-09-17T00:00:05Z", finishedAt = "2026-09-17T00:00:34Z")
        val unrelated = tool("other", "succeeded").copy(
            startedAt = "2026-09-16T00:00:00Z", finishedAt = "2026-09-18T00:00:00Z")
        assertEquals("耗时 34秒", RemoteActivityPresentation.duration(
            listOf(reply), listOf(related, unrelated), listOf(user, reply)))
    }

    @Test
    fun durationSupportsPartialHistoryAndInvalidTimestamps() {
        val start = timedMessage("1", 12)
        val end = timedMessage("2", 34)
        assertEquals("耗时 22秒", RemoteActivityPresentation.duration(
            listOf(start, end), emptyList(), listOf(start, end)))
        assertEquals(null, RemoteActivityPresentation.duration(emptyList(), emptyList(), emptyList()))
        assertEquals(null, RemoteActivityPresentation.startMillis(emptyList(), emptyList(), emptyList()))
        val invalid = start.copy(createdAt = "invalid")
        assertEquals(null, RemoteActivityPresentation.duration(listOf(invalid), emptyList(), listOf(invalid)))
        assertEquals("耗时 21秒", RemoteActivityPresentation.duration(
            listOf(start.copy(createdAt = "2026-09-17T00:00:12.500Z"), end), emptyList(), emptyList()))
    }

    @Test
    fun durationSelectsPrecedingUserByDisplayOrdinalRatherThanListOrder() {
        val user = timedMessage("99", 0, "user").copy(displayOrdinal = "0008")
        val reply = timedMessage("1", 34).copy(displayOrdinal = "10")
        val laterUser = timedMessage("2", 100, "user").copy(displayOrdinal = "11")
        assertEquals("耗时 34秒", RemoteActivityPresentation.duration(
            listOf(reply), emptyList(), listOf(laterUser, reply, user)))
    }

    private fun timedMessage(ordinal: String, seconds: Long, role: String = "assistant") =
        message(emptyList()).copy(id = "m$ordinal", ordinal = ordinal, role = role,
            createdAt = java.time.Instant.parse("2026-09-17T00:00:00Z").plusSeconds(seconds).toString())

    @Test
    fun activeStateUsesStreamingOrMatchingRunOnly() {
        val running = session(runId = "r1", status = "running")
        assertTrue(RemoteActivityPresentation.isActive(listOf(message(emptyList(), "streaming")), running))
        assertTrue(RemoteActivityPresentation.isActive(listOf(message(emptyList(), runId = "r1")), running))
        assertFalse(RemoteActivityPresentation.isActive(listOf(message(emptyList(), runId = "other")), running))
        assertFalse(RemoteActivityPresentation.isActive(listOf(message(emptyList(), runId = "r1")),
            session(runId = "r1", status = "succeeded")))
    }

    @Test
    fun pairedToolOutputIsNotRenderedTwice() {
        val input = RemoteResponseBlock("m1", block("tool_input", id = "call"))
        val output = RemoteResponseBlock("m2", block("tool_output", id = "call"))
        assertEquals(listOf(input), RemoteActivityPresentation.rows(listOf(input, output)))
    }

    @Test fun historicalStreamingDoesNotRestartWhenConversationReopens() {
        val old = message(emptyList(), "streaming", "old").copy(ordinal = "8")
        val user = message(emptyList(), runId = "new").copy(id = "user", role = "user", ordinal = "10")
        val reply = message(emptyList(), "streaming", "new").copy(id = "new", ordinal = "11")
        val latest = RemoteActivityPresentation.latestUserMessage(listOf(old, reply, user))
        assertEquals("user", latest?.id)
        for (run in listOf(session("old", "running"), session("new", "running"), session("new", "cancelled"))) {
            assertFalse(RemoteActivityPresentation.isActive(listOf(old), run, latest))
            assertFalse(RemoteActivityPresentation.showsStreamingIndicator(old, run, latest))
        }
        assertTrue(RemoteActivityPresentation.isActive(listOf(reply), session("old", "running"), latest))
        assertTrue(RemoteActivityPresentation.isActive(listOf(reply), session("new", "running"), latest))
        assertFalse(RemoteActivityPresentation.isActive(listOf(reply), session("new", "cancelled"), latest))
        assertFalse(RemoteActivityPresentation.isActive(listOf(old.copy(runId = null)), session("new", "running"), latest))
    }

    @Test fun terminalRunWithoutAssistantReplyClearsOnlyMatchingPlaceholder() {
        val user = message(emptyList(), runId = "stopped").copy(role = "user", commandId = "send")
        for (status in listOf("cancelled", "succeeded", "failed", "interrupted")) {
            val run = session("stopped", status)
            assertTrue(RemoteActivityPresentation.hasTerminalRun("send", null, run, listOf(user)))
            assertTrue(RemoteActivityPresentation.hasTerminalRun("send", "stopped", run, emptyList()))
            assertFalse(RemoteActivityPresentation.hasTerminalRun("next", null, run, listOf(user)))
            assertFalse(RemoteActivityPresentation.hasTerminalRun("next", "new", run, listOf(user)))
            assertFalse(RemoteActivityPresentation.hasTerminalRun(null, null, run, listOf(user)))
        }
    }

    @Test fun bodyStatusFallbacksCoverStoppedWaitingAndUnknown() {
        for ((state, title) in mapOf("cancelled" to "本次任务已停止", "waiting_approval" to "任务正在等待确认",
            "waiting_local" to "任务正在等待确认", "future" to "暂时无法确认任务状态")) {
            val notice = RemoteActivityPresentation.conversationStatusNotice(session("r1", state), emptyList(), emptyList(), emptyList())
            assertEquals(title, notice?.title)
            assertEquals(state != "future", notice?.informational)
            assertNull(RemoteActivityPresentation.conversationStatusNotice(session("r1", state), emptyList(), emptyList(), emptyList(), awaitingNewRun = true))
        }
        val succeeded = session("r1", "succeeded")
        for (rows in listOf(emptyList(), listOf(message(emptyList(), "streaming")),
            listOf(message(listOf(RemoteContentBlock("thinking", "plan", null)))))) {
            assertEquals("执行已结束，正在取回结果", RemoteActivityPresentation.conversationStatusNotice(
                succeeded, rows, emptyList(), emptyList())?.title)
        }
        val answer = message(listOf(RemoteContentBlock("markdown", "done", null)))
        assertNull(RemoteActivityPresentation.conversationStatusNotice(succeeded, listOf(answer), emptyList(), emptyList()))
        assertFalse(RemoteDetailRefreshPolicy.needsFinalReply(succeeded,
            listOf(answer.copy(contentState = "desktop_only", blocks = emptyList()))))
        assertTrue(RemoteDetailRefreshPolicy.terminalDelays.sum() > 120_000)
        for (state in listOf("starting", "running", "cancelling", "reconciling")) {
            assertNull(RemoteActivityPresentation.conversationStatusNotice(session("r1", state), emptyList(), emptyList(), emptyList()))
        }
        val historical = session(null, "idle").copy(runStatus = null, runPresence = RemoteRunPresence.EXPLICIT_NULL, localStatus = "running")
        assertNotNull(RemoteActivityPresentation.conversationStatusNotice(historical, emptyList(), emptyList(), emptyList()))
        assertNull(RemoteActivityPresentation.conversationStatusNotice(historical, emptyList(), emptyList(), emptyList(), hasInterruptionNotice = true))
        assertNull(RemoteActivityPresentation.conversationStatusNotice(historical.copy(runPresence = RemoteRunPresence.MISSING), emptyList(), emptyList(), emptyList()))
    }

    @Test fun liveActivityCoexistsOnlyWithWaitingNotices() {
        for (state in listOf("running", "waiting_local", "waiting_approval", "future", "failed", "cancelled", "reconciling")) {
            val run = session("r1", state)
            val notice = RemoteActivityPresentation.conversationStatusNotice(run, emptyList(), emptyList(), emptyList())
            assertEquals(state in setOf("running", "waiting_local", "waiting_approval"),
                RemoteActivityPresentation.allowsLiveActivity(run, notice, interrupted = false))
            assertFalse(RemoteActivityPresentation.allowsLiveActivity(run, notice, interrupted = true))
        }
    }

    @Test fun bodyStatusDeduplicatesOnlyCurrentVisibleErrorsAndActions() {
        val approval = RemoteApproval("a", "r1", "1", "审批", "详情", "digest", false, true, null, "pending", null)
        val waiting = session("r1", "waiting_approval")
        assertNull(RemoteActivityPresentation.conversationStatusNotice(waiting, emptyList(), listOf(approval), emptyList()))
        for (other in listOf(approval.copy(runId = "old"), approval.copy(status = "approved"))) {
            assertNotNull(RemoteActivityPresentation.conversationStatusNotice(waiting, emptyList(), listOf(other), emptyList()))
        }
        val question = RemoteQuestion("q", "r1", "1", "digest", "问题", "pending", "2099-01-01T00:00:00Z",
            false, true, true, emptyList(), RemoteQuestionResolution("idle", null, null, null))
        assertNull(RemoteActivityPresentation.conversationStatusNotice(waiting, emptyList(), emptyList(), listOf(question)))
        val error = message(listOf(block("error", "错误详情")), runId = "r1")
        for (state in listOf("failed", "interrupted", "cancelled", "future")) {
            assertNull(RemoteActivityPresentation.conversationStatusNotice(session("r1", state), listOf(error), emptyList(), emptyList()))
            assertNotNull(RemoteActivityPresentation.conversationStatusNotice(session("r1", state), listOf(error.copy(runId = "old")), emptyList(), emptyList()))
        }
    }

    @Test fun pendingReceiptDoesNotSuppressItsOwnRunBeforeCompletion() {
        val current = session("r1", "waiting_approval")
        assertFalse(RemoteActivityPresentation.inputAwaitsRunProjection("send", "r1", current, emptyList()))
        assertTrue(RemoteActivityPresentation.inputAwaitsRunProjection("send", "new", current, emptyList()))
        assertTrue(RemoteActivityPresentation.inputAwaitsRunProjection("send", null, current, emptyList()))
        val user = message(emptyList(), runId = "r1").copy(role = "user", commandId = "send")
        assertFalse(RemoteActivityPresentation.inputAwaitsRunProjection("send", null, current, listOf(user)))
    }

    private fun block(type: String, text: String? = null, id: String? = null, name: String? = null) =
        RemoteContentBlock(type, text, null, id, id, name)

    private fun tool(id: String, status: String) = RemoteToolState(
        id, "r1", "1", "read_file", status, "", "2026-09-17T00:00:01Z", null, null)

    private fun message(blocks: List<RemoteContentBlock>, status: String = "complete", runId: String? = "r1") =
        RemoteMessageItem("m", "1", "1", "assistant", "", false, blocks, status, runId = runId,
            createdAt = "2026-09-17T00:00:00Z")

    private fun session(runId: String?, status: String) = RemoteSessionSummary(
        "s", "d", "device", "title", "", "", status, runId,
    )
}
