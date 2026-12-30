package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteSessionPresentationTest {
    private fun session(local: String? = "completed", presence: RemoteRunPresence = RemoteRunPresence.EXPLICIT_NULL) =
        RemoteSessionSummary("s", "d", "Computer", "Task", "", "2026-10-30T00:00:00Z", null,
            localStatus = local, controlVersion = "7", runPresence = presence)

    @Test fun onlyExplicitNullAllowsHistoricalFallback() {
        for ((value, label) in listOf("completed" to "已完成", "error" to "执行失败", "idle" to "空闲",
            "running" to "状态待确认", "future" to "未知状态", null to "未知状态")) {
            val summary = session(value)
            assertEquals(label, summary.statusPresentation?.title)
            assertNull(summary.runId)
            assertNull(summary.runStatusVersion)
            assertNull(summary.runStatus)
            assertNull(summary.runStartedAt)
            assertNull(summary.runFinishedAt)
            assertEquals("7", summary.controlVersion)
            assertNull(session(value, RemoteRunPresence.MISSING).statusPresentation)
        }
    }

    @Test fun historicalDisplayEvidenceDoesNotChangeSendOrStopEligibility() {
        val capabilities = RemoteControlCapabilities(true, 16384)
        val device = RemoteDesktop("d", "Computer", null, null, "online", null, true, true, true,
            hasControlAccess = true, protocolVersion = 1, capabilities = setOf("session.continue"))
        for (local in listOf("completed", "error", "running", "idle", "future")) {
            val missing = session(local, RemoteRunPresence.MISSING)
            val historical = missing.copy(runPresence = RemoteRunPresence.EXPLICIT_NULL)
            assertEquals(RemoteSendPolicy.unavailableReason(missing, device, capabilities, null),
                RemoteSendPolicy.unavailableReason(historical, device, capabilities, null))
            assertNull(RemoteRunControlResolver.currentRun(historical, null))
            val pending = RemotePendingSend("command", "s", "draft", "{}", status = "accepted", statusVersion = "1")
            assertEquals("上一条消息仍在确认中", RemoteSendPolicy.unavailableReason(historical, device, capabilities, pending))
        }
    }

    @Test fun realRunAndUnknownEnumsNeverFallBackToHistoricalCompletion() {
        for ((run, label) in listOf("starting" to "正在启动", "running" to "执行中", "waiting_approval" to "待确认",
            "waiting_local" to "待确认", "cancelling" to "正在停止", "reconciling" to "等待电脑确认",
            "succeeded" to "已完成", "failed" to "执行失败", "cancelled" to "已停止", "interrupted" to "已中断",
            "queued" to "未知状态", "accepted" to "未知状态", "future" to "未知状态", "" to "未知状态")) {
            val summary = session().copy(runId = "real-run", runStatus = run, runStatusVersion = "8")
            assertEquals(label, summary.statusPresentation?.title)
            assertEquals("real-run", summary.runId)
        }
    }

    @Test fun missingExplicitNullAndMalformedRunAreDistinctAcrossJsonRoundTrips() {
        for ((json, expected) in listOf("{}" to RemoteRunPresence.MISSING,
            "{\"run\":null}" to RemoteRunPresence.EXPLICIT_NULL,
            "{\"run\":{\"runId\":\"r\",\"status\":\"future\",\"statusVersion\":\"999999999999999999999\"}}" to RemoteRunPresence.PRESENT)) {
            assertEquals(expected, RemoteRunPresence.parse(JSONObject(JSONObject(json).toString())))
        }
        for (run in listOf("1", "\"invalid\"", "[]", "{}",
            "{\"runId\":\"r\",\"status\":\"running\"}",
            "{\"runId\":\"\",\"status\":\"running\",\"statusVersion\":\"1\"}",
            "{\"runId\":\"r\",\"status\":1,\"statusVersion\":\"1\"}",
            "{\"runId\":\"r\",\"status\":\"running\",\"statusVersion\":\"bad\"}")) {
            assertTrue(run, runCatching { RemoteRunPresence.parse(JSONObject("{\"run\":$run}")) }.isFailure)
        }
    }

    @Test fun partialSummaryAndMissingRunCannotClaimStartupFailure() {
        val failed = session("error")
        assertTrue(RemoteActivityPresentation.hasStartupFailure(failed))
        for (state in listOf("pending", "unknown", "")) {
            val partial = failed.forReadView(state)
            assertNull(partial.statusPresentation)
            assertFalse(RemoteActivityPresentation.hasStartupFailure(partial))
            assertEquals(failed.controlVersion, partial.controlVersion)
        }
        assertEquals(failed, failed.forReadView("complete"))
        assertFalse(RemoteActivityPresentation.hasStartupFailure(session("error", RemoteRunPresence.MISSING)))
        assertFalse(RemoteActivityPresentation.hasStartupFailure(failed.copy(runId = "r", runStatus = "running")))
    }

    @Test fun readWaitReasonsKeepInitialGracePeriodAndUnknownFallback() {
        fun error(detail: String? = null, reason: String? = "SYNC_IN_PROGRESS", code: Int = 47014) =
            RemoteApiException(409, code, "syncing", detail, 2000, reason)
        val initial = RemoteDetailReadWait.from(error("INITIAL_IMPORT"))!!
        assertEquals(RemoteDetailReadWait.INITIAL_IMPORT, initial)
        assertNull(initial.message(true, 89, false))
        assertEquals("电脑正在同步历史消息，草稿已保留。", initial.message(true, 90, false))
        val input = RemoteDetailReadWait.from(error("INPUT_CONTEXT_UNAVAILABLE"))!!
        assertEquals(RemoteDetailReadWait.INPUT_CONTEXT, input)
        assertNull(input.message(true, 89, false))
        assertEquals("正在核对输入设置，草稿已保留。", input.message(true, 90, false))
        val repair = RemoteDetailReadWait.from(error("DISPLAY_REPAIR_DEFERRED"))!!
        assertNull(repair.message(true, 0, false))
        assertNull(repair.message(true, 120, false))
        for (failure in listOf(error(), error("future"),
            error("INITIAL_IMPORT", null), error("INITIAL_IMPORT", "future"))) {
            val state = RemoteDetailReadWait.from(failure)!!
            assertEquals(RemoteDetailReadWait.VERIFYING_STATE, state)
            assertNull(state.message(true, 89, false))
            assertEquals("任务状态暂未更新，请稍后查看。", state.message(true, 90, false))
        }
        for (state in RemoteDetailReadWait.entries) {
            assertNull(state.message(false, 120, false))
            assertNull(state.message(true, 120, true))
        }
        for (code in listOf(401, 47002, 47010, 47019, 500)) assertNull(RemoteDetailReadWait.from(error(code = code)))
    }
}
