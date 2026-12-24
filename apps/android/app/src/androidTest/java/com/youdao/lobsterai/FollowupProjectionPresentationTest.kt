package com.youdao.lobsterai

import android.content.Intent
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Real conversation renderer and reconciliation, with reserved local identities and no desktop submission. */
@RunWith(AndroidJUnit4::class)
class FollowupProjectionPresentationTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun oldReplyUpdatesAndOutOfOrderProjectionKeepQuestionVisible() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        instrumentation.waitForIdleSync()
        val store = field("languageStore").get(activity) as AppLanguageStore
        var originalLanguage: AppLanguagePreference? = null
        val session = RemoteSessionSummary("pending:followup-fixture", "device", "Computer", "天气测试", "", "",
            "running", "weather-run")
        val old = message("weather", "2", "assistant", "weather-run", "已收到天气回复")
        val question = "实时aqi是什么"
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
                field("profileOwnerId").set(activity, "followup-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("followup-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", true)
                set(activity, "remoteControlStateStale", false)
                set(activity, "remoteMessagesError", null)
                set(activity, "selectedSession", session)
                set(activity, "remoteMessages", listOf(old))
                set(activity, "remoteOptimisticContinuation", RemoteOptimisticContinuation(session.id,
                    question, emptySet(), emptySet(), setOf(old.id), "weather-run", "2", "send", "aqi-run"))
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            var rendered = awaitText(question)
            assertTrue(rendered, rendered.contains(question))
            assertFalse(rendered, rendered.contains("正在生成"))
            instrumentation.runOnMainSync { set(activity, "remoteMessages", listOf(old.copy(revision = "9"))) }
            rendered = awaitText(question)
            assertTrue(rendered, rendered.contains(question))
            instrumentation.runOnMainSync { assertNotNull(state(activity, "remoteOptimisticContinuation")) }

            val reply = message("aqi", "5", "assistant", "aqi-run", "AQI回复已到达")
            instrumentation.runOnMainSync {
                set(activity, "selectedSession", session.copy(runId = "aqi-run", runStatus = "succeeded"))
                set(activity, "remoteMessages", listOf(old, reply))
            }
            rendered = awaitText("AQI回复已到达")
            assertTrue(rendered, rendered.contains(question))
            instrumentation.runOnMainSync { assertNotNull(state(activity, "remoteOptimisticContinuation")) }

            val user = message("question", "4", "user", "aqi-run", question).copy(commandId = "send")
            instrumentation.runOnMainSync { set(activity, "remoteMessages", listOf(old, user, reply)) }
            val deadline = android.os.SystemClock.uptimeMillis() + 5_000
            var retired = false
            do {
                instrumentation.waitForIdleSync()
                instrumentation.runOnMainSync { retired = state(activity, "remoteOptimisticContinuation") == null }
                if (!retired) android.os.SystemClock.sleep(100)
            } while (!retired && android.os.SystemClock.uptimeMillis() < deadline)
            assertTrue("Projected user must replace the local question", retired)
            rendered = awaitText(question)
            assertEquals(rendered, 1, Regex(question).findAll(rendered).count())
            assertFalse(rendered, rendered.contains("正在生成"))
        } finally {
            instrumentation.runOnMainSync { originalLanguage?.let(store::select); activity.finish() }
        }
    }
    private fun message(id: String, ordinal: String, role: String, run: String, text: String) =
        RemoteMessageItem(id, ordinal, "1", role, text, false,
            listOf(RemoteContentBlock("text", text, null, "block-$id")), "streaming", runId = run)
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
    private fun texts(node: android.view.accessibility.AccessibilityNodeInfo?): List<String> =
        if (node == null) emptyList() else listOfNotNull(node.text?.toString()) +
            (0 until node.childCount).flatMap { texts(node.getChild(it)) }
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
