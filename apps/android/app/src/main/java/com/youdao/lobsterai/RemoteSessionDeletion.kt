package com.youdao.lobsterai

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Duration
import java.time.Instant
import java.util.UUID

internal fun RemoteSessionSummary.deletionAction(): String = when (runStatus) {
    "running", "queued", "waiting_approval", "waiting_user", "cancelling", "starting" -> "stop_and_delete"
    else -> "delete"
}

internal class RemoteDeletionConfirmation(val token: String, val action: String, val expiresAt: Instant)

private fun JSONObject.stringOrNull(key: String) = if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() }
private fun JSONObject.required(key: String) = checkNotNull(stringOrNull(key)) { "远程服务响应缺少 $key" }
private fun encoded(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

internal fun parseSessionDeletion(data: JSONObject): RemoteSessionDeletionOperation {
    val display = data.optJSONObject("display")
    val confirmation = data.optJSONObject("confirmation")?.let {
        val token = it.stringOrNull("token") ?: return@let null
        val action = it.stringOrNull("requiredAction") ?: return@let null
        val expiry = runCatching { Instant.parse(it.required("expiresAt")) }.getOrNull() ?: return@let null
        RemoteDeletionConfirmation(token, action, expiry)
    }
    return RemoteSessionDeletionOperation(
        operationId = data.required("operationId"), sessionId = data.required("sessionId"),
        deviceId = data.required("deviceId"), deletionVersion = data.required("deletionVersion"),
        stateVersion = data.required("stateVersion"), state = data.required("state"),
        reason = data.stringOrNull("reason"), action = data.required("action"),
        canWithdraw = data.optBoolean("canWithdraw"), canConfirm = data.optBoolean("canConfirm"),
        completedAt = data.stringOrNull("completedAt"),
        retryAfterMs = data.optInt("retryAfterMs").takeIf { it > 0 },
        confirmation = confirmation, displayTitle = display?.stringOrNull("title"),
        deviceName = display?.stringOrNull("deviceName"),
    )
}

internal val RemoteSessionDeletionOperation.reconciling: Boolean
    get() = state == "reconciling" || reason == "STOP_UNKNOWN"

internal fun RemoteSessionDeletionOperation.confirmAction(now: Instant): String? {
    if (reconciling || !canConfirm || confirmation == null || !now.isBefore(confirmation.expiresAt)) return null
    if (state != "needs_confirmation" && !(state == "blocked" && reason == "AUTHORIZATION_CHANGED")) return null
    return confirmation.action.takeIf { it == "delete" || it == "stop_and_delete" }
}

internal val RemoteSessionDeletionOperation.withdrawable: Boolean
    get() = !reconciling && canWithdraw && state !in setOf("completed", "cancelled")

// The journal contains only identifiers, a request fingerprint and the last verified versions.
// Confirmation tokens, conversation titles and credentials never go to disk.
private data class DeletionRef(
    val sessionId: String,
    val deviceId: String,
    val requestId: String?,
    val fingerprint: String?,
    val operationId: String? = null,
    val stateVersion: String = "0",
    val deletionVersion: String = "0",
) {
    constructor(json: JSONObject) : this(json.required("sessionId"), json.required("deviceId"),
        json.stringOrNull("requestId"), json.stringOrNull("fingerprint"), json.stringOrNull("operationId"),
        json.required("stateVersion"), json.required("deletionVersion"))

    fun serialize(): String = JSONObject().put("sessionId", sessionId).put("deviceId", deviceId)
        .put("requestId", requestId).put("fingerprint", fingerprint).put("operationId", operationId)
        .put("stateVersion", stateVersion).put("deletionVersion", deletionVersion).toString()

    fun advance(op: RemoteSessionDeletionOperation): DeletionRef? {
        check(op.sessionId == sessionId && op.deviceId == deviceId &&
            (operationId == null || operationId == op.operationId)) { "服务返回的删除任务不匹配，请刷新后重试。" }
        if (op.stateVersion.toBigInteger() < stateVersion.toBigInteger() ||
            op.deletionVersion.toBigInteger() < deletionVersion.toBigInteger()) return null
        return copy(operationId = op.operationId, stateVersion = op.stateVersion, deletionVersion = op.deletionVersion)
    }
}

/** One issuer + sync target. All mutations and reads are serialized, including foreground recovery. */
internal class RemoteDeletionInbox(
    val epoch: Int,
    val now: () -> Instant,
    private val checkIdentity: () -> Unit,
    private val load: () -> List<String>,
    private val save: (String, String?) -> Unit,
    private val exchange: (String, JSONObject?) -> JSONObject,
    private val onTerminal: (RemoteSessionDeletionOperation) -> Unit,
) {
    private val lock = Mutex()
    private val refresh = Channel<Unit>(Channel.CONFLATED)
    private var retryAt = Instant.MIN
    private var refs: Map<String, DeletionRef>? = null
    private val missingCreates = mutableSetOf<String>()
    private val terminalOperations = mutableSetOf<String>()
    var pending by mutableStateOf<Map<String, RemoteSessionDeletionOperation>>(emptyMap())
        private set
    var selectedId by mutableStateOf<String?>(null)
    var deciding by mutableStateOf(false)
        private set

    fun tracks(id: String) = refs?.containsKey(id) == true && id !in missingCreates
    fun refreshSoon() { refresh.trySend(Unit) }

    private suspend fun journal(): Map<String, DeletionRef> = refs ?: withContext(Dispatchers.IO) {
        load().map { DeletionRef(JSONObject(it)) }.associateBy { it.sessionId }
    }.also { checkIdentity(); refs = it }

    private suspend fun persist(id: String, ref: DeletionRef?) {
        val current = journal()
        if (current[id] == ref) return
        withContext(Dispatchers.IO) { save(id, ref?.serialize()) }
        checkIdentity()
        refs = if (ref == null) current - id else current + (id to ref)
    }

    private fun checkAdmission() {
        val time = now()
        if (time.isBefore(retryAt)) {
            val remaining = Duration.between(time, retryAt).toMillis().coerceIn(1L, Int.MAX_VALUE.toLong())
            throw RemoteApiException(429, 47011, "同步服务繁忙，请稍后重试。", retryAfterMs = remaining.toInt())
        }
    }

    private suspend fun request(path: String, body: JSONObject? = null): JSONObject {
        checkAdmission()
        try {
            return withContext(Dispatchers.IO) { exchange(path, body) }.also { checkIdentity() }
        } catch (error: RemoteApiException) {
            // Reconnects, UI retries and WS invalidations share this issuer's admission window.
            if (error.httpStatus == 429 || error.retryAfterMs != null) {
                retryAt = now().plusMillis((error.retryAfterMs ?: 5_000).toLong().coerceAtLeast(1_000))
            }
            throw error
        }
    }

    private suspend fun apply(ref: DeletionRef, op: RemoteSessionDeletionOperation, show: Boolean = false) {
        // An older unresolved page must not re-hide a task after withdrawal.
        if (op.operationId in terminalOperations) return
        val next = ref.advance(op) ?: return
        missingCreates.remove(op.sessionId)
        if (op.state == "completed" || op.state == "cancelled") {
            persist(op.sessionId, null)
            terminalOperations += op.operationId
            pending = pending - op.sessionId
            if (selectedId == op.sessionId) selectedId = null
            onTerminal(op)
        } else {
            persist(op.sessionId, next)
            val previous = pending[op.sessionId]
            pending = pending + (op.sessionId to op)
            if (show || (selectedId == null && op.state == "needs_confirmation" && previous?.state != op.state))
                selectedId = op.sessionId
        }
    }

    private suspend fun lookup(ref: DeletionRef): RemoteSessionDeletionOperation? {
        val path = ref.operationId?.let { "session-deletions/${encoded(it)}" }
            ?: "session-deletion-requests/${encoded(checkNotNull(ref.requestId))}"
        return try {
            parseSessionDeletion(request(path))
        } catch (error: RemoteApiException) {
            // A missing create may still be in flight. Only an explicit retry can send it again.
            if (ref.operationId == null && error.httpStatus == 404 && error.code == 47016) null else throw error
        }
    }

    suspend fun submit(session: RemoteSessionSummary, action: String) = lock.withLock {
        checkIdentity()
        checkAdmission()
        val body = JSONObject().put("deviceId", session.deviceId)
            .put("expectedControlVersion", checkNotNull(session.controlVersion))
            .put("expectedDeletionGuard", checkNotNull(session.deletionGuard).version)
            .put("expectedRunId", session.deletionGuard.runId ?: JSONObject.NULL).put("action", action)
        val fingerprint = UUID.nameUUIDFromBytes(body.toString().toByteArray()).toString()
        val old = journal()[session.id]
        if (old != null) {
            check(old.deviceId == session.deviceId)
            lookup(old)?.let { apply(old, it, show = true); return@withLock }
            if (old.fingerprint != fingerprint) {
                persist(session.id, null)
                error("会话状态已变化，请确认最新内容后再次提交。")
            }
        }
        val ref = old ?: DeletionRef(session.id, session.deviceId, UUID.randomUUID().toString(), fingerprint)
        persist(session.id, ref)
        missingCreates.remove(session.id)
        try {
            val result = request("sessions/${encoded(session.id)}/deletions", body.put("requestId", ref.requestId))
            apply(ref, parseSessionDeletion(result), show = true)
        } catch (error: RemoteApiException) {
            // Only a definitive rejection of a fresh request may free its key.
            val limited = error.httpStatus == 429 && error.code == 47011
            if (old == null && (limited || (error.httpStatus in setOf(400, 403, 409, 410, 422) &&
                    error.code > 0 && error.retryable != true))) persist(session.id, null)
            throw error
        } finally {
            refreshSoon()
        }
    }

    suspend fun decide(op: RemoteSessionDeletionOperation, withdraw: Boolean) {
        if (deciding) return
        deciding = true
        try {
            lock.withLock {
                checkIdentity()
                val current = pending[op.sessionId]
                check(current?.operationId == op.operationId && current.stateVersion == op.stateVersion &&
                    current.state == op.state && current.canWithdraw == op.canWithdraw &&
                    current.canConfirm == op.canConfirm && current.confirmation?.token == op.confirmation?.token) {
                    "会话状态已变化，请确认最新内容后再次提交。"
                }
                val ref = journal().getValue(op.sessionId)
                val decision = if (withdraw) "withdraw" else "confirm"
                val body = JSONObject().put("expectedStateVersion", op.stateVersion)
                if (withdraw) {
                    check(op.withdrawable) { "任务已开始删除，正在核对结果" }
                } else {
                    val action = checkNotNull(op.confirmAction(now())) { "确认已过期，请刷新后重试。" }
                    body.put("confirmationToken", checkNotNull(op.confirmation).token).put("action", action)
                }
                // Stable for retries of exactly this decision, including after a process restart.
                val id = UUID.nameUUIDFromBytes("${op.operationId}|$decision|$body".toByteArray()).toString()
                body.put(if (withdraw) "withdrawalId" else "confirmationId", id)
                val path = "session-deletions/${encoded(op.operationId)}/$decision"
                try {
                    apply(ref, parseSessionDeletion(request(path, body)))
                } catch (error: Exception) {
                    // A lost decision response or an unsafe withdrawal must be re-read before another decision.
                    pending = pending + (op.sessionId to op.copy(canWithdraw = false, canConfirm = false,
                        reason = if (error is RemoteApiException && error.code == 47133) "RECEIPT_PENDING" else op.reason))
                    throw error
                }
            }
        } finally {
            deciding = false
            refreshSoon()
        }
    }

    // Missing from the unresolved list is never proof of completion. Query every missing original ID.
    internal suspend fun reconcile(discover: Boolean) = lock.withLock {
        checkIdentity()
        val remaining = journal().toMutableMap()
        val replacements = mutableListOf<RemoteSessionDeletionOperation>()
        var failure: Exception? = null
        suspend fun attempt(block: suspend () -> Unit) {
            try { block() } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                if (e is RemoteApiException && (e.httpStatus == 429 || e.retryAfterMs != null)) throw e
                failure = e
            }
        }
        if (discover) attempt {
            var cursor: String? = null
            val seen = mutableSetOf<String>()
            do {
                val path = "session-deletions?state=unresolved&limit=50" + (cursor?.let { "&cursor=${encoded(it)}" } ?: "")
                val page = request(path)
                val items = page.getJSONArray("items")
                for (i in 0 until items.length()) {
                    val op = parseSessionDeletion(items.getJSONObject(i))
                    val ref = journal()[op.sessionId] ?: DeletionRef(op.sessionId, op.deviceId, null, null, op.operationId)
                    if (ref.operationId != op.operationId) {
                        replacements += op
                        continue
                    }
                    apply(ref, op)
                    remaining.remove(op.sessionId)
                }
                cursor = page.stringOrNull("nextCursor")
            } while (cursor != null && seen.add(cursor))
        }
        for (ref in remaining.values) attempt {
            val existing = lookup(ref)
            // Keep an ambiguous request ID for explicit retry. A verified 47016 cannot mask an unrelated deletion.
            if (existing == null) missingCreates.add(ref.sessionId) else apply(ref, existing)
        }
        // The user may have cancelled and started another deletion on a second phone while we were away.
        for (op in replacements) {
            val old = journal()[op.sessionId]
            if (old == null || (op.sessionId in missingCreates && old.deviceId == op.deviceId))
                apply(DeletionRef(op.sessionId, op.deviceId, null, null, op.operationId), op)
        }
        failure?.let { throw it }
    }

    suspend fun watch() {
        var discover = true
        var backoff = 5_000L
        while (true) {
            try {
                reconcile(discover || pending.size > 1)
                backoff = 5_000L
                val wait = pending.values.minOfOrNull { (it.retryAfterMs ?: 5_000).toLong().coerceAtLeast(1_000) }
                    ?: if (refs.isNullOrEmpty()) null else 30_000L
                discover = if (wait == null) { refresh.receive(); true }
                    else withTimeoutOrNull(wait) { refresh.receive() } != null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                delay(maxOf(backoff, (e as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0L))
                backoff = (backoff * 2).coerceAtMost(60_000L)
            }
        }
    }
}
