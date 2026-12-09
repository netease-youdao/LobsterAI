package com.youdao.lobsterai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteInputAttachmentPolicyTest {
    private val digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    private val block = RemoteContentBlock("attachment", null, "a.pdf", assetId = "asset", version = "1",
        mimeType = "application/pdf", sizeBytes = "3", availability = "ready")
    private val metadata = RemoteInputAssetMetadata("asset", "1", "a.pdf", "application/pdf", "3", digest, "ready")

    @Test fun realMessageContextAndExactMetadataAreRequired() {
        assertTrue(RemoteInputAttachmentPolicy.downloadable(block, metadata, "session", "message"))
        assertFalse(RemoteInputAttachmentPolicy.downloadable(block, metadata, "", "message"))
        assertFalse(RemoteInputAttachmentPolicy.downloadable(block, metadata.copy(version = "2"), "session", "message"))
    }

    @Test fun nonReadyAndOversizeMetadataFailClosed() {
        assertFalse(RemoteInputAttachmentPolicy.downloadable(block.copy(availability = "expired"), metadata, "session", "message"))
        assertFalse(RemoteInputAttachmentPolicy.downloadable(block, metadata.copy(sizeBytes = "999999999"), "session", "message"))
    }
}
