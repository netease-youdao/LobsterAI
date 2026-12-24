package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class ConversationShareTest {
    @Test fun headerRequiresVisibleContent() {
        val pixels = IntArray(240 * 80) { -1 }
        assertFalse(hasShareHeader(pixels))
        pixels.fill(0)
        assertFalse(hasShareHeader(pixels))
        pixels[0] = 0xff30323a.toInt()
        assertFalse(hasShareHeader(pixels))
        pixels.fill(0xff30323a.toInt(), 40 * 240 + 40, 40 * 240 + 76)
        assertTrue(hasShareHeader(pixels))
        // Same light blue as the 2x short-image device test.
        pixels.fill(0xffabcdef.toInt())
        assertTrue(hasShareHeader(pixels))
    }

    private val session = RemoteSessionSummary("s","d","Desktop","Title","","","succeeded","run")
    private fun message(id: String, ordinal: String, role: String="assistant", run: String="run", text: String="内容") =
        RemoteMessageItem(id,ordinal,"1",role,text,false,listOf(RemoteContentBlock("markdown",text,null)),"complete","complete",run)
    @Test fun questionAndWholeResponseSelectTogetherWithoutToolText() {
        val q=message("q","1","user")
        val tool=message("tool","2").copy(blocks=listOf(RemoteContentBlock("tool_input","secret",null)))
        val a=message("a","3")
        val rows=ConversationShareSelection.rows(listOf(q,tool,a),session,false,false)
        assertEquals(2,rows.size);assertEquals(2,rows[1].messages.size)
        assertEquals(setOf("q","tool"),ConversationShareSelection.defaults(rows,"a"))
        assertFalse(ConversationShareSelection.preview(rows[1]).blocks.any { it.text=="secret" })
    }
    @Test fun partialStreamingMissingContentAndHistoryBoundaryCannotBeShared() {
        val a=message("a","2")
        assertFalse(ConversationShareSelection.rows(listOf(a),session,true,false).single().eligible)
        assertFalse(ConversationShareSelection.rows(listOf(a),session,false,true).single().eligible)
        for (bad in listOf(a.copy(isReference=true),a.copy(status="streaming"),a.copy(contentState="desktop_only"),a.copy(blocks=listOf(RemoteContentBlock("unknown","x",null)))))
            assertFalse(ConversationShareSelection.rows(listOf(bad),session,false,false).any { it.eligible })
        assertFalse(ConversationShareSelection.rows(listOf(message("q","1","user"),a.copy(ordinal="4")),session,true,false).last().eligible)
    }
    @Test fun pairedQuestionDoesNotCrossRunAndActiveRunIsDisabled() {
        val q=message("q","1","user","old");val a=message("a","2")
        val rows=ConversationShareSelection.rows(listOf(q,a),session,false,false)
        assertEquals(setOf("a"),ConversationShareSelection.defaults(rows,"a"))
        assertFalse(ConversationShareSelection.rows(listOf(a),session.copy(runStatus="running"),false,false).single().eligible)
    }
    @Test fun finishedRunWithStaleStreamingProcessCanShareCompleteAnswer() {
        val q = message("q", "1", "user")
        val thinking = message("thinking", "2").copy(status = "streaming", preview = "thinking summary",
            blocks = listOf(RemoteContentBlock("thinking", "internal", null)))
        val tool = message("tool", "3").copy(status = "streaming", preview = "tool summary",
            blocks = listOf(RemoteContentBlock("tool_output", "result", null)))
        val answer = message("answer", "4")
        val messages = listOf(q, thinking, tool, answer)
        val rows = ConversationShareSelection.rows(messages, session, false, false)
        assertTrue(rows[1].eligible)
        assertEquals(setOf("q", "thinking"), ConversationShareSelection.defaults(rows, "answer"))
        assertEquals(listOf("内容"), ConversationShareSelection.preview(rows[1]).blocks.map { it.text })
        assertEquals(listOf("markdown"), rows[1].messages.flatMap { ConversationShareSelection.blocks(it) }.map { it.type })
        for (unknownOrActive in listOf(session.copy(runStatus = "running"), session.copy(runId = null, runStatus = null))) {
            assertFalse(ConversationShareSelection.rows(messages, unknownOrActive, false, false)[1].eligible)
        }
    }
    @Test fun finishedRunDoesNotAllowStreamingOrIncompleteExportedContent() {
        val answer = message("a", "1")
        val invalid = listOf(
            answer.copy(status = "streaming"),
            answer.copy(status = "streaming", blocks = listOf(RemoteContentBlock("thinking", "internal", null), RemoteContentBlock("markdown", "partial", null))),
            answer.copy(contentState = "desktop_only"),
            answer.copy(status = "streaming", blocks = emptyList(), preview = "unknown content"))
        for (value in invalid) {
            assertFalse(ConversationShareSelection.rows(listOf(value), session, false, false).any { it.eligible })
        }
    }
    @Test fun processSummariesAreExcludedFromSelectionPreview() {
        val process = message("process", "1").copy(preview = "internal summary",
            blocks = listOf(RemoteContentBlock("thinking", "internal", null)))
        val rows = ConversationShareSelection.rows(listOf(process, message("answer", "2")), session, false, false)
        assertEquals(listOf("内容"), ConversationShareSelection.preview(rows.single()).blocks.map { it.text })
    }
    @Test fun geometryHasNoGapsAndNeverTruncates() {
        for(height in listOf(1,599,600,601,12137,32000)) {
            val g=ConversationShareGeometry(height)
            assertEquals((0 until height).toList(),g.strips.flatMap { it.toList() })
            assertTrue(g.pixelWidth.toLong()*g.pixelHeight<=24_000_000)
        }
        assertEquals(2,ConversationShareGeometry(1000).scale)
        assertEquals(1,ConversationShareGeometry(20000).scale)
        assertThrows(IllegalArgumentException::class.java) { ConversationShareGeometry(32001) }
    }
    @Test fun formulasPreserveCodeAndEscapeUntrustedHtml() {
        val html=ConversationShareDocument.markdown("""
            inline \(a+b\), display \[\frac{1}{2}\].
            `\(code\)`
            ```latex
            ${'$'}${'$'}not math${'$'}${'$'}
            ```
            <script>alert('bad')</script>
            [unsafe](javascript:alert(1))
        """.trimIndent())
        assertEquals(2,Regex("class=\"math-source").findAll(html).count())
        assertTrue(html.contains("\\frac{1}{2}"));assertTrue(html.contains("&lt;script&gt;"))
        assertFalse(html.contains("href=\"javascript:"));assertTrue(html.contains("<code>\\(code\\)</code>"))
    }
    @Test fun wideTablesDisclosuresAndLongTailSurviveHtmlConversion() {
        val source="<details><summary>说明</summary>\n\n"+"完整内容\n\n".repeat(300)+"TAIL-END\n\n</details>\n\n| A | B | C | D | E |\n| --- | --- | --- | --- | --- |\n| a | b | c | d | e |"
        val html=ConversationShareDocument.markdown(source)
        assertTrue(html.contains("<details open>"));assertTrue(html.contains("TAIL-END"));assertTrue(html.contains("<table>"));assertTrue(html.contains("<td>e</td>"))
        assertEquals(300,Regex("完整内容").findAll(html).count())
    }
}
