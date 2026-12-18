package com.youdao.lobsterai

import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Opt-in only: creates two labelled read-only tasks on distinct Agents on the connected desktop. */
@RunWith(AndroidJUnit4::class)
class PhysicalParallelRefreshTest {
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun visible(): List<AccessibilityNodeInfo> {
        inst.uiAutomation.clearCache()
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
    private fun enter(text: String) {
        await { visible().any { it.isEditable || it.contentDescription?.toString() == "切换到键盘输入" } }
        if (visible().none { it.isEditable }) tap("切换到键盘输入")
        var editor: AccessibilityNodeInfo? = null
        await { editor = visible().firstOrNull { it.isEditable }; editor != null }
        assertTrue("Preserve unrelated draft text", editor!!.text.isNullOrEmpty() || editor!!.text?.toString() == text)
        assertTrue(editor!!.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }))
        tap("发送")
    }
    private fun state(activity: MainActivity, name: String): Any? {
        var value: Any? = null
        inst.runOnMainSync {
            value = MainActivity::class.java.getDeclaredMethod("get" + name.replaceFirstChar { it.uppercase() })
                .apply { isAccessible = true }.invoke(activity)
        }
        return value
    }
    private fun capture(name: String) {
        val bitmap = inst.uiAutomation.takeScreenshot() ?: return
        val dir = java.io.File(inst.targetContext.getExternalFilesDir(null), "physical-review").apply { mkdirs() }
        java.io.File(dir, "$name.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun twoAgentsRunConcurrentlyWhileDrawerAndDetailRefresh() {
        assumeTrue("Requires explicit liveRemote opt-in", InstrumentationRegistry.getArguments().getString("liveRemote") == "true")
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val mode = MainActivity::class.java.getDeclaredField("composerInputMode").apply { isAccessible = true }
            .get(activity) as ComposerInputModeStore
        val voice = mode.voiceMode
        try {
            await(60_000) {
                val metadata = state(activity, "remoteHomeMetadata") as? RemoteHomeMetadata
                (metadata?.agents?.items?.count { it.canCreate } ?: 0) >= 2 &&
                    state(activity, "remoteHomeLoading") == false && state(activity, "remoteControlStateStale") == false
            }
            val metadata = state(activity, "remoteHomeMetadata") as RemoteHomeMetadata
            val candidates = metadata.agents!!.items.filter { it.canCreate }
            val primaryName = InstrumentationRegistry.getArguments().getString("primaryAgentName")
            val agents = listOf(candidates.first { if (primaryName == null) it.id != "main" else it.name == primaryName },
                candidates.first { it.id == "main" })
            val connection = state(activity, "remoteClient")
            val tasks = mutableListOf<RemoteSessionSummary>()
            for ((index, agent) in agents.withIndex()) {
                tap("打开菜单")
                val label = "新建任务 · ${agent.name}"
                await {
                    if (visible().any { it.contentDescription?.toString() == label }) true
                    else {
                        visible().firstOrNull { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                        SystemClock.sleep(200)
                        false
                    }
                }
                tap(label)
                await { (state(activity, "screen") as Enum<*>).name == "HOME" &&
                    state(activity, "selectedHomeAgentId") == agent.id }
                val marker = "${InstrumentationRegistry.getArguments().getString("markerPrefix") ?: "ANDROID_PARALLEL"}_${index + 1}"
                enter("Android 多 Agent 并行刷新验证 $marker。请执行只读终端命令：python3 -u -c \"import time; [(print('$marker', i, flush=True), time.sleep(5)) for i in range(20)]\"。禁止修改文件、访问网络、发送消息。执行完成后输出20条简短算术事实，最后回复 $marker 完成。")
                await(60_000) {
                    val selected = state(activity, "selectedSession") as? RemoteSessionSummary
                    selected != null && !selected.id.startsWith("pending:") && selected.id !in tasks.map { it.id } &&
                        selected.runStatus in setOf("starting", "queued", "running")
                }
                val selected = state(activity, "selectedSession") as RemoteSessionSummary
                assertSame("Home refresh must preserve the connection owning the preparation", connection, state(activity, "remoteClient"))
                assertEquals(agent.id, selected.agentId ?: "main")
                tasks += selected
                inst.sendStatus(0, Bundle().apply { putString("stream", "Parallel task agent=${agent.id} session=${selected.id} status=${selected.runStatus}\n") })
                capture("parallel-${index + 1}")
            }
            tap("打开菜单")
            val end = SystemClock.uptimeMillis() + 35_000
            while (SystemClock.uptimeMillis() < end) {
                assertFalse("Computer ready", state(activity, "remoteControlStateStale") as Boolean)
                assertFalse("No readiness/limit banner", visible().any {
                    val label = it.text?.toString().orEmpty()
                    label.contains("电脑当前尚未准备好") || label.contains("请求过于频繁")
                })
                SystemClock.sleep(500)
            }
            capture("parallel-drawer")
            // Close drawer with Back, preserving both tasks, then check active detail reaches completion.
            inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            await(180_000) { (state(activity, "selectedSession") as? RemoteSessionSummary)?.runStatus == "succeeded" }
            @Suppress("UNCHECKED_CAST")
            val messages = state(activity, "remoteMessages") as List<RemoteMessageItem>
            assertTrue(messages.any { it.role == "assistant" })
            capture("parallel-complete")
            if (InstrumentationRegistry.getArguments().getString("verifyContinuation") == "true") {
                tap("打开菜单")
                await {
                    if (visible().any { it.text?.toString() == tasks.first().title }) true
                    else {
                        visible().firstOrNull { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
                        SystemClock.sleep(200)
                        false
                    }
                }
                tap(tasks.first().title)
                await(90_000) { (state(activity, "selectedSession") as? RemoteSessionSummary)?.let {
                    it.id == tasks.first().id && it.runStatus == "succeeded"
                } == true }
                val previousRun = (state(activity, "selectedSession") as RemoteSessionSummary).runId
                enter("这是续聊回归验证。不要调用工具，不要访问网络或修改文件，仅回复 AGENTB_CONTINUATION_OK。")
                await(120_000) {
                    val selected = state(activity, "selectedSession") as? RemoteSessionSummary
                    @Suppress("UNCHECKED_CAST") val replies = state(activity, "remoteMessages") as List<RemoteMessageItem>
                    selected?.id == tasks.first().id && selected.runId != previousRun && selected.runStatus == "succeeded" &&
                        replies.any { it.role == "assistant" && it.blocks.any { b -> b.text?.contains("AGENTB_CONTINUATION_OK") == true } }
                }
                capture("agentb-continuation")
                inst.sendStatus(0, Bundle().apply { putString("stream", "Agent continuation passed session=${tasks.first().id}\n") })
            }

            inst.sendStatus(0, Bundle().apply { putString("stream", "Parallel verification completed: ${tasks.map { it.id }}\n") })
        } finally {
            capture("parallel-final")
            inst.sendStatus(0, Bundle().apply { putString("stream", "Final labels: " + visible().mapNotNull { it.contentDescription?.toString() }.joinToString() + "\n") })
            inst.runOnMainSync { mode.selectVoiceMode(voice) }
        }
    }
}
