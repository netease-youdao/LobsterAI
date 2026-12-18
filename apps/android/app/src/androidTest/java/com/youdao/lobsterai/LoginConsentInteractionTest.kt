package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class LoginConsentInteractionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private fun find(root: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (root == null) return null
        if (root.text?.toString() == label || root.contentDescription?.toString() == label) return root
        for (index in 0 until root.childCount) find(root.getChild(index), label)?.let { return it }
        return null
    }
    private fun node(label: String): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
            find(instrumentation.uiAutomation.rootInActiveWindow, label)?.let { return it }
            SystemClock.sleep(50)
        }
        error("Missing control: $label")
    }
    private fun click(label: String) {
        // A dismissing sheet can still expose its non-clickable title for a frame.
        val deadline = SystemClock.uptimeMillis() + 5000
        do {
            if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
            var control = find(instrumentation.uiAutomation.rootInActiveWindow, label)
            while (control != null && !control.isClickable) control = control.parent
            if (control?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) {
                instrumentation.waitForIdleSync()
                return
            }
            SystemClock.sleep(50)
        } while (SystemClock.uptimeMillis() < deadline)
        error("Missing clickable control: $label")
    }
    private fun clickLink(label: String, activity: MainActivity) {
        fun linkedSpan(root: AccessibilityNodeInfo?): android.text.style.ClickableSpan? {
            if (root == null) return null
            val text = root.text as? android.text.Spanned
            text?.getSpans(0, text.length, android.text.style.ClickableSpan::class.java)?.forEach { span ->
                if (text.subSequence(text.getSpanStart(span), text.getSpanEnd(span)).toString() == label) return span
            }
            for (index in 0 until root.childCount) linkedSpan(root.getChild(index))?.let { return it }
            return null
        }
        node("同意并登录")
        if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
        val span = requireNotNull(linkedSpan(instrumentation.uiAutomation.rootInActiveWindow)) { "Missing inline link: $label" }
        instrumentation.runOnMainSync { span.onClick(activity.window.decorView) }
        instrumentation.waitForIdleSync()
    }
    @Test fun installationAndLogoutLeaveLoginUncheckedButRecreationPreservesTheChoice() {
        org.junit.Assume.assumeTrue(AccountStore(instrumentation.targetContext).read() == null)
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            // The public build starts on Home. Open the real login page without replacing its state.
            if (!LoginGateway.isAvailable) scenario.onActivity { activity ->
                val screen = MainActivity::class.java.declaredClasses.first { it.simpleName == "Screen" }
                val login = screen.enumConstants!!.first { (it as Enum<*>).name == "LOGIN_METHOD" }
                MainActivity::class.java.getDeclaredMethod("setScreen", screen)
                    .apply { isAccessible = true }.invoke(activity, login)
            }
            val unchecked = L10n.source("同意协议")
            val checked = L10n.source("已同意协议")
            assertFalse(node(unchecked).isChecked)
            click(unchecked)
            assertTrue(node(checked).isChecked)
            scenario.recreate()
            assertTrue(node(checked).isChecked)
            scenario.onActivity { activity ->
                MainActivity::class.java.getDeclaredMethod("clearSignedInState", Boolean::class.javaPrimitiveType)
                    .apply { isAccessible = true }.invoke(activity, false)
            }
            assertFalse(node(unchecked).isChecked)
            assertTrue(InstallationConsent.create(instrumentation.targetContext).accepted)
        }
    }

    @Test fun declineReadReturnAcceptAndPrecheckedContinue() {
        val target = instrumentation.targetContext
        val activity = instrumentation.startActivitySync(Intent(target, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val accepted = AtomicInteger()
        val continued = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    var agreed by remember { mutableStateOf(false) }
                    val prompt = remember { mutableStateOf(false) }
                    var document by remember { mutableStateOf<String?>(null) }
                    LobsterTheme {
                        Surface(Modifier.fillMaxSize().safeDrawingPadding()) {
                            if (document != null) Column {
                                Text(document!!)
                                TextButton(onClick = { document = null }) { Text("返回登录确认") }
                            } else LoginMethodPage(agreed, true, true, null,
                                { agreed = !agreed; accepted.incrementAndGet() },
                                { document = "隐私正文" }, { document = "协议正文" },
                                { continued.incrementAndGet() }, {}, prompt)
                        }
                    }
                }
            }
            click("手机号登录")
            click("不同意")
            assertEquals(0, accepted.get())
            assertEquals(0, continued.get())
            click("手机号登录")
            node("同意并登录")
            SystemClock.sleep(250) // Wait for the dialog window to take focus before Back.
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            node("手机号登录")
            assertEquals(0, accepted.get())
            click("手机号登录")
            clickLink("个人信息处理规则", activity)
            node("隐私正文")
            click("返回登录确认")
            node("同意并登录")
            clickLink("服务协议", activity)
            node("协议正文")
            click("返回登录确认")
            assertEquals(0, accepted.get())
            click("同意并登录")
            node("已同意协议")
            assertEquals(1, accepted.get())
            assertEquals(1, continued.get())
            click("手机号登录")
            assertEquals(1, accepted.get())
            assertEquals(2, continued.get())
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
    @Test fun employeeSheetCancelsAndSharesConsentWithoutOpeningPhoneLogin() {
        val activity = foregroundUiTestActivity()
        val started = AtomicInteger()
        val phone = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    var agreed by remember { mutableStateOf(false) }
                    LobsterTheme {
                        LoginMethodPage(agreed, true, true, null, { agreed = true }, {}, {},
                            { phone.incrementAndGet() }, {}, employeeLogo = LoginGateway.browserLogin?.logoResource
                                ?: R.drawable.tabler_chevron_right, onEmployee = { started.incrementAndGet() })
                    }
                }
            }
            click("其他登录方式")
            node("网易员工登录")
            val screenshot = instrumentation.uiAutomation.takeScreenshot()
            try {
                File(instrumentation.targetContext.cacheDir, "employee-login-sheet.png").outputStream().use {
                    screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
            } finally { screenshot.recycle() }
            click("取消")
            assertEquals(0, started.get())
            click("其他登录方式")
            click("网易员工登录")
            click("不同意")
            assertEquals(0, started.get())
            click("其他登录方式")
            click("网易员工登录")
            click("同意并登录")
            assertEquals(1, started.get())
            assertEquals(0, phone.get())
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun capabilityCarouselWrapsWithoutMovingLoginControls() {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                            LoginMethodPage(false, true, true, null, {}, {}, {}, {}, {})
                        }
                    }
                }
            }
            val capabilities = listOf(
                "调研报告。从搜集资料，到完成汇报",
                "数据分析。把杂乱数据，变成清晰报告",
                "文档处理。成堆的资料，也能有条有理",
                "应用开发。一句需求，做出能用的应用",
                "定时任务。每天要看的，它会准时送到",
                "网页操作。重复的网页操作，让它代劳",
                "长期记忆。你的习惯，不用每次重说",
            )
            node(capabilities.first())
            // Sample resting controls after the staggered 460 ms entrance completes.
            SystemClock.sleep(700)
            val button = Rect().also { node("手机号登录").getBoundsInScreen(it) }
            val consent = Rect().also { node("同意协议").getBoundsInScreen(it) }
            val screenshot = instrumentation.uiAutomation.takeScreenshot()
            try {
                File(instrumentation.targetContext.getExternalFilesDir(null), "login-method-parity.png")
                    .outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            } finally {
                screenshot.recycle()
            }
            for (capability in capabilities.drop(1) + capabilities.first()) {
                node(capability)
                val root = instrumentation.uiAutomation.rootInActiveWindow
                assertEquals(button, Rect().also { requireNotNull(find(root, "手机号登录")).getBoundsInScreen(it) })
                assertEquals(consent, Rect().also { requireNotNull(find(root, "同意协议")).getBoundsInScreen(it) })
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    @Test fun shortLoginWindowCanScrollToTheVerificationButton() {
        val activity = foregroundUiTestActivity()
        val submitted = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    // Available space above the keyboard on a short landscape window.
                    LobsterTheme {
                        Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                            Box(Modifier.fillMaxWidth().height(300.dp)) {
                                LoginPhonePage("13800000000", false, null, {}, { submitted.incrementAndGet() }, {})
                            }
                        }
                    }
                }
            }
            val field = node(L10n.source("手机号"))
            var form = field.parent
            while (form != null && !form.isScrollable) form = form.parent
            // Some keyboards already scroll the focused form to the end.
            form?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            val label = L10n.source("获取验证码")
            val button = node(label)
            assertTrue(button.isVisibleToUser)
            click(label)
            assertEquals(1, submitted.get())
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    @Test fun clearingPhoneKeepsTheFieldReadyForTyping() {
        val activity = foregroundUiTestActivity()
        val number = androidx.compose.runtime.mutableStateOf("13800000000")
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme { LoginPhonePage(number.value, false, null, { number.value = it }, {}, {}) }
                }
            }
            val clear = L10n.source("清除")
            node(clear)
            val filled = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
            try {
                File(instrumentation.targetContext.cacheDir, "login-phone-clear.png").outputStream().use {
                    filled.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
            } finally { filled.recycle() }
            click(clear)
            assertEquals("", number.value)
            val deadline = SystemClock.uptimeMillis() + 3000
            while (true) {
                if (Build.VERSION.SDK_INT >= 33) instrumentation.uiAutomation.clearCache()
                if (find(instrumentation.uiAutomation.rootInActiveWindow, clear) == null) break
                assertTrue("Clear button still visible after clearing", SystemClock.uptimeMillis() < deadline)
                SystemClock.sleep(50)
            }
            // Type without tapping the field again to verify it retained input focus.
            instrumentation.sendStringSync("1")
            node(clear)
            assertEquals("1", number.value)
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun missingPolicyNeverAcceptsOrContinues() {
        val target = instrumentation.targetContext
        val activity = instrumentation.startActivitySync(Intent(target, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val calls = AtomicInteger()
        try {
            instrumentation.runOnMainSync { activity.setContent {
                LobsterTheme { LoginMethodPage(true, true, false, null,
                    { calls.incrementAndGet() }, {}, {}, { calls.incrementAndGet() }, {}) }
            } }
            click("手机号登录")
            node("协议暂不可用，请稍后重试。")
            click("知道了")
            assertEquals(0, calls.get())
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
