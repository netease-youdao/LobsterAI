package com.youdao.lobsterai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal enum class RemoteInputRecoveryStage {
    STAGED, UPLOADING, PREPARING, READY, COMMAND_SAVED, TERMINAL,
}

internal object RemoteInputPreparationFailure {
    fun message(reason: String?): String = when (reason) {
        "AGENT_UNAVAILABLE" -> "当前 Agent 不可用，请在电脑端检查访问权限和启用状态后重试。"
        "MODEL_VERSION_CONFLICT", "MODEL_UNAVAILABLE" -> "所选模型当前不可用，请重新选择模型或在电脑端检查 Agent 配置。"
        "INPUT_UNSUPPORTED" -> "当前模型或输入格式不受支持，请更换模型或移除附件后重试。"
        "ASSET_NOT_READY" -> "附件尚未准备完成，请确认电脑在线后重试。"
        "ASSET_UNAVAILABLE" -> "电脑端未能读取或验证附件，请确认电脑在线后重试。"
        "ATTACHMENT_INVALID" -> "附件格式或内容无法处理，请更换附件后重试。"
        "WORKSPACE_UNAVAILABLE" -> "电脑上的工作区当前不可用，请回电脑检查后重试。"
        RemoteInputConflict.REASON -> "会话内容已更新，请刷新后重新发送。"
        "PREPARATION_FAILED" -> "电脑端准备输入失败，请检查电脑状态后重试。"
        else -> "输入准备失败，请重试。"
    }
}

internal data class RemoteRecoverableAttachment(
    val uploadRequestId: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val sha256: String,
    val image: Boolean,
    val assetId: String? = null,
    val assetVersion: String? = null,
    val partCount: Int? = null,
    val completedParts: Set<Int> = emptySet(),
)

internal data class RemoteInputRecoveryRecord(
    val owner: String,
    val deviceId: String,
    val draftId: String,
    val purpose: String,
    val sessionId: String?,
    val fixedText: String,
    val attachments: List<RemoteRecoverableAttachment>,
    val stage: RemoteInputRecoveryStage = RemoteInputRecoveryStage.STAGED,
    val preparationId: String? = null,
    val preparationStatus: String? = null,
    val inputDigest: String? = null,
    val commandId: String? = null,
    val commandRequest: String? = null,
)

/** Pure reducer used by the encrypted Android persistence adapter. */
internal object RemoteInputRecoveryReducer {
    fun staged(
        owner: String,
        deviceId: String,
        draftId: String,
        purpose: String,
        sessionId: String?,
        text: String,
        inputs: List<RemoteUploadInput>,
        uploadIds: List<String> = inputs.map { UUID.randomUUID().toString().lowercase() },
    ): RemoteInputRecoveryRecord {
        require(owner.isNotBlank() && deviceId.isNotBlank() && draftId.isNotBlank())
        require(inputs.size == uploadIds.size && uploadIds.toSet().size == uploadIds.size)
        return RemoteInputRecoveryRecord(owner, deviceId, draftId, purpose, sessionId, text,
            inputs.zip(uploadIds).map { (input, id) ->
                RemoteRecoverableAttachment(id, input.fileName, input.mimeType, input.size.toLong(),
                    input.sha256, input.image)
            })
    }

    fun asset(record: RemoteInputRecoveryRecord, index: Int, assetId: String, version: String?, partCount: Int): RemoteInputRecoveryRecord {
        require(index in record.attachments.indices && assetId.isNotBlank() && partCount > 0)
        return record.copy(stage = RemoteInputRecoveryStage.UPLOADING,
            attachments = record.attachments.mapIndexed { current, item ->
                if (current == index) item.copy(assetId = assetId, assetVersion = version, partCount = partCount) else item
            })
    }

    fun completedPart(record: RemoteInputRecoveryRecord, index: Int, part: Int): RemoteInputRecoveryRecord {
        val attachment = record.attachments.getOrNull(index) ?: error("附件恢复记录不存在")
        require(part in 1..(attachment.partCount ?: 0))
        return record.copy(attachments = record.attachments.mapIndexed { current, item ->
            if (current == index) item.copy(completedParts = item.completedParts + part) else item
        })
    }

