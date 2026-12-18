package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Surface
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VoiceFailurePresentationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun voiceEditFocusMovesCursorToEndAndPreservesManualSelection() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(
            Intent(instrumentation.targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ) as MainActivity
        val draft = mutableStateOf("原草稿")
        val voiceMode = mutableStateOf(true)
        val focusRequest = mutableStateOf(0)
        val canSend = mutableStateOf(true)
        val draftWrites = java.util.concurrent.atomic.AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Surface(Modifier.fillMaxSize()) {
                            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                                TaskComposerField(
                                    modifier = Modifier.align(Alignment.BottomCenter),
                                    text = draft.value,
                                    onTextChange = { draftWrites.incrementAndGet(); draft.value = it },
                                    placeholder = "", canSend = canSend.value,
                                    onAttachment = {}, onVoice = {},
                                    voicePhase = if (voiceMode.value) VoiceInputPhase.TRANSCRIBING else VoiceInputPhase.IDLE, textFocusRequest = focusRequest.value,
                                    onSend = {},
                                )
                            }
                        }
                    }
                }
            }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync {
                // Simulates the shared Home/detail ASR completion and edit request.
                draft.value = "原草稿 识别结果🙂"
                voiceMode.value = false
                focusRequest.value += 1
            }
            fun findField(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                if (node == null) return null
                if (node.isEditable && node.text?.toString() == draft.value) return node
                for (index in 0 until node.childCount) findField(node.getChild(index))?.let { return it }
                return null
            }
            fun awaitSelection(position: Int): AccessibilityNodeInfo {
                val deadline = SystemClock.uptimeMillis() + 3000
                while (SystemClock.uptimeMillis() < deadline) {
                    instrumentation.waitForIdleSync()
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    val field = findField(automation.rootInActiveWindow)
                    if (field?.textSelectionStart == position && field.textSelectionEnd == position) return field
                    SystemClock.sleep(50)
                }
                throw AssertionError("Expected focused editor selection at $position")
            }
            val field = awaitSelection(draft.value.length)
            assertEquals(0, draftWrites.get())
            val selection = android.os.Bundle().apply {
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 1)
                putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, 1)
            }
            org.junit.Assert.assertTrue(field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, selection))
            awaitSelection(1)
            instrumentation.runOnMainSync { canSend.value = false }
            awaitSelection(1)
            assertEquals(0, draftWrites.get())
            val beforeTyping = draft.value
            instrumentation.sendStringSync("X")
            awaitSelection(2)
            assertEquals(beforeTyping.substring(0, 1) + "X" + beforeTyping.substring(1), draft.value)
            assertEquals(1, draftWrites.get())
            instrumentation.runOnMainSync { voiceMode.value = true }
            instrumentation.waitForIdleSync()
            instrumentation.runOnMainSync {
                draft.value += " 再次识别"
                voiceMode.value = false
                focusRequest.value += 1
            }
            awaitSelection(draft.value.length)
            assertEquals(1, draftWrites.get())
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
        }
    }

}
