package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteFileChangesTest {
    private fun parse(name: String?, text: String) = RemoteActivityPresentation.fileChanges(name, text)
    private fun change(before: String?, after: String) = RemoteActivityPresentation.FileChange(before, after)

    @Test fun actualRemoteEditBatchPreservesOrderDeletionAndInsertion() {
        val text = """{"path":"/tmp/resume.html","edits":[{"oldText":"delete","newText":""},{"oldText":"old font","newText":"new font"},{"oldText":"","newText":"insert"}]}"""
        for (name in listOf("edit", "Edit", "edit_file", "MultiEdit")) {
            assertEquals(listOf(change("delete", ""), change("old font", "new font"), change("", "insert")), parse(name, text))
            assertEquals("/tmp/resume.html", RemoteActivityPresentation.toolInputDisplay(name, text))
        }
    }

    @Test fun legacySingleEditsAndWriteKeepWhitespaceAndUnicode() {
        for ((old, new) in listOf("old_string" to "new_string", "oldText" to "newText", "old_text" to "new_text")) {
            assertEquals(listOf(change("  中文\n", "🦞\n\n")), parse("Edit", """{"$old":"  中文\n","$new":"🦞\n\n"}"""))
        }
        assertEquals(listOf(change(null, "  code\n")), parse("write_file", """{"content":"  code\n"}"""))
    }

    @Test fun incompleteInvalidAndUnchangedEditsDoNotCreateChanges() {
        for (text in listOf("", "{", "null", "[]", "{}", """{"edits":null}""", """{"edits":"bad"}""",
            """{"oldText":1,"newText":"x"}""", """{"oldText":"same","newText":"same"}""")) {
            assertTrue(text, parse("edit", text).isEmpty())
        }
        assertEquals(listOf(change("a", "b")), parse("edit", """{"edits":[null,42,{}, {"oldText":"a","newText":"b"}, {"oldText":"missing"}]}"""))
    }

    @Test fun otherToolsAndLegacyPathOnlyMessagesKeepExistingBehavior() {
        for (name in listOf(null, "Read", "Bash", "browser", "unknown")) {
            assertTrue(parse(name, """{"edits":[{"oldText":"a","newText":"b"}]}""").isEmpty())
        }
        for (name in listOf("Read", "Edit", "MultiEdit", "Write")) {
            val text = """{"file_path":"legacy.js"}"""
            assertTrue(parse(name, text).isEmpty())
            assertEquals("legacy.js", RemoteActivityPresentation.toolInputDisplay(name, text))
        }
    }
    @Test fun lineStatisticsMatchDesktopIncludingContextAndTrailingLines() {
        fun stats(before: String?, after: String) = RemoteActivityPresentation.diffStats(listOf(change(before, after)))
        fun expected(added: Int, removed: Int) = RemoteActivityPresentation.DiffStats(added, removed)
        assertEquals(expected(2, 1), stats("keep\nold\ntail", "keep\nnew\nextra\ntail"))
        assertEquals(expected(1, 1), stats("a\nb\na", "a\na\nb"))
        assertNull(stats("same\n", "same\n"))
        assertEquals(expected(2, 0), stats(null, "file\n"))
        assertEquals(expected(1, 1), stats("", "insert"))
        assertEquals(expected(0, 1), stats("remove\n", ""))
        assertNull(RemoteActivityPresentation.diffStats(emptyList()))
        assertEquals(expected(3, 2), RemoteActivityPresentation.diffStats(listOf(change("a", "b"), change("c", "d\ne"))))
        val large = (0 until 800).joinToString("\n") { "line $it" }
        assertEquals(expected(1, 0), stats(large, "insert\n$large"))
    }

}