    fun preparation(record: RemoteInputRecoveryRecord, receipt: RemotePreparationReceipt): RemoteInputRecoveryRecord {
        // Once a command is checkpointed, only that command can resolve the outcome.
        // A delayed ready/bound/failure receipt must not make this input submit-ready again.
        if (record.stage == RemoteInputRecoveryStage.COMMAND_SAVED) return record
        return record.copy(
            stage = when (receipt.status) {
                "ready" -> RemoteInputRecoveryStage.READY
                "failed", "cancelled", "expired", "invalidated" -> RemoteInputRecoveryStage.TERMINAL
                else -> RemoteInputRecoveryStage.PREPARING
            },
            preparationId = receipt.id,
            preparationStatus = receipt.status,
            inputDigest = receipt.inputDigest,
        )
    }

    fun preparing(record: RemoteInputRecoveryRecord, preparationId: String): RemoteInputRecoveryRecord {
        // Once checkpointed, retry/query the original command instead of preparing again.
        require(record.stage != RemoteInputRecoveryStage.COMMAND_SAVED)
        require(preparationId.isNotBlank())
        return record.copy(stage = RemoteInputRecoveryStage.PREPARING, preparationId = preparationId,
            preparationStatus = "creating")
    }

    fun commandSaved(record: RemoteInputRecoveryRecord, commandId: String, request: String): RemoteInputRecoveryRecord {
        if (record.stage == RemoteInputRecoveryStage.COMMAND_SAVED) {
            require(record.commandId == commandId && record.commandRequest == request)
            return record
        }
        require(record.stage == RemoteInputRecoveryStage.READY && commandId.isNotBlank() && request.isNotBlank())
        return record.copy(stage = RemoteInputRecoveryStage.COMMAND_SAVED,
            commandId = commandId, commandRequest = request)
    }

    /** Startup recovery never creates a command. READY requires an explicit user confirmation. */
    fun mayAutomaticallySubmit(record: RemoteInputRecoveryRecord): Boolean = false

    fun partsMissingOnServer(record: RemoteInputRecoveryRecord, index: Int, serverCompleted: Set<Int>): Set<Int> {
        val count = record.attachments.getOrNull(index)?.partCount ?: return emptySet()
        return (1..count).toSet() - serverCompleted
    }
}

/** Encrypted metadata plus private, no-backup attachment copies for process-death recovery. */
internal class RemoteInputRecoveryStore(context: Context) {
    private val app = context.applicationContext
    private val environment = AppConfiguration.environment.name
    private val prefs = app.getSharedPreferences("remote_input_recovery_v2_$environment", Context.MODE_PRIVATE)
    private val root = File(app.noBackupFilesDir, "remote-input-recovery/$environment").apply { mkdirs() }

    fun stage(record: RemoteInputRecoveryRecord, inputs: List<RemoteUploadInput>) {
        require(record.attachments.size == inputs.size)
        inputs.forEachIndexed { index, input ->
            val file = attachmentFile(record.owner, record.draftId, index)
            val temporary = File(file.parentFile, file.name + ".tmp")
            try {
                temporary.outputStream().use(input::writeTo)
                check(temporary.renameTo(file) || runCatching {
                    temporary.copyTo(file, overwrite = true); true
                }.getOrDefault(false)) { "保存附件恢复副本失败" }
            } finally {
                temporary.delete()
            }
        }
        save(record)
    }

    fun save(record: RemoteInputRecoveryRecord) {
        val slot = slot(record.owner, record.draftId)
        check(prefs.edit().putString(slot, encrypt(encode(record).toString())).commit()) { "保存输入恢复记录失败" }
    }

    fun load(owner: String, draftId: String): RemoteInputRecoveryRecord? =
        prefs.getString(slot(owner, draftId), null)?.let { decode(JSONObject(decrypt(it))) }
            ?.takeIf { it.owner == owner && it.draftId == draftId }

    fun loadAll(owner: String): List<RemoteInputRecoveryRecord> {
        val prefix = hash(owner) + "_"
        return prefs.all.entries.asSequence().filter { it.key.startsWith(prefix) }
            .mapNotNull { (_, value) -> (value as? String)?.let { runCatching { decode(JSONObject(decrypt(it))) }.getOrNull() } }
            .filter { it.owner == owner }.toList()
    }

    fun restoredInputs(record: RemoteInputRecoveryRecord): List<RemoteUploadInput> =
        record.attachments.mapIndexed { index, metadata ->
            val file = attachmentFile(record.owner, record.draftId, index)
            check(file.length() == metadata.sizeBytes && metadata.sizeBytes in 1..Int.MAX_VALUE.toLong()) {
                "附件恢复副本已损坏"
            }
            val input = if (!metadata.image && metadata.fileName.endsWith(".zip", ignoreCase = true)) {
                RemoteUploadInput(metadata.fileName, metadata.mimeType, file, metadata.sizeBytes.toInt())
            } else RemoteUploadInput(metadata.fileName, metadata.mimeType, file.readBytes(), metadata.image)
            check(input.sha256 == metadata.sha256) { "附件恢复副本已损坏" }
            input
        }

