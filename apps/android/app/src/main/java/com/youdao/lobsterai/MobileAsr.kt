package com.youdao.lobsterai

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.Process
import androidx.core.content.ContextCompat
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import com.efs.sdk.net.OkHttpInterceptor
import com.efs.sdk.net.OkHttpListener
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

internal enum class VoiceInputPhase { IDLE, RECORDING, TRANSCRIBING }

internal enum class VoiceReleaseAction { SEND, CANCEL, EDIT }

internal enum class MobileAsrFailure(val userMessage: String) {
    AUTHENTICATION_REQUIRED("请先登录，再使用语音输入。"),
    ACCOUNT_UNAVAILABLE("当前账号暂时无法使用语音输入。"),
    MICROPHONE_PERMISSION_DENIED("未获得麦克风权限，请在系统设置中允许 LobsterAI 使用麦克风。"),
    AUDIO_INPUT_UNAVAILABLE("当前无法获取麦克风输入，请检查音频设备后重试。"),
    RECORDING_FAILED("录音启动失败，请稍后重试。"),
    NO_SPEECH_DETECTED("没有识别到有效语音，请重新说一遍。"),
    QUOTA_EXCEEDED("今日语音识别额度已用完，请明天再试。"),
    INVALID_AUDIO("录音格式异常，请重新录制。"),
    SERVICE_UNAVAILABLE("语音识别服务暂不可用，请检查网络后重试。"),
    INTERRUPTED("录音已被系统中断，请重新录制。"),
}

internal class MobileAsrException(
    val failure: MobileAsrFailure,
    val httpStatus: Int? = null,
    val businessCode: Int? = null,
    cause: Throwable? = null,
) : Exception(failure.userMessage, cause)

internal data class MobileAsrResult(
    val requestId: String,
    val text: String,
    val durationSeconds: Int,
    val usedSecondsToday: Int,
    val remainingSecondsToday: Int,
    val limitSecondsToday: Int,
)

/** Encodes exactly the format accepted by /api/mobile/asr/recognize. */
internal object Pcm16WavEncoder {
    const val SAMPLE_RATE = 16_000
    const val CHANNEL_COUNT = 1
    const val BITS_PER_SAMPLE = 16
    const val MAXIMUM_FRAMES = SAMPLE_RATE * 60
    const val HEADER_SIZE = 44

    fun encode(pcm: ByteArray): ByteArray? {
        if (pcm.isEmpty() || pcm.size % 2 != 0 || pcm.size > MAXIMUM_FRAMES * 2) return null
        val output = ByteArrayOutputStream(HEADER_SIZE + pcm.size)
        output.write("RIFF".toByteArray(Charsets.US_ASCII))
        output.writeLittleEndian(36 + pcm.size, 4)
        output.write("WAVEfmt ".toByteArray(Charsets.US_ASCII))
        output.writeLittleEndian(16, 4)
        output.writeLittleEndian(1, 2)
        output.writeLittleEndian(CHANNEL_COUNT, 2)
        output.writeLittleEndian(SAMPLE_RATE, 4)
        output.writeLittleEndian(SAMPLE_RATE * CHANNEL_COUNT * BITS_PER_SAMPLE / 8, 4)
        output.writeLittleEndian(CHANNEL_COUNT * BITS_PER_SAMPLE / 8, 2)
        output.writeLittleEndian(BITS_PER_SAMPLE, 2)
        output.write("data".toByteArray(Charsets.US_ASCII))
        output.writeLittleEndian(pcm.size, 4)
        output.write(pcm)
        return output.toByteArray()
    }

    private fun ByteArrayOutputStream.writeLittleEndian(value: Int, byteCount: Int) {
        repeat(byteCount) { write(value ushr (it * 8) and 0xff) }
    }
}

internal object MobileAsrErrorMapper {
    fun tokenFailure(error: Throwable): MobileAsrFailure {
        if (error is MobileAsrException) return error.failure
        // Transport failures during token exchange are not evidence that the user logged out.
        val causes = generateSequence(error) { current -> current.cause?.takeUnless { it === current } }.take(16)
        if (causes.any { it is IOException }) return MobileAsrFailure.SERVICE_UNAVAILABLE
        return when (error) {
            is ProfileHttpException -> map(error.status, error.code ?: 0)
            is BusinessAuthException -> map(error.status, error.code)
            is com.youdao.lobsterai.auth.AuthSessionExpired -> MobileAsrFailure.AUTHENTICATION_REQUIRED
            is RemoteApiException -> map(error.httpStatus, error.code)
            else -> MobileAsrFailure.SERVICE_UNAVAILABLE
        }
    }

    fun credentialFailure(error: Throwable): MobileAsrFailure {
        val causes = generateSequence(error) { current -> current.cause?.takeUnless { it === current } }.take(16)
        if (causes.any { it is IOException }) return MobileAsrFailure.SERVICE_UNAVAILABLE
        // The native account provider uses these for absent local identity/cookies.
        return if (error is IllegalStateException || error is IllegalArgumentException)
            MobileAsrFailure.AUTHENTICATION_REQUIRED else tokenFailure(error)
    }

