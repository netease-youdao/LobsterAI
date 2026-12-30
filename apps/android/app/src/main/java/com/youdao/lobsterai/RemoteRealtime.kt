package com.youdao.lobsterai

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import okhttp3.OkHttpClient
import com.efs.sdk.net.OkHttpInterceptor
import com.efs.sdk.net.OkHttpListener
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.random.Random

/** One foreground socket. WS is an invalidation and replay signal; HTTP snapshots remain authoritative. */
internal class RemoteRealtime(context: Context,
    private val refreshArtifact: ((String, String, String) -> Boolean)? = null,
    private val invalidate: (String, String?, String?, String?) -> Unit) {
    private fun emit(type: String, sessionId: String?, deviceId: String?, resource: String? = null) {
        invalidate(type, sessionId, deviceId, resource)
    }
    private data class PendingSubscription(val sessionId: String, val afterSeq: String, val isolated: Boolean)
    private val handler = Handler(Looper.getMainLooper())
    private val connectivity = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            handler.post {
                if (!active) return@post
                if (!ready && !blocked) recoverReads()
                if (waitingForNetwork) { waitingForNetwork = false; connect() }
            }
        }
    }
    private var networkListening = false
    private var waitingForNetwork = false
    private val http = OkHttpClient.Builder()
        .eventListenerFactory(OkHttpListener.get())
        .addNetworkInterceptor(OkHttpInterceptor())
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private var client: RemoteDevicesClient? = null
    private var clientEpoch = -1
    private var readScope: String? = null
    private var socket: WebSocket? = null
    private var generation = 0
    private var active = false
    private var ready = false
    val isConnected: Boolean get() = active && ready
    private var blocked = false
    var needsHttpRecovery by mutableStateOf(false)
        private set
    private var retry = 0
    private var authorizationChecks = 0
    private var heartbeatInterval = 30_000L
    private var heartbeatTimeout = 90_000L
    private var pingId: String? = null
    private var connectedAt = 0L
    private var sessionId: String? = null
    private var afterSeq: String? = null
    private val pendingSubscriptions = androidx.compose.runtime.mutableStateMapOf<String, PendingSubscription>()
    private var subscriptionRetry: Runnable? = null
    private var subscriptionRetryAttempts = 0
    private var independentSubscriptionsUnavailable = false
    private var catalogSubscriptionRequestId: String? = null
    private var awaitingSnapshotSession: String? = null
    private var recoveryRevision = 0
    private var sessionSubscriptionConfirmed by mutableStateOf(false)
    data class SnapshotToken(val connectionGeneration: Int, val recoveryRevision: Int)
    fun snapshotToken() = SnapshotToken(generation, recoveryRevision)

    /** A non-null seq is returned by the client only after a complete snapshot is persisted.
     * False asks the caller to refresh again when this read predates the current recovery. */
    fun watchSessionAfterSnapshot(id: String, seq: String?, token: SnapshotToken): Boolean {
        if (token != snapshotToken()) return false
        if (awaitingSnapshotSession == id && seq == null) return true
        updateWatchedSession(id, seq, fromSnapshot = true)
        return true
    }

    fun hasActiveSubscription(id: String): Boolean =
        isWatchingSession(id) || pendingSubscriptions.values.any { it.sessionId == id }

    fun isWatchingSession(id: String): Boolean =
        isConnected && sessionSubscriptionConfirmed && sessionId == id && afterSeq != null

    // HTTP may recover long before the socket. Run once per outage, never on the heartbeat.
    private val readFallback = Runnable {
        if (active && !blocked && !ready && !waitingForNetwork)
            client?.resumeSessionReads(clientEpoch, readScope, reconcile = true)
    }

    private fun recoverReads() {
        if (readScope == null) return
        client?.resumeSessionReads(clientEpoch, readScope, reconcile = false)
        handler.removeCallbacks(readFallback)
        handler.postDelayed(readFallback, 5_000)
    }

    fun start(value: RemoteDevicesClient) {
        if (active && client === value && clientEpoch == value.connectionEpoch && readScope == value.sessionReadScope) return
        stop()
        client = value
        clientEpoch = value.connectionEpoch
        readScope = value.sessionReadScope
        active = true
        blocked = false
        authorizationChecks = 0
        if (!networkListening) {
            runCatching { connectivity.registerDefaultNetworkCallback(networkCallback) }
                .onSuccess { networkListening = true }
        }
        connect()
        if (!waitingForNetwork) recoverReads()
    }

    fun stop() {
        active = false
        needsHttpRecovery = false
        if (networkListening) {
            runCatching { connectivity.unregisterNetworkCallback(networkCallback) }
            networkListening = false
        }
        waitingForNetwork = false
        generation++
        ready = false
        handler.removeCallbacksAndMessages(null)
        clearSubscriptionState()
        socket?.close(1000, null)
        socket = null
        client = null
        clientEpoch = -1
        readScope = null
        pingId = null
        catalogSubscriptionRequestId = null
    }

    fun watchSession(id: String?, seq: String?) = updateWatchedSession(id, seq, fromSnapshot = false)

    private fun updateWatchedSession(id: String?, seq: String?, fromSnapshot: Boolean) {
        val recovering = awaitingSnapshotSession == id && id != null
        if (recovering && !fromSnapshot) return
        if (sessionId == id && afterSeq == seq && !recovering) {
            if (fromSnapshot && id != null && ready && !hasActiveSubscription(id) && subscriptionRetry == null) subscribeSession()
            return
        }
        if (sessionId != id) recoveryRevision++
        awaitingSnapshotSession = null
        sessionSubscriptionConfirmed = false
        cancelSubscriptionRetry()
        pendingSubscriptions.clear()
        subscriptionRetryAttempts = 0
        if (sessionId != null && (sessionId != id || seq == null) && ready) send(JSONObject().apply {
            put("type", "unsubscribe"); put("requestId", UUID.randomUUID().toString())
            put("catalog", false); put("sessionIds", JSONArray().put(sessionId))
        })
        sessionId = id
        afterSeq = seq?.takeIf { it.isNotBlank() && it.all(Char::isDigit) }
        if (ready) subscribeSession()
    }

    private fun connect() {
        val current = client ?: return
        if (!active || blocked) return
        if (networkListening && connectivity.activeNetwork == null) {
            waitingForNetwork = true
            return
        }
        val ticketGeneration = ++generation
        Thread {
            val ticket = runCatching { current.connectionTicket() }
            handler.post {
                if (ticketGeneration != generation || !active || client !== current || clientEpoch != current.connectionEpoch) return@post
                val failure = ticket.exceptionOrNull()
                if (failure is RemoteApiException && failure.httpStatus == 401) {
                    emit("auth.required", null, null)
                    reconnect(ticketGeneration)
                    return@post
                }
                if (failure is RemoteApiException && failure.isSyncTargetChanged) {
                    blocked = true
                    return@post
                }
                val url = ticket.getOrNull()
                if (url == null) {
                    if (failure != null && RemoteCachePolicy.accessRevoked(failure)) {
                        blocked = true
                        emit("registration.revoked", null, null)
                    } else reconnect(ticketGeneration, (failure as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0)
                    return@post
                }
                val request = Request.Builder().url(url).build()
                socket = http.newWebSocket(request, object : WebSocketListener() {
                    override fun onMessage(webSocket: WebSocket, text: String) {
                        if (text.toByteArray(Charsets.UTF_8).size > 65_536) {
                            webSocket.close(1009, null); return
                        }
                        handler.post { if (ticketGeneration == generation) handle(text) }
                    }
                    override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                        FeedbackDiagnostics.record(DiagnosticEvent.SOCKET_FAILED, response?.code)
                        handler.post { reconnect(ticketGeneration,
                            RemoteRetryAfter.millis(response?.header("Retry-After"))?.toLong() ?: 0L) }
                    }
                    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                        FeedbackDiagnostics.record(DiagnosticEvent.SOCKET_CLOSED, code)
                        handler.post { closed(ticketGeneration, code, reason) }
                    }
                    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                        webSocket.close(code, null)
                        handler.post { closed(ticketGeneration, code, reason) }
                    }
                })
                handler.postDelayed({
                    if (ticketGeneration == generation && active && !ready) reconnect(ticketGeneration)
                }, 15_000)
            }
        }.start()
    }

    private fun handle(text: String) {
        val frame = runCatching { JSONObject(text) }.getOrNull() ?: return
        when (frame.optString("type")) {
            "hello" -> {
                val projection = client?.controlCapabilities?.projectionVersion ?: 4
                if (ready || catalogSubscriptionRequestId != null || frame.optInt("protocolVersion") != 1 ||
                    (frame.has("projectionVersion") && frame.optInt("projectionVersion") != projection)) {
                    blocked = true; socket?.close(4410, null); return
                }
                heartbeatInterval = frame.optLong("heartbeatIntervalSeconds", 30).coerceIn(5, 120) * 1000
                heartbeatTimeout = frame.optLong("heartbeatTimeoutSeconds", 90).coerceIn(10, 300) * 1000
                Log.i("LobsterRemote", "Realtime hello accepted projection=$projection")
                connectedAt = SystemClock.elapsedRealtime()
                catalogSubscriptionRequestId = UUID.randomUUID().toString()
                send(JSONObject().apply {
                    put("type", "subscribe"); put("requestId", catalogSubscriptionRequestId)
                    put("catalog", true); put("sessions", JSONArray())
                })
            }
            // Read receipts are sent to authenticated clients independently of catalog subscription.
            RemoteSessionReads.CHANGED -> if (active && !blocked && (ready || catalogSubscriptionRequestId != null))
                client?.receiveSessionRead(clientEpoch, readScope, frame)
            "pong" -> if (frame.optString("id") == pingId) pingId = null
            "subscribed" -> if (frame.optBoolean("catalog") == true) {
                if (frame.optString("requestId") != catalogSubscriptionRequestId) return
                catalogSubscriptionRequestId = null
                ready = true
                handler.removeCallbacks(readFallback)
                authorizationChecks = 0
                client?.resumeSessionReads(clientEpoch, readScope, reconcile = true)
                needsHttpRecovery = false
                subscribeSession()
                emit("reconcile", null, null)
                scheduleHeartbeat(generation)
                scheduleReconcile(generation)
            } else {
                val requestId = frame.optString("requestId")
                val pending = pendingSubscriptions.remove(requestId) ?: return
                if (pending.isolated) {
                    val sessions = frame.optJSONArray("sessions")
                    val failed = frame.optJSONArray("failedSessions")
                    if (sessions == null || failed == null) {
                        independentSubscriptionsUnavailable = true
                        subscribeSession()
                        return
                    }
                    val failure = (0 until failed.length()).mapNotNull(failed::optJSONObject)
                        .firstOrNull { it.optString("sessionId") == pending.sessionId }
                    if (failure != null) {
                        handleSubscriptionFailure(pending, failure.optInt("code"),
                            failure.optString("reason"),
                            failure.optJSONObject("details")?.optLong("retryAfterMs"))
                        return
                    }
                }
                val acknowledged = frame.optJSONArray("sessions")
                if (acknowledged == null || (0 until acknowledged.length()).mapNotNull(acknowledged::optJSONObject)
                        .none { it.optString("sessionId") == pending.sessionId }) {
                    scheduleSubscriptionRetry(pending, null)
                    return
                }
                sessionSubscriptionConfirmed = true
                cancelSubscriptionRetry()
                subscriptionRetryAttempts = 0
            }
            "catalog.changed", "device.changed", "device.connection.changed", "access.changed",
            "command.changed", "session.event", "artifact.changed", "deletion.changed" -> {
                val data = frame.optJSONObject("data") ?: frame
                if (frame.optString("type") == "device.connection.changed") {
                    Log.d("LobsterRemote", "Realtime connection invalidation received")
                }
                val eventType = data.optString("eventType").ifEmpty { data.optJSONObject("event")?.optString("type") }
                val type = if (frame.optString("type") == "session.event" && eventType == "artifact.changed")
                    "artifact.changed" else frame.optString("type")
                val event = data.optJSONObject("event") ?: data
                val payload = event.optJSONObject("payload") ?: event
                if (ready && type == "artifact.changed") {
                    val session = data.optString("sessionId")
                    val artifact = payload.optString("artifactId")
                    val revision = payload.optString("revision")
                    if (session.isNotBlank() && artifact.isNotBlank() && revision.toBigIntegerOrNull() != null &&
                        refreshArtifact?.invoke(session, artifact, revision) == true) return
                }
                if (ready) emit(type, data.optString("sessionId").ifBlank { null },
                    data.optString("deviceId").ifBlank { null }, data.optString("resource").ifBlank { null })
            }
            "resync.required" -> if (ready) {
                val type = when (frame.optString("code")) {
                    "SESSION_DELETED", "47010" -> "session.deleted"
                    "ACCESS_REVOKED", "47002" -> "access.revoked"
                    else -> "resync.required"
                }
                val id = frame.optString("sessionId").ifBlank { null }
                invalidateSessionSubscription(id, needsSnapshot = type == "resync.required")
                emit(type, id, frame.optString("deviceId").ifBlank { null })
            }
            "reconnect.required" -> {
                socket?.close(1000, null)
                reconnect(generation, frame.optLong("retryAfterMs").coerceIn(0, Int.MAX_VALUE.toLong()))
            }
            "error" -> {
                val code = frame.optInt("code")
                val pending = pendingSubscriptions.remove(frame.optString("requestId"))
                when {
                    code in setOf(4403, 4409, 4410) -> closed(generation, code)
                    pending != null && pending.isolated && code in setOf(47017, 47019) -> {
                        independentSubscriptionsUnavailable = true
                        subscribeSession()
                    }
                    pending != null && code in setOf(47002, 47003, 47008, 47010, 47011, 47014, 47015) ->
                        handleSubscriptionFailure(pending, code, frame.optString("reason"),
                            frame.optLong("retryAfterMs").takeIf { frame.has("retryAfterMs") })
                    code == 47002 -> emit("access.changed", null,
                        frame.optString("deviceId").ifBlank { null })
                    pending != null -> reconnect(generation,
                        frame.optLong("retryAfterMs").coerceIn(0, Int.MAX_VALUE.toLong()))
                    else -> reconnect(generation,
                        frame.optLong("retryAfterMs").coerceIn(0, Int.MAX_VALUE.toLong()))
                }
            }
        }
    }

    private fun subscribeSession() {
        val id = sessionId ?: return
        val seq = afterSeq ?: return
        if (!ready || awaitingSnapshotSession == id) return
        sessionSubscriptionConfirmed = false
        cancelSubscriptionRetry()
        pendingSubscriptions.clear()
        val requestId = UUID.randomUUID().toString()
        val isolated = "independent_subscriptions_v1" in client?.controlCapabilities?.capabilities.orEmpty() &&
            !independentSubscriptionsUnavailable
        val pending = PendingSubscription(id, seq, isolated)
        pendingSubscriptions[requestId] = pending
        val sent = send(JSONObject().apply {
            put("type", "subscribe"); put("requestId", requestId)
            put("catalog", false)
            if (isolated) put("isolateSessions", true)
            put("sessions", JSONArray().put(JSONObject().put("sessionId", id).put("afterSeq", seq)))
        })
        if (!sent) {
            pendingSubscriptions.remove(requestId)
            scheduleSubscriptionRetry(pending, null)
        }
    }

    private fun handleSubscriptionFailure(pending: PendingSubscription, code: Int,
                                          reason: String, retryAfterMs: Long?) {
        if (code in setOf(47002, 47008, 47010, 47015)) {
            Log.i("LobsterRemote", "Session subscription requires resync code=$code reason=$reason")
            invalidateSessionSubscription(pending.sessionId, needsSnapshot = code !in setOf(47002, 47010))
            emit(when (code) {
                47002 -> "access.revoked"
                47010 -> "session.deleted"
                else -> "resync.required"
            }, pending.sessionId, null)
        } else scheduleSubscriptionRetry(pending, retryAfterMs)
    }

    private fun scheduleSubscriptionRetry(pending: PendingSubscription, retryAfterMs: Long?) {
        if (!ready || sessionId != pending.sessionId || afterSeq != pending.afterSeq) return
        cancelSubscriptionRetry()
        subscriptionRetryAttempts = (subscriptionRetryAttempts + 1).coerceAtMost(5)
        val backoffMs = (1_000L shl subscriptionRetryAttempts).coerceAtMost(30_000L)
        val delayMs = maxOf(retryAfterMs?.coerceAtLeast(0) ?: 0, backoffMs)
        val expectedGeneration = generation
        val work = Runnable {
            subscriptionRetry = null
            if (ready && generation == expectedGeneration && sessionId == pending.sessionId &&
                afterSeq == pending.afterSeq) subscribeSession()
        }
        subscriptionRetry = work
        handler.postDelayed(work, delayMs)
    }

    private fun cancelSubscriptionRetry() {
        subscriptionRetry?.let(handler::removeCallbacks)
        subscriptionRetry = null
    }

    private fun invalidateSessionSubscription(id: String?, needsSnapshot: Boolean) {
        if (id == null || id != sessionId) return
        recoveryRevision++
        sessionSubscriptionConfirmed = false
        awaitingSnapshotSession = id.takeIf { needsSnapshot }
        cancelSubscriptionRetry()
        pendingSubscriptions.clear()
    }

    private fun clearSubscriptionState() {
        recoveryRevision++
        awaitingSnapshotSession = null
        sessionSubscriptionConfirmed = false
        cancelSubscriptionRetry()
        pendingSubscriptions.clear()
        subscriptionRetryAttempts = 0
        independentSubscriptionsUnavailable = false
        catalogSubscriptionRequestId = null
    }

    private fun send(frame: JSONObject): Boolean = socket?.send(frame.toString()) == true

    private fun scheduleHeartbeat(expected: Int) {
        handler.postDelayed({
            if (!active || !ready || generation != expected) return@postDelayed
            if (pingId == null) {
                val id = UUID.randomUUID().toString()
                pingId = id
                send(JSONObject().put("type", "ping").put("id", id))
                handler.postDelayed({
                    if (active && ready && generation == expected && pingId == id) {
                        socket?.cancel()
                        reconnect(expected)
                    }
                }, heartbeatTimeout)
            }
            scheduleHeartbeat(expected)
        }, heartbeatInterval)
    }

    private fun scheduleReconcile(expected: Int) {
        handler.postDelayed({
            if (!active || !ready || generation != expected) return@postDelayed
            emit("reconcile", sessionId, null)
            scheduleReconcile(expected)
        }, (remoteReconcileIntervalSeconds(client?.controlCapabilities?.reconcileIntervalSeconds) *
            1000L * (0.9 + Random.nextDouble() * 0.2)).toLong())
    }

    // 4403 may reflect an authorization version change. Verify using only the existing credential.
    // Never register a replacement, request a grant or evict another App to obtain a slot.
    private fun recheckAccess(expected: Int, delayMs: Long = 2_000L) {
        if (expected != generation || !active) return
        if (authorizationChecks++ >= 3) {
            emit("access.unavailable", null, null)
            return
        }
        val current = client ?: return
        handler.postDelayed({
            if (generation != expected || !active || client !== current ||
                current.connectionEpoch != clientEpoch) return@postDelayed
            Thread {
                val result = runCatching {
                    val devices = current.devices()
                    val capabilities = current.controlCapabilities
                    val slots = if (capabilities != null && "mobile_connection_management_v1" in capabilities.capabilities &&
                        capabilities.mobileConnectionPolicy?.managementAvailable == true) current.mobileConnections() else null
                    RemoteReconnectPolicy.allowed(devices.items, slots)
                }
                handler.post {
                    if (generation != expected || !active || client !== current ||
                        current.connectionEpoch != clientEpoch) return@post
                    val error = result.exceptionOrNull()
                    when {
                        result.getOrNull() == true -> {
                            blocked = false
                            connect()
                        }
                        error != null && RemoteCachePolicy.accessRevoked(error) -> emit("registration.revoked", null, null)
                        error is RemoteApiException && error.httpStatus == 401 -> emit("auth.required", null, null)
                        error is java.io.IOException || error is RemoteApiException && error.isReadThrottled ->
                            recheckAccess(expected, maxOf(2_000L shl authorizationChecks,
                                (error as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0))
                        else -> emit("access.unavailable", null, null)
                    }
                }
            }.start()
        }, delayMs)
    }

    private fun closed(expected: Int, code: Int, reason: String? = null) {
        if (code == 4401 && expected == generation) emit("auth.required", null, null)
        if (code in setOf(4403, 4409, 4410)) {
            if (expected == generation) {
                generation++ // onClosing, onClosed and the upgrade timeout share one owner.
                blocked = true
                needsHttpRecovery = code == 4409
                ready = false
                clearSubscriptionState()
                socket?.close(code, null)
                socket = null
                if (code == 4403 && reason == "Device revoked") emit("registration.revoked", null, null)
                else if (code == 4403) {
                    emit("access.checking", null, null)
                    recheckAccess(generation)
                } else if (code == 4410) emit("protocol.blocked", null, null)
                else emit("connection.lost", null, null)
            }
            return
        }
        reconnect(expected, if (code == 1013) 5_000 else 0)
    }

    private fun reconnect(expected: Int, minimumDelayMs: Long = 0) {
        if (expected != generation || !active || blocked) return
        needsHttpRecovery = true
        val wasReady = ready
        ready = false
        clearSubscriptionState()
        if (wasReady) {
            emit("connection.lost", null, null)
            if (readScope != null) handler.postDelayed(readFallback, 5_000)
        }
        pingId = null
        socket?.cancel()
        socket = null
        if (SystemClock.elapsedRealtime() - connectedAt >= 30_000 && connectedAt != 0L) retry = 0
        connectedAt = 0L
        val cap = (1000L shl retry.coerceAtMost(5)).coerceAtMost(30_000L)
        retry++
        val next = ++generation
        handler.postDelayed({ if (next == generation && active) connect() },
            maxOf(minimumDelayMs, Random.nextLong(cap + 1)))
    }
}

internal object RemoteReconnectPolicy {
    fun allowed(devices: List<RemoteDesktop>, slots: RemoteMobileConnectionSnapshot?): Boolean =
        devices.any { it.hasReadAccess && it.grantActive && it.remoteEnabled } &&
            (slots == null || slots.presenceAvailable && !slots.isCurrentDeviceBlockedByCapacity &&
                slots.currentDevice.state == "not_connected" && !slots.currentDevice.occupiesSlot)
}
