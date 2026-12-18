package com.youdao.lobsterai

import android.os.Build
import android.util.Log
import android.view.View
import android.view.WindowManager
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat

@Composable
internal fun LobsterSheetCloseButton(
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) = LobsterSheetIconButton(LobsterIconName.Close, description, onClick, modifier, enabled)

@Composable
internal fun LobsterSheetIconButton(
    icon: LobsterIconName,
    description: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    progressing: Boolean = false,
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = modifier.size(44.dp).semantics { contentDescription = description }) {
        val rim = if (isLobsterInDarkTheme()) Color.White.copy(alpha = .24f) else Color(0xFF0F172A).copy(alpha = .18f)
        Box(Modifier.size(38.dp).glassControl(border = BorderStroke(1.dp, rim)), contentAlignment = Alignment.Center) {
            if (progressing) LobsterActivityIndicator(Modifier.size(15.dp))
            else LobsterIcon(icon, 15.5.dp, contentDescription = null,
                tint = titleTextColor().copy(alpha = if (enabled) 1f else .42f))
        }
    }
}

/** Configure the actual dialog window, not the activity behind it. Material
 * bottom sheets draw their own scrim and must not receive this second dim layer. */
@Composable
private fun ModalWindowDim(amount: Float) {
    val view = LocalView.current
    val background = MaterialTheme.colorScheme.background
    val lightBars = Color.Black.copy(alpha = amount).compositeOver(background).luminance() > .179f
    // Keyed to the window and theme: never update WindowManager on each recomposition.
    DisposableEffect(view, amount, lightBars) {
        val window = generateSequence(view) { it.parent as? View }
            .filterIsInstance<DialogWindowProvider>().firstOrNull()?.window
        if (window == null) {
            // Keep platform defaults if a future Compose version changes the hierarchy.
            Log.w("LobsterRenderer", "modal_dim_unavailable; using platform default")
        } else {
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = lightBars
                isAppearanceLightNavigationBars = lightBars
            }
            val attributes = window.attributes
            val dimFlag = WindowManager.LayoutParams.FLAG_DIM_BEHIND
            // A zero-dim window must let Android keep the scrim of any dialog underneath.
            val flags = if (amount > 0f) attributes.flags or dimFlag else attributes.flags and dimFlag.inv()
            if (attributes.flags != flags || attributes.dimAmount != amount) {
                attributes.flags = flags
                attributes.dimAmount = amount
                window.attributes = attributes
            }
            Log.d("LobsterRenderer", "modal_dim_applied alpha=$amount")
        }
        // This window belongs to the dialog; Android disposes it with the composition.
        onDispose { }
    }
}

/** A Compose dialog creates a new Android window with system configuration locals.
 * Retain app overrides inside its slots; Material still owns layout and gestures. */
@Composable
private fun retainedModalContent(content: @Composable () -> Unit): @Composable () -> Unit {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    return { CompositionLocalProvider(LocalConfiguration provides configuration, LocalDensity provides density, content = content) }
}

/** Bounded lifecycle breadcrumbs; no per-frame logging or retained window references. */
@Composable
private fun ModalLifecycle(kind: String) {
    DisposableEffect(kind) {
        Log.d("LobsterRenderer", "modal_open kind=$kind")
        onDispose { Log.d("LobsterRenderer", "modal_close kind=$kind") }
    }
}

@Composable
internal fun LobsterDialog(
    onDismissRequest: () -> Unit,
    properties: DialogProperties = DialogProperties(),
    dimAmount: Float? = null,
    content: @Composable () -> Unit,
) {
    val dim = dimAmount ?: modalScrimColor().alpha
    Dialog(onDismissRequest = onDismissRequest, properties = properties,
        content = retainedModalContent {
            ModalLifecycle("dialog")
            ModalWindowDim(dim)
            content()
        })
}

