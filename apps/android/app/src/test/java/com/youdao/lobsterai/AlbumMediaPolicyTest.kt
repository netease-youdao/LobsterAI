package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class AlbumMediaPolicyTest {
    @Test fun missingProviderMimePreservesImageAndVideoFormats() {
        assertEquals("image/heic", AlbumMediaPolicy.mimeType(null, "photo.HEIC"))
        assertEquals("image/jpeg", AlbumMediaPolicy.mimeType("application/octet-stream", "photo.jpg"))
        assertEquals("video/quicktime", AlbumMediaPolicy.mimeType(null, "clip.MOV"))
        assertEquals("video/mp4", AlbumMediaPolicy.mimeType("VIDEO/MP4", "clip.mp4"))
        assertEquals("application/octet-stream", AlbumMediaPolicy.mimeType(null, "unknown"))
    }
    @Test fun providerMimeWhitespaceAndParametersAreNormalized() {
        assertEquals("video/mp4", AlbumMediaPolicy.mimeType(" VIDEO/MP4; codecs=avc1 ", "clip.mp4"))
        assertEquals("image/jpeg", AlbumMediaPolicy.mimeType("  ", "photo.jpg"))
    }
    @Test fun legacyPickerOverflowIsReportedWithoutCountingDuplicateUris() {
        val selection = AlbumMediaPolicy.selection((1..12).toList() + listOf(1, 2))
        assertEquals((1..10).toList(), selection.items)
        assertTrue(selection.truncated)
        assertFalse(AlbumMediaPolicy.selection(List(20) { "same-uri" }).truncated)
    }
    @Test fun anAlbumBatchRespectsRemainingSlotsAtImportCompletion() {
        val uris = listOf("photo", "photo", "video")
        assertEquals(AlbumMediaPolicy.Selection(listOf("photo"), true), AlbumMediaPolicy.selection(uris, remaining = 1))
        assertEquals(AlbumMediaPolicy.Selection(emptyList<String>(), true), AlbumMediaPolicy.selection(uris, remaining = 0))
        assertEquals(AlbumMediaPolicy.Selection(listOf("photo", "video"), false), AlbumMediaPolicy.selection(uris))
    }
    @Test fun unicodeNamesFitServerByteLimitWithoutSplittingEmojiOrExtension() {
        for (stem in listOf("中文视频".repeat(100), "🎬".repeat(100))) {
            val name = AlbumMediaPolicy.videoName("$stem.MOV", "video/quicktime")
            assertTrue(name.toByteArray(Charsets.UTF_8).size <= 255)
            assertEquals(name, name.toByteArray(Charsets.UTF_8).toString(Charsets.UTF_8))
            assertTrue(name.endsWith(".MOV"))
        }
    }
    @Test fun imagesAndVideosRemainSeparate() {
        assertEquals(AlbumMediaPolicy.Kind.IMAGE, AlbumMediaPolicy.kind("image/heic"))
        assertEquals(AlbumMediaPolicy.Kind.IMAGE, AlbumMediaPolicy.kind("image/jpeg"))
        assertEquals(AlbumMediaPolicy.Kind.VIDEO, AlbumMediaPolicy.kind("VIDEO/QUICKTIME"))
        assertEquals(AlbumMediaPolicy.Kind.VIDEO, AlbumMediaPolicy.kind("video/mp4"))
        assertNull(AlbumMediaPolicy.kind("application/pdf"))
        assertNull(AlbumMediaPolicy.kind("application/octet-stream"))
    }
    @Test fun unknownSizeMayBeReadButEmptyAndOversizedAreRejected() {
        assertTrue(AlbumMediaPolicy.validSize(null))
        assertTrue(AlbumMediaPolicy.validSize(64L * 1024 * 1024))
        assertFalse(AlbumMediaPolicy.validSize(0))
        assertFalse(AlbumMediaPolicy.validSize(-1))
        assertFalse(AlbumMediaPolicy.validSize(64L * 1024 * 1024 + 1))
    }
    @Test fun missingNamesKeepCorrectVideoExtensions() {
        assertEquals("video.mov", AlbumMediaPolicy.videoName("", "video/quicktime"))
        assertEquals("clip.mp4", AlbumMediaPolicy.videoName("clip", "video/mp4"))
        assertEquals("clip.webm", AlbumMediaPolicy.videoName("clip", "video/webm"))
        assertEquals("original.MOV", AlbumMediaPolicy.videoName("original.MOV", "video/quicktime"))
    }
    @Test fun providerPathsAndLongNamesDoNotLoseExtension() {
        assertEquals("clip.mov", AlbumMediaPolicy.videoName("/provider/clip.mov", "video/quicktime"))
        val name = AlbumMediaPolicy.videoName("x".repeat(240) + ".mp4", "video/mp4")
        assertTrue(name.length <= 180)
        assertTrue(name.endsWith(".mp4"))
    }
    @Test(expected = IllegalStateException::class)
    fun unknownContainerDoesNotGetAnInventedExtension() {
        AlbumMediaPolicy.videoName("clip", "video/unknown")
    }
}
