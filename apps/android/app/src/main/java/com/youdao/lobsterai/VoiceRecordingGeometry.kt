package com.youdao.lobsterai

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import kotlin.math.*

internal object VoiceRecordingLayout {
    const val HEIGHT = 340f
    const val TOP = 94f
    const val ACTION_HEIGHT = 72f
    const val GAP = 24f
    const val OVERFLOW = 20f
}

internal class VoiceRecordingRegions {
    var overlayFrame = Rect.Zero
    var density = 1f
    fun actionAt(point: Offset): VoiceReleaseAction = voiceReleaseAction(point, overlayFrame, density)
}

internal val LocalVoiceRecordingRegions = staticCompositionLocalOf<VoiceRecordingRegions?> { null }

internal fun voiceReleaseAction(point: Offset, overlay: Rect, density: Float): VoiceReleaseAction {
    if (overlay.width <= 0f || overlay.height <= 0f || density <= 0f) return VoiceReleaseAction.SEND
    val buttonBottom = overlay.top + (VoiceRecordingLayout.TOP + VoiceRecordingLayout.ACTION_HEIGHT + 20f) * density
    if (point.y > buttonBottom) return VoiceReleaseAction.SEND
    val middle = overlay.center.x
    val halfGap = VoiceRecordingLayout.GAP * density / 2f
    return when {
        point.x <= middle - halfGap -> VoiceReleaseAction.CANCEL
        point.x >= middle + halfGap -> VoiceReleaseAction.EDIT
        else -> VoiceReleaseAction.SEND
    }
}

internal data class VoiceArcPose(val center: Offset, val angle: Float)

/** Shared centerline for drawing and text positioning; all units are physical pixels. */
internal class VoiceArcGeometry(val width: Float, val height: Float, val density: Float, val mirrored: Boolean) {
    private val bend = min(6f * density, height * 0.09f)
    val thickness = max(0f, height - bend * 2f)
    val start = Offset(0f, height / 2f + bend)
    val control = Offset(width * 0.48f, height / 2f - bend)
    val end = Offset(width - min(thickness / 2f, width / 2f), height / 2f - bend)
    fun point(t: Float): Offset {
        val u = 1f - t
        val x = u * u * start.x + 2f * u * t * control.x + t * t * end.x
        val y = u * u * start.y + 2f * u * t * control.y + t * t * end.y
        return Offset(if (mirrored) width - x else x, y)
    }
    fun transformed(point: Offset, rotation: Float, scale: Float): Offset {
        val angle = rotation * PI.toFloat() / 180f
        val x = point.x - width / 2f
        val y = point.y - height / 2f
        return Offset(width / 2f + scale * (cos(angle) * x - sin(angle) * y),
            height / 2f + scale * (sin(angle) * x + cos(angle) * y))
    }
    fun labelPose(bounds: Rect, rotation: Float, scale: Float): VoiceArcPose {
        val visibleMin = if (mirrored) bounds.left else max(bounds.left, VoiceRecordingLayout.OVERFLOW * density)
        val visibleMax = if (mirrored) min(bounds.right, width - VoiceRecordingLayout.OVERFLOW * density) else bounds.right
        val target = (visibleMin + visibleMax) / 2f
        var lower = 0f
        var upper = 1f
        repeat(20) {
            val t = (lower + upper) / 2f
            if ((transformed(point(t), rotation, scale).x < target) != mirrored) lower = t else upper = t
        }
        val t = (lower + upper) / 2f
        val dx = 2f * (1f - t) * (control.x - start.x) + 2f * t * (end.x - control.x)
        val dy = 2f * (1f - t) * (control.y - start.y) + 2f * t * (end.y - control.y)
        return VoiceArcPose(point(t), atan2(dy, dx) * 180f / PI.toFloat() * if (mirrored) -1f else 1f)
    }
}
