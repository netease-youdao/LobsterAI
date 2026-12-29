package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Color
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicIntegerArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ProfileAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun narrowProfilePlanIsReadOnlyAndOtherEntriesKeepTheirCallbacks() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        val clicks = AtomicIntegerArray(7)
        val versionLabel = "当前版本 ${BuildConfig.VERSION_NAME}"
        try {
            listOf(false, true).forEachIndexed { iteration, dark ->
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                Surface(color = androidx.compose.material3.MaterialTheme.colorScheme.background) {
                                    ProfileOverview(modifier = Modifier.width(320.dp).height(700.dp).padding(top = 48.dp),
                                        name = "测试用户名称用于验证窄屏显示", language = "跟随系统",
                                        balanceLabel = "可用积分", planName = "体验版", subscription = null, languageLabel = "语言",
                                        privacyLabel = "隐私与权限", logoutLabel = "退出登录",
                                        onLanguage = { clicks.incrementAndGet(0) },
                                        onPrivacy = { clicks.incrementAndGet(1) }, onAbout = { clicks.incrementAndGet(2) },
                                        availableAppVersion = if (dark) "1.10.0" else null,
                                        onVersion = { clicks.incrementAndGet(6) }, onLogout = { clicks.incrementAndGet(3) }, onUsage = { clicks.incrementAndGet(4) },
                                        beforeClearCache = { throw AssertionError("Dismissing the dialog cleared the cache") },
                                        languageCode = AppLanguage.SIMPLIFIED_CHINESE, onAccountClosure = { clicks.incrementAndGet(5) }) {
                                        androidx.compose.material3.Text("12345", style = ProfileVisuals.balance)
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync()
                fun find(node: AccessibilityNodeInfo?, label: String, clickable: Boolean = true): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                        if (!clickable) return node
                        var target: AccessibilityNodeInfo = node
                        while (!target.isClickable) target = target.parent ?: return null
                        return target
                    }
                    for (i in 0 until node.childCount) find(node.getChild(i), label, clickable)?.let { return it }
                    return null
                }
                fun scrollForward(node: AccessibilityNodeInfo?): Boolean {
                    if (node == null) return false
                    if (node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
                    return (0 until node.childCount).any { scrollForward(node.getChild(it)) }
                }
                fun awaitNode(label: String, clickable: Boolean = true): AccessibilityNodeInfo {
                    val deadline = SystemClock.uptimeMillis() + 3000
                    while (SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        val root = automation.rootInActiveWindow
                        find(root, label, clickable)?.let { return it }
                        if (label in listOf("隐私与权限", "关于LobsterAI", versionLabel, "退出登录", "账号注销")) scrollForward(root)
                        SystemClock.sleep(50)
                    }
                    throw AssertionError("Missing profile entry: $label")
                }
                val plan = awaitNode("体验版", clickable = false)
                assertTrue("Plan name must not expose a click action", find(plan, "体验版") == null)
                val barRows = mutableListOf<Int>()
                if (!dark) instrumentation.runOnMainSync {
                    val decor = activity.window.decorView
                    val insets = requireNotNull(ViewCompat.getRootWindowInsets(decor))
                    val status = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
                    val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
                    if (status > 0) barRows += status / 2
                    if (nav > 0) barRows += decor.height - 1 - nav / 2
                }
                // Take the median across each row to exclude the clock, icons and gesture handle.
                fun barLevels(): List<Int> {
                    if (barRows.isEmpty()) return emptyList()
                    val bitmap = requireNotNull(automation.takeScreenshot())
                    return try {
                        barRows.map { y ->
                            (1..39).map { i -> Color.red(bitmap.getPixel(i * bitmap.width / 40, y)) }.sorted()[19]
                        }
                    } finally { bitmap.recycle() }
                }
                val before = barLevels()
                assertTrue(awaitNode("清理缓存").performAction(AccessibilityNodeInfo.ACTION_CLICK))
                listOf("对话缓存", "文件缓存", "临时文件").forEach { awaitNode(it, clickable = false) }
                val expected = before.map { it * .64f }
                // System bar compositing can differ slightly across Android versions.
                fun matchesScrim(levels: List<Int>) =
                    levels.indices.all { kotlin.math.abs(levels[it] - expected[it]) <= 8 }
                val deadline = SystemClock.uptimeMillis() + 3000
                var actual = barLevels()
                while (!matchesScrim(actual) &&
                    SystemClock.uptimeMillis() < deadline) {
                    SystemClock.sleep(80)
                    actual = barLevels()
                }
                assertTrue("System bars should share the cache scrim: before=$before after=$actual",
                    matchesScrim(actual))
                instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
                instrumentation.waitForIdleSync()
                listOf("可用积分", "语言", "隐私与权限", "关于LobsterAI", versionLabel, "退出登录", "账号注销").forEach { label ->
                    val node = awaitNode(label)
                    if (label == versionLabel && android.os.Build.VERSION.SDK_INT >= 30) {
                        assertEquals(dark, node.stateDescription?.contains("1.10.0") == true)
                    }
                    assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                }
                instrumentation.waitForIdleSync()
                while (scrollForward(automation.rootInActiveWindow)) {
                    instrumentation.waitForIdleSync()
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    if (awaitNode("账号注销").isVisibleToUser) break
                }
                for (hidden in listOf("触感反馈", "模型与计费", "会话历史", "存储空间")) {
                    org.junit.Assert.assertNull(hidden, find(automation.rootInActiveWindow, hidden, clickable = false))
                }
                repeat(clicks.length()) { assertEquals(iteration + 1, clicks.get(it)) }
                if (InstrumentationRegistry.getArguments().getString("captureProfile") == "true") {
                    val screenshot = automation.takeScreenshot()
                    try {
                        java.io.File(instrumentation.targetContext.cacheDir, "profile-${if (dark) "dark" else "light"}.png")
                            .outputStream().use { screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                    } finally { screenshot.recycle() }
                }
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
