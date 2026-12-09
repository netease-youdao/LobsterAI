package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class AgentSettingsParityUiTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private class Fixture : AgentSettingsClient {
        override val connectionEpoch = 1
        override val isReady = true
        val reads = AtomicInteger()
        val capabilities = AtomicInteger()
        @Volatile var offline = false
        override fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog? = null
        override fun agentSettingsModels(deviceId: String) = emptyList<RemoteModelCatalogItem>()
        override fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject {
            val ready = capabilities.incrementAndGet() > 2
            return JSONObject("""{"schemaVersion":1,"deviceId":"d","agentId":"main","supported":true,"online":${!offline},"sharedOnDevice":true,"binding":{"id":"b","version":"1","accountEpoch":"1"},"sections":{"identity":{"readable":$ready,"conversationEditable":true,"readReason":"LOCAL_AUTHORIZATION_REQUIRED"}},"serverTime":"${Instant.now()}"}""")
        }
        override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject {
            assertEquals("read", request.getString("type")); reads.incrementAndGet()
            return JSONObject("""{"operationId":"${request.getString("operationId")}","type":"read","section":"identity","status":"succeeded","result":{"revision":"r1","documentState":"present","readAt":"${Instant.now()}","value":{"text":"你是一位简洁、可靠的工作助手。帮助用户梳理信息，清晰表达，并尊重用户的选择。"}}}""")
        }
        override fun agentSettingsOperation(id: String): JSONObject = error("Unexpected poll")
    }
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (node == null) emptyList()
        else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun all(): List<AccessibilityNodeInfo> { inst.uiAutomation.clearCache(); return nodes(inst.uiAutomation.rootInActiveWindow) }
    private fun waitText(text: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000
        while (all().none { it.text?.toString() == text } && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100)
        assertTrue("Missing $text", all().any { it.text?.toString() == text })
    }
    private fun click(text: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000
        var button: AccessibilityNodeInfo? = null
        while (button == null && SystemClock.uptimeMillis() < deadline) {
            button = all().filter { it.text?.toString() == text }.firstNotNullOfOrNull { node ->
                generateSequence(node) { it.parent }.firstOrNull { it.isClickable }
            }
            if (button == null) {
                all().firstOrNull { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                SystemClock.sleep(150)
            }
        }
        assertNotNull("Missing clickable $text", button)
        assertTrue(button!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)); inst.waitForIdleSync()
    }
    private fun screenshot(name: String) {
        inst.waitForIdleSync(); SystemClock.sleep(300)
        val image = requireNotNull(inst.uiAutomation.takeScreenshot())
        File(inst.targetContext.cacheDir, name).outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
    @Test fun automaticBindingKeepsOnlyTextGuidanceAndRetry() {
        val activity = foregroundUiTestActivity()
        val client = Fixture()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Box(Modifier.fillMaxSize(), contentAlignment = androidx.compose.ui.Alignment.TopCenter) {
                    Box(Modifier.widthIn(max = 375.dp).fillMaxSize()) {
                        AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null), AppLanguage.SIMPLIFIED_CHINESE, {}, client)
                    }
                }
            } } }
            click("助手身份")
            waitText("正在连接电脑上的设置…")
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
            assertEquals(1, client.reads.get())
            val forbidden = setOf("可直接修改", "已授权直接设置", "可通过对话修改", "已授权通过对话修改", "仅授权查看", "保存", "通过对话修改", "关闭结果提示")
            assertTrue(all().none { it.text?.toString() in forbidden || it.isEditable })
            screenshot("agent-settings-android-compact.png")
            inst.runOnMainSync { activity.onBackPressedDispatcher.onBackPressed() }
            client.offline = true
            click("助手身份"); waitText("等待电脑连接")
            client.offline = false
            click("重新检查"); waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
            assertEquals(2, client.reads.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }
    @Test fun englishGuidanceWrapsInDarkLargeText() {
        val activity = foregroundUiTestActivity()
        val client = Fixture().apply { capabilities.set(2) }
        try {
            inst.runOnMainSync { activity.setContent {
                val config = Configuration(LocalConfiguration.current).apply {
                    uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or Configuration.UI_MODE_NIGHT_YES
                }
                CompositionLocalProvider(LocalConfiguration provides config,
                    LocalDensity provides Density(LocalDensity.current.density, 2f)) {
                    LobsterTheme { AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null), AppLanguage.ENGLISH, {}, client) }
                }
            } }
            click(L10n.source("助手身份", AppLanguage.ENGLISH))
            waitText("To make changes, tell this Agent what you need in your conversation with it.")
            assertTrue(all().none { it.isEditable || it.text?.toString() == "Save" })
            screenshot("agent-settings-android-dark-large.png")
        } finally { inst.runOnMainSync { activity.finish() } }
    }
    @Test fun landscapeKeepsGuidanceAndBackNavigation() {
        var activity = foregroundUiTestActivity()
        val original = activity.requestedOrientation
        val client = Fixture().apply { capabilities.set(2) }
        try {
            inst.runOnMainSync { activity.requestedOrientation = android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            SystemClock.sleep(800)
            activity = foregroundUiTestActivity()
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null), AppLanguage.SIMPLIFIED_CHINESE, {}, client)
            } } }
            click("助手身份")
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
            screenshot("agent-settings-android-landscape.png")
            assertTrue(inst.targetContext.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE)
            inst.runOnMainSync { activity.onBackPressedDispatcher.onBackPressed() }
            click("助手身份")
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
        } finally {
            inst.runOnMainSync { activity.requestedOrientation = original; activity.finish() }
        }
    }

}
