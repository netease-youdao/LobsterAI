package com.youdao.lobsterai

import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DirectVoiceComposerTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    private class Fixture : AutoCloseable {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        private val originalFlags = automation.serviceInfo.flags
        private val originalLanguage = if (L10n.languageTag == "zh-Hans") AppLanguage.SIMPLIFIED_CHINESE else AppLanguage.ENGLISH
        val activity = foregroundUiTestActivity()
        val draft = mutableStateOf("")
        val phase = mutableStateOf(VoiceInputPhase.IDLE)
        val stop = mutableStateOf(false)
        val available = mutableStateOf(true)
        val voiceAvailable = mutableStateOf(true)
        val present = mutableStateOf(true)
        val focusRequest = mutableStateOf(0)
        val fontScale = mutableStateOf(1f)
        val composerBounds = java.util.concurrent.atomic.AtomicReference(androidx.compose.ui.geometry.Rect.Zero)
        val starts = AtomicInteger()
        val invalidations = AtomicInteger()
        val hasAttachments = mutableStateOf(true)
        val sends = AtomicInteger()
        val attachments = AtomicInteger()
        val backgroundTaps = AtomicInteger()
        var allowRecording = true
        lateinit var blur: () -> Unit
        private var downTime = 0L
        private var initial = Rect()
        init {
            automation.serviceInfo = automation.serviceInfo.apply {
                flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
            }
            main {
                L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                activity.setContent {
                    val focus = LocalFocusManager.current
                    val keyboard = LocalSoftwareKeyboardController.current
                    SideEffect { blur = { focus.clearFocus(); keyboard?.hide() } }
                    CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale.value)) {
                        LobsterTheme { Surface(Modifier.fillMaxSize()) {
                            // Match the actual page's outside-tap keyboard dismissal.
                            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)
                                .pointerInput(Unit) {
                                    detectTapGestures {
                                        backgroundTaps.incrementAndGet()
                                        focus.clearFocus()
                                        keyboard?.hide()
                                    }
                                }) {
                                if (present.value) TaskComposerField(
                                    modifier = Modifier.align(Alignment.BottomCenter).imePadding()
                                        .onGloballyPositioned {
                                            val bounds = it.boundsInRoot()
                                            composerBounds.set(bounds)
                                        },
                                    text = draft.value, onTextChange = { draft.value = it },
                                    placeholder = "分配一个任务或提问任何问题", hasAttachments = hasAttachments.value,
                                    canSend = available.value, canStartVoiceInput = voiceAvailable.value,
                                    onAttachment = { attachments.incrementAndGet() },
                                    onVoice = {
                                        starts.incrementAndGet()
                                        if (allowRecording) phase.value = VoiceInputPhase.RECORDING
                                    },
                                    voicePhase = phase.value,
                                    voiceStartedAt = remember(phase.value) { SystemClock.elapsedRealtime() },
                                    onVoiceFinish = { phase.value = VoiceInputPhase.TRANSCRIBING },
                                    onVoiceCancel = { phase.value = VoiceInputPhase.IDLE },
                                    onVoiceInvalidated = {
                                        if (phase.value != VoiceInputPhase.IDLE) {
                                            invalidations.incrementAndGet()
                                            phase.value = VoiceInputPhase.IDLE
                                        }
                                    },
                                    textFocusRequest = focusRequest.value,
                                    onTextFocusRequestConsumed = { request ->
                                        if (focusRequest.value == request) focusRequest.value = 0
                                    },
                                    onSend = { sends.incrementAndGet() },
                                    stopControl = if (stop.value) TaskComposerStopControl(true, false) {} else null,
                                )
                            }
                        } }
                    }
                }
            }
            settle()
        }
        // A recording has an infinite waveform animation; do not wait for global UI idleness.
        fun main(block: () -> Unit) { instrumentation.runOnMainSync(block); SystemClock.sleep(80) }
        fun settle() { SystemClock.sleep(250); instrumentation.runOnMainSync {} }
        private fun search(node: AccessibilityNodeInfo?, match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
            if (node == null) return null
            if (android.os.Build.VERSION.SDK_INT < 33 && !node.refresh()) return null
            if (match(node)) return node
            for (i in 0 until node.childCount) search(node.getChild(i), match)?.let { return it }
            return null
        }
        fun node(match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < deadline) {
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                automation.windows.filter { it.type == android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION }
                    .forEach { search(it.root, match)?.let { return it } }
                search(automation.rootInActiveWindow, match)?.let { return it }
                SystemClock.sleep(50)
            }
            error("Composer node did not appear")
        }
        fun hasNode(match: (AccessibilityNodeInfo) -> Boolean): Boolean {
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            return automation.windows.any { search(it.root, match) != null }
        }
        fun editor() = node { it.isEditable }
        fun bounds(node: AccessibilityNodeInfo) = Rect().also { node.getBoundsInScreen(it) }
        fun click(label: String) {
            var node = node { it.contentDescription?.toString() == label || it.text?.toString() == label }
            while (!node.isClickable) node = node.parent ?: error("Not clickable: $label")
            assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            settle()
        }
        fun event(action: Int, x: Float = initial.exactCenterX(), y: Float = initial.exactCenterY()) {
            if (action == MotionEvent.ACTION_DOWN) downTime = SystemClock.uptimeMillis()
            val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, x, y, 0).apply {
                source = android.view.InputDevice.SOURCE_TOUCHSCREEN
            }
            try { assertTrue(automation.injectInputEvent(event, true)) } finally { event.recycle() }
        }
        fun down(node: AccessibilityNodeInfo = editor()) {
            initial = bounds(node)
            downTime = SystemClock.uptimeMillis()
            event(MotionEvent.ACTION_DOWN)
        }
        fun tap() { down(); SystemClock.sleep(50); event(MotionEvent.ACTION_UP); settle() }
        fun hold() { down(); SystemClock.sleep(350); instrumentation.runOnMainSync {} }
        override fun close() {
            automation.serviceInfo = automation.serviceInfo.apply { flags = originalFlags }
            main {
                phase.value = VoiceInputPhase.IDLE
                present.value = false
                blur()
                L10n.configure(originalLanguage)
            }
            settle()
            main { activity.finish() }
            val deadline = SystemClock.uptimeMillis() + 3000
            while (!activity.isDestroyed && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(50)
            assertTrue("Fixture activity must be destroyed before the next test", activity.isDestroyed)
        }
    }

    @Test fun tapAndNativeEditingNeverTriggerDirectRecording() = Fixture().use { f ->
        f.tap()
        assertTrue("Editor tap must win over the page dismissal gesture", f.editor().isFocused)
        assertEquals("Editor tap must not dismiss the keyboard", 0, f.backgroundTaps.get())
        f.hold(); f.event(MotionEvent.ACTION_UP); f.settle()
        assertEquals(0, f.starts.get())
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "已有草稿") }
        assertTrue(f.editor().performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args))
        f.main { f.blur() }
        f.hold(); f.event(MotionEvent.ACTION_UP); f.settle()
        assertEquals(0, f.starts.get())
        assertEquals("已有草稿", f.draft.value)
    }

    @Test fun outsideTapStillDismissesEditingAndNextEditorTapRefocuses() = Fixture().use { f ->
        val idleBounds = f.bounds(f.editor())
        f.tap()
        assertTrue(f.editor().isFocused)
        f.event(MotionEvent.ACTION_DOWN, 30f, 250f)
        SystemClock.sleep(50)
        f.event(MotionEvent.ACTION_UP, 30f, 250f)
        f.settle()
        assertFalse(f.editor().isFocused)
        assertEquals(1, f.backgroundTaps.get())
        // The keyboard animates the editor back to its idle position.
        f.node { it.isEditable && f.bounds(it) == idleBounds }
        f.tap()
        assertTrue(f.editor().isFocused)
        assertEquals(1, f.backgroundTaps.get())
        assertEquals(0, f.starts.get())
    }

    @Test fun emptyTextModeShowsDisabledSendWithoutCamera() = Fixture().use { f ->
        f.main { f.hasAttachments.value = false; f.draft.value = "" }
        val send = f.node { it.contentDescription?.toString() == "暂不可发送" }
        assertFalse(send.isEnabled)
        assertFalse(f.hasNode { it.contentDescription?.toString() == "拍照" })
        f.main { f.hasAttachments.value = true }
        f.click("发送")
        assertEquals(1, f.sends.get())
    }


    @Test fun cancelRestoresEditorGeometryAcrossFontSizes() = Fixture().use { f ->
        for (scale in listOf(1f, 1.5f, 2f)) {
            f.main { f.fontScale.value = scale }
            val initial = f.composerBounds.get()
            f.click("语音输入")
            f.node { it.contentDescription?.toString() == "取消录音" }
            assertTrue(f.composerBounds.get().height < initial.height)
            f.click("取消录音")
            assertEquals(initial, f.composerBounds.get())
            val attachment = f.bounds(f.node { it.contentDescription?.toString() == "添加附件" })
            assertTrue(attachment.top >= f.bounds(f.editor()).bottom)
        }
    }

    @Test fun remoteSendAvailabilityDoesNotControlDictation() = Fixture().use { f ->
        f.main { f.available.value = false }
        f.click("语音输入")
        assertEquals(VoiceInputPhase.RECORDING, f.phase.value)
        f.click("完成录音")
        f.main { f.available.value = true }
        assertEquals(VoiceInputPhase.TRANSCRIBING, f.phase.value)
        f.main { f.voiceAvailable.value = false }
        f.editor()
        assertEquals(1, f.invalidations.get())
        assertEquals(0, f.sends.get())
    }

    @Test fun tapStartsAndFinishOnlyTranscribesWhileCancelPreservesDraft() = Fixture().use { f ->
        f.main { f.draft.value = "已有草稿" }
        f.click("语音输入")
        f.node { it.text?.toString() == "已有草稿" }
        assertEquals(1, f.starts.get())
        f.click("完成录音")
        assertEquals(VoiceInputPhase.TRANSCRIBING, f.phase.value)
        f.node { it.text?.toString() == "正在识别…" }
        f.click("取消录音")
        assertEquals("已有草稿", f.editor().text.toString())
        assertEquals(0, f.sends.get())
    }

    @Test fun changedDraftAndStopInvalidateDictation() = Fixture().use { f ->
        f.click("语音输入")
        f.main { f.draft.value = "新的草稿" }
        f.node { it.isEditable }
        f.click("语音输入")
        f.click("完成录音")
        f.main { f.stop.value = true }
        f.node { it.contentDescription?.toString() == "停止当前任务" }
        assertEquals(2, f.invalidations.get())
        assertEquals(0, f.sends.get())
    }

    @Test fun emptyDraftRecordingAndFinalizationFrames() = Fixture().use { f ->
        fun snapshot(state: String) {
            if (InstrumentationRegistry.getArguments().getString("captureVoiceFrames") != "true") return
            val bitmap = f.automation.takeScreenshot()
            val dir = f.instrumentation.targetContext.getExternalFilesDir(null)
            java.io.File(dir, "voice-$state.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
            bitmap.recycle()
        }
        f.main { f.hasAttachments.value = false }
        f.editor()
        snapshot("idle")
        f.click("语音输入")
        f.node { it.contentDescription?.toString() == "正在收音" }
        snapshot("recording")
        f.click("完成录音")
        f.node { it.text?.toString() == "正在识别…" }
        snapshot("transcribing")
        f.main {
            f.draft.value = "测试语音草稿"
            f.phase.value = VoiceInputPhase.IDLE
        }
        assertEquals("测试语音草稿", f.editor().text.toString())
        snapshot("draft")
        assertEquals(0, f.sends.get())
    }

    @Test fun rejectedStartLeavesEditorAvailableForRetry() = Fixture().use { f ->
        f.allowRecording = false
        f.click("语音输入")
        f.editor()
        assertEquals(VoiceInputPhase.IDLE, f.phase.value)
        f.allowRecording = true
        f.click("语音输入")
        f.click("取消录音")
        f.editor()
        assertEquals(2, f.starts.get())
    }
}
