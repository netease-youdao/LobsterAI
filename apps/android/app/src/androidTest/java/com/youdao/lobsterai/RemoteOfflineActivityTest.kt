package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises production conversation rendering without submitting any desktop command. */
@RunWith(AndroidJUnit4::class)
class RemoteOfflineActivityTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun offlineStopsThinkingAndReconnectRestoresTheSameRun() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        instrumentation.waitForIdleSync()
        val language = field("languageStore").get(activity) as AppLanguageStore
        val originalLanguage = language.preference
        val session = RemoteSessionSummary("pending:offline-fixture", "device", "Computer", "离线展示测试",
            "", "", "running", "same-run")
        val device = RemoteDesktop("device", "Computer", null, null, "online", null,
            true, true, true, capabilities = emptySet())
        try {
            instrumentation.runOnMainSync {
                language.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "offline-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("offline-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "remoteClient", null)
                set(activity, "networkAvailable", true)
                set(activity, "selectedSession", session)
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 1))
                set(activity, "remoteMessages", listOf(RemoteMessageItem("reply", "1", "1", "assistant", "", false,
                    listOf(RemoteContentBlock("thinking", "处理中", null, "thinking")), "streaming", runId = "same-run")))
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            await { containsText("正在思考") }
            for (reason in listOf(RemoteDetailReadWait.DISPLAY_REPAIR, RemoteDetailReadWait.VERIFYING_STATE)) {
                instrumentation.runOnMainSync {
                    set(activity, "remoteProjectionWaitReason", reason)
                    set(activity, "remoteProjectionWaitingSessionId", session.id)
                }
                await { !containsText("正在思考") && !containsText("任务状态暂未更新") }
                instrumentation.runOnMainSync { set(activity, "remoteProjectionWaitingSessionId", null) }
                await { containsText("正在思考") }
            }
            instrumentation.runOnMainSync {
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device.copy(connectionStatus = "offline")), 0))
            }
            await { containsText("电脑离线") && !containsText("正在思考") && !containsText("正在处理") }
            instrumentation.runOnMainSync {
                assertEquals(session, state(activity, "selectedSession"))
                assertNull(state(activity, "remotePendingSend"))
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 1))
            }
            await { containsText("正在思考") && !containsText("电脑离线") }
            instrumentation.runOnMainSync {
                assertEquals(session, state(activity, "selectedSession"))
                set(activity, "selectedSession", session.copy(runStatus = "cancelled"))
            }
            await { !containsText("正在思考") && !containsText("正在处理") }
        } finally {
            instrumentation.runOnMainSync { language.select(originalLanguage); activity.finish() }
        }
    }

    private fun containsText(text: String): Boolean {
        fun contains(node: AccessibilityNodeInfo?): Boolean {
            if (node == null) return false
            if (node.text?.contains(text) == true || node.contentDescription?.contains(text) == true) return true
            return (0 until node.childCount).any { contains(node.getChild(it)) }
        }
        return contains(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow)
    }

    private fun await(condition: () -> Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val deadline = SystemClock.uptimeMillis() + 5_000
        do {
            instrumentation.waitForIdleSync()
            instrumentation.uiAutomation.clearCache()
            if (condition()) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Timed out waiting for offline activity presentation")
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
