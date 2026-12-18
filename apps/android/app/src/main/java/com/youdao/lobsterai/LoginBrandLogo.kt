package com.youdao.lobsterai

import androidx.compose.animation.core.*
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val loginCoral: Color @Composable get() = if (isLobsterInDarkTheme()) Color(0xFFFF785A) else Color(0xFFEF5038)
private val pulseCurve = CubicBezierEasing(.42f, 0f, .58f, 1f)

@Composable
internal fun Modifier.loginBackground(welcome: Boolean): Modifier {
    val dark = isLobsterInDarkTheme()
    val canvas = if (dark) Color(0xFF0B0C10) else Color.White
    val intensity = if (welcome) 1f else .45f
    return background(canvas).drawWithCache {
        val stops = if (dark) listOf(Color(0x852C1511), Color(0x3D1C1112), Color(0x0F0E0F14), canvas.copy(alpha = 0f))
            else listOf(Color(0xFFFFF3EC), Color(0xEBFFF7F2), Color(0x8CFFFCFA), Color.White.copy(alpha = 0f))
        val base = Brush.verticalGradient(0f to stops[0], .34f to stops[1], .64f to stops[2], 1f to stops[3],
            endY = maxOf(360.dp.toPx(), size.height * .68f))
        val orb = maxOf(size.width, 360.dp.toPx()) * .92f
        fun glow(x: Float, y: Float, color: Color) = Brush.radialGradient(
            listOf(color, color.copy(alpha = 0f)), Offset(x, y), orb * .5f)
        val left = glow(.12f * orb, .38f * orb, if (dark) Color(0x24EF5038) else Color(0x33FF9171))
        val right = glow(size.width - .12f * orb, .44f * orb, if (dark) Color(0x1AFF785A) else Color(0x4DFFCBD2))
        onDrawBehind {
            drawRect(base, alpha = intensity)
            drawRect(left, alpha = intensity)
            drawRect(right, alpha = intensity)
        }
    }
}

@Composable
private fun pulse(running: Boolean, duration: Int): State<Float> {
    if (!running) return remember { mutableFloatStateOf(0f) }
    return rememberInfiniteTransition(label = "Login glow").animateFloat(0f, 1f,
        infiniteRepeatable(tween(duration, easing = pulseCurve), RepeatMode.Reverse), label = "Breath")
}

@Composable
internal fun LoginBrandLogo(modifier: Modifier, running: Boolean = false, halo: Boolean = false) {
    val progress by pulse(running && halo, 3200)
    val dark = isLobsterInDarkTheme()
    val shadow = if (dark) Color(0xFFFF6B4D) else Color(0xFFE7421A)
    val shape = RoundedCornerShape(28)
    Image(painterResource(R.drawable.launch_logo), null, modifier.drawBehind {
        if (halo) {
            val scale = if (running) .94f + .14f * progress else 1f
            val radius = size.width * 1.075f * scale
            drawCircle(Brush.radialGradient(listOf(shadow.copy(alpha = if (dark) .22f else .18f),
                shadow.copy(alpha = 0f)), center, radius), radius, center,
                alpha = if (running) .72f + .28f * progress else 1f)
        }
    }.shadow(if (halo) 12.dp else 5.dp, shape, clip = false, ambientColor = shadow, spotColor = shadow).clip(shape))
}

@Composable
internal fun LoginEyebrow(label: String, running: Boolean, modifier: Modifier = Modifier) {
    val dark = isLobsterInDarkTheme()
    val coral = loginCoral
    val progress by pulse(running, 2200)
    Row(modifier.shadow(if (dark) 0.dp else 5.dp, CircleShape, ambientColor = coral, spotColor = coral)
        .background(Color.White.copy(alpha = if (dark) .07f else .84f), CircleShape)
        .border(.5.dp, coral.copy(alpha = if (dark) .24f else .18f), CircleShape)
        .padding(start = 13.dp, end = 15.dp, top = 6.5.dp, bottom = 6.5.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        Box(Modifier.size(12.dp), contentAlignment = Alignment.Center) {
            Spacer(Modifier.fillMaxSize().graphicsLayer {
                scaleX = if (running) .85f + .6f * progress else 1f
                scaleY = scaleX
                alpha = if (running) .9f - .75f * progress else 1f
            }.background(coral.copy(alpha = if (dark) .28f else .22f), CircleShape))
            Spacer(Modifier.size(7.dp).background(coral, CircleShape))
        }
        Text(label, color = if (dark) Color(0xFFD4D8E5) else Color(0xFF4A4552), fontSize = 13.sp,
            lineHeight = 16.sp, letterSpacing = 0.sp, fontWeight = FontWeight.Medium)
    }
}
