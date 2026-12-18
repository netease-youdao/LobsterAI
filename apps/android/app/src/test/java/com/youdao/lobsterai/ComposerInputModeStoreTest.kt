package com.youdao.lobsterai

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.*
import org.junit.Test

class ComposerInputModeStoreTest {
    @Test fun freshInstallUsesText() {
        assertFalse(ComposerInputModeStore(preferences()).voiceMode)
    }

    @Test fun latestChoiceSurvivesNewTaskAndActivityRecreation() {
        val preferences = preferences()
        val store = ComposerInputModeStore(preferences)
        store.selectVoiceMode(true)
        assertTrue(store.voiceMode)
        assertTrue(ComposerInputModeStore(preferences).voiceMode)
        store.selectVoiceMode(false)
        assertFalse(store.voiceMode)
        assertFalse(ComposerInputModeStore(preferences).voiceMode)
    }

    // In-memory persistence boundary keeps this a local JVM test.
    private fun preferences(): SharedPreferences {
        val values = mutableMapOf<String, Boolean>()
        val editor = Proxy.newProxyInstance(SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java)) { proxy, method, args ->
            when (method.name) {
                "putBoolean" -> { values[args!![0] as String] = args[1] as Boolean; proxy }
                "apply" -> null
                else -> error("Unexpected editor operation: ${method.name}")
            }
        } as SharedPreferences.Editor
        return Proxy.newProxyInstance(SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java)) { _, method, args ->
            when (method.name) {
                "getBoolean" -> values[args!![0] as String] ?: args[1]
                "edit" -> editor
                else -> error("Unexpected preferences operation: ${method.name}")
            }
        } as SharedPreferences
    }
}
