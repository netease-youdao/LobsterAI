package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class TaskComposerActionPolicyTest {
    @Test fun emptyComposerShowsVoiceAndDisabledSend() {
        assertEquals(
            TaskComposerActionState(showVoice = true, voiceEnabled = true, showSend = true, sendEnabled = false),
            TaskComposerActionPolicy.resolve(hasContent = false, canSend = true, hasStopControl = false),
        )
    }

    @Test fun draftKeepsVoiceVisibleAndAddsSend() {
        assertEquals(
            TaskComposerActionState(showVoice = true, voiceEnabled = true, showSend = true, sendEnabled = true),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = true, hasStopControl = false),
        )
    }

    @Test fun unavailableComposerDisablesBothInputActions() {
        assertEquals(
            TaskComposerActionState(showVoice = true, voiceEnabled = false, showSend = true, sendEnabled = false),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = false, hasStopControl = false),
        )
    }

    @Test fun stopControlReplacesVoiceAndSendActions() {
        assertEquals(
            TaskComposerActionState(showVoice = false, voiceEnabled = false, showSend = false, sendEnabled = false),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = true, hasStopControl = true),
        )
    }
    @Test fun unavailableSendStillAllowsDictation() {
        assertEquals(
            TaskComposerActionState(showVoice = true, voiceEnabled = true, showSend = true, sendEnabled = false),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = false,
                hasStopControl = false, canStartVoiceInput = true),
        )
    }

    @Test fun voiceAvailabilityCannotEnableSendingOrOverrideStop() {
        assertEquals(
            TaskComposerActionState(showVoice = true, voiceEnabled = false, showSend = true, sendEnabled = true),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = true,
                hasStopControl = false, canStartVoiceInput = false),
        )
        assertEquals(
            TaskComposerActionState(showVoice = false, voiceEnabled = false, showSend = false, sendEnabled = false),
            TaskComposerActionPolicy.resolve(hasContent = true, canSend = false,
                hasStopControl = true, canStartVoiceInput = true),
        )
    }

}
