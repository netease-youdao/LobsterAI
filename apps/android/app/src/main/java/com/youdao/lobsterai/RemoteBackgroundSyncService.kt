package com.youdao.lobsterai

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

/** One non-renewable 30-second window for already known tasks. Never restarts after process death. */
class RemoteBackgroundSyncService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val handler = Handler(Looper.getMainLooper())
    private var realtime: RemoteRealtime? = null
    private var request: Request? = null
    private var refresh: Job? = null
    private val timeout = Runnable { finish("timeout") }
    override fun onCreate() {
        super.onCreate()
        activeService = this
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            pending = null
            if (!startQueued) finish("user_stop")
            return START_NOT_STICKY
        }
        // Even if onResume cancelled the work before dispatch, Android still requires
        // the startForegroundService call to be acknowledged before we can stop.
        startQueued = false
        val next = pending
        RemoteUnreadNotifications.channels(this)
        val stop = android.app.PendingIntent.getService(this, 1, Intent(this, javaClass).setAction(STOP),
            android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE)
        val notification = NotificationCompat.Builder(this, RemoteUnreadNotifications.SYNC_CHANNEL)
            .setSmallIcon(R.drawable.ic_task_notification).setContentTitle("正在同步任务结果")
            .setContentText("最多继续 30 秒，可随时停止")
            .setContentIntent(RemoteUnreadNotifications.open(this)).setOngoing(true).setSilent(true)
            .addAction(0, "停止同步", stop).build()
        try {
            if (Build.VERSION.SDK_INT >= 34) startForeground(RemoteUnreadNotifications.SYNC_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
            else startForeground(RemoteUnreadNotifications.SYNC_ID, notification)
        } catch (error: RuntimeException) {
            Log.w("LobsterRenderer", "background_sync start_failed type=${error.javaClass.simpleName}")
            pending = null
            finish("start_failed"); return START_NOT_STICKY
        }
        if (next == null || !next.valid() || !next.client.backgroundActivity.hasWork.value ||
            next.deadline <= android.os.SystemClock.elapsedRealtime()) {
            if (pending === next) pending = null
            finish("no_work"); return START_NOT_STICKY
        }
        if (request === next) return START_NOT_STICKY
        if (request != null) release()
        request = next
        Log.i("LobsterRenderer", "background_sync started timeout_ms=${RemoteBackgroundActivity.TIMEOUT_MS}")
        handler.postDelayed(timeout, (next.deadline - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(0))
        scope.launch {
            next.client.sessionReads.unreadIDs.collect { ids ->
                if (next.valid()) RemoteUnreadNotifications.update(this@RemoteBackgroundSyncService, ids.size, BadgeDiagnostic.Reason.BACKGROUND_UNREAD)
                else finish("identity_changed")
            }
        }
        scope.launch {
            // onPause reserves the OS budget while visible; onStop hands off the socket.
            // Permission prompts and other transient pauses must not open a second connection.
            next.background.first { it }
            if (next.valid()) {
                if (next.client.backgroundActivity.hasWork.value) {
                    realtime = RemoteRealtime(this@RemoteBackgroundSyncService) { _, _, _, _ -> refresh(next) }
                        .also { it.start(next.client) }
                }
                refresh(next)
            }
        }
        return START_NOT_STICKY
    }
    private fun refresh(value: Request) {
        if (request !== value || !value.valid() || refresh?.isActive == true) return
        refresh = scope.launch {
            while (isActive && value.valid()) {
                val pendingCommands = value.client.backgroundActivity.pendingCommands()
                val tasks = (value.client.backgroundActivity.running().map { it.id to it.deviceId } +
                    pendingCommands.mapNotNull { command -> command.sessionId?.let { it to command.deviceId } }).distinct()
                if (!value.client.backgroundActivity.hasWork.value) {
                    // The serial store must publish the final unread count before service teardown.
                    value.client.sessionReads.afterPending {
                        handler.post {
                            if (request === value && value.valid()) {
                                if (value.client.backgroundActivity.hasWork.value) {
                                    refresh(value)
                                } else {
                                    RemoteUnreadNotifications.update(this@RemoteBackgroundSyncService, value.client.sessionReads.unreadIDs.value.size, BadgeDiagnostic.Reason.BACKGROUND_FINISH)
                                    finish("all_finished")
                                }
                            }
                        }
                    }
                    return@launch
                }
                for (command in pendingCommands) {
                    if (!value.valid()) break
                    val result = command.result
                    if (result != null && !RemoteCommandSubmissionPolicy.needsReceipt(
                            result.status, command.sessionId, result.runId)) continue
                    try { withContext(Dispatchers.IO) { value.client.command(command.id) } }
                    catch (cancelled: CancellationException) { throw cancelled }
                    catch (error: Exception) { Log.w("LobsterRenderer", "background_sync command_failed type=${error.javaClass.simpleName}") }
                }
                for (task in tasks) {
                    if (!value.valid()) break
                    try {
                        withContext(Dispatchers.IO) { value.client.readView(task.first, task.second) }
                    } catch (cancelled: CancellationException) { throw cancelled }
                    catch (error: Exception) {
                        Log.w("LobsterRenderer", "background_sync refresh_failed type=${error.javaClass.simpleName}")
                        if (RemoteCachePolicy.accessRevoked(error)) value.client.deleteCachedSession(task.first, task.second)
                    }
                }
                if (value.client.backgroundActivity.hasWork.value) delay(2_000)
            }
            finish("identity_changed")
        }
    }
    override fun onTimeout(startId: Int) { finish("system_timeout") }
    override fun onTimeout(startId: Int, fgsType: Int) { finish("system_timeout") }
    override fun onTaskRemoved(rootIntent: Intent?) { finish("task_removed") }
    private fun finish(reason: String) {
        Log.i("LobsterRenderer", "background_sync stopped reason=$reason")
        if (pending === request) pending = null
        release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }
    private fun release() {
        request = null
        handler.removeCallbacksAndMessages(null)
        realtime?.stop(); realtime = null
        scope.coroutineContext.cancelChildren()
        refresh = null
    }
    override fun onDestroy() {
        if (activeService === this) activeService = null
        if (pending === request) pending = null
        release()
        scope.cancel()
        super.onDestroy()
    }
    companion object {
        private const val STOP = "stop_background_sync"
        private class Request(val client: RemoteDevicesClient, val epoch: Int,
            val deadline: Long = android.os.SystemClock.elapsedRealtime() + RemoteBackgroundActivity.TIMEOUT_MS) {
            val background = kotlinx.coroutines.flow.MutableStateFlow(false)
            fun valid() = pending === this && client.isReady && client.connectionEpoch == epoch
        }
        // The OS start is still outstanding even when the original owner has gone away.
        private var startQueued = false
        private var pending: Request? = null
        private var activeService: RemoteBackgroundSyncService? = null
        internal fun begin(context: Context, client: RemoteDevicesClient) {
            if (pending != null || !client.isReady || !client.backgroundActivity.hasWork.value) return
            // Starting without this manifest permission can kill the process after startForeground throws.
            if (Build.VERSION.SDK_INT >= 28 && context.checkSelfPermission(android.Manifest.permission.FOREGROUND_SERVICE) !=
                android.content.pm.PackageManager.PERMISSION_GRANTED) return
            pending = Request(client, client.connectionEpoch)
            if (startQueued) return
            startQueued = true
            try {
                val intent = Intent(context, RemoteBackgroundSyncService::class.java)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
            } catch (error: RuntimeException) {
                startQueued = false
                pending = null
                Log.w("LobsterRenderer", "background_sync unavailable type=${error.javaClass.simpleName}")
            }
        }
        internal fun enterBackground() { pending?.background?.value = true }
        // Explicit service intents are resolved by component, not object identity.
        @android.annotation.SuppressLint("ImplicitSamInstance")
        fun cancel(context: Context) {
            pending = null
            // The queued start will acknowledge the OS and observe the cleared request.
            if (startQueued) return
            activeService?.finish("foreground_or_owner_disposed")
            context.stopService(Intent(context, RemoteBackgroundSyncService::class.java))
        }
    }
}
