package com.youdao.lobsterai

import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RemoteRecoveryGuardTest {
    @Test fun recheckingTheSameMobileCredentialRequiresAnActiveGrantAndAnAvailableSlot() {
        val desktop = RemoteDesktop("d", "same", null, null, "online", null, true, true, true, capabilities = emptySet())
        val mobile = RemoteMobileConnection("m", "app", "android", "m", "not_connected", null, false, false)
        val slots = RemoteMobileConnectionSnapshot(2, 1, true, true, mobile, emptyList())
        assertTrue(RemoteReconnectPolicy.allowed(listOf(desktop), slots))
        assertTrue(RemoteReconnectPolicy.allowed(listOf(desktop), null))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop.copy(remoteEnabled = false)), slots))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop.copy(hasReadAccess = false)), slots))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop.copy(grantActive = false)), slots))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop), slots.copy(used = 2)))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop), slots.copy(presenceAvailable = false)))
        assertFalse(RemoteReconnectPolicy.allowed(listOf(desktop), slots.copy(
            currentDevice = mobile.copy(state = "active", occupiesSlot = true))))
    }

    @Test fun catalogSkipsDamagedAndForeignRowsBeforeSavingTheCache() {
        fun row(id: String, device: String, agent: String) = JSONObject()
            .put("sessionId", id).put("deviceId", device).put("agentId", agent)
        val rows = org.json.JSONArray().put(row("s", "d", "agent")).put(row("s", "other", "agent"))
            .put(row("s", "d", "other")).put(JSONObject()).put(row("bad", "d", "agent"))
        val accepted = org.json.JSONArray()
        val parsed = RemoteCatalogRows.decode(rows, "d", "agent", accepted) {
            require(it.getString("sessionId") != "bad")
            RemoteSessionSummary(it.getString("sessionId"), it.getString("deviceId"), "D", "", "", "", null,
                agentId = it.getString("agentId"))
        }
        assertEquals(listOf("s"), parsed.map { it.id })
        assertEquals(1, accepted.length())
    }

    @Test fun trustedClockNeverRevivesAnExpiredPromptOrExtendsAnApproval() {
        var elapsed = 100L
        val clock = RemoteServerClock { elapsed }
        val end = "2026-12-29T00:00:10Z"
        assertTrue(runCatching { clock.decisionExpiry(end) }.isFailure)
        clock.observe("2026-12-29T00:00:00Z")
        assertEquals(Instant.parse(end), clock.decisionExpiry(end))
        elapsed += 10_000
        clock.observe("2026-12-28T00:00:00Z")
        assertTrue(runCatching { clock.decisionExpiry(end) }.isFailure)
        clock.clear()
        assertNull(clock.now())
    }

    @Test fun missingQueryNeverReleasesAnAcknowledgedSendOrAnotherScope() {
        val pending = RemotePendingSend("id", "session", "same", "{}", scope = "one")
        assertTrue(pending.unacknowledgedIn("one"))
        assertFalse(pending.unacknowledgedIn("two"))
        assertFalse(pending.copy(scope = null).unacknowledgedIn(null))
        for (status in listOf("accepted", "received", "reconciling", "applied", "expired", "rejected")) {
            assertFalse(pending.copy(status = status).unacknowledgedIn("one"))
        }
        assertFalse(pending.copy(statusVersion = "1").unacknowledgedIn("one"))
        assertTrue(RemoteCommandSubmissionPolicy.isMissing(RemoteApiException(404, 47016, "missing")))
        assertFalse(RemoteCommandSubmissionPolicy.isMissing(RemoteApiException(404, 47017, "unsupported")))
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteApiException(429, -1, "busy")))
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteApiException(408, -1, "unknown")))
        assertTrue(RemoteCommandSubmissionPolicy.shouldReconcile(RemoteApiException(409, 47043, "bound")))
    }

    @Test fun modelAndAgentConflictsRequireAReadNotANewCommand() {
        for (code in listOf(47028, 47029, 47041, 47042))
            assertTrue(RemoteInputConflict.refreshCatalog(RemoteApiException(409, code, "conflict")))
        assertTrue(RemoteInputConflict.refreshCatalog(null, "MODEL_VERSION_CONFLICT"))
        assertFalse(RemoteInputConflict.refreshCatalog(47033, null))
        assertFalse(RemoteInputConflict.refreshCatalog(47043, null))
    }

    @Test fun sameInstallationSharesOnlyAnInflightRegistration() {
        val key = listOf("android", "fixture")
        val started = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val calls = AtomicInteger()
        fun register() = RemoteRegistration.coalesce(key) {
            calls.incrementAndGet()
            started.countDown()
            check(finish.await(5, TimeUnit.SECONDS))
            JSONObject().put("deviceId", "device")
        }
        val first = thread { register() }
        assertTrue(started.await(5, TimeUnit.SECONDS))
        val second = thread { register() }
        val until = System.nanoTime() + TimeUnit.SECONDS.toNanos(3)
        while (second.state != Thread.State.WAITING && second.isAlive && System.nanoTime() < until) Thread.yield()
        finish.countDown()
        first.join()
        second.join()
        assertEquals(1, calls.get())
        assertEquals("device", register().getString("deviceId"))
        assertEquals(2, calls.get())
        assertTrue(runCatching { RemoteRegistration.coalesce(key) { error("offline") } }.isFailure)
        assertEquals("device", register().getString("deviceId"))
    }

    @Test fun databaseAdmissionCooldownIsNotASettingsConflict() {
        val gate = RemoteSnapshotRetryCoordinator { _, _ -> {} }
        val key = RemoteSnapshotRetryCoordinator.Key("owner", "session", 1, 1)
        assertEquals(65_000, gate.rateLimitDelay(key,
            RemoteApiException(503, 47003, "busy", retryAfterMs = 65_000), true))
        assertNull(gate.rateLimitDelay(key, RemoteApiException(409, 47003, "disabled"), true))
    }
}
