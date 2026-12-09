package com.youdao.lobsterai

internal data class TaskComposerActionState(
    val showVoice: Boolean,
    val voiceEnabled: Boolean,
    val showSend: Boolean,
    val sendEnabled: Boolean,
)

internal object TaskComposerActionPolicy {
    fun resolve(
        hasContent: Boolean,
        canSend: Boolean,
        hasStopControl: Boolean,
        canStartVoiceInput: Boolean = canSend,
    ) = TaskComposerActionState(
        showVoice = !hasStopControl,
        voiceEnabled = !hasStopControl && canStartVoiceInput,
        showSend = !hasStopControl,
        sendEnabled = !hasStopControl && hasContent && canSend,
    )
}
