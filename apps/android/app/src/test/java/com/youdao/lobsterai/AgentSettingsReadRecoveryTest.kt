package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class AgentSettingsReadRecoveryTest {
    private fun caps(): JSONObject {
        val sections = JSONObject()
        RemoteAgentSettingsSection.entries.forEach { sections.put(it.wire, JSONObject().put("readable", true)) }
        return JSONObject("""{"schemaVersion":1,"deviceId":"d","agentId":"a","supported":true,"online":true,
            "binding":{"id":"b","version":"1","accountEpoch":"1"},"serverTime":"2026-12-30T05:36:27Z"}""")
            .put("sections", sections)
    }

    @Test fun retryOnlyTransientCapabilityReadsOnce() = runBlocking {
        for (status in listOf(429, 500)) for (recover in listOf(true, false)) {
            var calls = 0
            val result = runCatching {
                awaitAgentSettingsCapabilities("d", "a", "identity", listOf(1, 1, 1), validConnection = { true },
                    pause = { assertEquals(2_000L, it) }) {
                    if (++calls == 1 || !recover) throw RemoteApiException(status, -1, "retry")
                    caps()
                }
            }
            assertEquals(2, calls)
            assertEquals(recover, result.isSuccess)
        }
    }

    @Test fun noPollingOnExplicitRefusalIdentityMismatchOrServiceNotReady() = runBlocking {
        for (error in listOf(RemoteApiException(429, 47011, "", retryable = false),
            RemoteApiException(500, -1, "", retryable = false),
            RemoteApiException(403, 47201, "", retryable = false),
            RemoteApiException(503, 47200, "", reason = "SETTINGS_UNAVAILABLE"),
            RemoteApiException(409, 47028, "", reason = "AGENT_UNAVAILABLE"),
            IllegalStateException("CONNECTION_NOT_READY"))) {
            var calls = 0
            val rejected = runCatching {
                awaitAgentSettingsCapabilities("d", "a", "identity", listOf(1, 1), validConnection = { true }) {
                    calls++
                    throw error
                }
            }
            assertSame(error, rejected.exceptionOrNull())
            assertEquals(1, calls)
        }
    }

    @Test fun actualUnavailableAgentIsNotMisclassifiedAsMissingServerFeature() {
        val reason = RemoteAgentSettingsValidation.failureReason(RemoteApiException(409, 47028, "private"))
        assertEquals("AGENT_UNAVAILABLE", reason)
        assertEquals("助手暂不可用", RemoteAgentSettingsValidation.failureTitle(reason))
    }

    @Test fun longestRetryHintWinsAndLongCooldownSurvivesRepeatedRefreshes() = runBlocking {
        for (status in listOf(429, 500)) {
            for ((header, expected) in listOf("1" to 3_000, "4" to 4_000)) {
                var now = 0L
                var calls = 0
                val gate = agentSettingsReads { now }
                val failure = RemoteApiException(status, -1, "limit", retryAfterMs = 3_000, retryable = true)
                    .withRetryAfter(header)
                val result = awaitAgentSettingsCapabilities("d", "a", "identity", validConnection = { true },
                    pause = { assertEquals(expected.toLong(), it); now += it }) {
                    gate.read(1, "d/a") { if (++calls == 1) throw failure else caps() }
                }
                assertNotNull(result)
                assertEquals(2, calls)
            }
            var now = 0L
            var calls = 0
            val gate = agentSettingsReads { now }
            repeat(8) {
                val blocked = runCatching {
                    awaitAgentSettingsCapabilities("d", "a", "identity", validConnection = { true },
                        pause = { fail("Long limits must not hold the page open") }) {
                        gate.read(1, "d/a") { calls++; throw RemoteApiException(status, -1, "").withRetryAfter("60") }
                    }
                }.exceptionOrNull() as RemoteApiException
                assertEquals(60_000 - now.toInt(), blocked.retryAfterMs)
                now += 100L
            }
            assertEquals(1, calls)
            assertNotNull(gate.read(2, "d/a") { caps() })
            assertNotNull(gate.read(1, "d/b") { caps() })
            now = 60_000L
            assertNotNull(gate.read(1, "d/a") { caps() })
        }
    }

    @Test fun identityChangeDuringBackoffDoesNotRetry() = runBlocking {
        var active = true
        var calls = 0
        val failure = runCatching {
            awaitAgentSettingsCapabilities("d", "a", "identity", validConnection = { active },
                pause = { active = false }) {
                calls++
                throw RemoteApiException(429, 47011, "")
            }
        }.exceptionOrNull()
        assertEquals("CONNECTION_NOT_READY", failure?.message)
        assertEquals(1, calls)
    }

    private inner class Fixture(val check: (Int) -> JSONObject) : AgentSettingsClient {
        override val connectionEpoch = 1
        override val isReady = true
        override var settingsReadScope = "scope"
        var checks = 0
        val reads = mutableListOf<String>()
        override fun agentSettingsCapabilities(deviceId: String, agentId: String) = check(++checks)
        override fun agentSettingsModels(deviceId: String) = emptyList<RemoteModelCatalogItem>()
        override fun agentSettingsOperation(id: String): JSONObject = error("unexpected operation lookup")
        override fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog? = null
        override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject {
            assertEquals("read", request.getString("type"))
            reads.add(request.getString("section"))
            val result = JSONObject("""{"revision":"1","documentState":"present","readAt":"2026-12-30T05:36:27Z",
                "value":{"text":"fixture","selectionState":"available","selected":[],"candidates":[]}}""")
            return request.put("status", "succeeded").put("result", result)
        }
    }

    @Test fun overviewSharesAdjacentAuthorizationChecksAndNeverReplaysReads() = runBlocking {
        val client = Fixture { caps() }
        val cache = mutableMapOf<String, AgentSettingsSnapshot>()
        val reader = AgentSettingsReader(this) { 0L }
        prefetchAgentSettings(client, "d", "a", cache, reader)
        val keys = RemoteAgentSettingsSection.entries.map { it.wire }
        assertEquals(keys, client.reads)
        assertEquals(keys.toSet(), cache.keys)
        assertEquals(keys.size + 1, client.checks)
        prefetchAgentSettings(client, "d", "a", cache, reader)
        assertEquals(keys.size + 2, client.checks)
        assertEquals(keys, client.reads)
    }

    @Test fun failedPostReadAuthorizationStopsAllRemainingPrefetch() = runBlocking {
        for (status in listOf(429, 500, 503, 403)) {
            val client = Fixture { if (it > 1) throw RemoteApiException(status, -1, "") else caps() }
            val cache = mutableMapOf<String, AgentSettingsSnapshot>()
            prefetchAgentSettings(client, "d", "a", cache, AgentSettingsReader(this) { 0L })
            assertEquals(2, client.checks)
            assertEquals(listOf("model"), client.reads)
            assertTrue(cache.isEmpty())
        }
    }

    @Test fun firstSectionDeniedDoesNotBlockAuthorizedCollaboration() = runBlocking {
        var revoked = false
        val client = Fixture {
            caps().apply {
                if (revoked) remove("binding")
                for (section in RemoteAgentSettingsSection.entries) getJSONObject("sections")
                    .getJSONObject(section.wire).put("readable", !revoked && section.wire == "collaboration")
            }
        }
        val cache = mutableMapOf<String, AgentSettingsSnapshot>()
        val reader = AgentSettingsReader(this) { 0L }
        prefetchAgentSettings(client, "d", "a", cache, reader)
        assertEquals(setOf("collaboration"), cache.keys)
        assertEquals(2, client.checks)
        revoked = true
        prefetchAgentSettings(client, "d", "a", cache, reader)
        assertTrue(cache.isEmpty())
        assertEquals(listOf("collaboration"), client.reads)
        assertEquals(3, client.checks)
    }

    @Test fun revokedLaterInPrefetchAlsoRemovesThisPassEarlierResults() = runBlocking {
        val client = Fixture { if (it == 3) throw RemoteApiException(403, 47202, "revoked") else caps() }
        val cache = mutableMapOf<String, AgentSettingsSnapshot>()
        prefetchAgentSettings(client, "d", "a", cache, AgentSettingsReader(this) { 0L })
        assertEquals(3, client.checks)
        assertEquals(listOf("model", "collaboration"), client.reads)
        assertTrue(cache.isEmpty())
    }

    @Test fun sameEpochDifferentTargetCannotReuseCachedBindingOrFinishOldPrefetch() = runBlocking {
        lateinit var client: Fixture
        client = Fixture {
            if (it == 2) client.settingsReadScope = "other"
            caps()
        }
        val previous = AgentSettingsSnapshot(JSONObject(), caps().getJSONObject("binding"), 1234L, 1, "old")
        val cache = mutableMapOf("model" to previous)
        prefetchAgentSettings(client, "d", "a", cache, AgentSettingsReader(this) { 0L })
        assertEquals(2, client.checks)
        assertEquals(listOf("model"), client.reads)
        assertTrue(cache.isEmpty())
    }

    @Test fun overlappingChecksShareOneRequestButNeverReuseCompletedAuthorization() {
        val gate = agentSettingsReads()
        val calls = AtomicInteger()
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        fun checkAccess() = gate.read(1, "d/a") {
            calls.incrementAndGet()
            started.countDown()
            check(release.await(5, TimeUnit.SECONDS))
            caps()
        }
        val first = FutureTask(::checkAccess)
        val second = FutureTask(::checkAccess)
        Thread(first).start()
        try {
            assertTrue(started.await(3, TimeUnit.SECONDS))
            val follower = Thread(second).apply { start() }
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
            while (follower.state != Thread.State.WAITING && System.nanoTime() < deadline) Thread.sleep(1)
            assertEquals(Thread.State.WAITING, follower.state)
        } finally { release.countDown() }
        val granted = first.get(3, TimeUnit.SECONDS)
        assertSame(granted, second.get(3, TimeUnit.SECONDS))
        assertEquals(1, calls.get())
        assertNotSame(granted, checkAccess())
        assertEquals(2, calls.get())
    }
}
