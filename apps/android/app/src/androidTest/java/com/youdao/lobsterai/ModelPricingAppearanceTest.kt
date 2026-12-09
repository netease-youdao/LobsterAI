package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class ModelPricingAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun pricingBrandVectorsLoadWithThePlatformPathParser() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        for (id in listOf(R.drawable.pricing_deepseek, R.drawable.pricing_happyhorse, R.drawable.pricing_kimi,
            R.drawable.pricing_minimax, R.drawable.pricing_qwen, R.drawable.pricing_volcengine, R.drawable.pricing_zhipu)) {
            assertNotNull(context.resources.getResourceEntryName(id), context.getDrawable(id))
        }
    }

    @Test fun categoriesResetViewportAndPreserveLoadedCatalogInBothThemes() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val fixture = instrumentation.context.assets.open("pricing-catalog.json").bufferedReader().use { it.readText() }
        val catalog = PricingRecord(JSONObject(fixture).getJSONObject("data"))
        val requests = AtomicInteger()
        fun find(node: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
            if (node == null) return null
            if (predicate(node)) return node
            for (i in 0 until node.childCount) find(node.getChild(i), predicate)?.let { return it }
            return null
        }
        fun node(text: String): AccessibilityNodeInfo? {
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            return find(automation.rootInActiveWindow) { it.text?.toString() == text }
        }
        fun awaitText(text: String) {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (node(text) == null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(100)
            assertNotNull("Expected visible text: $text", node(text))
        }
        fun click(text: String) {
            var target = node(text)!!
            while (!target.isClickable) target = target.parent ?: error("No clickable parent")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync(); SystemClock.sleep(200)
        }
        fun capture(name: String) {
            val bitmap = automation.takeScreenshot()
            java.io.File(instrumentation.targetContext.cacheDir, "pricing-$name.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }; bitmap.recycle()
        }
        try {
            listOf(false, true).forEach { dark ->
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration) {
                            LobsterTheme {
                                ModelPricingScreen(AppLanguage.SIMPLIFIED_CHINESE, AppConfiguration.capture(), Modifier.systemBarsPadding(),
                                    loadCatalog = { requests.incrementAndGet(); catalog })
                            }
                        }
                    }
                }
                awaitText("选择适合你的模型")
                awaitText(catalog.records("textModels").first().text("modelName")!!)
                capture(if (dark) "dark-text" else "light-text")
                val before = requests.get()
                val lastModel = catalog.records("textModels").last().text("modelName")!!
                var attempts = 0
                while (node(lastModel) == null && attempts++ < 100) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    val scroll = find(automation.rootInActiveWindow) { it.isScrollable && it.actionList.any { a -> a.id == AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } }
                    scroll?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                    SystemClock.sleep(180)
                }
                awaitText(lastModel)
                click("图片")
                awaitText("选择适合你的模型")
                awaitText(catalog.records("imageModels").first().text("modelName")!!)
                capture(if (dark) "dark-image" else "light-image")
                click("视频")
                awaitText("选择适合你的模型")
                awaitText(catalog.records("videoModels").first().text("modelName")!!)
                capture(if (dark) "dark-video" else "light-video")
                assertEquals("Changing tabs must not fetch again", before, requests.get())
                click("文本")
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
