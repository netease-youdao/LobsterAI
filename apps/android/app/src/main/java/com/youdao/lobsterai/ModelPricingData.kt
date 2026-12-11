package com.youdao.lobsterai

import org.json.JSONObject
import java.math.BigDecimal
import java.text.NumberFormat
import java.util.Locale
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.*

/** Public catalog only. Display fields and fallbacks match the iOS/Web catalog. */
internal class PricingRecord(private val json: JSONObject) {
    fun text(key: String): String? = if (json.isNull(key)) null else json.optString(key)
    fun trimmedString(key: String): String? = (json.opt(key) as? String)?.trim()?.takeIf(String::isNotEmpty)
    fun number(key: String): BigDecimal? = text(key)?.toBigDecimalOrNull()
    fun flag(key: String): Boolean? = if (json.isNull(key)) null else json.optBoolean(key)
    fun record(key: String): PricingRecord? = json.optJSONObject(key)?.let(::PricingRecord)
    fun records(key: String): List<PricingRecord> = json.optJSONArray(key)?.let { array ->
        (0 until array.length()).map { PricingRecord(array.getJSONObject(it)) }
    }.orEmpty()
    val description: String? get() = listOf("description", "pricingDescription", "capabilities")
        .firstNotNullOfOrNull { text(it)?.takeIf(String::isNotBlank) }?.let(PricingFormat::multiline)
    val brand: String? get() {
        val source = listOf("modelName", "modelId", "providerLabel").joinToString(" ") { text(it).orEmpty() }.lowercase(Locale.ROOT)
        return listOf("deepseek" to listOf("deepseek"), "happyhorse" to listOf("happyhorse"),
            "minimax" to listOf("minimax", "hailuo"), "kimi" to listOf("kimi"), "zhipu" to listOf("glm", "zhipu"),
            "volcengine" to listOf("doubao", "seedance", "seedream"), "qwen" to listOf("qwen", "wan"))
            .firstOrNull { (_, matches) -> matches.any(source::contains) }?.first
    }
}
internal class PricingFormat(val language: AppLanguage) {
    fun text(key: String, vararg arguments: String): String = pricingText(key, language, *arguments)
    fun number(value: BigDecimal?): String = value?.let {
        NumberFormat.getNumberInstance(Locale.forLanguageTag(language.languageTag)).apply { maximumFractionDigits = 4 }.format(it)
    } ?: "—"
    fun amount(value: BigDecimal?, unit: String?): String = if (unit.isNullOrBlank()) number(value) else text("amount", number(value), unit)
    fun range(tier: PricingRecord): String {
        val lower = tier.number("inputTokensMin") ?: return "—"
        val upper = tier.number("inputTokensMax")
        return if (upper != null && upper > lower) {
            if (lower.compareTo(BigDecimal.ZERO) == 0) text("range_first", number(upper)) else text("range", number(lower), number(upper))
        } else text("range_open", number(lower))
    }
    fun mediaLabel(tier: PricingRecord): String {
        val parts = listOfNotNull(tier.text("mode"), tier.text("resolution")).filter(String::isNotEmpty).toMutableList()
        tier.number("duration")?.takeIf { it.compareTo(BigDecimal.ZERO) != 0 }?.let { parts.add("${it.toPlainString()}s") }
        tier.flag("audio")?.let { parts.add(text(if (it) "audio" else "no_audio")) }
        if (tier.flag("reference") == true) parts.add(text("reference"))
        tier.flag("hasVideoInput")?.let { parts.add(text(if (it) "video_input" else "no_video_input")) }
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" / ")
            ?: tier.text("label")?.takeIf(String::isNotEmpty)?.let(::multiline) ?: text("default_tier")
    }
    companion object {
        fun multiline(value: String) = value.replace("\\r\\n", "\n").replace("\\n", "\n").replace("\\r", "\n")
    }
}
/** Validate collection shapes before handing data to Compose; malformed responses use the retry state. */
internal fun parsePricingCatalog(data: JSONObject): PricingRecord {
    for (category in listOf("textModels", "imageModels", "videoModels")) {
        val models = data.getJSONArray(category)
        for (index in 0 until models.length()) {
            val model = models.getJSONObject(index)
            model.getString("modelId")
            model.getString("modelName")
            if (!model.isNull("pricingTiers")) {
                val tiers = model.getJSONArray("pricingTiers")
                for (tier in 0 until tiers.length()) tiers.getJSONObject(tier)
            }
        }
    }
    return PricingRecord(data)
}

internal object ModelPricingService {
    private val client = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS).callTimeout(35, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).build()
    suspend fun load(environment: EnvironmentScope): PricingRecord = suspendCancellableCoroutine { continuation ->
        environment.requireCurrent()
        val call = client.newCall(Request.Builder().url(businessUrl(environment.apiBaseUrl, "/api/models/pricing-catalog"))
            .header("Accept", "application/json").header("Accept-Language", L10n.languageTag).get().build())
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { continuation.resumeWith(Result.failure(e)) }
            override fun onResponse(call: Call, response: Response) {
                continuation.resumeWith(runCatching {
                    response.use {
                        check(it.isSuccessful) { "Catalog request failed" }
                        val envelope = JSONObject(it.body?.string().orEmpty())
                        environment.requireCurrent()
                        check(envelope.optInt("code", -1) == 0) { "Catalog request failed" }
                        parsePricingCatalog(envelope.getJSONObject("data"))
                    }
                })
            }
        })
    }
}
