package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class DrawerGesturePolicyTest {
    @Test fun shortFlickOpensAndClosesWithoutCrossingHalfway() {
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, false, 55f, 600f))
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, true, -55f, -600f))
    }

    @Test fun slowDragUsesHalfwayAndIgnoresSmallMovement() {
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, false, 55f, 100f))
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, true, -55f, -100f))
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, false, 151f, 100f))
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, true, -151f, -100f))
    }

    @Test fun finalFlickDirectionWinsAfterReversing() {
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, false, 220f, -600f))
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, true, -220f, 600f))
    }

    @Test fun cancelledDragAlwaysRestoresOriginalState() {
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, false, 220f, 900f, cancelled = true))
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, true, -220f, -900f, cancelled = true))
    }

    @Test fun thresholdAndInvalidWidthAreDeterministic() {
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, false, 55f, 449f))
        assertTrue(DrawerGesturePolicy.targetIsOpen(300f, false, 55f, 450f))
        assertFalse(DrawerGesturePolicy.targetIsOpen(300f, true, -55f, -450f))
        assertFalse(DrawerGesturePolicy.targetIsOpen(0f, false, 55f, 900f))
    }
}
