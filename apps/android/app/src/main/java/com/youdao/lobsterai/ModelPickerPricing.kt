package com.youdao.lobsterai

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant

internal data class ModelPromotionTag(val text: String, val textEn: String?, val color: Color, val iconUrl: String?)
private val promotionColorPattern = Regex("#[0-9a-fA-F]{6}")

private fun PricingRecord.promotionTag(): ModelPromotionTag? {
    val tag = record("customTag") ?: return null
    val text = tag.trimmedString("text") ?: return null
    val rgb = tag.trimmedString("color")?.takeIf(promotionColorPattern::matches)?.drop(1)?.toInt(16) ?: 0xF97316
    return ModelPromotionTag(text, tag.trimmedString("textEn"), Color(rgb or 0xFF000000.toInt()),
        tag.trimmedString("iconUrl")?.toHttpUrlOrNull()?.toString())
}

internal data class ModelPickerPrice(val multiplier: BigDecimal?, val free: Boolean, val priority: Boolean,
    val customTag: ModelPromotionTag? = null) {
    val hasBadges: Boolean get() = free || priority || customTag != null
    val label: String? get() = multiplier?.setScale(2, RoundingMode.HALF_UP)?.toPlainString()?.let { "x$it" }
}

/** IDs are presentation keys only; opaque refs and versions still control execution. */
internal fun pickerPrice(modelId: String?, source: RemoteModelSource, records: List<PricingRecord>,
    presets: List<PricingRecord>, now: Instant = Instant.now()): ModelPickerPrice? {
    if (source != RemoteModelSource.SUBSCRIPTION || modelId.isNullOrEmpty()) return null
    val preset = modelId in setOf("yd-fast", "yd-ultra")
    val record = (if (preset) presets else records).filter { it.text("modelId") == modelId }.singleOrNull() ?: return null
    if (preset && record.text("presetId") != if (modelId == "yd-fast") "balanced" else "ultimate") return null
    val expired = record.text("limitedFreeEndAt")?.let(::pricingInstant)?.let { it <= now } ?: false
    val future = record.text("limitedFreeStartAt")?.let(::pricingInstant)?.let { it > now } ?: false
    val free = !preset && record.flag("limitedFreeActive") == true && !expired && !future
    val stale = !preset && record.flag("limitedFreeActive") == true && !free
    val rate = (if (free) BigDecimal.ZERO else if (stale) null else record.number("costMultiplier"))
        ?.takeIf { it.signum() >= 0 && (it.signum() > 0 || preset || free) }
    return ModelPickerPrice(rate, free, !preset && record.flag("subscriptionPriority") == true,
        if (preset) null else record.promotionTag())
}
private fun pricingInstant(value: String): Instant? = runCatching { Instant.parse(value) }.getOrNull()
internal fun parsePresetPrices(data: JSONArray): List<PricingRecord> = (0 until data.length())
    .map { PricingRecord(data.getJSONObject(it)) }.filter { it.text("modelId") in setOf("yd-fast", "yd-ultra") }