@Composable
internal fun LobsterFullScreenDialog(onDismissRequest: () -> Unit, revealBehind: Boolean = false,
    backgroundColor: Color = MaterialTheme.colorScheme.background, dimAmount: Float = 0f, content: @Composable () -> Unit) {
    val dark = isLobsterInDarkTheme()
    // Measure against the MATCH_PARENT window below. Compose 1.7's non-default width
    // path caps height at screenHeightDp, which excludes system bars on older Android.
    LobsterDialog(onDismissRequest, DialogProperties(decorFitsSystemWindows = false), dimAmount = dimAmount) {
        val dialogView = LocalView.current
        val surfaceColor = if (revealBehind) android.graphics.Color.TRANSPARENT else backgroundColor.toArgb()
        DisposableEffect(dialogView, dark, surfaceColor, dimAmount) {
            // LocalView can be nested more than one level below DialogLayout.
            val window = generateSequence(dialogView) { it.parent as? android.view.View }
                .filterIsInstance<DialogWindowProvider>().firstOrNull()?.window
            window?.let { window ->
                // Some OEM dialogs otherwise retain a status-bar origin while measuring full height.
                window.addFlags(android.view.WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                    android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
                window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS or
                    android.view.WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION)
                // OEM floating windows may leave their system-bar regions outside
                // Compose's measured content. Paint those regions with the page surface.
                window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(surfaceColor))
                @Suppress("DEPRECATION")
                window.statusBarColor = android.graphics.Color.TRANSPARENT
                @Suppress("DEPRECATION")
                window.navigationBarColor = android.graphics.Color.TRANSPARENT
                if (android.os.Build.VERSION.SDK_INT >= 29) {
                    window.isStatusBarContrastEnforced = false
                    window.isNavigationBarContrastEnforced = false
                }
                window.attributes = window.attributes.apply {
                    width = android.view.WindowManager.LayoutParams.MATCH_PARENT
                    height = android.view.WindowManager.LayoutParams.MATCH_PARENT
                    if (android.os.Build.VERSION.SDK_INT >= 30) setFitInsetsTypes(0)
                    if (android.os.Build.VERSION.SDK_INT >= 28) layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
                androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)
                if (dimAmount == 0f) WindowCompat.getInsetsController(window, dialogView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            onDispose { }
        }
        content()
    }
}

@Composable
internal fun LobsterAlertDialog(
    onDismissRequest: () -> Unit,
    confirmButton: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    dismissButton: @Composable (() -> Unit)? = null,
    title: @Composable (() -> Unit)? = null,
    text: @Composable (() -> Unit)? = null,
) {
    val dim = modalScrimColor().alpha
    val shape = RoundedCornerShape(24.dp)
    AlertDialog(
        onDismissRequest = onDismissRequest,
        confirmButton = retainedModalContent {
            ModalLifecycle("alert")
            ModalWindowDim(dim)
            confirmButton()
        },
        shape = shape,
        modifier = modifier.border(0.5.dp, modalBorderColor(), shape),
        dismissButton = dismissButton?.let { retainedModalContent(it) },
        title = title?.let { slot -> retainedModalContent { ProvideTextStyle(LobsterTypography.SectionTitle, slot) } },
        text = text?.let { slot -> retainedModalContent { ProvideTextStyle(LobsterTypography.Body, slot) } },
        containerColor = modalSurfaceColor(),
        tonalElevation = 0.dp,
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LobsterBottomSheet(
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    sheetState: SheetState = rememberModalBottomSheetState(),
    shape: Shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
    dragHandle: @Composable (() -> Unit)? = { BottomSheetDefaults.DragHandle() },
    containerColor: Color = modalSurfaceColor(),
    scrimColor: Color = Color.Black.copy(alpha = if (isLobsterInDarkTheme()) .50f else .20f),
    content: @Composable ColumnScope.() -> Unit,
) {
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    ModalLifecycle("sheet")
    ModalBottomSheet(
        onDismissRequest = onDismissRequest,
        // Material applies its slide offset after this modifier; a border here
        // would remain on the scrim. The opaque sheet surface provides separation.
        modifier = Modifier.windowInsetsPadding(
            WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)
        ).then(modifier),
        sheetState = sheetState,
        shape = shape,
        dragHandle = dragHandle?.let { retainedModalContent(it) },
        containerColor = containerColor,
        contentColor = MaterialTheme.colorScheme.onSurface,
        tonalElevation = 0.dp,
        scrimColor = scrimColor,
        content = {
            CompositionLocalProvider(LocalConfiguration provides configuration, LocalDensity provides density) {
                SheetSystemBars(containerColor, scrimColor)
                Column(Modifier.fillMaxWidth().sheetNavigationBackdrop(containerColor), content = content)
            }
        },
    )
}

/** Material moves the whole sheet down at its middle detent, including its content
 * insets. Keep scrolling rows out of the visible system keys while preserving
 * the sheet's own shape, gutters and the scrim outside it. */
@Composable
private fun Modifier.sheetNavigationBackdrop(color: Color): Modifier {
    val root = LocalView.current.rootView
    val density = LocalDensity.current
    val direction = LocalLayoutDirection.current
    val navigation = WindowInsets.navigationBars
    var origin by remember { mutableStateOf(Offset.Zero) }
    return onGloballyPositioned { origin = it.positionInWindow() }.drawWithContent {
        drawContent()
        val bottom = navigation.getBottom(density)
        if (bottom > 0) {
            val top = (root.height - bottom - origin.y).coerceIn(0f, size.height)
            drawRect(color, Offset(0f, top), Size(size.width, size.height - top))
        }
        val left = navigation.getLeft(density, direction)
        if (left > 0) drawRect(color, size = Size((left - origin.x).coerceIn(0f, size.width), size.height))
        val right = navigation.getRight(density, direction)
        if (right > 0) {
            val start = (root.width - right - origin.x).coerceIn(0f, size.width)
            drawRect(color, Offset(start, 0f), Size(size.width - start, size.height))
        }
    }
}

@Suppress("DEPRECATION")
@Composable
private fun SheetSystemBars(surface: Color, scrim: Color) {
    val view = LocalView.current
    val backdrop = scrim.compositeOver(MaterialTheme.colorScheme.background)
    DisposableEffect(view, surface, backdrop) {
        val window = generateSequence(view) { it.parent as? View }
            .filterIsInstance<DialogWindowProvider>().firstOrNull()?.window
        if (window != null) {
            window.statusBarColor = android.graphics.Color.TRANSPARENT
            window.navigationBarColor = if (Build.VERSION.SDK_INT >= 26) android.graphics.Color.TRANSPARENT
                else android.graphics.Color.DKGRAY
            if (Build.VERSION.SDK_INT >= 29) {
                window.isStatusBarContrastEnforced = false
                window.isNavigationBarContrastEnforced = false
            }
            WindowCompat.getInsetsController(window, window.decorView).apply {
                isAppearanceLightStatusBars = backdrop.luminance() > .179f
                isAppearanceLightNavigationBars = surface.luminance() > .179f
            }
        }
        onDispose { }
    }
}

/** Window dimming also covers system bars on devices that inset the Compose dialog content. */
@Composable
internal fun LobsterCenteredDialog(
    dismiss: () -> Unit,
    padding: PaddingValues,
    dimAmount: Float? = null,
    dismissOnClickOutside: Boolean = true,
    content: @Composable BoxWithConstraintsScope.() -> Unit,
) {
    LobsterFullScreenDialog(onDismissRequest = dismiss, revealBehind = true, dimAmount = dimAmount ?: modalScrimColor().alpha) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            if (dismissOnClickOutside) Box(Modifier.matchParentSize().pointerInput(dismiss) {
                detectTapGestures { dismiss() }
            })
            BoxWithConstraints(Modifier.safeDrawingPadding().padding(padding).pointerInput(Unit) {},
                contentAlignment = Alignment.Center, content = content)
        }
    }
}

