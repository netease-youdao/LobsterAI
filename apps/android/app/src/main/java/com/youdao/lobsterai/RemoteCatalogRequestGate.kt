package com.youdao.lobsterai

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** One catalog request at a time, including pagination. Commands/detail never wait on this lock. */
internal class RemoteCatalogRequestGate(
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
    private val sleep: (Long) -> Unit = { Thread.sleep(it) },
) {
    private var nextRequestAt = 0L
    private var currentScope: Any? = null
    private val lock = java.util.concurrent.locks.ReentrantLock(true)

    fun <T> execute(scope: Any = Unit, requireCurrent: () -> Unit, request: () -> T): T {
        lock.lockInterruptibly()
        try {
            requireCurrent()
            if (scope != currentScope) { currentScope = scope; nextRequestAt = 0L }
            var retries = 0
            while (true) {
                requireCurrent()
                while (nextRequestAt > now()) {
                    sleep(minOf(250L, nextRequestAt - now()).coerceAtLeast(1))
                    requireCurrent()
                }
                try {
                    val result = request()
                    requireCurrent()
                    nextRequestAt = now() + 200L
                    return result
                } catch (error: RemoteApiException) {
                    if (!error.isReadThrottled) throw error
                    if (error.retryable == false) {
                        nextRequestAt = now() + (error.retryAfterMs?.toLong() ?: 0L)
                        throw error
                    }
                    // Keep cooldown after retry exhaustion so the next caller cannot restart a storm.
                    nextRequestAt = now() + maxOf(error.retryAfterMs?.toLong() ?: 0L, 2_000L shl retries)
                    if (retries++ >= 3) throw error
                }
            }
        } finally { lock.unlock() }
    }
}

internal object RemoteRetryAfter {
    fun millis(header: String?, nowMillis: Long = System.currentTimeMillis()): Int? {
        val value = header?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val seconds = value.toLongOrNull()
        val delay = if (seconds != null) seconds.coerceIn(0, Int.MAX_VALUE.toLong()) * 1_000L
            else runCatching {
                SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US).apply {
                    timeZone = TimeZone.getTimeZone("GMT")
                    isLenient = false
                }.parse(value)!!.time - nowMillis
            }.getOrNull() ?: return null
        return delay.coerceIn(0, Int.MAX_VALUE.toLong()).toInt()
    }
}
