package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RLogInstallationTest {
    private fun withDirectory(block: (File) -> Unit) {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.noBackupFilesDir, "rlog-test-${UUID.randomUUID()}")
        try { block(directory) } finally { directory.deleteRecursively() }
    }
    @Test fun installationPersistsAcrossStoreRecreationAndChannelUpgrade() = withDirectory {
        val first = RLogInstallationStore(it).load("official")
        assertTrue(RLogEvent.uuid(first.uuid))
        assertEquals(first, RLogInstallationStore(it).load("huawei"))
        assertEquals("official", first.firstChannel)
    }
    @Test fun malformedAndOversizedIdentityFailClosedWithoutOverwrite() = withDirectory { directory ->
        directory.mkdirs()
        val file = File(directory, "installation-v1.json")
        for (bad in listOf("broken", "x".repeat(5000), "{\"uuid\":\"invalid\",\"firstChannel\":\"official\"}")) {
            file.writeText(bad)
            assertTrue(runCatching { RLogInstallationStore(directory).load("official") }.isFailure)
            assertEquals(bad, file.readText())
        }
    }
    @Test fun unavailableDirectoryFailsWithoutChangingBusinessStorage() = withDirectory { directory ->
        directory.writeText("existing file")
        assertTrue(runCatching { RLogInstallationStore(directory).load("official") }.isFailure)
        assertEquals("existing file", directory.readText())
    }
    @Test fun publicBuildCannotEnableRlogByLinkingAnSdk() {
        if (BuildConfig.APPLICATION_ID == "com.example.lobsterai") assertFalse(BuildConfig.RLOG_ENABLED)
    }
}
