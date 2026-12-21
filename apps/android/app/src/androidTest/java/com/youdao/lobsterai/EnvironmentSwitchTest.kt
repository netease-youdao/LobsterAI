package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

@RunWith(AndroidJUnit4::class)
class EnvironmentSwitchTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val automation get() = instrumentation.uiAutomation

    private fun select(environment: AppEnvironment) {
        AppConfiguration.select(environment)
        LoginGateway.environmentChanged()
    }
    private fun withAbout(block: (MainActivity) -> Unit) {
        val original = AppConfiguration.environment
        select(AppEnvironment.PRODUCTION)
        val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            SystemClock.sleep(1000)
            // Internal builds require a signed-in user to navigate to Settings.
            instrumentation.runOnMainSync {
                val setUser = MainActivity::class.java.getDeclaredMethod("setUser", LoginUser::class.java)
                setUser.isAccessible = true
                setUser.invoke(activity, LoginUser("environment-switch-test", null, null, null))
            }
            route(activity, "PROFILE_ABOUT")
            awaitNode("LobsterAI")
            block(activity)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            instrumentation.waitForIdleSync()
            select(original)
        }
    }
    private fun route(activity: MainActivity, name: String) {
        instrumentation.runOnMainSync {
            val type = MainActivity::class.java.declaredClasses.first { it.simpleName == "Screen" }
            val value = type.enumConstants!!.first { (it as Enum<*>).name == name }
            MainActivity::class.java.getDeclaredMethod("setScreen", type).apply { isAccessible = true }.invoke(activity, value)
        }
        instrumentation.waitForIdleSync()
    }
    private fun find(label: String): AccessibilityNodeInfo? {
        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == label || node.contentDescription?.toString() == label) return node
            for (i in 0 until node.childCount) search(node.getChild(i))?.let { return it }
            return null
        }
        return search(automation.rootInActiveWindow)
    }
    private fun awaitNode(label: String): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 4000
        do { find(label)?.let { return it }; SystemClock.sleep(40) } while (SystemClock.uptimeMillis() < deadline)
        throw AssertionError("Missing node: $label")
    }
    private fun tapLogo(count: Int) {
        val bounds = Rect().also { awaitNode("LobsterAI").getBoundsInScreen(it) }
        repeat(count) {
            val time = SystemClock.uptimeMillis()
            listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).forEach { action ->
                val event = MotionEvent.obtain(time, SystemClock.uptimeMillis(), action,
                    bounds.exactCenterX(), bounds.exactCenterY(), 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
                assertTrue(automation.injectInputEvent(event, true)); event.recycle()
            }
            SystemClock.sleep(60)
        }
        instrumentation.waitForIdleSync()
    }
    private fun switchNode(): AccessibilityNodeInfo? {
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isCheckable && (node.contentDescription?.contains("测试模式") == true ||
                    node.contentDescription?.contains("Test Mode") == true)) return node
            for (i in 0 until node.childCount) search(node.getChild(i))?.let { return it }
            return null
        }
        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
        return search(automation.rootInActiveWindow)
    }
    private fun awaitSwitch(visible: Boolean) {
        val deadline = SystemClock.uptimeMillis() + 3000
        while ((switchNode() != null) != visible && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(30)
        assertEquals("Test mode visibility", visible, switchNode() != null)
    }
    private fun toggle() {
        val node = checkNotNull(switchNode())
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        instrumentation.waitForIdleSync(); SystemClock.sleep(150)
    }
    private fun field(activity: MainActivity, name: String): Any? =
        MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(activity)

    @Test fun rapidTapsRevealSwitchBeforeTermsAndSwitchImmediatelyWithoutActivityRestart() = withAbout { activity ->
        assertNull(switchNode())
        val oldScope = AppConfiguration.capture()
        val oldProfile = field(activity, "profileHttp")
        tapLogo(9); assertNull(switchNode())
        tapLogo(1); awaitSwitch(true); assertFalse(checkNotNull(switchNode()).isChecked)
        val switchBounds = Rect().also { switchNode()!!.getBoundsInScreen(it) }
        val terms = find("服务协议") ?: awaitNode("Service Agreement")
        val termsBounds = Rect().also { terms.getBoundsInScreen(it) }
        assertTrue(switchBounds.bottom <= termsBounds.top)
        toggle()
        assertEquals(AppEnvironment.TEST, AppConfiguration.environment)
        assertTrue(checkNotNull(switchNode()).isChecked)
        val screenshot = automation.takeScreenshot()
        java.io.File(context.getExternalFilesDir(null), "environment-switch.png").outputStream().use {
            screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        screenshot.recycle()
        assertNotSame(oldProfile, field(activity, "profileHttp"))
        assertEquals("TEST", context.getSharedPreferences("lobster_api_environment", 0).getString("environment", null))
        assertFalse(activity.isDestroyed)
        try { oldScope.requireCurrent(); fail("Old production request accepted") } catch (_: EnvironmentChangedException) {}
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        awaitSwitch(true)
        assertTrue(checkNotNull(switchNode()).isChecked)
        toggle()
        assertEquals(AppEnvironment.PRODUCTION, AppConfiguration.environment)
        awaitSwitch(false)
        try { oldScope.requireCurrent(); fail("A -> B -> A revived an old request") } catch (_: EnvironmentChangedException) {}
    }

    @Test fun timeoutPageExitAndBackgroundAllDiscardPartialTapSequences() = withAbout { activity ->
        tapLogo(9); SystemClock.sleep(3100)
        instrumentation.runOnMainSync {
            assertEquals(0, (field(activity, "testModeGesture") as TestModeUnlockGesture).count)
        }
        tapLogo(1); assertNull(switchNode())
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        tapLogo(9); assertNull(switchNode())
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        tapLogo(1); assertNull(switchNode())
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        tapLogo(9)
        instrumentation.runOnMainSync { instrumentation.callActivityOnPause(activity) }
        instrumentation.runOnMainSync { instrumentation.callActivityOnResume(activity) }
        tapLogo(1); assertNull(switchNode())
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        tapLogo(10); awaitSwitch(true)
        route(activity, "PROFILE"); route(activity, "PROFILE_ABOUT")
        awaitSwitch(false)
    }

    @Test fun credentialsDraftsAndLateTransportResponsesStayInTheirEnvironment() {
        val original = AppConfiguration.environment
        val owner = "environment-switch-regression"
        try {
            select(AppEnvironment.PRODUCTION)
            val production = RemoteCommandStore(context)
            production.saveDraft(owner, "same-session", "production draft")
            val firstScope = AppConfiguration.capture()
            val hosts = mutableListOf<String>()
            val api = BusinessAuthApi(connection = { url ->
                hosts += url.host
                object : HttpURLConnection(url) {
                    override fun connect() {}
                    override fun disconnect() {}
                    override fun usingProxy() = false
                    override fun getResponseCode() = 200
                    override fun getOutputStream() = ByteArrayOutputStream()
                    override fun getInputStream(): ByteArrayInputStream {
                        select(AppEnvironment.TEST)
                        return ByteArrayInputStream("""{"code":0,"data":{"accessToken":"old","refreshToken":"old"}}""".toByteArray())
                    }
                }
            })
            try { api.refresh("old"); fail("Late response accepted") } catch (_: EnvironmentChangedException) {}
            assertEquals(listOf(AppEnvironment.PRODUCTION.apiBaseUrl.host), hosts)
            val test = RemoteCommandStore(context)
            assertEquals("", test.loadDraft(owner, "same-session"))
            // An operation retains its original store even if it completes after switching.
            production.savePending(owner, RemotePendingSend("old-command", "same-session", "old", "{}"))
            assertNull(test.loadPending(owner, "same-session"))
            test.saveDraft(owner, "same-session", "test draft")
            select(AppEnvironment.PRODUCTION)
            assertEquals("production draft", RemoteCommandStore(context).loadDraft(owner, "same-session"))
            try { firstScope.requireCurrent(); fail("Old scope revived") } catch (_: EnvironmentChangedException) {}
            val prodTokens = BusinessSessionStore(context, "regression-production")
            val testTokens = BusinessSessionStore(context, "regression-test")
            try {
                prodTokens.save(owner, BusinessTokens("prod-access", "prod-refresh"))
                testTokens.save(owner, BusinessTokens("test-access", "test-refresh"))
                assertEquals("prod-access", prodTokens.load(owner)!!.accessToken)
                assertEquals("test-access", testTokens.load(owner)!!.accessToken)
            } finally { prodTokens.clear(); testTokens.clear() }
            production.clearOwner(owner); test.clearOwner(owner)
        } finally { select(original) }
    }
}
