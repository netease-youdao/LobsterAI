package com.youdao.lobsterai

import androidx.activity.compose.BackHandler
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.Easing
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.platform.LocalView
import android.view.HapticFeedbackConstants
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.exp
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.toggleable
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.ClickableText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LoginMethodPage(agreed: Boolean, available: Boolean, policyConfigured: Boolean,
    configurationError: String?, onConsent: () -> Unit, onPrivacy: () -> Unit, onTerms: () -> Unit,
    onContinue: () -> Unit, onClose: () -> Unit,
    consentPrompt: MutableState<Boolean> = rememberSaveable { mutableStateOf(false) },
    language: AppLanguage = AppLanguage.SIMPLIFIED_CHINESE, allowsDismissal: Boolean = true,
    employeeLogo: Int? = null, waiting: Boolean = false, onEmployee: () -> Unit = {},
    onCancelEmployee: () -> Unit = {},
    employeeConsentTarget: MutableState<Boolean> = rememberSaveable { mutableStateOf(false) }) {
    fun t(value: String) = L10n.source(value, language)
    var showConsent by consentPrompt
    var methodsOpen by rememberSaveable { mutableStateOf(false) }
    fun select(employee: Boolean) {
        employeeConsentTarget.value = employee
        if (!agreed || !policyConfigured) showConsent = true
        else if (employee) onEmployee() else onContinue()
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val lifecycleState by lifecycle.currentStateFlow.collectAsState()
    val motionScale = rememberCoroutineScope().coroutineContext[MotionDurationScale]
    val accessibility = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var touchExploration by remember(accessibility) { mutableStateOf(accessibility?.isTouchExplorationEnabled == true) }
    DisposableEffect(accessibility) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { touchExploration = it }
        accessibility?.addTouchExplorationStateChangeListener(listener)
        onDispose { accessibility?.removeTouchExplorationStateChangeListener(listener) }
    }
    val motionPaused = methodsOpen || showConsent || touchExploration || !lifecycleState.isAtLeast(Lifecycle.State.RESUMED) || motionScale?.scaleFactor == 0f
    var playedEntrance by rememberSaveable { mutableStateOf(false) }
    val playEntrance = remember { !playedEntrance && motionScale?.scaleFactor != 0f }
    LaunchedEffect(Unit) { playedEntrance = true }
    BoxWithConstraints(Modifier.fillMaxSize().loginBackground(welcome = true).safeDrawingPadding()) {
        val pageHeight = maxHeight
        val fontScale = LocalDensity.current.fontScale
        val largeText = fontScale >= 1.6f
        val compact = pageHeight < 560.dp || largeText
        val split = maxWidth >= 760.dp && maxWidth > pageHeight && !largeText
        Layout(
            modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = pageHeight),
            content = {
                LoginWelcome(language, pageHeight, compact, largeText, motionPaused, playEntrance)
                Column(Modifier.fillMaxWidth().loginEntrance(playEntrance, 14, 140), horizontalAlignment = Alignment.CenterHorizontally) {
                    Button(
                        onClick = { select(false) },
                        enabled = available,
                        shape = CircleShape,
                        modifier = Modifier.padding(horizontal = 24.dp).widthIn(max = 360.dp)
                            .fillMaxWidth().heightIn(min = 54.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = LoginInk, contentColor = loginCanvas),
                    ) {
                        Text(t("手机号登录"), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    }
                    if (employeeLogo != null) {
                        Spacer(Modifier.height(6.dp))
                        TextButton(onClick = { methodsOpen = true }, enabled = available,
                            modifier = Modifier.padding(horizontal = 24.dp).widthIn(max = 360.dp)
                                .fillMaxWidth().heightIn(min = 48.dp)) {
                            Text(L10n.text("login.method.other", language), fontSize = 13.sp, color = LoginSecondary)
                        }
                    }
                    configurationError?.let {
                        Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(24.dp),
                            style = LobsterTypography.SecondaryBody)
                    }
                    Spacer(Modifier.height(if (employeeLogo == null) 14.dp else 4.dp))
                    Row(
                        Modifier.padding(horizontal = 16.dp).widthIn(max = 392.dp).padding(end = 20.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(
                            Modifier.size(44.dp).toggleable(value = agreed, role = Role.Checkbox,
                                interactionSource = null, indication = null, onValueChange = { onConsent() })
                                .semantics { contentDescription = if (agreed) t("已同意协议") else t("同意协议") },
                            contentAlignment = Alignment.CenterEnd,
                        ) {
                            if (agreed) LobsterIcon(LobsterIconName.CheckCircleFilled, 18.dp, tint = LoginInk)
                            else Box(Modifier.size(17.dp).border(1.25.dp,
                                if (isLobsterInDarkTheme()) Color(0xFF687085) else Color(0xFF8A8F9E), CircleShape))
                        }
                        val text = buildAnnotatedString {
                            append(if (policyConfigured) t("我已阅读并同意") else t("协议暂不可用，请稍后重试"))
                            if (policyConfigured) {
                                pushStringAnnotation("policy", "privacy")
                                withStyle(SpanStyle(color = LoginInk, textDecoration = TextDecoration.Underline)) { append(t("个人信息处理规则")) }
                                pop()
                                append(if (language == AppLanguage.ENGLISH) " and " else "和")
                                pushStringAnnotation("policy", "terms")
                                withStyle(SpanStyle(color = LoginInk, textDecoration = TextDecoration.Underline)) { append(t("服务协议")) }
                                pop()
                            }
                        }
                        BoxWithConstraints {
                            val density = LocalDensity.current
                            val measurer = rememberTextMeasurer()
                            val baseStyle = LobsterTypography.Caption.copy(
                                color = LoginSecondary, fontSize = 13.sp,
                            )
                            val style = if (language == AppLanguage.SIMPLIFIED_CHINESE && fontScale <= 1.15f) {
                                val available = with(density) { maxWidth.roundToPx() }
                                val measured = measurer.measure(text, baseStyle, softWrap = false).size.width
                                if (available > 0 && measured > available) {
                                    baseStyle.copy(fontSize = (baseStyle.fontSize.value * (available - 1) / measured)
                                        .coerceAtLeast(11.5f).sp)
                                } else baseStyle
                            } else baseStyle
                            ClickableText(text, style = style, onClick = { offset ->
                                when (text.getStringAnnotations("policy", offset, offset).firstOrNull()?.item) {
                                    "privacy" -> onPrivacy()
                                    "terms" -> onTerms()
                                    else -> onConsent()
                                }
                            })
                        }
                    }
                }
            },
        ) { measurables, constraints ->
            val width = constraints.maxWidth
            val regionWidth = if (split) width / 2 else width
            val bounds = constraints.copy(minWidth = regionWidth, maxWidth = regionWidth, minHeight = 0)
            val hero = measurables[0].measure(bounds)
            val dock = measurables[1].measure(bounds)
            val top = (if (allowsDismissal) 56.dp else 32.dp).roundToPx()
            val bottom = (if (compact) 14.dp else 24.dp).roundToPx()
            val gap = 24.dp.roundToPx()
            val contentHeight = if (split) maxOf(hero.height, dock.height) else hero.height + gap + dock.height
            val height = constraints.constrainHeight(contentHeight + top + bottom)
            layout(width, height) {
                val dockY = if (split) (height - dock.height) / 2 else height - dock.height - bottom
                val heroY = if (split) (height - hero.height) / 2 else maxOf(top, (top + dockY - 20.dp.roundToPx() - hero.height) / 2 - (if (compact) 0.dp else 8.dp).roundToPx())
                hero.placeRelative(0, heroY)
                dock.placeRelative(if (split) regionWidth else 0, dockY)
            }
        }
        if (allowsDismissal) LoginCloseButton(t("关闭"), onClose, modifier = Modifier.align(Alignment.TopEnd)
            .padding(top = 8.dp, end = 16.dp))
    }
    if (methodsOpen && employeeLogo != null) {
        val dark = isLobsterInDarkTheme()
        val panel = if (dark) Color(0xFF161923) else Color.White
        LobsterBottomSheet(onDismissRequest = { methodsOpen = false }, containerColor = panel,
            modifier = Modifier.widthIn(max = 520.dp),
            dragHandle = null, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp), scrimColor = Color.Black.copy(alpha = .36f)) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(start = 20.dp, top = 24.dp, end = 20.dp, bottom = 32.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(L10n.text("login.method.other", language), Modifier.weight(1f).semantics { heading() }, color = LoginInk,
                        fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                    TextButton(onClick = { methodsOpen = false }) { Text(t("取消"), fontSize = 15.sp, color = LoginSecondary) }
                }
                Spacer(Modifier.height(12.dp))
                val shape = RoundedCornerShape(18.dp)
                Row(Modifier.fillMaxWidth().clip(shape)
                    .background(if (dark) Color(0xFF1C202E) else Color(0xFFF6F7FA))
                    .clickable(role = Role.Button) {
                        methodsOpen = false
                        if (waiting) onCancelEmployee() else select(true)
                    }.heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (!waiting) Box(Modifier.size(40.dp).background(panel, RoundedCornerShape(12.dp)),
                        contentAlignment = Alignment.Center) {
                        androidx.compose.foundation.Image(androidx.compose.ui.res.painterResource(employeeLogo),
                            contentDescription = null, modifier = Modifier.size(22.dp))
                    }
                    Text(L10n.text(if (waiting) "login.employee.cancel" else "login.method.employee", language),
                        Modifier.weight(1f), color = LoginInk, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                    LobsterIcon(LobsterIconName.ChevronRight, 16.dp, tint = LoginSecondary)
                }
            }
        }
    }
    if (showConsent) {
        if (policyConfigured) LoginConsentDialog(
            available = available,
            language = language,
            onPrivacy = onPrivacy,
            onTerms = onTerms,
            onDismiss = { showConsent = false },
            onConfirm = {
                // Read live prompt state to ignore repeated taps before recomposition.
                if (showConsent && available) {
                    showConsent = false
                    if (!agreed) onConsent()
                    if (employeeConsentTarget.value && employeeLogo != null) onEmployee() else onContinue()
                }
            },
        ) else LobsterAlertDialog(onDismissRequest = { showConsent = false },
            text = { Text(t("协议暂不可用，请稍后重试。"), style = LobsterTypography.Body) },
            confirmButton = { LobsterPrimaryButton(onClick = { showConsent = false }) { Text(t("知道了"), style = LobsterTypography.ButtonLabel) } })
    }
}

