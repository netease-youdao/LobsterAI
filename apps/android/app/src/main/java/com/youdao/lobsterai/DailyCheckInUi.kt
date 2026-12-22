package com.youdao.lobsterai

import androidx.compose.animation.*
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.Canvas
import androidx.compose.ui.geometry.Offset
import kotlin.math.cos
import kotlin.math.sin
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.PlatformTextStyle
import kotlinx.coroutines.CoroutineScope
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun DailyCheckInAccountRow(name: String, subtitle: String?,
    state: DailyCheckInState?, isActive: Boolean, language: AppLanguage,
    onAccount: () -> Unit, onLogin: () -> Unit, onBalanceChanged: () -> Unit,
    avatarUrl: String? = null, signedIn: Boolean = state != null, ownsState: Boolean = true, claimScope: CoroutineScope? = null, onSettings: () -> Unit = onAccount) {
    val localScope = rememberCoroutineScope()
    val scope = claimScope ?: localScope
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val currentActive by rememberUpdatedState(isActive)
    val login by rememberUpdatedState(onLogin)
    val balanceChanged by rememberUpdatedState(onBalanceChanged)
    DisposableEffect(state, ownsState) { onDispose { if (ownsState) state?.invalidate() } }
    LaunchedEffect(state, isActive) {
        if (!isActive) return@LaunchedEffect
        if (state != null) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) { state.refresh(); delay(60_000) }
        }
    }
    val claimed = state?.context?.claimed == true
    val busy = state?.loading == true || state?.claiming == true
    val show = state != null && !claimed && (state.claiming || state.context?.claimable == true || state.needsLogin)
    Box {
        DrawerAccountRow(name, subtitle, signedIn = signedIn, avatarUrl = avatarUrl,
            onSettings = onSettings, settingsLabel = storageText("设置", "Settings", language), trailing = if (show) ({
            val label = checkInText(if (state?.claiming == true) "claiming" else if (claimed) "claimed" else "title", language)
            IconButton(onClick = {
                when {
                    state == null || state.needsLogin -> { AppAnalytics.record(RLogAction.CHECK_IN, "operation" to "login", "entry" to "drawer"); login() }
                    claimed -> state.showAlreadyClaimed()
                    state.context?.claimable == true -> scope.launch {
                        when (state.claim("drawer")) {
                            CheckInOutcome.BALANCE_CHANGED -> balanceChanged()
                            CheckInOutcome.LOGIN -> if (currentActive) { AppAnalytics.record(RLogAction.CHECK_IN, "operation" to "login", "entry" to "drawer"); login() }
                            CheckInOutcome.NONE -> Unit
                        }
                    }
                    else -> { state.showLoadFailure(); scope.launch { state.refresh() } }
                }
            }, enabled = state?.claiming != true && (claimed || (!busy && (state == null || state.needsLogin || state.context == null || state.context?.claimable == true))),
                modifier = Modifier.size(48.dp).semantics { contentDescription = label }) {
                Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                    if (state?.claiming == true) LobsterActivityIndicator()
                    else {
                        LobsterIcon(LobsterIconName.Gift, 18.dp, tint = supportingIconColor())
                        Spacer(Modifier.size(6.dp).align(Alignment.TopEnd).background(Color(0xFFF8796E), CircleShape))
                    }
                }
            }
        }) else null, onClick = onAccount)
        if (ownsState) HomeDailyCheckInFeedback(state, isActive, language)
    }
}

@Composable
internal fun DailyCheckInIcon(claimed: Boolean = false, loading: Boolean = false) {
    val dark = isLobsterInDarkTheme()
    val surface = if (dark) Color(0xFF352A25) else Color(0xFFFFF8F3)
    val border = if (dark) Color(0xFF704530) else Color(0xFFF1D3C0)
    Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
        // Draw the gift ring behind the badge: a parent border draws over its children.
        Box(Modifier.matchParentSize().background(surface, CircleShape).border(0.5.dp, border, CircleShape))
        Image(painterResource(R.drawable.daily_check_in_gift), null, Modifier.size(24.dp))
        if (loading) LobsterActivityIndicator(color = Color(0xFFE36E32))
        AnimatedVisibility(claimed, modifier = Modifier.align(Alignment.BottomEnd).offset(2.dp, 2.dp),
            enter = fadeIn(tween(180)) + scaleIn(tween(250), initialScale = 0.6f), exit = fadeOut(tween(120))) {
            Box(Modifier.size(16.dp).background(surface, CircleShape), contentAlignment = Alignment.Center) {
                Box(Modifier.size(13.dp).background(Color(0xFFE36E32), CircleShape), contentAlignment = Alignment.Center) {
                    LobsterIcon(LobsterIconName.Check, 10.dp, tint = Color.White)
                }
            }
        }
    }
}

