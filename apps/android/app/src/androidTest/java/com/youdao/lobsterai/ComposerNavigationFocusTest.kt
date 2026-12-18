package com.youdao.lobsterai

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Uses the real HomeScreen, route lifecycle and composer; no microphone/server is needed. */
@RunWith(AndroidJUnit4::class)
class ComposerNavigationFocusTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun returningHomeDoesNotReplayVoiceEditFocusButNewEditStillFocuses() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val originalFlags = automation.serviceInfo.flags
        automation.serviceInfo = automation.serviceInfo.apply {
            flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        }
        val activity = foregroundUiTestActivity(separateTask = true)
        val previousUser = state(activity, "user")
        var inputMode: ComposerInputModeStore? = null
        var originalVoiceMode = false
        fun main(block: () -> Unit) { instrumentation.runOnMainSync(block) }
        fun settle() { SystemClock.sleep(700); instrumentation.runOnMainSync {} }
        fun search(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.isEditable) return node
            for (i in 0 until node.childCount) search(node.getChild(i))?.let { return it }
            return null
        }
        fun editor(): AccessibilityNodeInfo {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < deadline) {
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                automation.windows.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
                    .forEach { search(it.root)?.let { return it } }
                SystemClock.sleep(50)
            }
            error("Home editor did not appear")
        }
        fun navigate(route: String) {
            main {
                val current = state(activity, "screen")!!
                setState(activity, "screen", current.javaClass.enumConstants!!.first { (it as Enum<*>).name == route })
            }
            settle()
            assertEquals("Expected composer test route", route, (state(activity, "screen") as Enum<*>).name)
        }
        fun assertHomeIdle() {
            assertFalse("Returning home must not replay an old edit focus request", editor().isFocused)
            assertFalse("Returning home must keep the keyboard hidden",
                automation.windows.any { it.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD })
        }
        try {
            main {
                inputMode = field("composerInputMode").get(activity) as ComposerInputModeStore
                originalVoiceMode = inputMode!!.voiceMode
                inputMode!!.selectVoiceMode(false)
                if (previousUser == null) {
                    setState(activity, "user", LoginUser("composer-navigation-fixture", null, null, null))
                    // This test exercises an editable desktop destination. A missing desktop now locks the empty field.
                    val desktop = RemoteDesktop("focus-desktop", "Office", null, null, "online", null,
                        true, true, true, hasControlAccess = true, protocolVersion = 1, capabilities = setOf("session.create"))
                    val client = RemoteDevicesClient(instrumentation.targetContext)
                    RemoteDevicesClient::class.java.getDeclaredField("controlCapabilities").apply { isAccessible = true }
                        .set(client, RemoteControlCapabilities(true, 32768))
                    setState(activity, "remoteHomeLoading", true)
                    setState(activity, "remoteLoading", true)
                    setState(activity, "networkAvailable", true)
                    setState(activity, "remoteSnapshot", RemoteDesktopSnapshot(listOf(desktop), 1))
                    setState(activity, "selectedRemoteDeviceId", desktop.id)
                    setState(activity, "remoteClient", client)
                } else {
                    // Keep the focus scenario editable while the signed-in account refreshes its devices.
                    setState(activity, "draft", "existing draft")
                    setState(activity, "cloudDraft", "existing draft")
                }
                setState(activity, "showLaunchScreen", false)
            }
            navigate("HOME")
            assertHomeIdle()
            navigate("PROFILE_ABOUT"); navigate("HOME")
            assertHomeIdle()
            // Seed exactly the state emitted by a completed voice "Edit" result.
            main {
                MainActivity::class.java.getDeclaredMethod("setComposerDraft", String::class.java).apply {
                    isAccessible = true
                }.invoke(activity, "voice edit draft")
                setState(activity, "homeVoiceEditFocusRequest", 1)
            }
            settle()
            assertTrue("A fresh voice edit must focus the editor", editor().isFocused)
            navigate("PROFILE_ABOUT"); navigate("HOME")
            assertHomeIdle()
            assertEquals("voice edit draft", editor().text.toString())
            main { setState(activity, "homeVoiceEditFocusRequest", 2) }
            settle()
            assertTrue("A later voice edit must still focus the editor", editor().isFocused)
            navigate("PROFILE_ABOUT"); navigate("HOME")
            assertHomeIdle()
        } finally {
            main {
                inputMode?.selectVoiceMode(originalVoiceMode)
                setState(activity, "user", previousUser)
                activity.finish()
            }
            automation.serviceInfo = automation.serviceInfo.apply { flags = originalFlags }
            val deadline = SystemClock.uptimeMillis() + 3000
            while (!activity.isDestroyed && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
        }
    }

    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? =
        (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST")
    private fun setState(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
