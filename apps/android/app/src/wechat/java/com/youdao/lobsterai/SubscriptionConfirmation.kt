package com.youdao.lobsterai

import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal fun renewalPrice(price: String, discount: EmployeeSubscriptionDiscount?) =
    if (discount == null) price else "${discount.label} · $price"

private val consentLabel get() = checkoutLabel("我已阅读并同意", "I have read and agree to")

@Composable
private fun agreementText(terms: String, compact: Boolean, trialPage: Boolean = false, includePrefix: Boolean = true,
                          onOpen: (Pair<String, String>) -> Unit): AnnotatedString {
    val ink = when {
        trialPage && compact -> drawerPalette().secondary
        !compact -> drawerPalette().primary
        isLobsterInDarkTheme() -> LobsterColors.DarkDeviceHelpLink
        else -> LobsterColors.DeviceHelpLink
    }
    val links = if (trialPage) listOf(
        L10n.source("《订阅服务条款》") to terms,
        L10n.source("《会员自动续费规则》") to HttpPurchasePlanCatalog.renewalUrl,
    ) else listOf(checkoutLabel("服务协议", "Service agreement") to BuildConfig.TERMS_URL,
        checkoutLabel("隐私政策", "Privacy policy") to BuildConfig.PRIVACY_URL,
        checkoutLabel("订阅服务条款", "Subscription terms") to terms,
        checkoutLabel("自动续费规则", "Automatic renewal rules") to HttpPurchasePlanCatalog.renewalUrl)
    val grouped = compact && !trialPage && !L10n.languageTag.startsWith("en")
    val linkStyle = if (trialPage && compact) LobsterTypography.Badge.toSpanStyle() else SpanStyle()
    val styles = TextLinkStyles(linkStyle.copy(color = ink, textDecoration = TextDecoration.Underline))
    return buildAnnotatedString {
        if (includePrefix) {
            append(if (trialPage) L10n.source("已阅读并同意") else consentLabel)
            append(" ")
        }
        links.forEachIndexed { index, link ->
            if (grouped && index == 2) append("\n")
            if (!grouped && index > 0) append(if (trialPage) checkoutLabel("和", " and ") else checkoutLabel("、", ", "))
            withLink(LinkAnnotation.Clickable(link.first, styles,
                linkInteractionListener = { if (LegalDocumentUrl.isAllowed(link.second)) onOpen(link) })) {
                append(if (grouped) "《${link.first}》" else link.first)
            }
        }
    }
}

@Composable
private fun AgreementRow(text: AnnotatedString, checked: Boolean, enabled: Boolean, modifier: Modifier = Modifier,
                         trialPage: Boolean = false,
                         onChange: (Boolean) -> Unit) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(48.dp).toggleable(checked, enabled = enabled, role = Role.Checkbox,
            onValueChange = onChange).semantics { contentDescription = consentLabel },
            contentAlignment = Alignment.Center) {
            PurchaseAgreementMark(selected = checked)
        }
        Text(text, color = drawerPalette().secondary, modifier = Modifier.weight(1f),
            style = if (trialPage) LobsterTypography.Caption.copy(fontSize = 11.5.sp) else LobsterTypography.Caption)
    }
}

@Composable
private fun AgreementDocument(policy: Pair<String, String>, onBack: () -> Unit) {
    SubscriptionPageDialog(title = policy.first, backEnabled = true, onBack = onBack) {
        key(policy.second) { PolicyWebContent(policy.second, Modifier.fillMaxSize()) }
    }
}

@Composable
internal fun SubscriptionTermsEntry(terms: String?, agreed: Boolean, enabled: Boolean, trialPage: Boolean = false,
                                    onChange: (Boolean) -> Unit) {
    var document by remember(terms) { mutableStateOf<Pair<String, String>?>(null) }
    val text = agreementText(terms.orEmpty(), compact = true, trialPage = trialPage) { if (enabled) document = it }
    // Keep the labels in place, without active links or consent until the quote is verified.
    AgreementRow(if (terms == null) AnnotatedString(text.text) else text, agreed, enabled && terms != null,
        modifier = if (trialPage) Modifier.offset(x = (-4).dp) else Modifier, trialPage = trialPage, onChange = onChange)
    document?.let { AgreementDocument(it) { document = null } }
}

