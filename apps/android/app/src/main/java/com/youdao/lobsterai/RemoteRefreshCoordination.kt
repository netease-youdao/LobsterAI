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

/** Shared HTTP backoff for partial reads, 47014 and rate-limited snapshots. Commands, history and WebSocket stay independent. */
internal class RemoteSnapshotRetryCoordinator(private val schedule: (Long, () -> Unit) -> (() -> Unit)) {
    data class Key(val ownerId: String, val sessionId: String, val detailEpoch: Int, val connectionEpoch: Int)
    private var rateLimitKey: Key? = null
    private var rateLimitAttempts = 0
    private var manualRetryKey: Key? = null
    private var partialVersion: Triple<Key, RemoteReadViewVersion?, RemoteReadViewState>? = null
    private var multiplier = 1
    private var staleKey: Key? = null
    private var staleAttempts = 0
    private var projection: Pair<Key, RemoteDetailReadWait>? = null
    private var projectionAttempts = 0
    private var partialWait = false
    private var pending: Key? = null
    private var revision = 0L
    private var cancelScheduled: (() -> Unit)? = null
    fun isWaiting(key: Key) = pending == key
    fun requiresManualRetry(key: Key) = manualRetryKey == key

    // Sharing the realtime batch must not bring a throttled read forward or replay a receipt.
    fun appliedRefresh(key: Key, previous: RemotePendingSend, updated: RemotePendingSend,
                       current: () -> Boolean): (() -> Boolean)? {
        if (updated.status != "applied" || !previous.sameRequest(updated) || updated.sessionId != key.sessionId ||
            previous.status == "applied" && previous.runId == updated.runId) return null
        return { current() && !isWaiting(key) && !requiresManualRetry(key) }
    }

    fun resetRateLimit() {
        manualRetryKey = null
        rateLimitKey = null
        rateLimitAttempts = 0
    }

    // Only a failed read consumes the budget. Polls and socket hints share its timer.
    fun rateLimitDelay(key: Key, error: RemoteApiException, hasLiveContent: Boolean): Int? {
        if (!error.isReadThrottled) return null
        if (rateLimitKey != key) {
            resetRateLimit()
            rateLimitKey = key
        }
        if (rateLimitAttempts >= 3 || (error.code != 47011 && error.code != -1 && !(error.httpStatus == 503 && error.code == 47003)) ||
            error.retryable == false || error.limitKind in setOf(
                "mobile_connections", "device_reconnect_cooldown", "device_connection_closing")) {
            // Marking the detail stale normally starts a six-second poll. Do not restart it here.
            manualRetryKey = key
            return null
        }
        // Initial loads and cache-only views keep their visible recovery UI.
        if (!hasLiveContent && (error.retryAfterMs ?: 0) <= 0) return null
        val delay = 2_000 shl rateLimitAttempts
        rateLimitAttempts++
        return maxOf(delay, error.retryAfterMs ?: 0)
    }

    fun partialDelay(key: Key, view: RemoteReadViewResult): Int {
        val version = Triple(key, view.version, view.state)
        multiplier = if (partialVersion == version) (multiplier * 2).coerceAtMost(64) else 1
        partialVersion = version
        val base = view.retryAfterMs.coerceIn(1_000, 10_000)
        val activeInterval = view.page.session?.let { RemoteDetailRefreshPolicy.intervalMillis(it, view.page.items) }
        return (base * multiplier).coerceAtMost(maxOf(base, activeInterval ?: 60_000L)).toInt()
    }

    fun projectionDelay(key: Key, reason: RemoteDetailReadWait, retryAfter: Int?): Int {
        val next = key to reason
        if (projection != next) {
            projection = next
            projectionAttempts = 0
        }
        val floor = 1_000 shl (projectionAttempts - 2).coerceAtLeast(0)
        projectionAttempts = (projectionAttempts + 1).coerceAtMost(6)
        return maxOf(floor, retryAfter ?: 0)
    }

