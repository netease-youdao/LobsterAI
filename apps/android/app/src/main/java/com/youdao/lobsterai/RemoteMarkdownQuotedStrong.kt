package com.youdao.lobsterai

import io.noties.markwon.ext.latex.JLatexMathBlock
import io.noties.markwon.ext.latex.JLatexMathNode
import org.commonmark.node.*
import java.util.UUID

internal object RemoteMarkdownQuotedStrong {
    // CommonMark sees punctuation at the inner edge of ** in 字**“词”**字.
    // Only adjust complete pairs. An unfinished quote in a streaming reply
    // must not consume the opening ** of a later bold span.
    // In **“猫”**粗体** the middle delimiter already opens a complete word.
    private val quoted = Regex("""(?<![\\*])\*\*(“[^*\r\n]*”|‘[^*\r\n]*’|「[^*\r\n]*」|『[^*\r\n]*』)\*\*(?!\*|[^\s*]+\*\*(?=\s|$))""")

    fun parse(source: String, parser: (String) -> Node): Node {
        if ("**" !in source || !quoted.containsMatchIn(source)) return parser(source)
        val marker = UUID.randomUUID().toString()
        val document = parser(quoted.replace(source) { "**$marker${it.groupValues[1]}$marker**" })
        fun String.restore() = replace(marker, "")
        document.accept(object : AbstractVisitor() {
            override fun visit(text: Text) { text.literal = text.literal.restore() }
            override fun visit(code: Code) { code.literal = code.literal.restore() }
            override fun visit(block: IndentedCodeBlock) { block.literal = block.literal.restore() }
            override fun visit(block: FencedCodeBlock) {
                block.info = block.info?.restore()
                block.literal = block.literal.restore()
            }
            override fun visit(html: HtmlInline) { html.literal = html.literal.restore() }
            override fun visit(html: HtmlBlock) { html.literal = html.literal.restore() }
            override fun visit(link: Link) {
                link.destination = link.destination.restore()
                link.title = link.title?.restore()
                visitChildren(link)
            }
            override fun visit(image: Image) {
                image.destination = image.destination.restore()
                image.title = image.title?.restore()
                visitChildren(image)
            }
            override fun visit(node: CustomNode) {
                if (node is JLatexMathNode) node.latex(node.latex().restore())
                visitChildren(node)
            }
            override fun visit(block: CustomBlock) {
                if (block is JLatexMathBlock) block.latex(block.latex().restore())
                visitChildren(block)
            }
        })
        return document
    }
}
