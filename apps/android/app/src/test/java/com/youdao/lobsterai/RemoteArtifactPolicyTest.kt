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

    @Test fun manifestOnlyCardRequiresExactOwnershipAndCannotReplaceAnExistingReference() {
        val item = published.copy(syncState = "synced")
        fun render(manifest: RemoteArtifact, vararg blocks: RemoteContentBlock) =
            RemoteArtifactPolicy.resolveForReply(blocks.toList(), "session", listOf(manifest, manifest), setOf("m2"))
        val card = render(item).single()
        assertEquals("pinned", card.referenceMode)
        assertEquals(item.id, card.artifactId)
        assertEquals(version.version, card.artifactVersion)
        assertEquals(version.assetId, card.assetId)
        assertEquals(version.assetVersion, card.assetVersion)
        val selected = item.copy(selectedVersion = item.latest)
        assertEquals(item.latest, RemoteArtifactPolicy.versionForBlock(card, selected))
        assertNull(RemoteArtifactPolicy.versionForBlock(card, selected.copy(selectedVersion = version.copy(messageId = "m1"))))
        assertNull(RemoteArtifactPolicy.versionForBlock(card, selected.copy(selectedVersion =
            version.copy(messageId = "m2", assetId = "other"))))
        for (wrong in listOf(item.copy(sessionId = "other"), item.copy(latest = version),
            item.copy(latest = version.copy(messageId = "m1")), item.copy(pendingVersion = "3"),
            item.copy(syncState = "failed"), item.copy(latestVersion = "1"), item.copy(availability = "missing"),
            item.copy(latest = version.copy(messageId = "m2", originalAvailable = false)),
            item.copy(latest = version.copy(messageId = "m2", assetVersion = "0")),
            item.copy(latest = version.copy(messageId = "m2", sha256 = "bad")))) {
            assertTrue(render(wrong).isEmpty())
        }
        val different = placeholder.copy(artifactId = "different")
        assertEquals(listOf(different), render(item, different))
        val blocked = placeholder.copy(reason = "upload_failed")
        assertEquals(listOf(blocked.copy(mimeType = version.mimeType, sizeBytes = version.sizeBytes)), render(item, blocked))
        val pinned = card.copy(artifactVersion = "1", artifactReplyMessageIds = null)
        assertEquals(listOf(pinned), render(item, pinned))
        val live = card.copy(referenceMode = "latest", artifactReplyMessageIds = null)
        assertEquals(listOf(live), render(item, live))
    }

    @Test fun lateSnapshotRecoveryRequiresTheOriginalManifestAndOwningReply() {
        val waiting = placeholder.copy(reason = "FINAL_SNAPSHOT_UNAVAILABLE")
        val item = published.copy(syncState = "synced")
        fun render(block: RemoteContentBlock, manifest: RemoteArtifact = item) =
            RemoteArtifactPolicy.resolveForReply(listOf(block), "session", listOf(manifest), setOf("m2")).single()
        assertTrue(RemoteArtifactPolicy.needsManifestRefresh(waiting, "session", emptyList()))
        assertFalse(RemoteArtifactPolicy.needsManifestRefresh(waiting, "session", listOf(item)))
        assertEquals("ready", render(waiting).availability)
        assertEquals(item.id, render(waiting).artifactId)
        for (invalid in listOf(item.copy(sessionId = "s"), item.copy(localArtifactId = "unrelated"),
            item.copy(latest = version.copy(messageId = "m1")), item.copy(pendingVersion = "3"),
            item.copy(latest = item.latest!!.copy(sha256 = "bad")), item.copy(syncState = "blocked"),
            item.copy(latest = item.latest!!.copy(originalAvailable = false)))) {
            assertFalse(render(waiting, invalid).availability == "ready")
        }
        assertFalse(render(waiting.copy(referenceMode = "pinned", artifactVersion = "2")).availability == "ready")
        for (reason in listOf("FILE_CONTENT_INVALID", "FILE_TOO_LARGE", "FILE_TYPE_NOT_ALLOWED", "UPLOAD_FAILED")) {
            val blocked = waiting.copy(reason = reason)
            assertFalse(RemoteArtifactPolicy.needsManifestRefresh(blocked, "session", emptyList()))
            assertFalse(render(blocked).availability == "ready")
        }
    }

    @Test fun aBusyTransferOnlyRecoversAfterTheSameReplyPublishesItsVerifiedOriginal() {
        val busy = placeholder.copy(reason = " FILE_TRANSFER_BUSY ")
        val item = published.copy(syncState = "synced")
        fun status(block: RemoteContentBlock = busy, manifest: RemoteArtifact = item) =
            RemoteArtifactPolicy.resolveForReply(listOf(block), "session", listOf(manifest), setOf("m2")).single().availability
        assertEquals("ready", status())
        assertEquals("desktop_only", status(manifest = item.copy(localArtifactId = "other")))
        assertEquals("desktop_only", status(manifest = item.copy(latest = version.copy(messageId = "other"))))
        assertEquals("desktop_only", status(manifest = item.copy(latest = item.latest!!.copy(originalAvailable = false))))
        assertEquals("desktop_only", status(manifest = item.copy(pendingVersion = "3")))
        assertTrue(RemoteArtifactPolicy.needsManifestRefresh(busy, "session", emptyList()))
        for (reason in listOf(" FILE_TRANSFER_BUSY ", " FINAL_SNAPSHOT_UNAVAILABLE ")) {
            val pinned = busy.copy(referenceMode = "pinned", artifactVersion = "2", reason = reason)
            assertEquals("desktop_only", status(pinned))
            assertFalse(RemoteArtifactPolicy.needsManifestRefresh(pinned, "session", emptyList()))
        }
    }

    @Test fun pinnedDownloadNeverSubstitutesAnotherVersionOrAssetEvenWithoutReplyMetadata() {
        val pinned = placeholder.copy(availability = "ready", artifactId = artifact.id, referenceMode = "pinned",
            artifactVersion = "1", assetId = "first-asset", assetVersion = "8")
        val older = version.copy(version = "1", assetId = "first-asset", assetVersion = "8")
        val manifest = artifact.copy(selectedVersion = older)
        assertEquals(older, RemoteArtifactPolicy.versionForBlock(pinned, manifest))
        assertNull(RemoteArtifactPolicy.versionForBlock(pinned, artifact))
        assertNull(RemoteArtifactPolicy.versionForBlock(pinned.copy(artifactVersion = null), manifest))
        assertNull(RemoteArtifactPolicy.versionForBlock(pinned, manifest.copy(selectedVersion = version)))
        assertNull(RemoteArtifactPolicy.versionForBlock(pinned, manifest.copy(selectedVersion = older.copy(assetId = "wrong"))))
        assertNull(RemoteArtifactPolicy.versionForBlock(pinned, manifest.copy(selectedVersion = older.copy(assetVersion = "9"))))
        assertEquals(older, RemoteArtifactPolicy.versionForBlock(pinned.copy(assetId = null, assetVersion = null), manifest))
    }

    @Test fun aLaterVersionMustNotPromoteAnEarlierPinnedPlaceholder() {
        val pinned = placeholder.copy(referenceMode = "pinned", artifactVersion = "1")
        assertEquals(pinned, RemoteArtifactPolicy.resolve(pinned, published, setOf("m2")))
        val matching = RemoteArtifactPolicy.resolve(pinned.copy(artifactVersion = "2"), published, setOf("m2"))
        assertEquals("ready", matching.availability)
        assertEquals("pinned", matching.referenceMode)
        assertEquals("2", matching.artifactVersion)
    }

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
        assertFalse(RemoteArtifactPolicy.enabled(server, desktop.copy(grantActive = false, hasReadAccess = false)))
        assertFalse(RemoteArtifactPolicy.enabled(server, desktop.copy(grantActive = false)))
        assertFalse(RemoteArtifactPolicy.enabled(server.copy(artifactDownload = false), desktop))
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
        assertEquals("文件格式不支持同步", state("desktop_only", "FILE_TYPE_NOT_ALLOWED", "pending").subtitle)
        assertEquals("文件内容校验失败", state("desktop_only", "FILE_CONTENT_INVALID").subtitle)
        assertEquals("文件传输繁忙", state("desktop_only", "FILE_TRANSFER_BUSY").subtitle)
        assertEquals("文件超出同步限制", state("desktop_only", "TASK_FILE_QUOTA_EXCEEDED").subtitle)
        assertEquals("文件超出同步限制", state("desktop_only", "FILE_TOO_LARGE").subtitle)
        assertEquals("尚未同步到手机", state("desktop_only", "FINAL_SNAPSHOT_UNAVAILABLE").subtitle)
        assertEquals("暂不可用", state("unexpected").subtitle)
    }

    @Test fun missingDesktopFileCannotDirectUsersToTheComputerOrPromiseAPendingUpload() {
        val missing = artifact.copy(availability = "desktop_only", reason = " FILE_MISSING ",
            syncState = "uploading", latest = null, latestVersion = null)
        val card = RemoteArtifactPresentation.displayState(missing.availability, missing.reason, missing.syncState)
        assertEquals(RemoteArtifactPresentation.DisplayState.Missing, card)
        assertEquals("文件已不可用", RemoteArtifactPresentation.manifestStatus(missing, "0 字节"))
        assertEquals(RemoteArtifactPresentation.DisplayState.Ready,
            RemoteArtifactPresentation.displayState("ready", "FILE_MISSING"))
        assertEquals(RemoteArtifactPresentation.DisplayState.Unavailable,
            RemoteArtifactPresentation.displayState("deleted", "file_missing"))
    }

    @Test fun temporaryServiceFailuresAndUnboundQuotaAreNotDesktopOnly() {
        val unpublished = artifact.copy(availability = "desktop_only", latest = null, latestVersion = null)
        for (reason in listOf("FILE_INSPECTION_UNAVAILABLE", " FILE_LIMIT_SERVICE_UNAVAILABLE ",
            "upload_failed", "storage_unavailable", " NOS_PRIVATE_STORAGE_UNAVAILABLE ")) {
            assertEquals(RemoteArtifactPresentation.DisplayState.Unavailable,
                RemoteArtifactPresentation.displayState("desktop_only", reason, "uploading"))
            assertEquals("同步暂不可用",
                RemoteArtifactPresentation.manifestStatus(unpublished.copy(reason = reason), "0 字节"))
        }
        val overQuota = unpublished.copy(reason = "UNBOUND_FILE_QUOTA_EXCEEDED")
        assertEquals(RemoteArtifactPresentation.DisplayState.Limit,
            RemoteArtifactPresentation.displayState(overQuota.availability, overQuota.reason))
        assertEquals("文件超出同步限制", RemoteArtifactPresentation.manifestStatus(overQuota, "0 字节"))
    }

    @Test fun aChangedSourceIsNotAnInvitationToDownloadItsReplacement() {
        val changed = placeholder.copy(reason = " FILE_SOURCE_CHANGED ")
        val state = RemoteArtifactPresentation.displayState(changed.availability, changed.reason, "uploading")
        assertEquals("电脑文件已变化", state.subtitle)
        assertEquals("电脑上的文件已变化，请在电脑确认原版本。", state.feedback)
        val unpublished = artifact.copy(availability = "desktop_only", reason = changed.reason, latest = null, latestVersion = null)
        assertEquals(state.subtitle, RemoteArtifactPresentation.manifestStatus(unpublished, ""))
        for (reason in listOf(changed.reason, "NOS_PRIVATE_STORAGE_UNAVAILABLE")) {
            val blocked = changed.copy(reason = reason)
            assertFalse(RemoteArtifactPolicy.needsManifestRefresh(blocked, "session", emptyList()))
            val newer = published.copy(syncState = "synced")
            val card = RemoteArtifactPolicy.resolveForReply(listOf(blocked), "session", listOf(newer), setOf("m2")).single()
            assertEquals("desktop_only", card.availability)
            assertEquals(blocked.artifactId, card.artifactId)
            assertEquals(blocked.reason, card.reason)
        }
    }

    @Test fun fileListRetainsEachFailureReasonWhenNoVersionHasSynced() {
        val unpublished = artifact.copy(availability = "desktop_only", syncState = "failed", latest = null, latestVersion = null)
        for ((reason, label) in mapOf(
            "FILE_TYPE_NOT_ALLOWED" to "文件格式不支持同步",
            "FILE_CONTENT_INVALID" to "文件内容校验失败",
            "FILE_TOO_LARGE" to "文件超出同步限制",
            "FILE_TRANSFER_BUSY" to "文件传输繁忙",
            "FINAL_SNAPSHOT_UNAVAILABLE" to "尚未同步到手机",
        )) assertEquals(label, RemoteArtifactPresentation.manifestStatus(unpublished.copy(reason = reason), "0 字节"))
    }

    @Test fun aRestrictedPreviewKeepsItsDownloadAndDoesNotReportASyncFailure() {
        val zip = version.copy(fileName = "bundle.zip", mimeType = "application/zip")
        val copy = version.copy(isPreviewOnly = true, originalAvailable = false)
        for (external in listOf(zip, version.copy(previewKind = CLOUD_DOWNLOAD_ONLY))) {
            val synced = artifact.copy(latest = external)
            assertTrue(RemoteArtifactPolicy.downloadable(synced, external))
            assertEquals("已同步，需用其他应用打开", RemoteArtifactPresentation.manifestStatus(synced, "3 字节"))
        }
        assertEquals("仅预览副本", RemoteArtifactPresentation.manifestStatus(artifact.copy(latest = copy), "3 字节"))
        assertTrue(RemoteArtifactPolicy.downloadable(artifact, copy))
        assertFalse(RemoteArtifactPolicy.downloadable(artifact, version.copy(originalAvailable = false)))
        for (name in listOf("report.docx", "slides.pptx", "index.html", "plot.png")) {
            val normal = version.copy(fileName = name, mimeType = "application/octet-stream")
            assertEquals("版本 2 · 3 字节", RemoteArtifactPresentation.manifestStatus(artifact.copy(latest = normal), "3 字节"))
        }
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
        for (invalid in listOf("", "..", "other/task", "path\\file")) {
            assertFalse(RemoteArtifactPresentation.metadataReadable(invalid, "2", "pinned"))
        }
        assertFalse(RemoteArtifactPresentation.metadataReadable("file", "-1", "pinned"))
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

    @Test fun markdownLinkIgnoresRemovedBranchAndPinsOnlyVisibleAuthorizedOwner() {
        val current = published.copy(syncState = "synced")
        val old = current.copy(id = "old", latest = version.copy(messageId = "deleted"))
        fun links(manifests: List<RemoteArtifact>, visible: Set<String> = emptySet()) =
            RemoteArtifactPolicy.markdownLinks(emptyList(), "session", manifests, setOf("m2"), visible)
        assertTrue(links(listOf(old)).isEmpty())
        assertTrue(links(listOf(old.copy(sessionId = "other")), setOf("deleted")).isEmpty())
        val direct = links(listOf(old, current), setOf("deleted")).single()
        assertEquals("artifact", direct.artifactId)
        assertEquals("pinned", direct.referenceMode)
        assertEquals(setOf("m2"), direct.artifactReplyMessageIds)
        assertNull(RemoteArtifactPolicy.versionForBlock(direct, current.copy(selectedVersion = old.latest)))
        assertEquals(ConversationLink.File(0), conversationLink("sandbox:/report.pdf", listOf(direct.name!!)))
        assertEquals(ConversationLink.Desktop, conversationLink("sandbox:/report.pdf", emptyList()))
        assertEquals(ConversationLink.Desktop, conversationLink("sandbox:/report.pdf", listOf("report.pdf", "report.pdf")))
        assertEquals(ConversationLink.Blocked, conversationLink("javascript:noop", emptyList()))
    }
}
