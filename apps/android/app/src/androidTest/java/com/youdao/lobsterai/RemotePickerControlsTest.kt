package com.youdao.lobsterai

import android.content.Intent
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemotePickerControlsTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun switchAndDonePreserveAccessibilityAndDisabledCallbacks() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val toggles = AtomicInteger()
        val commits = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    var checked by remember { mutableStateOf(false) }
                    LobsterTheme {
                        Surface {
                            Column(Modifier.padding(64.dp)) {
                                LobsterSwitch(checked, L10n.source("思考模式")) {
                                    checked = it
                                    toggles.incrementAndGet()
                                }
                                RemotePickerDoneButton(onClick = { commits.incrementAndGet() }, enabled = checked)
                            }
                        }
                    }
                }
            }
            fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                    var target: AccessibilityNodeInfo = node
                    while (!target.isClickable) target = target.parent ?: return null
                    return target
                }
                for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
                return null
            }
            fun action(label: String, ready: (AccessibilityNodeInfo) -> Boolean = { true }): AccessibilityNodeInfo {
                instrumentation.waitForIdleSync()
                val deadline = SystemClock.uptimeMillis() + 3000
                while (SystemClock.uptimeMillis() < deadline) {
                    if (Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    find(automation.rootInActiveWindow, L10n.source(label))?.takeIf(ready)?.let { return it }
                    SystemClock.sleep(50)
                }
                error("Missing picker control: $label")
            }
            assertFalse(action("完成") { !it.isEnabled }.isEnabled)
            action("完成").performAction(AccessibilityNodeInfo.ACTION_CLICK)
            instrumentation.waitForIdleSync()
            assertEquals(0, commits.get())
            val toggle = action("思考模式")
            assertTrue(toggle.isCheckable)
            assertFalse(toggle.isChecked)
            assertTrue(toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertEquals(1, toggles.get())
            assertTrue(action("思考模式") { it.isChecked }.isChecked)
            assertTrue(action("完成") { it.isEnabled }.isEnabled)
            assertTrue(action("完成").performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertEquals(1, commits.get())
            assertTrue(action("思考模式").performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertEquals(2, toggles.get())
            assertFalse(action("完成") { !it.isEnabled }.isEnabled)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
