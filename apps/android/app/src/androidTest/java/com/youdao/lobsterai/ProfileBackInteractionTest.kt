package com.youdao.lobsterai

import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.BackEventCompat
import androidx.compose.runtime.MutableState
import androidx.compose.ui.text.input.TextFieldValue
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Uses the production profile/feedback routes and their original back guards. */
@RunWith(AndroidJUnit4::class)
class ProfileBackInteractionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun main(block: () -> Unit) = inst.runOnMainSync(block)
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String) = field("${name}\$delegate").get(activity) as MutableState<*>
    private fun find(node: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.text?.toString() == text || node.contentDescription?.toString() == text) return node
        for (i in 0 until node.childCount) find(node.getChild(i), text)?.let { return it }
        return null
    }
    private fun tap(text: String) {
        inst.uiAutomation.clearCache()
        var node = find(inst.uiAutomation.rootInActiveWindow, text) ?: error("Missing: $text")
        while (!node.isClickable) node = node.parent ?: error("Not clickable: $text")
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        SystemClock.sleep(300)
    }
    private fun shot(name: String) {
        val image = requireNotNull(inst.uiAutomation.takeScreenshot())
        File(inst.targetContext.getExternalFilesDir(null), "$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
    @Test fun profileAndFeedbackReturnKeepGuardsAndUnderlaysInBothThemes() {
        val activity = foregroundUiTestActivity()
        val language = field("languageStore").get(activity) as AppLanguageStore
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val oldLanguage = language.preference
        val oldTheme = appearance.theme
        @Suppress("UNCHECKED_CAST")
        val user = state(activity, "user") as MutableState<LoginUser?>
        val oldUser = user.value
        val feedback = (field("feedbackState\$delegate").get(activity) as Lazy<*>).value as FeedbackState
        @Suppress("UNCHECKED_CAST")
        val screen = state(activity, "screen") as MutableState<Any?>
        fun go(name: String) {
            main { screen.value = (screen.value as Enum<*>).javaClass.enumConstants!!.first { (it as Enum<*>).name == name } }
            SystemClock.sleep(700)
        }
        fun route() = (screen.value as Enum<*>).name
        fun start() {
            main {
                activity.onBackPressedDispatcher.dispatchOnBackStarted(BackEventCompat(0f, 500f, 0f, BackEventCompat.EDGE_LEFT))
                activity.onBackPressedDispatcher.dispatchOnBackProgressed(BackEventCompat(400f, 500f, 0.42f, BackEventCompat.EDGE_LEFT))
            }
            SystemClock.sleep(120)
        }
        fun complete(expected: String) {
            main { activity.onBackPressedDispatcher.onBackPressed() }
            SystemClock.sleep(650)
            assertEquals(expected, route())
        }
        try {
            SystemClock.sleep(1100)
            main {
                language.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
                // Render authenticated UI without credentials or remote requests.
                if (field("connectivityListening").getBoolean(activity)) {
                    val manager = activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
                    manager.unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "back-ui-fixture")
                for (name in listOf("profileLoading", "remoteHomeLoading", "remoteLoading", "remoteSessionsLoading")) {
                    @Suppress("UNCHECKED_CAST")
                    (state(activity, name) as MutableState<Boolean>).value = true
                }
                @Suppress("UNCHECKED_CAST")
                (state(activity, "networkAvailable") as MutableState<Boolean>).value = false
                user.value = LoginUser("back-ui-fixture", null, null, "返回交互测试")
            }
            for (theme in listOf(AppThemePreference.LIGHT, AppThemePreference.DARK)) {
                main { appearance.selectTheme(theme); feedback.reset() }
                go("HOME"); go("PROFILE")
                start(); shot("profile-back-${theme.name}")
                main { activity.onBackPressedDispatcher.dispatchOnBackCancelled() }
                SystemClock.sleep(500)
                assertEquals("PROFILE", route())
                go("PROFILE_HELP"); go("PROFILE_FEEDBACK")
                start(); shot("feedback-back-${theme.name}")
                complete("PROFILE_HELP")
                go("PROFILE_FEEDBACK")
                if (theme == AppThemePreference.LIGHT) {
                    fun editable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                        if (node == null) return null
                        if (node.isEditable) return node
                        for (i in 0 until node.childCount) editable(node.getChild(i))?.let { return it }
                        return null
                    }
                    fun imeVisible(): Boolean {
                        var visible = false
                        main { visible = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
                            ?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()) == true }
                        return visible
                    }
                    inst.uiAutomation.clearCache()
                    assertTrue(requireNotNull(editable(inst.uiAutomation.rootInActiveWindow)).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    SystemClock.sleep(600)
                    assertTrue("Feedback editor opens keyboard", imeVisible())
                    main { activity.onBackPressedDispatcher.onBackPressed() }
                    SystemClock.sleep(600)
                    assertFalse("First back dismisses keyboard", imeVisible())
                    assertEquals("PROFILE_FEEDBACK", route())
                }
                main { feedback.setText(TextFieldValue("This draft must survive a cancelled return")) }
                start(); complete("PROFILE_FEEDBACK")
                assertTrue(feedback.confirmDiscard)
                assertEquals("This draft must survive a cancelled return", feedback.editor.text)
                tap("继续编辑")
                assertFalse(feedback.confirmDiscard)
                assertEquals("PROFILE_FEEDBACK", route())
                // Simulate an in-flight submission without sending feedback.
                main {
                    @Suppress("UNCHECKED_CAST")
                    (FeedbackState::class.java.getDeclaredField("stage\$delegate").apply { isAccessible = true }.get(feedback) as MutableState<String>).value = "sending"
                }
                start(); complete("PROFILE_FEEDBACK")
                assertFalse(feedback.confirmDiscard)
                main { feedback.reset() }
                start(); complete("PROFILE_HELP")
                start(); complete("PROFILE")
                start(); complete("HOME")
                main {
                    @Suppress("UNCHECKED_CAST")
                    (state(activity, "agentSettingsRequest") as MutableState<AgentSettingsRequest?>).value =
                        AgentSettingsRequest("back-ui-fixture", "offline-device", "main", "Lobster", null, null)
                }
                go("AGENT_SETTINGS")
                tap("助手身份")
                SystemClock.sleep(400)
                start(); shot("agent-nested-back-${theme.name}")
                complete("AGENT_SETTINGS")
                inst.uiAutomation.clearCache()
                assertNotNull("Child back returns to Agent overview", find(inst.uiAutomation.rootInActiveWindow, "助手记忆"))
                start(); complete("HOME")
            }
        } finally {
            main { feedback.reset(); user.value = oldUser; language.select(oldLanguage); appearance.selectTheme(oldTheme); activity.finish() }
        }
    }
}
