package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicIntegerArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DrawerAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun narrowDrawerButtonsRemainClickableInLightAndDarkModes() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        val clicks = AtomicIntegerArray(6)
        try {
            listOf(false, true).forEachIndexed { iteration, dark ->
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val baseDensity = LocalDensity.current
                        val config = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
                        }
                        CompositionLocalProvider(LocalConfiguration provides config,
                            LocalDensity provides Density(baseDensity.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                val colors = drawerPalette()
                                Box(Modifier.fillMaxSize().background(if (dark) Color.Black else Color.White)) {
                                    Column(Modifier.width(320.dp).fillMaxHeight().windowInsetsPadding(WindowInsets.safeDrawing)) {
                                        Text("测试电脑", style = DrawerVisuals.accountTitle, color = colors.primary,
                                            modifier = Modifier.padding(24.dp))
                                        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                                            Column(verticalArrangement = Arrangement.spacedBy(DrawerVisuals.menuSpacing)) {
                                                DrawerMenuRow("新建任务", LobsterIconName.MessagePlus) { clicks.incrementAndGet(0) }
                                                DrawerMenuRow("会话历史", LobsterIconName.History) { clicks.incrementAndGet(4) }
                                                DrawerMenuRow("设备管理", LobsterIconName.Devices) { clicks.incrementAndGet(1) }
                                            }
                                            HorizontalDivider(Modifier.padding(vertical = 16.dp), color = colors.separator)
                                            Row(Modifier.padding(horizontal = 24.dp)) {
                                                Text("最近", style = DrawerVisuals.heading, color = colors.secondary)
                                            }
                                            Column(Modifier.padding(top = 12.dp),
                                                verticalArrangement = Arrangement.spacedBy(DrawerVisuals.recentRowSpacing)) {
                                                DrawerRecentTaskRow("测试任务A") { clicks.incrementAndGet(2) }
                                                repeat(4) {
                                                    DrawerRecentTaskRow("测试任务${it + 2}：用于检查长标题的单行省略效果") {}
                                                }
                                            }
                                            DrawerViewAllRow("查看全部") { clicks.incrementAndGet(5) }
                                        }
                                        DrawerAccountRow("测试用户", "专业版") { clicks.incrementAndGet(3) }
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync()
                SystemClock.sleep(300)
                fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString()?.startsWith(label) == true) {
                        var target: AccessibilityNodeInfo = node
                        while (!target.isClickable) {
                            target = target.parent ?: return null
                        }
                        return target
                    }
                    for (index in 0 until node.childCount) find(node.getChild(index), label)?.let { return it }
                    return null
                }
                listOf("新建任务", "会话历史", "设备管理", "测试任务A", "查看全部", "测试用户").forEach { label ->
                    val deadline = SystemClock.uptimeMillis() + 3000
                    var node: AccessibilityNodeInfo? = null
                    while (node == null && SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        node = find(automation.rootInActiveWindow, label)
                        if (node == null) {
                            fun scrollForward(current: AccessibilityNodeInfo?): Boolean {
                                if (current == null) return false
                                if (current.isScrollable && current.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
                                for (index in 0 until current.childCount) if (scrollForward(current.getChild(index))) return true
                                return false
                            }
                            scrollForward(automation.rootInActiveWindow)
                            SystemClock.sleep(100)
                        }
                    }
                    assertTrue("Missing clickable drawer item: $label", node != null)
                    assertTrue(node!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                }
                instrumentation.waitForIdleSync()
                repeat(6) { assertEquals(iteration + 1, clicks.get(it)) }
                if (InstrumentationRegistry.getArguments().getString("captureDrawer") == "true") {
                    val image = automation.takeScreenshot()
                    try {
                        File(instrumentation.targetContext.cacheDir, "drawer-${if (dark) "dark" else "light"}.png")
                            .outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    } finally { image.recycle() }
                }
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
