package com.youdao.lobsterai

import android.app.NotificationManager
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteUnreadNotificationsTest {
    @Test fun countUpdatesAndClearRemoveOnlyUnreadNotification() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val manager = context.getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 33) inst.uiAutomation.executeShellCommand(
            "pm grant ${context.packageName} android.permission.POST_NOTIFICATIONS").close()
        try {
            RemoteUnreadNotifications.channels(context)
            if (Build.VERSION.SDK_INT >= 26) {
                // Existing channel badge preferences belong to the user/OEM. Notification
                // delivery must still work when launcher badges have been disabled.
                assertNotNull(manager.getNotificationChannel(RemoteUnreadNotifications.UNREAD_CHANNEL))
                assertNotNull(manager.getNotificationChannel(RemoteUnreadNotifications.SYNC_CHANNEL))
            }
            manager.notify(4199, androidx.core.app.NotificationCompat.Builder(context, RemoteUnreadNotifications.SYNC_CHANNEL)
                .setSmallIcon(R.drawable.ic_task_notification).setContentTitle("Unrelated notification").build())
            waitFor { manager.activeNotifications.any { it.id == 4199 } }
            RemoteUnreadNotifications.update(context, 2)
            waitFor { manager.activeNotifications.any { it.id == RemoteUnreadNotifications.UNREAD_ID && it.notification.number == 2 } }
            RemoteUnreadNotifications.update(context, 1)
            waitFor { manager.activeNotifications.any { it.id == RemoteUnreadNotifications.UNREAD_ID && it.notification.number == 1 } }
            RemoteUnreadNotifications.update(context, 0)
            waitFor { manager.activeNotifications.none { it.id == RemoteUnreadNotifications.UNREAD_ID } }
            RemoteUnreadNotifications.update(context, 0)
            assertTrue(manager.activeNotifications.none { it.id == RemoteUnreadNotifications.UNREAD_ID })
            assertTrue("Clearing a badge must not cancel other notifications", manager.activeNotifications.any { it.id == 4199 })
            RemoteUnreadNotifications.update(context, 2)
            RemoteUnreadNotifications.update(context, 0)
            RemoteUnreadNotifications.update(context, 3)
            waitFor { manager.activeNotifications.any { it.id == RemoteUnreadNotifications.UNREAD_ID && it.notification.number == 3 } }
            RemoteUnreadNotifications.update(context, 0)
            waitFor { manager.activeNotifications.none { it.id == RemoteUnreadNotifications.UNREAD_ID } }
        } finally { manager.cancel(RemoteUnreadNotifications.UNREAD_ID); manager.cancel(4199) }
    }
    private fun waitFor(condition: () -> Boolean) {
        val deadline = android.os.SystemClock.uptimeMillis() + 3000
        while (!condition() && android.os.SystemClock.uptimeMillis() < deadline) android.os.SystemClock.sleep(25)
        assertTrue(condition())
    }
}
