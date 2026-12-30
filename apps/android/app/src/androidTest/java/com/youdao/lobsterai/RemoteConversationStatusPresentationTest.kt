package com.youdao.lobsterai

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
class RemoteConversationStatusPresentationTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun bodyFallbacksReplaceHeaderAndDeduplicateLateActions() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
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
        val session = RemoteSessionSummary("pending:status-fixture", "device", "Computer", "同步状态测试",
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
            val reply = RemoteMessageItem("reply", "1", "1", "assistant", "", false,
                listOf(RemoteContentBlock("text", "已有任务内容", null, "text")), "complete", runId = "run1")
            fun show(status: String) = instrumentation.runOnMainSync {
                set(activity, "remoteOptimisticCreate", null)
                set(activity, "remoteMessages", listOf(reply))
                set(activity, "remoteApprovals", emptyList<RemoteApproval>())
                set(activity, "selectedSession", session.copy(runId = "run1", runStatus = status,
                    runPresence = RemoteRunPresence.PRESENT))
            }
            // Cancelled turns with an answer keep one reply footer, without a separate status card.
            fun stoppedReplyVisible(): Boolean {
                fun copyButtons(node: AccessibilityNodeInfo?): Int {
                    if (node == null) return 0
                    val count = if (node.contentDescription?.toString() == "复制回复") 1 else 0
                    return count + (0 until node.childCount).sumOf { copyButtons(node.getChild(it)) }
                }
                return containsText("已有任务内容") && !containsText("本次任务已停止") &&
                    !containsText("已提交，等待电脑接收") &&
                    copyButtons(instrumentation.uiAutomation.rootInActiveWindow) == 1
            }
            show("cancelled")
            await { stoppedReplyVisible() }
            assertFalse(containsText("可继续发送消息"))
            captureVariants("body-stopped")
            show("waiting_approval")
            instrumentation.runOnMainSync {
                set(activity, "remotePendingSend", RemotePendingSend("send", session.id, "新任务", "{}", "accepted", runId = "run1"))
            }
            await { containsText("任务正在等待确认") }
            assertFalse(containsText("正在执行"))
            captureVariants("body-waiting")
            instrumentation.runOnMainSync {
                set(activity, "remoteApprovals", listOf(RemoteApproval("approval", "run1", "1", "确认继续操作", "本次审批详情",
                    "digest", false, true, null, "pending", null)))
            }
            await { containsText("确认继续操作") && !containsText("任务正在等待确认") }
            instrumentation.runOnMainSync { set(activity, "remotePendingSend", null) }
            show("failed")
            instrumentation.runOnMainSync {
                set(activity, "remoteMessages", listOf(reply.copy(blocks = listOf(RemoteContentBlock("error", "已有错误说明", null, "error")))))
            }
            await { containsText("已有错误说明") && !containsText("尚未获取错误详情") }
            show("future")
            await { containsText("暂时无法确认任务状态") }
            captureVariants("body-unknown")
            show("cancelling")
            await { containsText("正在停止当前任务") && !containsText("暂时无法确认任务状态") }
            show("reconciling")
            await { containsText("停止结果尚未确认") && containsText("重试停止") }
            show("succeeded")
            await { !containsText("暂时无法确认任务状态") && !containsText("已完成") }
            show("running")
            await { !containsText("本次任务已停止") && !containsText("执行中", exact = true) }
            // A terminal result and a disabled control have different causes.
            // Preserve both explanations when the desktop cannot accept input.
            show("cancelled")
            instrumentation.runOnMainSync {
                field("remoteReadBaselineGeneration").set(activity, client.readRouteGeneration)
                set(activity, "remoteMessagesLoading", false)
            }
            await { stoppedReplyVisible() && containsText("当前会话暂不可控制") }

        } finally {
            instrumentation.runOnMainSync {
                language.select(originalLanguage)
                appearance.selectTheme(originalTheme); appearance.saveFont(originalSystemFont, originalFontStep)
                activity.finish()
            }
        }
    }

    @Test fun delayedUserBubbleStaysAboveReplyUntilProjection() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val session = RemoteSessionSummary("pending:order", "device", "Computer", "Order", "", "", "running", "run")
        val question = "local question"
        val answer = "projected reply"
        val reply = RemoteMessageItem("reply", "2", "1", "assistant", answer, false,
            listOf(RemoteContentBlock("text", answer, null, "reply-text")), "complete", runId = "run")
        fun top(text: String, node: AccessibilityNodeInfo? = inst.uiAutomation.rootInActiveWindow): Int? {
            if (node == null) return null
            if (node.text?.contains(text) == true || node.contentDescription?.contains(text) == true) {
                return android.graphics.Rect().also { node.getBoundsInScreen(it) }.top
            }
            return (0 until node.childCount).firstNotNullOfOrNull { top(text, node.getChild(it)) }
        }
        fun questionAboveReply(text: String): Boolean {
            val userTop = top(text) ?: return false
            val replyTop = top(answer) ?: return false
            return userTop < replyTop
        }
        try {
            inst.runOnMainSync {
                field("profileOwnerId").set(activity, "order-test")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "showLaunchScreen", false)
                set(activity, "user", LoginUser("order-test", null, null, null))
                set(activity, "selectedSession", session)
                set(activity, "remoteMessagesLoading", true)
                set(activity, "remoteMessages", listOf(reply))
                set(activity, "remoteOptimisticCreate", MainActivity.RemoteOptimisticCreate(
                    session.id, session.deviceId, "create question", 0, commandId = "cmd"))
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            await { questionAboveReply("create question") }
            inst.runOnMainSync {
                set(activity, "remoteOptimisticCreate", null)
                set(activity, "remoteOptimisticContinuation", RemoteOptimisticContinuation(
                    session.id, question, emptySet(), emptySet(), emptySet(), null, commandId = "cmd"))
            }
            await { questionAboveReply(question) && top("create question") == null }
            val creditError = reply.copy(status = "error", blocks = listOf(
                RemoteContentBlock("error", "积分额度已用完\nmodelSource: lobsterai-plan", null, "error")))
            inst.runOnMainSync { set(activity, "remoteMessages", listOf(creditError)) }
            await { top(question) != null && containsText(L10n.source("当前可用积分不足，暂时无法继续此任务。")) }
            val projected = reply.copy(id = "user", ordinal = "1", role = "user", commandId = "cmd",
                blocks = listOf(RemoteContentBlock("text", "server question", null, "user-text")))
            inst.runOnMainSync { set(activity, "remoteMessages", listOf(projected, reply)) }
            await { top(question) == null && top("server question") != null && top(answer) != null }

            val restored = RemotePendingSend("restored", session.id, "saved outgoing question", "{}", "reconciling")
            val checkStatus = L10n.source("核对状态")
            inst.runOnMainSync { set(activity, "remotePendingSend", restored) }
            await { containsText(L10n.source("正在思考")) && !containsText(restored.text) && !containsText(checkStatus) }
            inst.runOnMainSync { set(activity, "remotePendingSend", restored.copy(status = "applied")) }
            await { !containsText(L10n.source("正在思考")) && !containsText(restored.text) && !containsText(checkStatus) }
            inst.runOnMainSync { set(activity, "remotePendingSend", restored.copy(status = "expired")) }
            await { containsText(restored.text) && containsText(L10n.source("命令已过期，草稿已保留")) && !containsText(checkStatus) }
            inst.runOnMainSync { set(activity, "remotePendingSend", null) }
            await { !containsText(restored.text) && top(answer) != null }
        } finally {
            inst.runOnMainSync { activity.finish() }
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

    private fun containsText(text: String, exact: Boolean = false): Boolean {
        fun contains(node: AccessibilityNodeInfo?): Boolean {
            if (node == null) return false
            fun matches(value: CharSequence?) = if (exact) value?.toString() == text else value?.contains(text) == true
            if (matches(node.text) || matches(node.contentDescription)) return true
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
            val automation = instrumentation.uiAutomation
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            else automation.serviceInfo = automation.serviceInfo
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
