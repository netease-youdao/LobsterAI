package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Job
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercise the real Activity scheduler with local identities and an occupied read slot.
 * No authenticated HTTP requests or desktop commands are made. */
@RunWith(AndroidJUnit4::class)
class RemoteHistoryContinuationTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun main(action: () -> Unit) = inst.runOnMainSync(action)
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(a: MainActivity, name: String): Any? =
        (field(name + "\$delegate").get(a) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(a: MainActivity, name: String, value: Any?) {
        (field(name + "\$delegate").get(a) as MutableState<Any?>).value = value
    }
    private fun schedule(a: MainActivity) = MainActivity::class.java
        .getDeclaredMethod("scheduleRemoteHistoryContinuation").apply { isAccessible = true }.invoke(a)
    private fun job(a: MainActivity) = field("remoteHistoryContinuation").get(a) as Job?
    private fun pager(a: MainActivity) = field("remoteHistoryPagination").get(a) as RemoteHistoryPagination

    private fun fixture(block: (MainActivity) -> Unit) {
        val a = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            SystemClock.sleep(400)
            main {
                if (field("connectivityListening").getBoolean(a)) {
                    val manager = a.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(a)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(a, false)
                }
                field("profileOwnerId").set(a, "history-fixture")
                set(a, "profileLoading", true)
                set(a, "remoteHomeLoading", true)
                set(a, "remoteMessagesLoading", true)
                set(a, "remoteSessionsLoaded", true)
                set(a, "user", LoginUser("history-fixture", null, null, null))
                set(a, "remoteClient", RemoteDevicesClient(inst.targetContext))
                set(a, "selectedSession", RemoteSessionSummary("history-fixture", "device",
                    "Computer", "History fixture", "", "", "running"))
                set(a, "networkAvailable", true)
                set(a, "remoteMessagesCursor", "older")
                set(a, "remotePartialReadSessionId", null)
                pager(a).snapshot("older", false)
                val screen = state(a, "screen") as Enum<*>
                set(a, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            SystemClock.sleep(300)
            block(a)
        } finally { main { a.finish() } }
    }

    @Test fun continuationWaitsForSnapshotAndCoalescesWithoutConsumingTheReadSlot() = fixture { a ->
        var initialGeneration = 0
        main {
            initialGeneration = field("remoteMessageGeneration").getInt(a)
            schedule(a)
            val first = job(a)
            assertNotNull(first)
            repeat(20) { schedule(a) }
            assertSame(first, job(a))
        }
        SystemClock.sleep(450)
        main {
            assertTrue("A busy snapshot must not consume the pending history continuation", job(a)?.isActive == true)
            assertEquals(initialGeneration, field("remoteMessageGeneration").getInt(a))
            assertTrue(state(a, "remoteMessagesLoading") as Boolean)
        }
    }

    @Test fun sessionSwitchExpiresTheQueuedContinuation() = fixture { a ->
        var initialGeneration = 0
        main {
            initialGeneration = field("remoteMessageGeneration").getInt(a)
            schedule(a)
            val current = state(a, "selectedSession") as RemoteSessionSummary
            set(a, "selectedSession", current.copy(id = "another-session"))
        }
        SystemClock.sleep(450)
        main {
            assertNull(job(a))
            assertEquals(initialGeneration, field("remoteMessageGeneration").getInt(a))
        }
    }

    @Test fun partialSnapshotsOfflineAndExhaustedRetriesDoNotStartHistory() = fixture { a ->
        main {
            set(a, "remotePartialReadSessionId", "history-fixture")
            schedule(a)
            assertNull(job(a))
            set(a, "remotePartialReadSessionId", null)
            set(a, "networkAvailable", false)
            schedule(a)
            assertNull(job(a))
            set(a, "networkAvailable", true)
            repeat(4) { pager(a).failed(SystemClock.elapsedRealtime()) }
            schedule(a)
            assertNull(job(a))
        }
    }

    @Test fun snapshotHintsDoNotShortenHistoryRetryDeadline() = fixture { a ->
        main {
            pager(a).failed(SystemClock.elapsedRealtime())
            schedule(a)
        }
        SystemClock.sleep(300)
        main {
            val pending = job(a)
            repeat(20) { schedule(a) }
            assertSame(pending, job(a))
            assertTrue(pager(a).remainingDelay(SystemClock.elapsedRealtime()) > 1_000)
        }
    }
    @Test fun partialThenFullSnapshotMustFillTheGapEvenAfterEarlierHistoryWasComplete() = fixture { a ->
        val applySnapshot = MainActivity::class.java.getDeclaredMethod("applyRemoteMessageSnapshot",
            RemoteMessagePage::class.java, Boolean::class.javaPrimitiveType,
            Boolean::class.javaPrimitiveType).apply { isAccessible = true }
        fun message(n: Int) = RemoteMessageItem("m$n", "$n", "1", "assistant", "message $n", false)
        main {
            set(a, "remoteMessages", (1..50).map(::message))
            set(a, "remoteMessagesCursor", null)
            field("remoteHistoryLoaded").setBoolean(a, true)
            pager(a).snapshot(null, false)
            val recent = RemoteMessagePage((101..150).map(::message), "100")
            applySnapshot.invoke(a, recent, true, false)
            assertEquals(100, (state(a, "remoteMessages") as List<*>).size)
            applySnapshot.invoke(a, recent, false, false)
            assertEquals("The complete snapshot must repair the unobserved middle range", "100",
                state(a, "remoteMessagesCursor"))
            assertEquals("100", pager(a).cursor)
            assertFalse(field("remoteHistoryLoaded").getBoolean(a))
        }
    }
    @Test fun explicitRetryCancelsTheOldHistoryDeadline() = fixture { a ->
        main {
            pager(a).failed(SystemClock.elapsedRealtime())
            schedule(a)
            assertNotNull(job(a))
            // Keep credential restoration local and pending; inspect only the explicit retry.
            set(a, "remoteSessionsLoading", true)
            MainActivity::class.java.getDeclaredMethod("refreshRemoteMessages")
                .apply { isAccessible = true }.invoke(a)
            assertNull("Manual retry must not inherit a previous delayed job", job(a))
            assertEquals(0L, pager(a).remainingDelay(SystemClock.elapsedRealtime()))
        }
    }

    @Test fun leavingDetailCancelsTheQueuedJobSynchronously() = fixture { a ->
        main {
            schedule(a)
            val pending = job(a)!!
            val screen = state(a, "screen") as Enum<*>
            set(a, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "HOME" })
            assertTrue(pending.isCancelled)
            assertNull(job(a))
        }
    }

    @Test fun backgroundStopsHistoryAndDoesNotStartAnotherRead() = fixture { a ->
        main {
            schedule(a)
            a.moveTaskToBack(true)
        }
        val deadline = SystemClock.uptimeMillis() + 3_000
        var stopped = false
        while (!stopped && SystemClock.uptimeMillis() < deadline) {
            SystemClock.sleep(50)
            main { stopped = !a.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED) }
        }
        assertTrue("Activity must actually be backgrounded", stopped)
        main {
            assertNull(job(a))
            set(a, "remoteMessagesLoading", false)
            val before = field("remoteMessageGeneration").getInt(a)
            MainActivity::class.java.getDeclaredMethod("loadOlderRemoteMessages", Boolean::class.javaPrimitiveType)
                .apply { isAccessible = true }.invoke(a, true)
            assertEquals(before, field("remoteMessageGeneration").getInt(a))
            assertFalse(state(a, "remoteMessagesLoading") as Boolean)
        }
    }
}
