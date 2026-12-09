package com.youdao.lobsterai

import android.content.Context
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View

/** User-interaction feedback only. Never call from state observers or restoration. */
internal object LobsterHaptics {
    private const val PREFERENCES = "lobster_haptics"
    private const val ENABLED = "enabled"

    fun isEnabled(context: Context): Boolean =
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .getBoolean(ENABLED, true)

    fun setEnabled(context: Context, enabled: Boolean) {
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            .edit().putBoolean(ENABLED, enabled).apply()
    }

    /** Only a user enabling feedback gets a confirmation; restoration stays silent. */
    fun setEnabledFromUser(view: View, enabled: Boolean) {
        if (isEnabled(view.context) == enabled) return
        AppAnalytics.setting("haptics", (!enabled).toString(), enabled.toString())
        setEnabled(view.context, enabled)
        if (enabled) play(view, Event.SelectionChanged)
    }

    enum class Event { PrimaryAction, DrawerSettled, SelectionChanged, RecordingStarted, Copied }

    fun play(view: View, event: Event) {
        if (!isEnabled(view.context)) return
        if (!view.isAttachedToWindow || !view.isShown || view.windowVisibility != View.VISIBLE) return
        val feedback = when (event) {
            Event.PrimaryAction, Event.Copied -> HapticFeedbackConstants.VIRTUAL_KEY
            Event.DrawerSettled -> if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.GESTURE_END
                else HapticFeedbackConstants.VIRTUAL_KEY
            Event.SelectionChanged -> HapticFeedbackConstants.CLOCK_TICK
            Event.RecordingStarted -> HapticFeedbackConstants.LONG_PRESS
        }
        // No override flags: respect system and view haptic settings.
        view.performHapticFeedback(feedback)
    }
}
