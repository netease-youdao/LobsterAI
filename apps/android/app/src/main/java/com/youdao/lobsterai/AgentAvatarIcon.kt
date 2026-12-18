package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.unit.dp
import androidx.compose.material3.Text
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp

/** Desktop Agent avatar IDs are shared with the server and iOS. Unknown IDs use lobster. */
internal object AgentAvatarResources {
    val icons = mapOf(
        "artboard" to R.drawable.agent_avatar_artboard,
        "books" to R.drawable.agent_avatar_books,
        "brain" to R.drawable.agent_avatar_brain,
        "briefcase" to R.drawable.agent_avatar_briefcase,
        "code" to R.drawable.agent_avatar_code,
        "creation" to R.drawable.agent_avatar_creation,
        "data" to R.drawable.agent_avatar_data,
        "diagnosis" to R.drawable.agent_avatar_diagnosis,
        "document" to R.drawable.agent_avatar_document,
        "entertainment" to R.drawable.agent_avatar_entertainment,
        "experiment" to R.drawable.agent_avatar_experiment,
        "fitness" to R.drawable.agent_avatar_fitness,
        "folder" to R.drawable.agent_avatar_folder,
        "graduation-cap" to R.drawable.agent_avatar_graduation_cap,
        "headphones" to R.drawable.agent_avatar_headphones,
        "heart" to R.drawable.agent_avatar_heart,
        "inspiration" to R.drawable.agent_avatar_inspiration,
        "lightning" to R.drawable.agent_avatar_lightning,
        "lobster" to R.drawable.agent_avatar_lobster,
        "meditation" to R.drawable.agent_avatar_meditation,
        "music" to R.drawable.agent_avatar_music,
        "pet" to R.drawable.agent_avatar_pet,
        "potted-plant" to R.drawable.agent_avatar_potted_plant,
        "repair" to R.drawable.agent_avatar_repair,
        "scales" to R.drawable.agent_avatar_scales,
        "shopping-cart" to R.drawable.agent_avatar_shopping_cart,
        "tag" to R.drawable.agent_avatar_tag,
        "translation" to R.drawable.agent_avatar_translation,
        "translation-alt" to R.drawable.agent_avatar_translation_alt,
        "travel" to R.drawable.agent_avatar_travel,
)
    fun name(icon: String?): String? {
        val value = icon?.trim().orEmpty()
        // Colon is the wire format; underscore remains compatible with legacy caches.
        val prefix = listOf("agent-avatar-svg:", "agent-avatar-svg_").firstOrNull(value::startsWith) ?: return null
        return value.removePrefix(prefix).takeIf(icons::containsKey)
    }
    fun resource(icon: String?, mainAgent: Boolean = false): Int {
        val glyph = icons[name(icon)] ?: R.drawable.agent_avatar_lobster
        return if (mainAgent && glyph == R.drawable.agent_avatar_lobster) R.drawable.agent_main_lobster else glyph
    }
}

internal data class AgentAvatarPalette(val light: Long, val dark: Long)
internal object AgentAvatarPalettes {
    val main = AgentAvatarPalette(0xFFFF785A, 0xFFDF3F20)
    val fallback = AgentAvatarPalette(0xFFE9E7F0, 0xFF393644)
    val colors = mapOf(
        "artboard" to AgentAvatarPalette(0xFFF79CF7, 0xFF8C1D8C),
        "books" to AgentAvatarPalette(0xFF9C9CF7, 0xFF1D1D8C),
        "brain" to AgentAvatarPalette(0xFFC99CF7, 0xFF541D8C),
        "briefcase" to AgentAvatarPalette(0xFF9CBAF7, 0xFF1D428C),
        "code" to AgentAvatarPalette(0xFF9CB9F7, 0xFF1D408C),
        "creation" to AgentAvatarPalette(0xFFF79CC9, 0xFF8C1D54),
        "data" to AgentAvatarPalette(0xFF9CD6F7, 0xFF1D648C),
        "diagnosis" to AgentAvatarPalette(0xFF9CF7DE, 0xFF187359),
        "document" to AgentAvatarPalette(0xFF9CC0F7, 0xFF1D498C),
        "entertainment" to AgentAvatarPalette(0xFFD39CF7, 0xFF601D8C),
        "experiment" to AgentAvatarPalette(0xFF9CF7A9, 0xFF187525),
        "fitness" to AgentAvatarPalette(0xFFF7BF9C, 0xFF8C481D),
        "folder" to AgentAvatarPalette(0xFFF7DE9C, 0xFF7D621A),
        "graduation-cap" to AgentAvatarPalette(0xFF9CAFF7, 0xFF1D348C),
        "headphones" to AgentAvatarPalette(0xFFB59CF7, 0xFF3B1D8C),
        "heart" to AgentAvatarPalette(0xFFF79CAB, 0xFF8C1D2F),
        "inspiration" to AgentAvatarPalette(0xFFF7E49C, 0xFF796519),
        "lightning" to AgentAvatarPalette(0xFFF7D69C, 0xFF865F1C),
        "lobster" to AgentAvatarPalette(0xFFF7B29C, 0xFF8C371D),
        "meditation" to AgentAvatarPalette(0xFFBA9CF7, 0xFF421D8C),
        "music" to AgentAvatarPalette(0xFFD79CF7, 0xFF641D8C),
        "pet" to AgentAvatarPalette(0xFFF7CC9C, 0xFF8C571D),
        "potted-plant" to AgentAvatarPalette(0xFFCEF79C, 0xFF487117),
        "repair" to AgentAvatarPalette(0xFF9CDEF7, 0xFF1D6D8C),
        "scales" to AgentAvatarPalette(0xFFF7E09C, 0xFF7B6219),
        "shopping-cart" to AgentAvatarPalette(0xFFF7B89C, 0xFF8C3F1D),
        "tag" to AgentAvatarPalette(0xFFF7D69C, 0xFF865F1C),
        "translation" to AgentAvatarPalette(0xFF9CF7E9, 0xFF187365),
        "translation-alt" to AgentAvatarPalette(0xFF9CF1F7, 0xFF197177),
        "travel" to AgentAvatarPalette(0xFF9CCDF7, 0xFF1D588C),
    )
    fun resolve(icon: String?, mainAgent: Boolean = false): AgentAvatarPalette =
        when {
            mainAgent -> main
            // Expert activity rings and emoji use the neutral palette; fallback glyphs keep lobster colors.
            ExpertAvatarReference.isExpert(icon) -> fallback
            AgentAvatarEmoji.resolve(icon) != null -> fallback
            else -> colors[AgentAvatarResources.name(icon) ?: "lobster"] ?: fallback
        }
}

