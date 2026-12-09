package com.youdao.lobsterai

import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path as NativePath
import android.graphics.RectF
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import kotlin.math.roundToInt

@Composable
internal fun VoiceActionPill(
    modifier: Modifier, label: String, target: VoiceReleaseAction,
    action: VoiceReleaseAction, rotation: Float, dark: Boolean,
) {
    val selected = action == target
    val hasOtherSelection = action != VoiceReleaseAction.SEND && !selected
    val density = LocalDensity.current.density
    val selectedFill = if (target == VoiceReleaseAction.CANCEL) {
        if (dark) LobsterColors.DarkVoiceCancelSelectedSurface else LobsterColors.VoiceCancelSelectedSurface
    } else {
        if (dark) LobsterColors.DarkVoiceEditSelectedSurface else LobsterColors.VoiceEditSelectedSurface
    }
    val surface by animateColorAsState(if (selected) selectedFill else if (dark)
        Color(0xFF454D73).copy(alpha = if (hasOtherSelection) 0.78f else 1f)
        else Color.White.copy(alpha = if (hasOtherSelection) 0.56f else 0.74f), tween(200), label = "voice-arc-surface")
    val foreground by animateColorAsState(if (selected) Color.White else if (dark) Color(0xFFE2E5F2)
        else Color(0.25f, 0.28f, 0.36f), tween(200), label = "voice-arc-text")
    val border by animateColorAsState(Color.White.copy(alpha = if (selected) 0.16f else if (dark) 0.12f else 0.05f),
        tween(200), label = "voice-arc-border")
    val scale by animateFloatAsState(if (selected) 1.04f else 1f, tween(200), label = "voice-arc-scale")
    BoxWithConstraints(modifier.height(VoiceRecordingLayout.ACTION_HEIGHT.dp)
        .graphicsLayer(rotationZ = rotation, scaleX = scale, scaleY = scale)) {
        val widthPx = with(LocalDensity.current) { maxWidth.toPx() }
        val heightPx = with(LocalDensity.current) { maxHeight.toPx() }
        val geometry = remember(widthPx, heightPx, density, target) {
            VoiceArcGeometry(widthPx, heightPx, density, target == VoiceReleaseAction.EDIT)
        }
        val band = remember(geometry) {
            val line = NativePath().apply {
                moveTo(geometry.start.x, geometry.start.y)
                quadTo(geometry.control.x, geometry.control.y, geometry.end.x, geometry.end.y)
            }
            val path = NativePath()
            Paint(Paint.ANTI_ALIAS_FLAG).apply {
                style = Paint.Style.STROKE
                strokeWidth = geometry.thickness
                strokeCap = Paint.Cap.ROUND
            }.getFillPath(line, path)
            if (geometry.mirrored) path.transform(Matrix().apply { setScale(-1f, 1f); postTranslate(widthPx, 0f) })
            path
        }
        val pose = remember(geometry, band, rotation, scale) {
            val transformed = NativePath(band)
            transformed.transform(Matrix().apply {
                setScale(scale, scale, widthPx / 2f, heightPx / 2f)
                postRotate(rotation, widthPx / 2f, heightPx / 2f)
            })
            val bounds = RectF()
            transformed.computeBounds(bounds, true)
            geometry.labelPose(Rect(bounds.left, bounds.top, bounds.right, bounds.bottom), rotation, scale)
        }
        Box(Modifier.fillMaxSize().drawWithCache {
            val path = band.asComposePath()
            onDrawBehind { drawPath(path, surface); drawPath(path, border, style = Stroke(1.dp.toPx())) }
        })
        Text(L10n.source(if (selected) voiceReleasePrompt(target) else label),
            modifier = Modifier.align(Alignment.Center)
                .offset { IntOffset((pose.center.x - widthPx / 2f).roundToInt(), (pose.center.y - heightPx / 2f).roundToInt()) }
                .widthIn(max = (maxWidth - 36.dp).coerceAtLeast(1.dp))
                .graphicsLayer(rotationZ = pose.angle),
            color = foreground,
            textAlign = TextAlign.Center,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = LobsterTypography.CardTitle)
    }
}

internal fun voiceReleasePrompt(action: VoiceReleaseAction): String = when (action) {
    VoiceReleaseAction.CANCEL -> "松开取消"
    VoiceReleaseAction.EDIT -> "松开编辑"
    VoiceReleaseAction.SEND -> "松开发送"
}
