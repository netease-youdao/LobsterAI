package com.youdao.lobsterai

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class AppUpdatePromptTest {
    @get:Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun waitsForFocusAndOnlyOpensUpdateOnConfirmation() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val focused = mutableStateOf(false)
        val pending = mutableStateOf<String?>("1.10.0")
        val opens = AtomicInteger()
        fun find(label: String): AccessibilityNodeInfo? {
            val ui = inst.uiAutomation
            if (android.os.Build.VERSION.SDK_INT >= 33) ui.clearCache()
            fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                if (node == null || node.text?.toString() == label) return node
                for (index in 0 until node.childCount) search(node.getChild(index))?.let { return it }
                return null
            }
            return search(ui.rootInActiveWindow)
        }
        fun tap(label: String) {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < deadline) {
                var node = find(label)
                while (node != null && !node.isClickable) node = node.parent
                if (node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
                    inst.waitForIdleSync()
                    return
                }
                SystemClock.sleep(60)
            }
            fail("Missing action $label")
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        pending.value?.let { version ->
                            AppUpdatePrompt(version, AppLanguage.ENGLISH, focused.value,
                                onDismiss = { pending.value = null }, onUpdate = { opens.incrementAndGet() })
                        }
                    }
                }
            }
            inst.waitForIdleSync()
            SystemClock.sleep(400)
            assertNull(find("Update Now"))
            inst.runOnMainSync { focused.value = true }
            tap("Not Now")
            assertNull(pending.value)
            assertEquals(0, opens.get())
            inst.runOnMainSync { pending.value = "1.11.0" }
            tap("Update Now")
            assertNull(pending.value)
            assertEquals(1, opens.get())
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }
}
