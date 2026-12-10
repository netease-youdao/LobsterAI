package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ModelPickerPricingUiTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun presetRatesBadgesAndCustomIsolationInBothThemes() {
        val inst = InstrumentationRegistry.getInstrumentation(); val context = inst.targetContext
        val activity = foregroundUiTestActivity()
        val prefs = context.getSharedPreferences("model-prices-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val models = listOf("yd-fast" to "快速", "yd-ultra" to "旗舰", "free" to "Free Model", "priority" to "Priority Model", "promo" to "Promo Model").map { (id, name) ->
            RemoteModelCatalogItem(id,"1",RemoteModelSource.SUBSCRIPTION,name,null,true,false,false,listOf("off","high"),"off",id)
        } + RemoteModelCatalogItem("custom","1",RemoteModelSource.CUSTOM,"Local Chat","custom-provider",true,false,false,emptyList(),null,"yd-fast")
        val ui = inst.uiAutomation
        fun nodes(n: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (n == null) emptyList() else listOf(n) + (0 until n.childCount).flatMap { nodes(n.getChild(it)) }
        fun all(): List<AccessibilityNodeInfo> { ui.clearCache(); return nodes(ui.rootInActiveWindow) }
        fun text(label: String) = all().any { it.text?.toString() == label || it.contentDescription?.toString() == label }
        fun click(label: String) {
            var node = all().first { it.text?.toString() == label || it.contentDescription?.toString() == label }
            while (!node.isClickable) node = node.parent ?: error(label)
            assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK)); inst.waitForIdleSync(); SystemClock.sleep(400)
        }
        try {
            for (dark in listOf(false,true)) {
                var committed: String? = null
                val state = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, {
                    PricingRecord(JSONObject("""{"textModels":[{"modelId":"free","costMultiplier":0,"limitedFreeActive":true},{"modelId":"priority","costMultiplier":1.35,"subscriptionPriority":true,"customTag":{"text":"限时85折","textEn":"15% off"}},{"modelId":"promo","customTag":{"text":"限时6折","textEn":"40% off"}}]}"""))
                }, { parsePresetPrices(JSONArray("""[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0.18},{"modelId":"yd-ultra","presetId":"ultimate","costMultiplier":2.37}]""")) })
                inst.runOnMainSync {
                    appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                    activity.setContent { LobsterTheme(appearance) {
                        activity.ModelPickerSheet(models,models.first().key,null,"__inherit_agent__","跟随 Agent 默认配置",pricingState=state,onDismiss={},onCommit={ key, _ -> committed=key })
                    } }
                }
                inst.waitForIdleSync(); SystemClock.sleep(900)
                assertTrue(text("x0.18")); assertTrue(text("x2.37")); assertTrue(text("x0.00")); assertTrue(text("x1.35"))
                assertTrue(text("限时免费") || text("Limited-time free")); assertTrue(text("订阅优先") || text("Subscription priority"))
                assertTrue(text("限时85折") || text("15% off"))
                assertTrue(text("限时6折") || text("40% off"))
                val image = ui.takeScreenshot()
                File(context.cacheDir,"model-prices-${if(dark) "dark" else "light"}.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG,100,it) }; image.recycle()
                click("旗舰")
                click(L10n.source("自定义模型"))
                assertTrue(text("Local Chat")); assertFalse(text("x0.18"))
                assertFalse(text("custom-provider"))
                val customLabel = L10n.source("自定义模型")
                assertTrue(all().any { it.isHeading && it.text?.toString() == customLabel })
                val customImage = ui.takeScreenshot()
                File(context.cacheDir, "model-custom-${if (dark) "dark" else "light"}.png").outputStream().use {
                    customImage.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                customImage.recycle()
                fun search(query: String, expectedLabel: String) {
                    val field = all().first { it.isEditable }
                    val args = android.os.Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, query)
                    }
                    assertTrue(field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
                    val deadline = SystemClock.uptimeMillis() + 5000
                    while (!text(expectedLabel) && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
                    assertTrue("Missing search result: $expectedLabel", text(expectedLabel))
                }
                search("missing-provider", L10n.source("没有找到匹配的模型"))
                assertFalse(text("Local Chat"))
                search("custom-provider", "Local Chat")
                assertTrue(text("Local Chat"))
                search("", customLabel)
                click(L10n.source("套餐模型"))
                assertEquals("yd-ultra@1", committed)
                click(L10n.source("跟随 Agent 默认配置"))
                assertEquals("__inherit_agent__", committed)
            }
        } finally { inst.runOnMainSync { activity.finish() }; prefs.edit().clear().commit() }
    }
}
