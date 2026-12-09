package com.youdao.lobsterai

import java.io.InputStream
import java.io.ByteArrayOutputStream
import java.util.UUID

internal enum class FeedbackCategory(val wire: String, val zh: String, val en: String) {
    ISSUE("issue", "问题反馈", "Report an issue"), SUGGESTION("suggestion", "功能建议", "Suggest a feature"),
    AI_REPORT("ai_report", "AI 内容举报", "Report AI content")
}
internal object FeedbackLimits {
    const val TEXT = 10_000
    const val IMAGES = 10
    const val IMAGE_BYTES = 5 * 1024 * 1024
    const val TOTAL_IMAGE_BYTES = 20 * 1024 * 1024
    const val LOG_BYTES = 50L * 1024 * 1024
}
internal enum class FeedbackError(val zh: String, val en: String) {
    INVALID("请填写反馈内容", "Please describe your feedback"),
    TEXT("反馈内容最多 10,000 字", "Feedback cannot exceed 10,000 characters"),
    IMAGE_COUNT("最多上传 10 张图片", "You can attach up to 10 images"),
    IMAGE_SIZE("单张图片不能超过 5 MB，请重新选择", "Each image must be within 5 MB. Please choose another image"),
    IMAGE_TOTAL("图片附件过大，请减少图片后重试", "Attachments are too large. Remove some images and try again"),
    IMAGE_TYPE("图片格式不支持，请选择 JPG、PNG、GIF 或 WebP 图片", "Choose a JPG, PNG, GIF or WebP image"),
    IMAGE_READ("图片读取失败，请重新选择", "Couldn't read the image. Please choose it again"),
    PICKER("无法打开相册，请稍后重试", "Couldn't open the photo picker. Please try again"),
    LOG_SIZE("诊断日志超过 50 MB，请取消附上日志后提交", "Logs exceed 50 MB. Turn off diagnostic logs and submit again"),
    LOG_FAILED("诊断日志打包失败，请重试或取消附上日志", "Couldn't prepare logs. Try again or turn off diagnostic logs"),
    LOGIN("登录已失效，请重新登录后提交", "Your session expired. Sign in again to submit"),
    ACCOUNT("账号已变化，请重新填写反馈", "Account changed. Please start a new feedback"),
    OFFLINE("网络连接失败，请检查网络后重试", "Couldn't connect. Check your network and try again"),
    TIMEOUT("提交超时，请稍后重试", "The request timed out. Please try again"),
    RATE("提交过于频繁，请稍后再试", "Too many requests. Please try again later"),
    FAILED("提交失败，请稍后重试", "Couldn't submit feedback. Please try again")
}
internal class FeedbackException(val reason: FeedbackError) : Exception(reason.name)
internal data class FeedbackImage(val bytes: ByteArray, val mime: String, val thumbnail: ByteArray = byteArrayOf(), val id: String = UUID.randomUUID().toString()) {
    val extension: String get() = when (mime) { "image/png" -> "png"; "image/gif" -> "gif"; "image/webp" -> "webp"; else -> "jpg" }
    override fun toString() = "FeedbackImage(redacted)"
}
internal data class FeedbackDraft(val requestId: String = UUID.randomUUID().toString(),
    val category: FeedbackCategory = FeedbackCategory.ISSUE, val content: String = "",
    val includeLogs: Boolean = true, val images: List<FeedbackImage> = emptyList()) {
    fun validate() {
        if (runCatching { UUID.fromString(requestId).toString() == requestId }.getOrDefault(false).not() || content.isBlank()) throw FeedbackException(FeedbackError.INVALID)
        if (content.length > FeedbackLimits.TEXT) throw FeedbackException(FeedbackError.TEXT)
        validateImages(images)
    }
    override fun toString() = "FeedbackDraft(redacted)"
    companion object {
        fun validateImages(images: List<FeedbackImage>) {
            if (images.size > FeedbackLimits.IMAGES) throw FeedbackException(FeedbackError.IMAGE_COUNT)
            for (image in images) {
                if (image.bytes.isEmpty()) throw FeedbackException(FeedbackError.IMAGE_READ)
                if (image.bytes.size > FeedbackLimits.IMAGE_BYTES) throw FeedbackException(FeedbackError.IMAGE_SIZE)
                if (feedbackMime(image.bytes) != image.mime) throw FeedbackException(FeedbackError.IMAGE_TYPE)
            }
            if (images.sumOf { it.bytes.size.toLong() } > FeedbackLimits.TOTAL_IMAGE_BYTES) throw FeedbackException(FeedbackError.IMAGE_TOTAL)
        }
    }
}
internal fun feedbackMime(bytes: ByteArray): String? {
    fun starts(vararg values: Int) = bytes.size >= values.size && values.indices.all { bytes[it].toInt() and 255 == values[it] }
    fun ascii(from: Int, length: Int) = if (bytes.size >= from + length) String(bytes, from, length, Charsets.US_ASCII) else ""
    return when {
        starts(137,80,78,71,13,10,26,10) -> "image/png"
        starts(255,216,255) -> "image/jpeg"
        ascii(0,6) in listOf("GIF87a", "GIF89a") -> "image/gif"
        ascii(0,4) == "RIFF" && ascii(8,4) == "WEBP" -> "image/webp"
        else -> null
    }
}
internal fun readFeedbackBytes(input: InputStream, max: Int, error: FeedbackError): ByteArray {
    val output = ByteArrayOutputStream(); val buffer = ByteArray(8192)
    while (true) {
        val count = input.read(buffer); if (count < 0) break
        if (output.size().toLong() + count > max) throw FeedbackException(error)
        output.write(buffer, 0, count)
    }
    return output.toByteArray()
}
internal fun feedbackTrimText(text: String): String {
    if (text.length <= FeedbackLimits.TEXT) return text
    var end = FeedbackLimits.TEXT
    if (Character.isHighSurrogate(text[end - 1]) && Character.isLowSurrogate(text[end])) end--
    return text.substring(0, end)
}
