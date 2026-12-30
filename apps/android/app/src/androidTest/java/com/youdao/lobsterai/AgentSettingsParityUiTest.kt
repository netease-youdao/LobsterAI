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
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
    private class EditableSection(
        private val section: String,
        private val timeouts: Int,
        private val readError: Exception? = null,
        val releaseReceipt: CountDownLatch? = null,
        val rejectFirstUpdate: Boolean = false,
        val savedLifetimeMs: Long? = null,
    ) : AgentSettingsClient {
        override val connectionEpoch = 1
        override val isReady = true
        val updates = AtomicInteger()
        val readsAfterSave = AtomicInteger()
        private val models = listOf("原模型", "新模型").mapIndexed { i, name ->
            RemoteModelCatalogItem("model-$i", "1", RemoteModelSource.SUBSCRIPTION, name, null,
                true, true, true, emptyList(), null)
        }
        @Volatile private var applied: JSONObject? = null

        override fun cachedAgentCatalog(deviceId: String): RemoteAgentCatalog? = null
        override fun agentSettingsModels(deviceId: String) = models
        override fun agentSettingsCapabilities(deviceId: String, agentId: String) = JSONObject("""
            {"schemaVersion":1,"deviceId":"d","agentId":"main","supported":true,"online":true,"sharedOnDevice":true,
             "binding":{"id":"b","version":"1","accountEpoch":"1"},"serverTime":"${Instant.now()}",
             "sections":{"$section":{"readable":true,"directEditable":true},"identity":{"readable":true,"conversationEditable":true}}}
        """)
        override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject {
            val type = request.getString("type")
            val response = JSONObject().put("operationId", request.getString("operationId"))
                .put("type", type).put("section", request.getString("section"))
            if (type == "update") {
                if (updates.incrementAndGet() == 1 && rejectFirstUpdate) {
                    return response.put("status", "rejected").put("error", JSONObject().put("reason", "SETTINGS_REVISION_CONFLICT"))
                }
                releaseReceipt?.let { check(it.await(30, TimeUnit.SECONDS)) }
                applied = request.getJSONObject("value")
                return response.put("status", "applied").put("result", JSONObject().put("effect", "future_safe_boundary").put("revision", "r2"))
            }
            if (request.getString("section") == "identity") {
                return response.put("status", "succeeded").put("result", JSONObject()
                    .put("revision", "identity-r1").put("documentState", "present").put("readAt", Instant.now().toString())
                    .put("value", JSONObject().put("text", "身份正文")))
            }
            val saved = applied
            if (saved != null && readsAfterSave.incrementAndGet() <= timeouts) {
                readError?.let { throw it }
                return response.put("status", "failed").put("error", JSONObject().put("reason", "TIMEOUT"))
            }
            val value = if (section == "model") {
                JSONObject().put("selectionState", "available").put("modelRef", saved?.getString("modelRef") ?: models.first().ref)
                    .put("modelVersion", "1")
            } else {
                JSONObject().put("selected", saved?.getJSONArray("selected") ?: JSONArray())
                    .put("candidates", JSONArray("""[{"agentId":"helper","agentVersion":"1","name":"协作助手"}]"""))
            }
            val result = JSONObject().put("revision", if (saved == null) "r1" else "r2").put("value", value)
            if (saved != null && savedLifetimeMs != null) {
                result.put("expiresAt", Instant.now().plusMillis(savedLifetimeMs).toString())
            }
            return response.put("status", "succeeded").put("result", result)
        }
        override fun agentSettingsOperation(id: String): JSONObject = error("Unexpected poll")
    }

    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (node == null) emptyList()
        else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
    private fun all(): List<AccessibilityNodeInfo> {
        val ui = inst.uiAutomation
        if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
        return nodes(ui.rootInActiveWindow?.takeIf { it.packageName == inst.targetContext.packageName })
    }
    private fun waitText(text: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000
        while (SystemClock.uptimeMillis() < deadline) {
            if (all().any { it.text?.toString() == text }) return
            SystemClock.sleep(100)
        }
        fail("Missing $text, visible: ${all().mapNotNull { it.text ?: it.contentDescription }}")
    }
    private fun click(text: String) {
        val deadline = SystemClock.uptimeMillis() + 8_000
        while (SystemClock.uptimeMillis() < deadline) {
            val nodes = all()
            val button = nodes.filter { it.text?.toString() == text || it.contentDescription?.toString() == text }
                .firstNotNullOfOrNull { node -> generateSequence(node) { it.parent }.firstOrNull { it.isClickable } }
            if (button != null && button.isEnabled && button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                inst.waitForIdleSync()
                return
            }
            if (button == null) nodes.firstOrNull { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            SystemClock.sleep(150)
        }
        fail("Missing clickable $text, visible: ${all().mapNotNull { it.text ?: it.contentDescription }}")
    }
    private fun screenshot(name: String) {
        inst.waitForIdleSync(); SystemClock.sleep(300)
        val image = requireNotNull(inst.uiAutomation.takeScreenshot())
        File(inst.targetContext.cacheDir, name).outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
    private fun verifySavedOverview(section: RemoteAgentSettingsSection, timeouts: Int, readError: Exception? = null) {
        val client = EditableSection(section.wire, timeouts, readError)
        val activity = foregroundUiTestActivity()
        val closed = AtomicInteger()
        val isModel = section == RemoteAgentSettingsSection.MODEL
        val pricing = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, { PricingRecord(JSONObject()) })
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, { closed.incrementAndGet() }, client, handlesRootBack = false) { editor ->
                    activity.ModelPickerSheet(editor.models, editor.key, editor.thinking, null, null, agentSettings = true, pricingState = pricing,
                        onDismiss = editor.cancel, onCommit = editor.save, allowsInheritedOverride = editor.inherited)
                }
            } } }
            click(section.title)
            click(if (isModel) "新模型" else "协作助手")
            click(if (isModel) L10n.source("保存") else "保存")
            if (timeouts == 2) {
                waitText("读取超时，请确认电脑在线后重试。")
                waitText("助手设置")
                waitText("设置已保存")
                assertEquals(2, client.readsAfterSave.get())
                if (readError is RemoteApiException && readError.httpStatus == 504) {
                    screenshot("agent-settings-timeout-android.png")
                }
                click("重新检查")
            }
            waitText("设置已保存")
            waitText("助手设置")
            waitText(if (isModel) "新模型" else "1 位")
            assertTrue(all().none { it.text?.toString() == "重新检查" })
            assertEquals(timeouts + 1, client.readsAfterSave.get())
            assertEquals(1, client.updates.get())
            click("返回")
            assertEquals(1, closed.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun savedOverviewClosesOnFirstBack() = verifySavedOverview(RemoteAgentSettingsSection.COLLABORATION, 0)
    @Test fun savedModelRefreshesOnOverviewAfterTimeout() = verifySavedOverview(RemoteAgentSettingsSection.MODEL, 1)
    @Test fun savedCollaboratorsRetryFromOverviewAfterTwoTimeouts() = verifySavedOverview(RemoteAgentSettingsSection.COLLABORATION, 2)

    @Test fun http408RetriesOnce() = verifySavedOverview(RemoteAgentSettingsSection.MODEL, 1, RemoteApiException(408, -1, "Request failed"))
    @Test fun http504AllowsManualReadRetry() = verifySavedOverview(RemoteAgentSettingsSection.COLLABORATION, 2, RemoteApiException(504, -1, "Request failed"))

    @Test fun nonJson408RetriesOnce() = verifySavedOverview(
        RemoteAgentSettingsSection.MODEL, 1, RemoteTimeoutResponseException(408, IllegalArgumentException("Empty body")),
    )

    @Test fun rejectedSaveReopensEditorAndExpiredPreviewStaysOnOverview() {
        val client = EditableSection("collaboration", 0, rejectFirstUpdate = true, savedLifetimeMs = 1500)
        val activity = foregroundUiTestActivity()
        val closed = AtomicInteger()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, { closed.incrementAndGet() }, client)
            } } }
            repeat(2) { attempt ->
                click("协作成员")
                click("协作助手")
                click("保存")
                if (attempt == 0) waitText("设置已在电脑端更新，请刷新后再保存。")
            }
            waitText("1 位")
            val deadline = SystemClock.uptimeMillis() + 8_000
            while (all().any { it.text?.toString() == "1 位" } && SystemClock.uptimeMillis() < deadline) {
                SystemClock.sleep(100)
            }
            assertTrue(all().none { it.text?.toString() == "1 位" })
            waitText("设置已保存")
            waitText("助手设置")
            click("返回")
            assertEquals(1, closed.get())
            assertEquals(2, client.updates.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun reopeningUnconfirmedSaveChecksOriginalReceipt() {
        val settings = EditableSection("collaboration", 0)
        val polls = AtomicInteger()
        val client = object : AgentSettingsClient by settings {
            @Volatile var receipt: JSONObject? = null

            override fun submitAgentSettings(deviceId: String, agentId: String, request: JSONObject): JSONObject {
                val result = settings.submitAgentSettings(deviceId, agentId, request)
                if (request.getString("type") == "update") {
                    receipt = result
                    throw java.net.SocketTimeoutException()
                }
                return result
            }

            override fun agentSettingsOperation(id: String): JSONObject {
                val result = requireNotNull(receipt)
                assertEquals(result.getString("operationId"), id)
                if (polls.incrementAndGet() == 1) throw java.io.IOException()
                return result
            }
        }
        val activity = foregroundUiTestActivity()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, {}, client)
            } } }
            click("协作成员")
            click("协作助手")
            click("保存")
            waitText("保存结果尚未确认，请刷新以继续检查。")
            click("助手身份")
            waitText("身份正文")
            click("返回")
            click("协作成员")
            waitText("设置已保存")
            waitText("1 位")
            assertEquals(1, settings.updates.get())
            assertEquals(2, polls.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun lateSaveReceiptPreservesIdentityAndUpdatesOverview() {
        val release = CountDownLatch(1)
        val client = EditableSection("collaboration", 2, readError = RemoteTimeoutResponseException(504, IllegalArgumentException("Non-JSON body")), releaseReceipt = release)
        val activity = foregroundUiTestActivity()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, {}, client)
            } } }
            click("协作成员")
            click("协作助手")
            click("保存")
            waitText("正在等待电脑确认保存…")
            click("助手身份")
            waitText("身份正文")
            release.countDown()
            click("返回")
            waitText("读取超时，请确认电脑在线后重试。")
            waitText("设置已保存")
            click("重新检查")
            waitText("1 位")
            assertEquals(3, client.readsAfterSave.get())
            assertEquals(1, client.updates.get())
        } finally {
            release.countDown()
            inst.runOnMainSync { activity.finish() }
        }
    }

    @Test fun settingsReadAfterTemporaryServiceFailureChecksCapabilitiesBeforeReading() {
        val activity = foregroundUiTestActivity()
        val ready = Fixture().apply { capabilities.set(2) }
        val attempts = AtomicInteger()
        val client = object : AgentSettingsClient by ready {
            override fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject {
                if (attempts.incrementAndGet() == 1) throw RemoteApiException(503, 47200, "fixture")
                return ready.agentSettingsCapabilities(deviceId, agentId)
            }
        }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, {}, client)
            } } }
            click("助手身份")
            waitText("设置同步暂时不可用")
            waitText("设置服务暂未就绪，请稍后重新检查。")
            assertEquals(0, ready.reads.get())
            assertEquals(1, attempts.get())
            click("重新检查")
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
            assertEquals(2, attempts.get())
            assertEquals(1, ready.reads.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun settingsUnavailableRevokedUnsupportedAndRestoredHaveDifferentGuidance() {
        val activity = foregroundUiTestActivity()
        val ready = Fixture().apply { capabilities.set(2) }
        val failures = java.util.concurrent.ConcurrentLinkedQueue(listOf(
            RemoteApiException(503, 47200, "fixture"), RemoteApiException(403, 47202, "fixture"),
            RemoteApiException(409, 47017, "fixture")))
        val client = object : AgentSettingsClient by ready {
            override fun agentSettingsCapabilities(deviceId: String, agentId: String): JSONObject {
                failures.poll()?.let { throw it }
                return ready.agentSettingsCapabilities(deviceId, agentId)
            }
        }
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                AgentSettingsScreen(AgentSettingsRequest("fixture", "d", "main", "Lobster", null, null),
                    AppLanguage.SIMPLIFIED_CHINESE, {}, client)
            } } }
            click("助手身份")
            for (expected in listOf("设置同步暂时不可用", "设置访问权限已失效", "电脑端暂不支持设置同步")) {
                waitText(expected)
                assertEquals(0, ready.reads.get())
                click("重新检查")
            }
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
            assertEquals(1, ready.reads.get())
        } finally { inst.runOnMainSync { activity.finish() } }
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
            assertEquals(Configuration.ORIENTATION_LANDSCAPE, activity.resources.configuration.orientation)
            inst.runOnMainSync { activity.onBackPressedDispatcher.onBackPressed() }
            click("助手身份")
            waitText("如需修改，请在与这个 Agent 的对话中告诉它你的要求。")
        } finally {
            inst.runOnMainSync { activity.requestedOrientation = original; activity.finish() }
        }
    }

}
