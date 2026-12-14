package com.youdao.lobsterai

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.widget.ImageView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay

/** A local audio attachment needs neither a video surface nor a floating controller. */
private class AudioAttachmentPlayer(private val context: Context) : DefaultLifecycleObserver {
    private val audio = context.getSystemService(AudioManager::class.java)
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
    private val focusListener = AudioManager.OnAudioFocusChangeListener { if (it < 0) pause() }
    private val focus = if (Build.VERSION.SDK_INT >= 26) {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attributes).setOnAudioFocusChangeListener(focusListener).build()
    } else null
    private val unplug = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) pause()
        }
    }
    private var media: MediaPlayer? = null
    private var pendingSeek: Int? = null
    var duration by mutableIntStateOf(0)
        private set
    var position by mutableIntStateOf(0)
        private set
    var playing by mutableStateOf(false)
        private set

    fun prepare(uri: Uri, onFailure: () -> Unit) {
        ContextCompat.registerReceiver(context, unplug, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED)
        try {
            val player = MediaPlayer()
            media = player
            player.setAudioAttributes(attributes)
            player.setOnPreparedListener { if (it.duration > 0) duration = it.duration else onFailure() }
            player.setOnCompletionListener {
                playing = false
                position = 0
                abandonFocus()
            }
            player.setOnErrorListener { _, _, _ ->
                playing = false
                abandonFocus()
                onFailure()
                true
            }
            player.setDataSource(context, uri)
            player.prepareAsync()
        } catch (_: Exception) {
            onFailure()
        }
    }

    @Suppress("DEPRECATION")
    fun toggle() {
        val player = media ?: return
        if (playing) return pause()
        val result = if (Build.VERSION.SDK_INT >= 26) audio.requestAudioFocus(checkNotNull(focus))
            else audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
        if (result != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
        // Starting at EOF completes immediately. Treat the end of the slider like natural completion.
        pendingSeek?.let { seekPlayer(player, if (it == duration) 0 else it) }
        pendingSeek = null
        player.start()
        playing = true
    }

    fun seek(target: Int) {
        val player = media ?: return
        position = target.coerceIn(0, duration)
        // Some decoders only apply the first seek before start. Commit the last selection once.
        if (playing) seekPlayer(player, position) else pendingSeek = position
    }

    private fun seekPlayer(player: MediaPlayer, target: Int) {
        if (Build.VERSION.SDK_INT >= 26) player.seekTo(target.toLong(), MediaPlayer.SEEK_CLOSEST)
        else player.seekTo(target)
    }

    fun updatePosition() {
        if (playing) position = media?.currentPosition ?: 0
    }

    @Suppress("DEPRECATION")
    private fun abandonFocus() {
        if (Build.VERSION.SDK_INT >= 26) audio.abandonAudioFocusRequest(checkNotNull(focus))
        else audio.abandonAudioFocus(focusListener)
    }

    private fun pause() {
        if (!playing) return
        media?.pause()
        updatePosition()
        playing = false
        abandonFocus()
    }

    override fun onPause(owner: LifecycleOwner) = pause()

    fun release() {
        context.unregisterReceiver(unplug)
        playing = false
        abandonFocus()
        media?.release()
        media = null
    }
}

@Composable
internal fun AudioAttachmentPreview(uri: Uri, onFailure: () -> Unit) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val player = remember(context, uri, lifecycle) { AudioAttachmentPlayer(context) }
    DisposableEffect(player) {
        lifecycle.addObserver(player)
        player.prepare(uri, onFailure)
        onDispose {
            lifecycle.removeObserver(player)
            player.release()
        }
    }
    LaunchedEffect(player, player.playing) {
        while (player.playing) {
            player.updatePosition()
            delay(250)
        }
    }
    var drag by remember(player) { mutableStateOf<Float?>(null) }
    val position = drag?.toInt() ?: player.position
    val colors = MaterialTheme.colorScheme
    // Leave room for SwipeBackLayer's 28 dp edge so the first seek starts on the slider.
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 40.dp, vertical = 24.dp),
        contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            LobsterIcon(LobsterIconName.Waveform, 56.dp,
                modifier = Modifier.background(colors.onSurface.copy(alpha = 0.06f), CircleShape).padding(28.dp))
            Spacer(Modifier.height(32.dp))
            if (player.duration == 0) {
                LobsterActivityIndicator()
                return@Column
            }
            val progress = L10n.source("播放进度")
            Slider(value = position.toFloat(), valueRange = 0f..player.duration.toFloat(),
                onValueChange = { drag = it },
                onValueChangeFinished = { drag?.let { player.seek(it.toInt()) }; drag = null },
                modifier = Modifier.fillMaxWidth().semantics {
                    contentDescription = progress
                    stateDescription = audioTime(position) + " / " + audioTime(player.duration)
                })
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                for (time in listOf(position, player.duration)) {
                    Text(audioTime(time), style = LobsterTypography.Caption.copy(fontFeatureSettings = "tnum"),
                        color = colors.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(24.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                AudioControl(android.R.drawable.ic_media_rew, L10n.source("后退 10 秒")) { player.seek(position - 10_000) }
                AudioControl(if (player.playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                    if (player.playing) L10n.source("暂停") else L10n.source("播放"), primary = true, onClick = player::toggle)
                AudioControl(android.R.drawable.ic_media_ff, L10n.source("前进 10 秒")) { player.seek(position + 10_000) }
            }
        }
    }
}

@Composable
private fun AudioControl(icon: Int, label: String, primary: Boolean = false, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    IconButton(onClick = onClick, modifier = Modifier.semantics { contentDescription = label }
        .then(if (primary) Modifier.size(64.dp).background(colors.onSurface, CircleShape) else Modifier.size(48.dp))) {
        AndroidView(factory = { ImageView(it) }, modifier = Modifier.size(if (primary) 34.dp else 28.dp),
            update = {
                it.setImageResource(icon)
                it.setColorFilter((if (primary) colors.surface else colors.onSurface).toArgb())
            })
    }
}

private fun audioTime(milliseconds: Int): String {
    val seconds = milliseconds.coerceAtLeast(0) / 1000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}
