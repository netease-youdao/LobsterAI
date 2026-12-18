package com.youdao.lobsterai

import android.text.Spanned
import android.text.style.ForegroundColorSpan
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.noties.markwon.Markwon
import io.noties.markwon.syntax.SyntaxHighlight
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteCodeHighlightTest {
    private val context get() = InstrumentationRegistry.getInstrumentation().targetContext
    private fun renderer(dark: Boolean = false) = remoteMarkdownRenderer(context, 17f,
        RemoteMarkdownTone.Primary, android.graphics.Color.BLUE, dark)
    private fun colors(text: Spanned) = text.getSpans(0, text.length, ForegroundColorSpan::class.java)

    @Test fun supportedGrammarsAndAliasesPreserveCodeExactly() {
        val samples = mapOf(
            "js" to "const x = 42; // 中文 👨‍👩‍👧‍👦",
            "JS filename=test.js" to "const x = true;",
            "java" to "class Example { int x = 42; }",
            "kt" to "val x = 42", "swift" to "let x = 42",
            "py" to "def f():\n    return 42", "json" to "{\"value\": 42}",
            "html" to "<script>alert('x')</script>", "css" to "body { color: red; }",
            "c" to "int x = 42;", "c++" to "int x = 42;", "cs" to "int x = 42;",
            "go" to "var x = 42", "sql" to "SELECT * FROM users;", "yml" to "value: true"
        )
        val markwon = renderer()
        val plain = Markwon.create(context)
        samples.forEach { (language, code) ->
            val source = "```$language\n$code\n```"
            val rendered = markwon.toMarkdown(source)
            assertEquals(language, plain.toMarkdown(source).toString(), rendered.toString())
            assertTrue("Missing colors for $language", colors(rendered).isNotEmpty())
        }
    }

    @Test fun unknownUnlabelledInlineAndOversizedCodeRemainPlain() {
        val markwon = renderer()
        val plain = Markwon.create(context)
        listOf("```unknown\nconst n = 1;\n```", "```\nconst n = 1;\n```", "`const n = 1;`",
            "```js\n" + "x".repeat(RemoteCodeHighlight.MAX_CODE_LENGTH + 1) + "\n```").forEach { source ->
            val result = markwon.toMarkdown(source)
            assertEquals(plain.toMarkdown(source).toString(), result.toString())
            assertTrue(colors(result).isEmpty())
        }
    }

    @Test fun incompleteFencesAndStringsRemainReadable() {
        val source = "```js\nconst value = \"unfinished"
        val result = renderer().toMarkdown(source)
        assertEquals(Markwon.create(context).toMarkdown(source).toString(), result.toString())
        assertTrue(colors(result).isNotEmpty())
    }

    @Test fun themesUseIndependentColorSpans() {
        val source = "```js\nconst value = 42;\n```"
        fun keywordColor(text: Spanned): Int {
            val start = text.toString().indexOf("const")
            return text.getSpans(start, start + 5, ForegroundColorSpan::class.java).first().foregroundColor
        }
        val light = renderer().toMarkdown(source)
        val dark = renderer(true).toMarkdown(source)
        assertEquals(0xffa626a4.toInt(), keywordColor(light))
        assertEquals(0xffc678dd.toInt(), keywordColor(dark))
        assertEquals(light.toString(), dark.toString())
    }

    @Test fun failedHighlighterFallsBackWithoutDamagingOtherMarkdown() {
        val code = "const x = 42;"
        for (error in listOf(RuntimeException("grammar"), StackOverflowError("regex"))) {
            val highlighter = RemoteCodeHighlight(SyntaxHighlight { _, _ -> throw error })
            assertEquals(code, highlighter.highlight("js", code))
        }
    }

    @Test fun unchangedBlocksReuseCachedHighlighting() {
        var calls = 0
        val highlighter = RemoteCodeHighlight(SyntaxHighlight { _, code -> calls++; code })
        repeat(3) { assertEquals("code", highlighter.highlight("JS", "code")) }
        assertEquals(1, calls)
        highlighter.highlight("js", "changed")
        assertEquals(2, calls)
    }
}