@Composable
internal fun trialActionButtonColors(): ButtonColors {
    val black = Color(0xFF16151F)
    return ButtonDefaults.buttonColors(
        containerColor = black, contentColor = LobsterColors.PrimaryActionText,
        disabledContainerColor = black, disabledContentColor = LobsterColors.PrimaryActionText,
    )
}

@Composable
internal fun trialActionBorder() =
    if (isLobsterInDarkTheme()) BorderStroke(1.dp, LobsterColors.PrimaryActionText.copy(alpha = .22f)) else null

@Composable
internal fun TrialConsentDialog(terms: String, agreed: Boolean, onChange: (Boolean) -> Unit,
                                onDismiss: () -> Unit, onContinue: () -> Unit) {
    var showHint by remember(agreed) { mutableStateOf(false) }
    LobsterCenteredDialog(onDismiss, PaddingValues(20.dp), dimAmount = .60f) {
        Surface(Modifier.widthIn(max = 340.dp).fillMaxWidth(), shape = RoundedCornerShape(20.dp),
            color = modalSurfaceColor()) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 18.dp)
                .padding(top = 8.dp, bottom = 20.dp)) {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Text(checkoutLabel("请阅读并同意", "Please read and agree"),
                        Modifier.padding(horizontal = 36.dp).semantics { heading() },
                        textAlign = TextAlign.Center, color = titleTextColor(), style = LobsterTypography.NavigationTitle)
                    IconButton(onClick = onDismiss, modifier = Modifier.align(Alignment.CenterEnd).offset(x = 12.dp)) {
                        LobsterIcon(LobsterIconName.Close, 16.dp, tint = drawerPalette().secondary,
                            contentDescription = L10n.source("关闭"))
                    }
                }
                var document by remember(terms) { mutableStateOf<Pair<String, String>?>(null) }
                val links = agreementText(terms, compact = false, trialPage = true, includePrefix = false) { document = it }
                AgreementRow(links, agreed, enabled = true, modifier = Modifier.offset(x = (-6).dp), onChange = onChange)
                document?.let { AgreementDocument(it) { document = null } }
                if (showHint) {
                    Text(checkoutLabel("请先勾选订阅协议", "Please accept the subscription terms first."),
                        Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Polite },
                        textAlign = TextAlign.Center, color = drawerPalette().primary, style = LobsterTypography.Caption)
                }
                Button(onClick = { if (agreed) onContinue() else showHint = true },
                    modifier = Modifier.padding(top = 14.dp).fillMaxWidth().heightIn(min = 48.dp),
                    shape = RoundedCornerShape(24.dp), colors = trialActionButtonColors(), border = trialActionBorder()) {
                    Text(checkoutLabel("继续开通", "Continue"), style = LobsterTypography.ButtonLabel)
                }
            }
        }
    }
}

