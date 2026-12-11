package com.youdao.lobsterai

import android.net.Uri
import android.os.SystemClock
import androidx.lifecycle.lifecycleScope
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.youdao.lobsterai.auth.AuthIdentity
import com.youdao.lobsterai.auth.BrowserAccountGrant
import com.youdao.lobsterai.auth.BrowserAccountLogin
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class BrowserLoginFlowTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun coldReturnWaitsForConfirmationAndRejectsDuplicateCancelledAndOldEnvironmentCallbacks() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val environment = AppConfiguration.environment
        val exchanges = AtomicInteger()
        val callback = Uri.parse("example://return")
        val provider = object : BrowserAccountLogin {
            override val logoResource = R.drawable.tabler_chevron_right
            override fun entryUri(origin: String): Uri = Uri.parse(origin)
            override fun callbackCode(uri: Uri) = "example-code".takeIf { uri == callback }
            override fun exchange(origin: String, code: String): BrowserAccountGrant {
                exchanges.incrementAndGet()
                return BrowserAccountGrant(AuthIdentity("id", "employee", null, null, browserOrigin = origin), "access", "refresh")
            }
        }
        var launched: Uri? = null
        fun newFlow() = BrowserLoginFlow(activity, activity.lifecycleScope, provider) { launched = it }
        lateinit var restored: BrowserLoginFlow
        try {
            instrumentation.runOnMainSync {
                newFlow().start()
                restored = newFlow()
                assertTrue(restored.waiting)
                assertEquals(environment.apiBaseUrl.toExternalForm(), launched.toString())
                assertTrue(restored.receive(callback, signedOut = true))
                restored.receive(callback, signedOut = true)
            }
            val deadline = SystemClock.uptimeMillis() + 5000
            while (restored.confirmation == null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(30)
            assertEquals("employee", restored.confirmation)
            instrumentation.runOnMainSync {
                restored.cancel()
                restored.receive(callback, signedOut = true)
                assertNull(restored.confirm())
                restored.start()
                val other = AppEnvironment.entries.first { it != environment }
                AppConfiguration.select(other)
                AppConfiguration.select(environment)
                restored.receive(callback, signedOut = true)
                assertTrue(restored.failed)
                assertFalse(restored.waiting)
                assertNull(restored.confirmation)
                restored.start()
                // The OS reclaims the app while the browser is open, and the callback arrives late.
                activity.getSharedPreferences("browser_login_attempt", 0).edit().putLong("expires", 1L).commit()
                restored = newFlow()
                assertFalse(restored.waiting)
                restored.receive(callback, signedOut = true)
                assertTrue(restored.failed)
                restored.receive(callback, signedOut = true)
                assertTrue(restored.failed)
                restored.cancel()
                restored.receive(callback, signedOut = true)
                assertFalse(restored.failed)
            }
            assertEquals(1, exchanges.get())
        } finally {
            instrumentation.runOnMainSync {
                newFlow().cancel()
                AppConfiguration.select(environment)
                activity.finish()
            }
        }
    }
}
