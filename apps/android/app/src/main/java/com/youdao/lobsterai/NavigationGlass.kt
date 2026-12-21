package com.youdao.lobsterai

import android.os.Build
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.unit.IntSize
import kotlin.math.ceil
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.composed
import androidx.compose.ui.Modifier
import androidx.compose.ui.zIndex
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.unit.dp

internal val LocalNavigationContentTop = staticCompositionLocalOf { 0.dp }

private class NavigationBackdrop(val layer: GraphicsLayer, val canvas: Color, val floatingControls: Boolean) {
    var origin by mutableStateOf(Offset.Zero)
}

private val LocalNavigationBackdrop = staticCompositionLocalOf<NavigationBackdrop?> { null }

// Inset sampling through a rounded rim. The centre stays undistorted and the foreground
// is drawn in a separate pass, so this shader cannot displace text or change hit targets.
@androidx.annotation.RequiresApi(33)
private fun capsuleLens(width: Float, height: Float, band: Float, lightRim: Boolean): RenderEffect {
    val shader = android.graphics.RuntimeShader("""
        uniform shader page;
        uniform float2 extent;
        uniform float band;
        uniform float lightRim;
        half4 main(float2 p) {
            float2 halfSize = extent * 0.5;
            float radius = min(halfSize.x, halfSize.y);
            float2 local = p - halfSize;
            float2 axis = max(halfSize - radius, float2(0.0));
            float2 normal = local - clamp(local, -axis, axis);
            float lengthN = length(normal);
            float depth = clamp((radius - lengthN) / band, 0.0, 1.0);
            float bend = (1.0 - smoothstep(0.0, 1.0, depth)) * band * 0.80;
            float2 direction = normal / max(lengthN, 1.0);
            half4 sampleColor = page.eval(p - direction * bend);
            float highlight = lightRim * (1.0 - smoothstep(0.0, 0.85, depth))
                * max(dot(direction, float2(-0.6, -0.8)), 0.0);
            return half4(mix(sampleColor.rgb, half3(sampleColor.a), half(highlight)), sampleColor.a);
        }
    """.trimIndent())
    shader.setFloatUniform("extent", width, height)
    shader.setFloatUniform("band", band)
    shader.setFloatUniform("lightRim", if (lightRim) 1f else 0f)
    return android.graphics.RenderEffect.createRuntimeShaderEffect(shader, "page").asComposeRenderEffect()
}

/** Only the top bar receives the page sample. Dialogs and standalone controls use their own surface. */
@Composable
internal fun Modifier.glassControl(
    shape: Shape = CircleShape,
    navigationControl: Boolean = false,
    border: BorderStroke? = null,
): Modifier {
    val backdrop = LocalNavigationBackdrop.current
    val dark = isLobsterInDarkTheme()
    var position by remember { mutableStateOf(Offset.Zero) }
    val floating = navigationControl || backdrop?.floatingControls == true
    val tint = if (dark) Color(0xFF20232B) else if (floating) Color(0xFFFDFCFE) else Color.White
    // A neutral lower edge keeps the glass visible even over a uniform page.
    val bottomTint = if (navigationControl && backdrop?.floatingControls != true) Color(0xFFF3F4F7) else tint
    val fill = remember(dark, tint, bottomTint, floating) {
        if (floating && !dark) Brush.linearGradient(listOf(
            Color.White.copy(alpha = .87f), tint.copy(alpha = .59f), bottomTint.copy(alpha = .77f)
        )) else Brush.linearGradient(listOf(tint.copy(alpha = if (dark) .80f else .72f),
            tint.copy(alpha = if (dark) .56f else .44f), tint.copy(alpha = if (dark) .72f else .62f)))
    }
    val rim = remember(dark, floating) {
        if (floating && !dark) Brush.verticalGradient(listOf(
            Color.Black.copy(alpha = .105f), Color.Black.copy(alpha = .065f), Color.Black.copy(alpha = .085f)
        )) else Brush.linearGradient(listOf(Color.White.copy(alpha = if (dark) .22f else .70f),
            Color.White.copy(alpha = if (dark) .045f else .18f),
            Color.Black.copy(alpha = if (dark) .14f else .055f),
            Color.White.copy(alpha = if (dark) .15f else .56f)))
    }
    val elevation = if (floating && !dark) 1.dp else 2.dp
    val base = shadow(elevation, shape, clip = false, ambientColor = Color.Black.copy(alpha = if (dark) .16f else .07f),
        spotColor = Color.Black.copy(alpha = if (dark) .22f else .10f)).clip(shape)
    val sampled = if (backdrop == null) base else {
        val lens = rememberGraphicsLayer()
        base.onGloballyPositioned { position = it.positionInRoot() }.drawWithCache {
            lens.renderEffect = if (Build.VERSION.SDK_INT >= 33) {
                capsuleLens(size.width, size.height, 5.dp.toPx(), floating && !dark)
            } else null
            onDrawWithContent {
                val offset = backdrop.origin - position
                lens.record {
                    drawRect(backdrop.canvas)
                    scale(1.07f, pivot = center) {
                        translate(offset.x, offset.y) { drawLayer(backdrop.layer) }
                    }
                }
                drawLayer(lens)
                drawContent()
            }
        }
    }
    return sampled.background(fill, shape).border(border ?: BorderStroke(if (floating) .75.dp else .5.dp, rim), shape)
}

