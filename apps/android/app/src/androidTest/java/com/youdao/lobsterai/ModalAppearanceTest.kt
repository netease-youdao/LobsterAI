package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.view.View
import android.view.Window
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Density
import android.graphics.Color as PixelColor
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Production modal components with no login, SMS, device or purchase requests. */
@RunWith(AndroidJUnit4::class)
class ModalAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val automation get() = instrumentation.uiAutomation

    private fun find(node: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.text?.toString() == text || node.contentDescription?.toString() == text) return node
        for (i in 0 until node.childCount) find(node.getChild(i), text)?.let { return it }
        return null
    }
    private fun node(text: String): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            instrumentation.waitForIdleSync()
            if (Build.VERSION.SDK_INT >= 33) automation.clearCache()
            find(automation.rootInActiveWindow, text)?.let { return it }
            SystemClock.sleep(50)
        }
        error("Missing modal control: $text")
    }
    private fun click(text: String) {
        var target = node(text)
        while (!target.isClickable) target = target.parent ?: error("Not clickable: $text")
        assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        instrumentation.waitForIdleSync()
    }
    private fun screenshot(name: String, dark: Boolean, verifyScrim: Boolean) {
        instrumentation.waitForIdleSync()
        SystemClock.sleep(600) // Wait for Material sheet/window entry transitions.
        val bitmap = requireNotNull(automation.takeScreenshot())
        File(instrumentation.targetContext.getExternalFilesDir(null), "modal-$name-${if(dark) "dark" else "light"}.png")
            .outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        fun close(a: Int, b: Int): Boolean =
            kotlin.math.abs(PixelColor.red(a)-PixelColor.red(b)) <= 3 &&
                kotlin.math.abs(PixelColor.green(a)-PixelColor.green(b)) <= 3 &&
                kotlin.math.abs(PixelColor.blue(a)-PixelColor.blue(b)) <= 3
        val surface = (if (dark) LobsterColors.DarkModalSurface else LobsterColors.ModalSurface).toArgb()
        var solidPixels = 0
        for (y in 0 until bitmap.height step 4) for (x in 0 until bitmap.width step 4) {
            if (close(bitmap.getPixel(x,y), surface)) solidPixels++
        }
        assertTrue("Modal must contain an opaque shared surface: $name/$dark", solidPixels > bitmap.width*bitmap.height/1600)
        if (verifyScrim) {
            val scrim = if (name == "sheet") Color.Black.copy(alpha = if (dark) .50f else .20f)
                else if (dark) LobsterColors.DarkModalScrim else LobsterColors.ModalScrim
            val page = if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
            val expected = scrim.compositeOver(page).toArgb()
            val actual = bitmap.getPixel(bitmap.width/2, bitmap.height/6)
            assertTrue("Scrim mismatch: $name/$dark actual=${Integer.toHexString(actual)}", close(actual,expected))
            if (name == "sheet") {
                // A sheet decoration must move with its surface, never outline the scrim.
                val edge = bitmap.getPixel(1, bitmap.height / 4)
                assertTrue("Sheet decoration leaked onto scrim: $dark", close(edge, expected))
            }
        }
        bitmap.recycle()
    }

    @Test fun informationalNoticesHaveInsetActionsAndDismissInBothThemes() {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            for (dark in listOf(false, true)) for (mode in listOf("usage", "peak", "permission", "failure-large", "agent-home", "agent-message-large")) {
                val language = if (mode.endsWith("large")) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE
                val title = when (mode) {
                    "usage" -> usageText("recent", language)
                    "peak" -> usageText("overview.peak", language)
                    "permission" -> MediaPermissionNotice.CAMERA.title
                    "agent-home" -> L10n.source("任务未提交", language)
                    "agent-message-large" -> L10n.source("消息未发送", language)
                    else -> "Message not sent"
                }
                val message = when (mode) {
                    "usage" -> usageText("records_web_hint", language)
                    "peak" -> usageText("overview.peak_hint", language)
                    "permission" -> MediaPermissionNotice.CAMERA.message
                    "agent-home", "agent-message-large" -> L10n.source(RemoteInputPreparationFailure.message("AGENT_UNAVAILABLE"), language)
                    else -> "Your message could not be sent. Check your connection and try again."
                }
                val confirmTitle = if (mode.startsWith("agent-")) L10n.source("知道了", language) else usageText("done", language)
                var density = 1f
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        density = LocalDensity.current.density
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density, if (mode.endsWith("large")) 2f else 1f)) {
                            LobsterTheme {
                                var visible by remember(mode, dark) { mutableStateOf(true) }
                                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                                    Text("Notice dismissed")
                                    if (visible) when (mode) {
                                        "usage" -> UsageInfoDialog(language, "recent", "records_web_hint") { visible = false }
                                        "peak" -> UsagePeakDialog(language) { visible = false }
                                        else -> LobsterNoticeDialog(title, message, confirmTitle) { visible = false }
                                    }
                                }
                            }
                        }
                    }
                }
                val titleBounds = Rect().also(node(title)::getBoundsInScreen)
                val messageBounds = Rect().also(node(message)::getBoundsInScreen)
                var action = node(confirmTitle)
                while (!action.isClickable) action = action.parent ?: error("Missing notice action")
                action.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
                instrumentation.waitForIdleSync()
                val actionBounds = Rect().also(action::getBoundsInScreen)
                assertEquals("Copy must share the leading inset", titleBounds.left, messageBounds.left)
                assertEquals("Action must be inset with the copy", titleBounds.left, actionBounds.left)
                assertEquals("Action must share the copy width", titleBounds.right, actionBounds.right)
                assertTrue("Keep screen and card gutters", titleBounds.left >= 47 * density)
                assertTrue("Keep a full-height primary action", actionBounds.height() >= 55 * density)
                screenshot("notice-$mode", dark, false)
                click(confirmTitle)
                node("Notice dismissed")
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun homeErrorDismissalsPreserveDraftAndSubmissionStateAcrossLanguages() {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
        fun state(name: String) = field("${name}\$delegate").get(activity) as MutableState<*>
        val store = field("languageStore").get(activity) as AppLanguageStore
        val originalLanguage = store.preference
        @Suppress("UNCHECKED_CAST")
        val user = state("user") as MutableState<LoginUser?>
        val previousUser = user.value
        val originalDraft = state("draft").value
        val showAlert = MainActivity::class.java.getDeclaredMethod("showHomeAlert", String::class.java, String::class.java)
            .apply { isAccessible = true }
        val message = RemoteInputPreparationFailure.message("AGENT_UNAVAILABLE")
        try {
            val launchDeadline = SystemClock.uptimeMillis() + 5000
            while (state("showLaunchScreen").value == true && SystemClock.uptimeMillis() < launchDeadline) {
                SystemClock.sleep(50)
            }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync {
                if (user.value == null) user.value = LoginUser("home-notice-fixture", null, null, null)
                @Suppress("UNCHECKED_CAST")
                val route = state("screen") as MutableState<Enum<*>>
                route.value = route.value.declaringJavaClass.enumConstants.single { it.name == "HOME" }
            }
            instrumentation.waitForIdleSync()
            assertEquals("HOME", (state("screen").value as Enum<*>).name)
            for (preference in listOf(AppLanguagePreference.SIMPLIFIED_CHINESE, AppLanguagePreference.ENGLISH)) {
                instrumentation.runOnMainSync {
                    store.select(preference)
                    @Suppress("UNCHECKED_CAST")
                    (state("draft") as MutableState<String>).value = "Keep this draft after a failed submission"
                }
                instrumentation.waitForIdleSync()
                val title = L10n.source("任务未提交", store.language)
                val body = L10n.source(message, store.language)
                val confirm = L10n.source("知道了", store.language)
                for (dismissal in listOf("button", "back", "outside")) {
                    var generation = 0
                    var submitting: Any? = null
                    var attachmentSnapshot: List<*> = emptyList<Any>()
                    instrumentation.runOnMainSync {
                        generation = field("remoteHomeSubmissionGeneration").getInt(activity)
                        submitting = state("remoteHomeSubmitting").value
                        attachmentSnapshot = (field("attachments").get(activity) as List<*>).toList()
                        showAlert.invoke(activity, "任务未提交", message)
                    }
                    node(title)
                    node(body)
                    when (dismissal) {
                        "button" -> click(confirm)
                        "back" -> instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                        else -> {
                            val bounds = Rect().also(node(title)::getBoundsInScreen)
                            val x = bounds.centerX().toFloat()
                            val y = (bounds.top - 200f).coerceAtLeast(160f)
                            val now = SystemClock.uptimeMillis()
                            for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                                val event = android.view.MotionEvent.obtain(now, now + action * 30L, action, x, y, 0)
                                event.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                                try { assertTrue(automation.injectInputEvent(event, true)) } finally { event.recycle() }
                            }
                        }
                    }
                    instrumentation.waitForIdleSync()
                    instrumentation.runOnMainSync {
                        assertNull("Closing $dismissal clears the notice title", state("homeAlertTitle").value)
                        assertNull("Closing $dismissal clears the notice message", state("homeAlertMessage").value)
                        assertEquals("Keep this draft after a failed submission", state("draft").value)
                        assertEquals(attachmentSnapshot, (field("attachments").get(activity) as List<*>).toList())
                        assertEquals(submitting, state("remoteHomeSubmitting").value)
                        assertEquals(generation, field("remoteHomeSubmissionGeneration").getInt(activity))
                        assertEquals("HOME", (state("screen").value as Enum<*>).name)
                    }
                }
            }
        } finally {
            instrumentation.runOnMainSync {
                user.value = previousUser
                store.select(originalLanguage)
                @Suppress("UNCHECKED_CAST")
                (state("draft") as MutableState<Any?>).value = originalDraft
                activity.finish()
            }
        }
    }

    @Test fun liveThemeFontChangesAndRepeatedDismissalsPreserveWindowIsolation() {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val dark = mutableStateOf(false)
        val scale = mutableStateOf(1f)
        val visible = mutableStateOf(true)
        val callbacks = AtomicInteger()
        var dialogWindow: Window? = null
        val activityDim = activity.window.attributes.dimAmount
        val activityFlags = activity.window.attributes.flags
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (dark.value) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    val density = LocalDensity.current
                    CompositionLocalProvider(LocalConfiguration provides configuration,
                        LocalDensity provides Density(density.density, scale.value)) {
                        LobsterTheme {
                            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                                Text("页面仍然可用")
                                if (visible.value) LobsterAlertDialog(
                                    onDismissRequest = { callbacks.incrementAndGet(); visible.value = false },
                                    title = { Text("主题字体检查") },
                                    text = { Text("字体跟随应用设置") },
                                    confirmButton = {
                                        val view = LocalView.current
                                        SideEffect {
                                            dialogWindow = generateSequence(view) { it.parent as? View }
                                                .filterIsInstance<DialogWindowProvider>().firstOrNull()?.window
                                        }
                                        TextButton(onClick = { callbacks.incrementAndGet(); visible.value = false }) { Text("完成检查") }
                                    })
                            }
                        }
                    }
                }
            }
            val normalBounds = Rect().also(node("字体跟随应用设置")::getBoundsInScreen)
            instrumentation.runOnMainSync { dark.value = true; scale.value = 2f }
            instrumentation.waitForIdleSync()
            SystemClock.sleep(300)
            val largeBounds = Rect().also(node("字体跟随应用设置")::getBoundsInScreen)
            assertTrue("Dialog must retain the app-selected font scale", largeBounds.height() > normalBounds.height() * 1.5)
            assertEquals(0.62f, requireNotNull(dialogWindow).attributes.dimAmount, 0.001f)
            assertEquals(activityDim, activity.window.attributes.dimAmount, 0.001f)
            assertEquals(activityFlags, activity.window.attributes.flags)
            for (cycle in 0 until 8) {
                if (cycle % 2 == 0) click("完成检查") else instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                node("页面仍然可用")
                assertEquals(cycle + 1, callbacks.get())
                instrumentation.runOnMainSync { visible.value = true }
                node("完成检查")
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            instrumentation.waitForIdleSync()
            val detachDeadline = SystemClock.uptimeMillis() + 5000
            while (dialogWindow?.decorView?.isAttachedToWindow == true && SystemClock.uptimeMillis() < detachDeadline) {
                SystemClock.sleep(50)
                instrumentation.waitForIdleSync()
            }
            assertFalse("Finishing host must detach the dialog window", dialogWindow?.decorView?.isAttachedToWindow == true)
            dialogWindow = null
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test fun expandedSheetKeepsHeaderAndFooterInsideSystemBars() {
        val activity = foregroundUiTestActivity()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        LobsterBottomSheet(onDismissRequest = {}, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                            dragHandle = null) {
                            TextButton(onClick = {}) { Text("顶部操作") }
                            Spacer(Modifier.weight(1f, fill = true))
                            TextButton(onClick = {}) { Text("底部操作") }
                        }
                    }
                }
            }
            node("顶部操作")
            val viewport = Rect()
            instrumentation.runOnMainSync {
                val decor = activity.window.decorView
                val bars = requireNotNull(ViewCompat.getRootWindowInsets(decor))
                    .getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
                val origin = IntArray(2)
                decor.getLocationOnScreen(origin)
                viewport.set(origin[0] + bars.left, origin[1] + bars.top,
                    origin[0] + decor.width - bars.right, origin[1] + decor.height - bars.bottom)
            }
            val deadline = SystemClock.uptimeMillis() + 5000
            var settled = false
            while (SystemClock.uptimeMillis() < deadline && !settled) {
                fun buttonBounds(label: String): Rect {
                    var control = node(label)
                    while (!control.isClickable) control = requireNotNull(control.parent)
                    return Rect().also { control.getBoundsInScreen(it) }
                }
                val header = buttonBounds("顶部操作")
                val footer = buttonBounds("底部操作")
                settled = viewport.contains(header) && viewport.contains(footer) && header.centerY() < viewport.top + viewport.height() / 4 &&
                    footer.centerY() > viewport.bottom - viewport.height() / 4
                if (!settled) SystemClock.sleep(60)
            }
            assertTrue("Expanded sheet controls must fit between the cutout and navigation bar", settled)
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test fun partiallyExpandedSheetKeepsScrollingRowsOutOfThreeButtonNavigation() {
        org.junit.Assume.assumeTrue(Build.VERSION.SDK_INT >= 29)
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val page = Color(0xffc0d8f0)
        val card = Color(0xff5e4078)
        val surface = Color(0xffffeed0)
        val scrim = Color.Black.copy(alpha = 0.32f)
        val visible = mutableStateOf(false)
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Box(Modifier.fillMaxSize().background(page)) {
                            if (visible.value) {
                                LobsterBottomSheet(onDismissRequest = { visible.value = false },
                                    containerColor = surface, scrimColor = scrim) {
                                    Column(Modifier.fillMaxSize().background(card).verticalScroll(rememberScrollState())) {
                                        TextButton(onClick = { visible.value = false }) { Text("关闭测试弹层") }
                                        repeat(24) { Text("滚动卡片 $it", Modifier.fillMaxWidth().height(64.dp)) }
                                    }
                                }
                            } else Text("测试页面", Modifier.statusBarsPadding())
                        }
                    }
                }
            }
            node("测试页面")
            var status = 0
            var keys = 0
            instrumentation.runOnMainSync {
                val insets = requireNotNull(ViewCompat.getRootWindowInsets(activity.window.decorView))
                status = insets.getInsets(WindowInsetsCompat.Type.statusBars()).top
                keys = minOf(insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom,
                    insets.getInsets(WindowInsetsCompat.Type.tappableElement()).bottom)
            }
            org.junit.Assume.assumeTrue("Requires visible status bar and bottom system keys", status > 0 && keys > 0)

            // Sample across each line so the clock, cutout and navigation glyphs cannot
            // determine its color. Wait for the actual frame instead of assuming animation timing.
            fun awaitBars(open: Boolean) {
                val expectedTop = if (open) scrim.compositeOver(page) else page
                val expectedBottom = if (open) surface else page
                val deadline = SystemClock.uptimeMillis() + 5000
                do {
                    val bitmap = requireNotNull(automation.takeScreenshot())
                    try {
                        fun matches(y: Int, expected: Color): Boolean {
                            val argb = expected.toArgb()
                            return (1..39).count { i ->
                                val pixel = bitmap.getPixel(i * bitmap.width / 40, y)
                                kotlin.math.abs(PixelColor.red(pixel) - PixelColor.red(argb)) <= 3 &&
                                    kotlin.math.abs(PixelColor.green(pixel) - PixelColor.green(argb)) <= 3 &&
                                    kotlin.math.abs(PixelColor.blue(pixel) - PixelColor.blue(argb)) <= 3
                            } >= 24
                        }
                        if (matches(status / 2, expectedTop) &&
                            matches(bitmap.height - 1 - keys / 2, expectedBottom) &&
                            (!open || (matches(bitmap.height / 4, expectedTop) &&
                                matches(bitmap.height - keys - 2, card)))) return
                    } finally {
                        bitmap.recycle()
                    }
                    SystemClock.sleep(80)
                } while (SystemClock.uptimeMillis() < deadline)
                fail("Unexpected status bar, navigation bar or list color with sheet open=$open")
            }
            awaitBars(false)
            instrumentation.runOnMainSync { visible.value = true }
            node("关闭测试弹层")
            awaitBars(true)
            click("关闭测试弹层")
            node("测试页面")
            awaitBars(false)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test fun loginAlertDialogAndSheetShareOpaqueSurfacesAndAdaptiveScrims() {
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val confirmed = AtomicInteger()
        val dismissed = AtomicInteger()
        val continuedLogin = AtomicInteger()
        try {
            for (dark in listOf(false,true)) for (mode in listOf("login","alert","device","sheet")) {
                instrumentation.runOnMainSync {
                    activity.setContent {
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if(dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration) {
                            LobsterTheme {
                                var visible by remember(mode,dark) { mutableStateOf(true) }
                                val dismiss = { dismissed.incrementAndGet(); visible = false }
                                Surface(Modifier.fillMaxSize(), color=MaterialTheme.colorScheme.background) {
                                    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                                        if(mode == "login") LoginMethodPage(false,true,true,null, {},{},{},
                                            { continuedLogin.incrementAndGet() },{})
                                        else if(visible) when(mode) {
                                            "alert" -> LobsterAlertDialog(onDismissRequest={ dismiss() },
                                                title={ Text("确认操作") }, text={ Text("取消不会执行操作。") },
                                                dismissButton={ TextButton(onClick={ dismiss() }) { Text("取消") } },
                                                confirmButton={ TextButton(onClick={ confirmed.incrementAndGet(); visible=false }) { Text("确认") } })
                                            "device" -> RemoteDeviceConfirmationDialog("撤销手机授权？", "撤销后手机将无法控制电脑。",
                                                "撤销", "取消", { dismiss() }, { confirmed.incrementAndGet(); visible=false })
                                            "sheet" -> LobsterBottomSheet(onDismissRequest={ dismiss() },
                                                sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
                                                Column(Modifier.fillMaxWidth().height(300.dp).padding(24.dp)) {
                                                    Text("模型选择")
                                                    TextButton(onClick={ dismiss() }) { Text("完成") }
                                                }
                                            }
                                        }
                                        else Text("已关闭")
                                    }
                                }
                            }
                        }
                    }
                }
                if(mode == "login") {
                    click("手机号登录")
                    node("同意协议与隐私保护")
                    screenshot(mode,dark,false)
                    click("不同意")
                    val before = continuedLogin.get()
                    click("手机号登录")
                    node("同意并登录")
                    click("同意并登录")
                    assertEquals(before + 1, continuedLogin.get())
                } else {
                    node(when(mode) { "alert" -> "确认操作"; "device" -> "撤销手机授权？"; else -> "模型选择" })
                    screenshot(mode,dark,true)
                    val before=confirmed.get()
                    if(mode == "device") {
                        click("撤销")
                        node("已关闭")
                        assertEquals(before+1,confirmed.get())
                    } else {
                        val beforeDismiss=dismissed.get()
                        if(mode == "sheet") instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK) else click("取消")
                        node("已关闭")
                        assertEquals(before,confirmed.get())
                        assertEquals(beforeDismiss+1,dismissed.get())
                    }
                }
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
