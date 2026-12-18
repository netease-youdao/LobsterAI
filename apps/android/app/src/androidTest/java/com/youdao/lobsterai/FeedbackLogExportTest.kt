package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID
import java.util.zip.ZipFile
import okio.Buffer

@RunWith(AndroidJUnit4::class)
class FeedbackLogExportTest {
    @Test fun privateDirectoriesExportEventsAndBuildUploadBody() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "feedback-export-test-${UUID.randomUUID()}"
        val directory = File(context.noBackupFilesDir, name)
        val exports = File(context.cacheDir, name)
        try {
            val store = FeedbackLogStore(directory, exports)
            store.configure("test-owner")
            store.record(DiagnosticEvent.FEEDBACK_OPENED)
            val archive = store.export("1.0", android.os.Build.VERSION.SDK_INT)
            assertEquals(archive.absolutePath, archive.canonicalPath)
            ZipFile(archive).use { zip ->
                assertNotNull("Export must include recorded events", zip.getEntry("events-0.log"))
                val events = zip.getInputStream(zip.getEntry("events-0.log")).bufferedReader().use { it.readText() }
                assertTrue(events.contains("event=feedback_opened"))
            }
            val body = feedbackMultipart(FeedbackDraft(content = "Local test", includeLogs = true), "1.0", archive)
            val buffer = Buffer()
            body.writeTo(buffer)
            assertTrue(buffer.readUtf8().contains("filename=\"diagnostics.zip\""))
        } finally {
            directory.deleteRecursively()
            exports.deleteRecursively()
        }
    }
}
