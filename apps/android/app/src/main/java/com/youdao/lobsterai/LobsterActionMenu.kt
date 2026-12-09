package com.youdao.lobsterai

import android.app.Activity
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.*
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.window.DialogWindowProvider
import kotlin.math.roundToInt

/** Sample the host window, excluding the popup itself. A reduced-resolution sample keeps
 * the moving menu's glyphs sharp while softening the page visible through its material. */
private fun averageMenuBackdrop(source: Bitmap): ImageBitmap {
    // PixelCopy scales using point samples. Average each tile before interpolating the
    // material so isolated text strokes cannot turn into large dark or colored spots.
    val w = source.width
    val h = source.height
    val pixels = IntArray(w * h)
    source.getPixels(pixels, 0, w, 0, 0, w, h)
    val tile = 10
    val columns = (w + tile - 1) / tile
    val rows = (h + tile - 1) / tile
    val averaged = IntArray(columns * rows)
    for (row in 0 until rows) for (column in 0 until columns) {
        val left = column * w / columns
        val right = (column + 1) * w / columns
        val top = row * h / rows
        val bottom = (row + 1) * h / rows
        var a = 0
        var r = 0
        var g = 0
        var b = 0
        for (y in top until bottom) for (x in left until right) {
            val argb = pixels[y * w + x]
            a += argb ushr 24
            r += (argb ushr 16) and 255
            g += (argb ushr 8) and 255
            b += argb and 255
        }
        val count = (bottom - top) * (right - left)
        averaged[row * columns + column] = android.graphics.Color.argb(a / count, r / count, g / count, b / count)
    }
    return Bitmap.createBitmap(averaged, columns, rows, Bitmap.Config.ARGB_8888).asImageBitmap()
}

internal fun Modifier.menuMaterial(host: View, dark: Boolean, deviceMenu: Boolean = false): Modifier = composed {
    val window = remember(host) {
        generateSequence(host) { it.parent as? View }.filterIsInstance<DialogWindowProvider>().firstOrNull()?.window
            ?: generateSequence(host.context) { (it as? ContextWrapper)?.baseContext }.filterIsInstance<Activity>().firstOrNull()?.window
    }
    var bounds by remember { mutableStateOf<Rect?>(null) }
    var image by remember { mutableStateOf<ImageBitmap?>(null) }
    val sampleSpacing = with(LocalDensity.current) { 1.dp.toPx().coerceAtLeast(1f) }
    DisposableEffect(bounds, window, sampleSpacing) {
        val rect = bounds
        var active = true
        if (Build.VERSION.SDK_INT >= 26 && rect != null && !rect.isEmpty && window != null && window.decorView.isAttachedToWindow) {
            val sample = Bitmap.createBitmap((rect.width() / sampleSpacing).roundToInt().coerceAtLeast(1),
                (rect.height() / sampleSpacing).roundToInt().coerceAtLeast(1), Bitmap.Config.ARGB_8888)
            try {
                PixelCopy.request(window, rect, sample, { result ->
                    if (active && result == PixelCopy.SUCCESS) image = averageMenuBackdrop(sample)
                    sample.recycle()
                }, Handler(Looper.getMainLooper()))
            } catch (_: IllegalArgumentException) {
                sample.recycle()
                // A dismissed dialog or an unavailable window surface uses the solid material.
            }
        }
        onDispose { active = false }
    }
    val fallback = when {
        deviceMenu && dark -> Color(0xFF202020)
        deviceMenu -> Color.White
        dark -> Color(0xFF343439)
        else -> Color(0xFFF5F3F3)
    }
    this.onGloballyPositioned { coordinates ->
        if (window == null || Build.VERSION.SDK_INT < 26) return@onGloballyPositioned
        val decor = window.decorView
        val origin = IntArray(2)
        decor.getLocationOnScreen(origin)
        val position = coordinates.positionOnScreen()
        if (!position.x.isFinite() || !position.y.isFinite()) return@onGloballyPositioned
        val x = position.x.roundToInt() - origin[0]
        val y = position.y.roundToInt() - origin[1]
        bounds = Rect(x, y, x + coordinates.size.width, y + coordinates.size.height)
            .takeIf { it.intersect(0, 0, decor.width, decor.height) }
    }.drawBehind {
        drawRect(fallback)
        image?.let {
            drawImage(it, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
                filterQuality = FilterQuality.Medium)
            drawRect(fallback.copy(alpha = if (dark) .80f else .78f))
        }
    }
}

private val LocalDeviceMenu = staticCompositionLocalOf { false }

