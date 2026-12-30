package com.youdao.lobsterai

import java.security.MessageDigest

internal data class RemoteReplyContentLimits(
    val contentBytes: Int,
    val chunkBytes: Int,
    val itemsPerPage: Int = 4,
    val chunkCount: Int = 1_024,
) {
    companion object {
        const val HARD_CONTENT_BYTES = 16 * 1_024 * 1_024
        const val HARD_CHUNK_BYTES = 32 * 1_024

        fun fromServer(maxContentBytes: Int?, maxChunkBytes: Int?) = RemoteReplyContentLimits(
            contentBytes = stricter(maxContentBytes, HARD_CONTENT_BYTES),
            chunkBytes = stricter(maxChunkBytes, HARD_CHUNK_BYTES),
        )

        private fun stricter(value: Int?, hardMaximum: Int): Int =
            value?.takeIf { it >= 0 }?.coerceAtMost(hardMaximum) ?: hardMaximum
    }
}

internal data class RemoteReplyContentMetadata(
    val contentId: String,
    val version: String,
    val messageId: String,
    val blockId: String,
    val sizeBytes: String,
    val sha256: String,
    val format: String,
    val chunkCount: Int,
)

internal data class RemoteReplyContentChunk(
    val index: Int,
    val text: String,
    val sizeBytes: String,
    val sha256: String,
)

internal class RemoteReplyContentAssembly(
    private val reference: RemoteReplyContentReference,
    private val metadata: RemoteReplyContentMetadata,
    private val messageId: String,
    private val blockId: String,
    private val limits: RemoteReplyContentLimits,
) {
    private val chunks = mutableMapOf<Int, String>()
    private val cursors = mutableSetOf<String>()
    private var accumulatedBytes = 0

    init {
        require(validReference(reference, limits) &&
            metadata.contentId == reference.contentId && metadata.version == reference.version &&
            metadata.messageId == messageId && metadata.blockId == blockId &&
            metadata.sizeBytes == reference.sizeBytes && metadata.sha256 == reference.sha256 &&
            metadata.format == reference.format && metadata.chunkCount in 1..limits.chunkCount) {
            "正文元数据校验失败"
        }
        val size = canonicalDecimal(metadata.sizeBytes, limits.contentBytes.toLong())
            ?: throw IllegalArgumentException("正文大小格式错误")
        require(if (size == 0L) metadata.chunkCount == 1 else size <= metadata.chunkCount.toLong() * limits.chunkBytes) {
            "正文分片数量无效"
        }
    }

    fun applyPage(
        contentId: String,
        version: String,
        sha256: String,
        items: List<RemoteReplyContentChunk>,
        nextCursor: String?,
    ): String? {
        require(contentId == reference.contentId && version == reference.version && sha256 == reference.sha256 &&
            items.size <= limits.itemsPerPage) { "正文分页校验失败" }
        val expectedBytes = canonicalDecimal(metadata.sizeBytes, limits.contentBytes.toLong())!!
        items.forEach { item ->
            val bytes = item.text.toByteArray(Charsets.UTF_8)
            require(item.index in 0 until metadata.chunkCount &&
                canonicalDecimal(item.sizeBytes, limits.chunkBytes.toLong()) == bytes.size.toLong() &&
                validSha256(item.sha256) && sha256(bytes) == item.sha256 &&
                (chunks[item.index] == null || chunks[item.index] == item.text)) {
                "正文分片校验失败"
            }
            if (chunks.putIfAbsent(item.index, item.text) == null) accumulatedBytes += bytes.size
            require(accumulatedBytes <= expectedBytes) { "正文长度超限" }
        }
        val partial = (0 until metadata.chunkCount).mapNotNull { chunks[it] }
            .takeWhileIndexed { index, _ -> chunks.containsKey(index) }.joinToString("")
        if (!nextCursor.isNullOrEmpty()) {
            require(cursors.add(nextCursor) && cursors.size < metadata.chunkCount) { "正文分页游标重复" }
            return null
        }
        require(chunks.size == metadata.chunkCount && accumulatedBytes.toLong() == expectedBytes &&
            (0 until metadata.chunkCount).all(chunks::containsKey)) { "正文加载不完整" }
        val bytes = partial.toByteArray(Charsets.UTF_8)
        require(bytes.size.toLong() == expectedBytes && sha256(bytes) == reference.sha256) { "正文全文校验失败" }
        return partial
    }

    companion object {
        private val identifier = Regex("^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$")
        private val decimal = Regex("^(0|[1-9][0-9]*)$")
        private val digest = Regex("^[0-9a-f]{64}$")

        fun parseReference(value: Any?): RemoteReplyContentReference? {
            val ref = value as? org.json.JSONObject ?: return null
            val parsed = RemoteReplyContentReference(
                ref.opt("contentId") as? String ?: return null,
                ref.opt("version") as? String ?: return null,
                ref.opt("sizeBytes") as? String ?: return null,
                ref.opt("sha256") as? String ?: return null,
                ref.opt("format") as? String ?: return null,
            )
            return parsed.takeIf { validReference(it, RemoteReplyContentLimits.fromServer(null, null)) }
        }

        fun validReference(reference: RemoteReplyContentReference, limits: RemoteReplyContentLimits): Boolean =
            identifier.matches(reference.contentId) && canonicalDecimal(reference.version, Long.MAX_VALUE, 1) != null &&
                canonicalDecimal(reference.sizeBytes, limits.contentBytes.toLong()) != null &&
                validSha256(reference.sha256) && reference.format in setOf("text", "markdown", "json")

        fun canonicalDecimal(value: String, maximum: Long, minimum: Long = 0): Long? =
            value.takeIf(decimal::matches)?.toLongOrNull()?.takeIf { it in minimum..maximum }

        fun validSha256(value: String): Boolean = digest.matches(value)

        private fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256")
            .digest(bytes).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }
}

private inline fun <T> List<T>.takeWhileIndexed(predicate: (Int, T) -> Boolean): List<T> {
    val result = ArrayList<T>()
    forEachIndexed { index, value -> if (!predicate(index, value)) return result else result += value }
    return result
}