    fun remove(owner: String, draftId: String) {
        load(owner, draftId)?.attachments?.indices?.forEach { attachmentFile(owner, draftId, it).delete() }
        check(prefs.edit().remove(slot(owner, draftId)).commit()) { "清理输入恢复记录失败" }
    }

    fun clearOwner(owner: String) {
        loadAll(owner).forEach { record ->
            record.attachments.indices.forEach { attachmentFile(owner, record.draftId, it).delete() }
        }
        val prefix = hash(owner) + "_"
        val editor = prefs.edit()
        prefs.all.keys.filter { it.startsWith(prefix) }.forEach(editor::remove)
        check(editor.commit()) { "清理输入恢复记录失败" }
    }

    private fun encode(record: RemoteInputRecoveryRecord) = JSONObject().apply {
        put("owner", record.owner); put("deviceId", record.deviceId); put("draftId", record.draftId)
        put("purpose", record.purpose); put("sessionId", record.sessionId); put("fixedText", record.fixedText)
        put("stage", record.stage.name); put("preparationId", record.preparationId)
        put("preparationStatus", record.preparationStatus); put("inputDigest", record.inputDigest)
        put("commandId", record.commandId); put("commandRequest", record.commandRequest)
        put("attachments", JSONArray().apply { record.attachments.forEach { item -> put(JSONObject().apply {
            put("uploadRequestId", item.uploadRequestId); put("fileName", item.fileName); put("mimeType", item.mimeType)
            put("sizeBytes", item.sizeBytes.toString()); put("sha256", item.sha256); put("image", item.image)
            put("assetId", item.assetId); put("assetVersion", item.assetVersion); put("partCount", item.partCount)
            put("completedParts", JSONArray().apply { item.completedParts.sorted().forEach(::put) })
        }) } })
    }

    private fun decode(json: JSONObject) = RemoteInputRecoveryRecord(
        owner = json.getString("owner"), deviceId = json.getString("deviceId"), draftId = json.getString("draftId"),
        purpose = json.getString("purpose"), sessionId = json.optString("sessionId").takeIf { it.isNotBlank() && it != "null" },
        fixedText = json.optString("fixedText"), attachments = json.getJSONArray("attachments").let { array ->
            (0 until array.length()).map { index -> array.getJSONObject(index).let { item ->
                RemoteRecoverableAttachment(
                    uploadRequestId = item.getString("uploadRequestId"), fileName = item.getString("fileName"),
                    mimeType = item.getString("mimeType"), sizeBytes = item.getString("sizeBytes").toLong(),
                    sha256 = item.getString("sha256"), image = item.optBoolean("image"),
                    assetId = item.optString("assetId").takeIf { it.isNotBlank() && it != "null" },
                    assetVersion = item.optString("assetVersion").takeIf { it.isNotBlank() && it != "null" },
                    partCount = item.optInt("partCount").takeIf { it > 0 },
                    completedParts = item.optJSONArray("completedParts")?.let { parts ->
                        (0 until parts.length()).map(parts::optInt).filter { it > 0 }.toSet()
                    }.orEmpty(),
                )
            } }
        },
        stage = runCatching { RemoteInputRecoveryStage.valueOf(json.getString("stage")) }.getOrDefault(RemoteInputRecoveryStage.TERMINAL),
        preparationId = optional(json, "preparationId"), preparationStatus = optional(json, "preparationStatus"),
        inputDigest = optional(json, "inputDigest"), commandId = optional(json, "commandId"),
        commandRequest = optional(json, "commandRequest"),
    )

    private fun optional(json: JSONObject, name: String) =
        json.optString(name).takeIf { it.isNotBlank() && it != "null" }

    private fun attachmentFile(owner: String, draftId: String, index: Int) =
        File(root, "${hash(owner)}-${hash(draftId)}-$index.bin")

    private fun slot(owner: String, draftId: String) = "${hash(owner)}_${hash(draftId)}"
    private fun hash(value: String) = sha256(value.toByteArray())
    private fun sha256(bytes: ByteArray) = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray()), Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("lobster_remote_input_recovery_v1", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("lobster_remote_input_recovery_v1",
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }
}
