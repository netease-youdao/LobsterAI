package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences

/** Installation-wide rlog preference, independent of privacy consent, login and U-APM. */
internal class RLogPreferences(private val preferences: SharedPreferences) {
    // Match desktop and iOS for both new and existing installations.
    val enabled: Boolean get() = preferences.getBoolean(KEY, true)
    fun setEnabled(enabled: Boolean) {
        preferences.edit().putBoolean(KEY, enabled).apply()
        if (!enabled) BusinessUmengIds.clear()
    }

    companion object {
        const val FILE = "lobster_rlog_preferences"
        const val KEY = "installation.rlog.usageAnalyticsEnabled"
        fun create(context: Context) = RLogPreferences(context.getSharedPreferences(FILE, Context.MODE_PRIVATE))
    }
}

internal fun attributionPermitted(context: Context): Boolean = runCatching {
    InstallationConsent.create(context).accepted && RLogPreferences.create(context).enabled
}.getOrDefault(false)