@Composable
private fun ModalCard(modifier: Modifier, content: @Composable () -> Unit) {
    val shape = HomePanelShape(24.dp)
    Surface(modifier.homeSoftShadow(24.dp, Color.Black.copy(alpha = .28f * .65f), 22.dp, 10.dp)
        .homePanelBorder(shape, .5.dp, modalBorderColor()),
        shape = shape, color = modalSurfaceColor(), content = content)
}

/** Informational alerts share iOS's leading copy, generous insets and contained primary action. */
@Composable
internal fun LobsterNoticeDialog(title: String, message: String, dismiss: () -> Unit) {
    LobsterNoticeDialog(title, message, L10n.source("知道了"), dismiss = dismiss)
}

@Composable
internal fun LobsterNoticeDialog(title: String, message: String, confirmTitle: String,
    dismissOnClickOutside: Boolean = true, dimAmount: Float? = null, dismiss: () -> Unit) {
    // Read the activity's insets before entering the separate dialog window.
    val density = LocalDensity.current
    val systemBars = WindowInsets.systemBars
    val systemBarHeight = with(density) {
        (systemBars.getTop(density) + systemBars.getBottom(density)).toDp()
    }
    val viewportHeight = (LocalConfiguration.current.screenHeightDp.dp - systemBarHeight - 32.dp)
        .coerceAtLeast(160.dp)
    LobsterCenteredDialog(dismiss, PaddingValues(horizontal = 24.dp, vertical = 16.dp), dimAmount, dismissOnClickOutside) {
        ModalCard(Modifier.widthIn(max = 400.dp).fillMaxWidth().heightIn(max = minOf(maxHeight, viewportHeight))) {
            Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(20.dp)) {
                    Text(title, Modifier.fillMaxWidth().semantics { heading() },
                        textAlign = TextAlign.Start,
                        color = if (isLobsterInDarkTheme()) LobsterColors.DarkTitleText else LobsterColors.TitleText,
                        style = LobsterTypography.SectionTitle)
                    Text(message, Modifier.fillMaxWidth(), textAlign = TextAlign.Start,
                        color = MaterialTheme.colorScheme.onSurface, style = LobsterTypography.Body)
                }
                Button(onClick = dismiss, modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp),
                    shape = RoundedCornerShape(14.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    colors = primaryActionButtonColors()) {
                    Text(confirmTitle, textAlign = TextAlign.Center, style = LobsterTypography.ButtonLabel)
                }
            }
        }
    }
}

