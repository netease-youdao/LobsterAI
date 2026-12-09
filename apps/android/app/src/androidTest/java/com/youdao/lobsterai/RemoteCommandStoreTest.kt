package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RemoteCommandStoreTest {
    @Test fun restoredFailureNoticeFollowsProjectionAndPreparedInputGracePeriod() {
        val submitted = java.time.Instant.parse("2026-12-09T10:00:00Z")
        val body = org.json.JSONObject().put("inputSchemaVersion", 2)
            .put("expiresAt", submitted.plusSeconds(RemotePendingSend.SEND_LIFETIME_SECONDS).toString())
        val pending = RemotePendingSend("cmd", "session", "saved", body.toString(), "expired")
        val session = RemoteSessionSummary("session", "device", "computer", "task", "", "", null)
        val message = RemoteMessageItem("message", "1", "1", "user", "text", false)
        fun visible(age: Long, offset: Long? = null) = RemoteConversationNoticePolicy.showsSendFailure(
            pending, session, listOfNotNull(offset?.let { message.copy(createdAt = submitted.plusSeconds(it).toString()) }),
            submitted.plusSeconds(age))
        assertEquals(true, visible(120))
        assertEquals(false, visible(121))
        assertEquals(false, visible(100, -5))
        assertEquals(false, visible(100, 90))
        assertEquals(true, visible(100, 91))
        for (status in listOf("reconciling", "accepted", "applied")) {
            assertFalse(RemoteConversationNoticePolicy.showsSendFailure(
                pending.copy(status = status), session, emptyList(), submitted))
        }
    }

    @Test fun draftAndExactRequestSurviveStoreRecreationAndStayOwnerScoped() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val owner = UUID.randomUUID().toString()
        val otherOwner = UUID.randomUUID().toString()
        val sessionId = UUID.randomUUID().toString()
        val store = RemoteCommandStore(context)
        try {
            val pending = RemotePendingSend(UUID.randomUUID().toString(), sessionId,
                "private message", "{\"text\":\"private message\"}")
            store.saveDraft(owner, sessionId, pending.text)
            store.savePending(owner, pending)
            val restored = RemoteCommandStore(context)
            assertEquals(pending.text, restored.loadDraft(owner, sessionId))
            assertEquals(pending, restored.loadPending(owner, sessionId))
            assertNull(restored.loadPending(otherOwner, sessionId))
            val raw = context.getSharedPreferences("remote_command_store_v2_${AppConfiguration.environment.name}", 0).all.values.joinToString()
            assertFalse("The actual encrypted store must contain records", raw.isBlank())
            assertFalse(raw.contains(pending.text))
            restored.removePending(owner, sessionId)
            assertNull(store.loadPending(owner, sessionId))
        } finally {
            store.clearOwner(owner)
        }
    }
}
