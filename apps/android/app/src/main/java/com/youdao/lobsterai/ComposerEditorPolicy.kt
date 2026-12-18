package com.youdao.lobsterai

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import java.text.BreakIterator
import java.util.Locale

/** Presentation/editing policy only. Sending and persistence remain owned by the page. */
internal object ComposerEditorPolicy {
    fun expandedLayout(wasExpanded: Boolean, focused: Boolean, touchActive: Boolean,
                       imeTargetBottom: Int): Boolean = when {
        touchActive -> wasExpanded // Do not reflow an ongoing selection gesture.
        focused -> true
        imeTargetBottom > 0 -> wasExpanded // Blur can precede the hide request.
        else -> false
    }

    fun directVoiceAvailable(text: String, focused: Boolean, expanded: Boolean,
                             canStartVoiceInput: Boolean, hasStopControl: Boolean): Boolean =
        text.isEmpty() && !focused && !expanded && canStartVoiceInput && !hasStopControl

    fun maximumHeight(visibleHeightDp: Float, hasAttachments: Boolean): Float =
        (visibleHeightDp - 220f - if (hasAttachments) 80f else 0f).coerceIn(44f, 180f)

    fun reconcileDraft(value: TextFieldValue, text: String): TextFieldValue =
        if (value.text == text) value
        // An external clear/replacement owns the new text. Do not carry the old
        // composing range into it; ordinary IME updates keep matching text.
        else TextFieldValue(text, selection = value.selection)

    fun insertNewline(value: TextFieldValue): TextFieldValue {
        val start = value.selection.min.coerceIn(0, value.text.length)
        val end = value.selection.max.coerceIn(start, value.text.length)
        return TextFieldValue(value.text.replaceRange(start, end, "\n"), TextRange(start + 1))
    }

    fun selectWord(value: TextFieldValue, locale: Locale = Locale.getDefault()): TextFieldValue {
        if (value.text.isEmpty()) return value
        val cursor = value.selection.start.coerceIn(0, value.text.length - 1)
        val words = BreakIterator.getWordInstance(locale).apply { setText(value.text) }
        val start = if (words.isBoundary(cursor)) cursor else words.preceding(cursor).coerceAtLeast(0)
        val end = words.following(cursor).let { if (it == BreakIterator.DONE) value.text.length else it }
        return value.copy(selection = TextRange(start, end), composition = null)
    }
}
