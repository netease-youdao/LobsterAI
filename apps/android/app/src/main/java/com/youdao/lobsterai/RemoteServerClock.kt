package com.youdao.lobsterai

import java.time.Instant

/** Device wall-clock changes must not extend grants or make an expired submission retryable. */
internal class RemoteServerClock(private val elapsed: () -> Long) {
    @Volatile private var reference: Pair<Instant, Long>? = null

    @Synchronized fun clear() { reference = null }

    @Synchronized fun observe(value: String?) {
        val server = value?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return
        val tick = elapsed()
        val current = reference?.let { it.first.plusMillis(tick - it.second) }
        reference = maxOf(server, current ?: server) to tick
    }

    fun now(): Instant? = reference?.let { it.first.plusMillis(elapsed() - it.second) }

    fun decisionExpiry(deadline: String?): Instant {
        val current = checkNotNull(now()) { "服务器时间尚未同步，请稍后重试" }
        val end = deadline?.let { runCatching { Instant.parse(it) }.getOrNull() }
        check(end != null && end.isAfter(current)) { "已过期，等待电脑更新" }
        return minOf(current.plusSeconds(30), end)
    }
}
