package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

/** Exercises the real renderer invalidation without a login, network request or desktop command. */
class StorageRendererTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(a: MainActivity, name: String) = (field(name + "\$delegate").get(a) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun set(a: MainActivity, name: String, value: Any?) {
        (field(name + "\$delegate").get(a) as MutableState<Any?>).value = value
    }
    @Test fun clearingHistoryPreservesComposerPendingSendAndSubmissionGenerations() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            SystemClock.sleep(300)
            inst.runOnMainSync {
                val session = RemoteSessionSummary("storage-fixture", "device", "Computer", "Task", "", "", "running")
                val message = RemoteMessageItem("message", "1", "1", "user", "pending input", false)
                val pending = RemotePendingSend("pending-command", session.id, "pending input", "exact request")
                set(activity, "selectedSession", session)
                set(activity, "remoteDetailDraft", "unsent draft")
                set(activity, "remotePendingSend", pending)
                set(activity, "remoteCommandBusy", true)
                field("remoteCommandGeneration").setInt(activity, 10)
                field("remoteDetailEpoch").setInt(activity, 20)
                val clear = MainActivity::class.java.getDeclaredMethod("prepareStorageConversationClear").apply { isAccessible = true }
                for (optimistic in listOf(false, true)) {
                    set(activity, "selectedSession", session.copy(id = if (optimistic) "pending:fixture" else session.id))
                    val messages = listOf(message)
                    set(activity, "remoteMessages", messages)
                    set(activity, "remoteMessagesCursor", "older")
                    field("remoteReadBaselineGeneration").set(activity, 4)
                    val generation = field("remoteMessageGeneration").getInt(activity)
                    val contentEpoch = field("storageContentEpoch").getInt(activity)
                    clear.invoke(activity)
                    assertEquals("unsent draft", state(activity, "remoteDetailDraft"))
                    assertEquals(pending, state(activity, "remotePendingSend"))
                    assertEquals(true, state(activity, "remoteCommandBusy"))
                    assertEquals(10, field("remoteCommandGeneration").getInt(activity))
                    assertEquals(20, field("remoteDetailEpoch").getInt(activity))
                    assertEquals(generation + 1, field("remoteMessageGeneration").getInt(activity))
                    assertEquals(contentEpoch + 1, field("storageContentEpoch").getInt(activity))
                    assertNull(state(activity, "remoteMessagesCursor"))
                    assertNull(field("remoteReadBaselineGeneration").get(activity))
                    assertEquals(if (optimistic) messages else emptyList<RemoteMessageItem>(), state(activity, "remoteMessages"))
                }
                // Avoid publishing fixture state to the real AppContent effects.
                set(activity, "selectedSession", null)
                set(activity, "remotePendingSend", null)
                set(activity, "remoteCommandBusy", false)
                set(activity, "remoteDetailDraft", "")
                set(activity, "remoteMessages", emptyList<RemoteMessageItem>())
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
