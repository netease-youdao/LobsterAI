package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Bitmap
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Exercises the actual page with deterministic offline state, without account/server fixtures. */
@RunWith(AndroidJUnit4::class)
class OfflinePresentationTest {
    @Test fun devicePageShowsLocalizedOfflineStateWithoutRetryOrManagementActions() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val originalAccessibilityFlags = instrumentation.uiAutomation.serviceInfo.flags
        instrumentation.uiAutomation.serviceInfo = instrumentation.uiAutomation.serviceInfo.apply {
            flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS or
                android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        }
        val context = instrumentation.targetContext
        val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        var previousLanguage: AppLanguagePreference? = null
        val languageField = MainActivity::class.java.getDeclaredField("languageStore").apply { isAccessible = true }
        try {
            instrumentation.waitForIdleSync()
            android.os.SystemClock.sleep(1000)
            instrumentation.runOnMainSync {
                // Freeze the fixture's observer before injecting offline state. A real OS callback
                // must not race the UI assertions when the emulator is actually online.
                val listening = MainActivity::class.java.getDeclaredField("connectivityListening").apply { isAccessible = true }
                if (listening.getBoolean(activity)) {
                    val callback = MainActivity::class.java.getDeclaredField("connectivityCallback").apply { isAccessible = true }
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(callback.get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    listening.setBoolean(activity, false)
                }
                val store = languageField.get(activity) as AppLanguageStore
                previousLanguage = store.preference
                store.select(AppLanguagePreference.ENGLISH)
                setState(activity, "showLaunchScreen", false)
                setState(activity, "networkAvailable", false)
                val screenField = MainActivity::class.java.getDeclaredField("screen\$delegate").apply { isAccessible = true }
                val screenState = screenField.get(activity) as MutableState<*>
                val devices = screenState.value!!.javaClass.enumConstants!!.first { (it as Enum<*>).name == "DEVICES" }
                setState(activity, "screen", devices)
            }
            android.os.SystemClock.sleep(1000)
            instrumentation.waitForIdleSync()
            fun text(node: android.view.accessibility.AccessibilityNodeInfo?): List<String> {
                if (node == null) return emptyList()
                return listOfNotNull(node.text?.toString()) + (0 until node.childCount).flatMap { text(node.getChild(it)) }
            }
            instrumentation.uiAutomation.takeScreenshot().let { bitmap ->
                File(context.cacheDir, "offline-devices.png").outputStream().use {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap.recycle()
            }
            val rendered = text(instrumentation.uiAutomation.rootInActiveWindow).joinToString(" ")
            assertTrue(rendered, rendered.contains("Couldn't Load Computers"))
            assertTrue(rendered, rendered.contains("Network unavailable. Please check your connection."))
            assertFalse(rendered, rendered.contains("重新加载") || rendered.contains("Retry"))
            assertFalse(rendered, rendered.contains("App 连接管理") || rendered.contains("Remove Connection"))

            instrumentation.runOnMainSync {
                (languageField.get(activity) as AppLanguageStore).select(AppLanguagePreference.SIMPLIFIED_CHINESE)
            }
            android.os.SystemClock.sleep(500)
            instrumentation.waitForIdleSync()
            val chinese = text(instrumentation.uiAutomation.rootInActiveWindow).joinToString(" ")
            assertTrue(chinese, chinese.contains("暂时无法加载电脑"))
            assertTrue(chinese, chinese.contains("网络不可用，请检查网络连接。"))
            instrumentation.uiAutomation.takeScreenshot().let { bitmap ->
                File(context.cacheDir, "offline-devices-zh.png").outputStream().use {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                bitmap.recycle()
            }
        } finally {
            instrumentation.uiAutomation.serviceInfo = instrumentation.uiAutomation.serviceInfo.apply {
                flags = originalAccessibilityFlags
            }
            instrumentation.runOnMainSync {
                previousLanguage?.let { (languageField.get(activity) as AppLanguageStore).select(it) }
                activity.finish()
            }
        }
    }

    @Suppress("UNCHECKED_CAST")
    private fun setState(activity: MainActivity, name: String, value: Any) {
        val field = MainActivity::class.java.getDeclaredField("${name}\$delegate").apply { isAccessible = true }
        (field.get(activity) as MutableState<Any>).value = value
    }
}
