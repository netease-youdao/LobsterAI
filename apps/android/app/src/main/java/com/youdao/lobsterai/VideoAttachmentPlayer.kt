package com.youdao.lobsterai

import android.content.Context
import android.graphics.Color
import android.graphics.SurfaceTexture
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Build
import android.media.MediaPlayer
import android.net.Uri
import android.view.Gravity
import android.view.Surface
import android.view.TextureView
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.MediaController
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.findViewTreeLifecycleOwner
import kotlin.math.min
import kotlin.math.roundToInt

/** A TextureView moves with the translucent swipe-back page without punching a hole in it. */
internal class VideoAttachmentPlayer(context: Context, private val uri: Uri, private val onError: () -> Unit) :
    FrameLayout(context), TextureView.SurfaceTextureListener, MediaController.MediaPlayerControl, DefaultLifecycleObserver {
    private val texture = TextureView(context)
    private val controller = MediaController(context, false)
    private val play = ImageButton(context)
    private var player: MediaPlayer? = null
    private var ready = false
    private var resumePosition = 0
    private var lifecycleOwner: LifecycleOwner? = null

    private val audio = context.getSystemService(AudioManager::class.java)
    private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change < 0 && isPlaying()) pause()
    }

    init {
        setBackgroundColor(Color.BLACK)
        addView(texture, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER))
        texture.surfaceTextureListener = this
        contentDescription = L10n.source("播放控件")
        setOnClickListener {
            if (ready) {
                if (controller.isShowing) controller.hide() else controller.show(if (isPlaying()) 3000 else 0)
            }
        }
        play.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(0xBB28282C.toInt())
        }
        play.setImageResource(android.R.drawable.ic_media_play)
        play.setColorFilter(Color.WHITE)
        play.contentDescription = L10n.source("播放")
        play.visibility = INVISIBLE
        play.setOnClickListener { start(); controller.show() }
        val size = (56 * resources.displayMetrics.density).roundToInt()
        addView(play, LayoutParams(size, size, Gravity.CENTER))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        lifecycleOwner = findViewTreeLifecycleOwner()
        lifecycleOwner?.lifecycle?.addObserver(this)
    }

    override fun onPause(owner: LifecycleOwner) {
        if (isPlaying()) pause()
        controller.hide()
    }

    override fun onDetachedFromWindow() {
        lifecycleOwner?.lifecycle?.removeObserver(this)
        lifecycleOwner = null
        controller.hide()
        super.onDetachedFromWindow()
    }

    override fun onSurfaceTextureAvailable(surface: SurfaceTexture, width: Int, height: Int) {
        val media = MediaPlayer()
        player = media
        try {
            val output = Surface(surface)
            try { media.setSurface(output) } finally { output.release() }
            media.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build())
            media.setOnVideoSizeChangedListener { _, _, _ -> fitVideo() }
            media.setOnPreparedListener {
                ready = true
                fitVideo()
                controller.setMediaPlayer(this)
                controller.setAnchorView(this)
                media.seekTo(resumePosition.coerceAtLeast(1))
                play.visibility = VISIBLE
            }
            media.setOnCompletionListener {
                audio.abandonAudioFocus(focusListener)
                play.visibility = VISIBLE
                controller.hide()
            }
            media.setOnErrorListener { _, _, _ -> ready = false; onError(); true }
            media.setDataSource(context, uri)
            media.prepareAsync()
        } catch (_: Exception) {
            release()
            onError()
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        fitVideo()
    }

    private fun fitVideo() {
        val media = player ?: return
        val w = media.videoWidth
        val h = media.videoHeight
        if (w <= 0 || h <= 0 || width <= 0 || height <= 0) return
        val scale = min(width.toFloat() / w, height.toFloat() / h)
        texture.layoutParams = LayoutParams((w * scale).roundToInt(), (h * scale).roundToInt(), Gravity.CENTER)
    }

    override fun onSurfaceTextureSizeChanged(surface: SurfaceTexture, width: Int, height: Int) {}
    override fun onSurfaceTextureUpdated(surface: SurfaceTexture) {}
    override fun onSurfaceTextureDestroyed(surface: SurfaceTexture): Boolean {
        if (ready) resumePosition = getCurrentPosition()
        release()
        return true
    }

    fun release() {
        ready = false
        controller.hide()
        play.visibility = INVISIBLE
        audio.abandonAudioFocus(focusListener)
        player?.release()
        player = null
    }

    override fun start() {
        if (!ready) return
        if (audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
            != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return
        player?.start()
        play.visibility = INVISIBLE
    }
    override fun pause() {
        if (!ready) return
        player?.pause()
        audio.abandonAudioFocus(focusListener)
        play.visibility = VISIBLE
    }
    override fun seekTo(position: Int) {
        if (!ready) return
        if (Build.VERSION.SDK_INT >= 26) player?.seekTo(position.toLong(), MediaPlayer.SEEK_CLOSEST)
        else player?.seekTo(position)
    }
    override fun getCurrentPosition() = if (ready) player?.currentPosition ?: 0 else 0
    override fun getDuration() = if (ready) player?.duration ?: 0 else 0
    override fun isPlaying() = ready && player?.isPlaying == true
    override fun getBufferPercentage() = 100
    override fun canPause() = ready
    override fun canSeekBackward() = ready
    override fun canSeekForward() = ready
    override fun getAudioSessionId() = player?.audioSessionId ?: 0
}
