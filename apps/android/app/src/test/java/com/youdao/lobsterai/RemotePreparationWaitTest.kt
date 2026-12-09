package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemotePreparationWaitTest {
    private fun receipt(
        id: String = "prep", status: String = "preparing",
        expiresAt: String = "2026-10-20T00:01:30Z",
        serverTime: String? = "2026-10-20T00:00:00Z",
    ) = RemotePreparationReceipt(id, status, "1", null, null, expiresAt, serverTime)

    @Test fun uploadTimeDoesNotConsumePreparationBudget() {
        var now = 0L
        val wait = RemotePreparationWait("prep") { now }
        now = 200_000
        wait.start()
        assertEquals(30_000L, wait.remainingMillis())
        now += 30_000
        assertEquals(0L, wait.remainingMillis())
    }

    @Test fun serverValidityExtendsSlowPreparationPastThirtySeconds() {
        var now = 100_000L
        val wait = RemotePreparationWait("prep") { now }
        wait.start()
        now += 1_000
        wait.update(receipt())
        now = 130_000
        assertEquals(61_000L, wait.remainingMillis())
    }

    @Test fun renewalsAndRepeatedStartCannotExceedTotalBudget() {
        var now = 100_000L
        val wait = RemotePreparationWait("prep") { now }
        wait.start()
        wait.update(receipt(expiresAt = "2026-10-21T00:00:00Z"))
        now = 210_000
        wait.start()
        wait.update(receipt(expiresAt = "2026-10-21T00:00:00Z"))
        assertEquals(10_000L, wait.remainingMillis())
        now = 220_000
        assertEquals(0L, wait.remainingMillis())
    }

    @Test fun invalidMissingExpiredAndForeignReceiptsKeepOriginalLimit() {
        var now = 100_000L
        val wait = RemotePreparationWait("prep") { now }
        wait.start()
        listOf(receipt(id = "old"), receipt(serverTime = null),
            receipt(serverTime = "invalid"), receipt(expiresAt = "invalid"),
            receipt(expiresAt = "2026-10-19T00:00:00Z")).forEach(wait::update)
        now = 130_000
        assertEquals(0L, wait.remainingMillis())
    }

    @Test fun terminalReceiptsDoNotExtendWait() {
        var now = 100_000L
        val wait = RemotePreparationWait("prep") { now }
        wait.start()
        listOf("failed", "cancelled", "expired", "invalidated", "bound").forEach {
            wait.update(receipt(status = it))
        }
        now = 130_000
        assertEquals(0L, wait.remainingMillis())
    }

    @Test fun receiptBeforePersistenceProtectsOriginalTimeoutBoundary() {
        var now = 100_000L
        val wait = RemotePreparationWait("prep") { now }
        wait.start()
        now = 129_000
        wait.update(receipt(status = "ready", expiresAt = "2026-10-20T00:01:00Z"))
        now = 130_000
        assertEquals(59_000L, wait.remainingMillis())
    }

    @Test fun lateReceiptForOldSubmissionCannotChangeRetryBudget() {
        var now = 100_000L
        val old = RemotePreparationWait("prep") { now }
        old.start()
        now = 130_000
        val retry = RemotePreparationWait("retry") { now }
        retry.start()
        old.update(receipt())
        assertEquals(30_000L, retry.remainingMillis())
    }
}
