package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import java.util.concurrent.Executors

/** Honor's numeric launcher badges are separate from Notification.number.
 * Writes use the absolute unread count; serialize them so a late set cannot undo a clear.
 */
internal object HonorLauncherBadge {
    private const val LAUNCHER = "com.hihonor.android.launcher"
    private val writer = Executors.newSingleThreadExecutor { task ->
        Thread(task, "honor-unread-badge").apply { isDaemon = true }
    }

    fun update(context: Context, count: Int, request: Long = 0) {
        if (!Build.MANUFACTURER.equals("HONOR", ignoreCase = true)) return
        val app = context.applicationContext
        FeedbackDiagnostics.record(BadgeDiagnostic(BadgeDiagnostic.Event.HONOR_QUEUED, count, request = request))
        writer.execute { write(app, count, request) }
    }

    internal fun write(context: Context, count: Int, request: Long = 0): Boolean {
        if (!Build.MANUFACTURER.equals("HONOR", ignoreCase = true)) return false
        fun record(event: BadgeDiagnostic.Event, reason: BadgeDiagnostic.Reason = BadgeDiagnostic.Reason.NONE, error: Throwable? = null) {
            FeedbackDiagnostics.record(BadgeDiagnostic(event, count, reason, request,
                failure = error?.let(BadgeDiagnostic.Failure::from) ?: BadgeDiagnostic.Failure.NONE))
        }
        record(BadgeDiagnostic.Event.HONOR_STARTED)
        return try {
            val home = context.packageManager.resolveActivity(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)?.activityInfo?.packageName
            if (home != LAUNCHER) {
                record(BadgeDiagnostic.Event.HONOR_SKIPPED, BadgeDiagnostic.Reason.DIFFERENT_LAUNCHER)
                Log.i("LobsterRenderer", "honor_badge result=skipped reason=different_launcher")
                return false
            }
            val component = context.packageManager.getLaunchIntentForPackage(context.packageName)?.component
            if (component == null) {
                record(BadgeDiagnostic.Event.HONOR_FAILED, BadgeDiagnostic.Reason.NO_LAUNCH_ACTIVITY)
                Log.w("LobsterRenderer", "honor_badge result=failed reason=no_launch_activity")
                return false
            }
            val badgeCount = count.coerceAtLeast(0)
            val extras = Bundle().apply {
                putString("package", component.packageName)
                putString("class", component.className)
                putInt("badgenumber", badgeCount)
            }
            context.contentResolver.call(Uri.parse("content://com.hihonor.android.launcher.settings/badge/"),
                "change_badge", null, extras)
            // Provider completion confirms delivery, not that a user-enabled badge is visible.
            record(BadgeDiagnostic.Event.HONOR_PROVIDER_COMPLETED)
            Log.i("LobsterRenderer", "honor_badge count=$badgeCount result=provider_completed")
            true
        } catch (error: Exception) {
            record(BadgeDiagnostic.Event.HONOR_FAILED, error = error)
            Log.w("LobsterRenderer", "honor_badge count=$count result=failed type=${error.javaClass.simpleName}")
            false
        }
    }

    internal fun whenIdle(action: () -> Unit) { writer.execute(action) }
}
