package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.io.InputStream

class RemoteDraftFileTest {
    @get:Rule val temporary = TemporaryFolder()
    private val cache get() = temporary.root
    private fun RemoteDraftFile.retry() = upload { error("Provider permission expired") }

    @Test fun retryUsesSameContentsAndMetadataAfterProviderAndPreviousAttemptAreGone() {
        val source = temporary.newFile("报告.pdf").apply { writeText("original") }
        val draft = RemoteDraftFile(cache)
        source.inputStream().use { draft.importDocument(source.name, "application/pdf", it) }
        assertTrue(source.delete())
        val first = draft.retry()
        val recovery = RemoteInputRecoveryReducer.staged("owner", "desktop", "draft", "create_session",
            null, "message", listOf(first))
        first.bytes.fill(0)
        val retry = draft.retry()
        assertEquals("报告.pdf", retry.fileName)
        assertEquals("application/pdf", retry.mimeType)
        assertFalse(retry.image)
        assertEquals("original", retry.bytes.decodeToString())
        assertEquals(recovery.attachments.single().sha256, RemoteInputRecoveryReducer.staged(
            "owner", "desktop", "draft", "send_message", "session", "message", listOf(retry)
        ).attachments.single().sha256)
        draft.close()
        assertEquals("original", retry.bytes.decodeToString())
        assertTrue(cache.listFiles()!!.isEmpty())
    }

    @Test fun sameNameAndRemovalDoNotAffectTheOtherDraftOrSource() {
        val original = temporary.newFile("report.docx").apply { writeText("keep") }
        val first = RemoteDraftFile(cache)
        val second = RemoteDraftFile(cache)
        first.importDocument("../report.docx", "application/octet-stream", "one".byteInputStream())
        second.importDocument("../report.docx", "application/octet-stream", "two".byteInputStream())
        assertEquals("one", first.retry().bytes.decodeToString())
        first.close()
        first.close()
        assertThrows(IllegalStateException::class.java) { first.retry() }
        assertEquals("two", second.retry().bytes.decodeToString())
        second.close()
        assertEquals("keep", original.readText())
        assertEquals(listOf(original), cache.listFiles()!!.toList())
    }

    @Test fun failedAndCancelledImportsLeaveNoPartialCopy() {
        val draft = RemoteDraftFile(cache)
        assertThrows(IllegalArgumentException::class.java) {
            draft.importDocument("empty.txt", "text/plain", "".byteInputStream())
        }
        assertThrows(IOException::class.java) {
            draft.importDocument("unreadable.pdf", "application/pdf", object : InputStream() {
                var first = true
                override fun read() = error("expected block read")
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    if (!first) throw IOException("provider disconnected")
                    first = false
                    return 1
                }
            })
        }
        assertThrows(IllegalStateException::class.java) {
            draft.importDocument("late.txt", "text/plain", object : InputStream() {
                var first = true
                override fun read() = error("expected block read")
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    if (first) { first = false; return 1 }
                    draft.close()
                    return -1
                }
            })
        }
        assertTrue(cache.listFiles()!!.isEmpty())
    }

    @Test fun oversizedStreamWithoutDeclaredSizeIsRejectedAndRemoved() {
        val infinite = object : InputStream() {
            override fun read() = 1
            override fun read(b: ByteArray, off: Int, len: Int) = len
        }
        assertThrows(RemoteDraftFile.TooLarge::class.java) {
            RemoteDraftFile(cache).importDocument("large.bin", "application/octet-stream", infinite)
        }
        assertTrue(cache.listFiles()!!.isEmpty())
    }

    @Test fun albumRetriesReuseThePreparedImageOrVideoWithoutReopeningTheProvider() {
        for (image in listOf(true, false)) {
            RemoteDraftFile(cache).use { draft ->
                val name = if (image) "image.jpg" else "clip.mov"
                val mime = if (image) "image/jpeg" else "video/quicktime"
                val first = draft.upload { RemoteUploadInput(name, mime, byteArrayOf(1, 2), image) }
                first.bytes.fill(0)
                val retry = draft.retry()
                assertArrayEquals(byteArrayOf(1, 2), retry.bytes)
                assertEquals(image, retry.image)
                assertEquals(name, retry.fileName)
                assertEquals(mime, retry.mimeType)
            }
        }
        assertTrue(cache.listFiles()!!.isEmpty())
    }

    @Test fun failedReceiptsKeepDraftAndDelayedSuccessOnlyReleasesSubmittedFilesOnce() {
        val submission = RemoteDraftSubmission()
        val pending = RemotePendingSend("send", "session", "text", "{}")
        for (failure in listOf("rejected", "expired")) {
            submission.bind(pending.id, setOf("pdf"))
            assertTrue(submission.takeConfirmed(pending.copy(status = failure)).isEmpty())
            assertTrue(submission.takeConfirmed(pending.copy(status = "accepted")).isEmpty())
        }
        for (status in listOf("accepted", "received", "applied")) {
            submission.bind(pending.id, setOf("pdf"))
            val files = mutableSetOf("pdf", "later")
            assertTrue(submission.takeConfirmed(pending.copy(id = "old", status = status)).isEmpty())
            assertTrue(submission.takeConfirmed(pending.copy(status = "reconciling")).isEmpty())
            files.removeAll(submission.takeConfirmed(pending.copy(status = status)))
            assertEquals(setOf("later"), files)
            assertTrue(submission.takeConfirmed(pending, messageVisible = true).isEmpty())
        }
    }

    @Test fun messageCanConfirmLostResponseButNotAfterSessionChange() {
        val submission = RemoteDraftSubmission()
        val pending = RemotePendingSend("send", "session", "text", "{}")
        submission.bind(pending.id, setOf("file"))
        assertEquals(setOf("file"), submission.takeConfirmed(pending, messageVisible = true))
        submission.bind(pending.id, setOf("file"))
        submission.clear()
        assertTrue(submission.takeConfirmed(pending, messageVisible = true).isEmpty())
    }

    @Test fun mediaStillSendsIfTheOptionalCacheCannotBeWritten() {
        val unavailable = File(cache, "absent")
        val media = RemoteUploadInput("image.jpg", "image/jpeg", byteArrayOf(1), true)
        RemoteDraftFile(unavailable).use { draft ->
            assertSame(media, draft.upload { media })
        }
    }
}