private data class AvatarColors(
    val surfaceTop: Color, val surfaceBottom: Color, val glow: Color,
    val borderTop: Color, val borderBottom: Color, val glyphTop: Color, val glyphBottom: Color,
)

private fun avatarColors(icon: String?, mainAgent: Boolean, emoji: Boolean, dark: Boolean): AvatarColors {
    if (emoji) return if (dark) AvatarColors(Color(0xFF2E3240), Color(0xFF1E212C), Color.Transparent,
        Color.White.copy(alpha = .16f), Color.White.copy(alpha = .04f), Color.White, Color.White)
    else AvatarColors(Color.White, Color(0xFFEDEFF5), Color.Transparent, Color.White.copy(alpha = .9f),
        Color.Black.copy(alpha = .08f), Color.Black, Color.Black)
    if (mainAgent) return if (dark) AvatarColors(Color(0xFF3B211B), Color(0xFF241411), Color(0xFFFF704D).copy(alpha = .22f),
        Color(0xFFFF967D).copy(alpha = .3f), Color.White.copy(alpha = .06f), Color(0xFFFF8E72), Color(0xFFF24C2B))
    else AvatarColors(Color(0xFFFFF6F3), Color(0xFFFFE1D6), Color(0xFFFF5A36).copy(alpha = .15f),
        Color.White.copy(alpha = .82f), Color(0xFFDF3417).copy(alpha = .18f), Color(0xFFFF6442), Color(0xFFDF3417))

    val palette = AgentAvatarPalettes.resolve(icon)
    val lightColor = Color(palette.light)
    val darkColor = Color(palette.dark)
    val hsv = FloatArray(3)
    android.graphics.Color.colorToHSV(palette.dark.toInt(), hsv)
    fun mix(from: Color, to: Color, ratio: Float) = Color(from.red + (to.red - from.red) * ratio,
        from.green + (to.green - from.green) * ratio, from.blue + (to.blue - from.blue) * ratio)
    if (dark) return AvatarColors(mix(Color(0xFF1D202C), darkColor, .36f), mix(Color(0xFF13151E), darkColor, .24f),
        lightColor.copy(alpha = .18f), lightColor.copy(alpha = .30f), Color.White.copy(alpha = .06f),
        mix(lightColor, Color.White, .22f), Color.hsv(hsv[0], .68f, minOf(.94f, hsv[2] * 1.65f)))
    val top = Color.hsv(hsv[0], .78f, minOf(.86f, hsv[2] * 1.48f))
    val bottom = Color.hsv(hsv[0], .86f, minOf(.64f, hsv[2] * 1.12f))
    return AvatarColors(mix(Color.White, lightColor, .18f), mix(Color.White, lightColor, .52f), top.copy(alpha = .14f),
        Color.White.copy(alpha = .8f), bottom.copy(alpha = .16f), top, bottom)
}

@Composable
internal fun AgentAvatarIcon(icon: String?, size: Dp, isMainAgent: Boolean = false) {
    if (!isMainAgent && ExpertAvatarReference.isExpert(icon)) {
        ExpertAvatarView(checkNotNull(icon), size)
        return
    }
    val dark = isLobsterInDarkTheme()
    val emoji = remember(icon) { AgentAvatarEmoji.resolve(icon) }
    val colors = remember(icon, dark, isMainAgent) { avatarColors(icon, isMainAgent, emoji != null, dark) }
    val radius = with(LocalDensity.current) { size.toPx() * .48f }
    Box(Modifier.size(size)
        .shadow(size * .04f, CircleShape, clip = false,
            ambientColor = Color.Black.copy(alpha = if (dark) .14f else .06f),
            spotColor = Color.Black.copy(alpha = if (dark) .14f else .06f))
        .background(Brush.linearGradient(listOf(colors.surfaceTop, colors.surfaceBottom)), CircleShape)
        .background(Brush.radialGradient(listOf(colors.glow, Color.Transparent), radius = radius), CircleShape)
        .border(.5.dp, Brush.verticalGradient(listOf(colors.borderTop, colors.borderBottom)), CircleShape),
        contentAlignment = Alignment.Center) {
        if (emoji != null) {
            val glyphSize = with(LocalDensity.current) { (size * .60f).toSp() }
            Text(emoji, fontSize = glyphSize, lineHeight = glyphSize, maxLines = 1)
        } else {
            Icon(painterResource(AgentAvatarResources.resource(icon, isMainAgent)), contentDescription = null,
                tint = Color.White, modifier = Modifier.size(size * .67f)
                    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                    .drawWithCache {
                        val gradient = Brush.verticalGradient(listOf(colors.glyphTop, colors.glyphBottom))
                        onDrawWithContent {
                            drawContent()
                            drawRect(gradient, blendMode = BlendMode.SrcIn)
                        }
                    })
        }
    }
}