private val LoginInk: Color @Composable get() = if (isLobsterInDarkTheme()) Color(0xFFF3F4F8) else Color(0xFF15171C)
private val LoginSecondary: Color @Composable get() = if (isLobsterInDarkTheme()) Color(0xFF949BB0) else Color(0xFF615E69)
private val loginCanvas: Color @Composable get() = if (isLobsterInDarkTheme()) Color(0xFF0B0C10) else Color.White

@Composable
private fun Modifier.loginEntrance(enabled: Boolean, offset: Int, delayMillis: Int): Modifier {
    if (!enabled) return this
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) { progress.animateTo(1f, tween(460, delayMillis, loginSpringCurve)) }
    return graphicsLayer {
        compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.ModulateAlpha
        alpha = progress.value
        translationY = offset.dp.toPx() * (1f - progress.value)
    }
}

private val loginDivider: Color @Composable get() = if (isLobsterInDarkTheme()) Color.White.copy(alpha = .12f) else Color(0x170F172A)
@Composable
private fun loginFieldSurface(focused: Boolean): Color = if (isLobsterInDarkTheme()) {
    if (focused) Color(0xFF1C202E) else Color(0xFF161923)
} else if (focused) Color.White else Color(0xFFF6F7FA)

// Normalized critically damped response for the iOS duration-based spring.
internal val loginSpringCurve = Easing { t ->
    val x = 8f * t
    (1f - (1f + x) * exp(-x)) / (1f - 9f * exp(-8f))
}

