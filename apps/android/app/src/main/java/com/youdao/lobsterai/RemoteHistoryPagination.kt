package com.youdao.lobsterai

/** Message-history progress for one detail lifetime. All calls are on the main thread. */
internal class RemoteHistoryPagination {
    var cursor: String? = null
        private set
    var blocked = false
        private set
    private val visited = mutableSetOf<String>()
    private var failures = 0
    private var retryAt = 0L
    private var recoveries = 0

    fun snapshot(beforeCursor: String?, retainCursor: Boolean) {
        if (retainCursor) return
        cursor = beforeCursor?.takeIf(String::isNotBlank)
        visited.clear()
        // A complete snapshot is authoritative; nonterminal snapshots cannot replenish budgets.
        if (cursor == null) retry()
    }

    /** False means a cursor cycle, not the beginning of history. Keep the pending cursor. */
    fun page(requestedCursor: String, beforeCursor: String?): Boolean {
        if (requestedCursor != cursor) return false
        val next = beforeCursor?.takeIf(String::isNotBlank)
        visited.add(requestedCursor)
        if (next != null && next in visited) return false
        cursor = next
        failures = 0
        retryAt = 0
        if (next == null) recoveries = 0
        return true
    }

    fun failed(now: Long) {
        failures++
        blocked = failures > 3
        if (!blocked) retryAt = now + (1L shl failures) * 1_000L
    }

    fun remainingDelay(now: Long): Long = (retryAt - now).coerceAtLeast(0)

    fun recoverBaseline(now: Long): Boolean {
        if (blocked || recoveries >= 3) {
            blocked = true
            return false
        }
        recoveries++
        // Back off even when the server instantly repeats an invalid cursor.
        retryAt = maxOf(retryAt, now + (1L shl recoveries) * 1_000L)
        return true
    }

    fun resetBaseline() {
        cursor = null
        visited.clear()
    }

    fun retry() {
        blocked = false
        failures = 0
        retryAt = 0
        recoveries = 0
        visited.clear()
    }

    fun reset() {
        resetBaseline()
        retry()
    }
}
