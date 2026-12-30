package com.youdao.lobsterai

import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AgentSettingsReadOrderingTest {
    private val target = RemoteSyncTarget(1, "space", "4")
    private fun server(vararg values: String) = JSONObject().put("capabilities", JSONArray(values.toList()))
    private fun response(generation: String) = JSONObject().put("version", 1)
        .put("dataSpaceId", "space").put("dataGeneration", generation)

    @Test fun targetMismatchTakesPrecedenceOverMissingFeatureAndNeverStartsSecondGet() {
        for (advertisement in listOf(server().put("syncTarget", response("3")),
            server("sync_target_v1"), server("agent_settings_v1").put("syncTarget", "malformed"))) {
            val failure = runCatching {
                readAgentSettingsCapabilities(target, {}, { advertisement }, { error("unexpected second request") })
            }.exceptionOrNull()
            assertEquals("CONNECTION_NOT_READY", failure?.message)
        }
        val unavailable = runCatching {
            readAgentSettingsCapabilities(target, {}, { server().put("syncTarget", response("4")) },
                { error("unexpected second request") })
        }.exceptionOrNull()
        assertEquals("SERVER_SETTINGS_UNAVAILABLE", unavailable?.message)
    }

    @Test fun onlyLegacyPairsWithoutTargetsAndMatchingTargetPairsCanStartTheSecondRead() {
        for ((bound, advertisement) in listOf(null to server("agent_settings_v1"),
            null to server("agent_settings_v1").put("syncTarget", JSONObject.NULL),
            target to server("sync_target_v1", "agent_settings_v1").put("syncTarget", response("4")))) {
            val received = JSONObject()
            var calls = 0
            val result = readAgentSettingsCapabilities(bound, {}, { advertisement }, { calls++; received })
            assertSame(received, result)
            assertEquals(1, calls)
        }
    }

    @Test fun boundConnectionRejectsMissingNullAndMalformedTargetsBeforeSettingsRead() {
        val responses = listOf(server(), server("agent_settings_v1"), server("sync_target_v1", "agent_settings_v1"),
            server("agent_settings_v1").put("syncTarget", JSONObject.NULL),
            server("agent_settings_v1").put("syncTarget", response("4").put("version", "1")),
            server("agent_settings_v1").put("syncTarget", response("4").put("dataGeneration", 4)),
            server("agent_settings_v1").put("syncTarget", response("4").put("dataSpaceId", "other")))
        for (advertisement in responses) {
            var calls = 0
            val failure = runCatching {
                readAgentSettingsCapabilities(target, {}, { advertisement }, { calls++; JSONObject() })
            }.exceptionOrNull()
            assertEquals(0, calls)
            assertEquals("CONNECTION_NOT_READY", failure?.message)
        }
    }

    @Test fun legacyConnectionRejectsAdvertisedOrUnexpectedTargets() {
        for (advertisement in listOf(server("sync_target_v1", "agent_settings_v1"),
            server("agent_settings_v1").put("syncTarget", response("4")))) {
            val failure = runCatching {
                readAgentSettingsCapabilities(null, {}, { advertisement }, { error("unexpected second request") })
            }.exceptionOrNull()
            assertEquals("CONNECTION_NOT_READY", failure?.message)
        }
    }

    @Test fun connectionChangesDiscardOldSuccessAndOldFailureOnEitherHop() {
        for (changedAt in 1..2) for (throws in listOf(true, false)) {
            var current = true
            var requests = 0
            fun fetch(): JSONObject {
                if (++requests == changedAt) {
                    current = false
                    if (throws) throw RemoteApiException(403, 47202, "old grant")
                }
                return server("agent_settings_v1").put("syncTarget", response("4"))
            }
            val failure = runCatching {
                readAgentSettingsCapabilities(target, { check(current) { "CONNECTION_NOT_READY" } }, ::fetch, ::fetch)
            }.exceptionOrNull()
            assertEquals("CONNECTION_NOT_READY", failure?.message)
            assertEquals(changedAt, requests)
        }
    }

    @Test fun staleAccessFailureCannotInvalidateRefreshedPreviewsEvenAtSameRevision() {
        val old = AgentSettingsSnapshot(JSONObject(), JSONObject(), Long.MAX_VALUE, 2)
        val current = old.copy()
        val cache = mutableMapOf("identity" to old, "model" to old)
        val original = cache.toMap()
        cache["identity"] = current
        cache["memory"] = current
        removeCheckedAgentSettings(cache, original)
        assertSame(current, cache["identity"])
        assertSame(current, cache["memory"])
        assertFalse("model" in cache)
    }

    @Test fun changingAccountSuppressesOldDenialAndStopsAllAccessRetries() = runBlocking {
        var current = true
        var calls = 0
        val failure = runCatching {
            awaitAgentSettingsCapabilities("d", "a", "identity", listOf(1), validConnection = { current }) {
                calls++
                current = false
                throw RemoteApiException(403, 47202, "old grant")
            }
        }.exceptionOrNull()
        assertEquals("CONNECTION_NOT_READY", failure?.message)
        assertEquals(1, calls)
    }

    @Test fun delayedPrefetchFailureDoesNotClearANewerAuthorizedResult() = runBlocking {
        val started = kotlinx.coroutines.CompletableDeferred<Unit>()
        val release = java.util.concurrent.CountDownLatch(1)
        val client = object : AgentSettingsClient {
            override val connectionEpoch = 1
            override val isReady = true
            override fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject {
                started.complete(Unit)
                check(release.await(5, java.util.concurrent.TimeUnit.SECONDS))
                throw RemoteApiException(503, 47200, "temporary")
            }
            override fun agentSettingsModels(deviceId: String) = emptyList<RemoteModelCatalogItem>()
            override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject =
                error("unexpected operation")
            override fun agentSettingsOperation(id: String): JSONObject = error("unexpected poll")
            override fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog? = null
        }
        val old = AgentSettingsSnapshot(JSONObject(), JSONObject(), Long.MAX_VALUE, 1)
        val current = old.copy()
        val cache = mutableMapOf("identity" to old, "model" to old)
        val reader = AgentSettingsReader(this)
        val task = launch { prefetchAgentSettings(client, "d", "main", cache, reader) }
        try {
            kotlinx.coroutines.withTimeout(3_000) { started.await() }
            cache["identity"] = current
        } finally {
            release.countDown()
        }
        task.join()
        assertSame(current, cache["identity"])
        assertFalse("model" in cache)
    }

    @Test fun secondHopCannotReturnAnotherTargetAndCurrentDenialStaysSpecific() {
        val valid = server("agent_settings_v1").put("syncTarget", response("4"))
        val crossed = runCatching {
            readAgentSettingsCapabilities(target, {}, { valid }, { JSONObject().put("syncTarget", response("5")) })
        }.exceptionOrNull()
        assertEquals("CONNECTION_NOT_READY", crossed?.message)
        val denied = RemoteApiException(403, 47202, "withdrawn")
        val surfaced = runCatching { readAgentSettingsCapabilities(target, {}, { valid }, { throw denied }) }
        assertSame(denied, surfaced.exceptionOrNull())
    }
}