@Composable
private fun LoginCapabilityCarousel(modifier: Modifier, width: Dp, compact: Boolean, largeText: Boolean, paused: Boolean,
    language: AppLanguage) {
    fun t(value: String) = L10n.source(value, language)
    val cards = remember(language) { listOf(
        "调研报告" to "从搜集资料，到完成汇报",
        "数据分析" to "把杂乱数据，变成清晰报告",
        "文档处理" to "成堆的资料，也能有条有理",
        "应用开发" to "一句需求，做出能用的应用",
        "定时任务" to "每天要看的，它会准时送到",
        "网页操作" to "重复的网页操作，让它代劳",
        "长期记忆" to "你的习惯，不用每次重说",
    ).map { (title, summary) -> t(title) to t(summary) } }
    var current by rememberSaveable { mutableIntStateOf(0) }
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val progress = remember { Animatable(1f) }
    var direction by remember { mutableIntStateOf(1) }
    var entering by remember { mutableStateOf(false) }
    var transition by remember { mutableStateOf<Job?>(null) }
    var manualStep by remember { mutableIntStateOf(0) }
    fun step(by: Int, manual: Boolean = true, animate: Boolean = true) {
        transition?.cancel()
        val next = (current + by + cards.size) % cards.size
        if (manual) manualStep++
        if (manual && animate) view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
        if (!animate || paused) {
            current = next
            transition = scope.launch { progress.snapTo(1f) }
            return
        }
        transition = scope.launch {
            direction = by
            entering = false
            progress.snapTo(1f)
            progress.animateTo(0f, tween(200, easing = CubicBezierEasing(.42f, 0f, 1f, 1f)))
            current = next
            entering = true
            progress.animateTo(1f, tween(380, easing = loginSpringCurve))
        }
    }
    LaunchedEffect(paused, manualStep) {
        if (paused) {
            transition?.cancel()
            progress.snapTo(1f)
        } else while (true) {
            delay(3600)
            step(1, manual = false)
        }
    }
    val dark = isLobsterInDarkTheme()
    val coral = loginCoral
    val density = LocalDensity.current
    val measurer = rememberTextMeasurer()
    val preferredSize = if (compact) 22.sp else 24.sp
    val headlineStyle = remember(cards, width, compact, density, measurer) {
        val style = TextStyle(fontSize = preferredSize, letterSpacing = (-.3).sp,
            fontFamily = FontFamily.Serif, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center,
            lineBreak = LineBreak.Heading)
        // Size all seven headlines together so a page change never changes the type scale.
        val size = if (language == AppLanguage.SIMPLIFIED_CHINESE && density.fontScale <= 1.15f) {
            val textWidth = cards.maxOf { (_, summary) ->
                measurer.measure(summary, style, softWrap = false).size.width
            }
            val available = with(density) { width.toPx() - 2.dp.toPx() }
            (preferredSize.value * available / textWidth).coerceIn(18f, preferredSize.value).sp
        } else preferredSize
        style.copy(fontSize = size, lineHeight = (size.value + 6f).sp)
    }
    val (name, description) = cards[current]
    Column(modifier.clickable(enabled = !largeText, interactionSource = null, indication = null) { step(1) }
        .pointerInput(cards.size) {
            var distance = 0f
            detectHorizontalDragGestures(onDragStart = { distance = 0f }, onDragEnd = {
                if (kotlin.math.abs(distance) >= 24.dp.toPx()) step(if (distance < 0f) 1 else -1)
            }) { change, dx -> change.consume(); distance += dx }
        }, horizontalAlignment = Alignment.CenterHorizontally) {
        Layout(
            modifier = Modifier.fillMaxWidth()
                .clearAndSetSemantics {
                    contentDescription = if (language == AppLanguage.ENGLISH) "$name. $description" else "$name。$description"
                    customActions = listOf(
                        CustomAccessibilityAction(t("下一项能力")) { step(1, animate = false); true },
                        CustomAccessibilityAction(t("上一项能力")) { step(-1, animate = false); true },
                    )
                },
            content = {
                cards.forEach { (title, summary) ->
                    Column(
                        Modifier.fillMaxWidth(),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(if (compact) 6.dp else 8.dp),
                    ) {
                        Text(title, color = if (dark) LoginSecondary else Color(0xFF8A8388), fontSize = 12.5.sp,
                            lineHeight = 16.sp, letterSpacing = 1.2.sp, fontWeight = FontWeight.Medium)
                        Text(summary, style = headlineStyle, color = LoginInk)
                    }
                }
            },
        ) { measurables, constraints ->
            val slides = measurables.map { it.measure(constraints.copy(minHeight = 0)) }
            val minHeight = if (compact) 56.dp else 64.dp
            val height = constraints.constrainHeight(maxOf(minHeight.roundToPx(), slides.maxOf { it.height }))
            layout(constraints.maxWidth, height) {
                val slide = slides[current]
                slide.placeRelativeWithLayer(0, (height - slide.height) / 2) {
                    alpha = progress.value
                    translationY = direction * (if (entering) 9.dp else (-7).dp).toPx() * (1f - progress.value)
                }
            }
        }
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            cards.indices.forEach { index ->
                val duration = if (paused) 0 else 280
                val width by animateDpAsState(if (index == current) 16.dp else 4.dp, tween(duration, easing = loginSpringCurve))
                val color by animateColorAsState(if (index == current) coral.copy(alpha = if (dark) .9f else .85f)
                    else LoginInk.copy(alpha = if (dark) .18f else .14f), tween(duration, easing = loginSpringCurve))
                Spacer(Modifier.size(width, 4.dp).background(color, CircleShape))
            }
        }
    }
}

