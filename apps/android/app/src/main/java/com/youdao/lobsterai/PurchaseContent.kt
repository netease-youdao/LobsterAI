package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import android.os.SystemClock
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import android.util.Log
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.foundation.border
import androidx.compose.ui.draw.shadow

@Composable
internal fun PurchaseContent(balance: String?, planName: String = "—",
    catalog: PurchasePlanLoading = HttpPurchasePlanCatalog,
    wechatCheckout: (@Composable (PurchasePlan?) -> Unit)? = null,
    currentPlanId: String? = null,
    checkoutPrices: Map<String, SubscriptionPrice>? = emptyMap(),
    onAgreement: (String, String) -> Unit) {
    var plans by remember { mutableStateOf(emptyList<PurchasePlan>()) }
    var loading by remember { mutableStateOf(true) }
    var retry by remember { mutableIntStateOf(0) }
    var silentRefresh by remember { mutableIntStateOf(0) }
    val language = L10n.languageTag
    val english = language.startsWith("en")
    val environment = AppConfiguration.capture()
    var lastHardLoadKey by remember { mutableStateOf<Triple<String, Int, EnvironmentScope>?>(null) }
    LaunchedEffect(language, retry, silentRefresh, catalog, environment) {
        val hardKey = Triple(language, retry, environment)
        val hardLoad = lastHardLoadKey != hardKey
        lastHardLoadKey = hardKey
        if (hardLoad) {
            loading = true
            plans = emptyList()
        }
        Log.d("LobsterRenderer", "Purchase catalog load started retry=$retry silent=${!hardLoad}")
        val loaded = try {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { catalog.load(language) }
        } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (error: Exception) {
            Log.w("LobsterRenderer", "Purchase catalog load failed type=${error.javaClass.simpleName}")
            if (hardLoad) emptyList() else null
        }
        if (loaded != null) {
            plans = loaded
            Log.i("LobsterRenderer", "Purchase catalog published count=${loaded.size} serverDriven=${loaded.any { it.hasMonthlyPresentation }}")
        }
        loading = false
        val currentPlans = loaded ?: return@LaunchedEffect
        if (currentPlans.isNotEmpty() && currentPlans.none { it.hasMonthlyPresentation }) {
            try {
                plans = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                    catalog.withModelDiscount(currentPlans, language, environment)
                }
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (error: Exception) {
                Log.w("LobsterRenderer", "Model discount display unavailable type=${error.javaClass.simpleName}")
            }
        }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val serverDriven = plans.any { it.hasMonthlyPresentation }
    // Revalidate server-driven presentation when returning to foreground.
    DisposableEffect(lifecycle, environment, catalog) {
        var sawPause = false
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) sawPause = true
            else if (event == Lifecycle.Event.ON_RESUME && sawPause) {
                sawPause = false
                silentRefresh++
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    // Revalidate server-driven presentation right when the advertised rule changes while open.
    LaunchedEffect(plans, language, environment, serverDriven) {
        if (!serverDriven) return@LaunchedEffect
        val earliest = plans.mapNotNull { it.monthlyPresentation?.nextChangeAtEpochMs }.minOrNull() ?: return@LaunchedEffect
        val remaining = earliest - System.currentTimeMillis()
        val delayMs = if (remaining <= 0L) 5_000L else (remaining + 25L).coerceAtMost(2_147_000_000L)
        delay(delayMs)
        silentRefresh++
    }
    var campaign by remember(environment, catalog, language) { mutableStateOf<SubscriptionBonusCampaign?>(null) }
    LaunchedEffect(lifecycle, environment, catalog, language, retry, serverDriven) {
        if (serverDriven) {
            campaign = null
            return@LaunchedEffect
        }
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            try {
                while (true) {
                    campaign = try {
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                            catalog.loadCampaign(language, environment)
                        }
                    } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
                    catch (error: Exception) {
                        Log.w("LobsterRenderer", "Subscription campaign unavailable type=${error.javaClass.simpleName}")
                        null
                    }
                    delay(30_000)
                }
            } finally {
                campaign = null
            }
        }
    }
    LaunchedEffect(campaign) {
        val current = campaign ?: return@LaunchedEffect
        delay(current.endsAtElapsedMs - SystemClock.elapsedRealtime())
        if (campaign == current) campaign = null
    }
    var selectedTier by remember(environment) { mutableStateOf<String?>(null) }
    val choices = remember(environment) { androidx.compose.runtime.mutableStateMapOf<String, String>() }
    val tiers = remember(plans, campaign, language, serverDriven, checkoutPrices) {
        if (checkoutPrices == null) return@remember emptyList<PurchasePlanTier>()
        val active = if (serverDriven) null else campaign
        purchasePlanTiers(plans.map { plan ->
            val priced = checkoutPrices[plan.id]?.applyTo(plan) ?: plan
            active?.applyTo(priced, language) ?: priced
        })
    }
    val planIndex = tiers.indexOfFirst { it.key == selectedTier }.takeIf { it >= 0 }
        ?: tiers.indexOfFirst { tier -> tier.options.any { it.checkoutPrice?.trialUpgradeSamePlan == true } }.takeIf { it >= 0 }
        ?: tiers.indexOfFirst { it.key == "advanced" }.coerceAtLeast(0)
    val cardPlans = tiers.map { it.selected(choices[it.key], currentPlanId) }
    var agreed by remember { mutableStateOf(false) }
    val dark = isSystemInDarkTheme()
    val accent = purchaseAccent()
    val ink = drawerPalette().primary
    val muted = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val background = profileCanvas()
    val cardColor = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val border = drawerPalette().separator
    val disabledFill = primaryActionDisabledSurface()
    val selected = if (dark) Color(0xFF1C202E) else Color.White
    val plan = cardPlans.getOrNull(planIndex)

    DisposableEffect(Unit) {
        Log.d("LobsterRenderer", "Purchase screen appeared subscription_only=true")
        onDispose { Log.d("LobsterRenderer", "Purchase screen disappeared") }
    }
    val largeText = LocalDensity.current.fontScale > 1.3f
    val checkout: @Composable () -> Unit = {
        Column(Modifier.fillMaxWidth().background(cardColor)
            .drawWithCache {
                val shadowHeight = 8.dp.toPx()
                val shadow = Brush.verticalGradient(
                    listOf(Color.Transparent, Color.Black.copy(alpha = if (dark) 0.18f else 0.06f)),
                    startY = -shadowHeight, endY = 0f)
                onDrawWithContent {
                    drawContent()
                    drawRect(shadow, topLeft = Offset(0f, -shadowHeight), size = Size(size.width, shadowHeight))
                    drawRect(if (dark) Color.White.copy(alpha = 0.06f) else Color.Black.copy(alpha = 0.04f),
                        size = Size(size.width, 0.5.dp.toPx()))
                }
            }
            .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 4.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (largeText) {
                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(plan?.name ?: "—",
                        color = ink,
                        style = LobsterTypography.Emphasis)
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(plan?.displayPrice ?: "—",
                            color = ink,
                            style = LobsterTypography.PageTitle)
                        Text(if (plan == null) "" else if (L10n.languageTag.startsWith("en")) " / month" else " / 月",
                            color = muted,
                            style = LobsterTypography.Caption)
                    }
                }
            } else {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.Bottom) {
                    Text(plan?.name ?: "—",
                        color = ink,
                        style = LobsterTypography.Emphasis)
                    Row(verticalAlignment = Alignment.Bottom) {
                        Text(plan?.displayPrice ?: "—",
                            color = ink,
                            style = LobsterTypography.PageTitle)
                        Text(if (plan == null) "" else if (L10n.languageTag.startsWith("en")) " / month" else " / 月",
                            color = muted,
                            style = LobsterTypography.Caption)
                    }
                }
            }
            if (wechatCheckout != null) wechatCheckout(plan) else {
                Box(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .background(disabledFill, RoundedCornerShape(13.dp))
                    .clickable(enabled = false) {},
                    contentAlignment = Alignment.Center) {
                    Text(L10n.source("订阅套餐"),
                        color = muted,
                        style = LobsterTypography.CardTitle)
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(48.dp)
                        .semantics { contentDescription = L10n.source("已阅读并同意") }
                        .clickable {
                            agreed = !agreed
                            Log.d("LobsterRenderer", "Purchase agreement changed accepted=$agreed")
                        },
                        contentAlignment = Alignment.Center) {
                        PurchaseAgreementMark(agreed)
                    }
                    Text(buildAnnotatedString {
                        withStyle(SpanStyle(color = muted)) { append(L10n.source("已阅读并同意") + " ") }
                        listOf("《订阅服务条款》" to HttpPurchasePlanCatalog.agreementUrl,
                            "《会员自动续费规则》" to HttpPurchasePlanCatalog.renewalUrl)
                            .forEachIndexed { index, (title, url) ->
                                if (index > 0) withStyle(SpanStyle(color = muted)) {
                                    append(if (L10n.source(title) == title) "和" else " and ")
                                }
                                withLink(LinkAnnotation.Url(url,
                                    styles = TextLinkStyles(style = LobsterTypography.Emphasis.toSpanStyle().copy(color = ink, textDecoration = TextDecoration.Underline)),
                                    linkInteractionListener = { onAgreement(title, url) })) {
                                    append(L10n.source(title))
                                }
                            }
                    },
                        modifier = Modifier.weight(1f),
                        style = LobsterTypography.Caption)
                }
            }
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize().background(background)) {
        val inlineCheckout = largeText || maxHeight < 500.dp
        val pageScroll = rememberScrollState()
        Column(if (inlineCheckout) Modifier.fillMaxSize().verticalScroll(pageScroll) else Modifier.fillMaxSize()) {
            Column((if (inlineCheckout) Modifier else Modifier.weight(1f).verticalScroll(pageScroll)).navigationContentInset().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(24.dp)) {
                Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    Column(Modifier.padding(horizontal = 2.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Text(L10n.source("选择适合你的套餐"), color = ink,
                            style = LobsterTypography.PageTitle.copy(fontSize = 22.sp, fontWeight = FontWeight.Bold))
                        val subtitle = plan?.checkoutPrice?.discount?.renewalNote
                            ?: plan?.monthlyPresentation?.subscriptionText ?: L10n.source("每月自动续订，可随时取消。")
                        Text(subtitle, color = muted, style = LobsterTypography.SecondaryBody)
                    }
                    if (loading || checkoutPrices == null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            repeat(3) { Spacer(Modifier.weight(1f).height(122.dp).profileCard(16)) }
                        }
                        Spacer(Modifier.fillMaxWidth().height(220.dp).profileCard())
                    } else if (plan == null) {
                        val retryButton: @Composable () -> Unit = {
                            TextButton(onClick = { retry++ }) {
                                ProfileSymbol(R.drawable.profile_retry, 13.dp, ink)
                                Spacer(Modifier.width(6.dp))
                                Text(L10n.source("重试"), color = ink, style = LobsterTypography.Emphasis)
                            }
                        }
                        val errorMessage: @Composable (Modifier) -> Unit = { modifier ->
                            Text(L10n.source("暂时无法加载订阅套餐，请重试。"), modifier, color = ink, style = LobsterTypography.SecondaryBody)
                        }
                        val errorCard = Modifier.fillMaxWidth().profileCard(16).padding(horizontal = 16.dp, vertical = 10.dp)
                        if (largeText) Column(errorCard, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            errorMessage(Modifier.fillMaxWidth())
                            retryButton()
                        } else Row(errorCard, verticalAlignment = Alignment.CenterVertically) {
                            errorMessage(Modifier.weight(1f))
                            retryButton()
                        }
                    }
                    if (plan != null) {
                        SubscriptionPlanSelector(cardPlans, planIndex, currentPlanId, accent, ink, muted, cardColor, selected, border) { index ->
                            AppAnalytics.record(RLogAction.PURCHASE, "operation" to "select_plan", "plan_id" to cardPlans[index].id)
                            selectedTier = tiers[index].key
                            Log.d("LobsterRenderer", "Purchase subscription selected index=$index")
                        }
                        Card(Modifier.fillMaxWidth(), shape = RoundedCornerShape(18.dp),
                            border = BorderStroke(.5.dp, if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder),
                            colors = CardDefaults.cardColors(containerColor = cardColor)) {
                            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically) {
                                        Text(plan.name, color = ink, style = LobsterTypography.CardTitle.copy(fontSize = 15.sp))
                                        val validity = if (plan.hasMonthlyPresentation) plan.monthlyPresentation?.compactValidityText
                                        else if (english) "Valid for 1 month" else "有效期1个月"
                                        if (!validity.isNullOrBlank()) {
                                            PurchaseBadge(validity, highlighted = false)
                                        }
                                        Spacer(Modifier.weight(1f))
                                        plan.bonusBadge?.let { PurchaseBadge(it, highlighted = true) }
                                    }
                                    val tier = tiers[planIndex]
                                    SubscriptionCreditsRow(tier, plan, english, ink, border) { option ->
                                        choices[tier.key] = option.id
                                        AppAnalytics.record(RLogAction.PURCHASE, "operation" to "select_plan", "plan_id" to option.id)
                                    }
                                    if (plan.hasMonthlyPresentation) {
                                        plan.monthlyPresentation?.bonusCreditsText?.let { bonusText ->
                                            Text(bonusText, color = muted, style = LobsterTypography.SecondaryBody)
                                        }
                                        plan.monthlyPresentation?.checkInText?.let { checkIn ->
                                            Text(checkIn, color = muted, style = LobsterTypography.SecondaryBody)
                                        }
                                    } else {
                                        plan.bonus?.let { bonus ->
                                            val text = when {
                                                plan.firstMonthBonus -> if (english) "$bonus bonus credits in the first benefit month" else "首个权益月加赠 ${bonus} 积分"
                                                english -> "Bonus $bonus credits"
                                                else -> "加赠${bonus}积分"
                                            }
                                            Text(text, color = muted, style = LobsterTypography.SecondaryBody)
                                        }
                                        val checkIn = if (english) "Check in for 3,000 credits per month" else "签到得3,000积分每月"
                                        Text(checkIn, color = muted, style = LobsterTypography.SecondaryBody)
                                    }
                                }
                                if (plan.benefits.isNotEmpty()) {
                                    androidx.compose.material3.HorizontalDivider(color = border, thickness = .5.dp)
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        plan.benefits.forEach { benefit ->
                                            SubscriptionFeatureRow(benefit.text, benefit.tooltip, ink, muted, cardColor, dark)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }

            checkout()
        }
    }

}

/** Paint only the system navigation area; content retains its existing safe insets. */
@Composable
internal fun PurchaseNavigationBarBackground(modifier: Modifier = Modifier) {
    Box(modifier.windowInsetsBottomHeight(WindowInsets.navigationBars)
        .background(if (isSystemInDarkTheme()) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface))
}

@Composable
private fun SubscriptionCreditsRow(tier: PurchasePlanTier, plan: PurchasePlan, english: Boolean,
    ink: Color, border: Color, onSelect: (PurchasePlan) -> Unit) {
    fun label(option: PurchasePlan) = option.monthlyPresentation?.mainCreditsText
        ?: if (english) "${option.points} credits monthly" else "${option.points}积分每月"
    if (tier.options.size == 1) {
        Text(label(plan), color = ink, style = LobsterTypography.SectionTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.Bold))
        return
    }
    var expanded by remember(tier.key) { mutableStateOf(false) }
    Box {
        Row(Modifier.fillMaxWidth().border(1.dp, border, RoundedCornerShape(12.dp))
            .semantics { contentDescription = if (english) "Choose monthly credits" else "选择每月积分" }
            .clickable(onClickLabel = if (english) "Choose monthly credits" else "选择每月积分") { expanded = true }
            .heightIn(min = 48.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Text(label(plan), color = ink, style = LobsterTypography.SectionTitle.copy(fontSize = 20.sp, fontWeight = FontWeight.Bold)) }
            LobsterIcon(LobsterIconName.ChevronDown, 16.dp, tint = ink)
        }
        LobsterActionMenu(expanded, { expanded = false }) {
            tier.options.forEachIndexed { index, option ->
                if (index > 0) LobsterActionMenuDivider()
                ProfilePickerMenuRow("${label(option)} · ${option.displayPrice}", option.id == plan.id) {
                    expanded = false
                    onSelect(option)
                }
            }
        }
    }
}

