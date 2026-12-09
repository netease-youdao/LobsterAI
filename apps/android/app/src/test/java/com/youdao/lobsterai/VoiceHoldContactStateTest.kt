package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class VoiceHoldContactStateTest {
    @Test fun normalReleaseFinishesExactlyOnce() {
        val state = VoiceHoldContactState()
        assertEquals(VoiceHoldContactResult.WAIT, state.observe(true, true, false, false))
        assertTrue(state.recognize())
        assertEquals(VoiceHoldContactResult.END, state.observe(true, false, false, false))
        assertEquals(VoiceHoldContactResult.IGNORE, state.observe(true, false, false, false))
        assertFalse(state.recognize())
    }

    @Test fun shortTapAndLateTimeoutCannotBeginRecording() {
        val state = VoiceHoldContactState()
        assertEquals(VoiceHoldContactResult.CANCEL, state.observe(true, false, false, false))
        assertFalse(state.recognize())
    }

    @Test fun additionalFingerCancelsBeforeAndAfterRecognition() {
        for (recognized in listOf(false, true)) {
            val state = VoiceHoldContactState()
            if (recognized) state.recognize()
            assertEquals(VoiceHoldContactResult.CANCEL, state.observe(true, true, true, false))
            assertFalse(state.recognize())
            assertEquals(VoiceHoldContactResult.IGNORE, state.observe(true, false, false, false))
        }
    }

    @Test fun replacementFingerNeverBecomesOwner() {
        repeat(1000) {
            val state = VoiceHoldContactState()
            state.recognize()
            assertEquals(VoiceHoldContactResult.CANCEL, state.observe(false, false, true, false))
            assertEquals(VoiceHoldContactResult.IGNORE, state.observe(true, true, false, false))
            assertEquals(VoiceHoldContactResult.IGNORE, state.observe(true, false, false, false))
            assertFalse(state.recognize())
            val next = VoiceHoldContactState()
            assertTrue(next.recognize())
            assertEquals(VoiceHoldContactResult.END, next.observe(true, false, false, false))
        }
    }

    @Test fun missingOwnerOrConsumedEventCancelsWithoutSending() {
        for (recognized in listOf(false, true)) for (consumed in listOf(false, true)) {
            val state = VoiceHoldContactState()
            if (recognized) state.recognize()
            assertEquals(VoiceHoldContactResult.CANCEL, state.observe(consumed, consumed, false, consumed))
            assertEquals(VoiceHoldContactResult.IGNORE, state.observe(true, false, false, false))
            assertFalse(state.recognize())
        }
    }
}