@Composable
internal fun SubscriptionConfirmation(
    name: String, price: String, hasCharge: Boolean, renewal: String?, settlement: JSONObject?, endAt: String?,
    terms: String, agreementKey: String?, existingOrder: Boolean, submitting: Boolean, loading: Boolean, status: String?,
    orderDetails: List<String>, orderActionLabel: String?,
    primaryEnabled: Boolean, canRetry: Boolean, onRetry: () -> Unit,
    onClose: () -> Unit, onPay: () -> Unit,
    credits: JSONObject? = null,
    trial: JSONObject? = null,
    discount: EmployeeSubscriptionDiscount? = null,
    cancelIsTrialUpgrade: Boolean = true,
    onCancelUpgrade: (() -> Unit)? = null,
    agreement: MutableState<Boolean> = remember(agreementKey) { mutableStateOf(false) },
) {
    var agreed by agreement
    var document by remember { mutableStateOf<Pair<String, String>?>(null) }
    val ink = drawerPalette().primary
    val muted = drawerPalette().secondary
    val enabled = (primaryEnabled || canRetry) && !loading
    var prompt by remember(agreementKey, enabled, existingOrder) { mutableStateOf(false) }
    var cancelPrompt by remember(agreementKey, onCancelUpgrade != null) { mutableStateOf(false) }
    val agreementText = agreementText(terms, compact = false, trialPage = trial != null) { if (!submitting) document = it }
    SubscriptionPageDialog(
        title = checkoutLabel("套餐订阅", "Subscription"),
        backEnabled = !submitting && !prompt && document == null,
        onBack = onClose,
    ) {
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(checkoutLabel("订单信息", "Order details"), color = muted, style = LobsterTypography.SecondaryBody)
            Surface(shape = RoundedCornerShape(18.dp), color = modalSurfaceColor()) {
                Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    SubscriptionDetailRow(name, if (trial != null) checkoutLabel("7天", "7 days") else checkoutLabel("1个月", "1 month"))
                    Text(price, color = ink, style = LobsterTypography.PageTitle)
                    HorizontalDivider(color = drawerPalette().separator)
                    discount?.let {
                        SubscriptionDetailRow(checkoutLabel("月费原价", "Regular monthly price"), checkoutMoney(it.originalFen))
                    }
                    SubscriptionDetailRow(if (hasCharge || trial != null) checkoutLabel("首期支付", "First payment") else checkoutLabel("套餐月价", "Monthly price"), price)
                    if (trial != null) {
                        SubscriptionDetailRow(checkoutLabel("体验积分", "Trial credits"), "1,000")
                        val first = trial.amountFen("firstRenewalAmountFen")?.takeIf { it != trial.amountFen("renewalAmountFen") }
                        first?.let {
                            SubscriptionDetailRow(checkoutLabel("首月续费", "First renewal"), checkoutMoney(it))
                        }
                        trial.value("firstRenewalDate")?.let {
                            SubscriptionDetailRow(checkoutLabel("预计首续日", "First renewal date"), it)
                        }
                        renewal?.let {
                            val label = if (first == null) checkoutLabel("到期后每月自动续费", "Monthly renewal after trial")
                                else checkoutLabel("此后每月", "Then monthly")
                            SubscriptionDetailRow(label, renewalPrice(it, discount))
                        }
                        formattedCreditCount(trial.value("renewalCredits"))?.let {
                            SubscriptionDetailRow(checkoutLabel("续订每月积分", "Monthly credits"), it)
                        }
                        if (discount == null) Text(checkoutLabel("体验结束后自动续订，可在订阅管理中取消。",
                            "Renews automatically after the trial. Cancel in subscription settings."),
                            color = muted, style = LobsterTypography.SecondaryBody)
                    } else {
                        renewal?.let { SubscriptionDetailRow(checkoutLabel("每月自动续费", "Monthly renewal"), renewalPrice(it, discount)) }
                    }
                    discount?.let { Text(it.renewalNote, color = muted, style = LobsterTypography.SecondaryBody) }
                    credits?.takeIf { trial == null }?.let { creditInfo ->
                        formatQuoteCredits(creditInfo.value("base"))?.let { base ->
                            SubscriptionDetailRow(checkoutLabel("每月基础积分", "Monthly base credits"), base)
                        }
                        formatQuoteCredits(creditInfo.value("bonus"))?.let { bonus ->
                            val campaignType = creditInfo.value("campaignType")
                            val firstMonth = campaignType == "double_eleven" || campaignType == "first_month_bonus"
                            val bonusLabel = if (firstMonth) checkoutLabel("首月赠分", "First-month bonus")
                            else checkoutLabel("赠送积分", "Bonus credits")
                            SubscriptionDetailRow(bonusLabel, bonus)
                        }
                        creditInfo.optLong("campaignEndAtEpochMs", -1L).takeIf { it > 0L }?.let { endEpoch ->
                            val deadline = runCatching {
                                DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
                                    .withZone(ZoneId.of("Asia/Shanghai"))
                                    .format(Instant.ofEpochMilli(endEpoch))
                            }.getOrNull()
                            if (deadline != null) {
                                Text(checkoutLabel("活动赠分需在 $deadline 前完成支付（北京时间）",
                                    "Campaign bonus applies to payments completed before $deadline (Beijing time)"),
                                    color = muted, style = LobsterTypography.Caption)
                            }
                        }
                    }
                    settlement?.let {
                        it.amountFen("estimatedRefundAmountFen")?.let { refund ->
                            SubscriptionDetailRow(checkoutLabel("原套餐预计退款", "Estimated previous-plan refund"), checkoutMoney(refund))
                        }
                        UpgradeCreditDetails(it, credits)
                    }
                    orderDetails.forEach { Text(it, color = muted, style = LobsterTypography.SecondaryBody) }
                    endAt?.let { raw -> runCatching {
                        DateTimeFormatter.ofPattern("yyyy/MM/dd").withZone(ZoneId.systemDefault()).format(Instant.parse(raw))
                    }.getOrNull() }?.let { SubscriptionDetailRow(checkoutLabel("有效期至", "Valid until"), it) }
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            status?.let { Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = muted, style = LobsterTypography.SecondaryBody) }
            val processing = checkoutLabel("处理中", "Processing")
            Button(onClick = {
                if (canRetry) onRetry() else if (agreed || existingOrder) onPay() else prompt = true
            }, enabled = enabled, colors = primaryActionButtonColors(),
                modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp), shape = RoundedCornerShape(13.dp)) {
                if (loading) CircularProgressIndicator(Modifier.size(22.dp).semantics { contentDescription = processing },
                    strokeWidth = 2.dp, color = LocalContentColor.current)
                else Text(if (canRetry) checkoutLabel("重新核对", "Check again") else
                    orderActionLabel ?: (checkoutLabel("微信支付", "WeChat Pay") + (if (hasCharge) " $price" else "")), style = LobsterTypography.CardTitle)
            }
            if (onCancelUpgrade != null) {
                TextButton(onClick = { cancelPrompt = true }, enabled = !loading, modifier = Modifier.fillMaxWidth()) {
                    Text(if (cancelIsTrialUpgrade) checkoutLabel("放弃本次升级", "Cancel this upgrade")
                        else checkoutLabel("取消订单", "Cancel order"), color = muted)
                }
            }
            if (!existingOrder || agreementKey != null) {
                AgreementRow(agreementText, agreed || existingOrder, !existingOrder && !loading) { agreed = it }
            }
        }
    }
    if (cancelPrompt && onCancelUpgrade != null) {
        LobsterConfirmationDialog(
            title = if (cancelIsTrialUpgrade) checkoutLabel("放弃本次升级？", "Cancel this upgrade?")
                else checkoutLabel("取消未支付订单？", "Cancel unpaid order?"),
            message = if (cancelIsTrialUpgrade) checkoutLabel("将关闭这笔未支付的订单。体验到期日不变，已关闭的自动续费不会恢复。",
                "This closes the unpaid order. Your trial end date stays the same. Canceled renewals stay off.")
                else checkoutLabel("将关闭这笔未支付的订单，关闭后可重新订阅。",
                "This closes the unpaid order. You can subscribe again once it closes."),
            cancelTitle = checkoutLabel("返回", "Back"),
            confirmTitle = if (cancelIsTrialUpgrade) checkoutLabel("放弃升级", "Cancel upgrade")
                else checkoutLabel("确认取消", "Cancel order"),
            onCancel = { cancelPrompt = false },
            onConfirm = { cancelPrompt = false; onCancelUpgrade() },
        )
    }
    if (prompt) {
        LobsterCompactConfirmationDialog(
            title = checkoutLabel("同意授权协议", "Subscription agreements"),
            cancelTitle = checkoutLabel("取消", "Cancel"),
            confirmTitle = checkoutLabel("同意", "Agree"),
            onCancel = { prompt = false },
            onConfirm = {
                if (prompt && enabled) {
                    prompt = false
                    agreed = true
                    onPay()
                }
            },
        ) {
            Text(agreementText, Modifier.fillMaxWidth(), color = muted,
                style = LobsterTypography.SecondaryBody, textAlign = TextAlign.Center)
        }
    }
    document?.let { AgreementDocument(it) { document = null } }
}

