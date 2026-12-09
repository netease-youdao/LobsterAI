package com.youdao.lobsterai

import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.junit.Assert.*
import org.junit.Test

class InstallationConsentTest {
    @Test fun unacceptedInstallationRemainsBlockedAfterRecreation() {
        val preferences = preferences()
        assertFalse(InstallationConsent(preferences).accepted)
        assertFalse(InstallationConsent(preferences).accepted)
    }

    @Test fun acceptanceSurvivesStoreRecreation() {
        val preferences = preferences()
        assertTrue(InstallationConsent(preferences).accept())
        assertTrue(InstallationConsent(preferences).accepted)
    }

    @Test fun firstConsentingOpenSurvivesRetryAndRequiresTheSameInstallation() {
        val prefs = preferences()
        val before = System.currentTimeMillis()
        assertTrue(InstallationConsent(prefs).accept(1234))
        val store = InstallationConsent(prefs)
        val original = requireNotNull(store.firstOpenAt(1234))
        assertTrue(original in before..System.currentTimeMillis())
        assertTrue(store.accept(1234))
        assertEquals(original, store.firstOpenAt(1234))
        assertNull(store.firstOpenAt(5678))
    }

    @Test fun existingConsentAndUpgradesHaveNoActivationTime() {
        val store = InstallationConsent(preferences())
        assertTrue(store.accept())
        assertTrue(store.accept(1234))
        assertNull(store.firstOpenAt(1234))
    }

    @Test fun diskFailureDoesNotAccidentallyGrantConsentInMemory() {
        val preferences = preferences(commitSucceeds = false)
        assertFalse(InstallationConsent(preferences).accept(1234))
        assertNull(InstallationConsent(preferences).firstOpenAt(1234))
        assertFalse(InstallationConsent(preferences).accepted)
    }

    private fun preferences(commitSucceeds: Boolean = true): SharedPreferences {
        val values = mutableMapOf<String, Any>()
        val editor = Proxy.newProxyInstance(SharedPreferences.Editor::class.java.classLoader,
            arrayOf(SharedPreferences.Editor::class.java)) { proxy, method, args ->
            when (method.name) {
                "putBoolean", "putLong" -> { values[args!![0] as String] = args[1]; proxy }
                "remove" -> { values.remove(args!![0] as String); proxy }
                "commit" -> commitSucceeds
                else -> error("Unexpected editor operation: ${method.name}")
            }
        } as SharedPreferences.Editor
        return Proxy.newProxyInstance(SharedPreferences::class.java.classLoader,
            arrayOf(SharedPreferences::class.java)) { _, method, args ->
            when (method.name) {
                "getBoolean", "getLong" -> values[args!![0] as String] ?: args[1]
                "edit" -> editor
                else -> error("Unexpected preferences operation: ${method.name}")
            }
        } as SharedPreferences
    }
}
