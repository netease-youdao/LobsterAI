package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/** Edge gestures use the same back action as the toolbar. Vertical scrolling,
 * short/cancelled drags and IME dismissal never pop the page. */
@Composable
internal fun PageEdgeBackGesture(enabled: Boolean = true, onBack: () -> Unit) {
    val imeVisible = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = with(LocalDensity.current) { maxWidth.toPx() }
        var distance by remember { mutableFloatStateOf(0f) }
        Box(Modifier.padding(top = 56.dp).width(28.dp).fillMaxHeight()
            .navigationHorizontalDrag(enabled = enabled && !imeVisible,
                canStart = { it > 0 }, onStart = { distance = 0f },
                onDrag = { distance += it },
                onEnd = { cancelled, _ ->
                    val commit = !cancelled && distance >= width * 0.23f
                    distance = 0f
                    if (commit) onBack()
                }))
    }
}
