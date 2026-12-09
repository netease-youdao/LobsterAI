package com.youdao.lobsterai

import kotlinx.coroutines.*
import okhttp3.*
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Uses the app's existing JWT recovery and captures the selected host for the entire request. */
internal class ModelPresetPricingService(private val token: (Boolean, String?) -> String,
    private val environment: EnvironmentScope = AppConfiguration.capture(),
    private val isCurrent: () -> Boolean = { true }, private val client: OkHttpClient = sharedClient) {
    companion object {
        private val sharedClient = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS).callTimeout(35, TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).build()
    }
    private fun checkCurrent() { environment.requireCurrent(); check(isCurrent()) { "Account changed" } }
    suspend fun load(): List<PricingRecord> = withContext(Dispatchers.IO) {
        checkCurrent()
        val access = token(false, null)
        checkCurrent(); ensureActive()
        try { send(access) }
        catch (error: Exception) {
            if (error is CancellationException || !usageNeedsLogin(error)) throw error
            checkCurrent(); ensureActive()
            // Retry this read-only request once, only when authentication was rejected.
            val refreshed = token(true, access)
            checkCurrent(); ensureActive()
            send(refreshed)
        }
    }
    private suspend fun send(access: String): List<PricingRecord> = suspendCancellableCoroutine { continuation ->
        val builder = Request.Builder().url(businessUrl(environment.apiBaseUrl, "/api/models/available"))
            .header("Authorization", "Bearer $access").header("Accept", "application/json")
            .header("Accept-Language", L10n.languageTag).header("Cache-Control", "no-store")
            .header("X-LobsterAI-Client-Capabilities", "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1").get()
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
                                check(bytes.size() + count <= 1_048_576) { "Model preset response too large" }
                                bytes.write(buffer, 0, count)
                            }
                            bytes.toString("UTF-8")
                        }.orEmpty()
                        checkCurrent()
                        val envelope = runCatching { JSONObject(raw) }.getOrElse { error ->
                            if (!it.isSuccessful) throw ProfileHttpException(it.code, "Model preset request failed", null)
                            throw error
                        }
                        val code = envelope.optInt("code", -1)
                        if (!it.isSuccessful || code != 0) throw ProfileHttpException(it.code, envelope.optString("message"), code)
                        parsePresetPrices(envelope.getJSONArray("data"))
                    }
                })
            }
        })
    }
}
