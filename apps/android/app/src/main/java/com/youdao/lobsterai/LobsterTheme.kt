package com.youdao.lobsterai

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/** Shared visual tokens mapped from the iOS LobsterTheme, with Android Material semantics. */
internal object LobsterColors {
    val ModelCustomTagText = Color(0xFF0F766E)
    val DarkModelCustomTagText = Color(0xFF5EEAD4)
    val ModelCustomTagSurface = Color(0xFFE6F7F5)
    val DarkModelCustomTagSurface = Color(0xFF163834)
    // Desktop send button neutrals; retain the mobile artwork and hit target sizes.
    val ComposerAttachmentSurface = Color(0xFFF2F3F8)
    val DarkComposerAttachmentSurface = Color(0xFF262A37)
    val ComposerSendBackground = Color(0xFF111318)
    val DarkComposerSendBackground = Color(0xFFFFFFFF)
    val ComposerSendForeground = Color(0xFFFFFFFF)
    val DarkComposerSendForeground = Color(0xFF0B0C10)
    val ComposerSendDisabledBackground = Color(0xFFDCDDE2)
    val DarkComposerSendDisabledBackground = Color(0xFF2C303D)
    val ComposerSendDisabledForeground = Color(0xFFFFFFFF)
    val DarkComposerSendDisabledForeground = Color(0xFF7A8196)
    val CreditGold = Color(0xFFB45309)
    val DarkCreditGold = Color(0xFFFBBF24)
    val CreditGoldSurface = Color(0xFFFEF3C7)
    val DarkCreditGoldSurface = Color(0xFF3D2E14)
    val CreditNoticeSurface = Color(0xFFFFFBF0)
    val DarkCreditNoticeSurface = Color(0xFF221E17)
    val CreditNoticeBorder = Color(0xFFF3DFB5)
    val DarkCreditNoticeBorder = Color(0xFF4D3D20)
    val CompletedUnread = Color(0xFF007AFF)
    val DarkCompletedUnread = Color(0xFF0A84FF)
    val Accent = Color(0xFF4F46E5)
    val CatalogAccent = Color(0xFF4F46E5)
    val DarkCatalogAccent = Color(0xFF818CF8)
    val CatalogFilterSelectedSurface = Color(0xFFECEEF5)
    val DarkCatalogFilterSelectedSurface = Color(0xFF252936)
    val CatalogFilterSelectedText = Color(0xFF111318)
    val DarkCatalogFilterSelectedText = Color(0xFFF3F4F8)
    // Primary actions share the iOS neutral light/dark palette.
    val PrimaryActionSurface = Color(0xFF111318)
    val DarkPrimaryActionSurface = Color(0xFFF3F4F8)
    val PrimaryActionText = Color(0xFFFFFFFF)
    val DarkPrimaryActionText = Color(0xFF0B0C10)
    val PrimaryActionDisabledSurface = Color(0xFFE5E7EE)
    val DarkPrimaryActionDisabledSurface = Color(0xFF2A2E3B)
    val DeviceActionSurface = Color(0xFF111318)
    val DarkDeviceActionSurface = Color(0xFFF3F4F8)
    val DeviceActionText = Color(0xFFFFFFFF)
    val DarkDeviceActionText = Color(0xFF0B0C10)
    val DeviceHelpLink = Color(0xFF0066D6)
    val DarkDeviceHelpLink = Color(0xFF409CFF)
    val CatalogSecondaryText = Color(0xFF5E6370)
    val DarkCatalogSecondaryText = Color(0xFF9CA3B5)
    val SwitchOn = Color(0xFF007AFF)
    val DarkSwitchOn = Color(0xFF0A84FF)
    val ShareError = Color(0xFFDC2626)
    val DarkShareError = Color(0xFFF87171)
    val CatalogSuccess = Color(0xFF0F8A5F)
    val DarkCatalogSuccess = Color(0xFF34D399)
    val AccountDeletionDanger = Color(0xFFDC2626)
    val DarkAccountDeletionDanger = Color(0xFFF87171)
    val StatusOnline = Color(0xFF10B981)
    val DarkStatusOnline = Color(0xFF34D399)
    val CatalogWarning = Color(0xFFB45309)
    val DarkCatalogWarning = Color(0xFFFBBF24)
    val LiveAttentionSurface = Color(0xFFFFFBEB)
    val DarkLiveAttentionSurface = Color(0xFF261E12)
    val LiveAttentionBorder = Color(0xFFFDE68A)
    val DarkLiveAttentionBorder = Color(0xFF5C431C)
    val AccentPressed = Color(0xFF3730A3)
    val Canvas = Color(0xFFFFFFFF)
    val DarkCanvas = Color(0xFF0B0C10)
    val DrawerCanvas = Color(0xFFF7F8FA)
    val DarkDrawerCanvas = Color(0xFF111319)
    val DrawerScrim = Color.Black.copy(alpha = 0.18f)
    val DarkDrawerScrim = Color.Black.copy(alpha = 0.44f)
    val NavigationBorder = Color(0xFFE5E5E9)
    val DarkNavigationBorder = Color(0xFF41424A)
    val NavigationShadow = Color.Black.copy(alpha = .04f)
    val ScrollToBottomSurface = Color(0xFFFFFFFF)
    val ComposerFocusedBorder = Color(0xFF0F172A).copy(alpha = .14f)
    val DarkComposerFocusedBorder = Color.White.copy(alpha = .18f)
    val Surface = Color(0xFFF5F6FA)
    val DarkSurface = Color(0xFF0B0C10)
    val ElevatedSurface = Color(0xFFFFFFFF)
    val DarkElevatedSurface = Color(0xFF191C26)
    // Tool arguments/output stay distinct from the conversation and its cards.
    val ToolContentSurface = Color(0xFFF4F5F9)
    val DarkToolContentSurface = Color(0xFF161923)
    // Opaque modal foregrounds and adaptive dimming, shared with iOS.
    val ModalSurface = Color(0xFFFFFFFF)
    val DarkModalSurface = Color(0xFF181B24)
    val ModalButtonSurface = Color(0xFFF3F4F8)
    val DarkModalButtonSurface = Color(0xFF242836)
    val DarkModalCloseIcon = Color(0xFFC2C4CD)
    val ModalBorder = Color(0xFF0F172A).copy(alpha = .08f)
    val DarkModalBorder = Color.White.copy(alpha = .11f)
    val ModalScrim = Color.Black.copy(alpha = 0.36f)
    val DarkModalScrim = Color.Black.copy(alpha = 0.62f)
    // High-contrast floating toast surfaces (inverted against canvas in both Light & Dark), shared with iOS.
    val ToastSurface = Color(0xFF141720).copy(alpha = 0.94f)
    val DarkToastSurface = Color(0xFFF3F4F8)
    val ToastText = Color(0xFFFFFFFF)
    val DarkToastText = Color(0xFF0B0C10)
    val ToastBorder = Color.White.copy(alpha = 0.08f)
    val DarkToastBorder = Color.White.copy(alpha = 0.24f)
    val ToastShadow = Color.Black.copy(alpha = 0.18f)
    val DarkToastShadow = Color.Black.copy(alpha = 0.45f)
    // Homepage supporting controls and primary composer, aligned with iOS.
    val HomeAuxiliarySurface = Color(0xFFF3F4F8)
    val DarkHomeAuxiliarySurface = Color(0xFF191D28)
    val RecommendationBlue = Color(0xFF3B82F6)
    val DarkRecommendationBlue = Color(0xFF60A5FA)
    val RecommendationGreen = Color(0xFF059669)
    val DarkRecommendationGreen = Color(0xFF34D399)
    val RecommendationViolet = Color(0xFF6366F1)
    val DarkRecommendationViolet = Color(0xFF818CF8)
    val RecommendationPink = Color(0xFFEC4899)
    val DarkRecommendationPink = Color(0xFFF472B6)
    val FilePdf = Color(0xFFEF4444)
    val DarkFilePdf = Color(0xFFF87171)
    val FileTable = Color(0xFF10B981)
    val DarkFileTable = Color(0xFF34D399)
    val FilePresentation = Color(0xFFF59E0B)
    val DarkFilePresentation = Color(0xFFFBBF24)
    // Soften the original red/violet hues while keeping opaque selections, matching iOS.
    val VoiceCancelSelectedSurface = Color(0xFFDC2626)
    val DarkVoiceCancelSelectedSurface = Color(0xFFEF4444)
    val VoiceEditSelectedSurface = Color(0xFF4F46E5)
    val DarkVoiceEditSelectedSurface = Color(0xFF6366F1)
    // Softer input text, matching iOS on composer and expanded editor surfaces.
    val ComposerText = Color(0xFF50535C)
    val DarkComposerText = Color(0xFFC7C9D1)
    val ComposerBorder = Color(0xFF0F172A).copy(alpha = .08f)
    val DarkComposerBorder = Color.White.copy(alpha = .10f)
    val ComposerShadow = Color.Black.copy(alpha = .045f)
    val SurfaceShadow = Color.Black.copy(alpha = 0.045f)
    val DarkComposerShadow = Color.Black.copy(alpha = .24f)
    val PickerUnselectedSurface = Color(0xFFF6F7FB)
    val DarkPickerUnselectedSurface = Color(0xFF191D28)
    val PickerSelectedSurface = Color(0xFFEEF0FF)
    val DarkPickerSelectedSurface = Color(0xFF222640)
    val PickerImageTagSurface = Color(0xFFE8F1FF)
    val DarkPickerImageTagSurface = Color(0xFF1B2F4A)
    val PickerImageTagText = Color(0xFF2563EB)
    val DarkPickerImageTagText = Color(0xFF93C5FD)
    val PickerToolsTagSurface = Color(0xFFE4F5F0)
    val DarkPickerToolsTagSurface = Color(0xFF15352E)
    val PickerToolsTagText = Color(0xFF0F766E)
    val DarkPickerToolsTagText = Color(0xFF5EEAD4)
    val PickerDefaultAgentTagSurface = Color(0xFFEFEAFF)
    val DarkPickerDefaultAgentTagSurface = Color(0xFF2E244D)
    val PickerDefaultAgentTagText = Color(0xFF6D28D9)
    val DarkPickerDefaultAgentTagText = Color(0xFFC4B5FD)
    val PickerOnAccent = Color(0xFFFFFFFF)
    val DarkPickerOnAccent = Color(0xFF0B0C10)
    val PickerInlineSurface = Color(0xFFF4F5FA)
    val DarkPickerInlineSurface = Color(0xFF1D212E)
    val Promotion = Color(0xFFF3F2FF)
    val DarkPromotion = Color(0xFF1F1E33)
    val SubtleBorder = Color(0x120F172A)
    val DarkSubtleBorder = Color(0x17FFFFFF)
    val PrimaryText = Color(0xFF141720)
    val DarkPrimaryText = Color(0xFFF1F3F8)
    val TitleText = Color(0xFF0F1219)
    val DarkTitleText = Color(0xFFFFFFFF)
    val SupportingIcon = Color(0xFF646A7A)
    val DarkSupportingIcon = Color(0xFF939AB0)
    // Conversation content has its own hierarchy, matching iOS in both appearances.
    val ConversationText = Color(0xFF151821)
    val DarkConversationText = Color(0xFFEEF0F6)
    val MarkdownBorder = Color(0xFFDFE1E8)
    val DarkMarkdownBorder = Color(0xFF444750)
    val ProcessText = Color(0xFF5C6170)
    val DarkProcessText = Color(0xFF9AA1B4)
    val SecondaryText = Color(0xFF5E6475)
    val DarkSecondaryText = Color(0xFF949BB0)
    val TertiaryText = Color(0xFF8B91A3)
    val DarkTertiaryText = Color(0xFF646B80)
    // iOS UIColor.placeholderText: use the semantic RGB and approximately 30% opacity.
    // Keep input hints separate from secondary labels elsewhere in the app.
    val PlaceholderText = Color(0x4C3C3C43)
    val DarkPlaceholderText = Color(0x4CEBEBF5)
    // Match the softened iOS tertiary label at approximately 25% opacity.
    val GenerationNoticeText = TertiaryText.copy(alpha = 0.85f)
    val DarkGenerationNoticeText = DarkTertiaryText.copy(alpha = 0.85f)
    val Supporting = Color(0xFF10B981)
    val CommandFailure = Color(0xFFFF9500)
    val Notification = Color(0xFFEF4444)
}