@Composable
private fun SubscriptionFeatureRow(text: String, tooltip: String?, ink: Color, muted: Color, card: Color, dark: Boolean) {
    var showTip by remember(text, tooltip) { mutableStateOf(false) }
    val density = LocalDensity.current
    val baselineOffset = with(density) { 4.dp.roundToPx() }
    val screen = LocalConfiguration.current
    var arrowY by remember { mutableIntStateOf(0) }
    val tipPosition = remember(density) {
        object : PopupPositionProvider {
            override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize,
                layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                val gap = with(density) { 12.dp.roundToPx() }
                val x = anchorBounds.center.x - gap - popupContentSize.width
                val y = (anchorBounds.center.y - popupContentSize.height / 2)
                    .coerceIn(gap, (windowSize.height - popupContentSize.height - gap).coerceAtLeast(gap))
                arrowY = anchorBounds.center.y - y
                return IntOffset(x.coerceAtLeast(gap), y)
            }
        }
    }
    Row(Modifier.fillMaxWidth().heightIn(min = 34.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.fillMaxWidth()) {
            Box(Modifier.size(16.dp).alignBy { it.measuredHeight / 2 + baselineOffset }, contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.Check, 13.dp, tint = ink.copy(alpha = .82f))
            }
            Spacer(Modifier.width(10.dp))
            Text(text,
                modifier = Modifier.weight(1f, fill = false).alignByBaseline(),
                color = ink,
                style = LobsterTypography.SecondaryBody.copy(fontSize = 14.5.sp))
            tooltip?.takeIf(String::isNotBlank)?.let { detail ->
                Spacer(Modifier.width(2.dp))
                Box(Modifier.size(36.dp, 32.dp).alignBy { it.measuredHeight / 2 + baselineOffset }
                    .semantics { contentDescription = if (L10n.languageTag.startsWith("en"))
                        "View details: $text" else "查看说明：$text" }
                    .clickable {
                        showTip = !showTip
                        Log.d("LobsterRenderer", "Purchase benefit tip toggled visible=$showTip")
                    }, contentAlignment = Alignment.Center) {
                    ProfileSymbol(R.drawable.profile_about_circle, 14.dp,
                        if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText)
                    if (showTip) Popup(popupPositionProvider = tipPosition, onDismissRequest = { showTip = false },
                        properties = PopupProperties(focusable = true, dismissOnClickOutside = true, dismissOnBackPress = true)) {
                        val shape = HomePanelShape(24.dp)
                        val tipWidth = (screen.screenWidthDp - 88).coerceIn(120, 280).dp
                        Column(Modifier.width(tipWidth + 10.dp).heightIn(max = screen.screenHeightDp.dp * .65f)
                            .drawWithCache {
                                val arrow = 10.dp.toPx()
                                val inset = minOf(32.dp.toPx(), size.height / 2)
                                val center = arrowY.toFloat().coerceIn(inset, size.height - inset)
                                val pointer = Path().apply {
                                    moveTo(size.width - arrow - 1, center - arrow)
                                    lineTo(size.width, center)
                                    lineTo(size.width - arrow - 1, center + arrow)
                                    close()
                                }
                                onDrawWithContent {
                                    drawContent()
                                    drawPath(pointer, card)
                                }
                            }
                            .padding(end = 10.dp)
                            .shadow(8.dp, shape).background(card, shape)
                            .homePanelBorder(shape, .5.dp, MaterialTheme.colorScheme.outline)
                            .verticalScroll(rememberScrollState()).padding(18.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(text, color = ink, style = LobsterTypography.Emphasis)
                            Text(detail, color = muted, style = LobsterTypography.SecondaryBody)
                        }
                    }
                }
            }
        }
    }
}

