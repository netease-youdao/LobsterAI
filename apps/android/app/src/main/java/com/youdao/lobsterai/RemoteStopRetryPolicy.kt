package com.youdao.lobsterai

import kotlin.coroutines.coroutineContext
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive

/** Retry only a stop rejected before the run projection exists, within its original lifetime. */
internal object RemoteStopRetryPolicy {
    suspend fun <T> send(
        send: () -> T,
        isCurrentConnection: suspend () -> Boolean,
        now: () -> Long = { System.nanoTime() / 1_000_000 },
        wait: suspend (Long) -> Unit = { delay(it) },
        onRetry: (Int, Long) -> Unit = { _, _ -> },
    ): T {
        val started = now()
        var attempt = 0
        var lastError: Exception? = null
        while (true) {
            coroutineContext.ensureActive()
            if (!isCurrentConnection()) throw CancellationException("Stop connection changed")
            lastError?.let { if (now() - started >= 25_000L) throw it }
            try {
                return send()
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                val delayMs = delayMillis(error, attempt, now() - started) ?: throw error
                lastError = error
                attempt += 1
                onRetry(attempt, delayMs)
                wait(delayMs)
            }
        }
    }

    fun isUnknownRun(error: Throwable): Boolean = error is RemoteApiException &&
        error.httpStatus == 400 && error.code == 47019 && error.message == "Unknown run"

    fun delayMillis(error: Throwable, attempt: Int, elapsedMillis: Long): Long? {
        if (!isUnknownRun(error) || attempt >= 12) return null
        val delay = 500L * (1L shl attempt.coerceIn(0, 2))
        return delay.takeIf { elapsedMillis + it < 25_000L }
    }
}
