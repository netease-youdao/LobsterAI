package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteAgentActivityTest {
    private fun phase(status: String?, pending: Boolean = false, interrupted: Boolean = false,
                      block: String? = null, tools: List<String> = emptyList(), streaming: Boolean = false) =
        RemoteAgentActivityPhase.resolve(status, pending, interrupted, block, tools, streaming)

    @Test fun phasePrecedenceMatchesIOS() {
        assertEquals(RemoteAgentActivityPhase.THINKING, phase("running", block = "thinking", tools = listOf("running"), streaming = true))
        assertEquals(RemoteAgentActivityPhase.EXECUTING, phase("running", block = "thinking", tools = listOf("running")))
        assertEquals(RemoteAgentActivityPhase.WAITING, phase("running", tools = listOf("waiting_approval")))
        assertEquals(RemoteAgentActivityPhase.WAITING, phase("running", interrupted = true))
        assertEquals(RemoteAgentActivityPhase.QUEUED, phase("succeeded", pending = true))
        assertEquals(RemoteAgentActivityPhase.SUCCEEDED, phase("succeeded", tools = listOf("running"), streaming = true))
        assertEquals(RemoteAgentActivityPhase.STOPPING, phase("cancelling", streaming = true))
        assertEquals(RemoteAgentActivityPhase.RESPONDING, phase("running", block = "text", streaming = true))
        assertEquals(RemoteAgentActivityPhase.INTERRUPTED, phase("interrupted"))
        for (status in listOf("failed", "timed_out")) assertEquals(RemoteAgentActivityPhase.FAILED, phase(status))
    }

    @Test fun animationEventsOnlyBelongToObservedRun() {
        val tracker = RemoteAgentActivityTransition()
        fun update(phase: RemoteAgentActivityPhase, run: String? = "a") = tracker.update(RemoteAgentActivitySnapshot(run, phase))
        assertFalse(update(RemoteAgentActivityPhase.SUCCEEDED).complete)
        assertTrue(update(RemoteAgentActivityPhase.QUEUED, null).start)
        assertFalse(update(RemoteAgentActivityPhase.THINKING, "b").start)
        assertFalse(update(RemoteAgentActivityPhase.EXECUTING, "b").start)
        assertTrue(update(RemoteAgentActivityPhase.SUCCEEDED, "b").complete)
        assertFalse(update(RemoteAgentActivityPhase.SUCCEEDED, "b").complete)
        update(RemoteAgentActivityPhase.EXECUTING, "c")
        assertFalse(update(RemoteAgentActivityPhase.SUCCEEDED, "d").complete)
        update(RemoteAgentActivityPhase.EXECUTING, "e")
        update(RemoteAgentActivityPhase.QUEUED, null)
        assertFalse(update(RemoteAgentActivityPhase.SUCCEEDED, "e").complete)
    }

    @Test fun oldToolsAndMessagesCannotChangeCurrentTurnPhase() {
        val session = RemoteSessionSummary("s", "d", "Computer", "Task", "", "", "running", runId = "current")
        val thought = RemoteMessageItem("m", "2", "1", "assistant", "", false,
            blocks = listOf(RemoteContentBlock("thinking", "thinking", null)), status = "streaming", runId = "current")
        val oldTool = RemoteToolState("old", "previous", "1", "exec", "waiting_approval", "", null)
        assertEquals(RemoteAgentActivityPhase.THINKING,
            remoteAgentActivitySnapshot(session, listOf(thought), listOf(oldTool), null, false, false, false).phase)
        assertEquals(RemoteAgentActivityPhase.STOPPING,
            remoteAgentActivitySnapshot(session, listOf(thought), listOf(oldTool), null, false, false, true).phase)
        assertEquals(RemoteAgentActivityPhase.IDLE, remoteAgentActivitySnapshot(session.copy(runStatus = null, runId = null),
            listOf(thought), listOf(oldTool), null, false, false, false).phase)
    }
}