/** Shared compact confirmation used by login consent and storage maintenance. */
@Composable
internal fun LobsterCompactConfirmationDialog(title: String, cancelTitle: String, confirmTitle: String,
    onCancel: () -> Unit, onConfirm: () -> Unit, confirmEnabled: Boolean = true, dismissOnClickOutside: Boolean = true,
    confirmDestructive: Boolean = false, header: (@Composable () -> Unit)? = null,
    titleAlignment: TextAlign = TextAlign.Center,
    message: @Composable () -> Unit) {
    LobsterCenteredDialog(onCancel, PaddingValues(24.dp), dismissOnClickOutside = dismissOnClickOutside) {
        val height = maxHeight
        val horizontal = maxWidth >= 302.dp && LocalDensity.current.fontScale < 1.4f
        ModalCard(Modifier.widthIn(max = 340.dp).fillMaxWidth().heightIn(max = height)) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
                header?.invoke()
                Text(title, Modifier.fillMaxWidth().semantics { heading() }, textAlign = titleAlignment,
                    style = LobsterTypography.NavigationTitle,
                    color = if (isLobsterInDarkTheme()) LobsterColors.DarkTitleText else LobsterColors.TitleText)
                message()
                if (horizontal) Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    LobsterCompactDialogAction(cancelTitle, false, true, onCancel, Modifier.weight(1f), confirmDestructive)
                    LobsterCompactDialogAction(confirmTitle, true, confirmEnabled, onConfirm, Modifier.weight(1f), confirmDestructive)
                } else Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    LobsterCompactDialogAction(cancelTitle, false, true, onCancel, Modifier.fillMaxWidth(), confirmDestructive)
                    LobsterCompactDialogAction(confirmTitle, true, confirmEnabled, onConfirm, Modifier.fillMaxWidth(), confirmDestructive)
                }
            }
        }
    }
}

