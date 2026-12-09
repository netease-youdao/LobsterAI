package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real AppContent read effect, using local fixtures without credentials or server calls. */
@RunWith(AndroidJUnit4::class)
class RemoteSessionReadLifecycleTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun foregroundWindowFocusAndCompleteContentAreRequiredBeforeAcknowledging() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val client = RemoteDevicesClient(inst.targetContext)
        val scope = "read-lifecycle-${UUID.randomUUID()}"
        val session = RemoteSessionSummary("pending:$scope", "fixture", "Computer", "Read lifecycle", "", "", "succeeded", runId = "r",
            runFinishedAt = "2026-10-27T00:01:00Z", runStatusVersion = "2", controlVersion = "2", latestSeq = "10")
        val response = RemoteMessageItem("answer", "2", "1", "assistant", "Complete local response", false,
            status = "complete", contentState = "complete", runId = "r")
        RemoteDevicesClient::class.java.getDeclaredField("cacheScope").apply { isAccessible = true }.set(client, scope)
        client.sessionReads.configure(scope)
        client.sessionReads.observe(scope, listOf(session), "2026-10-27T00:00:00Z")
        fun waitForRead(read: Boolean) {
            val deadline = SystemClock.uptimeMillis() + 4000
            while ((session.id !in client.sessionReads.unreadIDs.value) != read && SystemClock.uptimeMillis() < deadline) {
                inst.waitForIdleSync(); SystemClock.sleep(50)
            }
            assertEquals(read, session.id !in client.sessionReads.unreadIDs.value)
        }
        val notificationPrefs = inst.targetContext.getSharedPreferences("task_notifications", android.content.Context.MODE_PRIVATE)
        val notificationKey = "permission_requested"
        val previousRequest = if (notificationPrefs.contains(notificationKey)) notificationPrefs.getBoolean(notificationKey, false) else null
        try {
            // This test controls the window lifecycle. A first-run notification prompt would
            // open a real system Activity when the first unread completion arrives.
            notificationPrefs.edit().putBoolean(notificationKey, true).commit()
            waitForRead(false)
            inst.runOnMainSync {
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, scope)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "remoteSessions", listOf(session))
                set(activity, "remoteSessionsLoaded", true)
                set(activity, "user", LoginUser(scope, null, null, null))
                set(activity, "remoteClient", client)
                set(activity, "showLaunchScreen", false)
                set(activity, "selectedSession", session)
                set(activity, "remoteMessages", listOf(response))
                set(activity, "remoteMessagesLoading", false)
                set(activity, "remoteControlStateStale", false)
                field("remoteReadBaselineGeneration").set(activity, client.readRouteGeneration)
                set(activity, "displayedReadSeq", "10")
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
                inst.callActivityOnPause(activity)
            }
            inst.waitForIdleSync(); SystemClock.sleep(300)
            assertTrue("Background completion remains unread", session.id in client.sessionReads.unreadIDs.value)
            inst.runOnMainSync {
                activity.onWindowFocusChanged(false)
                inst.callActivityOnResume(activity)
            }
            inst.waitForIdleSync(); SystemClock.sleep(200)
            assertTrue("A covered window is not viewed", session.id in client.sessionReads.unreadIDs.value)
            inst.runOnMainSync {
                set(activity, "remotePartialReadSessionId", session.id)
                activity.onWindowFocusChanged(true)
            }
            inst.waitForIdleSync(); SystemClock.sleep(200)
            assertTrue("Partial snapshots are not viewed", session.id in client.sessionReads.unreadIDs.value)
            inst.runOnMainSync {
                set(activity, "remotePartialReadSessionId", null)
                set(activity, "remoteMessages", listOf(response.copy(status = "streaming")))
            }
            inst.waitForIdleSync(); SystemClock.sleep(200)
            assertTrue("Streaming text is not a completed result", session.id in client.sessionReads.unreadIDs.value)
            inst.runOnMainSync {
                // A fully rendered cached answer remains readable while command/network state is stale.
                set(activity, "remoteControlStateStale", true)
                set(activity, "remoteMessagesError", "Offline fixture")
                set(activity, "remoteMessages", listOf(response))
            }
            waitForRead(true)
        } finally {
            client.sessionReads.forget(scope)
            inst.runOnMainSync { activity.finish() }
            notificationPrefs.edit().apply {
                if (previousRequest == null) remove(notificationKey) else putBoolean(notificationKey, previousRequest)
            }.commit()
        }
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
