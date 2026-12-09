package com.youdao.lobsterai

import android.view.View
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.composed
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.*
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlin.math.roundToInt

@Stable
internal class SessionListDeletionActions(
    val scopeKey: Any?,
    val unavailableReason: (RemoteSessionSummary) -> String?,
    val delete: (RemoteSessionSummary) -> Unit,
    val analyticsEntry: String = "history",
    val confirmationMessage: String? = null,
)
internal val LocalSessionListDeletionActions = compositionLocalOf<SessionListDeletionActions?> { null }

internal fun sessionLiftedColor(dark: Boolean) = Color(if (dark) 0xFF1E222E else 0xFFFFFFFF)
internal fun sessionLiftedBorderColor(dark: Boolean) = Color(if (dark) 0xFF33384A else 0xFFE5E7EE)
internal fun sessionLiftedIconColor(dark: Boolean) = Color(if (dark) 0xFF252936 else 0xFFF3F4F8)
internal fun sessionLiftedIconBorder(dark: Boolean) = Color(if (dark) 0xFF33384A else 0xFFE5E7EE)
private fun sessionListMenuSurfaceColor(dark: Boolean) = Color(if (dark) 0xFF1E222E else 0xFFFFFFFF)
private fun sessionListMenuBorderColor(dark: Boolean) = Color(if (dark) 0xFF33384A else 0xFFE5E7EE)
private fun sessionListMenuPressedColor(dark: Boolean) = Color(if (dark) 0xFF282D3D else 0xFFF4F5F9)

/** Same native click/scroll arbitration and stationary pressed feedback as homeClickable. */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
private fun Modifier.sessionClickable(onClick: () -> Unit, onLongClick: () -> Unit): Modifier = composed {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    graphicsLayer { alpha = if (pressed) 0.7f else 1f }.combinedClickable(
        interactionSource = interaction, indication = null, role = Role.Button,
        onLongClickLabel = "任务操作", onLongClick = onLongClick, onClick = onClick)
}

/** The source remains in place. Only the preview is raised; opening it never selects or reads a task. */
@Composable
internal fun SessionListActionItem(
    session: RemoteSessionSummary?, modifier: Modifier = Modifier,
    cornerRadius: Dp = 12.dp,
    menuLeadingOffset: Dp = 0.dp,
    onClick: () -> Unit, content: @Composable (Modifier, Boolean) -> Unit,
) {
    val actions = LocalSessionListDeletionActions.current
    if (session == null || actions == null) {
        Box(modifier) { content(Modifier.homeClickable(onClick = onClick), false) }
        return
    }
    val configuration = LocalConfiguration.current
    val density = LocalDensity.current
    // Close on navigation, account/connection/device changes, rotation, resizing or font changes.
    key(session.deviceId, session.id, actions.scopeKey, configuration.screenWidthDp,
        configuration.screenHeightDp, density.fontScale, isLobsterInDarkTheme()) {
        var bounds by remember { mutableStateOf<Rect?>(null) }
        var viewport by remember { mutableStateOf(Rect.Zero) }
        var menu by remember { mutableStateOf(false) }
        var confirmation by remember { mutableStateOf(false) }
        val view = LocalView.current
        val haptics = LocalHapticFeedback.current
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        DisposableEffect(lifecycle) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_STOP) { menu = false; confirmation = false }
            }
            lifecycle.addObserver(observer)
            onDispose { lifecycle.removeObserver(observer) }
        }
        Box(modifier) {
            content(Modifier.onGloballyPositioned { coordinates ->
                val next = coordinates.screenBounds(view)
                // Refreshes/removals can reflow a list while the modal is open.
                if (menu && bounds != next) menu = false
                bounds = next
                val visible = android.graphics.Rect()
                view.getWindowVisibleDisplayFrame(visible)
                val nextViewport = Rect(visible.left.toFloat(), visible.top.toFloat(), visible.right.toFloat(), visible.bottom.toFloat())
                if (menu && viewport != nextViewport) menu = false
                viewport = nextViewport
            }.sessionClickable(onClick, onLongClick = {
                if (bounds?.isEmpty == false && !viewport.isEmpty) {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    menu = true
                    AppAnalytics.record(RLogAction.HISTORY, "operation" to "open_menu", "entry" to actions.analyticsEntry)
                }
            }), false)
        }
        if (menu) bounds?.let { anchor ->
            SessionListMenu(anchor, viewport, cornerRadius, menuLeadingOffset, actions.unavailableReason(session),
                onDismiss = { menu = false }, onDelete = { menu = false; confirmation = true },
                preview = { content(Modifier, true) })
        }
        if (confirmation) {
            RemoteSessionDeleteConfirmation(session, busy = false, message = actions.confirmationMessage,
                onDismiss = { confirmation = false },
                onDelete = { confirmation = false; actions.delete(session) })
        }
    }
}