/** Apply after verticalScroll, so the inset scrolls away with the content. */
internal fun Modifier.navigationContentInset(): Modifier = composed {
    padding(top = LocalNavigationContentTop.current)
}

/** A real blurred rendering of the page, never the navigation controls themselves.
 * The 32dp feather fades the full blurred sample; scroll containers own their top inset.
 * API 24–30 use an opaque readable surface because RenderEffect is unavailable.
 */
@Composable
internal fun NavigationGlassScaffold(
    modifier: Modifier = Modifier,
    containerColor: Color = MaterialTheme.colorScheme.background,
    floatingControls: Boolean = false,
    constrainReadingWidth: Boolean = false,
    glassEnabled: Boolean = true,
    topBar: @Composable () -> Unit,
    bottomBar: @Composable () -> Unit = {},
    content: @Composable (PaddingValues) -> Unit,
) {
    val source = rememberGraphicsLayer()
    val blurred = rememberGraphicsLayer()
    val masked = rememberGraphicsLayer()
    val backdrop = remember(blurred, containerColor, floatingControls) { NavigationBackdrop(blurred, containerColor, floatingControls) }
    val density = androidx.compose.ui.platform.LocalDensity.current
    val dark = isLobsterInDarkTheme()
    val blurPx = with(density) { (if (floatingControls) 14.dp else 11.dp).toPx() }
    val effect = remember(blurPx) {
        if (Build.VERSION.SDK_INT >= 31) BlurEffect(blurPx, blurPx, TileMode.Clamp) else null
    }
    val useGlass = glassEnabled && Build.VERSION.SDK_INT >= 31
    val fadeCache = remember(floatingControls) { object { var endY = -1f; var brush: Brush? = null } }
    val pageModifier = if (constrainReadingWidth) {
        modifier.fillMaxSize().background(containerColor)
            .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))
            .wrapContentWidth().widthIn(max = 840.dp)
    } else modifier
    Scaffold(modifier = pageModifier, containerColor = containerColor,
        topBar = {
            Box(Modifier.zIndex(1f).onGloballyPositioned { backdrop.origin = it.positionInRoot() }.drawWithContent {
                if (useGlass) {
                    val feather = if (floatingControls) 12.dp.toPx() else 32.dp.toPx()
                    // Include the blur kernel beyond the fade, without filtering the whole scrolling page.
                    val sampleSize = IntSize(size.width.toInt(), ceil(size.height + feather + blurPx * 3).toInt())
                    blurred.record(size = sampleSize) {
                        drawRect(containerColor)
                        drawLayer(source)
                    }
                    blurred.renderEffect = effect
                    masked.compositingStrategy = androidx.compose.ui.graphics.layer.CompositingStrategy.Offscreen
                    masked.record(size = androidx.compose.ui.unit.IntSize(size.width.toInt(), (size.height + feather).toInt())) {
                        // Replace the sharp pixels below before compositing the blurred sample.
                        drawRect(containerColor)
                        drawLayer(blurred)
                        drawRect(containerColor.copy(alpha = if (floatingControls) .82f else if (dark) .48f else .36f))
                        val fadeEndY = if (floatingControls) size.height + feather else size.height
                        val fade = if (fadeCache.brush != null && fadeCache.endY == fadeEndY) {
                            fadeCache.brush!!
                        } else {
                            (if (floatingControls) Brush.verticalGradient(
                                0f to Color.Black,
                                .72f to Color.Black,
                                .88f to Color.Black.copy(alpha = .55f),
                                1f to Color.Transparent,
                                endY = fadeEndY,
                            ) else Brush.verticalGradient(
                                0f to Color.Black,
                                .45f to Color.Black,
                                .70f to Color.Black.copy(alpha = .75f),
                                1f to Color.Transparent,
                                endY = fadeEndY,
                            )).also {
                                fadeCache.endY = fadeEndY
                                fadeCache.brush = it
                            }
                        }
                        drawRect(fade, blendMode = BlendMode.DstIn)
                    }
                    clipRect(bottom = size.height + feather) { drawLayer(masked) }
                } else {
                    drawRect(containerColor)
                }
                drawContent()
            }) {
                // Paint one backdrop from the window's top edge. Only controls avoid
                // the status bar/cutout; child app bars see these insets as consumed.
                Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))) {
                    CompositionLocalProvider(LocalNavigationBackdrop provides backdrop.takeIf { useGlass }) { topBar() }
                }
            }
        }, bottomBar = bottomBar,
    ) { padding ->
        if (useGlass) {
            Box(Modifier.fillMaxSize().drawWithContent {
                source.record { this@drawWithContent.drawContent() }
                drawLayer(source)
            }) { content(padding) }
        } else {
            Box(Modifier.fillMaxSize()) { content(padding) }
        }
    }
}
