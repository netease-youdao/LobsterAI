package com.youdao.lobsterai

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.*
import org.junit.Test
import java.util.Locale

class ComposerEditorPolicyTest {
    @Test fun externalClearDropsCompositionAndClampsSelection() {
        val value = TextFieldValue("buhaokan", TextRange(8), TextRange(0, 8))
        assertEquals(TextFieldValue(""), ComposerEditorPolicy.reconcileDraft(value, ""))
    }
    @Test fun externalReplacementCannotInheritPreviousComposition() {
        val value = TextFieldValue("buhaokan", TextRange(3), TextRange(0, 8))
        val result = ComposerEditorPolicy.reconcileDraft(value, "恢复草稿")
        assertEquals("恢复草稿", result.text)
        assertEquals(TextRange(3), result.selection)
        assertNull(result.composition)
    }
    @Test fun unrelatedUpdatesPreserveCompositionAndSelection() {
        val value = TextFieldValue("中文🙂 buhao", TextRange(10), TextRange(5, 10))
        assertSame(value, ComposerEditorPolicy.reconcileDraft(value, value.text))
    }

    @Test fun newlineInsertsAtCursorAndClearsComposition() {
        val result = ComposerEditorPolicy.insertNewline(TextFieldValue("abcd", TextRange(2), TextRange(0, 2)))
        assertEquals("ab\ncd", result.text)
        assertEquals(TextRange(3), result.selection)
        assertNull(result.composition)
    }
    @Test fun newlineReplacesForwardAndReverseSelections() {
        listOf(TextRange(1, 3), TextRange(3, 1)).forEach {
            val result = ComposerEditorPolicy.insertNewline(TextFieldValue("abcd", it))
            assertEquals("a\nd", result.text)
            assertEquals(TextRange(2), result.selection)
        }
    }
    @Test fun newlineHandlesEmptyDraftAndEmojiBoundaries() {
        assertEquals("\n", ComposerEditorPolicy.insertNewline(TextFieldValue("")).text)
        assertEquals("🙂\na", ComposerEditorPolicy.insertNewline(TextFieldValue("🙂a", TextRange(2))).text)
    }
    @Test fun heightIsBoundedForSmallScreensAndAttachments() {
        assertEquals(180f, ComposerEditorPolicy.maximumHeight(900f, false))
        assertEquals(100f, ComposerEditorPolicy.maximumHeight(320f, false))
        assertEquals(44f, ComposerEditorPolicy.maximumHeight(320f, true))
        assertEquals(44f, ComposerEditorPolicy.maximumHeight(-1f, false))
    }
    @Test fun wordSelectionPreservesDraftAndUsesLocaleBoundaries() {
        val value = TextFieldValue("hello world", TextRange(7))
        val result = ComposerEditorPolicy.selectWord(value, Locale.ENGLISH)
        assertEquals(value.text, result.text)
        assertEquals(TextRange(6, 11), result.selection)
        assertEquals(TextFieldValue(""), ComposerEditorPolicy.selectWord(TextFieldValue("")))
    }
    @Test fun blurWaitsForKeyboardDismissalTarget() {
        assertTrue(ComposerEditorPolicy.expandedLayout(true, false, false, 300))
        assertFalse(ComposerEditorPolicy.expandedLayout(true, false, false, 0))
    }
    @Test fun keyboardHideBeforeBlurStillCollapsesOnBlur() {
        assertTrue(ComposerEditorPolicy.expandedLayout(true, true, false, 0))
        assertFalse(ComposerEditorPolicy.expandedLayout(true, false, false, 0))
    }
    @Test fun longPressKeepsItsLayoutUntilReleased() {
        assertFalse(ComposerEditorPolicy.expandedLayout(false, true, true, 300))
        assertTrue(ComposerEditorPolicy.expandedLayout(false, true, false, 300))
        assertTrue(ComposerEditorPolicy.expandedLayout(true, false, true, 0))
        assertFalse(ComposerEditorPolicy.expandedLayout(true, false, false, 0))
    }
    @Test fun hardwareKeyboardAndRefocusDoNotWaitForIme() {
        assertFalse(ComposerEditorPolicy.expandedLayout(true, false, false, 0))
        assertTrue(ComposerEditorPolicy.expandedLayout(false, true, false, 0))
        assertTrue(ComposerEditorPolicy.expandedLayout(true, true, false, 300))
    }
    @Test fun unrelatedKeyboardCannotExpandAnUnfocusedComposer() {
        assertFalse(ComposerEditorPolicy.expandedLayout(false, false, false, 300))
    }
    @Test fun directHoldOnlyUsesAnEmptyUnfocusedAvailableEditor() {
        assertTrue(ComposerEditorPolicy.directVoiceAvailable("", false, false, true, false))
        for (text in listOf("draft", " ", "\n", "zhong")) {
            assertFalse(ComposerEditorPolicy.directVoiceAvailable(text, false, false, true, false))
        }
        for (block in 0..3) {
            assertFalse(ComposerEditorPolicy.directVoiceAvailable("", block == 0, block == 1, block != 2, block == 3))
        }
    }

}