@Composable
private fun CheckInTip(feedback: DailyCheckInFeedback?, language: AppLanguage) {
    if (feedback == null) return
    // A window-positioned popup also centers a reward triggered in the narrower drawer.
    val center = remember { object : PopupPositionProvider {
        override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize,
            layoutDirection: LayoutDirection, popupContentSize: IntSize) =
            IntOffset((windowSize.width - popupContentSize.width) / 2, (windowSize.height - popupContentSize.height) / 2)
    } }
    Popup(popupPositionProvider = center, properties = PopupProperties(focusable = false, dismissOnBackPress = false, dismissOnClickOutside = false)) {
        key(feedback.id) {
            Box(Modifier.padding(8.dp), contentAlignment = Alignment.Center) {
                if (feedback.credits != null) RewardBurst()
                DailyCheckInFeedbackCard(feedback, language)
            }
        }
    }
}

@Composable
private fun RewardBurst() {
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) { progress.animateTo(1f, tween(1500)) }
    val colors = remember { listOf(Color(0xFFF5B44F), Color(0xFFFA817A), Color(0xFF91ADE5)) }
    Canvas(Modifier.size(320.dp)) {
        val time = progress.value
        if (time > 0f && time < 1f) repeat(36) { i ->
            val angle = i * 2.399963
            val distance = size.minDimension * (.21f + .27f * time) * (.82f + (i % 4) * .06f)
            val dx = cos(angle).toFloat() * distance
            val dy = sin(angle).toFloat() * distance + time * time * 18.dp.toPx()
            drawCircle(colors[i % colors.size].copy(alpha = 1f - time),
                (1.5f + i % 3).dp.toPx(), center + Offset(dx, dy))
        }
    }
}

@Composable
internal fun DailyCheckInFeedbackCard(feedback: DailyCheckInFeedback, language: AppLanguage) {
    val colors = drawerPalette()
    val large = LocalDensity.current.fontScale > 1.5f
    val credits = feedback.credits
    val shape = RoundedCornerShape(if (credits == null) 16.dp else 24.dp)
    val modifier = Modifier.shadow(12.dp, shape).background(colors.iconSurface, shape)
        .border(.75.dp, colors.separator, shape).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }
    if (credits == null) {
        Row(Modifier.widthIn(max = 280.dp).then(modifier).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ProfileSymbol(R.drawable.profile_about_circle, 16.dp, colors.secondary)
            Text(checkInText(feedback.key, language), color = colors.primary, style = LobsterTypography.Emphasis)
        }
    } else {
        Column(Modifier.widthIn(min = 210.dp, max = if (large) 286.dp else 256.dp).then(modifier)
            .padding(horizontal = 24.dp, vertical = 20.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (!large) {
                val dark = isLobsterInDarkTheme()
                Box(Modifier.size(52.dp).background(Color(0x22EF985D), CircleShape)
                    .border(.75.dp, if (dark) Color(0xFF593729) else Color(0xFFF3D4C2), CircleShape),
                    contentAlignment = Alignment.Center) {
                    Image(painterResource(R.drawable.daily_check_in_gift), null, Modifier.size(32.dp))
                    ProfileSymbol(R.drawable.profile_reward_sparkle, 11.dp,
                        if (dark) Color(0xFFFBBF24) else Color(0xFFB45309), Modifier.offset(24.dp, (-19).dp))
                    ProfileSymbol(R.drawable.profile_reward_sparkle, 8.5.dp,
                        if (dark) Color(0xFFFF785A) else Color(0xFFF05A3B), Modifier.offset((-24).dp, 15.dp))
                }
            }
            Text(checkInText("reward", language, checkInCredits(credits)), style = LobsterTypography.DisplayTitle,
                color = if (isLobsterInDarkTheme()) Color(0xFFFFB75B) else Color(0xFFB44D18), textAlign = TextAlign.Center)
            Text(checkInText(feedback.key, language), color = colors.primary, style = LobsterTypography.Emphasis)
            feedback.days?.let { Text(checkInText("validity", language, it.toString()), style = LobsterTypography.Caption, color = colors.secondary) }
        }
    }
}

/** Page-level feedback remains mounted even when the keyboard removes the banner. */
@Composable
internal fun HomeDailyCheckInFeedback(state: DailyCheckInState?, isActive: Boolean, language: AppLanguage) {
    val accessibility = LocalAccessibilityManager.current
    val context = LocalContext.current
    val large = LocalDensity.current.fontScale > 1.5f
    LaunchedEffect(state, state?.feedback?.id, isActive) {
        if (isActive && state?.feedback != null) {
            val manager = context.getSystemService(android.content.Context.ACCESSIBILITY_SERVICE)
                as? android.view.accessibility.AccessibilityManager
            val base = if (large || manager?.isTouchExplorationEnabled == true) 4_000L else if (state.feedback?.credits != null) 2_600L else 2_000L
            delay(accessibility?.calculateRecommendedTimeoutMillis(base, containsText = true) ?: base)
            state.dismissFeedback()
        }
    }
    CheckInTip(state?.feedback.takeIf { isActive }, language)
}

