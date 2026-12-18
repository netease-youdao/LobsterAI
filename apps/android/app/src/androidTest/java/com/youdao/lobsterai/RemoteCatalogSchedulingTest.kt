package com.youdao.lobsterai

import android.content.Intent
import android.os.Handler
import androidx.compose.runtime.MutableState
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

/** Exercises the real coalescer with an occupied read slot; no synthetic command is submitted. */
class RemoteCatalogSchedulingTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(a: MainActivity, name: String) = (field("$name\$delegate").get(a) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun set(a: MainActivity, name: String, value: Any?) {
        (field("$name\$delegate").get(a) as MutableState<Any?>).value = value
    }
    private fun schedule(a: MainActivity, devices: Boolean = false) = MainActivity::class.java.getDeclaredMethod(
        "scheduleRemoteRealtimeRefresh", Boolean::class.javaPrimitiveType, Boolean::class.javaPrimitiveType,
        Boolean::class.javaPrimitiveType, Boolean::class.javaPrimitiveType).apply { isAccessible = true }
        .invoke(a, devices, false, false, false)
    private fun pending(a: MainActivity) = field("remoteRefreshRunnable").get(a) as Runnable
    private fun fixture(action: (MainActivity) -> Unit) {
        val a = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            inst.runOnMainSync {
                val handler = field("remoteRefreshHandler").get(a) as Handler
                (field("remoteRefreshRunnable").get(a) as? Runnable)?.let(handler::removeCallbacks)
                field("remoteRefreshRunnable").set(a, null)
                for (name in listOf("remoteRefreshDevicesPending", "remoteRefreshSessionsPending", "remoteRefreshDetailPending", "remoteRefreshMetadataPending")) field(name).setBoolean(a, false)
                set(a, "remoteHomeLoading", true)
                set(a, "user", LoginUser("refresh-fixture", null, null, null))
                set(a, "remoteSessionsLoaded", true)
                set(a, "remoteHistoryCatalogDirty", false)
                set(a, "remoteSessionDeviceFilterId", "d")
                set(a, "remoteSessionAgentFilterId", "a")
                set(a, "remoteSessions", listOf(RemoteSessionSummary("s", "d", "desktop", "task", "", "", null, agentId = "a")))
                val screen = state(a, "screen") as Enum<*>
                set(a, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "HOME" })
                action(a)
            }
        } finally { inst.runOnMainSync { a.finish() } }
    }
    @Test fun hiddenHistoryKeepsItsRowsAndMarksChangedCatalogForReentry() = fixture { a ->
        val plan = RemoteCatalogRefreshPlan.hint("d", "sessions", "s")
        field("remoteCatalogPlan").set(a, plan)
        schedule(a)
        val task = pending(a)
        (field("remoteRefreshHandler").get(a) as Handler).removeCallbacks(task)
        task.run()
        assertEquals(true, state(a, "remoteHistoryCatalogDirty"))
        assertEquals(true, state(a, "remoteSessionsLoaded"))
        assertEquals(1, (state(a, "remoteSessions") as List<*>).size)
        assertEquals(plan, field("remoteCatalogPlan").get(a))
    }
    @Test fun changesOnAnotherComputerDoNotInvalidateFilteredHistory() = fixture { a ->
        field("remoteCatalogPlan").set(a, RemoteCatalogRefreshPlan.hint("other", "sessions", "s"))
        schedule(a)
        val task = pending(a)
        (field("remoteRefreshHandler").get(a) as Handler).removeCallbacks(task)
        task.run()
        assertEquals(false, state(a, "remoteHistoryCatalogDirty"))
    }
    @Test fun urgentDeviceChangePromotesPendingTimerWithoutDroppingSessionHints() = fixture { a ->
        val plan = RemoteCatalogRefreshPlan.hint("d", "sessions", "s")
        field("remoteCatalogPlan").set(a, plan)
        schedule(a)
        val background = pending(a)
        assertFalse(field("remoteRefreshPrompt").getBoolean(a))
        schedule(a, devices = true)
        assertNotSame(background, pending(a))
        assertTrue(field("remoteRefreshPrompt").getBoolean(a))
        assertEquals(plan, field("remoteCatalogPlan").get(a))
    }
}
