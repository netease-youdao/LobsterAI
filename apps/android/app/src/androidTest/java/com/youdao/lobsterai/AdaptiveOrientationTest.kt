package com.youdao.lobsterai

import android.app.UiAutomation
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.SystemClock
import android.provider.Settings
import android.view.Surface
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AdaptiveOrientationTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun rotatingTheDisplayPreservesTheLoginPageAndInput() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity(separateTask = true)
        val automation = inst.uiAutomation
        val resolver = activity.contentResolver
        val autoRotate = Settings.System.getInt(resolver, Settings.System.ACCELEROMETER_ROTATION, 0) == 1
        val previousRotation = Settings.System.getInt(resolver, Settings.System.USER_ROTATION, Surface.ROTATION_0)
        val large = activity.resources.configuration.smallestScreenWidthDp >= 600
        try {
            inst.runOnMainSync {
                val screens = MainActivity::class.java.declaredClasses.single { it.simpleName == "Screen" }
                val phonePage = screens.enumConstants!!.single { (it as Enum<*>).name == "LOGIN_PHONE" }
                MainActivity::class.java.getDeclaredMethod("setScreen", screens).apply { isAccessible = true }.invoke(activity, phonePage)
                @Suppress("UNCHECKED_CAST")
                val number = MainActivity::class.java.getDeclaredField("phone\$delegate").apply { isAccessible = true }
                    .get(activity) as MutableState<String>
                number.value = "123456"
            }
            // A quarter turn works for both portrait-natural and landscape-natural tablets.
            automation.setRotation(Surface.ROTATION_0)
            inst.waitForIdleSync()
            SystemClock.sleep(700)
            val initial = activity.resources.configuration.orientation
            assertTrue(automation.setRotation(Surface.ROTATION_90))
            val expected = if (large && initial == Configuration.ORIENTATION_PORTRAIT)
                Configuration.ORIENTATION_LANDSCAPE else Configuration.ORIENTATION_PORTRAIT
            val deadline = SystemClock.uptimeMillis() + 5000
            while (activity.resources.configuration.orientation != expected && SystemClock.uptimeMillis() < deadline) {
                SystemClock.sleep(50)
            }
            inst.waitForIdleSync()
            inst.runOnMainSync {
                assertFalse(activity.isDestroyed)
                assertEquals(if (large) ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT,
                    activity.requestedOrientation)
                assertEquals(expected, activity.resources.configuration.orientation)
                assertEquals("LOGIN_PHONE", MainActivity::class.java.getDeclaredMethod("getScreen")
                    .apply { isAccessible = true }.invoke(activity).toString())
                assertEquals("123456", MainActivity::class.java.getDeclaredMethod("getPhone")
                    .apply { isAccessible = true }.invoke(activity))
            }
        } finally {
            automation.setRotation(previousRotation)
            if (autoRotate) automation.setRotation(UiAutomation.ROTATION_UNFREEZE)
            inst.runOnMainSync { activity.finish() }
        }
    }
}
