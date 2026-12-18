package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences

/** Installation-scoped; unaffected by logout. App backup is disabled in the manifest. */
internal class InstallationConsent(private val preferences: SharedPreferences) {
    val accepted: Boolean get() = preferences.getBoolean(KEY, false)
    // Complete the write before entering the app, including if the process is killed immediately.
    fun accept(freshInstallTime: Long? = null): Boolean {
        if (accepted) return true
        val edit = preferences.edit().putBoolean(KEY, true)
        if (freshInstallTime != null && freshInstallTime > 0) {
            edit.putLong(INSTALLED_AT, freshInstallTime).putLong(FIRST_OPEN, System.currentTimeMillis())
        }
        if (edit.commit()) return true
        // SharedPreferences updates memory even when the disk write fails.
        preferences.edit().remove(KEY).remove(INSTALLED_AT).remove(FIRST_OPEN).commit()
        return false
    }

    fun firstOpenAt(installTime: Long): Long? {
        if (!accepted || installTime <= 0 || preferences.getLong(INSTALLED_AT, 0) != installTime) return null
        return preferences.getLong(FIRST_OPEN, 0).takeIf { it > 0 }
    }

    companion object {
        private const val INSTALLED_AT = "attribution.packageInstalledAt"
        private const val FIRST_OPEN = "attribution.firstConsentingOpenAt"
        @Suppress("DEPRECATION")
        fun installTime(context: Context, freshOnly: Boolean = false): Long? = runCatching {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            info.firstInstallTime.takeIf { it > 0 && (!freshOnly || it == info.lastUpdateTime) }
        }.getOrNull()

        private const val KEY = "installation.privacyConsent.accepted"
        fun create(context: Context) = InstallationConsent(
            context.getSharedPreferences("lobster_installation_consent", Context.MODE_PRIVATE),
        )
    }
}
