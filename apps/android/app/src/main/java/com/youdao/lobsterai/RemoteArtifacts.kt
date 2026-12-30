package com.youdao.lobsterai

import java.io.File

internal data class RemoteArtifactVersion(
    val version: String,
    val assetId: String,
    val assetVersion: String,
    val fileName: String?,
    val mimeType: String,
    val sizeBytes: String,
    val sha256: String,
    val publishedAt: String,
    val previewBundle: RemotePreviewBundle? = null,
    val previewKind: String? = null,
    val compatiblePreview: RemoteCompatiblePreview? = null,
    val isPreviewOnly: Boolean = false,
    val messageId: String? = null,
    val originalAvailable: Boolean = true,
) {
    val validatedSize: Long? get() = sizeBytes.takeIf { it.matches(Regex("^[1-9][0-9]*$")) }
        ?.toLongOrNull()?.takeIf { it in 1..256L * 1024 * 1024 }
    val hasValidDigest: Boolean get() = sha256.matches(Regex("^[0-9a-f]{64}$"))
}

internal data class RemoteArtifact(
    val id: String,
    val sessionId: String,
    val name: String,
    val revision: String,
    val latestVersion: String?,
    val availability: String,
    val syncState: String,
    val reason: String?,
    val latest: RemoteArtifactVersion?,
    val pendingVersion: String?,
    val selectedVersion: RemoteArtifactVersion?,
    val localArtifactId: String? = null,
) {
    fun selected(requested: String?): RemoteArtifactVersion? =
        if (requested == null) latest else selectedVersion?.takeIf { it.version == requested }
}

internal data class RemoteArtifactPage(
    val items: List<RemoteArtifact>,
    val nextCursor: String?,
    val snapshotRevision: String,
)

internal data class RemotePreviewBundle(val sizeBytes: String, val sha256: String)
internal data class WebsiteEntry(val name: String, val size: Long, val sha256: String)
internal enum class ArtifactPurpose { CONTENT, PREVIEW, EXPORT }
internal data class RemoteCompatiblePreview(val mimeType: String, val sizeBytes: String, val sha256: String) {
    fun extensionFor(originalMime: String): String? = when (originalMime.lowercase()) {
        "image/bmp", "image/avif" -> "png".takeIf { mimeType.equals("image/png", true) }
        "video/mp4", "video/webm", "video/quicktime" -> "mp4".takeIf { mimeType.equals("video/mp4", true) }
        else -> null
    }
}
internal enum class ArtifactRepresentation(val endpoint: String) {
    CONTENT("content"), COMPATIBLE("compatible-preview"), WEBSITE("preview-bundle")
}

internal data class ArtifactTransfer(val representation: ArtifactRepresentation, val name: String, val mime: String,
    val size: Long, val sha256: String, val website: WebsiteEntry? = null)

internal fun RemoteArtifactVersion.transfer(name: String, purpose: ArtifactPurpose): ArtifactTransfer {
    val size = requireNotNull(validatedSize)
    val compatible = compatiblePreview?.takeIf { purpose == ArtifactPurpose.PREVIEW && !isPreviewOnly }
    val extension = compatible?.extensionFor(mimeType)
    if (compatible != null && extension != null) {
        val copy = copy(sizeBytes = compatible.sizeBytes, sha256 = compatible.sha256)
        require(copy.hasValidDigest && copy.validatedSize != null) { "文件信息校验失败，请刷新后重试。" }
        return ArtifactTransfer(ArtifactRepresentation.COMPATIBLE, name.substringBeforeLast('.') + "." + extension,
            compatible.mimeType, checkNotNull(copy.validatedSize), copy.sha256)
    }
    if (previewBundle != null && purpose != ArtifactPurpose.CONTENT && mimeType.equals("text/html", true)) {
        val bytes = previewBundle.sizeBytes.toLongOrNull()
        require(bytes != null && bytes in 1..WebsitePreview.limit && size <= WebsitePreview.limit &&
            previewBundle.sha256.matches(Regex("[0-9a-f]{64}")) && WebsitePreview.validEntry(name)) { "文件信息校验失败，请刷新后重试。" }
        return ArtifactTransfer(ArtifactRepresentation.WEBSITE, name.substringBeforeLast('.') + ".zip",
            "application/zip", bytes, previewBundle.sha256, WebsiteEntry(name, size, sha256))
    }
    return ArtifactTransfer(ArtifactRepresentation.CONTENT, name, mimeType, size, sha256)
}

