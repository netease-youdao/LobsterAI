package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteMarkdownDisclosuresTest {
    @Test fun extractsTitleAndKeepsSurroundingMarkdown() {
        val parts = RemoteMarkdownDisclosures.parse("before\n<details><summary>**Title** &amp; `code`</summary>\nbody\n</details>\nafter")
        assertEquals(3, parts.size)
        val disclosure = parts[1] as RemoteMarkdownDisclosures.Part.Disclosure
        assertEquals("Title & code", disclosure.title)
        assertFalse(disclosure.initiallyOpen)
        assertEquals(listOf(RemoteMarkdownDisclosures.Part.Markdown("\nbody\n")), disclosure.body)
        assertEquals(RemoteMarkdownDisclosures.Part.Markdown("before\n"), parts.first())
        assertEquals(RemoteMarkdownDisclosures.Part.Markdown("\nafter"), parts.last())
    }

    @Test fun preservesOrdinaryMarkdownCodeCommentsAndIncompleteContent() {
        listOf(
            "# Heading\n\n**bold** [link](https://example.com)\n\n- item\n\n> quote",
            "```html\n<details><summary>Code</summary></details>\n````",
            "~~~~html\n<details>\n~~~~", "```html\n<details>",
            "`<details>`", "``<summary>`code`</summary>``", "    <details>",
            "> ```html\n> <details>code</details>\n> ```",
            "- ```html\n  <details>code</details>\n  ```",
            "<!-- <details><summary>hidden</summary></details> -->",
            "<details-panel>custom</details-panel>",
            "before\n<details><summary>Title</summary>streaming body",
        ).forEach { source ->
            assertEquals(source, listOf(RemoteMarkdownDisclosures.Part.Markdown(source)), RemoteMarkdownDisclosures.parse(source))
        }
    }

    @Test fun supportsNestedDisclosuresAndBooleanOpenAttribute() {
        val source = "<details title='open'><summary>Outer</summary><details open=\"false\"><summary>Inner</summary>body</details></details>"
        val outer = RemoteMarkdownDisclosures.parse(source).single() as RemoteMarkdownDisclosures.Part.Disclosure
        assertFalse(outer.initiallyOpen)
        val inner = outer.body.single() as RemoteMarkdownDisclosures.Part.Disclosure
        assertTrue(inner.initiallyOpen)
        assertEquals("Inner", inner.title)
    }

    @Test fun ignoresAttributesAndPreservesCodeMathAndTablesInBody() {
        val body = "\n```swift\nprint(1)\n````\n\n${'$'}${'$'}x^2${'$'}${'$'}\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n"
        val source = "<details title=\"a > b\" onclick=\"bad()\"><summary style='color:red'>Title</summary>$body</details>"
        val part = RemoteMarkdownDisclosures.parse(source).single() as RemoteMarkdownDisclosures.Part.Disclosure
        assertEquals("Title", part.title)
        assertEquals(listOf(RemoteMarkdownDisclosures.Part.Markdown(body)), part.body)
    }

    @Test fun resumesAfterLongFenceAndSupportsMissingSummary() {
        val parts = RemoteMarkdownDisclosures.parse("```html\n<details>code</details>\n````\n<details open>body</details>")
        assertEquals(2, parts.size)
        val part = parts[1] as RemoteMarkdownDisclosures.Part.Disclosure
        assertEquals("", part.title)
        assertTrue(part.initiallyOpen)
        assertEquals(listOf(RemoteMarkdownDisclosures.Part.Markdown("body")), part.body)
    }
}
