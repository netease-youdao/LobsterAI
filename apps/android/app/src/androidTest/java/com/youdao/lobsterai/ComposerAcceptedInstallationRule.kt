package com.youdao.lobsterai

import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertTrue
import org.junit.rules.ExternalResource

/** Component tests start inside the app; consent navigation has its own tests. */
class ComposerAcceptedInstallationRule : ExternalResource() {
    private val preferences get() = InstrumentationRegistry.getInstrumentation().targetContext
        .getSharedPreferences("lobster_installation_consent", Context.MODE_PRIVATE)
    private val key = "installation.privacyConsent.accepted"
    private var original: Boolean? = null

    override fun before() {
        original = if (preferences.contains(key)) preferences.getBoolean(key, false) else null
        assertTrue(InstallationConsent.create(InstrumentationRegistry.getInstrumentation().targetContext).accept())
    }

    override fun after() {
        preferences.edit().apply {
            original?.let { putBoolean(key, it) } ?: remove(key)
        }.commit()
    }
}
