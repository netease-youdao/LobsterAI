package com.youdao.lobsterai

import io.noties.markwon.inlineparser.MarkwonInlineParser
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.parser.Parser
import org.commonmark.renderer.html.HtmlRenderer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteMarkdownTest {
    private fun render(source: String): String {
        val tables = listOf(TablesExtension.create())
        val parser = Parser.builder().extensions(tables)
            .inlineParserFactory(MarkwonInlineParser.factoryBuilder().build()).build()
        val document = RemoteMarkdownQuotedStrong.parse(RemoteMarkdown.normalize(source), parser::parse)
        return HtmlRenderer.builder().extensions(tables).build().render(document).trim()
    }

    @Test fun quotedStrongInRepliesTablesAndShares() {
        val source = "属于**“赛博朋克程序员猫”**风格"
        val expected = "属于<strong>“赛博朋克程序员猫”</strong>风格"
        assertEquals("<p>$expected</p>", render(source))
        assertEquals("<p>$expected</p>", ConversationShareDocument.markdown(source).trim())
        assertTrue(render("|类别|风格|\n|---|---|\n|图|$source|").contains("<td>$expected</td>"))
        assertEquals("<p><strong>「猫」</strong>和<strong>『狗』</strong>都叫<strong>‘小白’</strong>。</p>",
            render("**「猫」**和**『狗』**都叫**‘小白’**。"))
    }

    @Test fun quotedStrongPreservesLiteralsAndUnfinishedReplies() {
        val source = "属于**“猫”**风格"
        assertEquals("<p><code>$source</code></p>", render("`$source`"))
        assertEquals("<pre><code>$source\n</code></pre>", render("~~~\n$source\n~~~"))
        assertEquals("<p>$source</p>", render("""属于\*\*“猫”\*\*风格"""))
        assertEquals("<p>属于**“猫”</p>", render("属于**“猫”"))
        assertEquals("<p>如**“未完，后面<strong>粗体</strong></p>", render("如**“未完，后面**粗体**"))
        assertEquals("<p>如**“猫”*</p>", render("如**“猫”*"))
        assertEquals("<p>前**“猫”<strong>粗体</strong></p>", render("前**“猫”**粗体**"))
        assertEquals("<p>前**“测试<strong>加粗</strong>结束”**后</p>", render("前**“测试**加粗**结束”**后"))
        assertEquals("<p><a href=\"https://example.org/\">属于<strong>“猫”</strong>风格</a></p>",
            render("[$source](https://example.org/)"))
        assertEquals("<p><strong>普通</strong>“猫”<strong>加粗</strong></p>", render("**普通**“猫”**加粗**"))
    }

    @Test fun normalizesMathOutsideCode() {
        val normalized = RemoteMarkdown.normalize("公式 \\(x^2\\) 和 ${'$'}${'$'}\n\\frac{1}{2}\n${'$'}${'$'}\n\n`\\(raw\\)`")
        assertTrue(normalized.contains("${'$'}${'$'}x^2${'$'}${'$'}"))
        assertTrue(normalized.contains("${'$'}${'$'}\n\\frac{1}{2}\n${'$'}${'$'}"))
        assertTrue(normalized.contains("`\\(raw\\)`"))
    }

    @Test fun leavesPlainMarkdownUntouched() {
        assertEquals("# 标题\n\n**粗体**", RemoteMarkdown.normalize("# 标题\n\n**粗体**"))
    }
}
