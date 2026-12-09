package com.youdao.lobsterai
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class RemoteDeviceMetadataLoaderTest {
    private val metadata = RemoteHomeMetadata(null, null, emptyList())
    @Test fun rapidABARejectsOldAAndBReplies() = runBlocking {
        val loader = RemoteDeviceMetadataLoader()
        val oldA = CompletableDeferred<RemoteHomeMetadata>(); val b = CompletableDeferred<RemoteHomeMetadata>()
        val published = mutableListOf<String>(); var selected = "A"
        val first = launch(start = CoroutineStart.UNDISPATCHED) { loader.load({ oldA.await() }, { selected == "A" }) { published += "oldA" } }
        selected = "B"
        val second = launch(start = CoroutineStart.UNDISPATCHED) { loader.load({ b.await() }, { selected == "B" }) { published += "B" } }
        selected = "A"
        loader.load({ metadata }, { selected == "A" }) { published += "newA" }
        oldA.complete(metadata); b.complete(metadata); joinAll(first, second)
        assertEquals(listOf("newA"), published)
    }
    @Test fun accountResetInvalidatesOutstandingReply() = runBlocking {
        val loader = RemoteDeviceMetadataLoader(); val pending = CompletableDeferred<RemoteHomeMetadata>(); var count = 0
        val job = launch(start = CoroutineStart.UNDISPATCHED) { loader.load({ pending.await() }, { true }) { count++ } }
        loader.invalidate(); pending.complete(metadata); job.join(); assertEquals(0, count)
    }
    @Test fun changedConnectionOrPermissionRejectsReply() = runBlocking {
        val loader = RemoteDeviceMetadataLoader(); var count = 0
        loader.load({ metadata }, { false }) { count++ }; assertEquals(0, count)
    }
    @Test fun cancellationDoesNotPublishErrorIntoReplacement() = runBlocking {
        val loader = RemoteDeviceMetadataLoader(); var count = 0
        val job = launch(start = CoroutineStart.UNDISPATCHED) { loader.load({ delay(10000); metadata }, { true }) { count++ } }
        job.cancelAndJoin(); assertEquals(0, count)
    }
    @Test fun currentFailureIsDeliveredForRetry() = runBlocking {
        var failure: Throwable? = null
        RemoteDeviceMetadataLoader().load({ error("offline") }, { true }) { failure = it.exceptionOrNull() }
        assertEquals("offline", failure?.message)
    }
}
