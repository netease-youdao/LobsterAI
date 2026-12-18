package com.youdao.lobsterai

import android.graphics.Typeface
import android.os.Build
import androidx.compose.material3.Typography
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/** Semantic hierarchy shared with iOS; Android uses the system sans-serif
 * family rather than shipping an iOS font. sp follows AppAppearance's density. */
internal object LobsterTypography {
    private fun style(size: Float, height: Int, weight: FontWeight = FontWeight.Normal) = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontSize = size.sp,
        lineHeight = height.sp,
        fontWeight = weight,
        letterSpacing = 0.sp,
        platformStyle = PlatformTextStyle(includeFontPadding = false),
    )

    val DisplayTitle = style(30f, 38, FontWeight.Bold)
    val PageTitle = style(26f, 34, FontWeight.Bold)
    val SectionTitle = style(22f, 29, FontWeight.SemiBold)
    val NavigationTitle = style(17f, 24, FontWeight.SemiBold)
    val CardTitle = style(15.5f, 22, FontWeight.SemiBold)
    val ButtonLabel = style(15.5f, 22, FontWeight.SemiBold)
    val Body = style(16f, 24)
    val SecondaryBody = style(14f, 20)
    val Emphasis = style(14f, 20, FontWeight.Medium)
    val Caption = style(12.5f, 17)
    val Badge = style(11.5f, 16, FontWeight.Medium)
    val CompactBadge = style(9f, 12, FontWeight.Medium)
    val GenerationNotice = style(11f, 14)

    // Bridge Material-owned labels and controls to the same semantic roles.
    val Material = Typography(
        displayLarge = DisplayTitle, displayMedium = DisplayTitle, displaySmall = PageTitle,
        headlineLarge = PageTitle, headlineMedium = SectionTitle, headlineSmall = SectionTitle,
        titleLarge = NavigationTitle, titleMedium = CardTitle, titleSmall = Emphasis,
        bodyLarge = Body, bodyMedium = SecondaryBody, bodySmall = Caption,
        labelLarge = ButtonLabel, labelMedium = Emphasis, labelSmall = Badge,
    )

    /** Native TextView and fixed export canvases share the semantic weight. */
    fun typeface(style: TextStyle): Typeface {
        val weight = style.fontWeight ?: FontWeight.Normal
        return if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.SANS_SERIF, weight.weight, false)
        else if (weight == FontWeight.Medium) Typeface.create("sans-serif-medium", Typeface.NORMAL)
        else Typeface.create(Typeface.SANS_SERIF, if (weight >= FontWeight.SemiBold) Typeface.BOLD else Typeface.NORMAL)
    }
}

/** Preserve the previous Material metrics for chat content and text inputs.
 * Interface text must use LobsterTypography instead. */
internal val LobsterContentTypography = Typography()

/** Conversation metrics match iOS without changing composer or interface text. */
internal object LobsterConversationTypography {
    val Body = LobsterTypography.Body.copy(fontSize = 16.sp, lineHeight = 25.92.sp)
    val Process = Body.copy(fontSize = 14.sp, lineHeight = 21.84.sp)
    val Disclosure = Body.copy(fontWeight = FontWeight.Medium)
    val ProcessDisclosure = Process.copy(fontWeight = FontWeight.Medium)
}