@Composable
private fun SubscriptionPageDialog(
    title: String, backEnabled: Boolean, onBack: () -> Unit, content: @Composable ColumnScope.() -> Unit,
) {
    var dismissRequested by remember { mutableStateOf(false) }
    LobsterFullScreenDialog(onDismissRequest = { if (backEnabled) dismissRequested = true }, revealBehind = true) {
        // The footer starts 20dp from the edge. Leave its checkbox and links fully tappable.
        SwipeBackLayer(onBack = onBack, enabled = backEnabled, edgeWidth = 20.dp) { requestBack ->
            LaunchedEffect(dismissRequested) {
                if (dismissRequested) {
                    dismissRequested = false
                    requestBack()
                }
            }
            Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.safeDrawingPadding().fillMaxSize()) {
                    Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp).heightIn(min = 56.dp)) {
                        IconButton(onClick = requestBack, enabled = backEnabled, modifier = Modifier.align(Alignment.CenterStart)) {
                            LobsterBackIcon()
                        }
                        Text(title, Modifier.align(Alignment.Center).padding(horizontal = 52.dp),
                            color = drawerPalette().primary, style = LobsterTypography.CardTitle, textAlign = TextAlign.Center)
                    }
                    content()
                }
            }
        }
    }
}

private fun upgradeGuideUrl(): String {
    val portal = if (AppConfiguration.environment == AppEnvironment.TEST) {
        LoginGateway.browserLogin?.portalBase(AppConfiguration.apiBaseUrl.toExternalForm())
            ?.toUri()?.takeIf { it.scheme == "https" && !it.host.isNullOrBlank() }
    } else null
    val site = portal ?: "https://lobsterai.youdao.com".toUri()
    return site.buildUpon().path(checkoutLabel("/docs/plan", "/en/docs/plan"))
        .clearQuery().fragment("upgrade").build().toString()
}

