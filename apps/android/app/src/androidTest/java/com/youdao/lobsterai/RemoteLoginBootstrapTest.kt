package com.youdao.lobsterai

import android.content.Intent
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeFalse
import org.junit.Test
import org.junit.runner.RunWith

/** Public auth fails locally, so this exercises scheduling without sending account credentials. */
@RunWith(AndroidJUnit4::class)
class RemoteLoginBootstrapTest {
    @Test fun loginAndReloginScheduleCatalogEvenWhenHomeBootstrapFails() {
        assumeFalse(LoginGateway.isAvailable)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            Thread.sleep(1200) // Allow the launch transition to expose AppContent.
            for (owner in listOf("bootstrap-test-a", "bootstrap-test-b")) {
                var previous = 0
                instrumentation.runOnMainSync {
                    previous = sessionGeneration(activity)
                    userState(activity).value = LoginUser(owner, owner, null, null)
                    assertTrue(syncEnabled(activity))
                }
                var refreshed = false
                for (attempt in 0 until 50) {
                    instrumentation.runOnMainSync { refreshed = sessionGeneration(activity) > previous }
                    if (refreshed) break
                    Thread.sleep(100)
                }
                assertTrue("Login must schedule catalog refresh even if home metadata/auth fails", refreshed)
                instrumentation.runOnMainSync { userState(activity).value = null }
                instrumentation.waitForIdleSync()
                instrumentation.runOnMainSync { assertFalse(syncEnabled(activity)) }
                Thread.sleep(150)
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }

    @Suppress("UNCHECKED_CAST")
    private fun userState(activity: MainActivity): MutableState<LoginUser?> =
        MainActivity::class.java.getDeclaredField("user\$delegate").apply { isAccessible = true }
            .get(activity) as MutableState<LoginUser?>

    private fun sessionGeneration(activity: MainActivity): Int =
        MainActivity::class.java.getDeclaredField("remoteSessionsLoadingGeneration").apply { isAccessible = true }.getInt(activity)

    private fun syncEnabled(activity: MainActivity): Boolean =
        MainActivity::class.java.getDeclaredMethod("getRemoteSyncEnabled").apply { isAccessible = true }.invoke(activity) as Boolean
}
