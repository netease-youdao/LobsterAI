package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.delay
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteModelChangeNoticeTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val warning = "在对话中途切换模型可能影响回答效果，并增加积分消耗。"
    private val hint = "切换模型可能使上下文缓存失效，增加积分消耗；上下文容量变化时，历史信息可能被压缩，影响回答效果。"
    private val label = "模型已从 yd-fast 更改为 Qwen3.8-Flash"

    @Test fun lightInlineTipExpiresWithoutReopeningAndExitClearsRecord() = verify(false)
    @Test fun darkInlineTipMatchesLightBehavior() = verify(true)

    @Test fun switchingRequiresConfirmationAndOnlyConfirmedOptOutPersists() {
        val activity = foregroundUiTestActivity()
        val prefs = activity.getSharedPreferences("remote_device_preferences_v1", android.content.Context.MODE_PRIVATE)
        val original = prefs.all[SKIP_MODEL_SWITCH_CONFIRM] as? Boolean
        val models = listOf("快速", "DeepSeek-Flash").map {
            RemoteModelCatalogItem(it, "1", RemoteModelSource.SUBSCRIPTION, it, null, true, true, true,
                listOf("off", "high"), "high")
        }
        try {
            prefs.edit().remove(SKIP_MODEL_SWITCH_CONFIRM).commit()
            inst.runOnMainSync {
                activity.setContent {
                    L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                    LobsterTheme {
                        var picker by remember { mutableStateOf(false) }
                        var selected by remember { mutableStateOf(models.first()) }
                        Button(onClick = { picker = true }, modifier = Modifier.systemBarsPadding()) {
                            Text("当前：" + selected.displayName)
                        }
                        if (picker) activity.ModelPickerSheet(
                            models, selected.key, "high", "__keep_session__", null,
                            onDismiss = { picker = false },
                            onCommit = { key, _ -> selected = models.first { it.key == key }; picker = false },
                            cachedModelForSwitch = { target -> selected.displayName.takeIf { target.key != selected.key } },
                        )
                    }
                }
            }
            tap("当前：快速")
            tap("DeepSeek-Flash")
            await("切换模型？")
            tap("不再询问")
            tap("取消")
            assertFalse(prefs.getBoolean(SKIP_MODEL_SWITCH_CONFIRM, false))
            tap("当前：快速")
            tap("DeepSeek-Flash")
            await("切换模型？")
            screenshot("model-switch.png")
            tap("不再询问")
            tap("切换模型")
            tap("当前：DeepSeek-Flash")
            tap("快速")
            await("当前：快速")
        } finally {
            prefs.edit().apply {
                if (original == null) remove(SKIP_MODEL_SWITCH_CONFIRM) else putBoolean(SKIP_MODEL_SWITCH_CONFIRM, original)
            }.commit()
            inst.runOnMainSync { activity.finish() }
        }
    }

    private fun verify(dark: Boolean) {
        val activity = foregroundUiTestActivity()
        try {
            SystemClock.sleep(500)
            inst.runOnMainSync {
                activity.setContent {
                    L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides configuration) {
                        LobsterTheme {
                            var visible by remember { mutableStateOf(true) }
                            Surface {
                                if (visible) Fixture { visible = false }
                                else Button(onClick = { visible = true }) { Text("重新进入") }
                            }
                        }
                    }
                }
            }
            await("切换")
            tap("切换")
            await(warning)
            screenshot(if (dark) "model-change-inline-dark.png" else "model-change-inline-light.png")
            await(warning, false)
            await(label)
            repeat(2) {
                val info = nodes(inst.uiAutomation.rootInActiveWindow).first { it.contentDescription?.toString() == hint }
                assertTrue(info.isClickable)
                assertTrue(info.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                await(hint)
                inst.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                await(label)
                assertFalse(has(hint))
                assertFalse(has(warning))
            }
            tap("发送")
            await(label)
            await("继续拆分执行步骤")
            val all = nodes(inst.uiAutomation.rootInActiveWindow)
            val divider = android.graphics.Rect().also { bounds -> all.first { it.text?.toString() == label }.getBoundsInScreen(bounds) }
            val reply = android.graphics.Rect().also { bounds -> all.first { it.text?.toString() == "继续拆分执行步骤" }.getBoundsInScreen(bounds) }
            assertTrue("Model record stays before the next user message", divider.bottom <= reply.top)
            tap("退出")
            tap("重新进入")
            await("切换")
            assertFalse(has(label))
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Composable private fun Fixture(onExit: () -> Unit) {
        var changes by remember { mutableStateOf(RemoteLocalModelChanges()) }
        var tipId by remember { mutableStateOf<String?>(null) }
        var sent by remember { mutableStateOf(false) }
        val a = RemoteLocalModelChanges.Selection("a", "subscription", "yd-fast")
        val b = RemoteLocalModelChanges.Selection("b", "subscription", "Qwen3.8-Flash")
        LaunchedEffect(tipId) { if (tipId != null) { delay(3000); tipId = null } }
        val messages = listOf(
            RemoteMessageItem("u", "1", "1", "user", "请整理项目资料，列出下一步需要确认的事项。", false),
            RemoteMessageItem("r", "2", "1", "assistant", "资料已整理完成。\n\n建议先确认本周交付范围，再补充验收标准和负责人。", false),
        ) + if (sent) listOf(RemoteMessageItem("u2", "3", "1", "user", "继续拆分执行步骤", false)) else emptyList()
        Column(Modifier.fillMaxSize().systemBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                Text("整理项目资料", style = LobsterTypography.NavigationTitle)
                TextButton(onClick = { changes = changes.record(a, b, "2", "u"); tipId = changes.notices.lastOrNull()?.id }) { Text("切换") }
            }
            LazyColumn(Modifier.weight(1f), contentPadding = PaddingValues(20.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                items(RemoteConversationTimeline.entries(messages, emptyList(), changes.notices), key = { it.key }) {
                    when (it) {
                        is RemoteConversationEntry.ModelChange -> RemoteModelChangeNotice(it.notice.previous.name, it.notice.next.name, tipId == it.notice.id, { tipId = null })
                        is RemoteConversationEntry.Message -> Text(it.value.body, style = LobsterTypography.Body)
                        is RemoteConversationEntry.Response -> Text(it.values.joinToString { it.body }, style = LobsterTypography.Body)
                        else -> Unit
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                TextButton(onClick = onExit) { Text("退出") }
                TextButton(onClick = { sent = true; changes = changes.seal() }) { Text("发送") }
            }
        }
    }
    private fun nodes(root: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
        if (root == null) emptyList() else listOf(root) + (0 until root.childCount).flatMap { nodes(root.getChild(it)) }
    private fun has(text: String): Boolean {
        inst.uiAutomation.clearCache()
        return nodes(inst.uiAutomation.rootInActiveWindow).any { it.text?.toString() == text }
    }
    private fun await(text: String, present: Boolean = true) {
        val deadline = SystemClock.uptimeMillis() + 6000
        while (has(text) != present && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
        assertEquals(text, present, has(text))
    }
    private fun tap(text: String) {
        await(text)
        var node = nodes(inst.uiAutomation.rootInActiveWindow).first { it.text?.toString() == text }
        while (!node.isClickable && node.parent != null) node = node.parent
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        SystemClock.sleep(100)
    }
    private fun screenshot(name: String) {
        val bitmap = inst.uiAutomation.takeScreenshot()
        File(inst.targetContext.getExternalFilesDir(null), name).outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        }
        bitmap.recycle()
    }
}
