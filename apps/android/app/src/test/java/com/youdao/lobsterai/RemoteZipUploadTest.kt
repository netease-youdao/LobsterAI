package com.youdao.lobsterai

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.RandomAccessFile
import java.security.MessageDigest

class RemoteZipUploadTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun largeZipCanResumeAndRecoverWithoutLoadingTheEntireFile() {
        val limit = 100 * 1024 * 1024
        val source = temporary.newFile("test.ZIP")
        RandomAccessFile(source, "rw").use {
            it.write(byteArrayOf(80, 75, 3, 4))
            it.seek(limit - 1L)
            it.write(42)
        }
        val copy = temporary.newFile("recovery")
        val hash = RemoteDraftFile(temporary.root).use { draft ->
            source.inputStream().use { draft.importDocument(source.name, "application/zip", it, limit) }
            assertTrue(source.delete())
            val input = draft.upload { error("provider closed") }
            assertEquals(limit, input.size)
            assertArrayEquals(byteArrayOf(0, 42), input.part(limit - 2, 2))
            assertArrayEquals(byteArrayOf(80, 75, 3, 4), input.part(0, 4))
            copy.outputStream().use(input::writeTo)
            val retry = draft.upload { error("provider closed") }
            assertEquals(input.sha256, retry.sha256)
            input.sha256
        }
        val restored = RemoteUploadInput(source.name, "application/zip", copy, limit)
        val digest = MessageDigest.getInstance("SHA-256")
        val width = 3 * 1024 * 1024
        for (offset in 0 until limit step width) {
            digest.update(restored.part(offset, minOf(width, limit - offset)))
        }
        assertEquals(hash, digest.digest().joinToString("") { "%02x".format(it) })
        assertThrows(IllegalArgumentException::class.java) { restored.part(limit - 1, 2) }
    }

    @Test fun closingComposerBetweenPartsKeepsActiveReadersUntilLastExit() = runBlocking {
        val draft = RemoteDraftFile(temporary.root)
        draft.importDocument("a.ZIP", "application/zip", "1234".byteInputStream())
        RemoteDraftFile.withUploadFiles(listOf(draft)) {
            val first = draft.upload { error("unexpected read") }
            RemoteDraftFile.withUploadFiles(listOf(draft)) {
                val second = draft.upload { error("unexpected read") }
                draft.close()
                draft.close()
                assertEquals("12", second.part(0, 2).decodeToString())
            }
            assertEquals("34", first.part(2, 2).decodeToString())
            assertThrows(IllegalStateException::class.java) { draft.upload { error("closed") } }
        }
        assertTrue(temporary.root.listFiles()!!.isEmpty())
    }

    @Test fun failedUploadReleasesClosedDraftButKeepsEditableDraft() = runBlocking {
        val drafts = List(2) {
            RemoteDraftFile(temporary.root).apply {
                importDocument("a.zip", "application/zip", "1234".byteInputStream())
            }
        }
        val failure = runCatching {
            RemoteDraftFile.withUploadFiles(drafts) {
                drafts.first().close()
                throw java.io.IOException("upload interrupted")
            }
        }.exceptionOrNull()
        assertTrue(failure is java.io.IOException)
        assertEquals(1, temporary.root.listFiles()!!.size)
        drafts.last().use { draft ->
            assertEquals("1234", draft.upload { error("retry") }.part(0, 4).decodeToString())
        }
        assertTrue(temporary.root.listFiles()!!.isEmpty())
    }

    @Test fun enforcesServerLimitOnActualBytesAndRemovesPartialDraft() {
        RemoteDraftFile(temporary.root).use { draft ->
            assertThrows(RemoteDraftFile.TooLarge::class.java) {
                draft.importDocument("a.zip", "application/octet-stream", "12345".byteInputStream(), 4)
            }
            assertTrue(temporary.root.listFiles()!!.isEmpty())
            draft.importDocument("a.zip", "application/octet-stream", "1234".byteInputStream(), 4)
            assertEquals(4, draft.upload { error("unexpected read") }.size)
        }
    }

    @Test fun zipLimitDoesNotChangeOtherDocuments() {
        RemoteDraftFile(temporary.root).use { draft ->
            draft.importDocument("a.txt", "text/plain", "hello".byteInputStream(), 4)
            assertEquals("hello", draft.upload { error("unexpected read") }.bytes.decodeToString())
        }
    }
}
