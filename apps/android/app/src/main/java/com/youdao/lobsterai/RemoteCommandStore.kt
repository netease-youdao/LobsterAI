package com.youdao.lobsterai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class RemotePendingSend(
    val id: String,
    val sessionId: String,
    val text: String,
    val requestBody: String,
    val status: String = "submitting",
    val statusVersion: String = "0",
    val error: String? = null,
    val retryCount: Int = 0,
    val runId: String? = null,
    val acceptedAt: String? = null,
    val updatedAt: String? = null,
    val attributionSource: String? = null,
    val scope: String? = null,
    val createdSessionId: String? = null,
) {
    val isTerminal: Boolean get() = status in setOf("applied", "rejected", "expired")
    val isFailure: Boolean get() = status in setOf("rejected", "expired")
    // Projection recovery still runs separately while messages catch up to a complete receipt.
    val needsReceipt: Boolean get() = RemoteCommandSubmissionPolicy.needsReceipt(
        status, if (sessionId == "__new__") createdSessionId else sessionId, runId)

    companion object {
        const val SEND_LIFETIME_SECONDS = 55L
        private val posting = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    }

    // A reopened detail must not convert a 47016 observed during the original POST into a second POST.
    val isPosting: Boolean get() = id in posting

    fun unacknowledgedIn(currentScope: String?): Boolean =
        !isPosting && currentScope != null && scope == currentScope && status == "submitting" &&
            statusVersion == "0" && runId == null && acceptedAt == null

    suspend fun postTracked(
        reject: (RemoteApiException) -> Unit,
        send: suspend () -> RemoteCommandResult,
    ): RemoteCommandResult {
        check(posting.add(id))
        try {
            return send()
        } catch (error: RemoteApiException) {
            if (error.httpStatus in 400..499 && !RemoteCommandSubmissionPolicy.shouldReconcile(error)) reject(error)
            throw error
        } finally {
            posting.remove(id)
        }
    }

    // Text equality cannot distinguish a deliberately repeated follow-up from the submitted draft.
    fun ownsSubmittedDraft(draft: JSONObject?): Boolean =
        id.isNotBlank() && draft?.opt("submittedCommandId") == id

    fun sameRequest(other: RemotePendingSend): Boolean = id == other.id && sessionId == other.sessionId &&
        scope == other.scope && requestBody == other.requestBody

    fun rejectedIfCurrent(latest: RemotePendingSend?, reason: String): RemotePendingSend? {
        if (latest == null || !sameRequest(latest) || latest.runId != null || latest.acceptedAt != null ||
            latest.statusVersion != "0" || latest.status != "submitting") return null
        return latest.copy(status = "rejected", error = reason)
    }

    fun preparedSubmissionTime(): java.time.Instant? = runCatching {
        val body = JSONObject(requestBody)
        if (body.optInt("inputSchemaVersion") == 2) {
            java.time.Instant.parse(body.getString("expiresAt")).minusSeconds(SEND_LIFETIME_SECONDS)
        } else null
    }.getOrNull()

    private val attributionJournal get() = "remote_command/$sessionId/$id"

    fun withUserSubmission(attribution: TaskAttribution?) = copy(attributionSource =
        attribution?.journalSource(attributionJournal, "/api/remote/v1/commands", requestBody))

    fun attributionForRetry(request: JSONObject, current: () -> TaskAttribution?): TaskAttribution? =
        attributionSource?.let { source ->
            current()?.forReplay(source, { attributionJournal }, "/api/remote/v1/commands", request.toString())
        }

    fun receipt() = RemoteCommandResult(
        id, status, statusVersion, error, if (sessionId == "__new__") createdSessionId else sessionId,
        runId, acceptedAt, updatedAt,
    )

    fun updated(result: RemoteCommandResult): RemotePendingSend {
        val next = RemoteCommandSubmissionPolicy.merge(receipt(), result) ?: return this
        return copy(
            status = next.status,
            statusVersion = next.statusVersion,
            error = next.error,
            runId = next.runId,
            acceptedAt = next.acceptedAt,
            updatedAt = next.updatedAt,
            createdSessionId = if (sessionId == "__new__") next.sessionId else null,
        )
    }
}