/** Compact plan selection keeps the selected benefits above the checkout bar. */
@Composable
private fun SubscriptionPlanSelector(items: List<PurchasePlan>, selectedIndex: Int, currentPlanId: String?, accent: Color, ink: Color, muted: Color,
    cardColor: Color, selectedFill: Color, border: Color, onSelect: (Int) -> Unit) {
    val density = LocalDensity.current
    val scale = density.fontScale.coerceAtLeast(1f)
    val listState = rememberLazyListState()
    val english = L10n.languageTag.startsWith("en")
    fun creditSummary(item: PurchasePlan) = item.monthlyPresentation?.mainCreditsText
        ?: if (english) "${item.points} credits monthly" else "${item.points}积分每月"
    val summaryStyle = LobsterTypography.Caption.copy(fontSize = 11.5.sp, lineHeight = 15.sp)
    val measurer = rememberTextMeasurer()
    val period = if (english) "/month" else "/月"
    val widestSummary = items.maxOfOrNull { item ->
        val credits = measurer.measure(creditSummary(item), summaryStyle.copy(fontWeight = FontWeight.Medium), maxLines = 1).size.width
        val employee = item.checkoutPrice?.discount?.let {
            val price = measurer.measure(item.displayPrice, LobsterTypography.SectionTitle.copy(fontSize = 23.sp,
                fontWeight = FontWeight.Bold), maxLines = 1).size.width
            val details = measurer.measure("$period${it.label}${subscriptionMoney(it.originalFen)}$period",
                summaryStyle, maxLines = 1).size.width
            price + details + with(density) { 25.dp.roundToPx() }
        } ?: 0
        maxOf(credits, employee)
    } ?: 0
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val visibleCount = items.size.coerceAtLeast(1)
        val fittedWidth = (maxWidth - 10.dp * (visibleCount - 1)) / visibleCount
        val minimumWidth = (132 * scale).dp
        val itemWidth = maxOf(minimumWidth, fittedWidth, with(density) { widestSummary.toDp() } + 27.dp)
        val itemHeight = (122 * scale).dp
        LaunchedEffect(selectedIndex, itemWidth, maxWidth) {
            // Wait for measurement so the initial selection doesn't hide earlier plans.
            withFrameNanos { }
            val centeredOffset = with(density) { -((maxWidth - itemWidth) / 2).roundToPx() }
            listState.scrollToItem(selectedIndex, centeredOffset)
        }
        LazyRow(state = listState, modifier = Modifier.fillMaxWidth().height(itemHeight + 4.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(vertical = 2.dp)) {
            itemsIndexed(items, key = { _, item -> item.tierKey }) { index, item ->
                val chosen = index == selectedIndex
                var priceScale by remember(item.displayPrice, L10n.languageTag, itemWidth) { mutableStateOf(1f) }
                Card(onClick = { onSelect(index) },
                    modifier = Modifier.width(itemWidth).height(itemHeight).semantics {
                        selected = chosen
                        contentDescription = item.name
                    },
                    shape = RoundedCornerShape(16.dp),
                    colors = CardDefaults.cardColors(containerColor = if (chosen) selectedFill else cardColor),
                    border = BorderStroke(if (chosen) 1.5.dp else 0.75.dp, if (chosen) accent else border)) {
                    Column(Modifier.fillMaxSize().padding(horizontal = 13.dp, vertical = 12.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            if (chosen) LobsterIcon(LobsterIconName.CheckCircleFilled, 18.dp, tint = ink)
                            else Spacer(Modifier.size(18.dp).border(1.dp, drawerPalette().tertiary.copy(alpha = .55f), CircleShape))
                            val badge = if (item.id == currentPlanId) L10n.source("当前套餐") else item.tag
                            if (!badge.isNullOrBlank()) PurchaseBadge(badge, highlighted = item.id != currentPlanId)
                        }
                        Spacer(Modifier.weight(1f))
                        Text(item.name,
                            color = if (chosen) accent else ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            style = LobsterTypography.CardTitle.copy(fontSize = 13.5.sp, lineHeight = 17.sp, fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Medium))
                        Spacer(Modifier.height(3.dp))
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                            val discount = item.checkoutPrice?.discount
                            Text(buildAnnotatedString {
                                withStyle(LobsterTypography.SectionTitle.toSpanStyle().copy(fontSize = (23 * priceScale).sp, fontWeight = FontWeight.Bold, color = if (chosen) accent else ink)) { append(item.displayPrice) }
                                withStyle(LobsterTypography.Caption.toSpanStyle().copy(fontSize = (11.5f * priceScale).sp, color = muted)) {
                                    append(if (discount != null) period else if (english) " / month" else " / 月")
                                }
                            }, modifier = Modifier.weight(1f, fill = false),
                                maxLines = 1,
                                overflow = TextOverflow.Clip,
                                onTextLayout = { result ->
                                    if (result.hasVisualOverflow && priceScale > 0.72f) priceScale = (priceScale - 0.05f).coerceAtLeast(0.72f)
                                },
                                style = LobsterTypography.SectionTitle.copy(lineHeight = 27.sp))
                            if (discount != null) {
                                PurchaseBadge(discount.label, highlighted = true)
                                Text(subscriptionMoney(discount.originalFen) + period, color = muted, textDecoration = TextDecoration.LineThrough,
                                    style = summaryStyle, maxLines = 1)
                            }
                        }
                        Spacer(Modifier.height(4.dp))
                        Text(creditSummary(item), maxLines = 1, color = if (chosen) ink.copy(alpha = .75f) else muted,
                            style = summaryStyle.copy(fontWeight = if (chosen) FontWeight.Medium else FontWeight.Normal))
                    }
                }
            }
        }
    }
}

