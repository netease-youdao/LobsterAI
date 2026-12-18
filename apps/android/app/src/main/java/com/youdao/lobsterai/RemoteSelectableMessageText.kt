package com.youdao.lobsterai

import android.util.TypedValue
import android.widget.TextView
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView

/** Plain user text with native word selection, selection handles and Copy/Select All. */
@Composable
internal fun RemoteSelectableMessageText(
    source: String,
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 17.sp,
) {
    val textColor = conversationTextColor().toArgb()
    val textSizePx = with(LocalDensity.current) { fontSize.toPx() }
    AndroidView(
        modifier = modifier,
        factory = { context ->
            TextView(context).apply {
                setPadding(0, 0, 0, 0)
                includeFontPadding = false
                setTextIsSelectable(true)
                // Keep user text literal; no Markdown parsing or automatic links.
                autoLinkMask = 0
            }
        },
        update = { view ->
            view.setTextColor(textColor)
            if (view.textSize != textSizePx) {
                view.setTextSize(TypedValue.COMPLEX_UNIT_PX, textSizePx)
            }
            view.typeface = LobsterTypography.typeface(LobsterConversationTypography.Body)
            view.setLineSpacing((textSizePx * 1.58f - view.paint.fontSpacing).coerceAtLeast(0f), 1f)
            // Streaming replies recompose the list. Preserve the user's selection.
            if (view.text.toString() != source) view.text = source
        },
    )
}
