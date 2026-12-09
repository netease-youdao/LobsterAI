package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteHistoryPaginationTest {
    private fun message(n: Int) = RemoteMessageItem("m$n", "$n", "1", "assistant", "reply $n", false)

    @Test fun enteringHistoryLoadsFourteenPagesEvenWithManyVisibleMessagesInLatestTurn() {
        val pager = RemoteHistoryPagination()
        var messages = (701..750).map(::message)
        pager.snapshot("700", false)
        var requests = 0
        while (pager.cursor != null) {
            val cursor = pager.cursor!!
            val end = cursor.toInt()
            val page = RemoteMessagePage(((end - 49)..end).map(::message),
                (end - 50).takeIf { it > 0 }?.toString())
            messages = RemoteMessageMerge.history(messages, page)
            assertTrue(pager.page(cursor, page.beforeCursor))
            requests++
            assertTrue("Pagination must finish", requests <= 14)
        }
        assertEquals(14, requests)
        assertEquals((1..750).map { "m$it" }, messages.map { it.id })
    }

    @Test fun oneVisibleMessagePerPageDoesNotEndHistory() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("3", false)
        (3 downTo 1).forEach { n ->
            assertEquals("$n", pager.cursor)
            assertTrue(pager.page("$n", (n - 1).takeIf { it > 0 }?.toString()))
        }
        assertNull(pager.cursor)
    }

    @Test fun emptyPagesContinueBeyondTheOldEightPageLimit() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("12", false)
        (12 downTo 1).forEach { n ->
            val page = RemoteMessagePage(emptyList(), (n - 1).takeIf { it > 0 }?.toString())
            assertTrue(pager.page("$n", page.beforeCursor))
        }
        assertNull(pager.cursor)
    }

    @Test fun runningTaskDisjointSnapshotKeepsHistoryAndFillsTheNewGap() {
        val pager = RemoteHistoryPagination()
        var messages = (1..50).map(::message)
        pager.snapshot(null, false)
        val snapshot = RemoteMessagePage((101..150).map(::message), "100")
        val retain = RemoteMessageMerge.hasContinuousHistory(messages, snapshot, true)
        assertFalse(retain)
        messages = RemoteMessageMerge.snapshot(messages, snapshot)
        pager.snapshot(snapshot.beforeCursor, retain)
        assertEquals(100, messages.size)
        val page = RemoteMessagePage((1..100).map(::message), null)
        messages = RemoteMessageMerge.history(messages, page)
        assertTrue(pager.page("100", page.beforeCursor))
        assertEquals((1..150).map { "m$it" }, messages.map { it.id })
        assertNull(pager.cursor)
    }

    @Test fun overlappingRealtimeSnapshotsKeepProgressAndReachedBeginning() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("100", false)
        assertTrue(pager.page("100", "50"))
        pager.snapshot("100", true)
        assertEquals("50", pager.cursor)
        assertTrue(pager.page("50", null))
        pager.snapshot("100", true)
        assertNull(pager.cursor)
    }

    @Test fun sparseSnapshotKeepsEarlierMessagesUntilCursorIsConsumed() {
        val pager = RemoteHistoryPagination()
        val old = (1..5).map(::message)
        val snapshot = RemoteMessagePage(emptyList(), "next")
        assertEquals(old, RemoteMessageMerge.snapshot(old, snapshot))
        pager.snapshot(snapshot.beforeCursor, false)
        assertEquals("next", pager.cursor)
        assertTrue(pager.page("next", null))
    }

    @Test fun repeatedCursorIsAnErrorAndDoesNotPretendHistoryIsComplete() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        assertFalse(pager.page("a", "a"))
        assertEquals("a", pager.cursor)
        assertTrue(pager.recoverBaseline(0))
        assertEquals(2_000L, pager.remainingDelay(0))
    }

    @Test fun cyclesAreDetectedAcrossInterleavedRealtimeSnapshots() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        assertTrue(pager.page("a", "b"))
        pager.snapshot("recent", true)
        assertFalse(pager.page("b", "a"))
        assertEquals("b", pager.cursor)
    }

    @Test fun snapshotAndBaselineRebuildCannotReplenishInvalidCursorBudget() {
        val pager = RemoteHistoryPagination()
        repeat(3) { attempt ->
            pager.snapshot("bad", false)
            assertFalse(pager.page("bad", "bad"))
            assertTrue(pager.recoverBaseline(0))
            pager.resetBaseline()
            assertFalse(pager.blocked)
            assertEquals((1L shl (attempt + 1)) * 1_000L, pager.remainingDelay(0))
        }
        pager.snapshot("bad", false)
        assertFalse(pager.recoverBaseline(0))
        assertTrue(pager.blocked)
        pager.snapshot("bad", false)
        assertTrue(pager.blocked)
    }

    @Test fun transientFailureRetriesSameCursorWithBackoffDespiteSnapshotHints() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("older", false)
        pager.failed(100)
        pager.snapshot("older", false)
        assertEquals("older", pager.cursor)
        assertEquals(1_900L, pager.remainingDelay(200))
        pager.failed(2_100)
        assertEquals(4_000L, pager.remainingDelay(2_100))
        pager.failed(6_100)
        assertEquals(8_000L, pager.remainingDelay(6_100))
        pager.failed(14_100)
        assertTrue(pager.blocked)
        pager.retry()
        assertFalse(pager.blocked)
        assertEquals("older", pager.cursor)
        assertEquals(0L, pager.remainingDelay(14_100))
    }

    @Test fun successfulRetryClearsFailureBackoff() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("a", false)
        pager.failed(0)
        assertTrue(pager.page("a", "b"))
        assertEquals(0L, pager.remainingDelay(0))
        pager.failed(3_000)
        assertEquals(2_000L, pager.remainingDelay(3_000))
    }

    @Test fun newDetailResetsCursorAndRetryBudgetAndRejectsOldPage() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("old", false)
        repeat(4) { pager.failed(0) }
        pager.reset()
        pager.snapshot("new", false)
        assertFalse(pager.blocked)
        assertFalse(pager.page("old", null))
        assertEquals("new", pager.cursor)
        assertEquals(0L, pager.remainingDelay(0))
    }
    @Test fun authoritativeCompleteSnapshotClearsAnEarlierHistoryFailure() {
        val pager = RemoteHistoryPagination()
        pager.snapshot("bad", false)
        repeat(4) { pager.failed(0) }
        pager.snapshot(null, false)
        assertFalse(pager.blocked)
        assertNull(pager.cursor)
        assertEquals(0L, pager.remainingDelay(0))
    }
}
