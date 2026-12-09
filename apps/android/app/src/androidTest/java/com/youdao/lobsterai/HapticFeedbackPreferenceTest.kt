package com.youdao.lobsterai

import android.content.Context
import android.view.View
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HapticFeedbackPreferenceTest {
    @Test fun preferencePersistsAndDisabledFeedbackIsSuppressed() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val previous = LobsterHaptics.isEnabled(context)
        try {
            LobsterHaptics.setEnabled(context, false)
            assertFalse(LobsterHaptics.isEnabled(context.createConfigurationContext(context.resources.configuration)))
            instrumentation.runOnMainSync {
                val view = RecordingHapticView(context)
                LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                assertEquals(0, view.feedbackCount)
                LobsterHaptics.setEnabled(context, true)
                assertTrue(LobsterHaptics.isEnabled(context))
                LobsterHaptics.play(view, LobsterHaptics.Event.SelectionChanged)
                assertEquals(1, view.feedbackCount)
            }
        } finally {
            LobsterHaptics.setEnabled(context, previous)
        }
    }

    @Test fun enablingConfirmsOnceWhileDisablingAndRestoringStaySilent() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val previous = LobsterHaptics.isEnabled(context)
        try {
            instrumentation.runOnMainSync {
                val view = RecordingHapticView(context)
                LobsterHaptics.setEnabled(context, false)
                LobsterHaptics.setEnabledFromUser(view, true)
                assertTrue(LobsterHaptics.isEnabled(context))
                assertEquals(1, view.feedbackCount)
                LobsterHaptics.setEnabledFromUser(view, true)
                assertEquals(1, view.feedbackCount)
                LobsterHaptics.setEnabledFromUser(view, false)
                assertFalse(LobsterHaptics.isEnabled(context))
                LobsterHaptics.play(view, LobsterHaptics.Event.PrimaryAction)
                assertEquals(1, view.feedbackCount)
                LobsterHaptics.setEnabled(context, true)
                assertEquals(1, view.feedbackCount)
            }
        } finally {
            LobsterHaptics.setEnabled(context, previous)
        }
    }

    private class RecordingHapticView(context: Context) : View(context) {
        var feedbackCount = 0
        override fun isAttachedToWindow() = true
        override fun isShown() = true
        override fun getWindowVisibility() = VISIBLE
        override fun performHapticFeedback(feedbackConstant: Int): Boolean {
            feedbackCount++
            return true
        }
    }
}
