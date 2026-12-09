package com.youdao.lobsterai

internal data class RemoteCatalogRefreshPlan(
    val full: Boolean = false, val sessions: Boolean = false,
    val agents: Set<String> = emptySet(), val models: Set<String> = emptySet(),
    val sessionIdsByDevice: Map<String, Set<String>> = emptyMap(),
) {
    val prompt: Boolean get() = full || agents.isNotEmpty() || models.isNotEmpty()
    fun merged(other: RemoteCatalogRefreshPlan) = RemoteCatalogRefreshPlan(
        full || other.full, sessions || other.sessions, agents + other.agents, models + other.models,
        (sessionIdsByDevice.keys + other.sessionIdsByDevice.keys).associateWith {
            sessionIdsByDevice[it].orEmpty() + other.sessionIdsByDevice[it].orEmpty()
        })
    companion object {
        fun hint(deviceId: String?, resource: String?, sessionId: String? = null): RemoteCatalogRefreshPlan =
            if (deviceId.isNullOrBlank()) RemoteCatalogRefreshPlan(full = true) else when (resource) {
                null, "sessions" -> if (sessionId.isNullOrBlank()) RemoteCatalogRefreshPlan(sessions = true)
                    else RemoteCatalogRefreshPlan(sessionIdsByDevice = mapOf(deviceId to setOf(sessionId)))
                "agents" -> RemoteCatalogRefreshPlan(agents = setOf(deviceId))
                "models" -> RemoteCatalogRefreshPlan(models = setOf(deviceId))
                else -> RemoteCatalogRefreshPlan(full = true)
            }
    }
}

/** Known changes refresh their Agent; unknown/deleted rows retain the broad recovery path. */
internal object RemoteCatalogTargets {
    fun affectsHistory(plan: RemoteCatalogRefreshPlan, deviceId: String?, agentId: String?,
                       known: List<RemoteSessionSummary>): Boolean {
        if (plan.full || plan.sessions || plan.sessionIdsByDevice.isEmpty() || deviceId == null) return true
        val ids = plan.sessionIdsByDevice[deviceId] ?: return false
        if (agentId == null) return true
        val affected = agents(ids, known.filter { it.deviceId == deviceId }) ?: return true
        return agentId in affected
    }

    fun agents(ids: Set<String>, known: List<RemoteSessionSummary>): Set<String>? {
        val rows = known.associateBy { it.id }
        if (ids.any { it !in rows }) return null
        return ids.map { rows.getValue(it).agentId ?: "main" }.toSet()
    }
}

/** Shared HTTP backoff for partial reads and 47014. Commands, history and WebSocket stay independent. */
internal class RemoteSnapshotRetryCoordinator(private val schedule: (Long, () -> Unit) -> (() -> Unit)) {
    data class Key(val ownerId: String, val sessionId: String, val detailEpoch: Int, val connectionEpoch: Int)
    private var partialVersion: Triple<Key, RemoteReadViewVersion?, RemoteReadViewState>? = null
    private var multiplier = 1
    private var partialWait = false
    private var pending: Key? = null
    private var revision = 0L
    private var cancelScheduled: (() -> Unit)? = null
    fun isWaiting(key: Key) = pending == key
    fun partialDelay(key: Key, view: RemoteReadViewResult): Int {
        val version = Triple(key, view.version, view.state)
        multiplier = if (partialVersion == version) (multiplier * 2).coerceAtMost(64) else 1
        partialVersion = version
        val base = view.retryAfterMs.coerceIn(1_000, 10_000)
        val activeInterval = view.page.session?.let { RemoteDetailRefreshPolicy.intervalMillis(it, view.page.items) }
        return (base * multiplier).coerceAtMost(maxOf(base, activeInterval ?: 60_000L)).toInt()
    }

    fun resetPartial() {
        partialVersion = null
        if (partialWait) cancel()
    }

    fun wait(key: Key, retryAfterMs: Int?, retry: () -> Unit) = wait(key, retryAfterMs, false, retry)

    fun wait(key: Key, retryAfterMs: Int?, partial: Boolean, retry: () -> Unit) {
        if (isWaiting(key)) return
        clearTimer()
        partialWait = partial
        pending = key
        val expected = revision
        cancelScheduled = schedule((retryAfterMs?.toLong() ?: 1_000L).coerceAtLeast(500L)) {
            if (revision == expected && pending == key) {
                pending = null
                partialWait = false
                cancelScheduled = null
                retry()
            }
        }
    }
    fun cancel() {
        partialVersion = null
        clearTimer()
    }

    private fun clearTimer() {
        partialWait = false
        revision++
        pending = null
        cancelScheduled?.invoke()
        cancelScheduled = null
    }
}
