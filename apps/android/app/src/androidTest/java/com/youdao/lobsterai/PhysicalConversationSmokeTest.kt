package com.youdao.lobsterai

import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt-in only: creates one plainly labelled text-only task on the connected desktop. */
@RunWith(AndroidJUnit4::class)
class PhysicalConversationSmokeTest {
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun visible(): List<AccessibilityNodeInfo> {
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        return nodes(inst.uiAutomation.rootInActiveWindow)
    }
    private fun await(timeout: Long = 15_000, condition: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + timeout
        while (SystemClock.uptimeMillis() < end) {
            inst.runOnMainSync {}
            if (condition()) return
            SystemClock.sleep(100)
        }
        error("Timed out in opt-in physical conversation smoke test")
    }
    private fun tap(label: String) {
        var target: AccessibilityNodeInfo? = null
        await { target = visible().firstOrNull { it.contentDescription?.toString() == label || it.text?.toString() == label }; target != null }
        var node = requireNotNull(target)
        while (!node.isClickable && node.parent != null) node = node.parent
        assertTrue("$label must be enabled", node.isEnabled)
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
    }
    private fun typeDraft(text: String) {
        var editor: AccessibilityNodeInfo? = null
        await {
            editor = visible().firstOrNull { it.isEditable && (it.text.isNullOrEmpty() || it.text?.toString() == text) }
            editor != null
        }
        assertTrue(editor!!.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }))
    }
    private fun state(activity: MainActivity, name: String): Any? {
        var value: Any? = null
        inst.runOnMainSync { value = (MainActivity::class.java.getDeclaredField("${name}\$delegate")
            .apply { isAccessible = true }.get(activity) as MutableState<*>).value }
        return value
    }
    private fun capture(name: String) {
        val bitmap = inst.uiAutomation.takeScreenshot() ?: return
        val dir = java.io.File(inst.targetContext.getExternalFilesDir(null), "physical-review").apply { mkdirs() }
        java.io.File(dir, "$name.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun finishedDesktopTasksRemainStoppedAfterListRefresh() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("liveRemote") == "true")
        assertEquals(AppEnvironment.TEST, AppConfiguration.environment)
        val activity = foregroundUiTestActivity()
        try {
            await(45_000) {
                (state(activity, "remoteClient") as? RemoteDevicesClient)?.isReady == true &&
                    state(activity, "selectedRemoteDeviceId") != null
            }
            val client = state(activity, "remoteClient") as RemoteDevicesClient
            val device = state(activity, "selectedRemoteDeviceId") as String
            val completed = mutableListOf<RemoteSessionSummary>()
            for (row in client.sessions(device).items.take(10)) {
                val detail = client.snapshot(row.id, device).session ?: continue
                if (detail.runStatus in setOf("succeeded", "failed", "cancelled", "interrupted", "timed_out")) completed.add(detail)
                if (completed.size == 2) break
            }
            assertEquals("Requires two completed test sessions", 2, completed.size)
            val listed = client.sessions(device).items.associateBy { it.id }
            val drawer = client.backgroundActivity
            for (detail in completed) {
                assertEquals(detail.runId, listed.getValue(detail.id).runId)
                assertEquals(detail.runStatus, drawer.drawerActivity.value.getValue(detail.id).session.runStatus)
                assertFalse(drawer.drawerActivity.value.getValue(detail.id).isLoading(System.currentTimeMillis()))
                assertFalse(RemoteDrawerActivity.isPendingLoading(drawer.pendingExecutionUpdatedAt.value[detail.id], System.currentTimeMillis()))
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun realTextTaskCanStreamStopAndContinue() {
        assumeTrue("Requires explicit liveRemote opt-in", InstrumentationRegistry.getArguments().getString("liveRemote") == "true")
        val activity = foregroundUiTestActivity()
        val inputMode = MainActivity::class.java.getDeclaredField("composerInputMode").apply { isAccessible = true }
            .get(activity) as ComposerInputModeStore
        val originalVoice = inputMode.voiceMode
        try {
            await(45_000) {
                val snapshot = state(activity, "remoteSnapshot") as? RemoteDesktopSnapshot
                val selected = state(activity, "selectedRemoteDeviceId") as? String
                val device = snapshot?.items?.firstOrNull { it.id == selected }
                val client = state(activity, "remoteClient") as? RemoteDevicesClient
                state(activity, "user") != null && state(activity, "remoteHomeLoading") == false &&
                    state(activity, "remoteControlStateStale") == false &&
                    device?.isOnline == true && device.hasControlAccess && "session.create" in device.capabilities &&
                    client?.controlCapabilities?.canSendText == true && client.hasServerClock
            }
            assertEquals("HOME", (state(activity, "screen") as Enum<*>).name)
            val prompt = "Android 真机 UI 回归测试。仅生成文本，不调用任何工具，不读取、创建或修改文件。请认真推导排列组合中的容斥原理，再分成30个编号小节，每节约100字，解释原理、例子和常见错误。直接输出文本即可。"
            val homeDraft = state(activity, "draft") as String
            assertTrue("Preserve any existing home draft", homeDraft.isEmpty() || homeDraft == prompt)
            typeDraft(prompt)
            tap("发送")
            var task: RemoteSessionSummary? = null
            await(60_000) { task = state(activity, "selectedSession") as? RemoteSessionSummary
                task?.id?.startsWith("pending:") == false }
            val taskId = task!!.id
            val followup = "继续本次 UI 回归测试：不要调用工具，仅回复“真机续聊验证通过”。"
            typeDraft(followup)
            assertFalse(visible().any { it.contentDescription == "发送" && it.isEnabled })
            var previous = ""
            var updates = 0
            var thinkingUpdates = 0
            val end = SystemClock.uptimeMillis() + 90_000
            while (SystemClock.uptimeMillis() < end) {
                @Suppress("UNCHECKED_CAST")
                val messages = state(activity, "remoteMessages") as List<RemoteMessageItem>
                val signature = messages.joinToString { "${it.id}:${it.revision}:${it.status}:${it.body.length}" }
                if (signature != previous) {
                    updates++
                    if (messages.any { it.blocks.any { block -> block.type == "thinking" && !block.text.isNullOrBlank() } }) thinkingUpdates++
                    previous = signature
                }
                if (updates > 1 && messages.any { it.role == "assistant" } &&
                    visible().any { it.contentDescription?.toString() == "停止当前任务" && it.isEnabled }) break
                SystemClock.sleep(250)
            }
            assertTrue("Must receive live remote message updates", updates > 1)
            assertFalse(visible().any { it.text?.toString() == "执行中" })
            capture("before-stop")
            assertEquals(taskId, (state(activity, "selectedSession") as RemoteSessionSummary).id)
            tap("停止当前任务")
            await(60_000) { (state(activity, "selectedSession") as? RemoteSessionSummary)?.runStatus == "cancelled" }
            await { visible().any { it.text?.contains("本次任务已停止") == true } }
            capture("stopped")
            assertEquals(followup, state(activity, "remoteDetailDraft"))
            tap("发送")
            await(90_000) {
                @Suppress("UNCHECKED_CAST")
                val messages = state(activity, "remoteMessages") as List<RemoteMessageItem>
                (state(activity, "selectedSession") as? RemoteSessionSummary)?.runStatus == "succeeded" &&
                    messages.any { it.role == "assistant" && it.blocks.any { block -> block.text?.contains("真机续聊验证通过") == true } }
            }
            val client = state(activity, "remoteClient") as RemoteDevicesClient
            val listed = client.sessions(task!!.deviceId).items.single { it.id == taskId }
            val drawer = client.backgroundActivity
            val now = System.currentTimeMillis()
            assertEquals("succeeded", listed.runStatus)
            assertFalse(drawer.drawerActivity.value.getValue(taskId).isLoading(now))
            val remaining = drawer.pendingCommands().filter { it.sessionId == taskId }
            assertFalse("Pending receipts: " + remaining.map { it.result?.status to (it.result?.runId != null) },
                RemoteDrawerActivity.isPendingLoading(drawer.pendingExecutionUpdatedAt.value[taskId], now))
            capture("continued")
            inst.sendStatus(0, Bundle().apply { putString("stream", "Physical live smoke: updates=$updates, thinkingUpdates=$thinkingUpdates, stop=cancelled, continuation=succeeded\n") })
        } finally {
            capture("final")
            inst.runOnMainSync { inputMode.selectVoiceMode(originalVoice) }
        }
    }
}
