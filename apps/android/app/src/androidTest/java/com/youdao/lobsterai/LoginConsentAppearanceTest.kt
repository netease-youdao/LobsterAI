package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class LoginConsentAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    private fun button(label: String, enabled: Boolean? = null): AccessibilityNodeInfo {
        fun find(root: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (root == null) return null
            if (root.text?.toString() == label) {
                var target = root
                while (!target!!.isClickable) target = target.parent ?: return null
                return target
            }
            for (index in 0 until root.childCount) find(root.getChild(index))?.let { return it }
            return null
        }
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            instrumentation.waitForIdleSync()
            if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
            find(instrumentation.uiAutomation.rootInActiveWindow)?.let {
                if (enabled == null || it.isEnabled == enabled) return it
            }
            SystemClock.sleep(50)
        }
        error("Missing button: $label")
    }

    @Test fun lightDarkAndLargeTextKeepActionsReachableAndRespectDisabledState() {
        for (dark in listOf(false, true)) for (large in listOf(false, true)) {
            val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
                MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
            val enabled = mutableStateOf(false)
            val accepts = AtomicInteger()
            val declines = AtomicInteger()
            try {
                instrumentation.runOnMainSync { activity.setContent {
                    val density = LocalDensity.current
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            (if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO)
                    }
                    CompositionLocalProvider(LocalConfiguration provides configuration,
                        LocalDensity provides Density(density.density, if (large) 1.8f else 1f)) {
                        LobsterTheme {
                            LoginConsentDialog(enabled.value, {}, {},
                                { declines.incrementAndGet() }, { accepts.incrementAndGet() })
                        }
                    }
                } }
                val confirm = button("同意并登录")
                assertFalse("Unavailable login must stay disabled", confirm.isEnabled)
                confirm.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                instrumentation.waitForIdleSync()
                assertEquals(0, accepts.get())
                val reject = button("不同意")
                val confirmBounds = Rect().also { confirm.getBoundsInScreen(it) }
                val rejectBounds = Rect().also { reject.getBoundsInScreen(it) }
                assertFalse(confirmBounds.isEmpty)
                assertFalse(rejectBounds.isEmpty)
                if (large) assertTrue("Large text must stack actions", rejectBounds.bottom <= confirmBounds.top)
                else {
                    assertTrue("Decline must be left of confirm", rejectBounds.right <= confirmBounds.left)
                    assertEquals(rejectBounds.centerY(), confirmBounds.centerY())
                }
                assertTrue(reject.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                instrumentation.waitForIdleSync()
                assertEquals(1, declines.get())
                instrumentation.runOnMainSync { enabled.value = true }
                assertTrue(button("同意并登录", enabled = true).isEnabled)
                val screenshot = instrumentation.uiAutomation.takeScreenshot()
                try {
                    java.io.File(instrumentation.targetContext.cacheDir, "consent-${if (dark) "dark" else "light"}-${if (large) "large" else "normal"}.png")
                        .outputStream().use { screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                } finally { screenshot.recycle() }
                assertTrue(button("同意并登录").performAction(AccessibilityNodeInfo.ACTION_CLICK))
                instrumentation.waitForIdleSync()
                assertEquals(1, accepts.get())
            } finally { instrumentation.runOnMainSync { activity.finish() } }
        }
    }
}