// Process-local so recreating Home or the activity keeps the banner dismissed.
private val dismissedGiftOwners = mutableStateMapOf<String?, Boolean>()

/** Uses the account-level state and coroutine scope so hiding Home never cancels a claim. */
@Composable
internal fun HomeDailyCheckInBanner(state: DailyCheckInState?, isActive: Boolean, language: AppLanguage,
    claimScope: CoroutineScope, modifier: Modifier = Modifier, ownerId: String? = null,
    onLogin: () -> Unit, onBalanceChanged: () -> Unit) {
    if (dismissedGiftOwners[ownerId] == true) return
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val currentActive by rememberUpdatedState(isActive)
    val login by rememberUpdatedState(onLogin)
    val balanceChanged by rememberUpdatedState(onBalanceChanged)
    LaunchedEffect(state, isActive) {
        if (isActive && state != null) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) { state.refresh(); delay(60_000) }
        }
    }
    val busy = state?.loading == true || state?.claiming == true
    val visible = state?.showsHomeBanner == true
    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(180)) + expandVertically(tween(200), expandFrom = Alignment.Top),
        exit = fadeOut(tween(150)) + shrinkVertically(tween(200), shrinkTowards = Alignment.Top),
    ) {
        Box(modifier.fillMaxWidth()) {
            DailyCheckInBannerLabel(loading = state?.showsLoadingIndicator == true, claiming = state?.claiming == true,
                enabled = isActive && !busy && (state == null || state.needsLogin || state.context == null || state.context?.claimable == true),
                language = language, onDismiss = { dismissedGiftOwners[ownerId] = true }, onClick = {
                    when {
                        state == null || state.needsLogin -> { AppAnalytics.record(RLogAction.CHECK_IN, "operation" to "login", "entry" to "home"); login() }
                        state.context?.claimable == true -> claimScope.launch {
                            when (state.claim("home")) {
                                CheckInOutcome.BALANCE_CHANGED -> balanceChanged()
                                CheckInOutcome.LOGIN -> if (currentActive) { AppAnalytics.record(RLogAction.CHECK_IN, "operation" to "login", "entry" to "home"); login() }
                                CheckInOutcome.NONE -> Unit
                            }
                        }
                        else -> { state.showLoadFailure(); claimScope.launch { state.refresh() } }
                    }
                })
        }
    }
}

@Composable
internal fun DailyCheckInBannerLabel(loading: Boolean, claiming: Boolean, enabled: Boolean,
    language: AppLanguage, onDismiss: () -> Unit, onClick: () -> Unit) {
    val dark = isLobsterInDarkTheme()
    val large = LocalDensity.current.fontScale > 1.5f
    val shape = RoundedCornerShape(12.dp)
    val surface = if (dark) Color(0xFF271D1A) else Color(0xFFFFF7F2)
    val border = if (dark) Color(0xFF4C3227) else Color(0xFFF4E4D8)
    val titleColor = if (dark) Color(0xFFF7D5C1) else Color(0xFF59321F)
    val actionColor = if (dark) Color(0xFFFFA56F) else Color(0xFFC2410C)
    val actionSurface = if (dark) Color(0xFF4B2F20) else Color(0xFFFFE8D7)
    val closeColor = if (dark) Color(0xFFC6A28E) else Color(0xFF805E4D)
    val title = checkInText("title", language)
    val action = checkInText(if (claiming) "claiming" else "claim", language)
    val titleContent: @Composable () -> Unit = {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                if (loading) LobsterActivityIndicator(color = actionColor)
                else Image(painterResource(R.drawable.daily_check_in_gift), null, Modifier.size(24.dp))
            }
            Text(title, color = titleColor, style = LobsterTypography.CardTitle)
        }
    }
    val actionContent: @Composable () -> Unit = {
        Text(action, color = actionColor, style = LobsterTypography.Emphasis,
            modifier = Modifier.background(actionSurface, RoundedCornerShape(50)).padding(horizontal = 12.dp, vertical = 6.dp))
    }
    Row(Modifier.fillMaxWidth().background(surface, shape).border(0.5.dp, border, shape),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).heightIn(min = 52.dp)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null,
                enabled = enabled, role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "$title, $action" }
            .padding(start = 16.dp, top = 8.dp, bottom = 8.dp), contentAlignment = Alignment.CenterStart) {
            if (large) Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { titleContent(); actionContent() }
            else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { titleContent() }
                actionContent()
            }
        }
        IconButton(onClick = onDismiss, modifier = Modifier.size(44.dp)) {
            LobsterIcon(LobsterIconName.Close, 16.dp, tint = closeColor, contentDescription = L10n.source("关闭", language))
        }
    }
}
