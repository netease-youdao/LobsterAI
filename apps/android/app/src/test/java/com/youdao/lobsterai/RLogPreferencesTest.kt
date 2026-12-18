package com.youdao.lobsterai

import android.content.ContextWrapper
import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.*
import org.junit.Test

class RLogPreferencesTest {
    @Test fun newAndExistingInstallationsDefaultOn() {
        val values = mutableMapOf("installation.privacyConsent.accepted" to true, "unrelated" to false)
        assertTrue(RLogPreferences(preferences(values)).enabled)
        assertEquals(2, values.size)
    }
    @Test fun toggleSurvivesStoreRecreationAndLeavesOtherSettingsUntouched() {
        val values = mutableMapOf("installation.privacyConsent.accepted" to true, "unrelated" to false)
        val preferences = preferences(values)
        RLogPreferences(preferences).setEnabled(false)
        assertFalse(RLogPreferences(preferences).enabled)
        assertEquals(true, values["installation.privacyConsent.accepted"])
        assertEquals(false, values["unrelated"])
        RLogPreferences(preferences).setEnabled(true)
        assertTrue(RLogPreferences(preferences).enabled)
        assertEquals(3, values.size)
    }

    @Test fun attributionRequiresBothInstallationConsentAndTheUsageSwitch() {
        val consent = preferences(mutableMapOf())
        val usage = preferences(mutableMapOf())
        val context = object : ContextWrapper(null) {
            override fun getSharedPreferences(name: String, mode: Int): SharedPreferences = when (name) {
                "lobster_installation_consent" -> consent
                RLogPreferences.FILE -> usage
                else -> error(name)
            }
        }
        val setting = RLogPreferences.create(context)
        assertFalse(attributionPermitted(context))
        setting.setEnabled(false)
        assertFalse(attributionPermitted(context))
        assertTrue(InstallationConsent.create(context).accept())
        assertFalse(attributionPermitted(context))
        setting.setEnabled(true)
        assertTrue(attributionPermitted(context))

        val generation = BusinessUmengIds.generation
        setting.setEnabled(false)
        assertNotEquals(generation, BusinessUmengIds.generation)
        assertFalse(attributionPermitted(context))
    }

    private fun preferences(values: MutableMap<String, Boolean>): SharedPreferences {
        val editor = Proxy.newProxyInstance(SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java)) { proxy, method, args ->
            when (method.name) {
                "putBoolean" -> { values[args!![0] as String] = args[1] as Boolean; proxy }
                "apply" -> null
                "commit" -> true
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
