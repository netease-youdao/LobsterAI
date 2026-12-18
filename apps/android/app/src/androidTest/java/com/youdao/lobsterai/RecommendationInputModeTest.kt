package com.youdao.lobsterai

import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.Job
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/** Click the real home recommendation sheet; no microphone or remote submission is used. */
@RunWith(AndroidJUnit4::class)
class RecommendationInputModeTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val example = homeCapabilities.first().cases.first()

    @Test fun voiceRecommendationShowsEditableTextIncludingRepeatedSelection() = Fixture().use { f ->
        repeat(2) { iteration ->
            if (iteration > 0) {
                // Selecting a prompt focuses the draft. Close the keyboard to reveal the cards again.
                f.instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
                f.settle()
            }
            f.main { f.mode.selectVoiceMode(true) }
            f.node { it.isEditable }
            f.click("数据分析")
            f.click(example.title)
            assertEquals(example.prompt, f.node { it.isEditable }.text.toString())
            f.main {
                assertFalse(f.mode.voiceMode)
                assertFalse(ComposerInputModeStore.create(f.activity).voiceMode)
                assertEquals(example.prompt, f.state("draft"))
                assertEquals(false, f.state("remoteHomeSubmitting"))
                assertNull(f.state("selectedRecommendation"))
            }
        }
        val editor = f.node { it.isEditable }
        assertTrue(editor.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "${example.prompt}，按时间排序")
        }))
        f.settle()
        f.main { assertEquals("${example.prompt}，按时间排序", f.state("draft")) }
    }

    @Test fun dismissingRecommendationsKeepsVoiceModeAndExistingDraft() = Fixture().use { f ->
        f.main { f.mode.selectVoiceMode(true); f.setState("draft", "原有草稿") }
        f.click("数据分析")
        f.click("关闭推荐示例")
        f.node { it.isEditable }
        f.main {
            assertTrue(f.mode.voiceMode)
            assertEquals("原有草稿", f.state("draft"))
        }
    }

    @Test fun sameRecommendationCancelsPendingRecognitionAndPreservesAttachments() = Fixture().use { f ->
        val timeout = Job()
        var attachment: Any? = null
        f.main {
            f.mode.selectVoiceMode(true)
            f.setState("draft", example.prompt)
            val attachmentType = MainActivity::class.java.declaredClasses.single { it.simpleName == "HomeAttachment" }
            attachment = attachmentType.declaredConstructors.single { !it.isSynthetic }
                .apply { isAccessible = true }.newInstance("test-file", "note.txt", false, null, null, false, "text/plain", null, null)
            f.attachments().add(attachment!!)
        }
        f.click("数据分析")
        f.main {
            val targetType = MainActivity::class.java.declaredClasses.single { it.simpleName == "VoiceTarget" }
            val target = targetType.enumConstants!!.single { (it as Enum<*>).name == "HOME" }
            val requestType = MainActivity::class.java.declaredClasses.single { it.simpleName == "VoiceRequest" }
            val request = requestType.declaredConstructors.single { it.parameterCount == 9 }
                .apply { isAccessible = true }.newInstance(target, "test-owner", null, example.prompt, null,
                    UUID.randomUUID(), false, SystemClock.elapsedRealtime(), AppAnalytics.begin(RLogAction.VOICE, "operation" to "record"))
            f.field("voiceRequest").set(f.activity, request)
            f.field("voiceRecognitionTimeoutJob").set(f.activity, timeout)
            f.setState("voicePhase", VoiceInputPhase.TRANSCRIBING)
        }
        f.click(example.title)
        assertEquals(example.prompt, f.node { it.isEditable }.text.toString())
        f.main {
            assertFalse(f.mode.voiceMode)
            assertEquals(VoiceInputPhase.IDLE, f.state("voicePhase"))
            assertNull(f.field("voiceRequest").get(f.activity))
            assertNull(f.field("voiceRecognitionTimeoutJob").get(f.activity))
            assertTrue(timeout.isCancelled)
            assertEquals(listOf(attachment), f.attachments().toList())
            assertEquals(false, f.state("remoteHomeSubmitting"))
        }
    }

    @Test fun losingHomeTargetPreservesDraftAndDoesNotChangeReadableHistoryTarget() = Fixture().use { f ->
        val previous = RemoteDesktop("old", "History PC", null, null, "offline", null, true, true, true,
            hasControlAccess = true, protocolVersion = 1, capabilities = setOf("session.create"))
        val next = previous.copy(id = "next", name = "Task PC", connectionStatus = "online")
        fun snapshot(vararg devices: RemoteDesktop) = RemoteDesktopSnapshot(devices.toList(), null)
        f.main {
            f.setState("selectedRemoteDeviceId", previous.id)
            f.setState("draft", "unfinished")
            f.setState("remoteSnapshot", snapshot(previous, next))
        }
        f.node { it.text?.toString() == next.displayName }
        f.main { f.setState("remoteSnapshot", snapshot(previous, next.copy(remoteEnabled = false))) }
        f.node { it.text?.toString() == "连接电脑" }
        f.node { it.contentDescription?.toString() == "暂不可发送" && !it.isEnabled }
        f.main {
            assertEquals(previous.id, f.state("selectedRemoteDeviceId"))
            assertEquals("unfinished", f.state("draft"))
            f.setState("remoteSnapshot", snapshot(previous, next))
        }
        f.node { it.text?.toString() == next.displayName }
        f.main { assertEquals("unfinished", f.state("draft")) }
    }

    private class Fixture : AutoCloseable {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity(separateTask = true)
        val mode get() = field("composerInputMode").get(activity) as ComposerInputModeStore
        private val language get() = field("languageStore").get(activity) as AppLanguageStore
        private val fixtureUser = LoginUser("recommendation-test-" + UUID.randomUUID(), null, null, null)
        private val savedState = linkedMapOf<String, Any?>()
        private var savedAttachments = emptyList<Any>()
        private var previousMode = false
        private var previousLanguage = AppLanguagePreference.SYSTEM
        init {
            main {
                for (name in listOf("user", "screen", "draft", "selectedRemoteDeviceId", "selectedHomeAgentId",
                    "remoteSnapshot", "remoteHomeMetadata", "remoteHomeLoading", "networkAvailable")) {
                    savedState[name] = state(name)
                }
                savedAttachments = attachments().toList()
                attachments().clear()
                // Use the desktop main agent, independent of the user's runtime, device, agent and draft preferences.
                setState("networkAvailable", false)
                setState("remoteHomeLoading", true)
                setState("selectedRemoteDeviceId", null)
                setState("selectedHomeAgentId", "main")
                setState("remoteSnapshot", null)
                setState("remoteHomeMetadata", null)
                setState("draft", "")
                setState("user", fixtureUser)
                val route = state("screen") as Enum<*>
                setState("screen", route.declaringJavaClass.enumConstants.single { it.name == "HOME" })
                previousMode = mode.voiceMode
                previousLanguage = language.preference
                language.select(AppLanguagePreference.SIMPLIFIED_CHINESE)
            }
        }
        fun settle() { instrumentation.waitForIdleSync(); SystemClock.sleep(250) }
        fun main(block: () -> Unit) { instrumentation.runOnMainSync(block); settle() }
        fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
        fun state(name: String): Any? = MainActivity::class.java
            .getDeclaredMethod("get" + name.replaceFirstChar { it.uppercase() })
            .apply { isAccessible = true }.invoke(activity)

        fun setState(name: String, value: Any?) {
            val setter = "set" + name.replaceFirstChar { it.uppercase() }
            MainActivity::class.java.declaredMethods.single { it.name == setter && it.parameterCount == 1 }
                .apply { isAccessible = true }.invoke(activity, value)
        }
        @Suppress("UNCHECKED_CAST") fun attachments() = field("attachments").get(activity) as MutableList<Any>
        fun node(predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                node ?: return null
                if (predicate(node)) return node
                for (i in 0 until node.childCount) find(node.getChild(i))?.let { return it }
                return null
            }
            val deadline = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < deadline) {
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                find(automation.rootInActiveWindow)?.let { return it }
                SystemClock.sleep(80)
            }
            throw AssertionError("Expected home UI element missing")
        }
        fun click(label: String) {
            var target = node { it.text?.lines()?.any { line -> line.trim() == label } == true || it.contentDescription?.toString() == label }
            while (!target.isClickable) target = target.parent ?: throw AssertionError("Not clickable: $label")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            settle()
        }
        override fun close() {
            main {
                mode.selectVoiceMode(previousMode)
                language.select(previousLanguage)
                attachments().apply { clear(); addAll(savedAttachments) }
                savedState.forEach { (name, value) -> setState(name, value) }
                RemoteCommandStore(activity).clearOwner(fixtureUser.userId)
                activity.finishAndRemoveTask()
            }
        }
    }
}
