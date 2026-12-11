package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.BackEventCompat
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.mutableStateOf
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

@RunWith(AndroidJUnit4::class)
class AgentSettingsUiTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun remoteSettingsAreReadOnlyAndBackReturnsToOverview() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val activity = foregroundUiTestActivity()
        val request = AgentSettingsRequest("settings-ui-test", "computer", "main", "Lobster", null, null)
        val prefs = context.getSharedPreferences("agent_settings_local", 0)
        val key = JSONArray(listOf(request.owner, request.deviceId, request.agentId)).toString()
        prefs.edit().putString(key, "legacy draft").commit()
        var closed = false
        val ui = inst.uiAutomation
        fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (node == null) emptyList()
            else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
        fun all(): List<AccessibilityNodeInfo> { ui.clearCache(); return nodes(ui.rootInActiveWindow) }
        fun settle() { inst.waitForIdleSync(); SystemClock.sleep(400) }
        fun node(label: String) = all().first { it.text?.toString() == label || it.contentDescription?.toString() == label }
        fun button(label: String): AccessibilityNodeInfo {
            var value = node(label)
            while (!value.isClickable) value = value.parent ?: error(label)
            return value
        }
        fun click(label: String) { assertTrue(button(label).performAction(AccessibilityNodeInfo.ACTION_CLICK)); settle() }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(request, AppLanguage.SIMPLIFIED_CHINESE, { closed = true })
            } } }
            settle()
            assertNull(prefs.getString(key, null))
            for (label in listOf("角色与规则", "基础配置", "记忆与画像", "默认模型", "协作成员")) {
                assertTrue(label, all().any { it.text?.toString() == label })
            }
            assertTrue(all().none { it.text?.toString() == "保存" || it.isEditable })
            click("助手身份")
            assertTrue(all().none { it.text?.toString() == "电脑端设置" })
            assertTrue(all().none { it.isEditable })
            assertTrue(all().any { it.text?.toString() == "等待电脑连接" })
            // A cancelled system back keeps the detail mounted and does not close the editor.
            inst.runOnMainSync {
                activity.onBackPressedDispatcher.dispatchOnBackStarted(BackEventCompat(0f, 500f, 0f, BackEventCompat.EDGE_LEFT))
                activity.onBackPressedDispatcher.dispatchOnBackProgressed(BackEventCompat(400f, 500f, 0.42f, BackEventCompat.EDGE_LEFT))
            }
            SystemClock.sleep(150)
            val preview = requireNotNull(ui.takeScreenshot())
            File(context.getExternalFilesDir(null), "agent-detail-back.png").outputStream().use {
                preview.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            preview.recycle()
            inst.runOnMainSync { activity.onBackPressedDispatcher.dispatchOnBackCancelled() }
            settle()
            assertFalse(closed)
            assertTrue(all().any { it.text?.toString() == "等待电脑连接" })
            swipeBack(inst, activity)
            settle()
            assertFalse(closed)
            assertTrue(all().any { it.text?.toString() == "助手记忆" })
            click(L10n.source("返回", AppLanguage.SIMPLIFIED_CHINESE))
            assertTrue(closed)
            assertNull(prefs.getString(key, null))
        } finally {
            prefs.edit().remove(key).commit()
            inst.runOnMainSync { activity.finish() }
        }
    }
    @Test fun editorsCancelDraftsAndSaveOnlyChanges() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val activity = foregroundUiTestActivity()
        val ui = inst.uiAutomation
        val language = AppLanguage.resolve(listOf(L10n.languageTag))
        val currentModel = if (language == AppLanguage.ENGLISH) "Current model" else "当前模型"
        val alternativeModel = if (language == AppLanguage.ENGLISH) "Alternative model" else "备选模型"
        val models = listOf(currentModel, alternativeModel).mapIndexed { index, name ->
            RemoteModelCatalogItem("model-$index", "1", RemoteModelSource.SUBSCRIPTION, name, null,
                true, true, true, listOf("off", "high"), "high")
        }
        val value = JSONObject("""{"selected":[{"agentId":"research","agentVersion":"1"}],"candidates":[
            {"agentId":"research","agentVersion":"1","name":"研究助手","icon":null},
            {"agentId":"writing","agentVersion":"2","name":"写作助手","icon":null}]}""")
        val agents = listOf(Triple("research", "研究助手", "brain"), Triple("writing", "写作助手", "creation"))
            .associate { (id, name, icon) ->
                id to RemoteAgentCatalogItem(id, name, "agent-avatar-svg:$icon", "custom", "1", true, true,
                    null, null, null, null, null, null)
            }
        val sheet = mutableStateOf<String?>(null)
        var savedModel: Pair<String, String?>? = null
        var savedMembers: JSONObject? = null
        fun settle() { inst.waitForIdleSync(); SystemClock.sleep(400) }
        fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
            if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
        fun button(label: String): AccessibilityNodeInfo {
            val deadline = SystemClock.uptimeMillis() + 8_000
            do {
                if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
                val text = nodes(ui.rootInActiveWindow).firstOrNull { it.text?.toString() == label || it.contentDescription?.toString() == label }
                generateSequence(text) { it.parent }.firstOrNull { it.isClickable || it.isCheckable }?.let { return it }
                SystemClock.sleep(100)
            } while (SystemClock.uptimeMillis() < deadline)
            throw AssertionError("Editor control did not appear: $label")
        }
        fun click(label: String) {
            assertTrue(button(label).performAction(AccessibilityNodeInfo.ACTION_CLICK))
            settle()
        }
        fun open(name: String) { inst.runOnMainSync { sheet.value = name }; settle() }
        fun screenshot(name: String) {
            val bitmap = ui.takeScreenshot()
            File(context.cacheDir, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        try {
            inst.runOnMainSync {
                activity.setContent { LobsterTheme {
                    when (sheet.value) {
                        "model" -> activity.ModelPickerSheet(
                            models, models.first().key, "high", null, null, agentSettings = true,
                            onDismiss = { sheet.value = null },
                            onCommit = { key, thinking -> savedModel = key to thinking; sheet.value = null },
                        )
                        "collaboration" -> AgentSettingsCollaborationEditor(value, agents, language,
                            cancel = { sheet.value = null },
                            save = { savedMembers = it; sheet.value = null })
                    }
                } }
            }
            val save = L10n.source("保存")
            val cancel = L10n.source("取消")
            open("model")
            assertFalse(button(save).isEnabled)
            click(alternativeModel)
            assertTrue(button(save).isEnabled)
            click(cancel)
            assertNull(savedModel)
            open("model")
            assertFalse(button(save).isEnabled)
            click(alternativeModel)
            screenshot("agent-settings-model-editor-android.png")
            click(save)
            assertEquals(models.last().key to null, savedModel)

            savedModel = null
            open("model")
            val configure = L10n.source("配置参数") + " · " + currentModel
            val toggle = L10n.text("modelPicker.params.thinkingToggle", language)
            click(configure)
            assertTrue(button(toggle).isChecked)
            click(toggle)
            click(L10n.source("关闭"))
            assertFalse(button(save).isEnabled)
            click(configure)
            assertTrue(button(toggle).isChecked)
            click(toggle)
            click(L10n.source("恢复默认"))
            assertTrue(button(toggle).isChecked)
            click(L10n.source("完成"))
            assertNull(savedModel)
            click(save)
            assertEquals(models.first().key to null, savedModel)

            open("collaboration")
            assertFalse(button(save).isEnabled)
            assertTrue(button("研究助手").isChecked)
            click("写作助手")
            assertTrue(button(save).isEnabled)
            screenshot("agent-settings-collaboration-editor-android.png")
            click(save)
            val selected = requireNotNull(savedMembers).getJSONArray("selected")
            assertEquals("research", selected.getJSONObject(0).getString("agentId"))
            assertEquals("2", selected.getJSONObject(1).getString("agentVersion"))
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun collaborationDistinguishesHiddenEmptyAndVisibleMembers() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val activity = foregroundUiTestActivity()
        val value = JSONObject("""{"selected":[],"candidates":[{"agentId":"research","agentVersion":"1","name":"研究助手"}],"requiresLocalCleanup":true}""")
        val state = mutableStateOf(value)
        val language = mutableStateOf(AppLanguage.SIMPLIFIED_CHINESE)
        fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (node == null) emptyList()
            else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
        fun texts(expected: String): Set<String> {
            val deadline = SystemClock.uptimeMillis() + 5000
            var shown: Set<String>
            do {
                inst.waitForIdleSync(); SystemClock.sleep(150)
                inst.uiAutomation.clearCache()
                shown = nodes(inst.uiAutomation.rootInActiveWindow).mapNotNull { it.text?.toString() }.toSet()
            } while (expected !in shown && SystemClock.uptimeMillis() < deadline)
            assertTrue("Expected $expected; actual accessibility texts: $shown", expected in shown)
            return shown
        }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Box(Modifier.fillMaxSize().statusBarsPadding().padding(24.dp)) {
                    AgentSettingsCollaborationContent(state.value, emptyMap(), language.value)
                }
            } } }
            var shown = texts("协作成员暂无法显示")
            assertTrue("协作成员暂无法显示" in shown)
            assertTrue("已配置协作，但部分成员暂不可见。请在电脑端查看完整配置。" in shown)
            assertFalse("尚未配置协作 Agent" in shown)
            assertFalse("研究助手" in shown)
            inst.runOnMainSync { state.value = JSONObject(value.toString()).put("requiresLocalCleanup", false) }
            shown = texts("尚未配置协作 Agent")
            assertTrue("尚未配置协作 Agent" in shown)
            assertFalse("协作成员暂无法显示" in shown)
            inst.runOnMainSync { state.value = JSONObject(value.toString())
                .put("selected", JSONArray("""[{"agentId":"research","agentVersion":"1"}]""")) }
            shown = texts("部分协作成员暂不可见")
            assertTrue("研究助手" in shown)
            assertTrue("部分协作成员暂不可见" in shown)
            assertFalse("尚未配置协作 Agent" in shown)
            inst.runOnMainSync { state.value = JSONObject(state.value.toString()).put("requiresLocalCleanup", false) }
            shown = texts("研究助手")
            assertTrue("研究助手" in shown)
            assertFalse("部分协作成员暂不可见" in shown)
            inst.runOnMainSync { state.value = JSONObject(state.value.toString()).apply { remove("requiresLocalCleanup") } }
            shown = texts("研究助手")
            assertTrue("研究助手" in shown)
            assertFalse("部分协作成员暂不可见" in shown)
            inst.runOnMainSync {
                language.value = AppLanguage.ENGLISH
                state.value = JSONObject(value.toString())
            }
            shown = texts("Collaborators cannot be shown")
            assertTrue("Collaborators cannot be shown" in shown)
            assertTrue("Collaboration is configured, but some members are hidden. View the full configuration on your computer." in shown)
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }

    private fun swipeBack(inst: android.app.Instrumentation, activity: MainActivity) {
        val metrics = activity.resources.displayMetrics
        val down = SystemClock.uptimeMillis()
        for (i in 0..12) {
            val action = when (i) { 0 -> android.view.MotionEvent.ACTION_DOWN
                12 -> android.view.MotionEvent.ACTION_UP
                else -> android.view.MotionEvent.ACTION_MOVE }
            val event = android.view.MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                14f * metrics.density + metrics.widthPixels * .65f * minOf(i, 11) / 11f,
                metrics.heightPixels * .55f, 0)
            inst.uiAutomation.injectInputEvent(event, true)
            event.recycle(); SystemClock.sleep(20)
        }
    }

}