/** Encrypted, owner-scoped draft and exact command request; the request is saved before POST. */
internal class RemoteCommandStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("remote_command_store_v2_${AppConfiguration.environment.name}", Context.MODE_PRIVATE)

    data class Recovery(val draft: String?, val pending: RemotePendingSend?, val blocked: Boolean)

    fun restore(owner: String, sessionId: String): Recovery = synchronized(prefs) {
        // A damaged editor must not hide an acknowledged command, or vice versa.
        val draft = runCatching { read(slot(owner, sessionId, "draft")) }
        val pending = runCatching { loadPending(owner, sessionId) }
        val text = draft.getOrNull()?.optString("text")
            ?: pending.getOrNull()?.takeIf { draft.isSuccess && it.isFailure && it.statusVersion != "0" }?.text
        Recovery(text, pending.getOrNull(), draft.isFailure || pending.isFailure)
    }

    fun loadDraft(owner: String, sessionId: String): String =
        read(slot(owner, sessionId, "draft"))?.optString("text").orEmpty()

    fun saveDraft(owner: String, sessionId: String, text: String, submittedCommandId: String? = null,
                  stillCurrent: () -> Boolean = { true }) = synchronized(prefs) {
        if (!stillCurrent()) return@synchronized
        write(slot(owner, sessionId, "draft"), JSONObject().put("text", text)
            .put("submittedCommandId", submittedCommandId))
    }

    fun loadPending(owner: String, sessionId: String): RemotePendingSend? =
        read(slot(owner, sessionId, "pending"))?.let { data ->
            RemotePendingSend(
                id = data.getString("id"), sessionId = data.getString("sessionId"),
                text = data.getString("text"), requestBody = data.getString("requestBody"),
                status = data.optString("status", "submitting"),
                statusVersion = data.optString("statusVersion", "0"),
                error = data.optString("error").takeIf(String::isNotBlank),
                retryCount = data.optInt("retryCount"),
                scope = data.opt("scope") as? String,
                createdSessionId = (data.opt("createdSessionId") as? String)?.takeIf(String::isNotBlank),
                runId = data.optString("runId").takeIf { it.isNotBlank() && it != "null" },
                acceptedAt = data.optString("acceptedAt").takeIf { it.isNotBlank() && it != "null" },
                updatedAt = data.optString("updatedAt").takeIf { it.isNotBlank() && it != "null" },
                attributionSource = data.opt(TaskAttribution.JOURNAL_SOURCE) as? String,
            ).also { check(it.sessionId == sessionId) { "会话命令记录不匹配" } }
        }

    // Capture this store's environment and the original owner. A late response must never replace a newer send.
    fun recordRejection(owner: String, pending: RemotePendingSend, error: RemoteApiException) = synchronized(prefs) {
        val latest = loadPending(owner, pending.sessionId)
        pending.rejectedIfCurrent(latest, RemoteCommandMessages.forError(error))?.let { savePending(owner, it) }
    }

    // Commit before returning from the original IO call. Navigation may cancel UI delivery.
    fun recordReceipt(owner: String, pending: RemotePendingSend, result: RemoteCommandResult): RemotePendingSend? =
        synchronized(prefs) {
            val current = loadPending(owner, pending.sessionId)?.takeIf(pending::sameRequest)
                ?: return@synchronized null
            current.updated(result).also { if (it != current) savePending(owner, it) }
        }

    fun savePending(owner: String, pending: RemotePendingSend) = synchronized(prefs) {
        persistPending(owner, pending, null)
    }

    private fun persistPending(owner: String, pending: RemotePendingSend, consumedDraft: String?) {
        write(slot(owner, pending.sessionId, "pending"), JSONObject().apply {
            put("id", pending.id)
            put("sessionId", pending.sessionId)
            put("text", pending.text)
            put("requestBody", pending.requestBody)
            put("status", pending.status)
            put("statusVersion", pending.statusVersion)
            put("error", pending.error)
            put("retryCount", pending.retryCount)
            put("scope", pending.scope)
            put("createdSessionId", pending.createdSessionId)
            put("runId", pending.runId)
            put("acceptedAt", pending.acceptedAt)
            put("updatedAt", pending.updatedAt)
            put(TaskAttribution.JOURNAL_SOURCE, pending.attributionSource)
        }, consumedDraft)
    }

    /** A prior process may have committed the POST and died before learning the session id. */
    fun checkPreviousCreate(owner: String, client: RemoteDevicesClient): RemoteCommandResult? {
        val pending = loadPending(owner, "__new__") ?: return null
        val waiting = "正在核对上次创建的任务，草稿已保留。"
        check(!pending.isPosting && (pending.scope == null || pending.scope == client.commandScope)) { waiting }
        val latest = if (pending.isFailure || pending.createdSessionId != null) pending else {
            val result = try {
                client.command(pending.id)
            } catch (failure: RemoteApiException) {
                // A missing row, even after expiry, cannot prove that the desktop never started.
                if (RemoteCommandSubmissionPolicy.isMissing(failure)) error(waiting)
                throw failure
            }
            checkNotNull(recordReceipt(owner, pending, result)) { waiting }
        }
        check(latest.isFailure || latest.createdSessionId != null) { waiting }
        check(forgetIfCurrent(owner, latest)) { waiting }
        return latest.receipt().takeUnless { latest.isFailure }
    }

    fun beginContinuation(owner: String, pending: RemotePendingSend, session: RemoteSessionSummary? = null) = synchronized(prefs) {
        val previous = loadPending(owner, pending.sessionId)
        check(previous == null || previous.isFailure ||
            previous.status == "applied" && previous.runId != null && session?.id == pending.sessionId &&
            previous.runId == session.runId && previous.scope == pending.scope &&
            RemoteActivityPresentation.isTerminal(session.runStatus)) { "上一条消息仍在确认中" }
        // Move only this submission to the journal, atomically, before any network send.
        val draft = slot(owner, pending.sessionId, "draft")
        persistPending(owner, pending, draft.takeIf { pending.ownsSubmittedDraft(read(it)) })
    }

    fun beginCreate(owner: String, pending: RemotePendingSend) = synchronized(prefs) {
        check(loadPending(owner, pending.sessionId) == null) { "正在核对上次创建的任务，草稿已保留。" }
        savePending(owner, pending)
    }

    fun forgetIfCurrent(owner: String, pending: RemotePendingSend) = synchronized(prefs) {
        val current = loadPending(owner, pending.sessionId)
        if (current == null || !pending.sameRequest(current)) return@synchronized false
        removePending(owner, pending.sessionId)
        true
    }

    fun removePending(owner: String, sessionId: String) = synchronized(prefs) {
        check(prefs.edit().remove(slot(owner, sessionId, "pending")).commit()) { "清理命令记录失败" }
    }

    fun clearOwner(owner: String) = synchronized(prefs) {
        val prefix = hash(owner) + "_"
        val editor = prefs.edit()
        prefs.all.keys.filter { it.startsWith(prefix) }.forEach(editor::remove)
        check(editor.commit()) { "清理远程草稿失败" }
    }

    private fun slot(owner: String, sessionId: String, kind: String) =
        "${hash(owner)}_${hash(sessionId)}_$kind"

    private fun hash(value: String): String = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun read(slot: String): JSONObject? = prefs.getString(slot, null)?.let { JSONObject(decrypt(it)) }

    private fun write(slot: String, value: JSONObject, consumedDraft: String? = null) {
        val editor = prefs.edit().putString(slot, encrypt(value.toString()))
        if (consumedDraft != null) editor.remove(consumedDraft)
        check(editor.commit()) { "保存远程命令失败" }
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12) { "远程命令记录损坏" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }

    @Volatile
    private var cachedKey: SecretKey? = null
    private companion object {
        // Activity recreation may leave the previous sender running against the same Keystore alias.
        val keyLock = Any()
    }

    private fun key(create: Boolean = true): SecretKey {
        cachedKey?.let { return it }
        return synchronized(keyLock) {
            cachedKey?.let { return@synchronized it }
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val resolved = (store.getKey("lobster_remote_commands_v1", null) as? SecretKey)
                ?: run {
                    check(create && prefs.all.isEmpty()) { "远程命令记录损坏" }
                    KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
                }.run {
                    init(KeyGenParameterSpec.Builder("lobster_remote_commands_v1",
                        KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256).build())
                    generateKey()
                }
            cachedKey = resolved
            resolved
        }
    }
}
