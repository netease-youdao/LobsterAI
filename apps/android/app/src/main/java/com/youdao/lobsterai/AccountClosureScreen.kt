package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.withLink
import androidx.compose.foundation.Image
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

internal const val CLOSURE_NOTICE_URL = "https://c.youdao.com/dict/hardware/law/cancel_account.html"
internal const val CLOSURE_MANUAL_URL = "https://shared.ydstatic.com/dict/market/cancel_dict_account/index.html"

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun AccountClosureScreen(model: AccountClosureState, language: AppLanguage, modifier: Modifier = Modifier,
    openDocument: (String, String) -> Unit, onLogin: () -> Unit, onFailed: () -> Unit) {
    fun text(key: String) = closureText(key, language)
    val colors = MaterialTheme.colorScheme
    val dark = colors.surface.luminance() < 0.5f
    val danger = if (dark) Color(0xFFFF9B91) else Color(0xFFB42318)
    val accent = if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
    val agreementTarget = remember { BringIntoViewRequester() }
    val scrolling = rememberScrollState()
    LaunchedEffect(model.agreementPrompt) {
        if (model.agreementPrompt > 0) agreementTarget.bringIntoView()
    }
    LaunchedEffect(model.phase) {
        if (model.phase == ClosurePhase.FAILED) { kotlinx.coroutines.delay(2000); onFailed() }
        if (model.phase == ClosurePhase.BLOCKED || model.phase == ClosurePhase.SUCCESS) scrolling.scrollTo(0)
    }
    Column(modifier.fillMaxSize().background(colors.background)) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scrolling).navigationContentInset().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            when (model.phase) {
                ClosurePhase.LOADING -> {
                    Column(Modifier.fillMaxWidth().padding(top = 40.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        LobsterActivityIndicator(color = colors.onSurfaceVariant)
                        Text(text("closure.loading"),
                            modifier = Modifier.fillMaxWidth(),
                            color = colors.onSurfaceVariant,
                            textAlign = TextAlign.Center,
                            style = LobsterTypography.Body)
                    }
                }
                ClosurePhase.FAILED -> Text(text(model.message ?: "closure.network_error"), color = danger, style = LobsterTypography.Body)
                ClosurePhase.SUCCESS -> {
                    ClosureStatusHeader(LobsterIconName.CheckCircleFilled,
                        if (dark) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess,
                        text("closure.success_title"), text("closure.success_message"))
                }
                ClosurePhase.BLOCKED -> {
                    ClosureStatusHeader(LobsterIconName.AlertCircle,
                        if (dark) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning,
                        text("closure.blocked_title"), text("closure.blocked_message"))
                    val reasons = buildList {
                        model.lobsterEligibility?.reasonKey?.let { key ->
                            add(text("closure.lobster") to text(key))
                        }
                        if (model.sharedAccountBlocked) {
                            add(text("closure.dict") to text("closure.balance_reason"))
                            add(text("closure.trans") to text("closure.balance_reason"))
                            add(text("closure.course") to text("closure.course_reason"))
                        }
                    }
                    Surface(shape = RoundedCornerShape(12.dp), color = colors.surface,
                        modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                            reasons.forEachIndexed { index, (title, message) ->
                                if (index > 0) HorizontalDivider()
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Text(title, Modifier.semantics { heading() }, style = LobsterTypography.CardTitle)
                                    Text(message, color = colors.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
                                }
                            }
                        }
                    }
                }
                ClosurePhase.READY, ClosurePhase.SUBMITTING -> {
                    Text(text("closure.risk_title"),
                        modifier = Modifier.padding(bottom = 8.dp).semantics { heading() },
                        style = LobsterTypography.SectionTitle)
                    ClosureCard(text("closure.lobster"), listOf(text("closure.lobster_benefits"), text("closure.related_data")), icon = R.drawable.launch_logo)
                    model.risks.forEach { risk ->
                        ClosureCard(risk.name, risk.tips, remoteIcon = risk.iconUrl)
                    }
                    Column(Modifier.bringIntoViewRequester(agreementTarget)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(48.dp).toggleable(value = model.accepted,
                                enabled = model.phase == ClosurePhase.READY, role = Role.Checkbox,
                                onValueChange = { model.accepted = it })
                                .semantics { contentDescription = text("closure.accept") }, contentAlignment = Alignment.Center) {
                                Box(Modifier.size(18.dp).clip(RoundedCornerShape(3.dp))
                                    .background(if (model.accepted) accent.copy(alpha = 0.08f) else colors.surface)
                                    .border(1.dp, if (model.accepted) accent else colors.onSurfaceVariant, RoundedCornerShape(3.dp)),
                                    contentAlignment = Alignment.Center) {
                                    if (model.accepted) LobsterIcon(LobsterIconName.Check, 13.dp, tint = accent, contentDescription = null)
                                }
                            }
                            val noticeTitle = text("closure.notice_title")
                            val agreement = text("closure.accept")
                            val attributed = buildAnnotatedString {
                                val start = agreement.indexOf(noticeTitle)
                                if (start < 0) append(agreement) else {
                                    append(agreement.substring(0, start))
                                    withLink(LinkAnnotation.Clickable("notice",
                                        TextLinkStyles(style = SpanStyle(color = accent, textDecoration = TextDecoration.Underline)),
                                        linkInteractionListener = {
                                            if (model.phase == ClosurePhase.READY) openDocument(noticeTitle, CLOSURE_NOTICE_URL)
                                        })) { append(noticeTitle) }
                                    append(agreement.substring(start + noticeTitle.length))
                                }
                            }
                            Text(attributed, Modifier.weight(1f), style = LobsterTypography.SecondaryBody)

                        }
                        if (model.message == "closure.accept_error" && !model.accepted)
                            Text(text("closure.accept_error"), color = danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = LobsterTypography.SecondaryBody)
                    }
                    Text(text("closure.notice"), color = colors.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
                }
            }
        }
        if (model.phase in listOf(ClosurePhase.READY, ClosurePhase.SUBMITTING, ClosurePhase.BLOCKED, ClosurePhase.SUCCESS)) {
            HorizontalDivider()
            Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp)) {
                if (model.message != null && model.message != "closure.accept_error" && model.phase == ClosurePhase.READY)
                    Text(text(model.message!!), color = danger, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = LobsterTypography.Body)
                val actionColor = if (model.phase == ClosurePhase.READY || model.phase == ClosurePhase.SUBMITTING) danger else accent
                Button(onClick = {
                    when (model.phase) {
                        ClosurePhase.SUCCESS -> onLogin()
                        ClosurePhase.BLOCKED -> openDocument(text("closure.manual_title"), CLOSURE_MANUAL_URL)
                        ClosurePhase.READY -> if (model.confirm()) model.confirmation = 1
                        else -> Unit
                    }
                }, enabled = model.phase != ClosurePhase.SUBMITTING,
                    shape = RoundedCornerShape(12.dp),
                    border = if (model.phase == ClosurePhase.BLOCKED) null else BorderStroke(1.dp, actionColor.copy(alpha = 0.2f)),
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
                    colors = if (model.phase == ClosurePhase.BLOCKED) primaryActionButtonColors() else ButtonDefaults.buttonColors(
                        containerColor = actionColor.copy(alpha = 0.08f),
                        contentColor = actionColor,
                        disabledContainerColor = actionColor.copy(alpha = 0.044f),
                        disabledContentColor = actionColor.copy(alpha = 0.55f)),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                    if (model.phase == ClosurePhase.SUBMITTING) {
                        LobsterActivityIndicator(color = actionColor)
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(text(when (model.phase) {
                        ClosurePhase.SUCCESS -> "closure.login"
                        ClosurePhase.BLOCKED -> "closure.manual"
                        ClosurePhase.SUBMITTING -> "closure.submitting"
                        else -> "closure.submit"
                    }),
                        style = LobsterTypography.ButtonLabel, textAlign = TextAlign.Center)
                }
            }
        }
    }
    if (model.confirmation > 0) {
        val final = model.confirmation == 2
        LobsterConfirmationDialog(
            title = text(if (final) "closure.confirm_final_title" else "closure.confirm_title"),
            message = text(if (final) "closure.confirm_final_message" else "closure.confirm_message"),
            cancelTitle = if (language == AppLanguage.ENGLISH) "Cancel" else "取消",
            confirmTitle = text(if (final) "closure.confirm_final" else "closure.continue"),
            onCancel = { model.confirmation = 0 },
            onConfirm = { if (final) model.submit() else if (model.confirm()) model.confirmation = 2 else model.confirmation = 0 })
    }
}

