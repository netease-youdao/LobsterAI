package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import kotlin.math.ceil

/** Same stationary 70% pressed treatment as iOS HomeRecentTaskButtonStyle.
 * Foundation retains native focus, accessibility, touch expansion and cancellation. */
internal fun Modifier.homeClickable(
    enabled: Boolean = true,
    onClickLabel: String? = null,
    onClick: () -> Unit,
): Modifier = composed {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    graphicsLayer { alpha = if (pressed && enabled) 0.7f else 1f }
        .clickable(interactionSource = interaction, indication = null, enabled = enabled,
            role = Role.Button, onClickLabel = onClickLabel, onClick = onClick)
}

/** A cached software alpha mask gives API 24+ the same soft shadow geometry.
 * Elevation cannot express separate blur and vertical offset. Focus crossfades
 * two cached masks in the draw phase instead of allocating a bitmap each frame. */
internal fun Modifier.homeSoftShadow(
    cornerRadius: Dp,
    color: Color,
    radius: Dp,
    offsetY: Dp,
    focusedRadius: Dp = radius,
    focusedOffsetY: Dp = offsetY,
    focusedColor: Color = color,
    focusProgress: () -> Float = { 0f },
): Modifier = composed {
    val currentProgress = rememberUpdatedState(focusProgress)
    // Keep the draw-cache block stable across draft/selection recompositions.
    val shadowModifier = remember(cornerRadius, color, focusedColor, radius, offsetY, focusedRadius, focusedOffsetY) {
        Modifier.drawWithCache {
            fun mask(blur: Dp, offset: Dp): Pair<androidx.compose.ui.graphics.ImageBitmap, Offset> {
                val blurPx = blur.toPx()
                // Three blur radii leave the faint tail clear of the bitmap boundary.
                val inset = ceil(blurPx * 3).toInt()
                val bitmap = Bitmap.createBitmap(
                    ceil(size.width).toInt().coerceAtLeast(1) + inset * 2,
                    ceil(size.height).toInt().coerceAtLeast(1) + inset * 2,
                    Bitmap.Config.ALPHA_8,
                )
                val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                    this.color = android.graphics.Color.WHITE
                    maskFilter = BlurMaskFilter(blurPx.coerceAtLeast(0.1f), BlurMaskFilter.Blur.NORMAL)
                }
                val corner = cornerRadius.toPx().coerceAtMost(size.minDimension / 2)
                Canvas(bitmap).drawRoundRect(inset.toFloat(), inset.toFloat(),
                    inset + size.width, inset + size.height, corner, corner, paint)
                return bitmap.asImageBitmap() to Offset(-inset.toFloat(), -inset + offset.toPx())
            }
            val resting = mask(radius, offsetY)
            val focused = if (radius == focusedRadius && offsetY == focusedOffsetY) resting
                else mask(focusedRadius, focusedOffsetY)
            val tint = ColorFilter.tint(color)
            val focusedTint = ColorFilter.tint(focusedColor)
            onDrawBehind {
                val progress = currentProgress.value().coerceIn(0f, 1f)
                drawImage(resting.first, resting.second, alpha = if (focused === resting && focusedColor == color) 1f else 1f - progress, colorFilter = tint)
                if ((focused !== resting || focusedColor != color) && progress > 0f) drawImage(focused.first, focused.second, alpha = progress, colorFilter = focusedTint)
            }
        }
    }
    this.then(shadowModifier)
}