@Composable
private fun LoginCloseButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val dark = isLobsterInDarkTheme()
    IconButton(onClick = onClick, modifier = modifier.size(48.dp).semantics { contentDescription = label }) {
        Box(Modifier.size(40.dp)
            .background(if (dark) Color.White.copy(alpha = .08f) else LoginInk.copy(alpha = .05f), CircleShape)
            .border(.5.dp, if (dark) Color.White.copy(alpha = .10f) else Color(0x140F172A), CircleShape),
            contentAlignment = Alignment.Center) {
            LobsterIcon(LobsterIconName.Close, 15.dp, tint = LoginInk)
        }
    }
}

@Composable
private fun LoginEntryFrame(onBack: () -> Unit, overlay: @Composable () -> Unit = {},
    content: @Composable ColumnScope.() -> Unit) {
    val focus = LocalFocusManager.current
    // Only the form tracks the IME. The menu needs a stable viewport throughout the animation.
    Box(Modifier.fillMaxSize().loginBackground(welcome = false)
        .windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout))) {
        Column(Modifier.fillMaxSize().imePadding().pointerInput(focus) { detectTapGestures { focus.clearFocus() } }) {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) { LobsterBackIcon() }
                Spacer(Modifier.weight(1f))
            }
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp),
                horizontalAlignment = Alignment.CenterHorizontally) {
                Column(Modifier.widthIn(max = 360.dp).fillMaxWidth().padding(vertical = 24.dp), content = content)
            }
        }
        overlay()
    }
}

