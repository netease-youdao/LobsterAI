package com.youdao.lobsterai

import androidx.compose.ui.geometry.Rect
import org.junit.Assert.*
import org.junit.Test

class SessionListMenuPlacementTest {
    @Test fun staysBelowWhenItFitsAndFlipsAboveNearBottom() {
        val safe = Rect(12f, 36f, 378f, 800f)
        val upper = Rect(16f, 100f, 330f, 148f)
        val below = sessionListMenuPlacement(upper, safe, 314f, 48f, 210f, 57f, 12f)
        assertFalse(below.above)
        assertEquals(100f, below.rowY, 0f)
        assertEquals(160f, below.menuY, 0f)
        val lower = Rect(16f, 730f, 330f, 778f)
        val above = sessionListMenuPlacement(lower, safe, 314f, 48f, 210f, 57f, 12f)
        assertTrue(above.above)
        assertEquals(730f, above.rowY, 0f)
        assertEquals(661f, above.menuY, 0f)
    }

    @Test fun pairAlwaysFitsSafeBoundsWithoutOverlapOrHorizontalOverflow() {
        for (width in listOf(280f, 390f, 800f)) for (height in listOf(280f, 600f, 900f)) {
            val safe = Rect(24f, 36f, width - 24f, height - 24f)
            for (y in listOf(-100f, 40f, height / 2, height - 40f, height + 100)) {
                for (requestedHeight in listOf(48f, 150f, 400f)) {
                    val rowHeight = minOf(requestedHeight, safe.height - 69f)
                    val rowWidth = minOf(310f, safe.width)
                    val p = sessionListMenuPlacement(Rect(-10f, y, 300f, y + requestedHeight),
                        safe, rowWidth, rowHeight, 210f, 57f, 12f)
                    assertTrue(p.rowX >= safe.left && p.rowX + rowWidth <= safe.right)
                    assertTrue(p.menuX >= safe.left && p.menuX + 210f <= safe.right)
                    assertTrue(p.rowY >= safe.top && p.rowY + rowHeight <= safe.bottom)
                    assertTrue(p.menuY >= safe.top && p.menuY + 57f <= safe.bottom)
                    if (p.above) assertEquals(p.rowY, p.menuY + 69f, 0.01f)
                    else assertEquals(p.menuY, p.rowY + rowHeight + 12f, 0.01f)
                }
            }
        }
    }

    @Test fun leadingOffsetAlignsMenuWithinRowBounds() {
        val safe = Rect(12f, 36f, 378f, 800f)
        val anchor = Rect(16f, 120f, 304f, 164f)
        val aligned = sessionListMenuPlacement(anchor, safe, 288f, 44f, 152f, 44f, 8f, leadingOffset = 56f)
        assertEquals(16f, aligned.rowX, 0f)
        assertEquals(72f, aligned.menuX, 0f)
        val clamped = sessionListMenuPlacement(anchor, safe, 288f, 44f, 260f, 44f, 8f, leadingOffset = 56f)
        assertEquals(44f, clamped.menuX, 0f)
        assertTrue(clamped.menuX + 260f <= clamped.rowX + 288f)
    }
}
