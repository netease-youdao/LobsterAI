package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.math.BigDecimal
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
internal fun SubscriptionConfirmation(
    name: String, price: String, hasCharge: Boolean, renewal: String?, settlement: JSONObject?, endAt: String?,
    terms: String, agreementKey: String?, existingOrder: Boolean, submitting: Boolean, loading: Boolean, status: String?,
    orderDetails: List<String>, orderActionLabel: String?,
    primaryEnabled: Boolean, canRetry: Boolean, onRetry: () -> Unit,
    onClose: () -> Unit, onPay: () -> Unit,
    credits: JSONObject? = null,
) {
    var agreed by remember(agreementKey) { mutableStateOf(false) }
    var document by remember { mutableStateOf<Pair<String, String>?>(null) }
    val ink = drawerPalette().primary
    val muted = drawerPalette().secondary
    val enabled = (primaryEnabled || canRetry) && !loading
    var prompt by remember(agreementKey, enabled, existingOrder) { mutableStateOf(false) }
    val consent = checkoutLabel("我已阅读并同意", "I have read and agree to")
    val links = listOf(checkoutLabel("服务协议", "Service agreement") to BuildConfig.TERMS_URL,
        checkoutLabel("隐私政策", "Privacy policy") to BuildConfig.PRIVACY_URL,
        checkoutLabel("订阅服务条款", "Subscription terms") to terms,
        checkoutLabel("自动续费规则", "Automatic renewal rules") to HttpPurchasePlanCatalog.renewalUrl)
    val agreementText = buildAnnotatedString {
        append("$consent ")
        links.forEachIndexed { index, link ->
            if (index > 0) append(checkoutLabel("、", ", "))
            withLink(LinkAnnotation.Clickable(link.first,
                TextLinkStyles(SpanStyle(color = ink, textDecoration = TextDecoration.Underline)),
                linkInteractionListener = { if (!submitting && LegalDocumentUrl.isAllowed(link.second)) document = link })) {
                append(link.first)
            }
        }
    }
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
                    SubscriptionDetailRow(name, checkoutLabel("1个月", "1 month"))
                    Text(price, color = ink, style = LobsterTypography.PageTitle)
                    HorizontalDivider(color = drawerPalette().separator)
                    SubscriptionDetailRow(if (hasCharge) checkoutLabel("首期支付", "First payment") else checkoutLabel("套餐月价", "Monthly price"), price)
                    renewal?.let { SubscriptionDetailRow(checkoutLabel("每月自动续费", "Monthly renewal"), it) }
                    credits?.let { creditInfo ->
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
                        it.value("availableCredits")?.let { credits -> SubscriptionDetailRow(checkoutLabel("升级后预计可用积分", "Estimated credits after upgrade"), credits) }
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
            if (!existingOrder || agreementKey != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(48.dp).toggleable(agreed || existingOrder, enabled = !existingOrder && !loading, role = Role.Checkbox,
                        onValueChange = { agreed = it }).semantics { contentDescription = consent },
                        contentAlignment = Alignment.Center) {
                        PurchaseAgreementMark(selected = agreed || existingOrder)
                    }
                    Text(agreementText, color = muted, style = LobsterTypography.Caption, modifier = Modifier.weight(1f))
                }
            }
        }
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
    document?.let { policy ->
        SubscriptionPageDialog(title = policy.first, backEnabled = !submitting, onBack = { document = null }) {
            key(policy.second) { PolicyWebContent(policy.second, Modifier.fillMaxSize()) }
        }
    }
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

private fun formatQuoteCredits(raw: String?): String? {
    val value = raw?.trim()?.toBigDecimalOrNull()?.stripTrailingZeros() ?: return null
    if (value.signum() <= 0) return null
    val formatted = NumberFormat.getNumberInstance(Locale.forLanguageTag(L10n.languageTag)).apply {
        maximumFractionDigits = value.scale().coerceAtLeast(0)
    }.format(value)
    return if (L10n.languageTag.startsWith("en", ignoreCase = true)) "$formatted credits" else "${formatted} 积分"
}

@Composable
internal fun SubscriptionDetailRow(title: String, value: String) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(title, Modifier.weight(1f), color = drawerPalette().secondary, style = LobsterTypography.SecondaryBody)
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
