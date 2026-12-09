package com.youdao.lobsterai

import java.net.URLDecoder
import java.util.Locale

/** Display-only cleanup; artifact metadata remains the source of file access. */
internal object RemoteGeneratedImagePresentation {
    private val imageExtensions = setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "avif")
    private val fileOnlyNotice = Regex("""^\[([^\]\n]+)\]\((file://[^\n()]+)\)$""")
    private val windowsPath = Regex("^[A-Za-z]:/")

    fun text(source: String, type: String, artifacts: List<RemoteContentBlock>): String {
        if (type !in setOf("notice", "text", "markdown")) return source
        val names = artifacts.mapNotNull { block ->
            block.name?.takeIf {
                block.type == "artifact" && block.artifactId != null &&
                    it.substringAfterLast('.', "").lowercase(Locale.ROOT) in imageExtensions
            }
        }.toSet()
        if (names.isEmpty()) return source
        fun matches(raw: String): Boolean {
            var path = raw.trim().removeSurrounding("`").removePrefix("file://")
            // URLDecoder uses form encoding: protect literal '+' in file names.
            path = runCatching { URLDecoder.decode(path.replace("+", "%2B"), "UTF-8") }
                .getOrDefault(path).replace('\\', '/')
            if (!path.startsWith('/') && !windowsPath.containsMatchIn(path)) return false
            return path.substringAfterLast('/') in names
        }
        if (type == "notice") {
            // Preserve additional prose, especially failure explanations.
            val match = fileOnlyNotice.matchEntire(source.trim()) ?: return source
            return if (match.groupValues[1] in names && matches(match.groupValues[2])) "" else source
        }
        var fenceCharacter: Char? = null
        var fenceCount = 0
        val originalLines = source.split('\n')
        val lines = originalLines.filter { line ->
            val trimmed = line.trim()
            val first = trimmed.firstOrNull()
            if (first == '`' || first == '~') {
                val count = trimmed.takeWhile { it == first }.length
                if (count >= 3) {
                    if (fenceCharacter == null) {
                        fenceCharacter = first
                        fenceCount = count
                    } else if (first == fenceCharacter && count >= fenceCount && trimmed.drop(count).isBlank()) {
                        fenceCharacter = null
                    }
                    return@filter true
                }
            }
            if (fenceCharacter != null || line.startsWith("    ") || line.startsWith('\t') ||
                !trimmed.startsWith("MEDIA:")) return@filter true
            !matches(trimmed.removePrefix("MEDIA:"))
        }
        return if (lines.size == originalLines.size) source else lines.joinToString("\n")
    }
}
