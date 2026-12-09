package com.youdao.lobsterai

import android.content.pm.PackageManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.youdao.lobsterai.auth.AuthProviderFactory
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Check the installed app, including permissions merged from private SDKs. */
@RunWith(AndroidJUnit4::class)
class PackagedPermissionsTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()

    @Test fun optionalSdkPermissionsAreAbsentAndTaskNotificationsRemainDeclared() {
        val context = instrumentation.targetContext
        val requested = context.packageManager.getPackageInfo(
            context.packageName, PackageManager.GET_PERMISSIONS,
        ).requestedPermissions.orEmpty().toSet()
        for (name in listOf(
            "ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION", "READ_PHONE_STATE",
            "READ_EXTERNAL_STORAGE", "WRITE_EXTERNAL_STORAGE", "MOUNT_UNMOUNT_FILESYSTEMS",
        )) {
            assertFalse("Unexpected SDK permission: $name", "android.permission.$name" in requested)
        }
        assertTrue("Task completion notifications must remain available",
            "android.permission.POST_NOTIFICATIONS" in requested)
        assertTrue("Short background sync must remain available",
            "android.permission.FOREGROUND_SERVICE" in requested)
    }

    @Test fun accountSdkInitializesWithoutOptionalPermissions() {
        val provider = AuthProviderFactory.create()
        assumeTrue("Public builds do not include the account SDK", provider.isAvailable)
        instrumentation.runOnMainSync {
            provider.initialize(instrumentation.targetContext)
        }
    }
}