internal data class OriginalArtifactRef(val owner: String, val environment: String, val scope: String,
    val session: String, val artifact: String, val version: String, val name: String, val mime: String,
    val sha256: String) : java.io.Serializable

internal fun previewCopyLabel() = if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "Preview copy only" else "仅预览副本"

internal fun previewExportName(name: String, label: String): String {
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    val marker = " ($label)"
    val suffix = name.substring(dot).takeIf { it.toByteArray().size + marker.toByteArray().size <= 255 }.orEmpty()
    var remaining = 255 - (marker + suffix).toByteArray().size
    var end = 0
    while (end < dot) {
        val next = end + Character.charCount(name.codePointAt(end))
        remaining -= name.substring(end, next).toByteArray().size
        if (remaining < 0) break
        end = next
    }
    return name.substring(0, end) + marker + suffix
}

internal data class RemoteDownloadedFile(val file: File, val mimeType: String, val displayName: String, val website: WebsiteEntry? = null,
    val previewKind: String? = null, val copyOnly: Boolean = false, val original: OriginalArtifactRef? = null, val versionSize: Long? = null) {
    val exportName get() = if (copyOnly) previewExportName(displayName, previewCopyLabel()) else displayName
}

internal data class RemoteInputAssetMetadata(
    val assetId: String,
    val version: String,
    val fileName: String,
    val mimeType: String,
    val sizeBytes: String,
    val sha256: String,
    val status: String,
) {
    val validatedSize: Long? get() = sizeBytes.takeIf { it.matches(Regex("^[1-9][0-9]*$")) }
        ?.toLongOrNull()?.takeIf { it in 1..128L * 1024 * 1024 }
    val hasValidDigest: Boolean get() = sha256.matches(Regex("^[0-9a-f]{64}$"))
}

internal const val REMOTE_DIRECTORY_MIME_TYPE = "inode/directory"

internal fun isDirectoryAttachmentMimeType(mimeType: String?): Boolean =
    mimeType?.equals(REMOTE_DIRECTORY_MIME_TYPE, ignoreCase = true) == true

internal object RemoteInputAttachmentPolicy {
    fun downloadable(
        block: RemoteContentBlock, metadata: RemoteInputAssetMetadata,
        sessionId: String, messageId: String,
    ): Boolean = sessionId.isNotBlank() && messageId.isNotBlank() && block.type == "attachment" &&
        block.availability == "ready" && block.assetId == metadata.assetId && block.version == metadata.version &&
        block.name == metadata.fileName && block.mimeType == metadata.mimeType && block.sizeBytes == metadata.sizeBytes &&
        metadata.status == "ready" && metadata.validatedSize != null && metadata.hasValidDigest
}

internal object RemoteArtifactPolicy {
    fun matchingManifest(block: RemoteContentBlock, sessionId: String, manifests: List<RemoteArtifact>): RemoteArtifact? {
        val id = block.artifactId?.takeIf(String::isNotEmpty) ?: return null
        return manifests.firstOrNull { it.sessionId == sessionId && it.id == id }
            ?: if (block.availability == "ready") null else manifests.firstOrNull {
                it.sessionId == sessionId && it.localArtifactId == id
            }
    }

    private val retryableFailures = setOf("file_transfer_busy", "final_snapshot_unavailable")
    private val transientReasons = setOf("", "upload_pending", "sync_pending") + retryableFailures

    fun needsManifestRefresh(block: RemoteContentBlock, sessionId: String, manifests: List<RemoteArtifact>): Boolean {
        val reason = block.reason.orEmpty().trim().lowercase()
        if (block.type != "artifact" || block.availability == "ready" || reason !in transientReasons ||
            block.referenceMode == "pinned" && reason in retryableFailures) return false
        val manifest = matchingManifest(block, sessionId, manifests) ?: return true
        return manifest.availability != "ready" && manifest.reason.orEmpty().trim().lowercase() in transientReasons
    }

    private fun verifiedOriginal(manifest: RemoteArtifact, latest: RemoteArtifactVersion): Boolean =
        manifest.syncState == "synced" && manifest.pendingVersion == null &&
            manifest.id.isNotBlank() && latest.assetId.isNotBlank() && latest.originalAvailable && !latest.isPreviewOnly &&
            manifest.latestVersion == latest.version && (RemoteSessionReadState.compare(latest.version, "0") ?: 0) > 0 &&
            (RemoteSessionReadState.compare(latest.assetVersion, "0") ?: 0) > 0 && downloadable(manifest, latest)

