package com.youdao.lobsterai

import android.content.Intent
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ActivityInterruptionPresentationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun offlineStreamingRetainsContentPausesActivityAndResumesOnRecovery() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        instrumentation.waitForIdleSync()
        var originalLanguage: AppLanguagePreference? = null
        val store = field("languageStore").get(activity) as AppLanguageStore
        try {
            instrumentation.runOnMainSync {
                originalLanguage = store.preference
                store.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE)
                        as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity)
                        as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "render-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("render-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", false)
                set(activity, "selectedSession", RemoteSessionSummary("pending:render-fixture", "device", "Computer",
                    "Task", "", "", "running", "run"))
                set(activity, "remoteMessages", listOf(RemoteMessageItem("message", "1", "1", "assistant", "",
                    false, listOf(RemoteContentBlock("text", "已保存的回复内容", null, "block")),
                    "streaming", runId = "run")))
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first {
                    (it as Enum<*>).name == "SESSION_DETAIL"
                })
            }
            android.os.SystemClock.sleep(800)
            instrumentation.waitForIdleSync()
            val offline = awaitText("连接中断，任务状态暂未更新。")
            assertTrue(offline, offline.contains("连接中断，任务状态暂未更新。"))
            assertTrue(offline, offline.contains("已保存的回复内容"))
            assertFalse(offline, offline.contains("正在回复") || offline.contains("思考中"))
            instrumentation.runOnMainSync {
                set(activity, "networkAvailable", true)
                set(activity, "remoteControlStateStale", false)
                set(activity, "remoteMessagesError", null)
            }
            android.os.SystemClock.sleep(500)
            instrumentation.waitForIdleSync()
            val recovered = awaitText("正在回复")
            assertTrue(recovered, recovered.contains("已保存的回复内容"))
            assertTrue(recovered, recovered.contains("正在回复"))
            assertFalse(recovered, recovered.contains("连接中断，任务状态暂未更新。"))
            instrumentation.runOnMainSync { set(activity, "remoteMessagesError", "fixture read failure") }
            android.os.SystemClock.sleep(400)
            instrumentation.waitForIdleSync()
            val transient = awaitText("正在回复")
            assertTrue(transient, transient.contains("已保存的回复内容"))
            assertFalse(transient, transient.contains("消息同步中断，任务状态暂未更新。"))
            instrumentation.runOnMainSync { set(activity, "remoteMessagesError", null) }
            android.os.SystemClock.sleep(400)
            instrumentation.waitForIdleSync()
            val synced = awaitText("正在回复")
            assertTrue(synced, synced.contains("正在回复"))
            assertFalse(synced, synced.contains("消息同步中断，任务状态暂未更新。"))
            val device = RemoteDesktop("device", "Computer", null, null, "online", null,
                true, true, true, capabilities = emptySet())
            instrumentation.runOnMainSync {
                invoke(activity, "showOptimisticHomeSession", device, null, "创建阶段测试", 0)
                // A stale read error must never override a new, unacknowledged creation.
                set(activity, "remoteMessagesError", "fixture previous read failure")
            }
            val creating = awaitText("创建阶段测试")
            assertTrue(creating, creating.contains("分配一个任务或提问任何问题"))
            assertTrue(creating, creating.contains("停止当前任务"))
            assertFalse(creating, creating.contains("会话创建中，稍后即可继续发送"))
            assertFalse(creating, creating.contains("消息同步中断"))
            instrumentation.runOnMainSync {
                invoke(activity, "updateRemoteDetailDraft", "保留草稿")
                // Keep a reserved fixture identity to prevent any network reads in this UI test.
                invoke(activity, "promoteOptimisticHomeSession", "pending:acknowledged-fixture", "command-fixture", device, null, null)
            }
            val acknowledged = awaitText("保留草稿")
            assertTrue(acknowledged, acknowledged.contains("保留草稿"))
            assertTrue(acknowledged, acknowledged.contains("停止当前任务"))
            assertFalse(acknowledged, acknowledged.contains("当前任务尚未结束"))
            assertFalse(acknowledged, acknowledged.contains("会话创建中，稍后即可继续发送"))
            assertFalse(acknowledged, acknowledged.contains("消息同步中断"))
        } finally {
            instrumentation.runOnMainSync {
                originalLanguage?.let(store::select)
                activity.finish()
            }
        }
    }

    private fun awaitText(expected: String): String {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val deadline = android.os.SystemClock.uptimeMillis() + 5_000
        var rendered: String
        do {
            instrumentation.waitForIdleSync()
            rendered = texts(instrumentation.uiAutomation.rootInActiveWindow).joinToString(" ")
            if (rendered.contains(expected)) return rendered
            android.os.SystemClock.sleep(100)
        } while (android.os.SystemClock.uptimeMillis() < deadline)
        return rendered
    }

    private fun texts(node: android.view.accessibility.AccessibilityNodeInfo?): List<String> {
        if (node == null) return emptyList()
        return listOfNotNull(node.text?.toString(), node.contentDescription?.toString()) + (0 until node.childCount).flatMap { texts(node.getChild(it)) }
    }
    private fun invoke(activity: MainActivity, name: String, vararg args: Any?) {
        MainActivity::class.java.declaredMethods.single { it.name == name }.apply { isAccessible = true }
            .invoke(activity, *args)
    }
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
