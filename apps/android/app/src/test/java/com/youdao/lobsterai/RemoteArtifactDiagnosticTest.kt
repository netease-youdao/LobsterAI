package com.youdao.lobsterai

import java.io.File
import java.util.zip.ZipFile
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RemoteArtifactDiagnosticTest {
    @get:Rule val temporary = TemporaryFolder()
    private val block = RemoteContentBlock("artifact", "private body", "/private/customer.pdf",
        artifactId = "12345678-1234-1234-1234-12349012abcd", availability = "desktop_only",
        reason = "FILE_CONTENT_INVALID", referenceMode = "latest")
    private val version = RemoteArtifactVersion("1", "asset", "1", "private-customer.pdf",
        "application/pdf", "123", "a".repeat(64), "2026-10-28T00:00:00Z")
    private val artifact = RemoteArtifact("12345678-1234-1234-1234-12349012abcd", "1234abcd",
        "private-customer.pdf", "1", "1", "ready", "synced", null, version, null, null)

    @Test fun protocolFieldsRejectPathsSecretsInjectionAndOversizedValues() {
        assertEquals("none", RemoteArtifactDiagnostic.field(null))
        assertEquals("none", RemoteArtifactDiagnostic.field(""))
        for (value in listOf("desktop_only", "FILE_CONTENT_INVALID", "a12-b34", "x".repeat(64))) {
            assertEquals(value, RemoteArtifactDiagnostic.field(value))
        }
        for (value in listOf("/private/customer.pdf", "private.pdf", "reason\nforged=true", "Bearer secret",
            "https://example.com", "x".repeat(65), "中文", "\t", "é")) {
            assertEquals("invalid", RemoteArtifactDiagnostic.field(value))
        }
    }

    @Test fun persistedArchiveRetainsArtifactReasonsWithoutNamesBodiesOrFullIds() {
        val store = FeedbackLogStore(temporary.newFolder(), temporary.newFolder())
        store.configure("private-owner")
        store.record(RemoteArtifactDiagnostic.block("11111111-1111-1111-1111-11111234abcd",
            "22222222-2222-2222-2222-22225678abcd", block, true))
        val text = exported(store)
        assertTrue(text.contains("event=artifact_block session=1234abcd msg_ref=5678abcd artifact=9012abcd"))
        assertTrue(text.contains("availability=desktop_only reason=FILE_CONTENT_INVALID has_version=false"))
        assertTrue(text.contains("reference_mode=latest download_supported=true"))
        for (privateText in listOf("private", "12345678-1234", "11111111-1111", "22222222-2222")) {
            assertFalse(text.contains(privateText))
        }
    }

    @Test fun invalidProtocolValuesAreFilteredBeforePersistence() {
        val store = FeedbackLogStore(temporary.newFolder(), temporary.newFolder())
        store.configure("owner")
        store.record(RemoteArtifactDiagnostic.block("/private/path", "secret\nforged=true",
            block.copy(artifactId = "https://private", availability = "status\nforged=true",
                reason = "Bearer secret", referenceMode = "private.pdf"), false))
        store.record(RemoteArtifactDiagnostic.preview("/private/source", false, "secret\nforged=true"))
        val text = exported(store)
        assertTrue(text.contains("session=invalid msg_ref=invalid artifact=invalid"))
        assertTrue(text.contains("availability=invalid reason=invalid"))
        assertTrue(text.contains("source=invalid supported=false extension=invalid"))
        for (value in listOf("private", "secret", "forged")) assertFalse(text.contains(value))
    }

    @Test fun manifestsDistinguishReadyPendingAndInvalidMetadataWithoutChangingDownloadPolicy() {
        val store = FeedbackLogStore(temporary.newFolder(), temporary.newFolder())
        store.configure("owner")
        store.record(RemoteArtifactDiagnostic.manifest(artifact))
        val pending = artifact.copy(availability = "desktop_only", syncState = "uploading",
            latest = null, pendingVersion = "2", reason = "FILE_CONTENT_INVALID")
        store.record(RemoteArtifactDiagnostic.manifest(pending))
        store.record(RemoteArtifactDiagnostic.manifest(artifact.copy(selectedVersion = version.copy(sizeBytes = "-1", sha256 = "secret"))))
        val text = exported(store)
        assertTrue(text.contains("availability=ready sync_state=synced reason=none has_latest=true has_pending=false size_valid=true digest_valid=true"))
        assertTrue(text.contains("availability=desktop_only sync_state=uploading reason=FILE_CONTENT_INVALID has_latest=false has_pending=true size_valid=false digest_valid=false"))
        assertTrue(text.contains("has_latest=true has_pending=false size_valid=false digest_valid=false"))
        assertTrue(RemoteArtifactPolicy.downloadable(artifact, version))
        assertFalse(RemoteArtifactPolicy.downloadable(pending, version))
        assertFalse(text.contains("private-customer"))
    }

    @Test fun openAndPreviewPreserveBlockedAndSupportedOutcomes() {
        val store = FeedbackLogStore(temporary.newFolder(), temporary.newFolder())
        store.configure("owner")
        store.record(RemoteArtifactDiagnostic.open("1234abcd", null, "desktop_only", "FILE_CONTENT_INVALID", true, false, false))
        for ((extension, supported) in listOf("pdf" to true, "png" to true, "pptx" to false)) {
            store.record(RemoteArtifactDiagnostic.preview("message_artifact", supported, extension))
        }
        val text = exported(store)
        assertTrue(text.contains("event=artifact_open session=1234abcd artifact=none availability=desktop_only reason=FILE_CONTENT_INVALID suspended=true session_matches=false download_supported=false"))
        assertTrue(text.contains("supported=true extension=pdf"))
        assertTrue(text.contains("supported=true extension=png"))
        assertTrue(text.contains("supported=false extension=pptx"))
    }

    @Test fun artifactEventsRespectRotationAccountSwitchAndLogout() {
        val logs = temporary.newFolder()
        val store = FeedbackLogStore(logs, temporary.newFolder(), fileBytes = 512)
        store.configure("account-a")
        repeat(60) { store.record(RemoteArtifactDiagnostic.block("1234abcd", "5678abcd", block, true)) }
        val archive = store.export("1", 35)
        ZipFile(archive).use { zip ->
            assertEquals(5, zip.size())
            for (i in 0..3) assertTrue(zip.getEntry("events-$i.log").size in 1..512)
        }
        store.configure("account-b")
        assertFalse(archive.exists())
        assertTrue((0..3).none { File(logs, "events-$it.log").exists() })
        store.record(DiagnosticEvent.APP_STARTED)
        val text = exported(store)
        assertTrue(text.contains("event=app_started"))
        assertFalse(text.contains("artifact_block"))
        store.configure(null)
        store.record(RemoteArtifactDiagnostic.preview("list", true, "png"))
        assertTrue(logs.listFiles()!!.isEmpty())
    }

    @Test fun oversizedEventsDoNotBreakExistingLogExport() {
        val logs = temporary.newFolder()
        val store = FeedbackLogStore(logs, temporary.newFolder(), fileBytes = 128)
        store.configure("owner")
        store.record(RemoteArtifactDiagnostic.block("1234abcd", "5678abcd", block, true))
        store.record(DiagnosticEvent.REMOTE_RESPONSE, 200, 0)
        val text = exported(store)
        assertTrue(text.contains("event=remote_response status=200 code=0"))
        assertFalse(text.contains("artifact_block"))
        assertTrue(File(logs, "events-0.log").length() <= 128)
    }

    private fun exported(store: FeedbackLogStore): String {
        val archive = store.export("1", 35)
        return try {
            ZipFile(archive).use { zip ->
                zip.entries().asSequence().filter { it.name.endsWith(".log") }.joinToString("\n") {
                    zip.getInputStream(it).bufferedReader().use { reader -> reader.readText() }
                }
            }
        } finally { archive.delete() }
    }
}
