package com.youdao.lobsterai

import java.time.Instant
import org.junit.Assert.*
import org.junit.Test

class UnifiedTaskTimelineTest {
    private val first = Instant.parse("2026-12-08T12:00:00Z")
    private val session = RemoteSessionSummary("same", "desktop", "Mac", "task", "", first.toString(), "succeeded")

    @Test fun sameIdAcrossSourcesKeepsBothRoutesAndDeduplicatesWithinSource() {
        val rows = mergeTaskSources(listOf(session, session), listOf(session, session))
        assertEquals(listOf("desktop/same", "cloud/same"), rows.map { it.key })
    }

    @Test fun paginationAdvancesNewerTailAndLoadsBothAtOneDay() {
        assertEquals(false to true, nextTaskPages(true, first, true, first.plusSeconds(86401)))
        assertEquals(true to true, nextTaskPages(true, first, true, first.plusSeconds(86400)))
        assertEquals(true to false, nextTaskPages(true, null, false, null))
    }

    @Test fun terminalBackfillKeepsServerTimeWhileLocalPendingCanAdvanceDisplay() {
        val activity = RemoteBackgroundActivity()
        val old = session.copy(runPresence = RemoteRunPresence.PRESENT, runId = "run", runStatusVersion = "1", latestSeq = "1")
        activity.observe(listOf(old), first.toEpochMilli())
        activity.observe(listOf(old.copy(latestSeq = "2")), first.plusSeconds(3600).toEpochMilli())
        activity.recordProgress(old.id, "3", first.plusSeconds(7200).toEpochMilli())
        val observed = activity.drawerActivity.value.getValue(old.id)
        assertEquals(first.toEpochMilli(), observed.lastProgressMs)
        assertEquals(first.toString(), observed.session.withDrawerDisplayTime(null).updatedAt)
        assertEquals(first.plusSeconds(5).toString(), old.withDrawerDisplayTime(first.plusSeconds(5).toEpochMilli()).updatedAt)
    }

    @Test fun heartbeatKeepsRunActiveWithoutMovingItsAgentOrReorderingHistory() {
        val activity = RemoteBackgroundActivity()
        val run = session.copy(runPresence = RemoteRunPresence.PRESENT, runId = "run", runStatus = "running",
            runStatusVersion = "1", latestSeq = "1")
        val recent = session.copy(id = "recent", updatedAt = first.plusSeconds(60).toString())
        activity.observe(listOf(run), first.toEpochMilli())
        val heartbeat = first.plusSeconds(610).toEpochMilli()
        activity.recordProgress(run.id, "2", heartbeat)
        activity.recordProgress(run.id, "2", heartbeat + 100)
        val row = activity.drawerActivity.value.getValue(run.id)
        assertEquals(heartbeat, row.lastProgressMs)
        assertTrue(row.isLoading(heartbeat))
        assertFalse(row.isLoading(heartbeat + RemoteDrawerActivity.INACTIVITY_TIMEOUT_MS))
        assertEquals(listOf("desktop/recent", "desktop/same"),
            mergeTaskSources(emptyList(), listOf(row.session.withDrawerDisplayTime(null), recent)).map { it.key })
        val updated = run.copy(updatedAt = first.plusSeconds(620).toString(), latestSeq = "3")
        activity.observe(listOf(updated), heartbeat + 10000)
        assertEquals("desktop/same", mergeTaskSources(emptyList(),
            listOf(activity.drawerActivity.value.getValue(run.id).session, recent)).first().key)
    }
}
