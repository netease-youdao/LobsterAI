package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.CancellationException

class RemoteStopRetryPolicyTest {
    private val unknown = RemoteApiException(400, 47019, "Unknown run")

    @Test fun startupGapRetainsStopWithinOriginalLifetime() {
        assertEquals(500L, RemoteStopRetryPolicy.delayMillis(unknown, 0, 0))
        assertEquals(2000L, RemoteStopRetryPolicy.delayMillis(unknown, 5, 7000))
        assertNull(RemoteStopRetryPolicy.delayMillis(unknown, 5, 24000))
        assertNull(RemoteStopRetryPolicy.delayMillis(unknown, 12, 1000))
    }

    @Test fun otherRejectionsAndUncertainFailuresAreNotBlindlyResubmitted() {
        assertNull(RemoteStopRetryPolicy.delayMillis(RemoteApiException(400, 47019, "Invalid expiresAt"), 0, 0))
        assertNull(RemoteStopRetryPolicy.delayMillis(RemoteApiException(403, 47002, "Forbidden"), 0, 0))
        assertNull(RemoteStopRetryPolicy.delayMillis(java.io.IOException("timeout"), 0, 0))
    }
    @Test fun executorRetriesOnlyOriginalOperationAndStopsAtBudget() = runBlocking {
        var now = 0L
        var posts = 0
        val failure = runCatching {
            RemoteStopRetryPolicy.send<Unit>(send = { posts++; throw unknown },
                isCurrentConnection = { true }, now = { now }, wait = { now += it })
        }.exceptionOrNull()
        assertSame(unknown, failure)
        assertEquals(13, posts)
        assertTrue(now < 25_000L)
    }

    @Test fun connectionChangeCancelsBeforeNextPost() = runBlocking {
        var current = true
        var posts = 0
        val error = runCatching {
            RemoteStopRetryPolicy.send<Unit>(send = { posts++; throw unknown },
                isCurrentConnection = { current }, wait = { current = false })
        }.exceptionOrNull()
        assertTrue(error is CancellationException)
        assertEquals(1, posts)
    }

    @Test fun suspendedAppDoesNotPostAfterRetryBudget() = runBlocking {
        var now = 0L
        var posts = 0
        val error = runCatching {
            RemoteStopRetryPolicy.send<Unit>(send = { posts++; throw unknown },
                isCurrentConnection = { true }, now = { now }, wait = { now += 30_000L })
        }.exceptionOrNull()
        assertSame(unknown, error)
        assertEquals(1, posts)
    }

    @Test fun cancellationAndOrdinaryRejectionDoNotRetry() = runBlocking {
        for (failure in listOf(CancellationException("cancelled"), RemoteApiException(403, 47002, "Forbidden"))) {
            var posts = 0
            var waits = 0
            val error = runCatching {
                RemoteStopRetryPolicy.send<Unit>(send = { posts++; throw failure },
                    isCurrentConnection = { true }, wait = { waits++ })
            }.exceptionOrNull()
            assertSame(failure, error)
            assertEquals(1, posts)
            assertEquals(0, waits)
        }
    }

}
