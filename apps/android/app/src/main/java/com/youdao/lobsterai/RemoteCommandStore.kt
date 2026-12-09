package com.youdao.lobsterai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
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
) {
    val isTerminal: Boolean get() = status in setOf("applied", "rejected", "expired")
    val isFailure: Boolean get() = status in setOf("rejected", "expired")

    companion object {
        const val SEND_LIFETIME_SECONDS = 55L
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

    fun updated(result: RemoteCommandResult): RemotePendingSend {
        if (result.id != id || result.sessionId != sessionId) return this
        val old = statusVersion.toBigIntegerOrNull() ?: BigInteger.ZERO
        val next = result.statusVersion.toBigIntegerOrNull() ?: return this
        return if (next < old || (next == old && isTerminal)) this else
            copy(
                status = result.status,
                statusVersion = result.statusVersion,
                error = result.error,
                runId = result.runId ?: runId,
                acceptedAt = result.acceptedAt ?: acceptedAt,
                updatedAt = result.updatedAt ?: updatedAt,
            )
    }
}

/** Encrypted, owner-scoped draft and exact command request; the request is saved before POST. */
internal class RemoteCommandStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("remote_command_store_v2_${AppConfiguration.environment.name}", Context.MODE_PRIVATE)

    fun loadDraft(owner: String, sessionId: String): String =
        read(slot(owner, sessionId, "draft"))?.optString("text").orEmpty()

    fun saveDraft(owner: String, sessionId: String, text: String) {
        write(slot(owner, sessionId, "draft"), JSONObject().put("text", text))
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
                runId = data.optString("runId").takeIf { it.isNotBlank() && it != "null" },
                acceptedAt = data.optString("acceptedAt").takeIf { it.isNotBlank() && it != "null" },
                updatedAt = data.optString("updatedAt").takeIf { it.isNotBlank() && it != "null" },
                attributionSource = data.opt(TaskAttribution.JOURNAL_SOURCE) as? String,
            ).also { check(it.sessionId == sessionId) { "会话命令记录不匹配" } }
        }

    fun savePending(owner: String, pending: RemotePendingSend) {
        write(slot(owner, pending.sessionId, "pending"), JSONObject().apply {
            put("id", pending.id)
            put("sessionId", pending.sessionId)
            put("text", pending.text)
            put("requestBody", pending.requestBody)
            put("status", pending.status)
            put("statusVersion", pending.statusVersion)
            put("error", pending.error)
            put("retryCount", pending.retryCount)
            put("runId", pending.runId)
            put("acceptedAt", pending.acceptedAt)
            put("updatedAt", pending.updatedAt)
            put(TaskAttribution.JOURNAL_SOURCE, pending.attributionSource)
        })
    }

    fun removePending(owner: String, sessionId: String) {
        check(prefs.edit().remove(slot(owner, sessionId, "pending")).commit()) { "清理命令记录失败" }
    }

    fun clearOwner(owner: String) {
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

    private fun write(slot: String, value: JSONObject) {
        check(prefs.edit().putString(slot, encrypt(value.toString())).commit()) { "保存远程命令失败" }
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
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }

    @Volatile
    private var cachedKey: SecretKey? = null
    private val keyLock = Any()

    private fun key(): SecretKey {
        cachedKey?.let { return it }
        return synchronized(keyLock) {
            cachedKey?.let { return@synchronized it }
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val resolved = (store.getKey("lobster_remote_commands_v1", null) as? SecretKey)
                ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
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
