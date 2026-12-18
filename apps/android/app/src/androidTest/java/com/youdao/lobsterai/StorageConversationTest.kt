package com.youdao.lobsterai

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.UUID

class StorageConversationTest {
    @Test fun cleanupPreservesDraftCommandsRecoveryAndRejectsOldResponsesAcrossInstances() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val name = "storage-test-${UUID.randomUUID()}.sqlite"
        val owner = "storage-test-${UUID.randomUUID()}"
        val store = RemoteSessionCache(context, name)
        val second = RemoteSessionCache(context, name)
        val commands = RemoteCommandStore(context)
        val recovery = RemoteInputRecoveryStore(context)
        val inputs = listOf(RemoteUploadInput("pending.txt", "text/plain", "attachment".toByteArray(), false))
        val record = RemoteInputRecoveryReducer.staged(owner, "desktop", UUID.randomUUID().toString(), "send_message", "session", "recover me", inputs)
        val pending = RemotePendingSend("command", "session", "pending", "exact request bytes")
        try {
            commands.saveDraft(owner, "session", "saved draft")
            commands.savePending(owner, pending)
            recovery.stage(record, inputs)
            val body = JSONObject().put("snapshotSeq", "9").put("messages", "old content")
            store.saveCatalog(owner, JSONObject().put("keep", true))
            assertTrue(store.saveSnapshot(owner, "session", "desktop", "9", body))
            val oldEpoch = RemoteConversationMaintenance.epoch
            assertTrue(second.maintainConversations(false) > 0)
            assertEquals(oldEpoch, RemoteConversationMaintenance.epoch)
            assertTrue(second.maintainConversations(true) > 0)
            assertNull(store.snapshot(owner, "session")); assertNull(store.seq(owner, "session"))
            assertTrue(store.catalog(owner)!!.getBoolean("keep"))
            assertEquals("saved draft", commands.loadDraft(owner, "session"))
            assertEquals(pending, commands.loadPending(owner, "session"))
            assertEquals(record, recovery.load(owner, record.draftId))
            assertArrayEquals(inputs.single().bytes, recovery.restoredInputs(record).single().bytes)
            assertFalse(store.saveSnapshot(owner, "session", "desktop", "10", body, oldEpoch))
            assertEquals(0L, second.maintainConversations(true))
            assertTrue(store.saveSnapshot(owner, "session", "desktop", "11", JSONObject().put("fresh", true)))
            assertTrue(second.snapshot(owner, "session")!!.getBoolean("fresh"))
        } finally {
            recovery.clearOwner(owner); commands.clearOwner(owner)
            second.close(); store.close(); context.deleteDatabase(name)
        }
    }
}