    fun resolve(block: RemoteContentBlock, manifest: RemoteArtifact?, messageIds: Set<String>): RemoteContentBlock {
        if (manifest == null) return block
        val latest = manifest.latest
        val ready = block.availability == "ready"
        if (block.referenceMode == "pinned" && block.artifactVersion != latest?.version) return block
        val reason = block.reason.orEmpty().trim().lowercase()
        // A busy transfer or failed snapshot can be retried on desktop without another artifact.changed.
        // A manifest alone must never upgrade a restricted, pinned or unrelated file.
        val recoveredSnapshot = reason in retryableFailures && block.availability == "desktop_only" &&
            block.referenceMode != "pinned" && !block.artifactId.isNullOrBlank() &&
            manifest.localArtifactId == block.artifactId && latest != null && verifiedOriginal(manifest, latest)
        val promoted = !ready && (recoveredSnapshot || reason in setOf("", "upload_pending", "sync_pending")) &&
            manifest.availability == "ready" && !latest?.messageId.isNullOrEmpty() && latest?.messageId in messageIds
        return block.copy(
            availability = when {
                ready || promoted -> "ready"
                manifest.availability != "ready" -> manifest.availability
                else -> block.availability
            },
            reason = when {
                promoted -> null
                ready -> block.reason
                else -> manifest.reason ?: block.reason
            },
            artifactId = if (promoted) manifest.id else block.artifactId,
            artifactVersion = if (promoted) latest?.version else block.artifactVersion,
            artifactReplyMessageIds = if (promoted) messageIds else block.artifactReplyMessageIds,
            referenceMode = if (promoted && block.referenceMode != "pinned") "latest" else block.referenceMode,
            name = (if (promoted) latest?.fileName else null) ?: block.name ?: latest?.fileName ?: manifest.name,
            sizeBytes = (if (promoted) latest?.validatedSize?.toString() else null) ?: block.sizeBytes ?: latest?.validatedSize?.toString(),
            mimeType = (if (promoted) latest?.mimeType else null) ?: block.mimeType ?: latest?.mimeType,
        )
    }

    fun resolveForReply(
        blocks: List<RemoteContentBlock>, sessionId: String, manifests: List<RemoteArtifact>, messageIds: Set<String>,
    ): List<RemoteContentBlock> {
        val files = mutableListOf<RemoteContentBlock>()
        val positions = mutableMapOf<Pair<String, String?>, Int>()
        for (block in blocks) {
            val file = resolve(block, matchingManifest(block, sessionId, manifests), messageIds)
            val id = file.artifactId
            if (file.availability != "ready" || id.isNullOrEmpty()) {
                files.add(file)
                continue
            }

            // A local placeholder and a published block can resolve to the same download.
            // Keep the first position, preferring the published block over the placeholder.
            val key = id to RemoteArtifactPresentation.requestedVersion(file.artifactVersion, file.referenceMode)
            val index = positions.getOrPut(key) { files.size }
            if (index == files.size) files.add(file)
            else if (files[index].artifactReplyMessageIds != null) files[index] = file
        }
        // A manifest can arrive before the desktop publishes the updated message. Only
        // its exact owning reply may borrow a card. Any explicit reference takes priority.
        if (blocks.isEmpty() && sessionId.isNotBlank() && messageIds.isNotEmpty()) {
            val represented = hashSetOf<String>()
            for (manifest in manifests) {
                val latest = manifest.latest ?: continue
                val owner = latest.messageId?.takeIf { it.isNotBlank() && it in messageIds } ?: continue
                if (manifest.sessionId != sessionId || !verifiedOriginal(manifest, latest) ||
                    !represented.add(manifest.id)) continue
                files.add(RemoteContentBlock("artifact", null, latest.fileName ?: manifest.name,
                    artifactId = manifest.id, artifactVersion = latest.version, referenceMode = "pinned",
                    assetId = latest.assetId, assetVersion = latest.assetVersion, mimeType = latest.mimeType,
                    sizeBytes = latest.sizeBytes, availability = "ready", artifactReplyMessageIds = setOf(owner)))
            }
        }
        return files
    }

