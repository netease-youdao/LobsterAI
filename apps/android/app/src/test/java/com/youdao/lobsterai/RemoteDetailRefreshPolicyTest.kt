package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteDetailRefreshPolicyTest {
    private val session = RemoteSessionSummary("s", "d", "desktop", "task", "", "", null)
    private val reply = RemoteMessageItem("m", "2", "1", "assistant", "", false,
        status = "streaming", runId = "r")

    @Test fun aFirstRunInTheCatalogRecoversOnlyTheSameSessionAtAnEqualOrNewerCursor() {
        val empty = session.copy(controlVersion = "12")
        val first = empty.copy(runId = "r", runStatusVersion = "1", latestSeq = "20")
        assertTrue(RemoteDetailRefreshPolicy.catalogIsAhead(first, empty, "20"))
        assertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(first, empty, "21"))
        assertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(first.copy(controlVersion = "11"), empty, "20"))
        assertFalse(RemoteDetailRefreshPolicy.catalogIsAhead(first.copy(deviceId = "other"), empty, "20"))
        assertEquals(3_000L, RemoteDetailRefreshPolicy.intervalMillis(empty, emptyList(), awaitingCreate = true))
    }

    @Test fun activeAndUnresolvedRunsKeepTheirRecoveryIntervals() {
        for (status in listOf("starting", "queued", "running")) {
            assertEquals(6_000L, RemoteDetailRefreshPolicy.intervalMillis(session.copy(runStatus = status), emptyList()))
        }
        for (status in listOf("cancelling", "reconciling")) {
            assertEquals(15_000L, RemoteDetailRefreshPolicy.intervalMillis(session.copy(runStatus = status), emptyList()))
        }
    }

    @Test fun streamedMessageRecoversWhenRunProjectionIsMissingOrStillOnPreviousRun() {
        assertEquals(6_000L, RemoteDetailRefreshPolicy.intervalMillis(session, listOf(reply)))
        assertEquals(6_000L, RemoteDetailRefreshPolicy.intervalMillis(
            session.copy(runId = "older", runStatus = "succeeded"), listOf(reply)))
    }

    @Test fun historicalAndTerminalStreamsDoNotRestartPolling() {
        val latestUser = reply.copy(id = "u", ordinal = "3", role = "user", runId = "new")
        assertNull(RemoteDetailRefreshPolicy.intervalMillis(session, listOf(reply, latestUser)))
        assertNull(RemoteDetailRefreshPolicy.intervalMillis(session, listOf(reply.copy(isReference = true))))
        for (status in listOf("succeeded", "failed", "cancelled", "interrupted")) {
            assertNull(RemoteDetailRefreshPolicy.intervalMillis(session.copy(runId = "r", runStatus = status), listOf(reply)))
        }
    }

    @Test fun idleDetailPollsOnlyWhileAwaitingSync() {
        for (status in listOf(null, "succeeded", "failed", "cancelled", "interrupted")) {
            val summary = session.copy(runStatus = status)
            assertNull(RemoteDetailRefreshPolicy.intervalMillis(summary, emptyList()))
            assertEquals(6_000L, RemoteDetailRefreshPolicy.intervalMillis(summary, emptyList(), awaitingSync = true))
        }
    }

    @Test fun sessionCatalogHintRefreshesDetailWithoutNeedingCatalogMembership() {
        for (resource in listOf(null, "sessions", "future-resource")) {
            assertTrue(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", resource, session))
            assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("other", resource, session))
        }
        assertTrue(RemoteDetailRefreshPolicy.catalogHintNeedsDetail(null, "sessions", session))
        assertTrue(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("", null, session))
        for (resource in listOf("agents", "models")) {
            assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", resource, session))
        }
        assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "sessions", null))
        assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "sessions", session.copy(id = "pending:1")))
    }
}