@Composable
private fun LobsterCompactDialogAction(label: String, primary: Boolean, enabled: Boolean,
    onClick: () -> Unit, modifier: Modifier, confirmDestructive: Boolean = false) {
    val dark = isLobsterInDarkTheme()
    val primarySurface = if (dark) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface
    val primaryText = if (dark) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText
    val secondarySurface = if (dark) LobsterColors.DarkModalButtonSurface else LobsterColors.ModalButtonSurface
    // Match iOS logout actions: equal surface capsules, with red reserved for confirmation.
    val containerColor = if (confirmDestructive) {
        if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
    } else if (primary) primarySurface else secondarySurface
    val contentColor = if (confirmDestructive && primary) LobsterColors.Notification
        else if (primary && !confirmDestructive) primaryText else MaterialTheme.colorScheme.onSurface
    Button(onClick = onClick, enabled = enabled, modifier = modifier.heightIn(min = 48.dp),
        shape = if (confirmDestructive) RoundedCornerShape(percent = 50) else RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
        colors = ButtonDefaults.buttonColors(containerColor = containerColor,
            contentColor = contentColor,
            disabledContainerColor = primaryActionDisabledSurface(),
            disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
        Text(label, style = LobsterTypography.ButtonLabel, textAlign = TextAlign.Center)
    }
}

/** Business confirmations share the consent dialog's geometry and action hierarchy. */
@Composable
internal fun LobsterConfirmationDialog(title: String, message: String? = null,
    cancelTitle: String, confirmTitle: String, onCancel: () -> Unit, onConfirm: () -> Unit,
    dismissOnClickOutside: Boolean = true, confirmDestructive: Boolean = false) {
    LobsterCompactConfirmationDialog(title, cancelTitle, confirmTitle, onCancel, onConfirm,
        dismissOnClickOutside = dismissOnClickOutside, confirmDestructive = confirmDestructive) {
        if (message != null) Text(message, Modifier.fillMaxWidth(), textAlign = TextAlign.Center,
            color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, lineHeight = 20.sp)
    }
}

/** Explicit primary style for the action slot of an informational alert. */
@Composable
internal fun LobsterPrimaryButton(onClick: () -> Unit, modifier: Modifier = Modifier,
    enabled: Boolean = true, content: @Composable RowScope.() -> Unit) {
    Button(onClick = onClick, modifier = modifier.heightIn(min = 48.dp), enabled = enabled,
        shape = RoundedCornerShape(12.dp), colors = primaryActionButtonColors(), content = content)
}

/** High-contrast floating toast card matching iOS commandToastView in both Light and Dark modes. */
@Composable
internal fun LobsterToastCard(message: String, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(12.dp)
    Surface(
        modifier = modifier
            .homeSoftShadow(12.dp, toastShadowColor(), 16.dp, 6.dp)
            .border(0.5.dp, toastBorderColor(), shape)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        shape = shape,
        color = toastSurfaceColor(),
        contentColor = toastTextColor(),
    ) {
        Text(
            text = message,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp),
            color = toastTextColor(),
            textAlign = TextAlign.Center,
            style = LobsterTypography.SecondaryBody,
        )
    }
}

/** Centered non-blocking toast overlay shared across MainActivity screens, aligned with iOS. */
@Composable
internal fun LobsterCenteredToastOverlay(message: String?, modifier: Modifier = Modifier) {
    var displayed by remember { mutableStateOf<String?>(null) }
    if (message != null) displayed = message
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        AnimatedVisibility(
            visible = message != null,
            enter = fadeIn(tween(200)) + scaleIn(tween(200), initialScale = 0.95f),
            exit = fadeOut(tween(200)) + scaleOut(tween(200), targetScale = 0.95f),
        ) {
            displayed?.let { text ->
                LobsterToastCard(
                    message = text,
                    modifier = Modifier.padding(horizontal = 40.dp).widthIn(max = 360.dp),
                )
            }
        }
    }
}
