package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteRefreshCoordinationTest {
    @Test fun reconciliationUsesIosDefaultAndClampsServerInterval() {
        assertEquals(30, RemoteControlCapabilities(false, 0).reconcileIntervalSeconds)
        assertEquals(30, remoteReconcileIntervalSeconds(null))
        assertEquals(30, remoteReconcileIntervalSeconds(10))
        assertEquals(45, remoteReconcileIntervalSeconds(45))
        assertEquals(60, remoteReconcileIntervalSeconds(90))
    }

    private val key = RemoteSnapshotRetryCoordinator.Key("owner", "session", 1, 2)
    private class Clock {
        var now = 0L
        val tasks = mutableListOf<Pair<Long, () -> Unit>>()
        val gate = RemoteSnapshotRetryCoordinator { delay, action ->
            val task = now + delay to action
            tasks.add(task)
            val cancel: () -> Unit = { tasks.remove(task); Unit }
            cancel
        }
        fun advance(ms: Long) {
            val end = now + ms
            while (tasks.any { it.first <= end }) {
                val task = tasks.minBy { it.first }; tasks.remove(task); now = task.first; task.second()
            }
            now = end
        }
    }

    @Test fun appliedRefreshDropsRepeatedReceiptsAndRechecksScopeAndThrottleAfterTheOldRead() {
        val clock = Clock()
        val pending = RemotePendingSend("command", key.sessionId, "question", "{}", status = "received")
        val applied = pending.copy(status = "applied", runId = "run")
        var current = true
        fun queued(previous: RemotePendingSend, next: RemotePendingSend) =
            clock.gate.appliedRefresh(key, previous, next) { current }
        val due = requireNotNull(queued(pending, applied))
        assertTrue(due())
        assertNull(queued(pending, pending))
        assertNull(queued(applied, applied))
        assertNull(queued(pending, applied.copy(id = "other")))
        assertNull(queued(pending, applied.copy(scope = "other")))
        assertNull(queued(pending.copy(sessionId = "other"), applied.copy(sessionId = "other")))
        assertNotNull(queued(applied.copy(runId = null), applied))
        current = false
        assertFalse(due())
        current = true
        val limited = RemoteApiException(429, 47011, "busy", retryAfterMs = 12_000)
        var reads = 0
        val delay = clock.gate.rateLimitDelay(key, limited, true)
        clock.gate.wait(key, delay) { reads++ }
        repeat(100) { assertFalse(due()) }
        assertEquals(1, clock.tasks.size)
        clock.advance(11_999)
        assertEquals(0, reads)
        clock.advance(1)
        assertEquals(1, reads)
        clock.gate.rateLimitDelay(key, RemoteApiException(429, 47011, "busy", retryable = false), true)
        assertFalse(due())
    }

    @Test fun throttledRefreshRespectsServerDelayAndStopsAfterThreeRetries() {
        val clock = Clock()
        var reads = 0
        val limited = RemoteApiException(429, 47011, "busy")
        for ((error, delay) in listOf(limited to 2_000, RemoteApiException(429, -1, "busy",
                retryAfterMs = 12_000) to 12_000, limited to 8_000)) {
            assertEquals(delay, clock.gate.rateLimitDelay(key, error, hasLiveContent = true))
            clock.gate.wait(key, delay) { reads++ }
            clock.gate.resetPartial()
            repeat(10) { clock.gate.wait(key, 500) { fail("Hint bypassed deadline") } }
            clock.advance(delay.toLong() - 1)
            assertTrue(clock.gate.isWaiting(key))
            clock.advance(1)
            assertFalse(clock.gate.requiresManualRetry(key))
        }
        assertEquals(3, reads)
        assertNull(clock.gate.rateLimitDelay(key, limited, hasLiveContent = true))
        assertTrue(clock.gate.requiresManualRetry(key))
        clock.gate.resetRateLimit()
        assertFalse(clock.gate.requiresManualRetry(key))
        assertEquals(2_000, clock.gate.rateLimitDelay(key, limited, hasLiveContent = true))
    }

    @Test fun rateLimitBudgetIsScopedAndCancelledWithDetail() {
        val clock = Clock()
        val limited = RemoteApiException(429, 47011, "busy")
        assertEquals(2_000, clock.gate.rateLimitDelay(key, limited, hasLiveContent = true))
        assertEquals(4_000, clock.gate.rateLimitDelay(key, limited, hasLiveContent = true))
        clock.gate.wait(key, 4_000) { fail("Stale retry") }
        clock.gate.cancel()
        clock.advance(4_000)
        assertEquals(2_000, clock.gate.rateLimitDelay(key, limited, hasLiveContent = true))
        assertEquals(2_000, clock.gate.rateLimitDelay(key.copy(sessionId = "next"), limited, hasLiveContent = true))
    }

    @Test fun cacheOnlyThrottleKeepsVisibleRetryWithoutUsingLiveRefreshBudget() {
        val gate = Clock().gate
        val limited = RemoteApiException(429, 47011, "busy")
        assertNull(gate.rateLimitDelay(key, limited, hasLiveContent = false))
        assertFalse(gate.requiresManualRetry(key))
        assertEquals(2_000, gate.rateLimitDelay(key, limited, hasLiveContent = true))
        val rejected = RemoteApiException(429, 47011, "busy", retryable = false)
        assertNull(gate.rateLimitDelay(key, rejected, hasLiveContent = false))
        assertTrue(gate.requiresManualRetry(key))
        assertFalse(gate.requiresManualRetry(key.copy(connectionEpoch = 3)))
    }

    @Test fun connectionAndNonRetryableErrorsAreNotBackgroundSnapshotRetries() {
        val gate = Clock().gate
        for (failure in listOf(
            RemoteApiException(429, 47011, "busy", retryable = false),
            RemoteApiException(429, 47011, "busy", limitKind = "mobile_connections"),
            RemoteApiException(429, 47011, "busy", limitKind = "device_reconnect_cooldown"),
            RemoteApiException(429, 47011, "busy", limitKind = "device_connection_closing"),
            RemoteApiException(429, 47002, "revoked"),
            RemoteApiException(409, 47014, "syncing"),
        )) {
            assertNull(gate.rateLimitDelay(key, failure, hasLiveContent = true))
            gate.resetRateLimit()
        }
    }

    @Test fun staleReadsBackOffUntilRecoveryOrNewDetail() {
        val gate = Clock().gate
        assertEquals(listOf(1000, 2000, 4000, 8000, 16000, 32000, 32000), List(7) { gate.staleDelay(key) })
        gate.resetPartial()
        assertEquals(1000, gate.staleDelay(key))
        assertEquals(1000, gate.staleDelay(key.copy(sessionId = "other")))
    }

    @Test fun unchangedPartialViewsBackOffAndNewVersionsReset() {
        val gate = Clock().gate
        val version = RemoteReadViewVersion("10", "1", "2", "3")
        val view = RemoteReadViewResult(RemoteMessagePage(emptyList(), null),
            RemoteReadViewState("complete", "ready", "complete", "partial"), 2000, null, version = version)
        assertEquals(listOf(2000, 4000, 8000, 16000, 32000, 60000, 60000),
            List(7) { gate.partialDelay(key, view) })
        val running = RemoteSessionSummary("session", "device", "", "", "", "", "running")
        val active = view.copy(page = view.page.copy(session = running))
        assertEquals(6000, gate.partialDelay(key, active))
        assertEquals(8000, gate.partialDelay(key, active.copy(retryAfterMs = 8000)))
        assertEquals(2000, gate.partialDelay(key, view.copy(version = version.copy(readSeq = "11"))))
        gate.wait(key, 60000, partial = true) {}
        gate.resetPartial()
        assertFalse(gate.isWaiting(key))
        gate.wait(key, 8000) {}
        gate.resetPartial()
        assertTrue(gate.isWaiting(key))
    }

    @Test fun burstHintsShareOriginalDeadlineWithoutExtendingWait() {
        val clock = Clock(); var reads = 0
        clock.gate.wait(key, 2000) { reads++ }
        clock.advance(1500)
        repeat(20) { clock.gate.wait(key, 2000) { reads++ } }
        assertEquals(1, clock.tasks.size)
        clock.advance(499); assertEquals(0, reads)
        clock.advance(1); assertEquals(1, reads)
        assertFalse(clock.gate.isWaiting(key))
    }

    @Test fun repeatedNotReadyResponsesKeepNormalRetriesWithoutFiveSecondCap() {
        val clock = Clock(); var reads = 0
        fun request() { reads++; if (reads < 3) clock.gate.wait(key, 8000, ::request) }
        request()
        clock.advance(5000); assertEquals(1, reads)
        clock.advance(3000); assertEquals(2, reads)
        clock.advance(8000); assertEquals(3, reads)
        assertFalse(clock.gate.isWaiting(key))
    }

    @Test fun navigationAndBackgroundCancellationInvalidateOldCallbacks() {
        val clock = Clock(); var reads = 0
        clock.gate.wait(key, 2000) { reads++ }
        clock.gate.cancel()
        clock.gate.wait(key, 3000) { reads++ }
        clock.advance(2000); assertEquals(0, reads)
        assertTrue(clock.gate.isWaiting(key))
        clock.advance(1000); assertEquals(1, reads)
    }

    @Test fun ownerSessionDetailAndConnectionChangesCannotReuseOldWait() {
        listOf(key.copy(ownerId = "other"), key.copy(sessionId = "other"),
            key.copy(detailEpoch = 2), key.copy(connectionEpoch = 3)).forEach { next ->
            val clock = Clock(); var oldReads = 0; var newReads = 0
            clock.gate.wait(key, 1000) { oldReads++ }
            assertFalse(clock.gate.isWaiting(next))
            clock.gate.wait(next, 2000) { newReads++ }
            clock.advance(2000)
            assertEquals(0, oldReads); assertEquals(1, newReads)
        }
    }

    @Test fun absentOrInvalidDelayUsesBoundedFallback() {
        val clock = Clock()
        clock.gate.wait(key, null) {}
        assertEquals(1000L, clock.tasks.last().first)
        clock.gate.cancel(); clock.gate.wait(key, -1) {}
        assertEquals(500L, clock.tasks.last().first)
    }

    @Test fun partialReadBackoffBlocksRoutinePollingWithoutPostponingServerDeadline() {
        val clock = Clock(); var reads = 0
        clock.gate.wait(key, 10_000) { reads++ }
        clock.advance(6_000)
        assertTrue(clock.gate.isWaiting(key))
        repeat(100) { clock.gate.wait(key, 10_000) { reads++ } }
        clock.advance(3_999); assertEquals(0, reads)
        clock.advance(1); assertEquals(1, reads)
    }

    @Test fun retrySurvivesHistoryReadAndCanScheduleNextPartialResponse() {
        val clock = Clock(); var historyLoading = true; var reads = 0
        fun retry() {
            if (historyLoading) clock.gate.wait(key, 500, ::retry)
            else {
                reads++
                if (reads == 1) clock.gate.wait(key, 2_000, ::retry)
            }
        }
        clock.gate.wait(key, 1_000, ::retry)
        clock.advance(2_000); assertEquals(0, reads)
        assertTrue(clock.gate.isWaiting(key))
        historyLoading = false
        clock.advance(500); assertEquals(1, reads)
        clock.advance(2_000); assertEquals(2, reads)
        assertFalse(clock.gate.isWaiting(key))
    }

    @Test fun alreadyDequeuedCallbackCannotReadAfterCancelOrIdentityChange() {
        val clock = Clock(); var reads = 0
        clock.gate.wait(key, 1_000) { reads++ }
        val staleCallback = clock.tasks.single().second
        clock.gate.cancel()
        clock.gate.wait(key.copy(detailEpoch = 2), 2_000) { reads++ }
        staleCallback()
        assertEquals(0, reads)
        val currentCallback = clock.tasks.single().second
        clock.advance(2_000)
        currentCallback()
        assertEquals(1, reads)
    }

    @Test fun catalogHintsRefreshOnlyTheirResourceAndMergeDeviceSets() {
        val sessions = RemoteCatalogRefreshPlan.hint("a", "sessions")
        assertEquals(RemoteCatalogRefreshPlan(sessions = true), sessions)
        assertEquals(sessions, RemoteCatalogRefreshPlan.hint("a", null))
        val combined = sessions.merged(RemoteCatalogRefreshPlan.hint("a", "agents"))
            .merged(RemoteCatalogRefreshPlan.hint("b", "models"))
            .merged(RemoteCatalogRefreshPlan.hint("b", "agents"))
        assertEquals(RemoteCatalogRefreshPlan(sessions = true, agents = setOf("a", "b"), models = setOf("b")), combined)
        assertEquals(combined, combined.merged(combined))
    }

    @Test fun unknownOrUnscopedCatalogHintsPreserveFullReconciliation() {
        assertTrue(RemoteCatalogRefreshPlan.hint(null, "sessions").full)
        assertTrue(RemoteCatalogRefreshPlan.hint("", "agents").full)
        assertTrue(RemoteCatalogRefreshPlan.hint("a", "future-resource").full)
        assertTrue(RemoteCatalogRefreshPlan.hint("a", "agents").merged(RemoteCatalogRefreshPlan(full = true)).full)
    }

    @Test fun coldReadRespectsGatewayCooldownWithoutRestartingOnEveryHint() {
        val clock = Clock()
        val gateway = RemoteApiException(503, -1, "gateway", retryAfterMs = 15_000)
        val limited = RemoteApiException(429, 47011, "busy", retryAfterMs = 1_000)
        assertEquals(15_000, clock.gate.rateLimitDelay(key, gateway, false))
        assertEquals(4_000, clock.gate.rateLimitDelay(key, limited, false))
        assertEquals(15_000, clock.gate.rateLimitDelay(key, gateway, false))
        assertNull(clock.gate.rateLimitDelay(key, limited, false))
        assertTrue(clock.gate.requiresManualRetry(key))
    }

    @Test fun receiptChecksHonorSharedCooldownAndDoNotBlockOtherCommandsOrConnections() {
        var now = 0L
        var calls = 0
        val gate = RemoteCommandReadGate { now }
        val ok = RemoteCommandResult("c", "applied", "3", null, "s", "r")
        fun failure(status: Int, code: Int, ms: Int) = runCatching {
            gate.read(1, "c") { calls++; throw RemoteApiException(status, code, "busy", retryAfterMs = ms) }
        }.exceptionOrNull() as RemoteApiException
        failure(429, 47011, 9_000)
        now += 1_000
        repeat(100) { assertEquals(8_000, failure(429, 47011, 1).retryAfterMs) }
        assertEquals(1, calls)
        assertEquals(ok, gate.read(2, "c") { ok })
        assertEquals(ok.copy(id = "d"), gate.read(1, "d") { ok.copy(id = "d") })
        now += 8_000
        failure(503, 47003, 1)
        assertEquals(4_000, failure(503, 47003, 1).retryAfterMs)
        assertEquals(2, calls)
        now += 4_000
        assertEquals(ok, gate.read(1, "c") { ok })
    }

    @Test fun delayedSameNameDevicePageCannotRestoreRevokedAccessOrStaleVersion() {
        val a = RemoteDesktop("a", "Mac", null, null, "online", null, true,
            true, true, true, protocolVersion = 1, capabilities = setOf("session.continue"), appVersion = "12.9")
        val b = a.copy(id = "b")
        val original = RemoteDesktopSnapshot(listOf(a, b), 2)
        val current = RemoteDesktopSnapshot(listOf(a.copy(appVersion = "12.11", metadataVersion = "3"), b.copy(
            grantActive = false, hasReadAccess = false, hasControlAccess = false)), 2)
        val ledger = RemoteDeviceReads()
        val oldRequest = ledger.begin()
        assertSame(current, ledger.finish(1, ledger.begin(), current))
        val latest = ledger.finish(1, oldRequest, original)
        assertSame(current, latest)
        assertFalse(latest.items.single { it.id == "b" }.hasReadAccess)
        assertEquals("12.11", latest.items.single { it.id == "a" }.appVersion)
        val stale = ledger.finish(1, ledger.begin(), original.copy(
            items = listOf(a.copy(metadataVersion = "2", hasReadAccess = false, remoteEnabled = false))))
        assertEquals("12.11", stale.items.single().appVersion)
        assertFalse(stale.items.single().hasReadAccess)
        assertFalse(stale.items.single().remoteEnabled)
        assertSame(original, ledger.finish(2, ledger.begin(), original))
    }

    @Test fun postCooldownAppliesBeforeFirstReceiptQuery() {
        var now = 10L
        val gate = RemoteCommandReadGate { now }
        val receipt = RemoteCommandResult("c", "accepted", "1", null, "s")
        gate.throttled(1, "c", RemoteApiException(429, 47011, "busy", retryAfterMs = 15_000))
        now += 4_000
        val blocked = runCatching { gate.read(1,"c") { error("unexpected network call") } }
        assertEquals(11_000, (blocked.exceptionOrNull() as RemoteApiException).retryAfterMs)
        now += 11_000
        assertEquals(receipt, gate.read(1, "c") { receipt })
    }

    @Test fun repeatedMissingHistoryBacksOffButNewReasonOrSessionRestartsPromptly() {
        val gate = Clock().gate
        val wait = RemoteDetailReadWait.INITIAL_IMPORT
        val delays = List(9) { gate.projectionDelay(key, wait, 2_000) }
        assertEquals(listOf(2_000, 2_000, 2_000, 2_000, 4_000, 8_000, 16_000, 16_000, 16_000), delays)
        assertEquals(31_000, gate.projectionDelay(key, wait, 31_000))
        assertEquals(2_000, gate.projectionDelay(key, RemoteDetailReadWait.INPUT_CONTEXT, 2_000))
        repeat(7) { gate.projectionDelay(key, wait, 2_000) }
        assertEquals(2_000, gate.projectionDelay(key.copy(sessionId = "other"), wait, 2_000))
        gate.resetPartial()
        assertEquals(1_000, gate.projectionDelay(key, wait, null))
    }
}