    /** A session manifest can outlive an edited branch. Bind local links only to messages still displayed. */
    fun markdownLinks(
        blocks: List<RemoteContentBlock>, sessionId: String, manifests: List<RemoteArtifact>,
        replyIds: Set<String>, visibleIds: Set<String>,
    ): List<RemoteContentBlock> {
        val reserved = mutableSetOf<String>()
        val explicit = blocks.map { block ->
            val manifest = matchingManifest(block, sessionId, manifests)
            manifest?.id?.let(reserved::add)
            block.artifactId?.let(reserved::add)
            resolve(block, manifest, replyIds).copy(name = block.name)
        }
        val verified = resolveForReply(emptyList(), sessionId, manifests, visibleIds + replyIds)
            .filterNot { it.artifactId in reserved }
        val (current, previous) = verified.partition { it.artifactReplyMessageIds?.any(replyIds::contains) == true }
        val local = explicit + current.filter { link -> explicit.none { it.name.equals(link.name, true) } }
        return local + previous.filter { link -> local.none { it.name.equals(link.name, true) } }
    }

    fun versionForBlock(block: RemoteContentBlock, artifact: RemoteArtifact): RemoteArtifactVersion? {
        val requested = RemoteArtifactPresentation.requestedVersion(block.artifactVersion, block.referenceMode)
        if (block.referenceMode == "pinned" && requested.isNullOrBlank()) return null
        val version = artifact.selected(requested) ?: return null
        if (block.artifactReplyMessageIds?.let { version.messageId !in it } == true) return null
        if (requested != null) {
            if (block.assetId != null && block.assetId != version.assetId) return null
            if ((block.assetId != null || block.assetVersion != null) && block.assetVersion != version.assetVersion) return null
        }
        return version
    }

    fun enabled(server: RemoteControlCapabilities, desktop: RemoteDesktop): Boolean =
        server.projectionVersion >= 4 && server.artifactDownload && desktop.grantActive && desktop.hasReadAccess &&
            "file_sync_v1" in server.capabilities && "artifact_versions_v1" in server.capabilities &&
            "file_sync_v1" in desktop.capabilities

    fun downloadable(artifact: RemoteArtifact, version: RemoteArtifactVersion): Boolean =
        artifact.availability == "ready" && artifact.pendingVersion != version.version &&
            (version.originalAvailable || version.isPreviewOnly) && version.validatedSize != null && version.hasValidDigest

    fun merge(current: List<RemoteArtifact>, incoming: List<RemoteArtifact>): List<RemoteArtifact> {
        val values = current.associateBy { it.id }.toMutableMap()
        incoming.forEach { candidate ->
            val previous = values[candidate.id]
            if (previous == null || compareDecimal(previous.revision, candidate.revision) < 0) values[candidate.id] = candidate
        }
        return values.values.sortedBy { it.name.lowercase() }
    }

    private fun compareDecimal(left: String, right: String): Int {
        val a = left.toBigIntegerOrNull() ?: return 0
        val b = right.toBigIntegerOrNull() ?: return 0
        return a.compareTo(b)
    }
}

/** User-facing and diagnostic interpretation of artifact blocks in projected messages. */
internal object RemoteArtifactPresentation {
    fun fileSize(bytes: Long, english: Boolean): String = when {
        bytes < 1_000 -> "$bytes ${if (english) if (bytes == 1L) "byte" else "bytes" else "字节"}"
        bytes < 1_000_000 -> "${(bytes + 500) / 1_000} KB"
        bytes < 1_000_000_000 -> decimalSize(bytes, 1_000_000, "MB")
        else -> decimalSize(bytes, 1_000_000_000, "GB")
    }

    private fun decimalSize(bytes: Long, unitBytes: Long, unit: String): String {
        val tenths = (bytes + unitBytes / 20) / (unitBytes / 10)
        val value = if (tenths % 10L == 0L) "${tenths / 10}" else "${tenths / 10}.${tenths % 10}"
        return "$value $unit"
    }

    private val temporaryFailures = setOf("upload_failed", "storage_unavailable",
        "nos_private_storage_unavailable", "file_inspection_unavailable", "file_limit_service_unavailable")

    fun temporaryFailure(reason: String?): Boolean = reason?.trim()?.lowercase() in temporaryFailures

    fun previewStatus(version: RemoteArtifactVersion, name: String): String? = when {
        version.isPreviewOnly -> "仅预览副本"
        !version.originalAvailable -> "暂不可用"
        RemoteFilePreviewKind.resolve(version.fileName ?: name, version.mimeType, version.previewKind) ==
            RemoteFilePreviewKind.EXTERNAL -> "已同步，需用其他应用打开"
        else -> null
    }

