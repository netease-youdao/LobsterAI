package com.youdao.lobsterai

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LogoutCleanupTest {
    @Test fun repeatedLogoutCannotReleaseLoginUntilFileCleanupFinishes() = runBlocking {
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val calls = AtomicInteger()
        LogoutCleanup.start {
            calls.incrementAndGet()
            entered.countDown()
            release.await(5, TimeUnit.SECONDS)
        }
        try {
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            LogoutCleanup.start { calls.incrementAndGet() }
            assertTrue(LogoutCleanup.running.value)
        } finally {
            release.countDown()
        }
        withTimeout(3000) { LogoutCleanup.running.first { !it } }
        assertEquals(1, calls.get())
    }
}
