package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** One installation-wide input choice, independent of tasks and recording lifecycle. */
internal class ComposerInputModeStore(private val preferences: SharedPreferences) {
    var voiceMode by mutableStateOf(preferences.getBoolean(STORAGE_KEY, false))
        private set

    fun selectVoiceMode(voice: Boolean) {
        if (voiceMode == voice) return
        preferences.edit().putBoolean(STORAGE_KEY, voice).apply()
        AppAnalytics.setting("input_mode", if (voiceMode) "voice" else "text", if (voice) "voice" else "text")
        voiceMode = voice
    }

    companion object {
        const val STORAGE_KEY = "app.composer.voiceMode.v1"
        fun create(context: Context) = ComposerInputModeStore(
            context.getSharedPreferences("lobster_app_settings", Context.MODE_PRIVATE))
    }
}