    fun manifestStatus(artifact: RemoteArtifact, sizeLabel: String): String {
        artifact.latest?.let { version ->
            if (artifact.pendingVersion == null && artifact.availability == "ready") {
                previewStatus(version, artifact.name)?.let { return it }
            }
            val current = "版本 ${version.version} · $sizeLabel"
            return artifact.pendingVersion?.let { "$current · 新版本 $it 正在同步" } ?: current
        }
        displayState(artifact.availability, artifact.reason, artifact.syncState).let { state ->
            if (state == DisplayState.Unavailable && temporaryFailure(artifact.reason)) return "同步暂不可用"
            if (state in setOf(DisplayState.Format, DisplayState.Invalid, DisplayState.Limit,
                    DisplayState.Busy, DisplayState.Missing, DisplayState.NotSynced, DisplayState.SourceChanged))
                return checkNotNull(state.subtitle)
        }
        return when (artifact.syncState) {
            "blocked" -> "文件同步受限"
            "failed" -> "文件同步失败"
            else -> "等待电脑同步"
        }
    }

    enum class DisplayState(val subtitle: String?, val feedback: String) {
        Ready(null, "该文件当前不可打开"),
        Format("文件格式不支持同步", "此格式无法同步，请在电脑转换格式后重试。"),
        Invalid("文件内容校验失败", "请在电脑检查文件内容与扩展名是否一致。"),
        Limit("文件超出同步限制", "文件大小、数量或存储配额已达限制，请在电脑查看。"),
        SourceChanged("电脑文件已变化", "电脑上的文件已变化，请在电脑确认原版本。"),
        Busy("文件传输繁忙", "正在等待文件传输，请稍后刷新。"),
        NotSynced("尚未同步到手机", "文件尚未同步到手机，可先在电脑查看。"),
        Syncing("正在同步到云端", "文件正在同步，请稍后重试"),
        DesktopOnly("请在电脑查看", "该文件仅可在电脑端查看"),
        Unavailable("暂不可用", "该文件当前不可打开"),
        Missing("文件已不可用", "该文件当前不可打开")
    }

    fun displayState(availability: String?, reason: String?, syncState: String? = null): DisplayState {
        val state = availability?.trim()?.lowercase()
        val cause = reason?.trim()?.lowercase()?.ifEmpty { null }
        val sync = syncState?.trim()?.lowercase()?.ifEmpty { null }
        return when {
            state == "ready" -> DisplayState.Ready
            state == "missing" -> DisplayState.Missing
            state == "deleted" -> DisplayState.Unavailable
            cause == "file_missing" -> DisplayState.Missing
            cause in temporaryFailures -> DisplayState.Unavailable
            cause == "file_type_not_allowed" -> DisplayState.Format
            cause == "file_content_invalid" -> DisplayState.Invalid
            cause == "file_source_changed" -> DisplayState.SourceChanged
            cause == "file_transfer_busy" -> DisplayState.Busy
            cause == "final_snapshot_unavailable" -> DisplayState.NotSynced
            cause in setOf("file_too_large", "artifact_count_limit", "task_file_quota_exceeded",
                "account_file_quota_exceeded", "account_file_count_limit", "upload_daily_quota_exceeded",
                "unbound_file_quota_exceeded") -> DisplayState.Limit
            cause == "upload_pending" || cause == "sync_pending" -> DisplayState.Syncing
            cause == null && sync in setOf("pending", "uploading", "validating") -> DisplayState.Syncing
            state == "desktop_only" && cause == null && sync == null -> DisplayState.NotSynced
            state == "desktop_only" -> DisplayState.DesktopOnly
            else -> DisplayState.Unavailable
        }
    }

    fun metadataReadable(artifactId: String?, artifactVersion: String?, referenceMode: String?): Boolean =
        !artifactId.isNullOrBlank() && artifactId.none { it == '/' || it == '\\' || it.isISOControl() } &&
            artifactId != "." && artifactId != ".." &&
            (referenceMode != "pinned" || (RemoteSessionReadState.compare(artifactVersion, "0") ?: 0) > 0)

    fun requestedVersion(artifactVersion: String?, referenceMode: String?): String? =
        artifactVersion.takeIf { referenceMode == "pinned" }
}
