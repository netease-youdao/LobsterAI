package com.youdao.lobsterai

import android.content.Intent
import androidx.activity.compose.setContent
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercise the production navigation/identity transitions without sending a task to a desktop. */
@RunWith(AndroidJUnit4::class)
class HomeSubmissionLifecycleTest {
    @Test fun returningFromPendingDetailKeepsSubmissionAndDraft() = withActivity { activity ->
        createPending(activity)
        setState(activity, "draft", "retained draft")
        setState(activity, "remoteHomeSubmitting", true)
        val generation = field("remoteHomeSubmissionGeneration").getInt(activity)
        invoke(activity, "leaveRemoteSessionDetail")
        assertEquals(generation, field("remoteHomeSubmissionGeneration").getInt(activity))
        assertEquals("retained draft", state(activity, "draft"))
        assertEquals(true, state(activity, "remoteHomeSubmitting"))
        assertNotNull(state(activity, "remoteOptimisticCreate"))
        assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
    }

    @Test fun pendingIdentityDoesNotStartReadOrInvalidateBaseline() = withActivity { activity ->
        createPending(activity)
        setState(activity, "remoteMessagesError", null)
        setState(activity, "remoteMessagesCursor", "existing-cursor")
        val generation = field("remoteMessageGeneration").getInt(activity)
        invoke(activity, "fetchRemoteMessages", false)
        invoke(activity, "rebuildRemoteReadBaseline")
        invoke(activity, "refreshRemoteMessages")
        assertNull(state(activity, "remoteMessagesError"))
        assertEquals(false, state(activity, "remoteMessagesLoading"))
        assertEquals("existing-cursor", state(activity, "remoteMessagesCursor"))
        assertEquals(generation, field("remoteMessageGeneration").getInt(activity))
    }

    @Test fun acknowledgementAfterLeavingAddsOnlyRealSessionToList() = withActivity { activity ->
        createPending(activity)
        invoke(activity, "leaveRemoteSessionDetail")
        invoke(activity, "promoteOptimisticHomeSession", "server-session", "command-id", device(), null, null)
        val sessions = state(activity, "remoteSessions") as List<*>
        assertTrue(sessions.any { (it as RemoteSessionSummary).id == "server-session" })
        assertFalse(sessions.any { (it as RemoteSessionSummary).id.startsWith("pending:") })
        assertNull(state(activity, "selectedSession"))
        assertNull(state(activity, "remoteOptimisticCreate"))
        assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
    }

    @Test fun catalogueRefreshDoesNotInvalidateCreateButCancellationAndAccountChangeDo() = withActivity { activity ->
        setState(activity, "user", LoginUser("owner", null, null, null))
        val generation = field("remoteHomeSubmissionGeneration").getInt(activity)
        field("remoteGeneration").setInt(activity, field("remoteGeneration").getInt(activity) + 1)
        assertEquals(true, invoke(activity, "isCurrentHomeSubmission", generation, "owner"))
        field("remoteHomeSubmissionGeneration").setInt(activity, generation + 1)
        assertEquals(false, invoke(activity, "isCurrentHomeSubmission", generation, "owner"))
        assertEquals(true, invoke(activity, "isCurrentHomeSubmission", generation + 1, "owner"))
        setState(activity, "user", LoginUser("other-owner", null, null, null))
        assertEquals(false, invoke(activity, "isCurrentHomeSubmission", generation + 1, "owner"))
    }

    private fun createPending(activity: MainActivity) {
        invoke(activity, "showOptimisticHomeSession", device(), null, "test text", 0)
    }

    private fun device() = RemoteDesktop("device", "Computer", null, null, "online", null,
        true, true, true, capabilities = emptySet())

    private fun withActivity(test: (MainActivity) -> Unit) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(
            Intent(instrumentation.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ) as MainActivity
        instrumentation.waitForIdleSync()
        try {
            instrumentation.runOnMainSync {
                // Cancel page effects; this fixture tests production state transitions independently.
                activity.setContent { }
            }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync { test(activity) }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    @Suppress("UNCHECKED_CAST")
    private fun setState(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    private fun invoke(activity: MainActivity, name: String, vararg args: Any?): Any? {
        return MainActivity::class.java.declaredMethods.single { it.name == name }.apply { isAccessible = true }
            .invoke(activity, *args)
    }
}
