package com.youdao.lobsterai

import android.content.ContextWrapper
import android.content.res.Configuration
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
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

class StorageAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun cleanupConfirmationAndLargeTextKeepWorking() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val name = "storage-ui-${UUID.randomUUID()}.sqlite"
        val root = File(context.cacheDir, "storage-ui-${UUID.randomUUID()}").apply { mkdirs() }
        val isolated = object : ContextWrapper(context) { override fun getCacheDir() = root }
        val store = RemoteSessionCache(context, name)
        val activity = foregroundUiTestActivity()
        val clears = AtomicInteger()
        fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == label || node.contentDescription?.toString() == label ||
                (label == "清理全部缓存" && node.text?.toString()?.startsWith("清理全部缓存 ·") == true)) return node
            repeat(node.childCount) { find(node.getChild(it), label)?.let { found -> return found } }
            return null
        }
        fun scroll(node: AccessibilityNodeInfo?): Boolean {
            if (node == null) return false
            if (node.isScrollable && node.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) return true
            repeat(node.childCount) { if (scroll(node.getChild(it))) return true }
            return false
        }
        fun click(label: String) {
            val end = SystemClock.uptimeMillis() + 8000
            var clicked = false
            while (SystemClock.uptimeMillis() < end && !clicked) {
                var node = find(inst.uiAutomation.rootInActiveWindow, label)
                if (node == null || !node.isVisibleToUser) scroll(inst.uiAutomation.rootInActiveWindow)
                else {
                    while (node != null && !node.isClickable) node = node.parent
                    if (node?.isEnabled == true) clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    // A second queued confirmation must not schedule another maintenance operation.
                    if (clicked && label == "清理") node?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                }
                if (!clicked) SystemClock.sleep(100)
            }
            assertTrue("Cannot click $label", clicked)
            SystemClock.sleep(300)
            inst.waitForIdleSync()
            inst.uiAutomation.waitForIdle(200, 3000)
        }
        fun screenshot(name: String) {
            val output = File(context.getExternalFilesDir(null), name)
            inst.uiAutomation.takeScreenshot().let { bitmap -> output.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle() }
        }
        try {
            for ((index, dark) in listOf(false, true).withIndex()) {
                val file = File(root, "remote-downloads/PRODUCTION/" + "a".repeat(64) + "/" + "b".repeat(64) + ".pdf")
                    .apply { parentFile!!.mkdirs(); writeBytes(ByteArray(1_000_000)) }
                val temporary = File(root, "feedback-logs/diagnostics-${UUID.randomUUID()}.zip")
                    .apply { parentFile!!.mkdirs(); writeBytes(ByteArray(64_000)); setLastModified(1) }
                val logClears = AtomicInteger()
                store.saveSnapshot("fixture", "session", "desktop", "1", JSONObject().put("messages", "fixture"))
                inst.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, if (dark) 1.5f else 1f),
                            LocalNavigationContentTop provides 80.dp) {
                            LobsterTheme { Surface { androidx.compose.runtime.key(index) {
                                StorageSpaceScreen(isolated, AppLanguage.SIMPLIFIED_CHINESE,
                                    Modifier.fillMaxSize().navigationBarsPadding(),
                                    onClearConversations = { clears.incrementAndGet() }, databaseName = name,
                                    maintainLogs = { remove -> if (remove) logClears.incrementAndGet(); 3_000_000L })
                            } } }
                        }
                    }
                }
                // Wait for the foreground Compose tree on physical OEM devices; fixed sleeps can read the launcher cache.
                val readyBy = SystemClock.uptimeMillis() + 8000
                var summary: AccessibilityNodeInfo? = null
                while (summary == null && SystemClock.uptimeMillis() < readyBy) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                    summary = find(inst.uiAutomation.rootInActiveWindow, "可清理空间")
                    if (summary == null) SystemClock.sleep(100)
                }
                assertNotNull("Storage summary must be visible below navigation", summary)
                val summaryBounds = android.graphics.Rect()
                summary!!.getBoundsInScreen(summaryBounds)
                assertTrue("Summary clears navigation", summaryBounds.top >= (80 * context.resources.displayMetrics.density).toInt())
                assertNotNull(find(inst.uiAutomation.rootInActiveWindow,
                    "仅统计此 App 在本机可安全清理的数据，不含应用安装包。"))
                screenshot(if (dark) "storage-dark-large.png" else "storage-light.png")
                click("对话缓存 清理")
                assertNotNull(find(inst.uiAutomation.rootInActiveWindow, "清理对话缓存"))
                val cancelBounds = android.graphics.Rect()
                val clearBounds = android.graphics.Rect()
                find(inst.uiAutomation.rootInActiveWindow, "取消")!!.getBoundsInScreen(cancelBounds)
                find(inst.uiAutomation.rootInActiveWindow, "清理")!!.getBoundsInScreen(clearBounds)
                if (dark) assertTrue("Large text stacks buttons", cancelBounds.bottom <= clearBounds.top)
                else {
                    assertEquals("Default buttons share one row", cancelBounds.top, clearBounds.top)
                    assertTrue("Cancel stays on the left", cancelBounds.right < clearBounds.left)
                    assertTrue("Buttons have equal widths", kotlin.math.abs(cancelBounds.width() - clearBounds.width()) <= 2)
                }
                screenshot(if (dark) "storage-confirm-dark.png" else "storage-confirm.png")
                click("取消")
                assertNotNull(store.snapshot("fixture", "session"))
                click("对话缓存 清理")
                click("清理")
                val end = SystemClock.uptimeMillis() + 8000
                while (store.snapshot("fixture", "session") != null && SystemClock.uptimeMillis() < end) SystemClock.sleep(100)
                screenshot("storage-result.png")
                assertEquals(index * 2 + 1, clears.get())
                assertNull(store.snapshot("fixture", "session"))
                assertEquals(index * 2 + 1, clears.get())
                assertTrue(file.exists()); assertTrue(temporary.exists())
                click("清理全部缓存")
                assertNotNull(find(inst.uiAutomation.rootInActiveWindow, "清理全部缓存"))
                click("取消")
                assertTrue(file.exists()); assertTrue(temporary.exists())
                click("清理全部缓存")
                click("清理")
                val batchEnd = SystemClock.uptimeMillis() + 8000
                while ((file.exists() || temporary.exists()) && SystemClock.uptimeMillis() < batchEnd) SystemClock.sleep(100)
                assertFalse(file.exists()); assertFalse(temporary.exists())
                assertEquals("Batch clearing excludes diagnostic logs", 0, logClears.get())
                assertEquals(index * 2 + 2, clears.get())
                assertNotNull(find(inst.uiAutomation.rootInActiveWindow, "诊断日志 清除"))
                screenshot(if (dark) "storage-bottom-dark-large.png" else "storage-bottom-light.png")
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
            store.close(); context.deleteDatabase(name); root.deleteRecursively()
        }
    }
}
