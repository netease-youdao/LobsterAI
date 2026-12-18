package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MediaPermissionNoticeTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val automation get() = instrumentation.uiAutomation

    private fun start() = foregroundUiTestActivity()

    private fun find(root: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
        if (root == null) return null
        if (root.text?.toString() == text) return root
        for (i in 0 until root.childCount) find(root.getChild(i), text)?.let { return it }
        return null
    }

    private fun node(text: String): AccessibilityNodeInfo {
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            instrumentation.waitForIdleSync()
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            find(automation.rootInActiveWindow, text)?.let { return it }
            SystemClock.sleep(50)
        }
        error("Missing permission notice content: $text")
    }

    @Test fun recordingPermissionLossUsesSharedNoticeAndKeepsDraft() {
        val activity = start()
        fun call(name: String, types: Array<Class<*>> = emptyArray(), vararg args: Any?): Any? =
            MainActivity::class.java.getDeclaredMethod(name, *types).apply { isAccessible = true }.invoke(activity, *args)
        try {
            instrumentation.runOnMainSync {
                call("setDraft", arrayOf(String::class.java), "尚未发送的草稿")
                call("showVoiceFailure", arrayOf(Throwable::class.java),
                    MobileAsrException(MobileAsrFailure.MICROPHONE_PERMISSION_DENIED))
                assertEquals(MediaPermissionNotice.MICROPHONE, call("getMediaPermissionNotice"))
                assertNull(call("getVoiceErrorMessage"))
                assertEquals("尚未发送的草稿", call("getDraft"))
                call("setMediaPermissionNotice", arrayOf(MediaPermissionNotice::class.java), null)
                call("showVoiceFailure", arrayOf(Throwable::class.java),
                    MobileAsrException(MobileAsrFailure.SERVICE_UNAVAILABLE))
                assertNull(call("getMediaPermissionNotice"))
                assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE.userMessage, call("getVoiceErrorMessage"))
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Test fun permissionNoticesSupportThemesLargeTextAndDismissal() {
        val activity = start()
        val previousLanguage = if (L10n.languageTag == "zh-Hans") AppLanguage.SIMPLIFIED_CHINESE else AppLanguage.ENGLISH
        try {
            for (dark in listOf(false, true)) for (large in listOf(false, true)) {
                val language = if (large) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE
                for (permission in MediaPermissionNotice.entries) {
                    instrumentation.runOnMainSync {
                        L10n.configure(language)
                        activity.setContent {
                            val configuration = Configuration(LocalConfiguration.current).apply {
                                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                    if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                            }
                            val density = LocalDensity.current
                            CompositionLocalProvider(LocalConfiguration provides configuration,
                                LocalDensity provides Density(density.density, if (large) 2f else 1f)) {
                                LobsterTheme {
                                    var visible by remember(permission, dark, large) { mutableStateOf(true) }
                                    Surface(Modifier.fillMaxSize()) {
                                        if (!visible) Text("dismissed")
                                        if (visible) {
                                            // Both the permission entry and conversation wrapper must retain this layout.
                                            val title = L10n.source(permission.title)
                                            val message = L10n.source(permission.message)
                                            if (large) RemoteConversationOperationAlert(
                                                RemoteConversationOperationNotice("test", title, message), { visible = false })
                                            else LobsterNoticeDialog(title, message) { visible = false }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    node(L10n.source(permission.title))
                    node(L10n.source(permission.message))
                    var button = node(L10n.source("知道了"))
                    while (!button.isClickable) button = button.parent ?: error("Missing button semantics")
                    val bounds = Rect().also(button::getBoundsInScreen)
                    val density = activity.resources.displayMetrics.density
                    assertTrue("Confirmation needs a 48dp touch target", bounds.height() >= 48 * density - 1)
                    assertTrue("Confirmation should span the notice", bounds.width() >= 250 * density)
                    SystemClock.sleep(500) // Allow the new dialog window and dim layer to finish drawing.
                    val bitmap = requireNotNull(automation.takeScreenshot())
                    val systemBars = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
                        ?.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars())
                    val safeTop = systemBars?.top ?: 0
                    val safeBottom = bitmap.height - (systemBars?.bottom ?: 0)
                    File(instrumentation.targetContext.getExternalFilesDir(null),
                        "permission-${permission.name}-$dark-$large.png").outputStream().use {
                        bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                    }
                    bitmap.recycle()
                    assertTrue("Button must stay clear of system bars: permission=$permission dark=$dark large=$large bounds=$bounds safeTop=$safeTop safeBottom=$safeBottom density=$density",
                        bounds.top >= safeTop && bounds.bottom <= safeBottom - 8 * density)
                    if (large) instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                    else assertTrue(button.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    node("dismissed")
                }
            }
        } finally {
            instrumentation.runOnMainSync { L10n.configure(previousLanguage); activity.finish() }
        }
    }
}
