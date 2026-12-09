package com.youdao.lobsterai

import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.URL
import java.util.concurrent.TimeUnit

internal fun interface FeedbackSubmitting { suspend fun submit(draft: FeedbackDraft, stage: (String) -> Unit): Long }
internal class FeedbackService(
    private val token: (Boolean, String?) -> String,
    private val isCurrent: () -> Boolean,
    private val exportLogs: () -> File,
    private val baseUrl: URL = AppConfiguration.apiBaseUrl,
    private val version: String = BuildConfig.VERSION_NAME,
    private val client: OkHttpClient = sharedClient,
) : FeedbackSubmitting {
    private val environmentScope = AppConfiguration.capture()
    companion object {
        private val sharedClient = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS).writeTimeout(120, TimeUnit.SECONDS).callTimeout(120, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
    }
    override suspend fun submit(draft: FeedbackDraft, stage: (String) -> Unit): Long = withContext(Dispatchers.IO) {
        draft.validate(); checkOwner()
        var access = accessToken(false, null)
        checkOwner()
        val logs = if (draft.includeLogs) {
            stage("logs")
            try { exportLogs() } catch (error: FeedbackException) { throw error }
            catch (_: Exception) { checkOwner(); throw FeedbackException(FeedbackError.LOG_FAILED) }
        } else null
        try {
            checkOwner()
            val body = feedbackMultipart(draft, version, logs)
            if (baseUrl.protocol != "https") throw FeedbackException(FeedbackError.FAILED)
            for (attempt in 0..1) {
                checkOwner(); stage("uploading")
                val request = Request.Builder().url(businessUrl(baseUrl, "/api/feedback")).post(body)
                    .header("Authorization", "Bearer $access").header("Accept", "application/json")
                    .header("Accept-Language", L10n.languageTag).build()
                val receipt = send(request)
                checkOwner()
                FeedbackDiagnostics.record(DiagnosticEvent.FEEDBACK_RESPONSE, receipt.status, receipt.code)
                if (receipt.status == 401 || receipt.code in setOf(401,40100,40101)) {
                    if (attempt == 1) throw FeedbackException(FeedbackError.LOGIN)
                    access = accessToken(true, access)
                } else return@withContext receipt.requireId()
            }
            throw FeedbackException(FeedbackError.LOGIN)
        } finally { logs?.delete() }
    }
    private fun accessToken(force: Boolean, rejected: String?): String =
        token(force, rejected).takeIf { it.isNotBlank() } ?: throw FeedbackException(FeedbackError.LOGIN)
    private suspend fun checkOwner() {
        currentCoroutineContext().ensureActive()
        environmentScope.requireCurrent()
        if (!isCurrent()) throw FeedbackException(FeedbackError.ACCOUNT)
    }
    private suspend fun send(request: Request): FeedbackReceipt = suspendCancellableCoroutine { continuation ->
        val call = client.newCall(request)
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
            override fun onResponse(call: Call, response: Response) {
                val result = runCatching { response.use {
                    if (!continuation.isActive) throw CancellationException()
                    val bytes = it.body?.byteStream()?.use { stream -> readFeedbackBytes(stream, 1_048_576, FeedbackError.FAILED) } ?: byteArrayOf()
                    FeedbackReceipt.parse(it.code, bytes)
                } }
                continuation.resumeWith(result)
            }
        })
    }
}
internal data class FeedbackReceipt(val status: Int, val code: Int, val id: Long?) {
    fun requireId(): Long {
        if (status == 401 || code in setOf(401,40100,40101)) throw FeedbackException(FeedbackError.LOGIN)
        if (status == 429 || code == 50301) throw FeedbackException(FeedbackError.RATE)
        if (status !in 200..299 || code != 0 || id == null || id <= 0) throw FeedbackException(FeedbackError.FAILED)
        return id
    }
    companion object {
        fun parse(status: Int, bytes: ByteArray): FeedbackReceipt {
            val envelope = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull()
            val rawId = envelope?.optJSONObject("data")?.opt("id")
            val id = if (rawId is Int || rawId is Long) (rawId as Number).toLong() else null
            return FeedbackReceipt(status, envelope?.optInt("code", -1) ?: -1, id)
        }
    }
}
internal fun feedbackMultipart(draft: FeedbackDraft, version: String, logs: File?): MultipartBody {
    draft.validate()
    if (version.isBlank() || version.length > 64 || draft.includeLogs != (logs != null)) throw FeedbackException(FeedbackError.INVALID)
    val builder = MultipartBody.Builder().setType(MultipartBody.FORM)
        .addFormDataPart("requestId", draft.requestId).addFormDataPart("category", draft.category.wire)
        .addFormDataPart("content", draft.content.trim()).addFormDataPart("clientVersion", version)
        .addFormDataPart("platform", "android").addFormDataPart("includeLogs", draft.includeLogs.toString())
    draft.images.forEachIndexed { index, image ->
        builder.addFormDataPart("images", "image-${index+1}.${image.extension}", image.bytes.toRequestBody(image.mime.toMediaType()))
    }
    if (logs != null) {
        if (!logs.isFile || logs.length() == 0L || logs.canonicalPath != logs.absolutePath) throw FeedbackException(FeedbackError.LOG_FAILED)
        if (logs.length() > FeedbackLimits.LOG_BYTES) throw FeedbackException(FeedbackError.LOG_SIZE)
        val header = ByteArray(4)
        if (logs.inputStream().use { it.read(header) } != 4 || !header.contentEquals(byteArrayOf(80,75,3,4))) throw FeedbackException(FeedbackError.LOG_FAILED)
        builder.addFormDataPart("logs", "diagnostics.zip", logs.asRequestBody("application/zip".toMediaType()))
    }
    return builder.build()
}
internal fun feedbackFailure(error: Throwable): FeedbackError = when {
    error is FeedbackException -> error.reason
    usageNeedsLogin(error) -> FeedbackError.LOGIN
    error is java.io.InterruptedIOException -> FeedbackError.TIMEOUT
    error is IOException -> FeedbackError.OFFLINE
    else -> FeedbackError.FAILED
}
