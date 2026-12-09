package com.youdao.lobsterai

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class InstallationConsentNavigationTest {
    @Test fun acceptingFromLauncherKeepsHomeResumedAndSkipsConsentOnNextLaunch() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val preferences = context.getSharedPreferences("lobster_installation_consent", Context.MODE_PRIVATE)
        val original = preferences.all
        fun launcher() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setClass(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        fun resumed(): Activity? {
            var result: Activity? = null
            instrumentation.runOnMainSync {
                result = ActivityLifecycleMonitorRegistry.getInstance()
                    .getActivitiesInStage(Stage.RESUMED).firstOrNull()
            }
            return result
        }
        fun awaitActivity(type: Class<out Activity>): Activity {
            val deadline = SystemClock.uptimeMillis() + 10000
            while (SystemClock.uptimeMillis() < deadline) {
                val activity = resumed()
                if (type.isInstance(activity)) return activity!!
                SystemClock.sleep(100)
            }
            error("Expected resumed ${type.simpleName}, found ${resumed()?.javaClass?.simpleName}")
        }
        try {
            preferences.edit().clear().commit()
            context.startActivity(launcher())
            val gate = awaitActivity(ConsentActivity::class.java) as ConsentActivity
            // Exercise the exact callback bound to the Agree button, including the real task stack.
            instrumentation.runOnMainSync { gate.acceptAndEnterApp() }
            val home = awaitActivity(MainActivity::class.java)
            assertTrue(InstallationConsent.create(context).accepted)
            instrumentation.runOnMainSync { home.finish() }
            instrumentation.waitForIdleSync()
            context.startActivity(launcher())
            val reopened = awaitActivity(MainActivity::class.java)
            assertFalse(reopened.isFinishing)
            instrumentation.runOnMainSync { reopened.finish() }
        } finally {
            instrumentation.runOnMainSync {
                ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                    .toList().forEach { it.finish() }
            }
            preferences.edit().clear().apply {
                original.forEach { (key, value) -> if (value is Boolean) putBoolean(key, value) }
            }.commit()
        }
    }
}
