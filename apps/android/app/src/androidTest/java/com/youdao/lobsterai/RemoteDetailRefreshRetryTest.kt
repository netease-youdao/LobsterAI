package com.youdao.lobsterai

import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Production Activity/Handler wiring with local identities; never submits a desktop command. */
@RunWith(AndroidJUnit4::class)
class RemoteDetailRefreshRetryTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun retrySurvivesHistoryLoadingCoalescesHintsAndExpiresOnSessionChange() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        instrumentation.waitForIdleSync()
        val client = RemoteDevicesClient(instrumentation.targetContext)
        val session = RemoteSessionSummary("recovery-fixture", "device", "Computer", "恢复测试", "", "", "running")
        val gate = field("snapshotRetry").get(activity) as RemoteSnapshotRetryCoordinator
        val key = RemoteSnapshotRetryCoordinator.Key("recovery-fixture", session.id,
            field("remoteDetailEpoch").getInt(activity), client.connectionEpoch)
        val schedule = MainActivity::class.java.getDeclaredMethod("scheduleRemoteSnapshotRetry",
            RemoteDevicesClient::class.java, RemoteSnapshotRetryCoordinator.Key::class.java,
            Int::class.javaObjectType, Boolean::class.javaPrimitiveType).apply { isAccessible = true }
        val fetch = MainActivity::class.java.getDeclaredMethod("fetchRemoteMessages",
            Boolean::class.javaPrimitiveType).apply { isAccessible = true }
        try {
            instrumentation.runOnMainSync {
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, key.ownerId)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "remoteSessions", listOf(session))
                set(activity, "remoteSessionsLoaded", true)
                set(activity, "user", LoginUser(key.ownerId, null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "selectedSession", session)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "remoteClient", client)
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
                schedule.invoke(activity, client, key, 500, false)
                assertTrue(gate.isWaiting(key))
            }
            // A history read owns the slot when the first deadline fires.
            SystemClock.sleep(750)
            instrumentation.runOnMainSync {
                assertTrue("History must not consume the retry", gate.isWaiting(key))
                val generation = field("remoteMessageGeneration").getInt(activity)
                set(activity, "remoteMessagesLoading", false)
                repeat(20) { fetch.invoke(activity, true) }
                assertEquals("Hints must respect the pending read deadline", generation,
                    field("remoteMessageGeneration").getInt(activity))
                assertFalse(state(activity, "remoteMessagesLoading") as Boolean)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "selectedSession", session.copy(id = "other-fixture"))
            }
            SystemClock.sleep(750)
            instrumentation.runOnMainSync {
                assertFalse("A callback for the previous detail must expire", gate.isWaiting(key))
                schedule.invoke(activity, client, key, 500, false)
                assertFalse("A stale key must not start a new wait", gate.isWaiting(key))
                val current = key.copy(sessionId = "other-fixture")
                schedule.invoke(activity, client, current, 5_000, false)
                assertTrue(gate.isWaiting(current))
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "HOME" })
                assertFalse("Leaving detail must cancel the wait", gate.isWaiting(current))
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    @Test fun recoveryReasonsCannotSubmitCommandsOrDiscardDraftsAtActivityEntrypoints() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        instrumentation.waitForIdleSync()
        val owner = "entrypoint-${java.util.UUID.randomUUID()}"
        val store = RemoteCommandStore(instrumentation.targetContext)
        val client = RemoteDevicesClient(instrumentation.targetContext)
        val capabilities = RemoteControlCapabilities(true, 16384)
        RemoteDevicesClient::class.java.getDeclaredField("controlCapabilities").apply { isAccessible = true }
            .set(client, capabilities)
        client.updateServerClock(java.time.Instant.now().toString())
        val device = RemoteDesktop("device", "Computer", null, null, "online", null, true, true, true,
            hasControlAccess = true, protocolVersion = 1, capabilities = setOf("session.continue", "run.cancel"))
        val incomplete = RemoteSessionSummary("entrypoint-session", device.id, device.name, "恢复测试", "", "", null,
            localStatus = "completed", controlVersion = "7", runPresence = RemoteRunPresence.EXPLICIT_NULL)
        val unconfirmed = RemotePendingSend("old-command", incomplete.id, "old text", "{}", status = "applied", statusVersion = "2")
        assertNotNull(RemoteSendPolicy.unavailableReason(incomplete, device, capabilities, unconfirmed))
        // Exercise each stale guard independently after the previous turn and receipt agree.
        val session = incomplete.copy(runId = "previous", runStatus = "succeeded",
            runStatusVersion = "8", runPresence = RemoteRunPresence.PRESENT)
        val pending = unconfirmed.copy(runId = session.runId)
        val send = MainActivity::class.java.getDeclaredMethod("sendRemoteCurrentMessage").apply { isAccessible = true }
        val stop = MainActivity::class.java.getDeclaredMethod("cancelRemoteCurrentRun").apply { isAccessible = true }
        try {
            store.saveDraft(owner, session.id, "keep draft")
            store.savePending(owner, pending)
            instrumentation.runOnMainSync {
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, owner)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "user", LoginUser(owner, null, null, null))
                set(activity, "remoteClient", client)
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 1))
                set(activity, "networkAvailable", true)
                set(activity, "remoteCommandStoreBlocked", false)
                set(activity, "remoteCommandBusy", false)
                set(activity, "remoteDetailDraft", "keep draft")
                set(activity, "remotePendingSend", pending)
                assertNull(RemoteSendPolicy.unavailableReason(session, device, capabilities, pending))
                assertTrue(client.hasServerClock)
                val generation = field("remoteCommandGeneration").getInt(activity)
                val stops = field("remoteStopRequests").get(activity) as Map<*, *>
                val originalStops = stops.toMap()
                for (reason in RemoteDetailReadWait.entries) {
                    set(activity, "remoteProjectionWaitReason", reason)
                    set(activity, "remoteProjectionWaitingSessionId", session.id)
                    // Exercise each independent stale-data guard with the other two cleared.
                    for (guard in 0..2) {
                        set(activity, "remoteDetailStaleSessionId", session.id.takeIf { guard == 0 })
                        field("remoteReadBaselineGeneration").set(activity,
                            client.readRouteGeneration.takeIf { guard != 1 })
                        set(activity, "remoteControlStateStale", guard == 2)
                        set(activity, "selectedSession", session)
                        send.invoke(activity)
                        val running = session.copy(runId = "real-run", runStatus = "running",
                            runStatusVersion = "9", runPresence = RemoteRunPresence.PRESENT)
                        assertTrue(RemoteCancellationPolicy.canRequestStop(running.runStatus!!))
                        set(activity, "selectedSession", running)
                        stop.invoke(activity)
                        assertEquals("keep draft", state(activity, "remoteDetailDraft"))
                        assertEquals(pending, state(activity, "remotePendingSend"))
                        assertFalse(state(activity, "remoteCommandBusy") as Boolean)
                        assertEquals(generation, field("remoteCommandGeneration").getInt(activity))
                        assertEquals(originalStops, stops.toMap())
                    }
                }
            }
            assertEquals("keep draft", store.loadDraft(owner, session.id))
            assertEquals(pending, store.loadPending(owner, session.id))
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            store.clearOwner(owner)
        }
    }

    @Test fun completedDetailStaysIdleAndPollingRestartsForANewRun() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val session = RemoteSessionSummary("settled-fixture", "d", "Computer", "历史对话", "", "", "succeeded")
        val client = RemoteDevicesClient(inst.targetContext)
        fun fetchCount(): Int {
            var count = 0
            inst.runOnMainSync { count = field("remoteMessageGeneration").getInt(activity) }
            return count
        }
        try {
            inst.runOnMainSync {
                field("profileOwnerId").set(activity, session.id)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser(session.id, null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "remoteClient", client)
                set(activity, "networkAvailable", true)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "selectedSession", session)
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            inst.waitForIdleSync()
            SystemClock.sleep(500)
            inst.runOnMainSync {
                set(activity, "remoteMessagesLoading", false)
                set(activity, "remoteMessagesError", null)
            }
            val idleCount = fetchCount()
            SystemClock.sleep(7_000)
            assertEquals(idleCount, fetchCount())
            inst.runOnMainSync {
                set(activity, "remotePartialReadSessionId", session.id)
                set(activity, "selectedSession", session.copy(runId = "next", runStatus = "running"))
            }
            SystemClock.sleep(7_000)
            val activeCount = fetchCount()
            assertTrue("New run must schedule a detail read", activeCount > idleCount)
            inst.runOnMainSync {
                // Publish a completed, current snapshot after the fixture client's unauthenticated read.
                assertEquals("A failed read must not enable sharing a partial reply",
                    session.id, state(activity, "remotePartialReadSessionId"))
                set(activity, "remotePartialReadSessionId", null)
                set(activity, "remoteDetailStaleSessionId", null)
                // A succeeded run with no matching reply must still request a terminal snapshot.
                val completed = session.copy(runId = "next", runStatus = "succeeded")
                assertTrue(RemoteDetailRefreshPolicy.needsFinalReply(completed, emptyList()))
                val replies = listOf(RemoteMessageItem("final", "2", "1", "assistant", "Done", false,
                    status = "complete", runId = "next"))
                assertFalse(RemoteDetailRefreshPolicy.needsFinalReply(completed, replies))
                set(activity, "remoteMessages", replies)
                set(activity, "selectedSession", completed)
                set(activity, "remoteMessagesError", null)
            }
            SystemClock.sleep(7_000)
            assertEquals(activeCount, fetchCount())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