    fun staleDelay(key: Key): Int {
        if (staleKey != key) {
            staleKey = key
            staleAttempts = 0
        }
        val delay = 1_000 shl staleAttempts
        staleAttempts = (staleAttempts + 1).coerceAtMost(5)
        return delay
    }

    fun resetPartial() {
        staleKey = null
        projection = null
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
        resetRateLimit()
        staleKey = null
        projection = null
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

/** Device lists may be read simultaneously from home, history and detail. */
internal class RemoteDeviceReads {
    private var request = 0L
    private var applied = 0L
    private var epoch = -1
    private var snapshot: RemoteDesktopSnapshot? = null

    @Synchronized fun begin() = ++request

    // The caller holds the identity lock and has already checked the connection epoch.
    @Synchronized fun finish(connection: Int, serial: Long, result: RemoteDesktopSnapshot): RemoteDesktopSnapshot {
        if (connection == epoch && serial < applied) return checkNotNull(snapshot)
        val previous = snapshot?.takeIf { epoch == connection }?.items?.associateBy { it.id }.orEmpty()
        val devices = result.items.map { item ->
            val old = previous[item.id] ?: return@map item
            if ((RemoteSessionReadState.compare(item.metadataVersion, old.metadataVersion) ?: 0) >= 0) return@map item
            // Keep the newer display metadata only. Never infer access, presence or controls from it.
            item.copy(name = old.name, hostName = old.hostName, instanceLabel = old.instanceLabel,
                platform = old.platform, appVersion = old.appVersion, metadataVersion = old.metadataVersion)
        }
        val latest = if (result.items == devices) result else result.copy(items = devices)
        epoch = connection
        applied = serial
        snapshot = latest
        return latest
    }
}

internal typealias RemoteCommandReadGate = RemoteGetGate<RemoteCommandResult>

/** Only share an in-flight read and its cooldown. Never cache completed responses. */
internal class RemoteGetGate<T>(
    private val throttle: (RemoteApiException) -> Boolean = { it.isReadThrottled },
    private val now: () -> Long = { System.nanoTime() / 1_000_000 },
) {
    private data class Cooldown(val until: Long, val attempts: Int, val error: RemoteApiException)
    private val cooldowns = linkedMapOf<Pair<Int, String>, Cooldown>()
    private val reads = java.util.concurrent.ConcurrentHashMap<Pair<Int, String>, java.util.concurrent.FutureTask<T>>()

    fun throttled(epoch: Int, id: String, failure: RemoteApiException) = synchronized(cooldowns) {
        val key = epoch to id
        val prior = cooldowns[key]
        val attempts = ((prior?.attempts ?: 0) + 1).coerceAtMost(5)
        val until = now() + maxOf(1_000L shl attempts, failure.retryAfterMs?.toLong() ?: 0L)
        cooldowns[key] = Cooldown(maxOf(until, prior?.until ?: until), attempts, failure)
        if (cooldowns.size > 128) cooldowns.remove(cooldowns.keys.first())
    }

    fun read(epoch: Int, id: String, get: () -> T): T {
        val key = epoch to id
        val task = java.util.concurrent.FutureTask {
            val prior = synchronized(cooldowns) { cooldowns[key] }
            if (prior != null && prior.until > now()) {
                val error = prior.error
                throw RemoteApiException(error.httpStatus, error.code, error.message.orEmpty(), error.reasonDetail,
                    (prior.until - now()).coerceIn(1, Int.MAX_VALUE.toLong()).toInt(),
                    error.reason, error.retryable, error.limitKind)
            }
            try {
                get().also { synchronized(cooldowns) { if (cooldowns[key] === prior) cooldowns.remove(key) } }
            } catch (failure: RemoteApiException) {
                if (throttle(failure)) throttled(epoch, id, failure)
                throw failure
            }
        }
        val inFlight = reads.putIfAbsent(key, task)
        try {
            if (inFlight == null) task.run()
            return (inFlight ?: task).get()
        } catch (error: java.util.concurrent.ExecutionException) {
            throw error.cause ?: error
        } finally {
            if (inFlight == null) reads.remove(key, task)
        }
    }
}
