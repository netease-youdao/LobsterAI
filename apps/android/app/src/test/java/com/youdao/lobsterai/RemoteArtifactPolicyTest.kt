package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteArtifactPolicyTest {
    private val version = RemoteArtifactVersion("2", "asset", "4", "report.pdf", "application/pdf", "3",
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "2026-01-01T00:00:00Z")
    private val artifact = RemoteArtifact("artifact", "session", "报告", "2", "2", "ready", "ready", null,
        version, null, null)

    private val placeholder = RemoteContentBlock("artifact", null, "draft.pdf", artifactId = "local",
        availability = "desktop_only", reason = "  UPLOAD_PENDING  ")
    private val published = artifact.copy(localArtifactId = "local", latest = version.copy(messageId = "m2"))

    @Test fun localPlaceholderPromotesAcrossMessagesInOneReplyAndOpensLatest() {
        val match = RemoteArtifactPolicy.matchingManifest(placeholder, "session", listOf(published))
        val file = RemoteArtifactPolicy.resolve(placeholder, match, setOf("m1", "m2"))
        assertEquals("ready", file.availability)
        assertNull(file.reason)
        assertEquals("artifact", file.artifactId)
        assertEquals("report.pdf", file.name)
        assertEquals("application/pdf", file.mimeType)
        assertEquals("3", file.sizeBytes)
        assertNull(RemoteArtifactPresentation.requestedVersion(file.artifactVersion, file.referenceMode))
    }

    @Test fun localImageAndPublishedBlockInOneReplyRenderOnceInEitherOrder() {
        val local = placeholder.copy(name = "cat.jpg", reason = null)
        val image = published.copy(latest = version.copy(messageId = "answer", fileName = "cat.jpg", mimeType = "image/jpeg"))
        val ready = local.copy(artifactId = image.id, availability = "ready", referenceMode = "latest", artifactVersion = "2")
        val other = ready.copy(artifactId = "another-image")
        val reply = setOf("tool", "answer")
        fun files(vararg blocks: RemoteContentBlock) =
            RemoteArtifactPolicy.resolveForReply(blocks.toList(), "session", listOf(image), reply)

        val direct = files(ready).single()
        assertEquals(listOf(direct), files(local, ready))
        assertEquals(listOf(direct), files(ready, local))
        assertEquals(listOf(direct, other), files(local, other, ready))
        assertEquals(reply, files(local).single().artifactReplyMessageIds)
        val pinned = ready.copy(referenceMode = "pinned", artifactVersion = "1")
        assertEquals(listOf(pinned, files(local).single()), files(pinned, local))
    }

    @Test fun downloadRechecksReplyOwnershipAfterTheCardWasRendered() {
        val file = RemoteArtifactPolicy.resolve(placeholder, published, setOf("m1", "m2"))
        val next = version.copy(version = "3", messageId = "m1")
        assertEquals(next, RemoteArtifactPolicy.versionForBlock(file, published.copy(latest = next)))
        assertNull(RemoteArtifactPolicy.versionForBlock(file, published.copy(latest = next.copy(messageId = "another-turn"))))
        assertNull(RemoteArtifactPolicy.versionForBlock(file, published.copy(latest = version)))
        val ordinary = placeholder.copy(availability = "ready", referenceMode = "latest")
        assertEquals(version, RemoteArtifactPolicy.versionForBlock(ordinary, artifact))
    }

    @Test fun otherRepliesMissingOwnershipAndFailedUploadsCannotPromote() {
        for ((block, manifest) in listOf(
            placeholder to published.copy(latest = version.copy(messageId = "previous")),
            placeholder to published.copy(latest = version),
            placeholder to published.copy(latest = null),
            placeholder.copy(reason = "upload_failed") to published,
        )) {
            val file = RemoteArtifactPolicy.resolve(block, manifest, setOf("m2"))
            assertEquals("desktop_only", file.availability)
            assertEquals("local", file.artifactId)
        }
        assertNull(RemoteArtifactPolicy.matchingManifest(placeholder, "other", listOf(published)))
        val missing = RemoteArtifactPolicy.resolve(placeholder, published.copy(availability = "missing"), setOf("m2"))
        assertEquals(RemoteArtifactPresentation.DisplayState.Missing,
            RemoteArtifactPresentation.displayState(missing.availability, missing.reason))
    }

    @Test fun directIdWinsAndReadyPinnedBlocksKeepTheirVersion() {
        val direct = published.copy(id = "local")
        assertEquals(direct, RemoteArtifactPolicy.matchingManifest(placeholder, "session", listOf(published, direct)))
        val pinned = placeholder.copy(availability = "ready", referenceMode = "pinned", artifactVersion = "1", reason = null)
        assertNull(RemoteArtifactPolicy.matchingManifest(pinned, "session", listOf(published)))
        val file = RemoteArtifactPolicy.resolve(pinned, direct, setOf("m2"))
        assertEquals(pinned, file)
        assertEquals("draft.pdf", file.name)
        assertEquals("1", RemoteArtifactPresentation.requestedVersion(file.artifactVersion, file.referenceMode))
        assertEquals(RemoteArtifactPresentation.DisplayState.Syncing,
            RemoteArtifactPresentation.displayState(" DESKTOP_ONLY ", " ", " Validating "))
    }

    @Test fun compatiblePreviewAndExportUseDistinctBytesOfTheSelectedVersion() {
        val png = RemoteCompatiblePreview("image/png", "5", "1".repeat(64))
        val bmp = version.copy(mimeType = "image/bmp", compatiblePreview = png)
        val preview = bmp.transfer("plot.bmp", ArtifactPurpose.PREVIEW)
        assertEquals(ArtifactTransfer(ArtifactRepresentation.COMPATIBLE, "plot.png", "image/png", 5, png.sha256), preview)
        val original = ArtifactTransfer(ArtifactRepresentation.CONTENT, "plot.bmp", "image/bmp", 3, version.sha256)
        assertEquals(original, bmp.transfer("plot.bmp", ArtifactPurpose.EXPORT))
        assertEquals(original, bmp.copy(isPreviewOnly = true).transfer("plot.bmp", ArtifactPurpose.PREVIEW))
        assertEquals(original, bmp.copy(compatiblePreview = null).transfer("plot.bmp", ArtifactPurpose.PREVIEW))
        assertTrue(runCatching { bmp.copy(compatiblePreview = png.copy(sha256 = "bad")).transfer("plot.bmp", ArtifactPurpose.PREVIEW) }.isFailure)
    }

    @Test fun fullWebsiteExportsZipAndStandaloneHtmlKeepsItsOriginal() {
        val html = version.copy(mimeType = "text/html", previewBundle = RemotePreviewBundle("128", "2".repeat(64)))
        val export = html.transfer("index.html", ArtifactPurpose.EXPORT)
        assertEquals(ArtifactRepresentation.WEBSITE, export.representation)
        assertEquals("index.zip", export.name)
        assertEquals(WebsiteEntry("index.html", 3, version.sha256), export.website)
        assertEquals(export, html.transfer("index.html", ArtifactPurpose.PREVIEW))
        assertEquals(ArtifactRepresentation.CONTENT, html.transfer("index.html", ArtifactPurpose.CONTENT).representation)
        assertEquals(ArtifactRepresentation.CONTENT, html.copy(previewBundle = null).transfer("index.html", ArtifactPurpose.EXPORT).representation)
    }

    @Test fun pendingVersionIsNeverDownloadable() {
        assertTrue(RemoteArtifactPolicy.downloadable(artifact, version))
        assertFalse(RemoteArtifactPolicy.downloadable(artifact.copy(pendingVersion = "2"), version))
    }

    @Test fun pinnedVersionDoesNotFollowLatest() {
        val pinned = version.copy(version = "1")
        val withSelection = artifact.copy(latestVersion = "2", selectedVersion = pinned)
        assertEquals("1", withSelection.selected("1")?.version)
        assertEquals("2", withSelection.selected(null)?.version)
    }

    @Test fun lateRevisionCannotReplaceNewArtifactState() {
        val old = artifact.copy(revision = "1", syncState = "pending")
        assertEquals(artifact, RemoteArtifactPolicy.merge(listOf(artifact), listOf(old)).single())
    }

    @Test fun projection5KeepsProjection4ArtifactCapabilities() {
        val desktop = RemoteDesktop(
            "desktop", "Mac", null, null, "online", null, true, true, true,
            capabilities = setOf("file_sync_v1"),
        )
        val server = RemoteControlCapabilities(
            canSendText = true, maxTextBytes = 16_384, projectionVersion = 5,
            capabilities = setOf("file_sync_v1", "artifact_versions_v1"), artifactDownload = true,
        )
        assertTrue(RemoteArtifactPolicy.enabled(server, desktop))
        assertFalse(RemoteArtifactPolicy.enabled(server.copy(projectionVersion = 3), desktop))
    }

    @Test fun artifactBlockStatusDistinguishesDesktopOnlyFromInvalidState() {
        fun state(availability: String?, reason: String? = null, sync: String? = null) =
            RemoteArtifactPresentation.displayState(availability, reason, sync)
        assertNull(state("ready", sync = "pending").subtitle)
        assertEquals("文件已不可用", state("missing", sync = "uploading").subtitle)
        assertEquals("尚未同步到手机", state("desktop_only").subtitle)
        assertEquals("文件尚未同步到手机，可先在电脑查看。", state("desktop_only").feedback)
        for (phase in listOf("pending", "uploading", "validating")) {
            assertEquals("正在同步到云端", state("desktop_only", sync = phase).subtitle)
        }
        assertEquals("文件正在同步，请稍后重试", state("desktop_only", "sync_pending").feedback)
        assertEquals("请在电脑查看", state("desktop_only", "FILE_TYPE_NOT_ALLOWED", "pending").subtitle)
        assertEquals("暂不可用", state("unexpected").subtitle)
    }

    @Test fun artifactManifestStatusMatchesIosCopy() {
        assertEquals("版本 2 · 3 字节", RemoteArtifactPresentation.manifestStatus(artifact, "3 字节"))
        assertEquals("版本 2 · 3 字节 · 新版本 3 正在同步",
            RemoteArtifactPresentation.manifestStatus(artifact.copy(pendingVersion = "3"), "3 字节"))
        val unpublished = artifact.copy(latest = null, latestVersion = null)
        assertEquals("文件同步受限",
            RemoteArtifactPresentation.manifestStatus(unpublished.copy(syncState = "blocked"), "0 字节"))
        assertEquals("文件同步失败",
            RemoteArtifactPresentation.manifestStatus(unpublished.copy(syncState = "failed"), "0 字节"))
        assertEquals("等待电脑同步",
            RemoteArtifactPresentation.manifestStatus(unpublished.copy(syncState = "pending"), "0 字节"))
    }

    @Test fun artifactFileSizeMatchesIosStyle() {
        assertEquals("1 byte", RemoteArtifactPresentation.fileSize(1, english = true))
        assertEquals("999 字节", RemoteArtifactPresentation.fileSize(999, english = false))
        assertEquals("9 KB", RemoteArtifactPresentation.fileSize(9_327, english = false))
        assertEquals("13 KB", RemoteArtifactPresentation.fileSize(12_971, english = false))
        assertEquals("396 KB", RemoteArtifactPresentation.fileSize(395_759, english = false))
        assertEquals("1 MB", RemoteArtifactPresentation.fileSize(1_000_000, english = true))
        assertEquals("1.5 MB", RemoteArtifactPresentation.fileSize(1_500_000, english = true))
    }

    @Test fun artifactBlockMetadataRequiresPinnedVersionOnlyForPinnedReferences() {
        assertTrue(RemoteArtifactPresentation.metadataReadable("artifact", null, "latest"))
        assertTrue(RemoteArtifactPresentation.metadataReadable("artifact", "2", "pinned"))
        assertFalse(RemoteArtifactPresentation.metadataReadable("artifact", null, "pinned"))
        assertFalse(RemoteArtifactPresentation.metadataReadable(null, "2", "pinned"))
        assertNull(RemoteArtifactPresentation.requestedVersion("2", "latest"))
        assertEquals("2", RemoteArtifactPresentation.requestedVersion("2", "pinned"))
    }

    @Test fun directoryAttachmentMimeTypeMatchesDesktopAndIos() {
        assertTrue(isDirectoryAttachmentMimeType("inode/directory"))
        assertTrue(isDirectoryAttachmentMimeType("INODE/DIRECTORY"))
        assertFalse(isDirectoryAttachmentMimeType("application/octet-stream"))
        assertFalse(isDirectoryAttachmentMimeType("image/png"))
        assertFalse(isDirectoryAttachmentMimeType(null))
    }
}
