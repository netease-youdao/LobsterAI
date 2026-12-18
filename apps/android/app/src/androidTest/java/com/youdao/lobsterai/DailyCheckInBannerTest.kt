package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.delay
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class DailyCheckInBannerTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun find(n: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (n == null) return null
        if (n.contentDescription?.toString()?.startsWith(label) == true || n.text?.toString()?.startsWith(label) == true) return n
        for (i in 0 until n.childCount) find(n.getChild(i), label)?.let { return it }
        return null
    }
    private fun node(label: String): AccessibilityNodeInfo? {
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        for (window in inst.uiAutomation.windows) find(window.root, label)?.let { return it }
        return find(inst.uiAutomation.rootInActiveWindow, label)
    }
    private fun waitUntil(check: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 5000
        while (!check() && SystemClock.uptimeMillis() < end) SystemClock.sleep(50)
        assertTrue(check())
    }
    @Test fun dimensionsAndPressedBackgroundMatchIOS() {
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val clicks = AtomicInteger()
        val dismissals = AtomicInteger()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Box(Modifier.width(375.dp).padding(horizontal = 16.dp, vertical = 40.dp)) {
                    DailyCheckInBannerLabel(false, false, true, AppLanguage.SIMPLIFIED_CHINESE,
                        onDismiss = { dismissals.incrementAndGet() }) { clicks.incrementAndGet() }
                }
            } } }
            inst.waitForIdleSync()
            waitUntil { node("每日积分礼,") != null }
            val bounds = Rect().also { node("每日积分礼,")!!.getBoundsInScreen(it) }
            val density = activity.resources.displayMetrics.density
            // Compose constrains the 375dp fixture to the device's available width.
            val availableWidth = activity.window.decorView.width / density
            val close = Rect().also { node("关闭")!!.getBoundsInScreen(it) }
            assertEquals(minOf(375f, availableWidth) - 32f, (close.right - bounds.left) / density, 1f)
            assertTrue(close.centerX() > bounds.right)
            assertEquals(52f, bounds.height() / density, 1f)
            val before = inst.uiAutomation.takeScreenshot()!!
            val downTime = SystemClock.uptimeMillis()
            fun touch(action: Int) {
                val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, bounds.centerX().toFloat(), bounds.centerY().toFloat(), 0)
                inst.uiAutomation.injectInputEvent(event, true); event.recycle()
            }
            touch(MotionEvent.ACTION_DOWN)
            SystemClock.sleep(180)
            val pressed = inst.uiAutomation.takeScreenshot()!!
            // Blank center area would change under a Material ripple/state layer.
            for (dx in -8..8) assertEquals(before.getPixel(bounds.centerX() + dx, bounds.centerY()), pressed.getPixel(bounds.centerX() + dx, bounds.centerY()))
            touch(MotionEvent.ACTION_UP)
            waitUntil { clicks.get() == 1 }
            assertEquals(0, dismissals.get())
            node("关闭")!!.performAction(AccessibilityNodeInfo.ACTION_CLICK)
            waitUntil { dismissals.get() == 1 }
            assertEquals(1, clicks.get())
            before.recycle(); pressed.recycle()
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun sharedClaimSurvivesBannerRemovalAndHidesWhenClaimed() {
        val originalFlags = inst.uiAutomation.serviceInfo.flags
        inst.uiAutomation.serviceInfo = inst.uiAutomation.serviceInfo.apply {
            flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        }
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val posts = AtomicInteger(); val balances = AtomicInteger()
        var show by mutableStateOf(true)
        val api = object : DailyCheckInApi {
            var claimed = false
            fun context() = JSONObject("""{"activityCode":"daily-gift","configRevision":2,"lifecycleState":"active","authenticated":true,"serverTime":"2026-11-03T00:00:00Z","state":{"rewardCredits":100,"claimedToday":$claimed,"completed":false,"timezone":"Asia/Shanghai"},"actions":["check_in"]}""")
            override suspend fun request(path: String, query: Map<String,String>, body: JSONObject?): JSONObject {
                if (body != null) {
                    posts.incrementAndGet(); delay(500); claimed = true
                    return JSONObject().put("context", context()).put("result", JSONObject("""{"creditsGranted":100,"claimedAt":"2026-11-03T00:00:00Z","expiresAt":"2026-12-03T00:00:00Z"}"""))
                }
                if (path.endsWith("slot")) return JSONObject("""{"slotState":"available","activity":{"activityCode":"daily-gift","configRevision":2,"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1"}}""")
                return context()
            }
        }
        val state = DailyCheckInState(api)
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                val scope = rememberCoroutineScope()
                Column(Modifier.width(375.dp).padding(16.dp)) {
                    HomeDailyCheckInFeedback(state, true, AppLanguage.SIMPLIFIED_CHINESE)
                    if (show) HomeDailyCheckInBanner(state, true, AppLanguage.SIMPLIFIED_CHINESE, scope,
                        onLogin = {}, onBalanceChanged = { balances.incrementAndGet() })
                    DailyCheckInAccountRow("测试用户", "免费版", state, false, AppLanguage.SIMPLIFIED_CHINESE,
                        {}, {}, { balances.incrementAndGet() }, ownsState = false, claimScope = scope)
                }
            } } }
            inst.waitForIdleSync()
            waitUntil { state.context?.claimable == true && !state.loading && node("每日积分礼,")?.isEnabled == true }
            var target = node("每日积分礼,")!!
            while (!target.isClickable) target = target.parent ?: error("Banner has no clickable parent")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            waitUntil { posts.get() == 1 }
            inst.runOnMainSync { show = false }
            waitUntil { balances.get() == 1 }
            waitUntil { node("奖励到账啦") != null }
            val tip = Rect().also { node("奖励到账啦")!!.getBoundsInScreen(it) }
            val display = inst.uiAutomation.takeScreenshot()!!
            // The title is inside the centered card, independently of the removed banner.
            assertTrue(kotlin.math.abs(tip.centerY() - display.height / 2) < 120 * activity.resources.displayMetrics.density)
            java.io.File(inst.targetContext.getExternalFilesDir(null), "home-checkin-centered.png").outputStream().use {
                display.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
            display.recycle()
            inst.runOnMainSync { show = true }
            inst.waitForIdleSync(); SystemClock.sleep(250)
            assertNull(node("每日积分礼,"))
            assertNull(node("今日已领"))
            assertEquals(1, posts.get())
            waitUntil { state.feedback == null && node("奖励到账啦") == null }
        } finally {
            inst.runOnMainSync { activity.finish() }
            inst.uiAutomation.serviceInfo = inst.uiAutomation.serviceInfo.apply { flags = originalFlags }
        }
    }
}
