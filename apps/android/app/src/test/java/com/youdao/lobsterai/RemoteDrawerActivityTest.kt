package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class RemoteDrawerActivityTest {
    private val start = Instant.parse("2026-11-04T00:00:00Z").toEpochMilli()
    private fun session(status: String = "running", id: String = "s", version: String = "1") =
        RemoteSessionSummary(id, "d", "Desktop", "Task", "", Instant.ofEpochMilli(start).toString(), status,
            runId = "r", runStatusVersion = version, controlVersion = version, latestSeq = version,
            runPresence = RemoteRunPresence.PRESENT)

    @Test fun onlyActiveValidRunsLoad() {
        for (status in listOf("starting", "queued", "running", "cancelling", "reconciling"))
            assertTrue(status, RemoteDrawerActivity.initial(session(status)).isLoading(start))
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted", "timed_out", "waiting_local", "waiting_approval", "unknown"))
            assertFalse(status, RemoteDrawerActivity.initial(session(status)).isLoading(start))
        for (item in listOf(session().copy(runId = null), session().copy(runStatusVersion = "bad"),
            session().copy(runFinishedAt = "done"), session().copy(updatedAt = "bad"),
            session().copy(runPresence = RemoteRunPresence.MISSING)))
            assertFalse(RemoteDrawerActivity.initial(item).isLoading(start))
    }
    @Test fun timeoutBoundaryAndFutureDate() {
        val activity = RemoteDrawerActivity.initial(session())
        assertTrue(activity.isLoading(start + 599_999))
        assertFalse(activity.isLoading(start + 600_000))
        assertFalse(activity.isLoading(start - 3_600_000))
    }
    @Test fun pollingDoesNotExtendTimeoutButNewStreamSequenceDoes() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session()), start)
        state.observe(listOf(session()), start + 700_000)
        assertFalse(state.drawerActivity.value.getValue("s").isLoading(start + 700_000))
        assertTrue(state.hasWork.value) // Timeout changes display only.
        state.recordProgress("s", "2", start + 700_000)
        assertTrue(state.drawerActivity.value.getValue("s").isLoading(start + 700_001))
        state.recordProgress("s", "2", start + 1_400_000)
        state.recordProgress("s", "1", start + 1_500_000)
        state.observe(listOf(session()), start + 1_600_000)
        assertFalse(state.drawerActivity.value.getValue("s").isLoading(start + 1_600_000))
    }
    @Test fun terminalStateRejectsStaleCatalogAndNewRunRestarts() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session()), start)
        state.observe(listOf(session("succeeded", version = "2")), start + 1)
        state.observe(listOf(session()), start + 2)
        assertEquals("succeeded", state.drawerActivity.value.getValue("s").session.runStatus)
        assertFalse(state.drawerActivity.value.getValue("s").isLoading(start + 2))
        state.observe(listOf(session(version = "3").copy(runId = "r2")), start + 3)
        assertTrue(state.drawerActivity.value.getValue("s").isLoading(start + 3))
    }
    @Test fun cleanupAndSessionIsolation() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session(), session(id = "other")), start)
        state.recordProgress("s", "2", start + 700_000)
        assertFalse(state.drawerActivity.value.getValue("other").isLoading(start + 700_000))
        state.forget(sessionId = "s")
        state.recordProgress("s", "3", start + 800_000)
        assertFalse(state.drawerActivity.value.containsKey("s"))
        assertTrue(state.drawerActivity.value.containsKey("other"))
        state.forget(deviceId = "d")
        assertTrue(state.drawerActivity.value.isEmpty())
        state.observe(listOf(session()), start)
        state.forget()
        assertTrue(state.drawerActivity.value.isEmpty())
    }
}
