package com.youdao.lobsterai

import android.os.Bundle
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class ComposerMultilineTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun growingExpandingAndCollapsingPreserveDraftAndActions() = exerciseEditor(emptyList())

    @Test fun manySkillsAndLongTextKeepKeyboardAndFullscreenActionsReachable() =
        exerciseEditor((1..20).map { CloudSkill("selected-long-skill-$it", "1") })

    private fun exerciseEditor(skills: List<CloudSkill>) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val originalServiceFlags = automation.serviceInfo.flags
        automation.serviceInfo = automation.serviceInfo.apply {
            flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        }
        val activity = foregroundUiTestActivity()
        val draft = mutableStateOf("")
        lateinit var clearEditorFocus: () -> Unit
        val composerBottom = java.util.concurrent.atomic.AtomicInteger()
        val footerBottom = java.util.concurrent.atomic.AtomicInteger()
        val sends = AtomicInteger()
        val attachments = AtomicInteger()
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    val focusManager = androidx.compose.ui.platform.LocalFocusManager.current
                    val keyboard = androidx.compose.ui.platform.LocalSoftwareKeyboardController.current
                    // Match page actions: focus removal and IME dismissal are separate
                    // requests. Accessibility text edits can leave the IME visible.
                    androidx.compose.runtime.SideEffect {
                        clearEditorFocus = { focusManager.clearFocus(); keyboard?.hide() }
                    }
                    LobsterTheme { Surface {
                        Column(Modifier.fillMaxSize().padding(16.dp)) {
                            Spacer(Modifier.weight(1f))
                            TaskComposerField(modifier = Modifier.onGloballyPositioned {
                                    composerBottom.set(it.boundsInRoot().bottom.toInt())
                                }, text = draft.value, onTextChange = { draft.value = it },
                                selectedSkills = skills, skillsEditable = true,
                                placeholder = "描述任务", onAttachment = { attachments.incrementAndGet() },
                                onVoice = {}, onSend = { sends.incrementAndGet() })
                            ComposerGenerationNotice(Modifier.onGloballyPositioned {
                                footerBottom.set(it.boundsInRoot().bottom.toInt())
                            })
                        }
                    } }
                }
            }
            instrumentation.waitForIdleSync()
            fun find(node: AccessibilityNodeInfo?, match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
                if (node == null) return null
                if (match(node)) return node
                for (i in 0 until node.childCount) find(node.getChild(i), match)?.let { return it }
                return null
            }
            fun waitNode(match: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
                val deadline = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < deadline) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    automation.windows.filter {
                        it.type == android.view.accessibility.AccessibilityWindowInfo.TYPE_APPLICATION
                    }.forEach { window -> find(window.root, match)?.let { return it } }
                    find(automation.rootInActiveWindow, match)?.let { return it }
                    SystemClock.sleep(50)
                }
                error("Composer node did not appear")
            }
            fun clickLabel(label: String) {
                var node = waitNode { it.contentDescription?.toString() == label || it.text?.toString() == label }
                while (!node.isClickable) node = node.parent ?: error("Action is not clickable: $label")
                assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                instrumentation.waitForIdleSync()
            }
            fun bounds(node: AccessibilityNodeInfo) = android.graphics.Rect().also { node.getBoundsInScreen(it) }
            var checkDetails = ""
            fun waitUntil(message: String, condition: () -> Boolean) {
                val deadline = SystemClock.uptimeMillis() + 5000
                while (SystemClock.uptimeMillis() < deadline) {
                    if (condition()) return
                    SystemClock.sleep(50)
                }
                val passed = condition()
                assertTrue("$message $checkDetails", passed)
            }
            fun attachmentBounds() = bounds(waitNode { it.contentDescription?.toString() == L10n.source("添加附件") })
            val noticeLabel = L10n.source("内容由 AI 生成，仅供参考")
            waitNode { it.text?.toString() == noticeLabel }
            // A previous test's IME/window transition may still clip accessibility
            // bounds after the new Activity is idle. Measure only settled geometry.
            instrumentation.runOnMainSync { clearEditorFocus() }
            waitUntil("Initial keyboard must be hidden") {
                automation.windows.none { it.type == android.view.accessibility.AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            }
            var previousBounds = android.graphics.Rect()
            var stableSince = SystemClock.uptimeMillis()
            waitUntil("Initial compact editor bounds must settle") {
                val current = bounds(waitNode { it.isEditable })
                if (current != previousBounds) {
                    previousBounds = current
                    stableSince = SystemClock.uptimeMillis()
                }
                !current.isEmpty && SystemClock.uptimeMillis() - stableSince >= 350
            }
            val input = waitNode { it.isEditable }
            val compactHeight = bounds(input).height()
            assertTrue("Unfocused actions must already be below the editor",
                attachmentBounds().top >= bounds(input).bottom)
            assertTrue(input.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            waitUntil("Focus must keep actions below the editor") {
                attachmentBounds().top >= bounds(waitNode { it.isEditable }).bottom
            }
            waitUntil("Keyboard must be visible during footer assertion") {
                automation.windows.any { it.type == android.view.accessibility.AccessibilityWindowInfo.TYPE_INPUT_METHOD }
            }
            waitUntil("Keyboard must hide the generation notice") {
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                find(automation.rootInActiveWindow) { it.text?.toString() == noticeLabel } == null
            }
            val expectedGap = 12 * instrumentation.targetContext.resources.displayMetrics.density
            waitUntil("Hidden notice must keep a 12dp gap below the composer (footer=${footerBottom.get()}, composer=${composerBottom.get()}, expected=$expectedGap)") {
                kotlin.math.abs((footerBottom.get() - composerBottom.get()) - expectedGap) <= 2f
            }
            val longDraft = (1..30).joinToString("\n") { "第${it}行，多行输入测试 abc 🙂" }
            assertTrue(waitNode { it.isEditable }.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, longDraft) }))
            waitUntil("Multiline draft must grow after focus") {
                bounds(waitNode { it.isEditable }).height() > compactHeight
            }
            instrumentation.runOnMainSync { clearEditorFocus() }
            waitUntil("Blur must restore compact height") {
                val node = waitNode { it.isEditable }
                checkDetails = "focused=${node.isFocused} bounds=${bounds(node)} compactHeight=$compactHeight"
                !node.isFocused && bounds(node).height() <= compactHeight + 1
            }
            waitNode { it.text?.toString() == noticeLabel }
            SystemClock.sleep(500) // Let the IME finish moving the bottom composer.
            val compactBounds = bounds(waitNode { it.isEditable })
            val pressTime = SystemClock.uptimeMillis()
            val pressX = (compactBounds.left + 20).toFloat()
            val pressY = compactBounds.centerY().toFloat()
            android.view.MotionEvent.obtain(pressTime, pressTime, android.view.MotionEvent.ACTION_DOWN,
                pressX, pressY, 0).also { automation.injectInputEvent(it, true); it.recycle() }
            try {
                SystemClock.sleep(700)
                assertTrue("Long press must not reflow the editor while held",
                    bounds(waitNode { it.isEditable }).height() <= compactHeight + 1)
            } finally {
                android.view.MotionEvent.obtain(pressTime, SystemClock.uptimeMillis(), android.view.MotionEvent.ACTION_UP,
                    pressX, pressY, 0).also { automation.injectInputEvent(it, true); it.recycle() }
            }
            waitUntil("Release must expand the focused editor") {
                val node = waitNode { it.isEditable }
                node.isFocused && bounds(node).height() > compactHeight
            }
            val selected = waitNode { it.isEditable }
            assertTrue("Long press selection must survive expansion", selected.textSelectionEnd > selected.textSelectionStart)
            assertEquals("Focus transitions must preserve the draft", longDraft, draft.value)
            clickLabel(L10n.source("放大输入框"))
            assertEquals(longDraft, draft.value)
            waitNode { it.contentDescription?.toString() == L10n.source("缩小输入框") }
            if (skills.isNotEmpty()) {
                val dialog = waitNode { it.contentDescription?.toString() == L10n.source("缩小输入框") }
                assertNull(find(dialog.window?.root) { it.contentDescription?.toString()?.startsWith(L10n.source("移除技能")) == true })
            }
            val expanded = waitNode { it.isEditable && it.isFocused &&
                it.actionList.any { action -> action.id == AccessibilityNodeInfo.ACTION_SET_TEXT } }
            val expandedDraft = longDraft + "\n放大后新增一行"
            assertTrue("Expanded editor must allow text edits", expanded.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT,
                Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, expandedDraft) }))
            val menuInput = waitNode { it.isEditable && it.isFocused &&
                it.actionList.any { action -> action.id == AccessibilityNodeInfo.ACTION_SET_TEXT } }
            val bounds = android.graphics.Rect().also { menuInput.getBoundsInScreen(it) }
            val downTime = SystemClock.uptimeMillis()
            val x = (bounds.left + 80).toFloat()
            val y = (bounds.top + 60).toFloat()
            android.view.MotionEvent.obtain(downTime, downTime, android.view.MotionEvent.ACTION_DOWN, x, y, 0).also {
                automation.injectInputEvent(it, true); it.recycle()
            }
            SystemClock.sleep(700)
            android.view.MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), android.view.MotionEvent.ACTION_UP, x, y, 0).also {
                automation.injectInputEvent(it, true); it.recycle()
            }
            clickLabel(L10n.source("换行"))
            assertEquals("Menu newline must not send", 0, sends.get())
            assertNotEquals("Menu newline edits the draft", expandedDraft, draft.value)
            val editedDraft = draft.value
            clickLabel(L10n.source("缩小输入框"))
            waitNode { it.isEditable && it.isFocused }
            assertEquals(editedDraft, draft.value)
            clickLabel(L10n.source("添加附件"))
            assertEquals(1, attachments.get())
            clickLabel(L10n.source("发送"))
            assertEquals(1, sends.get())
            assertEquals(editedDraft, draft.value)
        } finally {
            automation.serviceInfo = automation.serviceInfo.apply { flags = originalServiceFlags }
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