// Dialog windows install their own LocalConfiguration. Preserve the app's chosen
// appearance independently so custom surfaces and Material text cannot disagree.
private val LocalLobsterDarkTheme = staticCompositionLocalOf { false }

@Composable
internal fun isLobsterInDarkTheme(): Boolean = LocalLobsterDarkTheme.current

private val LightColors = lightColorScheme(
    primary = LobsterColors.Accent,
    onPrimary = Color.White,
    background = LobsterColors.Surface,
    onBackground = LobsterColors.PrimaryText,
    surface = LobsterColors.ElevatedSurface,
    onSurface = LobsterColors.PrimaryText,
    surfaceVariant = LobsterColors.Surface,
    onSurfaceVariant = LobsterColors.SecondaryText,
    outline = LobsterColors.SubtleBorder,
    outlineVariant = LobsterColors.SubtleBorder,
    error = LobsterColors.Notification,
)

private val DarkColors = darkColorScheme(
    primary = LobsterColors.DarkCatalogAccent,
    onPrimary = Color(0xFF161660),
    background = LobsterColors.DarkSurface,
    onBackground = LobsterColors.DarkPrimaryText,
    surface = LobsterColors.DarkElevatedSurface,
    onSurface = LobsterColors.DarkPrimaryText,
    surfaceVariant = LobsterColors.DarkSurface,
    onSurfaceVariant = LobsterColors.DarkSecondaryText,
    outline = LobsterColors.DarkSubtleBorder,
    outlineVariant = LobsterColors.DarkSubtleBorder,
    error = Color(0xFFFF7773),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LobsterTheme(appearance: AppAppearanceStore? = null, forceLightSystemBars: Boolean = false,
    content: @Composable () -> Unit) {
    if (appearance != null) {
        AppAppearance(appearance) {
            LobsterTheme(forceLightSystemBars = forceLightSystemBars, content = content)
        }
        return
    }
    val dark = isSystemInDarkTheme()
    val view = androidx.compose.ui.platform.LocalView.current
    androidx.compose.runtime.SideEffect {
        val activity = generateSequence(view.context) { context ->
            (context as? android.content.ContextWrapper)?.baseContext?.takeIf { it !== context }
        }.filterIsInstance<android.app.Activity>().firstOrNull()
        activity?.window?.let { window ->
            androidx.core.view.WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = forceLightSystemBars || !dark
                isAppearanceLightNavigationBars = forceLightSystemBars || !dark
            }
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                window.isStatusBarContrastEnforced = false
                window.isNavigationBarContrastEnforced = false
            }
        }
    }
    val colors = if (dark) DarkColors else LightColors
    // MaterialTheme also supplies the ripple used by ordinary clickable modifiers.
    // Disable that default overlay while retaining custom InteractionSource feedback.
    CompositionLocalProvider(
        LocalLobsterDarkTheme provides dark,
        LocalContentColor provides colors.onBackground,
        LocalRippleConfiguration provides null,
    ) {
        MaterialTheme(colorScheme = colors,
            typography = LobsterTypography.Material, content = content)
    }
}

