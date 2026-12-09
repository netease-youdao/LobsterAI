package com.youdao.lobsterai

import java.util.Locale

/** Album selection uses the existing upload byte limit and never treats video as an image. */
internal object AlbumMediaPolicy {
    enum class Kind { IMAGE, VIDEO }
    fun mimeType(providerMime: String?, name: String): String {
        val declared = providerMime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)?.takeIf(String::isNotEmpty)
        if (declared != null && declared != "application/octet-stream") return declared
        return when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
            "jpg", "jpeg" -> "image/jpeg"
            "png", "gif", "webp", "heic", "heif", "avif", "bmp" -> "image/${name.substringAfterLast('.').lowercase(Locale.ROOT)}"
            "mp4" -> "video/mp4"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "m4v" -> "video/x-m4v"
            else -> "application/octet-stream"
        }
    }
    fun kind(mime: String): Kind? = when {
        mime.lowercase(Locale.ROOT).startsWith("image/") -> Kind.IMAGE
        mime.lowercase(Locale.ROOT).startsWith("video/") -> Kind.VIDEO
        else -> null
    }
    fun validSize(bytes: Long?): Boolean = bytes == null || bytes in 1..(64L * 1024 * 1024)
    data class Selection<T>(val items: List<T>, val truncated: Boolean)
    fun <T> selection(items: List<T>, remaining: Int = 10): Selection<T> {
        val unique = items.distinct()
        val limit = remaining.coerceIn(0, 10)
        return Selection(unique.take(limit), unique.size > limit)
    }
    fun videoName(name: String, mime: String): String {
        val safe = name.substringAfterLast('/').substringAfterLast('\\').filterNot(Char::isISOControl).trim()
        val extension = safe.substringAfterLast('.', "")
        if (extension.isNotEmpty() && safe.substringBeforeLast('.').isNotBlank()) {
            require(extension.length <= 32) { "Invalid video extension" }
            return boundedName(safe.substringBeforeLast('.'), extension)
        }
        val fallback = when (mime.lowercase(Locale.ROOT)) {
            "video/mp4" -> "mp4"
            "video/quicktime" -> "mov"
            "video/webm" -> "webm"
            "video/x-m4v" -> "m4v"
            else -> error("Unknown video extension")
        }
        return boundedName(safe.trimEnd('.').ifBlank { "video" }, fallback)
    }

    // The server checks UTF-8 bytes, not Kotlin UTF-16 character count.
    private fun boundedName(stem: String, extension: String): String {
        val suffix = ".$extension"
        val budget = 255 - suffix.toByteArray(Charsets.UTF_8).size
        val result = StringBuilder()
        var bytes = 0
        var offset = 0
        while (offset < stem.length) {
            val codePoint = stem.codePointAt(offset)
            val next = String(Character.toChars(codePoint))
            val length = next.toByteArray(Charsets.UTF_8).size
            if (bytes + length > budget || result.length + next.length > 180 - suffix.length) break
            result.append(next)
            bytes += length
            offset += Character.charCount(codePoint)
        }
        return result.toString().ifBlank { "video" } + suffix
    }
}
