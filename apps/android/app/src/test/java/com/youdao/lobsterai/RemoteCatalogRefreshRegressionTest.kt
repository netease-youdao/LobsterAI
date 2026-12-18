package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CancellationException

class RemoteCatalogRefreshRegressionTest {
    private val a = RemoteSessionSummary("a", "d", "desktop", "A", "", "", null, agentId = "agent-a")
    private val b = a.copy(id = "b", agentId = "agent-b")

    @Test fun parallelHintsKeepEverySessionAndDeviceWithoutBroadRefresh() {
        val first = RemoteCatalogRefreshPlan.hint("d", "sessions", "a")
        val merged = first.merged(RemoteCatalogRefreshPlan.hint("d", "sessions", "b"))
            .merged(first).merged(RemoteCatalogRefreshPlan.hint("other", "sessions", "c"))
        assertEquals(mapOf("d" to setOf("a", "b"), "other" to setOf("c")), merged.sessionIdsByDevice)
        assertFalse(merged.sessions); assertFalse(merged.full); assertFalse(merged.prompt)
        val urgent = merged.merged(RemoteCatalogRefreshPlan.hint("d", "agents"))
        assertTrue(urgent.prompt); assertEquals(merged.sessionIdsByDevice, urgent.sessionIdsByDevice)
        assertTrue(merged.merged(RemoteCatalogRefreshPlan.hint("d", "sessions")).sessions)
    }

    @Test fun knownSessionsRefreshOnlyTheirAgentsAndUnknownRowsFallBack() {
        assertEquals(setOf("agent-a"), RemoteCatalogTargets.agents(setOf("a"), listOf(a, b)))
        assertEquals(setOf("agent-a", "agent-b"), RemoteCatalogTargets.agents(setOf("a", "b"), listOf(a, b)))
        assertEquals(setOf("main"), RemoteCatalogTargets.agents(setOf("a"), listOf(a.copy(agentId = null))))
        assertNull(RemoteCatalogTargets.agents(setOf("missing"), listOf(a, b)))
        assertEquals(emptySet<String>(), RemoteCatalogTargets.agents(emptySet(), listOf(a, b)))
    }

    @Test fun otherAgentDoesNotInvalidateSelectedDetailButLegacyHintsStillDo() {
        assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "sessions", a, "b"))
        assertTrue(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "sessions", a, "a"))
        assertTrue(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "sessions", a))
        assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("other", "sessions", a, "a"))
        assertFalse(RemoteDetailRefreshPolicy.catalogHintNeedsDetail("d", "agents", a, "a"))
    }

    @Test fun backoffHonorsServerAndSpacesSuccessesAcrossQueries() {
        var now = 0L
        val gate = RemoteCatalogRequestGate({ now }, { now += it })
        val requests = mutableListOf<Long>()
        gate.execute(requireCurrent = {}) {
            requests += now
            if (requests.size < 3) throw RemoteApiException(429, -1, "limited", retryAfterMs = 5_000)
            "ok"
        }
        gate.execute(requireCurrent = {}) { requests += now }
        assertEquals(listOf(0L, 5_000L, 10_000L, 10_200L), requests)
    }

    @Test fun exhaustedRetriesPreserveCooldownForNextCaller() {
        var now = 0L; var attempts = 0
        val gate = RemoteCatalogRequestGate({ now }, { now += it })
        try { gate.execute(requireCurrent = {}) { attempts++; throw RemoteApiException(429, -1, "limited") }; fail() }
        catch (_: RemoteApiException) { }
        assertEquals(4, attempts); assertEquals(14_000L, now)
        gate.execute(requireCurrent = {}) { assertEquals(30_000L, now) }
    }

    @Test fun scopeChangeCancelsOldRetryAndNewScopeDoesNotInheritCooldown() {
        var now = 0L; var current = true; var attempts = 0
        val gate = RemoteCatalogRequestGate({ now }, { now += it; current = false })
        try {
            gate.execute(scope = "old", requireCurrent = { if (!current) throw CancellationException() }) {
                attempts++; throw RemoteApiException(429, -1, "limited", retryAfterMs = 60_000)
            }; fail()
        } catch (_: CancellationException) { }
        assertEquals(1, attempts)
        gate.execute(scope = "new", requireCurrent = {}) { assertEquals(250L, now) }
    }

    @Test fun otherFailuresDoNotRetryAndRetryAfterSupportsDatesAndMalformedValues() {
        var attempts = 0
        val gate = RemoteCatalogRequestGate({ 0 }, {})
        try { gate.execute(requireCurrent = {}) { attempts++; throw RemoteApiException(403, 47003, "denied") }; fail() }
        catch (_: RemoteApiException) { }
        assertEquals(1, attempts)
        assertEquals(3_000, RemoteRetryAfter.millis("3"))
        assertEquals(0, RemoteRetryAfter.millis("-1"))
        assertEquals(60_000, RemoteRetryAfter.millis("Thu, 01 Jan 1970 00:01:00 GMT", 0))
        assertEquals(Int.MAX_VALUE, RemoteRetryAfter.millis("9999999999999"))
        assertNull(RemoteRetryAfter.millis("oops")); assertNull(RemoteRetryAfter.millis(null))
    }

    @Test fun filteredHistorySkipsOtherAgentAndComputerButKeepsUnknownFallback() {
        val plan = RemoteCatalogRefreshPlan.hint("d", "sessions", "a")
        assertFalse(RemoteCatalogTargets.affectsHistory(plan, "d", "agent-b", listOf(a, b)))
        assertFalse(RemoteCatalogTargets.affectsHistory(plan, "other", null, listOf(a, b)))
        assertTrue(RemoteCatalogTargets.affectsHistory(plan, "d", "agent-a", listOf(a, b)))
        assertTrue(RemoteCatalogTargets.affectsHistory(plan, "d", "agent-b", emptyList()))
        assertTrue(RemoteCatalogTargets.affectsHistory(plan, null, null, listOf(a, b)))
        assertTrue(RemoteCatalogTargets.affectsHistory(plan, "d", null, listOf(a, b)))
    }

    @Test fun concurrentCallerCanBeCancelledWithoutSendingAnotherRequest() {
        val gate = RemoteCatalogRequestGate()
        val entered = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        val started = java.util.concurrent.CountDownLatch(1)
        val attempts = java.util.concurrent.atomic.AtomicInteger()
        val interrupted = java.util.concurrent.atomic.AtomicBoolean()
        val first = Thread {
            gate.execute(requireCurrent = {}) { attempts.incrementAndGet(); entered.countDown(); release.await() }
        }
        val second = Thread {
            started.countDown()
            try { gate.execute(requireCurrent = {}) { attempts.incrementAndGet() } }
            catch (_: InterruptedException) { interrupted.set(true) }
        }
        try {
            first.start(); assertTrue(entered.await(3, java.util.concurrent.TimeUnit.SECONDS))
            second.start(); assertTrue(started.await(3, java.util.concurrent.TimeUnit.SECONDS))
            second.interrupt(); second.join(3_000)
            assertFalse(second.isAlive); assertTrue(interrupted.get()); assertEquals(1, attempts.get())
        } finally { release.countDown(); first.join(3_000); second.interrupt() }
    }
}
