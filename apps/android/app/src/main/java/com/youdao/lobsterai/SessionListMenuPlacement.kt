package com.youdao.lobsterai

import androidx.compose.ui.geometry.Rect

internal data class SessionListMenuPlacement(
    val rowX: Float, val rowY: Float, val menuX: Float, val menuY: Float, val above: Boolean,
)

/** Preserve the source position when possible, otherwise shift the pair just enough to fit. */
internal fun sessionListMenuPlacement(
    anchor: Rect, safe: Rect, rowWidth: Float, rowHeight: Float,
    menuWidth: Float, menuHeight: Float, gap: Float,
    leadingOffset: Float = 0f,
): SessionListMenuPlacement {
    val rowX = anchor.left.coerceIn(safe.left, (safe.right - rowWidth).coerceAtLeast(safe.left))
    val originalY = anchor.top.coerceIn(safe.top, (safe.bottom - rowHeight).coerceAtLeast(safe.top))
    val below = safe.bottom - originalY - rowHeight
    val above = originalY - safe.top
    val placeAbove = below < menuHeight + gap && above > below
    val pairHeight = rowHeight + gap + menuHeight
    val pairTop = (if (placeAbove) originalY - gap - menuHeight else originalY)
        .coerceIn(safe.top, (safe.bottom - pairHeight).coerceAtLeast(safe.top))
    val menuX = (rowX + leadingOffset)
        .coerceIn(rowX, (rowX + rowWidth - menuWidth).coerceAtLeast(rowX))
        .coerceIn(safe.left, (safe.right - menuWidth).coerceAtLeast(safe.left))
    return SessionListMenuPlacement(rowX,
        if (placeAbove) pairTop + menuHeight + gap else pairTop,
        menuX,
        if (placeAbove) pairTop else pairTop + rowHeight + gap, placeAbove)
}
