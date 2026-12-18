package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties

/** Consent changes only after an explicit confirmation; opening links keeps the prompt pending. */
@Composable
internal fun LoginConsentDialog(available: Boolean, onPrivacy: () -> Unit, onTerms: () -> Unit,
    onDismiss: () -> Unit, onConfirm: () -> Unit,
    language: AppLanguage = AppLanguage.SIMPLIFIED_CHINESE) {
    fun t(value: String) = L10n.source(value, language)
    LobsterCompactConfirmationDialog(title = t("同意协议与隐私保护"), cancelTitle = t("不同意"),
        confirmTitle = t("同意并登录"), confirmEnabled = available, onCancel = onDismiss, onConfirm = onConfirm) {
        ConsentMessage(onPrivacy, onTerms, language)
    }
}

@Composable
private fun ConsentMessage(onPrivacy: () -> Unit, onTerms: () -> Unit, language: AppLanguage) {
    fun t(value: String) = L10n.source(value, language)
    val style = LobsterTypography.SecondaryBody.copy(fontSize = 13.sp, lineHeight = 20.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val linkStyle = TextLinkStyles(style = SpanStyle(
        color = if (isLobsterInDarkTheme()) LobsterColors.DarkTitleText else LobsterColors.TitleText,
        textDecoration = TextDecoration.Underline,
    ))
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val prefix = t("我已阅读并同意")
        val privacy = t("个人信息处理规则")
        val terms = t("服务协议")
        val conjunction = if (language == AppLanguage.ENGLISH) " and " else "和"
        val fullText = prefix + privacy + conjunction + terms
        val split = measurer.measure(fullText, style, softWrap = false).size.width > with(density) { maxWidth.toPx() }
        val text = buildAnnotatedString {
            append(if (split) prefix.trimEnd() else prefix)
            if (split) append("\n")
            withLink(LinkAnnotation.Clickable("privacy", linkStyle) { onPrivacy() }) { append(privacy) }
            append(conjunction)
            withLink(LinkAnnotation.Clickable("terms", linkStyle) { onTerms() }) { append(terms) }
        }
        Text(text, Modifier.fillMaxWidth(), style = style)
    }
}
