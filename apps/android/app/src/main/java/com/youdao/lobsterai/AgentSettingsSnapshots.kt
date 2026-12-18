package com.youdao.lobsterai

import android.os.SystemClock
import kotlinx.coroutines.*
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import kotlin.coroutines.coroutineContext

internal data class AgentSettingsSnapshot(val data: JSONObject, val binding: JSONObject, val deadline: Long, val epoch: Int) {
    fun matches(caps: JSONObject, currentEpoch: Int): Boolean {
        val fresh = caps.optJSONObject("binding") ?: return false
        return epoch == currentEpoch && SystemClock.elapsedRealtime() < deadline &&
            listOf("id", "version", "accountEpoch").all { !fresh.isNull(it) && fresh.optString(it) == binding.optString(it) }
    }
}

/** The overview and a newly opened detail can await the same authorized desktop read. */
internal class AgentSettingsReader(private val scope: CoroutineScope) {
    private data class Key(val section: String, val epoch: Int, val bindingId: String, val version: String, val account: String)
    private val inFlight = mutableMapOf<Key, Deferred<Result<AgentSettingsSnapshot>>>()

    fun clear() {
        val pending = inFlight.values.toList()
        inFlight.clear()
        pending.forEach { it.cancel() }
    }

    suspend fun read(client: AgentSettingsClient, deviceId: String, agentId: String, section: String,
        caps: JSONObject, epoch: Int): AgentSettingsSnapshot {
        val binding = caps.getJSONObject("binding")
        val key = Key(section, epoch, binding.getString("id"), binding.getString("version"), binding.getString("accountEpoch"))
        val pending = inFlight[key] ?: scope.async {
            try {
                Result.success(withTimeout(65_000) { readAgentSettingsSnapshot(client, deviceId, agentId, section, caps, epoch) })
            } catch (e: CancellationException) {
                if (e !is TimeoutCancellationException) throw e
                Result.failure(e)
            } catch (e: Exception) { Result.failure(e) }
        }.also { started ->
            inFlight[key] = started
            started.invokeOnCompletion { scope.launch { if (inFlight[key] === started) inFlight.remove(key) } }
        }
        try {
            return pending.await().getOrThrow()
        } finally {
            if (pending.isCompleted && inFlight[key] === pending) inFlight.remove(key)
        }
    }
}

private suspend fun readAgentSettingsSnapshot(client: AgentSettingsClient, deviceId: String, agentId: String,
    section: String, caps: JSONObject, epoch: Int): AgentSettingsSnapshot {
    check(client.isReady && client.connectionEpoch == epoch) { "CONNECTION_NOT_READY" }
    val binding = caps.getJSONObject("binding")
    val now = Instant.parse(caps.getString("serverTime"))
    val serverClockReceived = SystemClock.elapsedRealtime()
    val read = JSONObject().put("schemaVersion", 1).put("operationId", UUID.randomUUID().toString())
        .put("type", "read").put("section", section)
        .put("bindingId", binding.getString("id")).put("bindingVersion", binding.getString("version"))
        .put("accountEpoch", binding.getString("accountEpoch"))
        .put("issuedAt", now.toString()).put("expiresAt", now.plusSeconds(60).toString())
    var op = withContext(Dispatchers.IO) { client.submitAgentSettings(deviceId, agentId, read) }
    while (true) {
        coroutineContext.ensureActive(); check(client.connectionEpoch == epoch && client.isReady) { "CONNECTION_NOT_READY" }
        check(op.optString("operationId") == read.getString("operationId") && op.optString("type") == "read" && op.optString("section") == section)
        when (op.optString("status")) {
            "accepted", "claimed", "applying", "reconciling" -> {
                delay(op.optLong("pollAfterMs", 1500).coerceIn(1500, 5000))
                op = withContext(Dispatchers.IO) { client.agentSettingsOperation(read.getString("operationId")) }
            }
            "succeeded" -> {
                check(!op.optBoolean("resultExpired")) { "EXPIRED" }
                val result = op.optJSONObject("result") ?: error(op.optString("resultUnavailableReason", "UNKNOWN"))
                RemoteAgentSettingsValidation.content(result, section)
                val serverNow = now.plusMillis(SystemClock.elapsedRealtime() - serverClockReceived)
                val lifetime = result.optString("expiresAt").takeIf { it.isNotBlank() && it != "null" }?.let { expiry ->
                    runCatching { java.time.Duration.between(serverNow, Instant.parse(expiry)).toMillis() }.getOrNull()
                } ?: 300_000
                check(lifetime > 0) { "EXPIRED" }
                return AgentSettingsSnapshot(result, binding, SystemClock.elapsedRealtime() + lifetime.coerceAtMost(300_000), epoch)
            }
            else -> error(op.optJSONObject("error")?.optString("reason") ?: "UNKNOWN")
        }
    }

}

internal suspend fun prefetchAgentSettings(client: AgentSettingsClient, deviceId: String, agentId: String,
    cache: MutableMap<String, AgentSettingsSnapshot>, reader: AgentSettingsReader) {
    val epoch = client.connectionEpoch
    val caps = try {
        withTimeout(8000) { withContext(Dispatchers.IO) { client.agentSettingsCapabilities(deviceId, agentId) } }
    } catch (e: CancellationException) {
        if (e !is TimeoutCancellationException) throw e
        cache.clear()
        return
    } catch (_: Exception) { cache.clear(); return }
    for (section in RemoteAgentSettingsSection.entries) {
        if (!client.isReady || epoch != client.connectionEpoch) { cache.clear(); return }
        try {
            withTimeout(65_000) {
                RemoteAgentSettingsValidation.capabilities(caps, deviceId, agentId, section.wire)
                val fresh = withContext(Dispatchers.IO) { client.agentSettingsCapabilities(deviceId, agentId) }
                RemoteAgentSettingsValidation.capabilities(fresh, deviceId, agentId, section.wire)
                if (cache[section.wire]?.matches(fresh, epoch) == true) return@withTimeout
                val result = reader.read(client, deviceId, agentId, section.wire, fresh, epoch)
                ensureActive()
                val current = withContext(Dispatchers.IO) { client.agentSettingsCapabilities(deviceId, agentId) }
                RemoteAgentSettingsValidation.capabilities(current, deviceId, agentId, section.wire)
                if (client.isReady && result.matches(current, client.connectionEpoch)) cache[section.wire] = result
            }
        } catch (e: CancellationException) {
            if (e !is TimeoutCancellationException) throw e
        } catch (_: Exception) { cache.remove(section.wire) }
    }
}
