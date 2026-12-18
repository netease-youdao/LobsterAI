package com.youdao.lobsterai

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException

/** Semantic colors mirror the iOS pricing page, including its raised dark tab selection. */
internal class PricingPalette(private val dark: Boolean) {
    private fun color(light: Long, night: Long) = Color(if (dark) night else light)
    val surface = color(0xFFF7F8FC, 0xFF202126)
    val card = color(0xFFFFFFFF, 0xFF292A30)
    val primary = color(0xFF30323A, 0xFFD7D9E0)
    val secondary = color(0xFF626570, 0xFFACAEB8)
    val border = color(0xFFE8EAF0, 0xFF3A3B43)
    val track = color(0xFFEEEFF5, 0xFF1B1C22)
    val selected = color(0xFFFFFFFF, 0xFF4A4C58)
    val selectedText = color(0xFF30323A, 0xFFE6E7EB)
    val current = color(0xFFB94A2A, 0xFFFFB399)
    val currentSurface = color(0xFFFFF0EA, 0xFF462C25)
    val warning = color(0xFF965006, 0xFFF5BE79)
    val warningSurface = color(0xFFFFF1D2, 0xFF493A22)
    val capability = color(0xFF256B5F, 0xFF96D8C7)
    val capabilitySurface = color(0xFFE1F2EF, 0xFF243C36)
    val priority = color(0xFF4547D6, 0xFFB3B5FF)
    val prioritySurface = color(0xFFF5F4FF, 0xFF3C3B48)
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun ModelPricingScreen(language: AppLanguage, environment: EnvironmentScope, modifier: Modifier = Modifier,
    loadCatalog: suspend (EnvironmentScope) -> PricingRecord = ModelPricingService::load,
    navigation: @Composable () -> Unit = {}) {
    val colors = PricingPalette(isSystemInDarkTheme())
    val format = remember(language) { PricingFormat(language) }
    var category by rememberSaveable { mutableIntStateOf(0) }
    var revision by remember { mutableIntStateOf(0) }
    var catalog by remember(environment) { mutableStateOf<PricingRecord?>(null) }
    var loading by remember(environment) { mutableStateOf(true) }
    var failed by remember(environment) { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        // Registering on an already resumed Activity immediately replays ON_RESUME.
        // Initial loading belongs to LaunchedEffect; only refresh after a real pause/resume.
        var wasPaused = false
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_PAUSE -> wasPaused = true
                Lifecycle.Event.ON_RESUME -> if (wasPaused) { wasPaused = false; revision++ }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(environment, revision) {
        catalog = null; loading = true; failed = false
        try {
            val result = loadCatalog(environment)
            environment.requireCurrent()
            catalog = result
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { if (AppConfiguration.capture() === environment) failed = true }
        finally { loading = false }
    }
    NavigationGlassScaffold(modifier = modifier, containerColor = colors.surface, topBar = {
        Column {
            navigation()

                    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)
                        .clip(RoundedCornerShape(12.dp)).background(colors.track).padding(horizontal = 4.dp).selectableGroup(),
                        horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        listOf("text", "image", "video").forEachIndexed { index, name ->
                            Box(Modifier.weight(1f).heightIn(min = 48.dp).selectable(category == index, role = Role.Tab,
                                onClick = { if (category != index) AppAnalytics.record(RLogAction.PRICING, "operation" to "change_category", "category" to name); category = index }), contentAlignment = Alignment.Center) {
                                Box(Modifier.fillMaxWidth().heightIn(min = 36.dp).clip(RoundedCornerShape(8.dp))
                                    .background(if (category == index) colors.selected else Color.Transparent)
                                    .border(0.5.dp, if (category == index) colors.border else Color.Transparent, RoundedCornerShape(8.dp))
                                    .padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                                    Text(format.text(name), fontSize = 14.sp, lineHeight = 20.sp, color = if (category == index) colors.selectedText else colors.secondary,
                                        fontWeight = if (category == index) FontWeight.Medium else FontWeight.Normal)
                                }
                            }
                        }
                    }
        }
    }) { padding ->
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        // Recreate the viewport, not the loader, when changing between long and short categories.
        key(category) {
            LazyColumn(Modifier.widthIn(max = 760.dp).fillMaxSize(), state = rememberLazyListState(),
                verticalArrangement = Arrangement.spacedBy(12.dp), contentPadding = PaddingValues(top = padding.calculateTopPadding(), bottom = padding.calculateBottomPadding() + 20.dp)) {
                item("headline") {
                    Column(Modifier.padding(start = 20.dp, end = 20.dp, top = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(format.text("headline"), color = colors.primary, fontSize = 20.sp, lineHeight = 28.sp, fontWeight = FontWeight.SemiBold)
                        Text(format.text("subtitle"), color = colors.secondary, fontSize = 14.sp, lineHeight = 20.sp)
                    }
                }
                catalog?.number("creditsPerYuan")?.let { rate -> item("conversion") {
                    Text(format.text("conversion", format.number(rate)), color = colors.secondary, fontSize = 12.sp, lineHeight = 16.sp, modifier = Modifier.padding(horizontal = 20.dp))
                } }
                when {
                    loading -> item { Box(Modifier.fillMaxWidth().padding(30.dp), contentAlignment = Alignment.Center) { LobsterActivityIndicator() } }
                    failed -> item {
                        Column(Modifier.padding(horizontal = 20.dp)) {
                            Text(format.text("load_failed"), color = colors.primary, fontSize = 14.sp, lineHeight = 20.sp)
                            TextButton(onClick = { AppAnalytics.record(RLogAction.PRICING, "operation" to "retry"); revision++ }) { Text(format.text("reload"), color = colors.primary) }
                        }
                    }
                    else -> {
                        val models = catalog?.records(listOf("textModels", "imageModels", "videoModels")[category]).orEmpty()
                        if (models.isEmpty()) item { Text(format.text("empty"), color = colors.secondary, modifier = Modifier.padding(20.dp)) }
                        itemsIndexed(models, key = { index, model -> "${model.text("modelId")}:$index" }) { _, model ->
                            ModelPricingCard(model, category == 0, format, colors, Modifier.padding(horizontal = 20.dp))
                        }
                    }
                }
            }
        }
    }
    }
}

@Composable
private fun ModelPricingCard(model: PricingRecord, isText: Boolean, format: PricingFormat, colors: PricingPalette, modifier: Modifier) {
    val tiers = model.records("pricingTiers")
    val schedule = model.record("timeBasedPricing")
    val badges = buildList {
        if (model.flag("subscriptionPriority") == true) add("priority")
        if (model.flag("limitedFreeActive") == true) add("free")
        if (schedule != null) add("timed")
        if (isText && tiers.size > 1) add("tiered")
        if (model.flag("supportsImage") == true) add("vision")
        if (model.flag("supportsThinking") == true) add("thinking")
    }
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(colors.card)
        .border(0.5.dp, colors.border, RoundedCornerShape(16.dp)).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)).background(Color.White), contentAlignment = Alignment.Center) {
                val logo = when (model.brand) {
                    "deepseek" -> R.drawable.pricing_deepseek
                    "happyhorse" -> R.drawable.pricing_happyhorse
                    "minimax" -> R.drawable.pricing_minimax
                    "kimi" -> R.drawable.pricing_kimi
                    "zhipu" -> R.drawable.pricing_zhipu
                    "volcengine" -> R.drawable.pricing_volcengine
                    "qwen" -> R.drawable.pricing_qwen
                    else -> null
                }
                if (logo != null) Image(painterResource(logo), contentDescription = null, modifier = Modifier.size(24.dp))
                else LobsterIcon(LobsterIconName.Cpu, 24.dp, tint = Color(0xFF30323A))
            }
            Text(model.text("modelName").orEmpty(), color = colors.primary, fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium)
        }
        if (badges.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            badges.forEach { tag ->
                val capability = tag in listOf("vision", "thinking")
                Text(format.text(tag), fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
                    color = if (capability) colors.capability else if (tag == "priority") colors.priority else colors.warning,
                    modifier = Modifier.clip(RoundedCornerShape(6.dp))
                        .background(if (capability) colors.capabilitySurface else if (tag == "priority") colors.prioritySurface else colors.warningSurface)
                        .padding(horizontal = 8.dp, vertical = 5.dp))
            }
        }
        model.description?.let { Text(it, fontSize = 14.sp, lineHeight = 20.sp, color = colors.secondary) }
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(colors.surface).padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (isText) {
                Text(format.text("token_unit"), color = colors.secondary, fontSize = 12.sp, lineHeight = 16.sp)
                if (schedule != null) {
                    listOf("offPeak" to "offpeak", "peak" to "peak").filter { schedule.record(it.first) != null }.forEachIndexed { index, (field, label) ->
                        if (index > 0) PricingDivider(colors)
                        val current = schedule.text("currentPeriod") == field
                        Text(format.text(label) + if (current) " · " + format.text("current") else "", fontSize = 12.sp, lineHeight = 16.sp,
                            color = if (current) colors.current else colors.secondary,
                            modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(if (current) colors.currentSurface else Color.Transparent)
                                .padding(horizontal = if (current) 6.dp else 0.dp, vertical = 3.dp))
                        PricingRates(schedule.record(field)!!, null, format, colors)
                    }
                } else if (tiers.isNotEmpty()) tiers.forEachIndexed { index, tier ->
                    if (index > 0) PricingDivider(colors)
                    Text(format.range(tier), fontSize = 12.sp, lineHeight = 16.sp, color = colors.primary)
                    PricingRates(tier, model, format, colors)
                } else PricingRates(model, null, format, colors)
            } else if (tiers.isNotEmpty()) tiers.forEachIndexed { index, tier ->
                if (index > 0) PricingDivider(colors)
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(format.mediaLabel(tier), fontSize = 12.sp, lineHeight = 16.sp, color = colors.secondary)
                    PricingAmount(format.amount(tier.number("credits") ?: model.number("unitCredits"), tier.text("unitLabel") ?: model.text("unitLabel")), colors)
                }
            } else PricingAmount(format.amount(model.number("unitCredits"), model.text("unitLabel")), colors)
        }
    }
}
@Composable private fun PricingDivider(colors: PricingPalette) {
    HorizontalDivider(Modifier.padding(vertical = 4.dp), thickness = 0.5.dp, color = colors.border)
}
@Composable private fun PricingAmount(text: String, colors: PricingPalette) {
    Text(text, color = colors.primary, fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.Medium, style = TextStyle(fontFeatureSettings = "tnum"))
}
@Composable private fun PricingRates(rates: PricingRecord, fallback: PricingRecord?, format: PricingFormat, colors: PricingPalette) {
    val entries = listOf("input" to "inputCredits", "output" to "outputCredits", "cache" to "cacheInputCredits")
    if (LocalDensity.current.fontScale >= 1.5f) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            entries.forEach { (label, key) -> Text(format.text(label) + ": " + format.number(rates.number(key) ?: fallback?.number(key)), color = colors.primary, fontSize = 14.sp, lineHeight = 20.sp) }
        }
    } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        entries.forEach { (label, key) -> Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(format.text(label), color = colors.secondary, fontSize = 12.sp, lineHeight = 16.sp)
            PricingAmount(format.number(rates.number(key) ?: fallback?.number(key)), colors)
        } }
    }
}