@Composable
private fun LoginRegionPicker(region: LoginPhoneRegion, enabled: Boolean, onOpen: () -> Unit) {
    val style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum")
    val measurer = rememberTextMeasurer()
    val width = with(LocalDensity.current) { measurer.measure("+888", style).size.width.toDp() }
    val label = L10n.source("选择国家或地区") + " " + L10n.source(region.label) + " +" + region.prefix
    Row(Modifier.heightIn(min = 48.dp)
        .clickable(interactionSource = null, indication = null, enabled = enabled, role = Role.Button, onClick = onOpen)
        .semantics { contentDescription = label },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Text("+" + region.prefix, Modifier.width(width), style = style, color = LoginInk, maxLines = 1)
        LobsterIcon(LobsterIconName.ChevronDown, 14.dp, tint = LoginInk)
    }
}

@Composable
private fun LoginRegionMenu(anchor: Rect, open: Boolean, region: LoginPhoneRegion,
    onDismiss: () -> Unit, onSelect: (LoginPhoneRegion) -> Unit) {
    var viewport by remember { mutableStateOf(Rect.Zero) }
    BackHandler(enabled = open, onBack = onDismiss)
    if (open) Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { onDismiss() } })
    BoxWithConstraints(Modifier.fillMaxSize().padding(8.dp).onGloballyPositioned { viewport = it.boundsInRoot() }) {
        if (viewport.isEmpty || anchor.isEmpty) return@BoxWithConstraints
        val density = LocalDensity.current
        val above = with(density) { (anchor.top - viewport.top).toDp() - 8.dp }
        val below = with(density) { (viewport.bottom - anchor.bottom).toDp() - 8.dp }
        val down = below >= 44.dp * LoginPhoneRegion.entries.size || below >= above
        val available = (if (down) below else above).coerceIn(0.dp, maxHeight)
        val width = minOf(230.dp, maxWidth)
        val left = with(density) { (anchor.left - viewport.left).toDp().coerceIn(0.dp, maxWidth - width) }
        val origin = TransformOrigin(0.2f, if (down) 0f else 1f)
        androidx.compose.animation.AnimatedVisibility(visible = open,
            modifier = Modifier.align(if (down) Alignment.TopStart else Alignment.BottomStart)
                .offset(x = left, y = if (down) maxHeight - available else available - maxHeight)
                .width(width).heightIn(max = available),
            enter = fadeIn(tween(150)) + scaleIn(tween(320, easing = loginSpringCurve), 0.9f, origin),
            exit = fadeOut(tween(150)) + scaleOut(tween(150), 0.95f, origin)) {
            val start = with(density) { (44.dp * (region.ordinal + 1) - available).roundToPx().coerceAtLeast(0) }
            Surface(shape = RoundedCornerShape(14.dp), color = loginFieldSurface(true), shadowElevation = 10.dp) {
                Column(Modifier.verticalScroll(rememberScrollState(start))) {
                    LoginPhoneRegion.entries.forEach { choice ->
                        Row(Modifier.fillMaxWidth().heightIn(min = 44.dp)
                            .clickable(enabled = open, role = Role.Button) { onSelect(choice) }
                            .padding(horizontal = 14.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (choice == region) LobsterIcon(LobsterIconName.Check, 18.dp, tint = LoginInk)
                            else Spacer(Modifier.size(18.dp))
                            Text(L10n.source(choice.label) + " +" + choice.prefix, color = LoginInk,
                                fontSize = 16.sp, fontWeight = FontWeight.Medium)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun LoginPhonePage(phone: String, busy: Boolean, error: String?, onPhone: (String) -> Unit,
    onSend: () -> Unit, onBack: () -> Unit, region: LoginPhoneRegion = LoginPhoneRegion.MAINLAND,
    onRegion: (LoginPhoneRegion) -> Unit = {}) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    fun focusPhone() {
        focus.requestFocus()
        keyboard?.show()
    }
    LaunchedEffect(Unit) { focusPhone() }
    var anchor by remember { mutableStateOf(Rect.Zero) }
    var menuOpen by remember { mutableStateOf(false) }
    LoginEntryFrame(onBack, overlay = {
        LoginRegionMenu(anchor, menuOpen && !busy, region, onDismiss = { menuOpen = false }) { choice ->
            menuOpen = false
            if (choice != region) onRegion(choice)
            focusPhone()
        }
    }) {
        LoginBrandLogo(Modifier.size(38.dp))
        Spacer(Modifier.height(16.dp))
        Text(L10n.source("手机号登录"), fontSize = 26.sp, color = LoginInk, fontWeight = FontWeight.SemiBold)
        Text(L10n.source("首次登录手机号将在验证后生成新账号"),
            color = LoginSecondary, fontSize = 14.sp,
            modifier = Modifier.padding(top = 8.dp),
            style = LobsterTypography.SecondaryBody)
        Spacer(Modifier.height(28.dp))
        var focused by remember { mutableStateOf(false) }
        val dark = isLobsterInDarkTheme()
        val reserveClear = phone.isNotEmpty() && !busy
        val divider = loginDivider
        val shape = RoundedCornerShape(16.dp)
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).onGloballyPositioned { anchor = it.boundsInRoot() }
            .background(loginFieldSurface(focused), shape)
            .border(if (focused) 1.5.dp else 1.dp, if (focused) LoginInk else divider, shape)
            .clickable(interactionSource = null, indication = null, enabled = !busy) { focusPhone() }
            .padding(start = 16.dp, end = if (reserveClear) 8.dp else 14.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            LoginRegionPicker(region, !busy) {
                focusManager.clearFocus()
                keyboard?.hide()
                menuOpen = true
            }
            Spacer(Modifier.size(.5.dp, 20.dp).background(divider))
            BasicTextField(phone, onValueChange = { region.editedNumber(phone, it)?.let(onPhone) },
                modifier = Modifier.weight(1f).heightIn(min = 48.dp).focusRequester(focus).onFocusChanged { focused = it.isFocused }
                    .semantics { contentDescription = L10n.source("手机号") },
                enabled = !busy, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                textStyle = TextStyle(color = LoginInk, fontSize = 20.sp, fontWeight = FontWeight.Medium,
                    fontFeatureSettings = "tnum"), cursorBrush = SolidColor(LoginInk), decorationBox = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if (phone.isEmpty()) Text(L10n.source("请输入手机号"), fontSize = 17.sp,
                            color = if (dark) Color(0xFF687085) else Color(0xFF8A8F9E))
                        inner()
                    }
                })
            if (reserveClear && !focused) {
                Spacer(Modifier.size(44.dp))
            } else if (reserveClear) {
                val clearLabel = L10n.source("清除")
                val fieldColor = loginFieldSurface(focused)
                IconButton(onClick = { onPhone(""); focus.requestFocus() },
                    modifier = Modifier.size(44.dp).semantics { contentDescription = clearLabel }) {
                    Canvas(Modifier.size(20.dp)) {
                        drawCircle(if (dark) Color.White.copy(alpha = .32f) else Color.Black.copy(alpha = .30f))
                        val arm = size.minDimension * .18f
                        val width = size.minDimension * .09f
                        val diagonal = Offset(arm, arm)
                        val opposite = Offset(arm, -arm)
                        drawLine(fieldColor, center - diagonal, center + diagonal, width, StrokeCap.Round)
                        drawLine(fieldColor, center - opposite, center + opposite, width, StrokeCap.Round)
                    }
                }
            }
        }
        Spacer(Modifier.height(20.dp))
        val valid = region.loginNumber(phone) != null
        Button(onClick = { keyboard?.hide(); onSend() }, enabled = valid && !busy,
            shape = CircleShape, contentPadding = PaddingValues(0.dp), modifier = Modifier.fillMaxWidth().heightIn(min = 54.dp)
                .semantics { contentDescription = L10n.source("获取验证码") },
            colors = ButtonDefaults.buttonColors(containerColor = LoginInk, contentColor = loginCanvas,
                disabledContainerColor = if (busy) LoginInk else if (dark) Color(0xFF1E222E) else Color(0xFFE9ECF2),
                disabledContentColor = if (dark) Color(0xFF5F667A) else Color(0xFF9BA1B2))) {
            if (busy) LobsterActivityIndicator(Modifier, color = loginCanvas)
            else Text(L10n.source("获取验证码"), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 18.dp), style = LobsterTypography.SecondaryBody) }
    }
}

@Composable
internal fun LoginCodePage(phone: String, code: String, busy: Boolean, seconds: Int, error: String?,
    onCode: (String) -> Unit, onResend: () -> Unit, onBack: () -> Unit, onHelp: () -> Unit) {
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(Unit) { focus.requestFocus(); keyboard?.show() }
    val view = LocalView.current
    val digitScale = remember { Animatable(1f) }
    var previousLength by remember { mutableIntStateOf(code.length) }
    var animatedDigit by remember { mutableIntStateOf(-1) }
    LaunchedEffect(code.length) {
        val added = code.length > previousLength
        previousLength = code.length
        animatedDigit = if (added) code.lastIndex else -1
        if (added) {
            view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
            digitScale.snapTo(1.05f)
            digitScale.animateTo(1f, tween(200, easing = loginSpringCurve))
        }
    }
    LoginEntryFrame(onBack) {
        Text(L10n.source("输入6位验证码"), fontSize = 26.sp, color = LoginInk, fontWeight = FontWeight.SemiBold)
        val formatted = LoginPhoneRegion.displayNumber(phone)
        Text(if (L10n.languageTag.startsWith("en")) "Code sent to $formatted" else "验证码已发至 $formatted",
            Modifier.padding(top = 10.dp), fontSize = 14.sp, color = LoginSecondary, style = LobsterTypography.SecondaryBody)
        Spacer(Modifier.height(32.dp))
        BasicTextField(code, onValueChange = { onCode(it.filter { c -> c in '0'..'9' }.take(6)) },
            modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = L10n.source("6 位验证码") },
            enabled = !busy, singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            textStyle = TextStyle(color = Color.Transparent), cursorBrush = SolidColor(Color.Transparent),
            decorationBox = { inner ->
                Box {
                    Box(Modifier.matchParentSize().alpha(0f)) { inner() }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        repeat(6) { index ->
                            val active = index == code.length
                            val shape = RoundedCornerShape(14.dp)
                            val stroke = when {
                                active -> LoginInk
                                index < code.length -> LoginInk.copy(alpha = .28f)
                                else -> loginDivider
                            }
                            Box(Modifier.weight(1f).heightIn(min = 58.dp).graphicsLayer {
                                scaleX = if (index == animatedDigit) digitScale.value else 1f
                                scaleY = scaleX
                            }.background(loginFieldSurface(active), shape)
                                .border(if (active) 1.5.dp else 1.dp, stroke, shape), contentAlignment = Alignment.Center) {
                                Text(code.getOrNull(index)?.toString().orEmpty(), color = LoginInk, fontSize = 26.sp, fontWeight = FontWeight.SemiBold,
                                    textAlign = TextAlign.Center, style = LobsterContentTypography.bodyLarge)
                            }
                            if (index < 5) Spacer(Modifier.width(8.dp))
                        }
                    }
                }
            })
        Row(Modifier.fillMaxWidth().padding(top = 18.dp), horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = onResend, enabled = seconds == 0 && !busy, contentPadding = PaddingValues(0.dp),
                colors = ButtonDefaults.textButtonColors(contentColor = if (isLobsterInDarkTheme()) Color(0xFF409CFF) else Color(0xFF0066D6),
                    disabledContentColor = if (isLobsterInDarkTheme()) Color(0xFF687085) else Color(0xFF8A8F9E))) {
                // Keep countdown updates immediate and digit widths stable.
                Text(if (seconds > 0) { if (L10n.languageTag.startsWith("en")) "Resend in ${seconds}s" else "${seconds}s后重发" } else L10n.source("重新获取"),
                    style = LobsterTypography.SecondaryBody)
            }
            TextButton(onClick = onHelp, contentPadding = PaddingValues(0.dp)) { Text(L10n.source("帮助"), color = LoginSecondary,
                style = LobsterTypography.SecondaryBody) }
        }
        if (busy) LobsterActivityIndicator(Modifier.padding(top = 18.dp).align(Alignment.CenterHorizontally))
        error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(top = 18.dp), style = LobsterTypography.SecondaryBody) }
    }
}

