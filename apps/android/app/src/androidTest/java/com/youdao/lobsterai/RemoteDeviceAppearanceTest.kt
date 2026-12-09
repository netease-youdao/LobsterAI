package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteDeviceAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun compactDialogAndDeviceControlsPreserveCallbacksAcrossThemesAndLargeText() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        val confirms = AtomicInteger()
        val dismissals = AtomicInteger()
        val disabledClicks = AtomicInteger()
        try {
            listOf("light" to 1f, "dark" to 1f, "large" to 1.6f).forEachIndexed { index, (variant, scale) ->
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val density = LocalDensity.current
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (variant == "light") Configuration.UI_MODE_NIGHT_NO else Configuration.UI_MODE_NIGHT_YES
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, scale)) {
                            var visible by remember(variant) { mutableStateOf(true) }
                            LobsterTheme {
                                Surface(color = MaterialTheme.colorScheme.background) {
                                    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())
                                        .padding(horizontal = 20.dp, vertical = 40.dp),
                                        verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                        Text("设备管理", fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                                        RemoteDeviceButton("打开确认", RemoteDeviceButtonStyle.SECONDARY) { visible = true }
                                        RemoteDeviceButton("执行中", RemoteDeviceButtonStyle.SECONDARY,
                                            enabled = false) { disabledClicks.incrementAndGet() }
                                        Surface(shape = RoundedCornerShape(12.dp),
                                            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)) {
                                            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                                                RemoteDeviceSummary("此设备", "ANDROID · A70F59", "当前设备 · 在线",
                                                    RemoteDevicePalette.online, LobsterIconName.Devices, mobile = true)
                                            }
                                        }
                                        Surface(shape = RoundedCornerShape(12.dp),
                                            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)) {
                                            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                                RemoteDeviceSummary("BIH-L-X18687.local", "LobsterAI", "已连接",
                                                    RemoteDevicePalette.online, LobsterIconName.Computer,
                                                    selected = true, selectedLabel = "已选择", onSelect = {})
                                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                                    RemoteDeviceButton("撤销手机授权", RemoteDeviceButtonStyle.SECONDARY) { visible = true }
                                                    RemoteDeviceButton("移除连接", RemoteDeviceButtonStyle.DESTRUCTIVE) { visible = true }
                                                }
                                            }
                                        }
                                        RemoteDeviceSummary("离线电脑", "LobsterAI", "电脑离线 · 已授权",
                                            RemoteDevicePalette.secondary, LobsterIconName.Computer)
                                        RemoteDeviceSummary("等待恢复的 App", "ANDROID · B12345", "暂时断线，等待恢复",
                                            RemoteDevicePalette.waiting, LobsterIconName.Devices, mobile = true)
                                    }
                                    if (visible) RemoteDeviceConfirmationDialog(
                                        title = "撤销手机授权？",
                                        message = "撤销后，这台手机将无法继续读取或控制“BIH-L-X18687.local”。",
                                        confirmLabel = "撤销", cancelLabel = "取消",
                                        onDismissRequest = { dismissals.incrementAndGet(); visible = false },
                                        onConfirm = { confirms.incrementAndGet(); visible = false },
                                    )
                                }
                            }
                        }
                    }
                }
                fun find(node: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString() == text || node.contentDescription?.toString() == text) {
                        var target = node
                        while (!target!!.isClickable) target = target.parent ?: return null
                        return target
                    }
                    for (i in 0 until node.childCount) find(node.getChild(i), text)?.let { return it }
                    return null
                }
                fun action(label: String): AccessibilityNodeInfo {
                    val deadline = SystemClock.uptimeMillis() + 4000
                    while (SystemClock.uptimeMillis() < deadline) {
                        instrumentation.waitForIdleSync()
                        if (Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        find(automation.rootInActiveWindow, label)?.let { return it }
                        SystemClock.sleep(50)
                    }
                    error("Missing device control: $label ($variant)")
                }
                fun screenshot(name: String) {
                    instrumentation.waitForIdleSync()
                    // Accessibility becomes ready before the system window fade finishes.
                    SystemClock.sleep(350)
                    val bitmap = automation.takeScreenshot() ?: error("Screenshot unavailable")
                    File(instrumentation.targetContext.getExternalFilesDir(null), "device-ui-$variant-$name.png")
                        .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    bitmap.recycle()
                }
                val cancel = action("取消")
                val confirm = action("撤销")
                val cancelBounds = Rect().also(cancel::getBoundsInScreen)
                val confirmBounds = Rect().also(confirm::getBoundsInScreen)
                assertFalse("Actions overlap", Rect.intersects(cancelBounds, confirmBounds))
                assertTrue(cancelBounds.height() > 0 && confirmBounds.height() > 0)
                if (scale < 1.4f) {
                    assertTrue("Cancel stays left", cancelBounds.centerX() < confirmBounds.centerX())
                    assertEquals(cancelBounds.centerY(), confirmBounds.centerY())
                    assertTrue(kotlin.math.abs(cancelBounds.width() - confirmBounds.width()) <= 1)
                } else {
                    assertTrue("Large text stacks cancel above confirm", cancelBounds.bottom <= confirmBounds.top)
                }
                screenshot("dialog")
                assertTrue(cancel.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                action("打开确认")
                assertEquals(index + 1, dismissals.get())
                assertEquals(index, confirms.get())
                val disabled = action("执行中")
                assertFalse(disabled.isEnabled)
                disabled.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                instrumentation.waitForIdleSync()
                assertEquals(0, disabledClicks.get())
                screenshot("page")
                assertTrue(action("打开确认").performAction(AccessibilityNodeInfo.ACTION_CLICK))
                assertTrue(action("撤销").performAction(AccessibilityNodeInfo.ACTION_CLICK))
                action("打开确认")
                assertEquals(index + 1, confirms.get())
                assertEquals(index + 1, dismissals.get())
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
