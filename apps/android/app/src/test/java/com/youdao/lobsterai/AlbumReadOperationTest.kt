package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class AlbumReadOperationTest {
    @Test fun successAndReadErrorsAreDelivered() = runBlocking {
        assertEquals("video", AlbumReadOperation.read(onCancel = {}) { "video" })
        try {
            AlbumReadOperation.read(onCancel = {}) { throw SecurityException("revoked") }
            fail("Expected access failure")
        } catch (_: SecurityException) { }
    }

    @Test fun timeoutDoesNotWaitForProviderThatIgnoresInterruption() = runBlocking {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val providerCancelled = CountDownLatch(1)
        try {
            val result = async(Dispatchers.Default) {
                withTimeoutOrNull(250) {
                    AlbumReadOperation.read(onCancel = { providerCancelled.countDown() }) {
                        started.countDown()
                        awaitIgnoringInterrupts(release)
                        "late-video"
                    }
                }
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            assertNull(withTimeout(2_000) { result.await() })
            assertEquals(1L, release.count)
            assertTrue(providerCancelled.await(2, TimeUnit.SECONDS))
        } finally { release.countDown() }
    }

    @Test fun cancelledReadCannotDeliverIntoReplacementImport() = runBlocking {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val delivered = AtomicBoolean(false)
        try {
            val old = launch(Dispatchers.Default) {
                AlbumReadOperation.read(onCancel = {}) {
                    started.countDown()
                    awaitIgnoringInterrupts(release)
                    "old"
                }
                delivered.set(true)
            }
            assertTrue(started.await(2, TimeUnit.SECONDS))
            old.cancel()
            withTimeout(2_000) { old.join() }
            assertEquals("new", AlbumReadOperation.read(onCancel = {}) { "new" })
            release.countDown()
            assertFalse(delivered.get())
        } finally { release.countDown() }
    }

    private fun awaitIgnoringInterrupts(latch: CountDownLatch) {
        while (true) {
            try { latch.await(); return } catch (_: InterruptedException) { }
        }
    }
}
