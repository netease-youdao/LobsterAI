package com.youdao.lobsterai

import java.io.File
import java.io.RandomAccessFile
import org.junit.Assert.*
import org.junit.Test

class TextPreviewPageTest {
    private fun withFile(block: (RandomAccessFile) -> Unit) {
        val file = File.createTempFile("text-preview", ".txt")
        try {
            RandomAccessFile(file, "rw").use(block)
        } finally {
            file.delete()
        }
    }

    @Test fun retainsSmallFileRenderingAndDoesNotRunPartialHtml() = withFile { file ->
        file.setLength(1_048_576)
        assertTrue(TextPreviewPage.read(file.channel, 0, RemoteFilePreviewKind.MARKDOWN).renderMarkdown)
        file.setLength(TextPreviewPage.FULL_LIMIT.toLong())
        val full = TextPreviewPage.read(file.channel, 0, RemoteFilePreviewKind.MARKDOWN)
        assertEquals(1, full.count)
        assertFalse(full.renderMarkdown)
        file.setLength(file.length() + 1)
        val first = TextPreviewPage.read(file.channel, 0, RemoteFilePreviewKind.MARKDOWN)
        assertTrue(first.count > 1)
        assertFalse(first.renderMarkdown)
        assertTrue(runCatching { TextPreviewPage.read(file.channel, 0, RemoteFilePreviewKind.HTML) }.isFailure)
    }

    @Test fun pagesReassembleAcrossLineBreaksAndLongUnicodeLines() = withFile { file ->
        val chunk = TextPreviewPage.PAGE_BYTES
        val original = "a".repeat(chunk - 1) + "🦞" + "b".repeat(chunk - 10) + "\r\n" + "中文🦞".repeat(210_000)
        file.write(original.toByteArray())
        val first = TextPreviewPage.read(file.channel, 0, RemoteFilePreviewKind.TEXT)
        assertEquals(chunk - 1, first.text.length)
        val pages = (first.count - 1 downTo 0).map { TextPreviewPage.read(file.channel, it, RemoteFilePreviewKind.TEXT) }
        assertTrue(pages.all { it.text.length <= chunk + 1024 })
        assertTrue(pages[pages.lastIndex - 1].text.endsWith("\r\n"))
        assertEquals(original, pages.asReversed().joinToString("") { it.text })
    }

    @Test fun handlesUtf16SurrogatesAndSeeksToEndOfLargeFiles() = withFile { file ->
        file.write(byteArrayOf(-1, -2))
        val prefix = "x".repeat(TextPreviewPage.PAGE_BYTES / 2 - 2)
        file.write((prefix + "🦞").toByteArray(Charsets.UTF_16LE))
        file.seek(12L * 1024 * 1024)
        file.write("尾".toByteArray(Charsets.UTF_16LE))
        fun page(index: Int) = TextPreviewPage.read(file.channel, index, RemoteFilePreviewKind.TEXT)
        assertEquals(prefix, page(0).text)
        assertEquals("尾", page(page(0).count - 1).text)
        assertTrue(page(1).text.startsWith("🦞"))
    }
}
