package com.youdao.lobsterai

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/** Notifications and vendor badges share the read store as their only counter. */
internal object RemoteUnreadNotifications {
    private val requests = java.util.concurrent.atomic.AtomicLong()
    const val UNREAD_CHANNEL = "completed_tasks"
    const val SYNC_CHANNEL = "finishing_sync"
    const val UNREAD_ID = 4101
    const val SYNC_ID = 4102
    fun channels(context: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(UNREAD_CHANNEL, "任务完成", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(true) })
            manager.createNotificationChannel(NotificationChannel(SYNC_CHANNEL, "短时任务同步", NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) })
        }
    }
    fun open(context: Context): PendingIntent = PendingIntent.getActivity(context, 0,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    fun update(context: Context, count: Int, reason: BadgeDiagnostic.Reason = BadgeDiagnostic.Reason.NONE) {
        val request = requests.incrementAndGet()
        fun record(event: BadgeDiagnostic.Event, enabled: Boolean? = null, importance: Int? = null,
            badge: Boolean? = null, active: Int? = null, error: Throwable? = null) {
            FeedbackDiagnostics.record(BadgeDiagnostic(event, count, reason, request,
                enabled = enabled, channelImportance = importance, channelBadge = badge,
                activeNotifications = active, failure = error?.let(BadgeDiagnostic.Failure::from) ?: BadgeDiagnostic.Failure.NONE))
        }
        record(BadgeDiagnostic.Event.NOTIFICATION_REQUEST)
        val manager = NotificationManagerCompat.from(context)
        val systemManager = context.getSystemService(NotificationManager::class.java)
        var launcherCount = 0
        runCatching {
            if (count <= 0) {
                manager.cancel(UNREAD_ID)
                record(BadgeDiagnostic.Event.NOTIFICATION_CANCEL_REQUESTED)
            }
            else {
                channels(context)
                val channel = if (Build.VERSION.SDK_INT >= 26) systemManager.getNotificationChannel(UNREAD_CHANNEL) else null
                val enabled = manager.areNotificationsEnabled()
                record(BadgeDiagnostic.Event.NOTIFICATION_PERMISSION, enabled, channel?.importance, channel?.canShowBadge())
                if (!enabled || channel?.importance == NotificationManager.IMPORTANCE_NONE) {
                    manager.cancel(UNREAD_ID)
                    record(BadgeDiagnostic.Event.NOTIFICATION_BLOCKED)
                    Log.i("LobsterRenderer", "icon_badge count=$count result=notifications_disabled")
                } else {
                    manager.notify(UNREAD_ID, NotificationCompat.Builder(context, UNREAD_CHANNEL)
                        .setSmallIcon(R.drawable.ic_task_notification)
                        .setContentTitle("任务已完成")
                        .setContentText("有 $count 个任务结果待查看")
                        .setNumber(count).setOnlyAlertOnce(true).setSilent(true)
                        .setContentIntent(open(context)).setAutoCancel(false).build())
                    if (channel?.canShowBadge() != false) launcherCount = count
                    record(BadgeDiagnostic.Event.NOTIFICATION_POSTED)
                }
            }
            val remaining = systemManager.activeNotifications.count { it.id == UNREAD_ID }
            record(BadgeDiagnostic.Event.NOTIFICATION_SNAPSHOT, active = remaining)
            Log.i("LobsterRenderer", "icon_badge count=$count operation=${if (count <= 0) "clear" else "set"} result=success active_notifications=$remaining launcher_result=unavailable")
        }.onFailure { record(BadgeDiagnostic.Event.NOTIFICATION_FAILED, error = it); Log.w("LobsterRenderer", "icon_badge count=$count result=failed type=${it.javaClass.simpleName}") }
        // Clear vendor counts on read/logout, disabled notifications, or a failed notification update.
        HonorLauncherBadge.update(context, launcherCount, request)
    }
}