internal class ModelPickerPricingState(
    private val environment: EnvironmentScope,
    private val presetService: ModelPresetPricingService?,
    private val isCurrent: () -> Boolean,
    private val loadCatalog: suspend () -> PricingRecord = { ModelPricingService.load(environment) },
    private val loadPresets: suspend () -> List<PricingRecord> = { presetService?.load().orEmpty() },
) {
    private var records by mutableStateOf(emptyList<PricingRecord>())
    private var presets by mutableStateOf(emptyList<PricingRecord>())
    private var generation = 0
    fun clear() { generation++; records = emptyList(); presets = emptyList() }
    fun metadata(model: RemoteModelCatalogItem): ModelPickerPrice? =
        metadata(model.modelId, model.source)
    fun metadata(modelId: String?, source: RemoteModelSource): ModelPickerPrice? =
        if (isCurrent()) pickerPrice(modelId, source, records, presets) else null

    suspend fun refresh() = supervisorScope {
        clear()
        val revision = generation
        fun current() = revision == generation && isCurrent()
        launch {
            try {
                val result = loadCatalog()
                ensureActive()
                if (current()) records = result.records("textModels")
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { /* Prices must never block choosing or sending. */ }
        }
        launch {
            try {
                val result = loadPresets()
                ensureActive()
                if (current()) presets = result
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { /* Keep ordinary pricing independently available. */ }
        }
    }
    fun nextRefreshMillis(): Long {
        val now = Instant.now()
        return records.flatMap { listOfNotNull(it.text("limitedFreeStartAt"), it.text("limitedFreeEndAt")) }
            .mapNotNull(::pricingInstant).filter { it > now }.minOrNull()
            ?.let { java.time.Duration.between(now, it).toMillis() + 100 }?.coerceIn(100, 86_400_000)
            ?: 86_400_000
    }
}

@Composable internal fun ModelPickerPricingEffect(state: ModelPickerPricingState) {
    var refresh by remember(state) { mutableIntStateOf(0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(state, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) refresh++
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); state.clear() }
    }
    LaunchedEffect(state, refresh) {
        while (isActive) { state.refresh(); delay(state.nextRefreshMillis()) }
    }
}

@Composable internal fun ModelPickerPriceLabel(price: ModelPickerPrice, language: AppLanguage, badgesOnly: Boolean = false, priceOnly: Boolean = false) {
    val dark = isLobsterInDarkTheme()
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        if (!priceOnly && price.hasBadges) Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            if (price.free) PriceBadge(pricingText("free", language), true, dark)
            if (price.priority) PriceBadge(pricingText("priority", language), false, dark)
            price.customTag?.let { PromotionBadge(it, language, dark) }
        }
        price.label?.takeIf { !badgesOnly }?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 11.sp, maxLines = 1) }
    }
}
@Composable private fun PriceBadge(label: String, free: Boolean, dark: Boolean) {
    val base = if (free) Color(0xFFEF4444) else Color(0xFFF59E0B)
    val foreground = if (free) { if (dark) Color(0xFFF87171) else Color(0xFFDC2626) }
        else { if (dark) Color(0xFFFCD34D) else Color(0xFFB45309) }
    Row(Modifier.background(base.copy(alpha = .1f), RoundedCornerShape(50)).padding(horizontal = 6.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(if (free) R.drawable.tabler_gift else R.drawable.model_vip_diamond),
            contentDescription = null, tint = foreground, modifier = Modifier.size(if (free) 12.dp else 14.dp))
        Text(label, color = foreground, fontSize = 10.sp, lineHeight = 12.sp, maxLines = 1)
    }
}

private var promotionIconClient: ExpertAvatarHttpClient? = null

@Synchronized
private fun promotionIcons(cacheDir: java.io.File): ExpertAvatarHttpClient =
    promotionIconClient ?: ExpertAvatarHttpClient(java.io.File(cacheDir, "model-promotion-icons")).also { promotionIconClient = it }

@Composable private fun PromotionBadge(tag: ModelPromotionTag, language: AppLanguage, dark: Boolean) {
    val cacheDir = LocalContext.current.cacheDir
    val icon = key(tag.iconUrl) {
        produceState<androidx.compose.ui.graphics.ImageBitmap?>(null) {
            tag.iconUrl?.let { url ->
                value = withContext(Dispatchers.IO) {
                    try {
                        ExpertAvatarStore.decode(promotionIcons(cacheDir).get(url, 2 * 1024 * 1024, image = true))?.asImageBitmap()
                    } catch (_: java.io.IOException) { null }
                }
            }
        }.value
    }
    val english = language == AppLanguage.ENGLISH
    val iconOnly = english && tag.textEn == null && icon != null
    Row(Modifier.background(tag.color.copy(alpha = if (dark) .16f else .11f), RoundedCornerShape(50))
        .padding(horizontal = 6.dp, vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(3.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) Image(icon, if (iconOnly) tag.text else null, Modifier.size(11.dp))
        if (!iconOnly) Text(if (english) tag.textEn ?: tag.text else tag.text, color = tag.color,
            fontSize = 10.sp, lineHeight = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