    fun map(status: Int, code: Int): MobileAsrFailure = when {
        status == 401 || code in setOf(401, 40100, 40101) -> MobileAsrFailure.AUTHENTICATION_REQUIRED
        status == 403 || code == 40302 -> MobileAsrFailure.ACCOUNT_UNAVAILABLE
        code == 41404 -> MobileAsrFailure.QUOTA_EXCEEDED
        code in setOf(41401, 41402, 41403) -> MobileAsrFailure.INVALID_AUDIO
        code == 41407 -> MobileAsrFailure.NO_SPEECH_DETECTED
        else -> MobileAsrFailure.SERVICE_UNAVAILABLE
    }
}

internal class MobileAsrApi(private val baseUrl: URL = AppConfiguration.apiBaseUrl) {
    private val environmentScope = AppConfiguration.capture()
    private val client = OkHttpClient.Builder()
        .eventListenerFactory(OkHttpListener.get())
        .addNetworkInterceptor(OkHttpInterceptor())
        .connectTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false)
        .build()
    private val activeCall = AtomicReference<okhttp3.Call?>()

    fun recognize(wav: ByteArray, accessToken: String): MobileAsrResult {
        environmentScope.requireCurrent()
        require(wav.isNotEmpty())
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart(
                "file",
                "recording.wav",
                wav.toRequestBody("audio/wav".toMediaType()),
            )
            .build()
        val request = Request.Builder()
            .url(businessUrl(baseUrl, "/api/mobile/asr/recognize"))
            .header("Authorization", "Bearer $accessToken")
            .header("Accept", "application/json")
            .header("Accept-Language", L10n.languageTag)
            .post(body)
            .build()
        val call = client.newCall(request)
        activeCall.set(call)
        try {
            call.execute().use { response ->
                val raw = response.body?.string().orEmpty()
                environmentScope.requireCurrent()
                val envelope = runCatching { JSONObject(raw) }.getOrNull()
                    ?: throw MobileAsrException(MobileAsrFailure.SERVICE_UNAVAILABLE, response.code)
                val code = envelope.optInt("code", -1)
                if (!response.isSuccessful || code != 0) {
                    throw MobileAsrException(MobileAsrErrorMapper.map(response.code, code), response.code, code)
                }
                val data = envelope.optJSONObject("data")
                    ?: throw MobileAsrException(MobileAsrFailure.SERVICE_UNAVAILABLE, response.code, code)
                val text = data.optString("text").trim()
                if (text.isEmpty()) throw MobileAsrException(MobileAsrFailure.NO_SPEECH_DETECTED)
                return MobileAsrResult(
                    requestId = data.optString("requestId"),
                    text = text,
                    durationSeconds = data.optInt("durationSeconds"),
                    usedSecondsToday = data.optInt("usedSecondsToday"),
                    remainingSecondsToday = data.optInt("remainingSecondsToday"),
                    limitSecondsToday = data.optInt("limitSecondsToday"),
                )
            }
        } catch (error: MobileAsrException) {
            throw error
        } catch (error: IOException) {
            throw MobileAsrException(MobileAsrFailure.SERVICE_UNAVAILABLE, cause = error)
        } finally {
            activeCall.compareAndSet(call, null)
        }
    }

    fun cancel() {
        activeCall.getAndSet(null)?.cancel()
    }
}

