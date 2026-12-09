package com.youdao.lobsterai

import org.commonmark.node.FencedCodeBlock
import org.commonmark.parser.Parser

/** Extract verified top-level fences; nested containers stay with the original renderer. */
internal object RemoteMarkdownCodeBlocks {
    sealed interface Part {
        data class Markdown(val source: String) : Part
        data class Code(val language: String, val code: String) : Part
    }
    private val parser = Parser.builder().build()
    private val opening = Regex("^ {0,3}(`{3,}|~{3,})(.*)$")

    fun parts(source: String): List<Part> {
        val fallback = listOf(Part.Markdown(source))
        // Reference definitions can apply across a code fence. Keep their shared parser context.
        if (Regex("""(?m)^ {0,3}\[[^\]\n]+\]:[ \t]*\S""").containsMatchIn(source)) return fallback
        val blocks = buildList {
            var node = parser.parse(source).firstChild
            while (node != null) {
                if (node is FencedCodeBlock) add(node)
                node = node.next
            }
        }
        if (blocks.isEmpty()) return fallback
        val lines = source.splitToSequence('\n').toList()
        val result = mutableListOf<Part>()
        var offset = 0
        var proseStart = 0
        var index = 0
        var blockIndex = 0
        while (index < lines.size) {
            val line = lines[index].removeSuffix("\r")
            val match = opening.matchEntire(line)
            if (match == null || (match.groupValues[1][0] == '`' && '`' in match.groupValues[2])) {
                offset += lines[index].length + if (index < lines.lastIndex) 1 else 0
                index++
                continue
            }
            val start = offset
            val fence = match.groupValues[1]
            offset += lines[index].length + if (index < lines.lastIndex) 1 else 0
            index++
            while (index < lines.size) {
                val raw = lines[index].removeSuffix("\r")
                val trimmed = raw.trimStart(' ')
                val closing = raw.length - trimmed.length <= 3 &&
                    trimmed.takeWhile { it == fence[0] }.length >= fence.length &&
                    trimmed.dropWhile { it == fence[0] }.isBlank()
                offset += lines[index].length + if (index < lines.lastIndex) 1 else 0
                index++
                if (closing) break
            }
            val parsed = parser.parse(source.substring(start, offset)).firstChild as? FencedCodeBlock ?: return fallback
            val expected = blocks.getOrNull(blockIndex++) ?: return fallback
            // This also rejects a fence inside a list or HTML block without changing its semantics.
            if (parsed.literal != expected.literal || parsed.info != expected.info) return fallback
            if (start > proseStart) result += Part.Markdown(source.substring(proseStart, start))
            result += Part.Code(expected.info.trim().takeWhile { !it.isWhitespace() }, expected.literal)
            proseStart = offset
        }
        if (blockIndex != blocks.size) return fallback
        if (proseStart < source.length) result += Part.Markdown(source.substring(proseStart))
        return result
    }
}
