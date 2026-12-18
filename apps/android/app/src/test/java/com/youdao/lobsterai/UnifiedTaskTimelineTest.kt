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

    @Test fun mixedDrawerHistoryAppendsOlderRowsAcrossDateGroups() {
        val desktop = (0 until 57).map { index ->
            session.copy(id = "d$index", updatedAt = first.minusSeconds(index * 3600L).toString())
        }
        val cloud = listOf(session, session.copy(id = "old", updatedAt = first.minusSeconds(10 * 86400).toString()))
        fun page(count: Int): List<SourcedTask> {
            val loaded = desktop.take(count)
            val tail = loaded.last().updatedAt.takeIf { loaded.size < desktop.size }?.let(Instant::parse)
            return chronologicalDrawerRows(mergeTaskSources(cloud, loaded), null, tail)
        }
        val initial = page(drawerPageSize)
        val next = page(drawerPageSize * 2)
        val final = page(drawerPageSize * 3)
        assertEquals(25, initial.count { !it.cloud })
        assertEquals(50, next.count { !it.cloud })
        assertEquals(initial, next.take(initial.size))
        assertEquals(next, final.take(next.size))
        assertEquals(59, final.size)
        assertEquals("cloud/old", final.last().key)
    }

    @Test fun undatedActiveTasksStayVisibleWhileTheOtherSourceHasMore() {
        val waiting = session.copy(id = "waiting", updatedAt = "", runStatus = "waiting_approval")
        val running = session.copy(id = "running", updatedAt = "invalid", runStatus = "running")
        val finished = session.copy(id = "finished", updatedAt = "")
        val merged = mergeTaskSources(listOf(waiting, finished), listOf(running, session))
        assertEquals(setOf("cloud/waiting", "desktop/running", "desktop/same"),
            chronologicalDrawerRows(merged, first, first).map { it.key }.toSet())
        assertEquals(merged, chronologicalDrawerRows(merged, null, null))
    }

    @Test fun cloudContinuationRevealsOlderDesktopRowsInOrder() {
        val oldDesktop = session.copy(id = "old", updatedAt = first.minusSeconds(100).toString())
        val middleCloud = session.copy(id = "middle", updatedAt = first.minusSeconds(50).toString())
        val initial = mergeTaskSources(listOf(session), listOf(oldDesktop))
        val visible = chronologicalDrawerRows(initial, first, null)
        assertEquals(listOf("cloud/same"), visible.map { it.key })
        val final = mergeTaskSources(listOf(session, middleCloud), listOf(oldDesktop))
        assertEquals(listOf("cloud/same", "cloud/middle", "desktop/old"),
            chronologicalDrawerRows(final, null, null).map { it.key })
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
