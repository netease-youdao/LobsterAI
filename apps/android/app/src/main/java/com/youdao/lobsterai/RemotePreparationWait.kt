package com.youdao.lobsterai

import java.time.Instant

/** One submission's monotonic wait budget, shared by the IO and main threads. */
internal class RemotePreparationWait(
    private val preparationId: String,
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private var startedAt: Long? = null
    private var deadline = 0L

    @Synchronized fun start() {
        if (startedAt != null) return
        val start = now()
        startedAt = start
        deadline = start + 30_000
    }

    @Synchronized fun update(receipt: RemotePreparationReceipt) {
        val start = startedAt ?: return
        if (receipt.id != preparationId || receipt.status in
            setOf("failed", "cancelled", "expired", "invalidated", "bound")) return
        val remaining = runCatching {
            Instant.parse(receipt.expiresAt).toEpochMilli() -
                Instant.parse(receipt.serverTime).toEpochMilli()
        }.getOrNull() ?: return
        if (remaining <= 0) return
        // Clamp before addition so malformed far-future values cannot overflow.
        deadline = maxOf(deadline, minOf(start + 120_000, now() + remaining.coerceAtMost(120_000)))
    }

    @Synchronized fun remainingMillis(): Long =
        if (startedAt == null) 0 else (deadline - now()).coerceAtLeast(0)
}
