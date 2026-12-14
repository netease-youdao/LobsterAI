package com.youdao.lobsterai

import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Exercise the real popup and keyboard without invoking the SMS provider. */
@RunWith(AndroidJUnit4::class)
class LoginPhoneRegionInteractionTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val automation get() = instrumentation.uiAutomation

    private fun find(root: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (root == null) return null
        if (root.text?.toString() == label || root.contentDescription?.toString() == label) return root
        for (i in 0 until root.childCount) find(root.getChild(i), label)?.let { return it }
        return null
    }

    private fun node(label: String): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            if (Build.VERSION.SDK_INT >= 33) automation.clearCache()
            find(automation.rootInActiveWindow, label)?.let { return it }
            SystemClock.sleep(50)
        }
        error("Missing control: $label")
    }

    private fun click(label: String) {
        val bounds = Rect().also { node(label).getBoundsInScreen(it) }
        assertFalse(bounds.isEmpty)
        val start = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action,
                bounds.exactCenterX(), bounds.exactCenterY(), 0)
            try { instrumentation.sendPointerSync(event) } finally { event.recycle() }
        }
        instrumentation.waitForIdleSync()
    }

    @Test fun switchingRegionsKeepsFieldPositionAndRevalidatesWithoutLosingFocus() {
        val activity = foregroundUiTestActivity()
        val region = mutableStateOf(LoginPhoneRegion.MAINLAND)
        val input = mutableStateOf("81234567")
        val submitted = mutableStateOf<String?>(null)
        fun prefix() = L10n.source("选择国家或地区") + " " + L10n.source(region.value.label) + " +" + region.value.prefix
        fun bounds(label: String) = Rect().also { node(label).getBoundsInScreen(it) }
        fun keyboardVisible(): Boolean {
            var visible = false
            instrumentation.runOnMainSync {
                visible = ViewCompat.getRootWindowInsets(activity.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true
            }
            return visible
        }
        fun select(choice: LoginPhoneRegion) {
            click(prefix())
            SystemClock.sleep(400)
            val target = L10n.source(choice.label) + " +" + choice.prefix
            // Small screens scroll the list instead of covering the anchor or keyboard.
            val selected = node(L10n.source(region.value.label) + " +" + region.value.prefix)
            if (find(automation.rootInActiveWindow, target) == null) {
                val list = generateSequence(selected) { it.parent }.firstOrNull { it.isScrollable }
                list?.performAction(if (choice.ordinal > region.value.ordinal) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                    else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
                SystemClock.sleep(400)
            }
            click(target)
            SystemClock.sleep(250)
            assertEquals(choice, region.value)
            assertEquals("81234567", input.value)
        }
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        LoginPhonePage(input.value, false, null, { input.value = it },
                            { submitted.value = requireNotNull(region.value.loginNumber(input.value)) }, {},
                            region.value, { region.value = it })
                    }
                }
            }
            val phone = L10n.source("手机号")
            val send = L10n.source("获取验证码")
            node(L10n.source("清除"))
            SystemClock.sleep(500)
            val keyboardWasVisible = keyboardVisible()
            val initial = bounds(phone)
            val anchor = bounds(prefix())
            click(send)
            assertNull(submitted.value)
            for (choice in LoginPhoneRegion.entries.drop(1) + LoginPhoneRegion.MAINLAND + LoginPhoneRegion.SINGAPORE) {
                select(choice)
                assertEquals(keyboardWasVisible, keyboardVisible())
                assertEquals(anchor, bounds(prefix()))
                assertEquals(initial, bounds(phone))
                // The clear button exists only for a non-empty, focused phone field.
                node(L10n.source("清除"))
            }
            click(L10n.source("手机号登录"))
            SystemClock.sleep(500)
            assertFalse(keyboardVisible())
            select(LoginPhoneRegion.HONG_KONG)
            assertFalse(keyboardVisible())
            click(phone)
            SystemClock.sleep(500)
            assertEquals(keyboardWasVisible, keyboardVisible())
            click(send)
            assertEquals("852-81234567", submitted.value)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