@Composable
private fun UpgradeCreditDetails(settlement: JSONObject, credits: JSONObject?) {
    val details = WechatUpgradeCredits.read(settlement, credits)
    val available = details?.available
        ?: settlement.optString("availableCredits").toBigDecimalOrNull()?.takeIf { it.signum() >= 0 } ?: return
    val settled = settlement.value("stage") == "settled"
    val title = if (settled) checkoutLabel("升级后可用积分", "Credits after upgrade")
        else checkoutLabel("升级后预计可用积分", "Estimated credits after upgrade")
    val formatter = remember(L10n.languageTag) {
        NumberFormat.getNumberInstance(Locale.forLanguageTag(L10n.languageTag)).apply {
            maximumFractionDigits = 3
            roundingMode = RoundingMode.HALF_UP
        }
    }
    val palette = drawerPalette()
    val link = if (isLobsterInDarkTheme()) LobsterColors.DarkDeviceHelpLink else LobsterColors.DeviceHelpLink
    val context = LocalContext.current
    val uris = LocalUriHandler.current
    var expanded by remember(settlement.value("targetPlanId"), settled) { mutableStateOf(true) }
    Column(Modifier.fillMaxWidth()) {
        HorizontalDivider(color = palette.separator)
        if (details == null) {
            Box(Modifier.padding(top = 12.dp)) { SubscriptionDetailRow(title, formatter.format(available)) }
        } else {
            Row(Modifier.fillMaxWidth().clickable(role = Role.Button,
                onClickLabel = if (expanded) checkoutLabel("收起明细", "Hide details") else checkoutLabel("展开明细", "Show details"),
                onClick = { expanded = !expanded }).heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(title, Modifier.weight(1f), style = LobsterTypography.Emphasis, color = palette.primary)
                if (expanded) Text(checkoutLabel("收起明细", "Hide details"), color = link, style = LobsterTypography.Caption)
                else Text(formatter.format(available), color = palette.primary, style = LobsterTypography.CardTitle)
                LobsterIcon(LobsterIconName.ChevronDown, 14.dp, Modifier.rotate(if (expanded) 180f else 0f), tint = link)
            }
            if (expanded) {
                Surface(shape = RoundedCornerShape(12.dp), color = palette.primary.copy(alpha = .04f),
                    border = BorderStroke(.5.dp, palette.separator)) {
                    Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        val bonus = formattedCreditCount(credits?.value("bonus"))
                        SubscriptionDetailRow(checkoutLabel("新套餐积分", "New plan credits"), "+ " + formatter.format(details.plan),
                            bonus?.let { checkoutLabel("含赠分 $it", "Includes $it bonus credits") })
                        SubscriptionDetailRow(checkoutLabel("原套餐已消耗", "Previous plan usage"), "− " + formatter.format(details.used))
                        if (details.waived.signum() > 0) {
                            SubscriptionDetailRow(checkoutLabel("赠分减免", "Bonus credits waived"), "+ " + formatter.format(details.waived))
                        }
                        HorizontalDivider(color = palette.separator)
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(if (settled) checkoutLabel("本次到账", "Credits received") else checkoutLabel("本次预计到账", "Estimated total"),
                                Modifier.weight(1f), color = palette.primary, style = LobsterTypography.Emphasis)
                            Text(formatter.format(available), color = palette.primary, style = LobsterTypography.NavigationTitle)
                        }
                    }
                }
            }
        }
        if (expanded || details == null) {
            Row(Modifier.clickable(role = Role.Button) {
                runCatching { uris.openUri(upgradeGuideUrl()) }.onFailure {
                    Toast.makeText(context, L10n.source("无法打开链接"), Toast.LENGTH_SHORT).show()
                }
            }.heightIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(checkoutLabel("查看升级折算规则", "View upgrade rules"), color = link, style = LobsterTypography.Caption)
                LobsterIcon(LobsterIconName.ChevronRight, 14.dp, tint = link)
            }
        }
    }
}

