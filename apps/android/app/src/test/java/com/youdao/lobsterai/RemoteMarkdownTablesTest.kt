package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteMarkdownTablesTest {
    @Test fun longReplyColumnsScrollWithoutWideningShortLabelsOrTwoColumnTables() {
        val content = listOf(28f, 320f, 600f, 200f)
        val minimum = content.map { maxOf(70f, RemoteMarkdownTables.proseMinimum(4, it, 14f, 12)) }
        val widths = RemoteMarkdownTables.widths(content, 343f, minimum)
        assertTrue(widths.sum() > 343)
        assertEquals(70, widths.first())
        assertTrue(widths.drop(1).all { it - 24 >= 140 })
        assertEquals(0f, RemoteMarkdownTables.proseMinimum(2, 600f, 14f, 12), 0f)
    }

    @Test fun extractsMultipleTablesWithoutLosingSurroundingMarkdown() {
        val source = "前文\n\n| 日期 | 温度 |\n| --- | ---: |\n| 10/22 | **15.6** |\n\n后文\n\n| A | B |\n| :---: | --- |\n| 1 | 2 |"
        val parts = RemoteMarkdownTables.parts(source)
        assertEquals(2, parts.filterIsInstance<RemoteMarkdownTables.Part.Table>().size)
        assertTrue(parts.filterIsInstance<RemoteMarkdownTables.Part.Markdown>().any { it.source.contains("后文") })
        assertTrue(parts.first() is RemoteMarkdownTables.Part.Markdown)
    }
    @Test fun preservesEscapedPipesAndMatchingCodeFences() {
        assertEquals(listOf("a\\|b", "``x|`y``", "z"), RemoteMarkdownTables.cells("| a\\|b | ``x|`y`` | z |"))
        val code = "````text\n| A | B |\n| --- | --- |\n```\n| 1 | 2 |\n````"
        assertTrue(RemoteMarkdownTables.parts(code).none { it is RemoteMarkdownTables.Part.Table })
        for (prefix in listOf("    ", "\t", "> ", "- ")) {
            assertTrue(RemoteMarkdownTables.parts(prefix + "| A | B |\n" + prefix + "| --- | --- |")
                .none { it is RemoteMarkdownTables.Part.Table })
        }
    }
    @Test fun partialStreamingTableStaysReadableUntilSeparatorCompletes() {
        val initial = "| 日期 | 天气 |\n| -- | --"
        assertEquals(listOf(RemoteMarkdownTables.Part.Markdown(initial)), RemoteMarkdownTables.parts(initial))
        val completed = initial + "- |"
        // The first separator is still incomplete: preserve source rather than guessing a table.
        assertEquals(listOf(RemoteMarkdownTables.Part.Markdown(completed)), RemoteMarkdownTables.parts(completed))
    }
    @Test fun autoColumnsFitViewportAndPreserveNaturalRelativeWidths() {
        val widths = RemoteMarkdownTables.widths(listOf(55f, 110f, 80f, 110f, 85f), 360f, 50f)
        assertTrue(widths[0] < widths[1])
        assertTrue(widths.all { it >= 50 })
        assertEquals(360, widths.sum())
        assertEquals(5, widths.size)
        val dates = RemoteMarkdownTables.widths(listOf(65f, 110f, 80f), 230f, listOf(65f, 50f, 50f))
        assertTrue(dates[0] >= 65)
        assertEquals(230, dates.sum())
        assertEquals(listOf(50, 50, 50, 50, 50), RemoteMarkdownTables.widths(List(5) { 100f }, 200f, 50f))
        assertTrue(RemoteMarkdownTables.widths(emptyList(), 100f, 50f).isEmpty())
    }
}
