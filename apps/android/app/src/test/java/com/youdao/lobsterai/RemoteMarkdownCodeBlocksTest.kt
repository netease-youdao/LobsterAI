package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteMarkdownCodeBlocksTest {
    private fun codes(source: String) = RemoteMarkdownCodeBlocks.parts(source).filterIsInstance<RemoteMarkdownCodeBlocks.Part.Code>()
    @Test fun preservesCodeAndSurroundingMarkdown() {
        val code = "const html = \"<script>x</script>\"; // 中文 👨‍👩‍👧‍👦\n"
        val parts = RemoteMarkdownCodeBlocks.parts("**before**\n\n```js file=example\n" + code + "```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |")
        assertEquals(RemoteMarkdownCodeBlocks.Part.Markdown("**before**\n\n"), parts.first())
        assertEquals(RemoteMarkdownCodeBlocks.Part.Code("js", code), parts[1])
        assertTrue((parts.last() as RemoteMarkdownCodeBlocks.Part.Markdown).source.contains("| A | B |"))
    }
    @Test fun supportsLongTildeIndentedAndIncompleteFences() {
        assertEquals("```\n", codes("````md\n```\n````").single().code)
        assertEquals("value\n", codes("~~~txt\nvalue\n~~~").single().code)
        assertEquals("x\n", codes("  ```js\n  x\n  ```").single().code)
        assertEquals("partial\n", codes("```js\npartial").single().code)
        assertEquals("a\n", codes("```js\r\na\r\n```").single().code)
    }
    @Test fun preservesNestedAndNonCodeMarkdown() {
        for (source in listOf("inline `code`", "> ```js\n> x\n> ```", "- item\n  ```js\n  x\n  ```", "    ```\n    indented")) {
            assertEquals(listOf(RemoteMarkdownCodeBlocks.Part.Markdown(source)), RemoteMarkdownCodeBlocks.parts(source))
        }
    }
    @Test fun referenceLinksKeepTheirOriginalParsingContext() {
        val source = "[link][ref]\n\n```js\nx\n```\n[ref]: https://example.com"
        assertEquals(listOf(RemoteMarkdownCodeBlocks.Part.Markdown(source)), RemoteMarkdownCodeBlocks.parts(source))
    }
    @Test fun multipleBlocksAndEmptyCode() {
        assertEquals(listOf("", "last\n"), codes("```\n```\ntext\n~~~sql\nlast\n~~~").map { it.code })
    }
}
