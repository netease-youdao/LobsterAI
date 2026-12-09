package com.youdao.lobsterai

import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

/** Uses the app's existing JWT recovery and captures the selected host for the entire request. */
internal class DailyCheckInService(private val token: (Boolean, String?) -> String,
    private val environment: EnvironmentScope = AppConfiguration.capture(),
    private val isCurrent: () -> Boolean = { true }, private val client: OkHttpClient = sharedClient) : DailyCheckInApi {
    companion object {
        private val sharedClient = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS).callTimeout(35, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).build()
    }
    private fun checkCurrent() { environment.requireCurrent(); check(isCurrent()) { "Account changed" } }
    override suspend fun request(path: String, query: Map<String, String>, body: JSONObject?): JSONObject = withContext(Dispatchers.IO) {
        checkCurrent()
        require(Regex("^/api/client-activities/(slot|[a-z0-9][a-z0-9_-]{2,63}/(context|actions/check_in))$").matches(path))
        val bytes = body?.toString()
        val access = token(false, null)
        checkCurrent(); ensureActive()
        try { send(path, query, bytes, access) }
        catch (error: Exception) {
            if (error is CancellationException || !usageNeedsLogin(error)) throw error
            checkCurrent(); ensureActive()
            // Retry only a rejected authentication, with exactly the same idempotency key/body.
            val refreshed = token(true, access)
            checkCurrent(); ensureActive()
            send(path, query, bytes, refreshed)
        }
    }
    private suspend fun send(path: String, query: Map<String, String>, body: String?, access: String): JSONObject = suspendCancellableCoroutine { continuation ->
        val suffix = query.entries.joinToString("&") { URLEncoder.encode(it.key, "UTF-8") + "=" + URLEncoder.encode(it.value, "UTF-8") }
        val builder = Request.Builder().url(businessUrl(environment.apiBaseUrl, path + if (suffix.isEmpty()) "" else "?$suffix"))
            .header("Authorization", "Bearer $access").header("Accept", "application/json")
            .header("Accept-Language", L10n.languageTag).header("Cache-Control", "no-store")
        if (body == null) builder.get() else builder.post(body.toRequestBody("application/json; charset=utf-8".toMediaType()))
        val call = client.newCall(builder.build())
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, error: IOException) { continuation.resumeWith(Result.failure(error)) }
            override fun onResponse(call: Call, response: Response) {
                continuation.resumeWith(runCatching {
                    response.use {
                        if (!continuation.isActive) throw CancellationException()
                        val raw = it.body?.byteStream()?.use { input ->
                            val bytes = ByteArrayOutputStream(); val buffer = ByteArray(8192)
                            while (true) {
                                if (!continuation.isActive) throw CancellationException()
                                val count = input.read(buffer); if (count < 0) break
                                check(bytes.size() + count <= 1_048_576) { "Activity response too large" }
                                bytes.write(buffer, 0, count)
                            }
                            bytes.toString("UTF-8")
                        }.orEmpty()
                        checkCurrent()
                        val envelope = runCatching { JSONObject(raw) }.getOrElse { error ->
                            if (!it.isSuccessful) throw ProfileHttpException(it.code, "Activity request failed", null)
                            throw error
                        }
                        val code = envelope.optInt("code", -1)
                        checkInDiagnostic("response action=${body != null} http=${it.code} code=$code")
                        if (!it.isSuccessful || code != 0) throw ProfileHttpException(it.code, envelope.optString("message"), code)
                        envelope.getJSONObject("data")
                    }
                })
            }
        })
    }
}

/** Status only: never include credentials, response bodies, account IDs or error messages. */
internal fun checkInDiagnostic(status: String) {
    if (BuildConfig.DEBUG) runCatching { android.util.Log.d("LobsterCheckIn", status) }
}