@Composable
internal fun conversationTextColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkConversationText else LobsterColors.ConversationText

@Composable
internal fun processTextColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkProcessText else LobsterColors.ProcessText

@Composable
internal fun titleTextColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkTitleText else LobsterColors.TitleText

@Composable
internal fun supportingIconColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkSupportingIcon else LobsterColors.SupportingIcon

@Composable
internal fun modalSurfaceColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkModalSurface else LobsterColors.ModalSurface

@Composable
internal fun modalBorderColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkModalBorder else LobsterColors.ModalBorder

@Composable
internal fun modalScrimColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkModalScrim else LobsterColors.ModalScrim

@Composable
internal fun toastSurfaceColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkToastSurface else LobsterColors.ToastSurface

@Composable
internal fun toastTextColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkToastText else LobsterColors.ToastText

@Composable
internal fun toastBorderColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkToastBorder else LobsterColors.ToastBorder

@Composable
internal fun toastShadowColor(): Color =
    if (isLobsterInDarkTheme()) LobsterColors.DarkToastShadow else LobsterColors.ToastShadow

@Composable
internal fun primaryActionSurface() =
    if (isLobsterInDarkTheme()) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface

@Composable
internal fun primaryActionText() =
    if (isLobsterInDarkTheme()) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText

@Composable
internal fun primaryActionDisabledSurface() =
    if (isLobsterInDarkTheme()) LobsterColors.DarkPrimaryActionDisabledSurface else LobsterColors.PrimaryActionDisabledSurface

@Composable
internal fun primaryActionButtonColors() = androidx.compose.material3.ButtonDefaults.buttonColors(
    containerColor = primaryActionSurface(), contentColor = primaryActionText(),
    disabledContainerColor = primaryActionDisabledSurface(),
    disabledContentColor = MaterialTheme.colorScheme.onSurfaceVariant,
)
