package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.util.UUID

class StorageMaintenanceTest {
    @get:Rule val temporary = TemporaryFolder()
    @Test fun fileAllowlistPreservesActivePartialInputAndUnknownFiles() {
        val root = temporary.newFolder()
        val owner = File(root, "remote-downloads/PRODUCTION/" + "a".repeat(64)).apply { mkdirs() }
        fun file(key: Char, ext: String) = File(owner, key.toString().repeat(64) + ext).apply { writeText("data") }
        val idle = file('b', ".pdf")
        val active = file('c', ".png"); StorageFileMaintenance.protect(active)
        val partial = file('d', ".part")
        val etag = file('d', ".etag")
        val incompleteFinal = file('d', ".pdf")
        val unknown = File(owner, "unknown").apply { writeText("keep") }
        val camera = File(root, "camera-attachments/photo.jpg").apply { parentFile!!.mkdirs(); writeText("draft") }
        val linked = File(owner, "e".repeat(64) + ".pdf")
        Files.createSymbolicLink(linked.toPath(), camera.toPath())
        val scan = StorageFileMaintenance.maintain(root, false, false)
        assertEquals(idle.length(), scan.bytes)
        assertTrue(idle.exists())
        val cleared = StorageFileMaintenance.maintain(root, false, true)
        assertEquals(scan.bytes, cleared.bytes); assertEquals(0, cleared.failures)
        assertFalse(idle.exists())
        listOf(active, partial, etag, incompleteFinal, unknown, camera, linked).forEach { assertTrue(it.exists()) }
        assertEquals(0L, StorageFileMaintenance.maintain(root, false, true).bytes)
    }
    @Test fun temporaryCleanupPreservesFreshAndProtectedShares() {
        val root = temporary.newFolder()
        val shares = File(root, "usage-shares").apply { mkdirs() }
        fun share() = File(shares, "token-activity-${UUID.randomUUID()}.png").apply { writeText("share") }
        val expired = share().apply { setLastModified(1) }
        val active = share().apply { setLastModified(1) }; StorageFileMaintenance.protect(active)
        val fresh = share()
        val unknown = File(shares, "token-activity-" + "a".repeat(36) + ".png").apply { writeText("keep"); setLastModified(1) }
        val result = StorageFileMaintenance.maintain(root, true, true)
        assertEquals(5L, result.bytes); assertFalse(expired.exists())
        assertTrue(active.exists()); assertTrue(fresh.exists()); assertTrue(unknown.exists())
    }
    @Test fun temporaryCleanupIncludesExpiredFeedbackArchivesButPreservesInputsAndActiveExports() {
        val root = temporary.newFolder()
        val folder = File(root, "feedback-logs").apply { mkdirs() }
        val store = FeedbackLogStore(temporary.newFolder(), folder)
        store.configure("owner")
        store.record(DiagnosticEvent.APP_STARTED)
        val active = store.export("1.0", 35).apply { setLastModified(1) }
        fun archive() = File(folder, "diagnostics-${UUID.randomUUID()}.zip").apply { writeText("archive") }
        val expired = archive().apply { setLastModified(1) }
        val fresh = archive()
        val unknown = File(folder, "diagnostics-unknown.zip").apply { writeText("keep"); setLastModified(1) }
        val camera = File(root, "camera-attachments/camera.jpg").apply { parentFile!!.mkdirs(); writeText("draft"); setLastModified(1) }
        val linked = File(folder, "diagnostics-${UUID.randomUUID()}.zip")
        Files.createSymbolicLink(linked.toPath(), camera.toPath())
        val scan = StorageFileMaintenance.maintain(root, true, false)
        assertEquals(expired.length(), scan.bytes)
        assertTrue(expired.exists())
        val result = StorageFileMaintenance.maintain(root, true, true)
        assertEquals(scan.bytes, result.bytes); assertEquals(0, result.failures)
        assertFalse(expired.exists())
        listOf(fresh, active, unknown, camera).forEach { assertTrue(it.exists()) }
        assertTrue(Files.isSymbolicLink(linked.toPath()))
        assertTrue(store.maintain(false) > 0)
    }
    @Test fun logCleanupPreservesScopeAndExportAndAllowsFurtherWrites() {
        val directory = temporary.newFolder()
        val store = FeedbackLogStore(directory, temporary.newFolder())
        store.configure("owner")
        store.record(DiagnosticEvent.APP_STARTED)
        val marker = File(directory, "scope").readText()
        val archive = store.export("1.0", 35)
        val archiveBytes = archive.readBytes()
        val size = store.maintain(false)
        assertTrue(size > 0); assertEquals(size, store.maintain(true))
        assertEquals(marker, File(directory, "scope").readText())
        assertArrayEquals(archiveBytes, archive.readBytes())
        assertEquals(0L, store.maintain(true))
        store.record(DiagnosticEvent.ACCOUNT_READY)
        assertTrue(store.maintain(false) > 0)
    }
}