@Composable
internal fun purchaseBadgeText() = if (isSystemInDarkTheme()) Color(0xFF409CFF) else Color(0xFF0066D6)

@Composable
private fun PurchaseBadge(label: String, highlighted: Boolean) {
    val dark = isSystemInDarkTheme()
    val ink = if (highlighted) purchaseBadgeText() else if (dark) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText
    val fill = if (highlighted) ink.copy(alpha = .12f) else if (dark) Color(0xFF232736) else Color(0xFFF1F2F7)
    BoxWithConstraints(Modifier.background(fill, CircleShape).padding(horizontal = 6.5.dp, vertical = 2.5.dp)) {
        val measurer = androidx.compose.ui.text.rememberTextMeasurer()
        val badgeStyle = LobsterTypography.Caption.copy(fontSize = 10.sp, fontWeight = FontWeight.SemiBold)
        val idealWidth = measurer.measure(label, badgeStyle, maxLines = 1).size.width.coerceAtLeast(1)
        val scale = (constraints.maxWidth.toFloat() / idealWidth).coerceIn(.8f, 1f)
        Text(label, color = ink, maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = badgeStyle.copy(fontSize = (10 * scale).sp))
    }
}

@Composable
internal fun purchaseAccent() = if (isSystemInDarkTheme()) Color(0xFFEEF0F6) else Color(0xFF111318)

@Composable
internal fun PurchaseAgreementMark(selected: Boolean) {
    if (selected) LobsterIcon(LobsterIconName.CheckCircleFilled, 19.dp, tint = purchaseAccent())
    else {
        Box(Modifier.size(18.dp).border(1.25.dp, drawerPalette().tertiary, CircleShape))
    }
}
