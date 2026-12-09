package com.youdao.lobsterai

import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.node.*
import org.commonmark.parser.Parser

private val excerptParser = Parser.builder().extensions(listOf(TablesExtension.create())).build()

internal fun agentSettingsExcerpt(source: String): String? {
    fun plain(node: Node) = buildString {
        node.accept(object : AbstractVisitor() {
            override fun visit(text: Text) { append(text.literal) }
            override fun visit(code: Code) { append(code.literal) }
            override fun visit(line: SoftLineBreak) { append(' ') }
            override fun visit(line: HardLineBreak) { append(' ') }
        })
    }.trim()
    val fragments = mutableListOf<String>()
    var block = excerptParser.parse(source).firstChild
    while (block != null) {
        when (block) {
            is Paragraph, is BlockQuote -> fragments.add(plain(block))
            is Heading -> if (fragments.isEmpty()) fragments.add(plain(block))
            is ListBlock -> generateSequence(block.firstChild) { it.next }.take(3).forEach { fragments.add(plain(it)) }
        }
        if (fragments.sumOf { it.length } >= 120) break
        block = block.next
    }
    return fragments.filter { it.isNotEmpty() }.joinToString(" · ").takeIf { it.isNotBlank() }
}
