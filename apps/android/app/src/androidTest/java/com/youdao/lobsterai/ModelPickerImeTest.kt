package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ModelPickerImeTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun landscapeSearchLeavesRoomForResults() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val config = inst.targetContext.resources.configuration
        assumeTrue(config.smallestScreenWidthDp >= 600 && config.orientation == Configuration.ORIENTATION_LANDSCAPE)
        assumeTrue(config.fontScale < 1.5f && config.keyboard == Configuration.KEYBOARD_NOKEYS)
        val activity = foregroundUiTestActivity()
        val ui = inst.uiAutomation
        val models = (1..8).map {
            RemoteModelCatalogItem("test$it", "1", RemoteModelSource.SUBSCRIPTION, "Test Model $it", null,
                true, false, false, emptyList(), null)
        } + RemoteModelCatalogItem("custom", "1", RemoteModelSource.CUSTOM, "Local", null,
            true, false, false, emptyList(), null)
        val pricing = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, { PricingRecord(JSONObject()) })
        fun nodes(n: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
            if (n == null) emptyList() else listOf(n) + (0 until n.childCount).flatMap { nodes(n.getChild(it)) }
        fun AccessibilityNodeInfo.bounds() = Rect().also { getBoundsInScreen(it) }
        fun awaitNode(predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            val deadline = SystemClock.uptimeMillis() + 5000
            do {
                if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
                nodes(ui.rootInActiveWindow).firstOrNull(predicate)?.let { return it }
                SystemClock.sleep(50)
            } while (SystemClock.uptimeMillis() < deadline)
            error("Timed out waiting for model picker layout")
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        activity.ModelPickerSheet(models, models.first().key, null, null, null,
                            pricingState = pricing, onDismiss = {}, onCommit = { _, _ -> })
                    }
                }
            }
            val custom = L10n.source("自定义模型")
            awaitNode { it.isEditable }
            ui.waitForIdle(350, 5000)
            val field = awaitNode { it.isEditable }
            assertTrue(field.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            awaitNode { it.isEditable && it.isFocused && it.bounds().width() < field.bounds().width() }
            ui.waitForIdle(350, 5000)
            val search = awaitNode { it.isEditable && it.isFocused }
            val tabs = awaitNode { it.text?.toString() == custom }.bounds()
            assertTrue(tabs.centerY() in search.bounds().top..search.bounds().bottom)
            assertTrue(search.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "Test")
            }))
            awaitNode { it.text?.toString() == L10n.source("搜索结果") }
            // The IME animation can invalidate an accessibility node between lookup and scroll.
            // Re-read the list and check the visible row rather than the action's return value.
            val deadline = SystemClock.uptimeMillis() + 5000
            while (true) {
                val list = awaitNode { it.isScrollable }
                val last = nodes(list).firstOrNull { it.text?.toString() == "Test Model 8" }
                if (last != null && !last.bounds().isEmpty && list.bounds().contains(last.bounds())) break
                assertTrue("Last model did not scroll into view", SystemClock.uptimeMillis() < deadline)
                list.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                ui.waitForIdle(350, 5000)
            }
            inst.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            awaitNode { it.isEditable && it.text?.toString() == "Test" && it.bounds().width() == field.bounds().width() }
            awaitNode {
                it.text?.toString() == custom && it.bounds().top > field.bounds().bottom
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }
}