@Composable
private fun ClosureCard(title: String, rows: List<String>, icon: Int? = null, remoteIcon: String? = null) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surface, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (icon != null) Image(painterResource(icon), contentDescription = null, modifier = Modifier.size(24.dp))
                if (remoteIcon != null) key(remoteIcon) { ClosureProductIcon(remoteIcon) }
                Text(title,
                    modifier = Modifier.semantics { heading() },
                    style = LobsterTypography.CardTitle)
            }
            HorizontalDivider()
            rows.forEach { text -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("·", modifier = Modifier.clearAndSetSemantics {},
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Emphasis)
                Text(text, style = LobsterTypography.SecondaryBody)
            } }
        }
    }
}

@Composable
private fun ClosureProductIcon(url: String) {
    val directory = LocalContext.current.applicationContext.cacheDir
    val image by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, url) {
        value = withContext(Dispatchers.IO) {
            try {
                val bytes = closureIconClient(directory).get(url, 2 * 1024 * 1024, image = true)
                ExpertAvatarStore.decode(bytes)?.asImageBitmap()
            } catch (_: java.io.IOException) {
                null
            }
        }
    }
    val bitmap = image
    if (bitmap != null) Image(bitmap, contentDescription = null, modifier = Modifier.size(24.dp))
    else LobsterIcon(LobsterIconName.Grid, 24.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant, contentDescription = null)
}

private var riskImageClient: ExpertAvatarHttpClient? = null

@Synchronized
private fun closureIconClient(cacheDir: java.io.File): ExpertAvatarHttpClient =
    riskImageClient ?: ExpertAvatarHttpClient(java.io.File(cacheDir, "closure-icons")).also { riskImageClient = it }

@Composable
private fun ClosureStatusHeader(icon: LobsterIconName, color: Color, title: String, message: String) {
    Column(Modifier.fillMaxWidth().padding(vertical = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Box(Modifier.size(72.dp).background(color.copy(alpha = 0.1f), CircleShape),
            contentAlignment = Alignment.Center) {
            LobsterIcon(icon, 40.dp, tint = color, contentDescription = null)
        }
        Text(title, Modifier.semantics { heading() }, style = LobsterTypography.SectionTitle,
            textAlign = TextAlign.Center)
        Text(message, color = MaterialTheme.colorScheme.onSurfaceVariant,
            style = LobsterTypography.Body, textAlign = TextAlign.Center)
    }
}
