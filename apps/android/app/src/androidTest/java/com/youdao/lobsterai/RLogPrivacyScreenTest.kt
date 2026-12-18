package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class RLogPrivacyScreenTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val context get() = instrumentation.targetContext
    private val automation get() = instrumentation.uiAutomation

    private fun find(node: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (node == null) return null
        if (predicate(node)) return node
        for (i in 0 until node.childCount) find(node.getChild(i), predicate)?.let { return it }
        return null
    }
    private fun visible(predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
        repeat(30) {
            instrumentation.waitForIdleSync()
            automation.clearCache()
            val root = automation.rootInActiveWindow
            find(root) { it.isVisibleToUser && predicate(it) }?.let { return it }
            find(root) { it.isScrollable }?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            SystemClock.sleep(100)
        }
        error("Privacy control is not reachable")
    }
    private fun switch(title: String) = visible { it.isCheckable && it.contentDescription?.toString() == title }
    private fun launch(): MainActivity {
        val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        instrumentation.runOnMainSync {
            val type = MainActivity::class.java.declaredClasses.first { it.simpleName == "Screen" }
            val page = type.enumConstants!!.first { (it as Enum<*>).name == "PROFILE_PRIVACY" }
            MainActivity::class.java.getDeclaredMethod("setScreen", type).apply { isAccessible = true }.invoke(activity, page)
        }
        return activity
    }
    @Test fun privacyTogglePersistsAndDesktopCopyMatchesBothLanguages() {
        val prefs = context.getSharedPreferences(RLogPreferences.FILE, Context.MODE_PRIVATE)
        val original = prefs.all[RLogPreferences.KEY]
        val language = AppLanguageStore.create(context)
        val originalLanguage = language.preference
        var activity: MainActivity? = null
        try {
            prefs.edit().remove(RLogPreferences.KEY).commit()
            instrumentation.runOnMainSync { language.select(AppLanguagePreference.SIMPLIFIED_CHINESE) }
            activity = launch()
            var toggle = switch("帮助改进 LobsterAI")
            assertTrue(toggle.isChecked)
            val bounds = Rect().also(toggle::getBoundsInScreen)
            assertTrue(bounds.height() >= (48 * context.resources.displayMetrics.density).toInt())
            visible { it.text?.toString() == "允许发送基础使用统计，帮助我们改进功能体验。不会上传对话内容、文件内容或 API Key。" }
            toggle = switch("帮助改进 LobsterAI")
            assertTrue(toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertFalse(RLogPreferences.create(context).enabled)
            assertTrue(InstallationConsent.create(context).accepted)
            instrumentation.runOnMainSync { activity!!.finish() }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync { language.select(AppLanguagePreference.ENGLISH) }
            activity = launch()
            toggle = switch("Help improve LobsterAI")
            assertFalse(toggle.isChecked)
            visible { it.text?.toString() == "Allow basic usage analytics to help improve the product. Chat content, file content, and API keys are not uploaded." }
            val screenshot = automation.takeScreenshot()
            File(context.getExternalFilesDir(null), "rlog-privacy-en.png").outputStream().use {
                screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            screenshot.recycle()
            toggle = switch("Help improve LobsterAI")
            assertTrue(toggle.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertTrue(RLogPreferences.create(context).enabled)
        } finally {
            instrumentation.runOnMainSync {
                activity?.finish()
                language.select(originalLanguage)
                if (original is Boolean) prefs.edit().putBoolean(RLogPreferences.KEY, original).commit()
                else prefs.edit().remove(RLogPreferences.KEY).commit()
            }
        }
    }
}
