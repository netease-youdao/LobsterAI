package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class BusinessSessionStoreTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private fun environment() = "https://business-session-test-${java.util.UUID.randomUUID()}.example"
    @Test fun encryptedSessionSurvivesStoreRecreationWithoutPlaintextOrBackup() {
        val environment = environment(); val store = BusinessSessionStore(context, environment)
        val tokens = BusinessTokens("test-access-sensitive", "test-refresh-sensitive")
        try {
            assertNull(store.load("owner"))
            store.save("owner", tokens)
            assertEquals(tokens, BusinessSessionStore(context, environment).load("owner"))
            val files = context.noBackupFilesDir.listFiles().orEmpty().filter { it.name.startsWith("business-session-v1-") }
            assertTrue(files.isNotEmpty())
            assertFalse(files.any { String(it.readBytes(), Charsets.ISO_8859_1).contains("test-refresh-sensitive") })
        } finally { store.clear() }
    }
    @Test fun otherOwnerAndEnvironmentCannotReadSessionAndLogoutClearsIt() {
        val first = BusinessSessionStore(context, environment()); val other = BusinessSessionStore(context, environment())
        try {
            first.save("one", BusinessTokens("access", "refresh"))
            assertNull(first.load("two")); assertNull(other.load("one"))
            first.clear(); assertNull(first.load("one"))
        } finally { first.clear(); other.clear() }
    }
    @Test fun corruptRecordFallsBackWithoutTouchingExistingAccountStorage() {
        val environment = environment(); val store = BusinessSessionStore(context, environment)
        val before = context.noBackupFilesDir.listFiles().orEmpty().map { it.name }.toSet()
        try {
            store.save("owner", BusinessTokens("access", "refresh"))
            val record = context.noBackupFilesDir.listFiles().orEmpty().single { it.name !in before }
            record.writeBytes(byteArrayOf(1, 2, 3))
            assertNull(BusinessSessionStore(context, environment).load("owner"))
            assertFalse(record.exists())
        } finally { store.clear() }
    }
}
