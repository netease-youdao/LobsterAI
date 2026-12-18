package com.youdao.lobsterai

import org.commonmark.node.AbstractVisitor
import org.commonmark.node.Code
import org.commonmark.node.HardLineBreak
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.Text
import org.commonmark.parser.Parser

/** Extract disclosure structure only; all visible Markdown still goes through Markwon. */
internal object RemoteMarkdownDisclosures {
    sealed interface Part {
        data class Markdown(val source: String) : Part
        data class Disclosure(val title: String, val body: List<Part>, val initiallyOpen: Boolean) : Part
    }

    private val container = """(?: {0,3}>[ \t]?)*(?: {0,3}(?:[-+*]|\d+[.)])[ \t]+)?"""
    private val fence = """(?m)^${container} {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^(?: {0,3}>[ \t]?)* {0,3}\1[`~]*[ \t]*(?:\n|$)|\z)"""
    private val code = """(`+)(?!`)[\s\S]*?(?<!`)\2(?!`)|(?m)^(?: {4}|\t)[^\n]*"""
    private val comment = """<!--[\s\S]*?(?:-->|\z)"""
    private val tag = """(?<!\\)</?(?:details|summary)(?=[\s/>])(?:[^>"']|"[^"]*"|'[^']*')*>"""
    private val tokens = Regex(listOf(fence, code, comment, tag).joinToString("|"), RegexOption.IGNORE_CASE)
    private val openAttribute = Regex(
        """^<details\s+(?:[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?\s+)*open(?:\s|=|/?>)""",
        RegexOption.IGNORE_CASE,
    )

    fun parse(source: String): List<Part> = parse(source, 0)

    private fun parse(source: String, depth: Int): List<Part> {
        // Bound recursion for untrusted server content; preserve the source on fallback.
        if (depth >= 16 || !source.contains("<details", ignoreCase = true)) return listOf(Part.Markdown(source))
        val tags = tokens.findAll(source).filter {
            it.value.startsWith("<") && !it.value.startsWith("<!--")
        }.toList()
        val parts = mutableListOf<Part>()
        var cursor = 0
        var index = 0
        while (index < tags.size) {
            val opening = tags[index]
            if (!opening.value.startsWith("<details", ignoreCase = true)) { index++; continue }
            var nesting = 1
            var end = index + 1
            while (end < tags.size && nesting > 0) {
                val value = tags[end].value
                if (value.startsWith("<details", ignoreCase = true)) nesting++
                if (value.startsWith("</details", ignoreCase = true)) nesting--
                if (nesting > 0) end++
            }
            // Incomplete streaming content remains readable until a closing tag arrives.
            if (nesting != 0) break
            val closing = tags[end]
            val summary = tags.getOrNull(index + 1)
            val summaryEnd = tags.getOrNull(index + 2)
            val hasSummary = summary != null && summaryEnd != null &&
                summary.value.startsWith("<summary", ignoreCase = true) &&
                summaryEnd.value.startsWith("</summary", ignoreCase = true) &&
                summaryEnd.range.last < closing.range.first &&
                source.substring(opening.range.last + 1, summary.range.first).isBlank()
            val title = if (hasSummary) plainTitle(source.substring(summary!!.range.last + 1, summaryEnd!!.range.first)) else ""
            val bodyStart = if (hasSummary) summaryEnd!!.range.last + 1 else opening.range.last + 1
            val before = source.substring(cursor, opening.range.first)
            if (before.isNotBlank()) parts += Part.Markdown(before)
            parts += Part.Disclosure(title, parse(source.substring(bodyStart, closing.range.first), depth + 1),
                openAttribute.containsMatchIn(opening.value))
            cursor = closing.range.last + 1
            index = end + 1
        }
        if (parts.isEmpty()) return listOf(Part.Markdown(source))
        val tail = source.substring(cursor)
        if (tail.isNotBlank()) parts += Part.Markdown(tail)
        return parts
    }

    private fun plainTitle(source: String): String = buildString {
        Parser.builder().build().parse(source).accept(object : AbstractVisitor() {
            override fun visit(text: Text) { append(text.literal) }
            override fun visit(code: Code) { append(code.literal) }
            override fun visit(softLineBreak: SoftLineBreak) { append(' ') }
            override fun visit(hardLineBreak: HardLineBreak) { append(' ') }
        })
    }.trim()
}
