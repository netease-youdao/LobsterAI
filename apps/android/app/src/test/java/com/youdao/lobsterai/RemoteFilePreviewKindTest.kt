package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteFilePreviewKindTest {
    @Test fun routesSupportedFormatsToTheSameInAppPreview() {
        assertEquals(RemoteFilePreviewKind.MARKDOWN, RemoteFilePreviewKind.resolve("天气报告.md", "text/plain"))
        assertEquals(RemoteFilePreviewKind.PDF, RemoteFilePreviewKind.resolve("report.pdf", "application/octet-stream"))
        assertEquals(RemoteFilePreviewKind.IMAGE, RemoteFilePreviewKind.resolve("photo.png", "image/png"))
        assertEquals(RemoteFilePreviewKind.CSV, RemoteFilePreviewKind.resolve("data.csv", "text/csv"))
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

    @Test fun modernOfficeAndCsvRecognizeFileNamesAndMimeTypes() {
        val office = mapOf(
            "docx" to "wordprocessingml.document",
            "xlsx" to "spreadsheetml.sheet",
            "pptx" to "presentationml.presentation",
        )
        office.forEach { (extension, subtype) ->
            val mime = "application/vnd.openxmlformats-officedocument.$subtype"
            assertEquals(RemoteFilePreviewKind.OFFICE,
                RemoteFilePreviewKind.resolve("报告.${extension.uppercase()}", "application/octet-stream", "document"))
            assertEquals(RemoteFilePreviewKind.OFFICE, RemoteFilePreviewKind.resolve("report", mime, "text"))
        }
        assertEquals(RemoteFilePreviewKind.CSV, RemoteFilePreviewKind.resolve("report.CSV", "text/plain", "text"))
        assertEquals(RemoteFilePreviewKind.CSV, RemoteFilePreviewKind.resolve("report", "text/csv; charset=utf-8"))
    }

    @Test fun officeAndCsvDoNotOverrideExistingPreviewsWhenMetadataDisagrees() {
        val docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        assertEquals(RemoteFilePreviewKind.PDF, RemoteFilePreviewKind.resolve("report.pdf", "text/csv"))
        assertEquals(RemoteFilePreviewKind.IMAGE, RemoteFilePreviewKind.resolve("report.png", docx))
        assertEquals(RemoteFilePreviewKind.MEDIA, RemoteFilePreviewKind.resolve("report.mp4", docx))
        assertEquals(RemoteFilePreviewKind.MARKDOWN, RemoteFilePreviewKind.resolve("report.md", docx))
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve("report.docx", "text/plain", "text"))
        assertEquals(RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.resolve("report.json", docx))
    }

    @Test fun legacyOfficeFilesRemainExternal() {
        listOf("doc" to "msword", "xls" to "vnd.ms-excel", "ppt" to "vnd.ms-powerpoint").forEach { (extension, subtype) ->
            assertEquals(RemoteFilePreviewKind.EXTERNAL, RemoteFilePreviewKind.resolve("report.$extension", "application/$subtype"))
        }
    }
}
