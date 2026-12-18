package com.youdao.lobsterai

import android.app.NotificationManager
import android.content.Intent
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises the real OS foreground-service budget without entering the network handoff. */
@RunWith(AndroidJUnit4::class)
class RemoteBackgroundSyncServiceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun noWorkDoesNotStartAndForegroundReturnReleasesReservation() {
        withActivity { activity ->
            val inst = InstrumentationRegistry.getInstrumentation()
            val client = fixture(active = false)
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            SystemClock.sleep(150)
            assertFalse(notified())
            client.backgroundActivity.preparing(true)
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            inst.runOnMainSync {
                val companion = RemoteBackgroundSyncService::class.java
                val serviceField = companion.getDeclaredField("activeService").apply { isAccessible = true }
                val service = serviceField.get(null)!!
                RemoteBackgroundSyncService.cancel(activity)
                val request = companion.getDeclaredField("request").apply { isAccessible = true }
                assertNull("Foreground return releases ownership synchronously", request.get(service))
            }
            waitFor(3000) { !notified() }
            assertTrue("Releasing a lease never cancels the user's task", client.backgroundActivity.hasWork.value)
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            inst.runOnMainSync {
                client.backgroundActivity.preparing(false)
                RemoteBackgroundSyncService.enterBackground()
            }
            waitFor(3000) { !notified() }
        }
    }
    @Test fun staleRefreshCannotStopReplacementReservation() {
        withActivity { activity ->
            val inst = InstrumentationRegistry.getInstrumentation()
            val client = fixture(active = true)
            val serviceType = RemoteBackgroundSyncService::class.java
            val active = serviceType.getDeclaredField("activeService").apply { isAccessible = true }
            val request = serviceType.getDeclaredField("request").apply { isAccessible = true }
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            var oldRequest: Any? = null
            inst.runOnMainSync {
                oldRequest = request.get(active.get(null))
                RemoteBackgroundSyncService.cancel(activity)
            }
            waitFor(3000) { !notified() }
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            inst.runOnMainSync {
                serviceType.getDeclaredMethod("refresh", oldRequest!!.javaClass).apply { isAccessible = true }
                    .invoke(active.get(null), oldRequest)
            }
            SystemClock.sleep(200)
            assertTrue("An old connection callback cannot end the new lease", notified())
        }
    }
    @Test fun stoppedActivityStillObservesPreparationEndAndClientRemoval() {
        withActivity { activity ->
            val inst = InstrumentationRegistry.getInstrumentation()
            val client = RemoteDevicesClient(inst.targetContext) // Not authenticated: no network.
            fun set(name: String, value: Any?) {
                val field = MainActivity::class.java.getDeclaredField(name + "\$delegate").apply { isAccessible = true }
                @Suppress("UNCHECKED_CAST")
                val state = field.get(activity) as androidx.compose.runtime.MutableState<Any?>
                state.value = value
            }
            // Let the signed-out screen's initial cleanup finish before injecting local state.
            inst.runOnMainSync { set("showLaunchScreen", false) }
            inst.waitForIdleSync()
            SystemClock.sleep(150)
            inst.runOnMainSync {
                set("remoteClient", client)
                set("remoteHomeSubmitting", true)
            }
            waitFor(3000) { client.backgroundActivity.hasWork.value }
            inst.runOnMainSync { activity.moveTaskToBack(true) }
            SystemClock.sleep(300)
            inst.runOnMainSync { set("remoteHomeSubmitting", false) }
            waitFor(3000) { !client.backgroundActivity.hasWork.value }
            inst.runOnMainSync { RemoteUnreadNotifications.update(activity, 2) }
            val manager = activity.getSystemService(NotificationManager::class.java)
            waitFor(3000) { manager.activeNotifications.any { it.id == RemoteUnreadNotifications.UNREAD_ID } }
            inst.runOnMainSync { set("remoteClient", null) }
            waitFor(3000) { manager.activeNotifications.none { it.id == RemoteUnreadNotifications.UNREAD_ID } }
        }
    }
    @Test fun newWorkDuringReadStoreDrainPreventsPrematureStop() {
        withActivity { activity ->
            val inst = InstrumentationRegistry.getInstrumentation()
            val client = fixture(active = true)
            val entered = java.util.concurrent.CountDownLatch(1)
            val unblock = java.util.concurrent.CountDownLatch(1)
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            client.sessionReads.afterPending {
                entered.countDown()
                unblock.await(5, java.util.concurrent.TimeUnit.SECONDS)
            }
            try {
                assertTrue(entered.await(3, java.util.concurrent.TimeUnit.SECONDS))
                inst.runOnMainSync {
                    client.backgroundActivity.preparing(false)
                    RemoteBackgroundSyncService.enterBackground()
                }
                inst.waitForIdleSync()
                inst.runOnMainSync { client.backgroundActivity.preparing(true) }
                unblock.countDown()
                SystemClock.sleep(300)
                assertTrue("New work must survive the old completion callback", notified())
                inst.runOnMainSync { client.backgroundActivity.preparing(false) }
                waitFor(4000) { !notified() }
            } finally { unblock.countDown() }
        }
    }
    @Test fun repeatedBeginCannotRenewThirtySecondReservation() {
        withActivity { activity ->
            val inst = InstrumentationRegistry.getInstrumentation()
            val client = fixture(active = true)
            val began = SystemClock.elapsedRealtime()
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(3000) { notified() }
            SystemClock.sleep(1500)
            inst.runOnMainSync { RemoteBackgroundSyncService.begin(activity, client) }
            waitFor(32000) { !notified() }
            val elapsed = SystemClock.elapsedRealtime() - began
            assertTrue("Must not finish before budget expires: $elapsed", elapsed >= 29000)
            assertTrue("Repeated calls must not extend budget: $elapsed", elapsed < 31500)
            assertTrue(client.backgroundActivity.hasWork.value)
        }
    }
    private fun fixture(active: Boolean): RemoteDevicesClient {
        val client = RemoteDevicesClient(InstrumentationRegistry.getInstrumentation().targetContext)
        // Readiness fixture only. Handoff is only triggered with no work: no HTTP/WS traffic.
        for (field in listOf("accessToken", "deviceCredential")) RemoteDevicesClient::class.java
            .getDeclaredField(field).apply { isAccessible = true }.set(client, "local-test-only")
        client.backgroundActivity.preparing(active)
        return client
    }
    private fun notified(): Boolean = InstrumentationRegistry.getInstrumentation().targetContext
        .getSystemService(NotificationManager::class.java).activeNotifications.any { it.id == RemoteUnreadNotifications.SYNC_ID }
    private fun waitFor(timeout: Long, predicate: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + timeout
        while (!predicate() && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(25)
        assertTrue(predicate())
    }
    private fun withActivity(block: (MainActivity) -> Unit) {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try { inst.waitForIdleSync(); block(activity) }
        finally { inst.runOnMainSync { RemoteBackgroundSyncService.cancel(activity); activity.finish() }; inst.waitForIdleSync() }
    }
}