/** Owns the microphone and one non-retriable online recognition request. */
internal class OnlineVoiceInput(
    private val context: Context,
    private val tokens: ProfileTokenProvider,
    private val api: MobileAsrApi = MobileAsrApi(),
) {
    private val generation = AtomicInteger()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val lock = Any()
    private var recorder: AudioRecord? = null
    private var captureThread: Thread? = null
    private var pcmOutput: ByteArrayOutputStream? = null
    @Volatile var level = 0f
        private set
    @Volatile private var capturing = false

    fun start(onMaximumDuration: () -> Unit) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            throw MobileAsrException(MobileAsrFailure.MICROPHONE_PERMISSION_DENIED)
        }
        cancel()
        val minimum = AudioRecord.getMinBufferSize(
            Pcm16WavEncoder.SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minimum <= 0) throw MobileAsrException(MobileAsrFailure.AUDIO_INPUT_UNAVAILABLE)
        val bufferSizeBytes = maxOf(minimum, Pcm16WavEncoder.SAMPLE_RATE / 5 * 2)
        val audioRecord = try {
            AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                .setAudioFormat(AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(Pcm16WavEncoder.SAMPLE_RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                    .build())
                .setBufferSizeInBytes(bufferSizeBytes)
                .build()
        } catch (error: Exception) {
            throw MobileAsrException(MobileAsrFailure.AUDIO_INPUT_UNAVAILABLE, cause = error)
        }
        if (audioRecord.state != AudioRecord.STATE_INITIALIZED) {
            audioRecord.release()
            throw MobileAsrException(MobileAsrFailure.AUDIO_INPUT_UNAVAILABLE)
        }
        if (audioRecord.sampleRate != Pcm16WavEncoder.SAMPLE_RATE ||
            audioRecord.channelCount != Pcm16WavEncoder.CHANNEL_COUNT ||
            audioRecord.audioFormat != AudioFormat.ENCODING_PCM_16BIT) {
            audioRecord.release()
            throw MobileAsrException(MobileAsrFailure.AUDIO_INPUT_UNAVAILABLE)
        }
        val requestGeneration = generation.incrementAndGet()
        synchronized(lock) {
            level = 0f
            recorder = audioRecord
            pcmOutput = ByteArrayOutputStream(Pcm16WavEncoder.MAXIMUM_FRAMES * 2)
            capturing = true
        }
        try {
            audioRecord.startRecording()
        } catch (error: Exception) {
            cancel()
            throw MobileAsrException(MobileAsrFailure.RECORDING_FAILED, cause = error)
        }
        if (audioRecord.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
            cancel()
            throw MobileAsrException(MobileAsrFailure.RECORDING_FAILED)
        }
        captureThread = Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            val samples = ShortArray(bufferSizeBytes / 2)
            var frameCount = 0
            while (capturing && generation.get() == requestGeneration && frameCount < Pcm16WavEncoder.MAXIMUM_FRAMES) {
                val count = audioRecord.read(samples, 0, minOf(samples.size, Pcm16WavEncoder.MAXIMUM_FRAMES - frameCount))
                if (count < 0) break
                if (count == 0) continue
                synchronized(lock) {
                    if (generation.get() != requestGeneration || recorder !== audioRecord) return@synchronized
                    val output = pcmOutput ?: return@synchronized
                    var sumSquares = 0.0
                    repeat(count) { index ->
                        val value = samples[index].toInt()
                        sumSquares += value.toDouble() * value
                        output.write(value and 0xff)
                        output.write(value ushr 8 and 0xff)
                    }
                    val rms = kotlin.math.sqrt(sumSquares / count) / 32768.0
                    val normalized = ((20 * kotlin.math.log10(rms) + 48) / 40).coerceIn(0.0, 1.0)
                    level = Math.pow(normalized, 0.85).toFloat()
                }
                frameCount += count
            }
            if (frameCount >= Pcm16WavEncoder.MAXIMUM_FRAMES && generation.get() == requestGeneration) {
                mainHandler.post(onMaximumDuration)
            }
        }, "lobster-voice-capture").also { it.start() }
    }

    fun captureGeneration(): Int = generation.get()

    fun finishAndRecognize(
        user: LoginUser,
        requestGeneration: Int,
        credentials: () -> ProfileCredentials,
    ): MobileAsrResult {
        if (generation.get() != requestGeneration) throw MobileAsrException(MobileAsrFailure.INTERRUPTED)
        val pcm = stopCapture(keepAudio = true, expectedGeneration = requestGeneration)
        val wav = Pcm16WavEncoder.encode(pcm)
            ?: throw MobileAsrException(MobileAsrFailure.NO_SPEECH_DETECTED)
        if (generation.get() != requestGeneration) throw MobileAsrException(MobileAsrFailure.INTERRUPTED)
        val token = try {
            val currentCredentials = credentials()
            if (generation.get() != requestGeneration) throw MobileAsrException(MobileAsrFailure.INTERRUPTED)
            tokens.accessToken(user, currentCredentials, forceRefresh = false)
        } catch (error: Exception) {
            val failure = MobileAsrErrorMapper.tokenFailure(error)
            android.util.Log.w("LobsterVoice", "Voice token lookup failed type=${error.javaClass.simpleName} failure=$failure")
            throw MobileAsrException(failure, cause = error)
        }
        if (generation.get() != requestGeneration) throw MobileAsrException(MobileAsrFailure.INTERRUPTED)
        return api.recognize(wav, token)
    }

    fun cancel() {
        generation.incrementAndGet()
        api.cancel()
        stopCapture(keepAudio = false)
    }

    private fun stopCapture(keepAudio: Boolean, expectedGeneration: Int? = null): ByteArray {
        val currentRecorder: AudioRecord?
        val currentThread: Thread?
        synchronized(lock) {
            if (expectedGeneration != null && generation.get() != expectedGeneration) return ByteArray(0)
            capturing = false
            currentRecorder = recorder
            currentThread = captureThread
        }
        runCatching { if (currentRecorder?.recordingState == AudioRecord.RECORDSTATE_RECORDING) currentRecorder.stop() }
        if (currentThread != Thread.currentThread()) runCatching { currentThread?.join(1_000) }
        val pcm = synchronized(lock) {
            // A cancelled recognition must not erase a subsequent recording's buffers.
            if (recorder !== currentRecorder) return@synchronized ByteArray(0)
            val bytes = if (keepAudio) pcmOutput?.toByteArray() ?: ByteArray(0) else ByteArray(0)
            recorder = null
            captureThread = null
            pcmOutput = null
            bytes
        }
        runCatching { currentRecorder?.release() }
        return pcm
    }
}
