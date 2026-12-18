package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class TestModeUnlockGestureTest {
    @Test fun exactlyTenRapidTapsUnlockAndReset() {
        val gesture = TestModeUnlockGesture()
        repeat(9) { assertFalse(gesture.tap(it * 100L)) }
        assertTrue(gesture.tap(900))
        assertEquals(0, gesture.count)
        assertNull(gesture.deadline)
    }
    @Test fun tenthTapImmediatelyBeforeDeadlineUnlocks() {
        val gesture = TestModeUnlockGesture()
        repeat(9) { gesture.tap(it * 300L) }
        assertTrue(gesture.tap(2999))
    }
    @Test fun deadlineIsExclusiveAndExpiredTapsStartANewWindow() {
        val gesture = TestModeUnlockGesture()
        repeat(9) { gesture.tap(it * 300L) }
        assertFalse(gesture.tap(3000))
        assertEquals(1, gesture.count)
        assertEquals(6000L, gesture.deadline)
    }
    @Test fun slowContinuousTapsDoNotExtendTheFirstDeadline() {
        val gesture = TestModeUnlockGesture()
        repeat(10) { assertFalse(gesture.tap(it * 400L)) }
        assertEquals(2, gesture.count)
    }
    @Test fun resetDropsPartialSequenceAndDeadline() {
        val gesture = TestModeUnlockGesture()
        repeat(9) { gesture.tap(it * 10L) }
        gesture.reset()
        assertFalse(gesture.tap(100))
        assertEquals(1, gesture.count)
        assertEquals(3100L, gesture.deadline)
    }
    @Test fun clockRollbackStartsNewSequence() {
        val gesture = TestModeUnlockGesture()
        repeat(9) { gesture.tap(1000L + it) }
        assertFalse(gesture.tap(999))
        assertEquals(1, gesture.count)
    }
}
