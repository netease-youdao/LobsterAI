package com.youdao.lobsterai

import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteThumbnailTest {
    @Test fun deniedAccessIsNotADeletedThumbnailAndDoesNotTriggerAutomaticRetries() {
        val denied = RemoteApiException(403, 47002, "access suspended")
        assertEquals(RemoteThumbnailBlock.DENIED, RemoteThumbnailBlock.from(denied))
        assertNull(thumbnailRetryDelay(denied, 0))
        for (status in listOf(404, 410)) {
            assertEquals(RemoteThumbnailBlock.MISSING, RemoteThumbnailBlock.from(RemoteApiException(status, 0, "gone")))
        }
        assertNull(RemoteThumbnailBlock.from(IOException()))
    }

    @Test fun retryOnlyTransientReadsAndRespectServerDelay() {
        for (status in listOf(408, 429, 500, 503)) {
            val failure = RemoteApiException(status, 0, "")
            assertEquals(listOf(1000L, 3000L, 5000L, null), (0..3).map { thumbnailRetryDelay(failure, it) })
        }
        assertEquals(8000L, thumbnailRetryDelay(RemoteApiException(429, 0, "", retryAfterMs = 8000), 0))
        assertEquals(1000L, thumbnailRetryDelay(IOException(), 0))
        for (status in listOf(401, 403, 404, 410)) assertNull(thumbnailRetryDelay(RemoteApiException(status, 0, ""), 0))
        assertNull(thumbnailRetryDelay(IllegalStateException(), 0))
        assertNull(thumbnailRetryDelay(RemoteApiException(500, 0, "", retryable = false), 0))
    }

    @Test fun leavingConversationCancelsQueuedWork() = runBlocking {
        val release = CompletableDeferred<Unit>()
        var started = 0
        val jobs = List(4) { launch { loadRemoteThumbnail { started++; release.await() } } }
        yield()
        assertEquals(2, started)
        jobs.last().cancel()
        release.complete(Unit)
        jobs.forEach { it.join() }
        assertEquals(3, started)
    }
}
