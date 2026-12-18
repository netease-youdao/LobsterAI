package com.youdao.lobsterai

import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises composing edits through Compose's actual Android InputConnection. No server calls. */
@RunWith(AndroidJUnit4::class)
class ComposerImeSubmissionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    private class Fixture(val accepts: Boolean = true) : AutoCloseable {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        val draft = mutableStateOf("")
        val canSend = mutableStateOf(true)
        val sends = mutableListOf<String>()
        init {
            main {
                activity.setContent {
                    LobsterTheme { Surface {
                        Column(Modifier.fillMaxSize().padding(16.dp)) {
                            Spacer(Modifier.weight(1f))
                            TaskComposerField(text = draft.value, onTextChange = { draft.value = it },
                                placeholder = "IME regression", canSend = canSend.value,
                                onAttachment = {}, onVoice = {}, onSend = {
                                    sends.add(draft.value)
                                    if (accepts) draft.value = ""
                                })
                        }
                    } }
                }
            }
            settle()
        }
        fun main(block: () -> Unit) = instrumentation.runOnMainSync(block)
        fun settle() { instrumentation.waitForIdleSync(); SystemClock.sleep(250) }
        fun find(node: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
            if (node == null) return null
            if (predicate(node)) return node
            for (i in 0 until node.childCount) find(node.getChild(i), predicate)?.let { return it }
            return null
        }
        fun node(predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (SystemClock.uptimeMillis() < deadline) {
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                find(automation.rootInActiveWindow, predicate)?.let { return it }
                SystemClock.sleep(50)
            }
            error("Composer node not found")
        }
        fun focus(): InputConnection {
            assertTrue(node { it.isEditable }.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            settle()
            return connection()
        }
        fun connectionWithInfo(): Pair<InputConnection, EditorInfo> {
            fun input(view: View): Pair<InputConnection, EditorInfo>? {
                if (view.hasFocus() && view.onCheckIsTextEditor()) {
                    val info = EditorInfo()
                    view.onCreateInputConnection(info)?.let { return it to info }
                }
                if (view is ViewGroup) for (i in 0 until view.childCount) input(view.getChildAt(i))?.let { return it }
                return null
            }
            var result: Pair<InputConnection, EditorInfo>? = null
            main { result = input(activity.window.decorView) }
            return checkNotNull(result) { "Focused Compose InputConnection not found" }
        }
        fun connection(): InputConnection = connectionWithInfo().first
        fun compose(connection: InputConnection, text: String) {
            main {
                connection.beginBatchEdit()
                connection.setComposingText(text, 1)
                connection.endBatchEdit()
            }
            settle()
            assertEquals(text, draft.value)
        }
        fun sendButton() {
            var action = node { it.contentDescription?.toString() == L10n.source("发送") }
            while (!action.isClickable) action = action.parent ?: error("Send not clickable")
            assertTrue(action.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            settle()
        }
        fun assertEmpty() {
            assertEquals("", draft.value)
            assertEquals("", node { it.isEditable }.text?.toString().orEmpty())
        }
        override fun close() { main { activity.finish() }; settle() }
    }

    @Test fun sendButtonClearsComposingTextAndRejectsOldConnectionWriteback() = Fixture().use { f ->
        val old = f.focus()
        f.compose(old, "buhaokan")
        f.sendButton()
        assertEquals(listOf("buhaokan"), f.sends)
        f.assertEmpty()
        f.main { old.commitText("buhaokan", 1); old.finishComposingText() }
        f.settle()
        f.assertEmpty()
        val next = f.focus()
        f.main { next.commitText("下一条🙂", 1) }
        f.settle()
        assertEquals("下一条🙂", f.draft.value)
    }

    @Test fun rejectedSubmissionRetainsTextAndAllowsFurtherEditing() = Fixture(accepts = false).use { f ->
        val input = f.focus()
        f.compose(input, "buhaokan")
        f.sendButton()
        assertEquals(listOf("buhaokan"), f.sends)
        assertEquals("buhaokan", f.draft.value)
        val next = f.focus()
        assertEquals("Refocusing must preserve rejected draft", "buhaokan", f.draft.value)
        f.main {
            // The real IME may resume composing the existing word on refocus.
            // Commit that word before inserting a separate committed suffix.
            next.finishComposingText()
            next.setSelection(f.draft.value.length, f.draft.value.length)
            next.commitText("，继续", 1)
        }
        f.settle()
        assertEquals("buhaokan，继续", f.draft.value)
    }

    @Test fun rapidDigitsAndLongCommittedInputSurviveRecomposition() = Fixture().use { f ->
        val connection = f.focus()
        f.main { "12345678".forEach { connection.commitText(it.toString(), 1) } }
        f.settle()
        assertEquals("12345678", f.draft.value)
        val suffix = "这是回归测试".repeat(50)
        f.main { connection.commitText(suffix, 1) }
        f.settle()
        assertEquals("12345678" + suffix, f.draft.value)
        f.sendButton()
        assertEquals(listOf("12345678" + suffix), f.sends)
        f.assertEmpty()
    }

    @Test fun keyboardUsesMultilineEnterActionInsteadOfSend() = Fixture().use { f ->
        f.focus()
        val (input, info) = f.connectionWithInfo()
        assertNotEquals(0, info.inputType and android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE)
        assertNotEquals(0, info.imeOptions and EditorInfo.IME_FLAG_NO_ENTER_ACTION)
        assertEquals(EditorInfo.IME_ACTION_UNSPECIFIED, info.imeOptions and EditorInfo.IME_MASK_ACTION)
        f.main { input.commitText("第一行\n第二行", 1) }
        f.settle()
        assertTrue(f.sends.isEmpty())
        assertEquals("第一行\n第二行", f.draft.value)
    }

    @Test fun unavailableSendDoesNotInterruptComposition() = Fixture().use { f ->
        val input = f.focus()
        f.compose(input, "buhao")
        f.main { f.canSend.value = false }
        f.settle()
        val active = f.connection()
        f.main { active.performEditorAction(EditorInfo.IME_ACTION_SEND) }
        f.settle()
        assertTrue(f.sends.isEmpty())
        f.compose(active, "buhaokan")
    }
}
