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

    @Test fun recreateAfterAcknowledgementNeverLosesReceiptOrOverwritesAnotherScope() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val owner = UUID.randomUUID().toString()
        val store = RemoteCommandStore(context)
        try {
            for (session in listOf("__new__", "s")) {
                val pending = RemotePendingSend(UUID.randomUUID().toString(), session, "draft", "{}", scope = "space")
                if (session == "__new__") store.beginCreate(owner, pending) else store.beginContinuation(owner, pending)
                val accepted = RemoteCommandResult(pending.id, "accepted", "1", null, null)
                store.recordReceipt(owner, pending, accepted)
                val restored = RemoteCommandStore(context)
                assertEquals("accepted", restored.loadPending(owner, session)?.status)
                val applied = accepted.copy(status = "applied", statusVersion = "3", sessionId = "s", runId = "r")
                restored.recordReceipt(owner, pending, applied)
                store.recordReceipt(owner, pending, accepted)
                assertNull(store.recordReceipt(owner, pending.copy(scope = "other"), applied))
                assertFalse(store.forgetIfCurrent(owner, pending.copy(scope = "other")))
                assertEquals(applied, RemoteCommandStore(context).loadPending(owner, session)?.receipt())
                assertEquals(true, runCatching { store.beginContinuation(owner, pending.copy(id = "duplicate")) }.isFailure)
            }
        } finally {
            store.clearOwner(owner)
        }
    }

    @Test fun damagedDraftOrCommandKeepsTheOtherAndBlocksDuplicateContinuationUntilRecovery() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = RemoteCommandStore(context)
        val owner = UUID.randomUUID().toString()
        val session = UUID.randomUUID().toString()
        val pending = RemotePendingSend(UUID.randomUUID().toString(), session, "message", "{}")
        val prefs = context.getSharedPreferences("remote_command_store_v2_${AppConfiguration.environment.name}", 0)
        try {
            val before = prefs.all.keys
            store.saveDraft(owner, session, "next draft")
            val draft = (prefs.all.keys - before).single()
            store.beginContinuation(owner, pending)
            val accepted = store.recordReceipt(owner, pending,
                pending.receipt().copy(status = "accepted", statusVersion = "1", runId = "r"))!!
            val command = (prefs.all.keys - before - draft).single()
            for (key in listOf(draft, command)) {
                val encrypted = prefs.getString(key, null)!!
                check(prefs.edit().putString(key, "!").commit())
                val partial = RemoteCommandStore(context).restore(owner, session)
                assertEquals(true, partial.blocked)
                assertEquals(if (key == draft) null else "next draft", partial.draft)
                assertEquals(if (key == command) null else accepted, partial.pending)
                assertEquals(true, runCatching {
                    store.beginContinuation(owner, pending.copy(id = "another"))
                }.isFailure)
                assertEquals("!", prefs.getString(key, null))
                check(prefs.edit().putString(key, encrypted).commit())
                val restored = RemoteCommandStore(context).restore(owner, session)
                assertFalse(restored.blocked)
                assertEquals("next draft", restored.draft)
                assertEquals(accepted, restored.pending)
            }
        } finally {
            store.clearOwner(owner)
        }
    }

    @Test fun onlyTheSubmittedEditorMovesToTheJournalAndFailureCanRestoreItsText() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val owner = UUID.randomUUID().toString()
        val session = UUID.randomUUID().toString()
        val pending = RemotePendingSend(UUID.randomUUID().toString(), session, "repeat", "{}")
        val store = RemoteCommandStore(context)
        try {
            store.saveDraft(owner, session, pending.text, pending.id)
            store.saveDraft(owner, session, "cancelled debounce") { false }
            assertEquals(pending.text, store.restore(owner, session).draft)
            store.beginContinuation(owner, pending)
            val restarted = RemoteCommandStore(context)
            assertEquals("", restarted.loadDraft(owner, session))
            assertEquals(pending, restarted.restore(owner, session).pending)
            val rejected = pending.receipt().copy(status = "rejected", statusVersion = "1")
            store.recordReceipt(owner, pending, rejected)
            assertEquals(pending.text, restarted.restore(owner, session).draft)
            val next = pending.copy(id = UUID.randomUUID().toString())
            store.saveDraft(owner, session, next.text, next.id)
            store.saveDraft(owner, session, next.text) // deliberate same-text edit
            store.beginContinuation(owner, next)
            store.recordReceipt(owner, next, next.receipt().copy(status = "applied", statusVersion = "4", runId = "r"))
            assertFalse(store.forgetIfCurrent(owner, pending))
            assertEquals(true, store.forgetIfCurrent(owner, next))
            assertEquals(next.text, restarted.restore(owner, session).draft)
        } finally { store.clearOwner(owner) }
    }
}