@Composable
internal fun LobsterActionMenu(
    expanded: Boolean,
    onDismissRequest: () -> Unit,
    modifier: Modifier = Modifier,
    offset: DpOffset = DpOffset.Zero,
    positionProvider: PopupPositionProvider? = null,
    drawerFilterWidth: androidx.compose.ui.unit.Dp? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val host = LocalView.current
    val dark = isLobsterInDarkTheme()
    val filter = drawerFilterWidth != null
    val shape = RoundedCornerShape(if (filter) 16.dp else 26.dp)
    val border = BorderStroke(if (filter) .5.dp else .75.dp, if (dark) Color.White.copy(alpha = .20f) else Color(0xFF0F172A).copy(alpha = .14f))
    val deviceMenu = !filter && positionProvider is DeviceMenuPosition
    val body = modifier.width(drawerFilterWidth ?: if (deviceMenu) 250.dp else 240.dp).menuMaterial(host, dark, deviceMenu)
    if (positionProvider == null) {
        DropdownMenu(expanded, onDismissRequest, modifier = body, offset = offset, shape = shape,
            containerColor = Color.Transparent, tonalElevation = 0.dp, shadowElevation = 7.dp, border = border, content = content)
    } else {
        val visibility = remember { MutableTransitionState(false) }
        visibility.targetState = expanded
        val transition = rememberTransition(visibility, label = "Device menu")
        val opacity by transition.animateFloat({ tween(if (targetState) 85 else 110) }, label = "Opacity") { if (it) 1f else 0f }
        val scale by transition.animateFloat({ tween(if (filter && targetState) 240 else if (targetState) 150 else 110) }, label = "Scale") {
            when {
                it -> 1f
                !filter -> .88f
                expanded -> .90f
                else -> .95f
            }
        }
        if (!visibility.currentState && !expanded && visibility.isIdle) return
        val trailing = if (LocalLayoutDirection.current == LayoutDirection.Ltr) 1f else 0f
        val maxHeight = (LocalConfiguration.current.screenHeightDp.dp - 32.dp).coerceAtLeast(1.dp)
        Popup(positionProvider, onDismissRequest, PopupProperties(focusable = expanded)) {
            Surface(modifier = Modifier.graphicsLayer {
                alpha = opacity
                scaleX = scale
                scaleY = scale
                transformOrigin = TransformOrigin(trailing, if ((positionProvider as? DeviceMenuPosition)?.opensAbove == true) 1f else 0f)
            }, shape = shape, color = Color.Transparent, shadowElevation = if (filter) 18.dp else 7.dp, border = border) {
                CompositionLocalProvider(LocalDeviceMenu provides deviceMenu) {
                    Column(body.heightIn(max = maxHeight).verticalScroll(rememberScrollState()).padding(vertical = if (filter) 6.dp else 8.dp),
                        content = content)
                }
            }
        }
    }
}

@Composable
internal fun LobsterActionMenuItem(
    label: String, icon: LobsterIconName? = null, enabled: Boolean = true,
    destructive: Boolean = false, onClick: () -> Unit,
) {
    val deviceMenu = LocalDeviceMenu.current
    val dark = isLobsterInDarkTheme()
    val color = when {
        !enabled -> drawerPalette().tertiary
        deviceMenu && destructive -> if (dark) Color(0xFFFF5158) else Color(0xFFFF343D)
        deviceMenu -> if (dark) Color.White else Color.Black
        !destructive -> drawerPalette().primary
        isLobsterInDarkTheme() -> LobsterColors.DarkAccountDeletionDanger
        else -> LobsterColors.AccountDeletionDanger
    }
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick)
        .heightIn(min = 46.dp).padding(horizontal = if (deviceMenu) 32.dp else 20.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(if (deviceMenu) 16.dp else 14.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null && deviceMenu) {
            // Keep label alignment fixed while matching each symbol's visible bounds.
            val symbolSize = when (icon) {
                LobsterIconName.DeviceMenuUse -> 21.25.dp
                LobsterIconName.RecoveryHelp -> 20.5.dp
                else -> 22.dp
            }
            Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
                LobsterIcon(icon, symbolSize, tint = color,
                    modifier = if (icon == LobsterIconName.SystemTrash) Modifier.graphicsLayer { scaleY = 1.05f } else Modifier)
            }
        } else if (icon != null) LobsterIcon(icon, 20.dp, tint = color)
        Text(label, color = color, style = if (deviceMenu) LobsterTypography.Body.copy(fontSize = 17.sp) else LobsterTypography.Body)
    }
}

@Composable
internal fun LobsterActionMenuDivider() {
    HorizontalDivider(Modifier.padding(horizontal = if (LocalDeviceMenu.current) 24.dp else 16.dp, vertical = if (LocalDeviceMenu.current) 9.dp else 4.dp), thickness = .5.dp,
        color = drawerPalette().primary.copy(alpha = .14f))
}
