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
class RemoteSyncFailurePresentationTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun projectionWaitAndEmptyStartupFailureMatchIOS() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        instrumentation.waitForIdleSync()
        val language = field("languageStore").get(activity) as AppLanguageStore
        val originalLanguage = language.preference
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val originalTheme = appearance.theme
        val originalSystemFont = appearance.followsSystemFont
        val originalFontStep = appearance.fontStep
        fun captureVariants(name: String) {
            for ((variant, theme, fontStep) in listOf(
                Triple("light", AppThemePreference.LIGHT, 1),
                Triple("dark", AppThemePreference.DARK, 1),
                Triple("large", AppThemePreference.DARK, 4))) {
                instrumentation.runOnMainSync { appearance.selectTheme(theme); appearance.saveFont(false, fontStep) }
                SystemClock.sleep(350)
                screenshot("$name-$variant")
            }
            instrumentation.runOnMainSync { appearance.selectTheme(AppThemePreference.LIGHT); appearance.saveFont(false, 1) }
        }
        val session = RemoteSessionSummary("sync-fixture", "device", "Computer", "同步状态测试",
            "", "", null)
        val device = RemoteDesktop("device", "Computer", null, null, "online", null,
            true, true, true, capabilities = setOf("input_schema_v2", "model_selection_v1"))
        val pending = MainActivity.RemoteOptimisticCreate(session.id, session.deviceId, "整理项目进展", 0,
            commandId = "fixture-command", commandStatus = "accepted")
        val client = RemoteDevicesClient(instrumentation.targetContext)
        RemoteDevicesClient::class.java.getDeclaredField("controlCapabilities").apply { isAccessible = true }
            .set(client, RemoteControlCapabilities(true, 32768, 5,
                setOf("input_schema_v2", "model_selection_v1"), modelSelection = true, sessionControl = true))
        val input = RemoteInputCapabilities(setOf(2), setOf("input_schema_v2", "model_selection_v1"),
            true, true, true, false, true, 32768, 0, emptyList(), sendSupported = true, sendAvailable = true)
        val notice = "任务状态暂未更新，请稍后查看。"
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
                field("profileOwnerId").set(activity, "sync-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("sync-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "remoteClient", client)
                set(activity, "remoteDetailMetadata", RemoteHomeMetadata(null, input, emptyList()))
                set(activity, "networkAvailable", true)
                set(activity, "selectedSession", session)
                set(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 1))
                // Hold reads in flight so the account-free fixture cannot start real polling.
                // The production activity deadline is independent of read requests.
                set(activity, "remoteMessagesLoading", true)
                set(activity, "remoteMessages", emptyList<RemoteMessageItem>())
                set(activity, "remoteOptimisticCreate", pending)
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            await { containsText("已提交，等待电脑接收") }
            instrumentation.runOnMainSync {
                // Match the 47014 handler, which clears any earlier read error.
                set(activity, "remoteMessagesError", null)
                set(activity, "remoteProjectionWaitReason", RemoteDetailReadWait.INITIAL_IMPORT)
                set(activity, "remoteProjectionWaitingSessionId", session.id)
            }
            await { containsText("已提交，等待电脑接收") && !containsText(notice) }
            captureVariants("initial-sync-thinking")
            // Exercise the actual production 90-second timer, without a test clock override.
            await(timeoutMillis = 100_000) { containsText(notice) && !containsText("已提交，等待电脑接收") && !containsText("暂无消息") }
            captureVariants("sync-waiting")
            instrumentation.runOnMainSync {
                assertEquals(session, state(activity, "selectedSession"))
                assertNull(state(activity, "remotePendingSend"))
                set(activity, "remoteProjectionWaitingSessionId", null)
            }
            await { containsText("已提交，等待电脑接收") && !containsText(notice) }
            val keptMessage = RemoteMessageItem("kept", "1", "1", "assistant", "已加载的内容", false,
                blocks = listOf(RemoteContentBlock("text", "已加载的内容", null)))
            for ((reason, text) in listOf(RemoteDetailReadWait.DISPLAY_REPAIR to "正在恢复会话显示",
                RemoteDetailReadWait.VERIFYING_STATE to "会话状态正在核对")) {
                instrumentation.runOnMainSync {
                    set(activity, "remoteMessages", listOf(keptMessage))
                    set(activity, "remoteProjectionWaitReason", reason)
                    set(activity, "remoteProjectionWaitingSessionId", session.id)
                }
                await { !containsText(text) && containsText("已加载的内容") && !containsText(notice) }
                captureVariants("recovery-${reason.name.lowercase()}")
                instrumentation.runOnMainSync {
                    assertEquals(session, state(activity, "selectedSession"))
                    assertEquals(listOf(keptMessage), state(activity, "remoteMessages"))
                    assertNull(state(activity, "remotePendingSend"))
                    set(activity, "remoteProjectionWaitingSessionId", null)
                    set(activity, "remoteMessages", emptyList<RemoteMessageItem>())
                }
                await { !containsText(text) && containsText("已提交，等待电脑接收") }
            }
            // A historical empty detail also needs feedback without a pending input or run.
            instrumentation.runOnMainSync {
                set(activity, "remoteOptimisticCreate", null)
                set(activity, "remoteMessagesError", null)
                set(activity, "remoteProjectionWaitReason", RemoteDetailReadWait.INITIAL_IMPORT)
                set(activity, "remoteProjectionWaitingSessionId", session.id)
            }
            await { containsText("正在加载对话") && !containsText(notice) }
            captureVariants("history-loading")
            // Visual-only reruns reuse the already-verified history deadline to save 90 seconds.
            if (InstrumentationRegistry.getArguments().getString("visualOnly") != "true") {
                await(timeoutMillis = 100_000) { containsText(notice) && !containsText("暂无消息") }
            }
            instrumentation.runOnMainSync {
                set(activity, "remoteProjectionWaitingSessionId", null)
                set(activity, "remoteMessagesError", null)
                set(activity, "selectedSession", session.copy(localStatus = "error", runPresence = RemoteRunPresence.EXPLICIT_NULL))
            }
            await { containsText("执行失败") && containsText("尚未获取错误详情，请在电脑查看。") &&
                !containsText("已提交，等待电脑接收") && !containsText("暂无消息") && !containsText(notice) }
            captureVariants("startup-failure")
            // A late waiting marker for another session must not leak into this detail.
            instrumentation.runOnMainSync { set(activity, "remoteProjectionWaitingSessionId", "other-session") }
            await { containsText("执行失败") && !containsText(notice) }
        } finally {
            instrumentation.runOnMainSync {
                language.select(originalLanguage)
                appearance.selectTheme(originalTheme); appearance.saveFont(originalSystemFont, originalFontStep)
                activity.finish()
            }
        }
    }

    private fun screenshot(name: String) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: return
        val directory = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")
            ?.let { java.io.File(it) }
            ?: java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "sync-review")
        directory.mkdirs()
        java.io.File(directory, "$name.png").outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }

    private fun containsText(text: String): Boolean {
        fun contains(node: AccessibilityNodeInfo?): Boolean {
            if (node == null) return false
            if (node.text?.contains(text) == true || node.contentDescription?.contains(text) == true) return true
            return (0 until node.childCount).any { contains(node.getChild(it)) }
        }
        return contains(InstrumentationRegistry.getInstrumentation().uiAutomation.rootInActiveWindow)
    }

    private fun await(timeoutMillis: Long = 5_000, condition: () -> Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val deadline = SystemClock.uptimeMillis() + timeoutMillis
        do {
            // A continuously animated loading row need not make the UI queue idle.
            instrumentation.runOnMainSync {}
            instrumentation.uiAutomation.clearCache()
            if (condition()) return
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Timed out waiting for sync/failure presentation")
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