@Composable
internal fun LoginWelcome(language: AppLanguage, pageHeight: Dp, compact: Boolean,
                          largeText: Boolean, motionPaused: Boolean, playEntrance: Boolean = false) {
    fun t(value: String) = L10n.source(value, language)
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        LoginBrandLogo(Modifier.size(68.dp).loginEntrance(playEntrance, 10, 0), running = !motionPaused, halo = true)
        Spacer(Modifier.height(14.dp))
        Text("LobsterAI", color = LoginInk, fontSize = 23.sp, letterSpacing = (-.6).sp, fontWeight = FontWeight.Bold,
            maxLines = 1, modifier = Modifier.padding(horizontal = 24.dp))
        Spacer(Modifier.height(12.dp))
        LoginEyebrow(t("百万用户都喜欢的办公 Agent"), !motionPaused, Modifier.loginEntrance(playEntrance, 8, 50))
        Spacer(Modifier.height(if (compact) 20.dp else if (pageHeight >= 760.dp) 38.dp else 28.dp))
        BoxWithConstraints(Modifier.padding(horizontal = 16.dp).widthIn(max = 380.dp).fillMaxWidth()) {
            LoginCapabilityCarousel(
                modifier = Modifier.fillMaxWidth().loginEntrance(playEntrance, 12, 100),
                width = maxWidth, compact = compact, largeText = largeText,
                paused = motionPaused, language = language,
            )
        }
    }
}
