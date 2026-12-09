package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PermissionPurposeLayoutTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun permissionDescriptionsKeepSettingsReachableInBothLanguages() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        fun find(node: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
            if (node == null) return null
            if (predicate(node)) return node
            for (i in 0 until node.childCount) find(node.getChild(i), predicate)?.let { return it }
            return null
        }
        fun visibleNode(text: String): AccessibilityNodeInfo {
            repeat(25) {
                instrumentation.waitForIdleSync()
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                val root = automation.rootInActiveWindow
                val found = find(root) { it.text?.toString() == text && it.isVisibleToUser }
                if (found != null && !Rect().also(found::getBoundsInScreen).isEmpty) return found
                find(root) { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                SystemClock.sleep(100)
            }
            error("Content is unreachable: $text")
        }
        val clicks = AtomicInteger()
        try {
            for (language in listOf(AppLanguage.SIMPLIFIED_CHINESE, AppLanguage.ENGLISH)) {
                val labels = listOf("相册", "相机", "麦克风").map { L10n.source(it, language) }
                val descriptions = listOf("发送图片、视频与反馈截图", "拍摄并发送照片", "语音输入与转文字").map { L10n.source(it, language) }
                if (language == AppLanguage.ENGLISH) descriptions.forEach {
                    assertFalse("English purposes must not fall back to Chinese", Regex("[\\u4e00-\\u9fff]").containsMatchIn(it))
                }
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        CompositionLocalProvider(LocalDensity provides Density(density.density, 2f)) {
                            LobsterTheme {
                                Surface {
                                    ProfilePermissionOptions(Modifier.width(320.dp).height(560.dp),
                                        L10n.source("前往系统设置可随时开启或关闭各项权限。", language),
                                        labels, L10n.source("去设置", language), descriptions) { clicks.incrementAndGet() }
                                }
                            }
                        }
                    }
                }
                // A new language may retain the scroll position from the previous composition.
                instrumentation.waitForIdleSync()
                repeat(12) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    find(automation.rootInActiveWindow) { it.isScrollable }
                        ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
                    instrumentation.waitForIdleSync()
                }
                descriptions.forEach { description ->
                    var target = visibleNode(description)
                    while (!target.isClickable) target = target.parent ?: error("Missing settings action")
                    assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                }
            }
            assertEquals("Every permission must retain its settings action", 6, clicks.get())
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
