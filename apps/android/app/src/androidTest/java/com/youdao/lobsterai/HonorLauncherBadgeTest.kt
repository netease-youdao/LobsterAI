package com.youdao.lobsterai

import android.app.NotificationManager
import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class HonorLauncherBadgeTest {
    @Test fun honorProviderSetsAndClearsUsingTheRealLaunchComponent() {
        assumeTrue(Build.MANUFACTURER.equals("HONOR", true))
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        val original = manager.activeNotifications.firstOrNull { it.id == RemoteUnreadNotifications.UNREAD_ID }?.notification
        fun idle() {
            val done = CountDownLatch(1)
            HonorLauncherBadge.whenIdle { done.countDown() }
            assertTrue("Badge writer drained", done.await(5, TimeUnit.SECONDS))
        }
        fun capture(name: String) {
            SystemClock.sleep(800)
            val bitmap = inst.uiAutomation.takeScreenshot()
            File(context.cacheDir, "honor-badge-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        try {
            context.startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            RemoteUnreadNotifications.update(context, 2); idle()
            assertTrue("Honor provider accepts current package and launcher component", HonorLauncherBadge.write(context, 2))
            capture("2")
            RemoteUnreadNotifications.update(context, 0); idle()
            capture("0")
            RemoteUnreadNotifications.update(context, 2)
            RemoteUnreadNotifications.update(context, 0)
            RemoteUnreadNotifications.update(context, 3)
            idle()
            capture("3")
        } finally {
            if (original != null) manager.notify(RemoteUnreadNotifications.UNREAD_ID, original)
            else manager.cancel(RemoteUnreadNotifications.UNREAD_ID)
            HonorLauncherBadge.update(context, original?.number ?: 0); idle()
        }
    }
}
