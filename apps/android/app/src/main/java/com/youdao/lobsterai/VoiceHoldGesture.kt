package com.youdao.lobsterai

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope

internal enum class VoiceHoldContactResult { WAIT, END, CANCEL, IGNORE }

/** One contact owns a hold; cancelled sessions cannot be inherited by another finger. */
internal class VoiceHoldContactState {
    private var recognized = false
    private var terminal = false

    fun observe(ownerPresent: Boolean, ownerPressed: Boolean, otherPressed: Boolean,
                consumed: Boolean): VoiceHoldContactResult {
        if (terminal) return VoiceHoldContactResult.IGNORE
        if (!ownerPresent || otherPressed || consumed) {
            terminal = true
            return VoiceHoldContactResult.CANCEL
        }
        if (!ownerPressed) {
            terminal = true
            return if (recognized) VoiceHoldContactResult.END else VoiceHoldContactResult.CANCEL
        }
        return VoiceHoldContactResult.WAIT
    }

    fun recognize(): Boolean {
        if (terminal) return false
        recognized = true
        return true
    }
}

internal suspend fun PointerInputScope.detectVoiceHoldGestures(
    onStart: () -> Unit,
    onMove: (Offset) -> Unit,
    onEnd: () -> Unit,
    onCancel: () -> Unit,
    onTap: (() -> Unit)? = null,
) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = onTap != null)
        // A direct-input surface owns both tap and hold. Claim the down event
        // before the ancestor's outside-tap detector can dismiss the keyboard.
        // Parent scrolling may still consume movement and cancel this gesture.
        if (onTap != null) down.consume()
        val owner = down.id
        val movementLimit = if (onTap != null) viewConfiguration.touchSlop else 24f * density
        val state = VoiceHoldContactState()
        var started = false
        var completed = false
        try {
            if (currentEvent.changes.any { it.pressed && it.id != owner }) return@awaitEachGesture
            val cancelledBeforeHold = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) {
                var waiting = true
                while (waiting) {
                    val event = awaitPointerEvent(PointerEventPass.Main)
                    val change = event.changes.firstOrNull { it.id == owner }
                    val result = state.observe(change != null, change?.pressed == true,
                        event.changes.any { it.id != owner && it.pressed }, change?.isConsumed == true)
                    if (onTap != null && result == VoiceHoldContactResult.CANCEL &&
                        change != null && !change.pressed && change.previousPressed && !change.isConsumed &&
                        event.changes.none { it.pressed } &&
                        (change.position - down.position).getDistance() <= movementLimit) {
                        // Resolve the tap in Main, before ancestors handle this up.
                        change.consume()
                        onTap()
                    }
                    if (result != VoiceHoldContactResult.WAIT ||
                        (change!!.position - down.position).getDistance() > movementLimit) {
                        waiting = false
                    } else {
                        val finalEvent = awaitPointerEvent(PointerEventPass.Final)
                        if (finalEvent.changes.any { it.isConsumed }) waiting = false
                    }
                }
                true
            }
            if (cancelledBeforeHold == true || !state.recognize()) return@awaitEachGesture
            started = true
            onStart()
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Main)
                val change = event.changes.firstOrNull { it.id == owner }
                when (state.observe(change != null, change?.pressed == true,
                    event.changes.any { it.id != owner && it.pressed }, change?.isConsumed == true)) {
                    VoiceHoldContactResult.WAIT -> {
                        change!!.consume()
                        onMove(change.position)
                    }
                    VoiceHoldContactResult.END -> {
                        change!!.consume()
                        onMove(change.position)
                        onEnd()
                        completed = true
                        break
                    }
                    VoiceHoldContactResult.CANCEL, VoiceHoldContactResult.IGNORE -> break
                }
            }
        } finally {
            // Includes pointer coroutine disposal and system gesture cancellation.
            if (started && !completed) onCancel()
        }
        // awaitEachGesture waits for every finger to lift before a new hold can start.
    }
}
