package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteFilePreviewKindTest {
    @Test fun routesSupportedFormatsToTheSameInAppPreview() {
        assertEquals(RemoteFilePreviewKind.MARKDOWN, RemoteFilePreviewKind.resolve("天气报告.md", "text/plain"))
        assertEquals(RemoteFilePreviewKind.PDF, RemoteFilePreviewKind.resolve("report.pdf", "application/octet-stream"))
        assertEquals(RemoteFilePreviewKind.IMAGE, RemoteFilePreviewKind.resolve("photo.png", "image/png"))
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve("data.csv", "text/csv"))
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve("data.json", "application/json"))
        assertEquals(RemoteFilePreviewKind.HTML, RemoteFilePreviewKind.resolve("index.html", "text/html"))
        assertEquals(RemoteFilePreviewKind.MEDIA, RemoteFilePreviewKind.resolve("recording.m4a", "audio/mp4"))
    }

    @Test fun serverTextHintWinsOnlyForTextualContent() {
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve(".env.report.html", "text/plain", "code"))
        assertEquals(RemoteFilePreviewKind.EXTERNAL, RemoteFilePreviewKind.resolve("archive.zip", "application/zip", "text"))
        assertEquals(RemoteFilePreviewKind.HTML, RemoteFilePreviewKind.resolve("report.html", "text/html"))
    }

    @Test fun compatibleRepresentationsAndExportNamesMatchOriginalTypes() {
        val png = RemoteCompatiblePreview("image/png", "128", "0".repeat(64))
        assertEquals("png", png.extensionFor("image/bmp"))
        assertEquals("png", png.extensionFor("image/avif"))
        assertEquals(null, png.extensionFor("video/webm"))
        assertEquals("mp4", png.copy(mimeType = "video/mp4").extensionFor("video/quicktime"))
        val name = previewExportName("📷文件".repeat(80) + ".png", "仅预览副本")
        org.junit.Assert.assertTrue(name.toByteArray().size <= 255 && name.endsWith(" (仅预览副本).png"))
        assertEquals("photo (Preview copy only).png", previewExportName("photo.png", "Preview copy only"))
    }

    @Test fun officeFilesKeepTheExistingExternalViewerPath() {
        assertEquals(RemoteFilePreviewKind.EXTERNAL,
            RemoteFilePreviewKind.resolve("slides.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"))
        assertEquals(RemoteFilePreviewKind.EXTERNAL,
            RemoteFilePreviewKind.resolve("sheet.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
    }
}
