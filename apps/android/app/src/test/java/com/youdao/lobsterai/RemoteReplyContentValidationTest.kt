package com.youdao.lobsterai

import java.security.MessageDigest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteReplyContentValidationTest {
    private fun digest(value: String) = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray()).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    @Test fun serverLimitsCanOnlyTightenHardLimits() {
        assertEquals(16 * 1024 * 1024, RemoteReplyContentLimits.fromServer(99_000_000, 99_000_000).contentBytes)
        assertEquals(1_024, RemoteReplyContentLimits.fromServer(1_024, 512).contentBytes)
        assertEquals(512, RemoteReplyContentLimits.fromServer(1_024, 512).chunkBytes)
    }

    @Test fun referenceRequiresCanonicalDecimalLowercaseDigestAndKnownFormat() {
        val limits = RemoteReplyContentLimits.fromServer(null, null)
        val valid = RemoteReplyContentReference("content-1", "1", "3", digest("abc"), "markdown")
        assertTrue(RemoteReplyContentAssembly.validReference(valid, limits))
        assertFalse(RemoteReplyContentAssembly.validReference(valid.copy(sizeBytes = "03"), limits))
        assertFalse(RemoteReplyContentAssembly.validReference(valid.copy(sha256 = valid.sha256.uppercase()), limits))
        assertFalse(RemoteReplyContentAssembly.validReference(valid.copy(format = "html"), limits))
    }

    @Test fun assemblesVerifiedPagesAndAllowsIdenticalDuplicateChunk() {
        val whole = "hello"
        val reference = RemoteReplyContentReference("content-1", "1", "5", digest(whole), "text")
        val assembly = RemoteReplyContentAssembly(reference,
            RemoteReplyContentMetadata("content-1", "1", "message-1", "block-1", "5", digest(whole), "text", 2),
            "message-1", "block-1", RemoteReplyContentLimits.fromServer(null, null))
        val first = RemoteReplyContentChunk(0, "he", "2", digest("he"))
        assertNull(assembly.applyPage("content-1", "1", digest(whole), listOf(first, first), "next"))
        assertEquals(whole, assembly.applyPage("content-1", "1", digest(whole),
            listOf(RemoteReplyContentChunk(1, "llo", "3", digest("llo"))), null))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsRepeatedCursor() {
        val whole = "hello"
        val reference = RemoteReplyContentReference("content-1", "1", "5", digest(whole), "text")
        val assembly = RemoteReplyContentAssembly(reference,
            RemoteReplyContentMetadata("content-1", "1", "message-1", "block-1", "5", digest(whole), "text", 2),
            "message-1", "block-1", RemoteReplyContentLimits.fromServer(null, null))
        assembly.applyPage("content-1", "1", digest(whole),
            listOf(RemoteReplyContentChunk(0, "he", "2", digest("he"))), "same")
        assembly.applyPage("content-1", "1", digest(whole), emptyList(), "same")
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsMissingChunkAtTerminalPage() {
        val whole = "hello"
        val reference = RemoteReplyContentReference("content-1", "1", "5", digest(whole), "text")
        val assembly = RemoteReplyContentAssembly(reference,
            RemoteReplyContentMetadata("content-1", "1", "message-1", "block-1", "5", digest(whole), "text", 2),
            "message-1", "block-1", RemoteReplyContentLimits.fromServer(null, null))
        assembly.applyPage("content-1", "1", digest(whole),
            listOf(RemoteReplyContentChunk(1, "llo", "3", digest("llo"))), null)
    }

    @Test fun invalidOptionalReferencesAreIsolatedAndValidReplyRemainsLoadable() {
        fun wire() = org.json.JSONObject().put("contentId", "reply").put("version", "1").put("sizeBytes", "3")
            .put("sha256", digest("abc")).put("format", "markdown")
        val valid = RemoteReplyContentReference("reply", "1", "3", digest("abc"), "markdown")
        val broken = listOf(wire().put("contentId", "../file"), wire().put("contentId", 42),
            wire().put("contentId", "bad id"), wire().put("contentId", ""))
        assertEquals(listOf(valid), (broken + wire()).mapNotNull(RemoteReplyContentAssembly::parseReference))
        assertEquals(null, RemoteReplyContentAssembly.parseReference(wire().put("version", -1)))
        assertEquals(null, RemoteReplyContentAssembly.parseReference(wire().put("sha256", "invalid")))
    }
}