private fun LayoutCoordinates.screenBounds(view: View): Rect {
    val screen = IntArray(2)
    val window = IntArray(2)
    view.getLocationOnScreen(screen)
    view.getLocationInWindow(window)
    val start = positionInWindow() + Offset((screen[0] - window[0]).toFloat(), (screen[1] - window[1]).toFloat())
    return Rect(start, androidx.compose.ui.geometry.Size(size.width.toFloat(), size.height.toFloat()))
}

@Composable
private fun SessionListMenu(
    anchor: Rect, viewport: Rect, cornerRadius: Dp, menuLeadingOffset: Dp, unavailableReason: String?,
    onDismiss: () -> Unit, onDelete: () -> Unit, preview: @Composable () -> Unit,
) {
    val dark = isLobsterInDarkTheme()
    var visible by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { visible = true }
    val menuScale by animateFloatAsState(
        targetValue = if (visible) 1f else 0.94f,
        animationSpec = spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMedium),
        label = "sessionListMenuScale",
    )
    val previewScale by animateFloatAsState(
        targetValue = if (visible) 1.012f else 1f,
        animationSpec = spring(dampingRatio = 0.86f, stiffness = Spring.StiffnessMedium),
        label = "sessionListPreviewScale",
    )
    val contentAlpha by animateFloatAsState(
        targetValue = if (visible) 1f else 0f,
        animationSpec = tween(durationMillis = 150),
        label = "sessionListMenuAlpha",
    )
    // One modal window owns outside touches and Back. Its dim is the only scrim (no double darkening).
    LobsterDialog(onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
        dimAmount = if (dark) 0.48f else 0.14f) {
        val view = LocalView.current
        var origin by remember { mutableStateOf(Offset.Zero) }
        Box(Modifier.fillMaxSize().onGloballyPositioned { origin = it.screenBounds(view).topLeft }
            .semantics { paneTitle = "任务操作" }) {
            Box(Modifier.matchParentSize().pointerInput(onDismiss) { detectTapGestures { onDismiss() } })
            SubcomposeLayout(Modifier.fillMaxSize()) { constraints ->
                val margin = 12.dp.roundToPx()
                // Dialogs can inherit consumed Compose insets and have a status-bar offset.
                // Use the source window's visible frame (also handles IME/multi-window), then
                // convert that screen rectangle into this dialog's coordinates exactly once.
                val safe = Rect(
                    maxOf(viewport.left - origin.x, 0f) + margin,
                    maxOf(viewport.top - origin.y, 0f) + margin,
                    minOf(viewport.right - origin.x, constraints.maxWidth.toFloat()) - margin,
                    minOf(viewport.bottom - origin.y, constraints.maxHeight.toFloat()) - margin)
                val rowWidth = anchor.width.roundToInt().coerceIn(1, safe.width.toInt().coerceAtLeast(1))
                val targetMenuWidth = if (!unavailableReason.isNullOrBlank()) 204.dp else 152.dp
                val menuWidth = minOf((targetMenuWidth * fontScale).roundToPx(), rowWidth)
                val menu = subcompose("menu") {
                    SessionListMenuSurface(dark) {
                        SessionListDeleteMenuRow(dark, unavailableReason == null, unavailableReason, onDelete)
                    }
                }.single().measure(Constraints.fixedWidth(menuWidth).copy(maxHeight = safe.height.toInt().coerceAtLeast(1)))
                val gap = 8.dp.roundToPx()
                val previewHeight = (safe.height.toInt() - menu.height - gap).coerceAtLeast(1)
                val rowShape = RoundedCornerShape(cornerRadius)
                val row = subcompose("preview") {
                    Box(Modifier.homeSoftShadow(cornerRadius,
                        Color.Black.copy(alpha = if (dark) 0.42f else 0.12f), 12.dp, 4.dp)
                        .clip(rowShape)
                        .background(sessionLiftedColor(dark))
                        .border(0.5.dp, sessionLiftedBorderColor(dark), rowShape)
                        // Consume preview taps rather than treating them as an outside dismissal/navigation.
                        .pointerInput(Unit) { detectTapGestures { } }) {
                        Column(Modifier.verticalScroll(rememberScrollState())) { preview() }
                    }
                }.single().measure(Constraints(minWidth = rowWidth, maxWidth = rowWidth, maxHeight = previewHeight))
                val positions = sessionListMenuPlacement(anchor.translate(-origin), safe,
                    row.width.toFloat(), row.height.toFloat(), menu.width.toFloat(), menu.height.toFloat(),
                    gap.toFloat(), menuLeadingOffset.toPx())
                layout(constraints.maxWidth, constraints.maxHeight) {
                    row.placeWithLayer(positions.rowX.roundToInt(), positions.rowY.roundToInt()) {
                        scaleX = previewScale
                        scaleY = previewScale
                        alpha = contentAlpha
                    }
                    menu.placeWithLayer(positions.menuX.roundToInt(), positions.menuY.roundToInt()) {
                        transformOrigin = TransformOrigin(0.5f, if (positions.above) 1f else 0f)
                        scaleX = menuScale
                        scaleY = menuScale
                        alpha = contentAlpha
                    }
                }
            }
        }
    }
}