private fun formattedCreditCount(raw: String?): String? {
    val value = raw?.trim()?.toBigDecimalOrNull()?.stripTrailingZeros() ?: return null
    if (value.signum() <= 0) return null
    return NumberFormat.getNumberInstance(Locale.forLanguageTag(L10n.languageTag)).apply {
        maximumFractionDigits = value.scale().coerceAtLeast(0)
    }.format(value)
}

internal fun formatQuoteCredits(raw: String?): String? {
    val formatted = formattedCreditCount(raw) ?: return null
    return if (L10n.languageTag.startsWith("en", ignoreCase = true)) "$formatted credits" else "${formatted} 积分"
}

@Composable
internal fun SubscriptionDetailRow(title: String, value: String, note: String? = null) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title, color = drawerPalette().secondary, style = LobsterTypography.SecondaryBody)
            if (note != null) Text(note, color = drawerPalette().secondary, style = LobsterTypography.Caption)
        }
        Text(value, color = drawerPalette().primary, style = LobsterTypography.Emphasis)
    }
}

@Composable
internal fun PaymentReturnPrompt(onUnpaid: () -> Unit, onPaid: () -> Unit) {
    LobsterCompactConfirmationDialog(
        title = checkoutLabel("温馨提示", "Payment status"),
        cancelTitle = checkoutLabel("未支付", "Not paid"),
        confirmTitle = checkoutLabel("已支付", "Paid"),
        onCancel = onUnpaid, onConfirm = onPaid,
    ) {
        Text(checkoutLabel("是否已完成支付？", "Have you completed payment?"),
            color = drawerPalette().secondary, style = LobsterTypography.Body)
    }
}
