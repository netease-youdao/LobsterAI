package com.youdao.lobsterai

import android.os.SystemClock
import kotlinx.coroutines.*
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import kotlin.coroutines.coroutineContext

internal data class AgentSettingsSnapshot(val data: JSONObject, val binding: JSONObject, val deadline: Long,
    val epoch: Int, val scope: String? = null) {
    fun matches(caps: JSONObject, currentEpoch: Int, currentScope: String?, now: Long = SystemClock.elapsedRealtime()): Boolean {
        val fresh = caps.optJSONObject("binding") ?: return false
        return epoch == currentEpoch && scope == currentScope && now < deadline &&
            listOf("id", "version", "accountEpoch").all { !fresh.isNull(it) && fresh.optString(it) == binding.optString(it) }
    }
}

/** The overview and a newly opened detail can await the same authorized desktop read. */
internal class AgentSettingsReader(private val scope: CoroutineScope, val elapsed: () -> Long = { SystemClock.elapsedRealtime() }) {
    private data class Key(val section: String, val epoch: Int, val scope: String?,
        val bindingId: String, val version: String, val account: String)
    private val inFlight = mutableMapOf<Key, Deferred<Result<AgentSettingsSnapshot>>>()

    fun clear() {
        val pending = inFlight.values.toList()
        inFlight.clear()
        pending.forEach { it.cancel() }
    }

    suspend fun read(client: AgentSettingsClient, deviceId: String, agentId: String, section: String,
        caps: JSONObject, epoch: Int, readScope: String?): AgentSettingsSnapshot {
        val binding = caps.getJSONObject("binding")
        val key = Key(section, epoch, readScope, binding.getString("id"), binding.getString("version"), binding.getString("accountEpoch"))
        val pending = inFlight[key] ?: scope.async {
            try {
                Result.success(withTimeout(65_000) { readAgentSettingsSnapshot(client, deviceId, agentId, section, caps, epoch, key.scope, elapsed) })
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
    section: String, caps: JSONObject, epoch: Int, scope: String?, elapsed: () -> Long): AgentSettingsSnapshot {
    fun requireCurrent() {
        check(client.isReady && client.connectionEpoch == epoch && client.settingsReadScope == scope) { "CONNECTION_NOT_READY" }
    }
    requireCurrent()
    val binding = caps.getJSONObject("binding")
    val now = Instant.parse(caps.getString("serverTime"))
    val serverClockReceived = elapsed()
    val read = JSONObject().put("schemaVersion", 1).put("operationId", UUID.randomUUID().toString())
        .put("type", "read").put("section", section)
        .put("bindingId", binding.getString("id")).put("bindingVersion", binding.getString("version"))
        .put("accountEpoch", binding.getString("accountEpoch"))
        .put("issuedAt", now.toString()).put("expiresAt", now.plusSeconds(60).toString())
    var op = withContext(Dispatchers.IO) { requireCurrent(); client.submitAgentSettings(deviceId, agentId, read) }
    while (true) {
        coroutineContext.ensureActive(); requireCurrent()
        check(op.optString("operationId") == read.getString("operationId") && op.optString("type") == "read" && op.optString("section") == section)
        when (op.optString("status")) {
            "accepted", "claimed", "applying", "reconciling" -> {
                delay(op.optLong("pollAfterMs", 1500).coerceIn(1500, 5000))
                op = withContext(Dispatchers.IO) { requireCurrent(); client.agentSettingsOperation(read.getString("operationId")) }
            }
            "succeeded" -> {
                check(!op.optBoolean("resultExpired")) { "EXPIRED" }
                val result = op.optJSONObject("result") ?: error(op.optString("resultUnavailableReason", "UNKNOWN"))
                RemoteAgentSettingsValidation.content(result, section)
                val serverNow = now.plusMillis(elapsed() - serverClockReceived)
                val lifetime = result.optString("expiresAt").takeIf { it.isNotBlank() && it != "null" }?.let { expiry ->
                    runCatching { java.time.Duration.between(serverNow, Instant.parse(expiry)).toMillis() }.getOrNull()
                } ?: 300_000
                check(lifetime > 0) { "EXPIRED" }
                return AgentSettingsSnapshot(result, binding, elapsed() + lifetime.coerceAtMost(300_000), epoch, scope)
            }
            else -> error(op.optJSONObject("error")?.optString("reason") ?: "UNKNOWN")
        }
    }

}

/** An old authorization check can only evict the exact previews it inspected. */
internal fun removeCheckedAgentSettings(cache: MutableMap<String, AgentSettingsSnapshot>,
    checked: Map<String, AgentSettingsSnapshot>, stale: (String, AgentSettingsSnapshot) -> Boolean = { _, _ -> true }) {
    for ((key, snapshot) in checked) {
        if (cache[key] === snapshot && stale(key, snapshot)) cache.remove(key)
    }
}

internal suspend fun prefetchAgentSettings(client: AgentSettingsClient, deviceId: String, agentId: String,
    cache: MutableMap<String, AgentSettingsSnapshot>, reader: AgentSettingsReader) {
    val epoch = client.connectionEpoch
    val scope = client.settingsReadScope
    fun current() = client.isReady && client.connectionEpoch == epoch && client.settingsReadScope == scope
    val checked = cache.toMutableMap()
    suspend fun authorize() = withContext(Dispatchers.IO) {
        check(current()) { "CONNECTION_NOT_READY" }
        client.agentSettingsCapabilities(deviceId, agentId)
    }
    var caps = try {
        withTimeout(8000) { authorize() }
    } catch (e: CancellationException) {
        if (e !is TimeoutCancellationException) throw e
        removeCheckedAgentSettings(cache, checked)
        return
    } catch (_: Exception) { removeCheckedAgentSettings(cache, checked); return }
    for (section in RemoteAgentSettingsSection.entries) {
        if (!current()) { removeCheckedAgentSettings(cache, checked); return }
        if (cache[section.wire] !== checked[section.wire]) continue
        val key = section.wire
        if (runCatching { RemoteAgentSettingsValidation.capabilities(caps, deviceId, agentId, key) }.isFailure) {
            cache.remove(key)
            continue
        }
        if (cache[key]?.matches(caps, epoch, scope, reader.elapsed()) == true) continue
        try {
            withTimeout(65_000) {
                val result = reader.read(client, deviceId, agentId, key, caps, epoch, scope)
                ensureActive()
                // The post-read authorization check is also the next section's preflight.
                caps = authorize()
                RemoteAgentSettingsValidation.capabilities(caps, deviceId, agentId, key)
                check(current()) { "CONNECTION_NOT_READY" }
                if (cache[key] === checked[key] && result.matches(caps, epoch, scope, reader.elapsed())) {
                    cache[key] = result
                    checked[key] = result
                }
            }
        } catch (e: Exception) {
            if (e is CancellationException && e !is TimeoutCancellationException) throw e
            // Do not repeat a failed request for every remaining section or reuse stale authorization.
            removeCheckedAgentSettings(cache, checked)
            return
        }
    }
}