@Composable
private fun SessionListMenuSurface(dark: Boolean, content: @Composable () -> Unit) {
    val menuShape = RoundedCornerShape(12.dp)
    Box(
        Modifier
            .fillMaxWidth()
            .homeSoftShadow(12.dp, Color.Black.copy(alpha = if (dark) 0.44f else 0.14f), 14.dp, 6.dp),
    ) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .border(BorderStroke(0.5.dp, sessionListMenuBorderColor(dark)), menuShape),
            shape = menuShape,
            color = sessionListMenuSurfaceColor(dark),
            tonalElevation = 0.dp,
        ) {
            content()
        }
    }
}

@Composable
private fun SessionListDeleteMenuRow(dark: Boolean, enabled: Boolean, unavailableReason: String?, onClick: () -> Unit) {
    val dangerColor = if (dark) LobsterColors.DarkAccountDeletionDanger else LobsterColors.AccountDeletionDanger
    val foreground = if (enabled) dangerColor else drawerPalette().secondary
    val minimumRowHeight = 44.dp * LocalDensity.current.fontScale
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = minimumRowHeight)
                .background(if (pressed && enabled) sessionListMenuPressedColor(dark) else Color.Transparent)
                .clickable(interactionSource = interaction, indication = null, enabled = enabled, onClick = onClick)
                .semantics { if (unavailableReason != null) stateDescription = unavailableReason }
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(Modifier.width(20.dp), contentAlignment = Alignment.CenterStart) {
                LobsterIcon(LobsterIconName.Trash, 17.dp, tint = foreground)
            }
            Text("删除", color = foreground, style = LobsterTypography.Emphasis)
        }
        if (!enabled && !unavailableReason.isNullOrBlank()) {
            Text(
                unavailableReason,
                color = drawerPalette().secondary,
                style = LobsterTypography.Caption,
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 10.dp),
            )
        }
    }
}
