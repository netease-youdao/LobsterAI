package com.youdao.lobsterai

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Only incomplete, contiguous walks are resumable. Never show restored pages before server validation. */
internal data class RemoteHistoryCheckpoint(
    val key: String,
    val seq: String,
    val generation: Int,
    val epoch: Long,
    val index: Int = 0,
    val next: String,
    val restored: List<RemoteMessagePage> = emptyList(),
    private val grant: Pair<String, Set<String>>? = null,
    private val baseline: Pair<String, String>? = null,
) {
    override fun toString() = "RemoteHistoryCheckpoint(index=$index)"

    fun authorizedFor(device: RemoteDesktop?) = device != null && device.hasReadAccess && device.grantActive &&
        grant != null && grant.first == device.grantId && grant.second == device.grantedPermissions

    fun sameBaseline(version: RemoteReadViewVersion?) =
        baseline == version?.let { it.readerGeneration to it.activeSnapshotVersion }

    fun accepts(page: RemoteMessagePage) = seq == page.historySeq && !page.orderChanged

    fun advance(page: RemoteMessagePage): RemoteHistoryCheckpoint? {
        val cursor = page.beforeCursor?.takeIf(String::isNotBlank) ?: return null
        if (!accepts(page) || cursor == next) return null
        return copy(index = index + 1, next = cursor, restored = emptyList())
    }

    fun restore(records: List<ByteArray>, decode: (Int, ByteArray) -> JSONObject,
                parse: (JSONObject) -> RemoteMessagePage): RemoteHistoryCheckpoint {
        if (records.isEmpty()) return this
        val seen = hashSetOf<String>()
        var previous: String? = null
        val pages = records.mapIndexed { position, encrypted ->
            val row = decode(position, encrypted)
            // The first cursor is re-signed on every snapshot, subsequent links must match exactly.
            val from = row.getString("from")
            require(from.isNotBlank() && (position == 0 || from == previous) && seen.add(from))
            parse(row.getJSONObject("messages")).also { page ->
                previous = page.beforeCursor
                require(!page.beforeCursor.isNullOrBlank() && page.beforeCursor !in seen)
            }
        }
        return copy(index = pages.size, next = checkNotNull(previous), restored = pages)
    }

    companion object {
        const val MAX_PAGES = 256
        const val MAX_BYTES = 8 * 1024 * 1024

        fun start(scope: String, device: RemoteDesktop, page: RemoteMessagePage, version: RemoteReadViewVersion?,
                  generation: Int, epoch: Long): RemoteHistoryCheckpoint? {
            val session = page.session ?: return null
            val seq = page.snapshotSeq ?: return null
            val cursor = page.beforeCursor?.takeIf(String::isNotBlank) ?: return null
            if (!device.hasReadAccess || !device.grantActive || device.grantId.isNullOrBlank() ||
                device.id != session.deviceId || seq != page.historySeq || page.orderChanged ||
                version != null && version.readSeq != seq) return null
            val head = page.items.map { listOf(it.id, it.revision, it.ordinal, it.displayOrdinal) }
            val identity = JSONArray(listOf("history-v1", scope, session.id, device.id, device.grantId,
                device.grantedPermissions.sorted(), device.hasControlAccess, seq,
                version?.readerGeneration, version?.activeSnapshotVersion, head)).toString()
            val digest = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray())
                .joinToString("") { "%02x".format(it.toInt() and 255) }
            return RemoteHistoryCheckpoint(digest, seq, generation, epoch, next = cursor,
                grant = device.grantId to device.grantedPermissions,
                baseline = version?.let { it.readerGeneration to it.activeSnapshotVersion })
        }
    }
}

/** The cache is disposable. A missing key or a bad tag invalidates the whole prefix. */
internal object RemoteHistoryCipher {
    private const val ALIAS = "lobster_history_resume_v1"

    private val key: SecretKey by lazy {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        store.getKey(ALIAS, null) as? SecretKey ?: KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore"
        ).run {
            init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }

    fun encrypt(checkpoint: RemoteHistoryCheckpoint, messages: JSONObject, secret: SecretKey = key): ByteArray {
        val page = JSONObject().put("items", messages.getJSONArray("items"))
            .put("beforeCursor", messages.getString("beforeCursor"))
        val body = JSONObject().put("from", checkpoint.next).put("messages", page).toString().toByteArray()
        require(body.size <= 768 * 1024)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secret)
        cipher.updateAAD("${checkpoint.key}:${checkpoint.index}".toByteArray())
        return cipher.iv + cipher.doFinal(body)
    }

    fun decrypt(binding: String, index: Int, bytes: ByteArray, secret: SecretKey = key): JSONObject {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        cipher.updateAAD("$binding:$index".toByteArray())
        return JSONObject(String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8))
    }
}
