package com.youdao.lobsterai

import android.content.Intent
import android.net.Uri
import android.widget.Toast
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal fun billingError(error: Throwable, language: AppLanguage): String = when {
    usageNeedsLogin(error) -> billingText("loginExpired", language)
    error is ProfileHttpException && !error.message.isNullOrBlank() -> error.message.orEmpty()
    error is java.net.UnknownHostException || error is java.net.ConnectException -> billingText("offline", language)
    else -> billingText("loadFailed", language)
}

@Composable internal fun billSecondaryColor() =
    if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText

@Composable internal fun BillCard(spacing: Dp = 8.dp, horizontalInset: Dp = 18.dp, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().profileCard()
        .padding(horizontal = horizontalInset, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(spacing), content = content)
}

@Composable internal fun BillButton(label: String, enabled: Boolean, modifier: Modifier = Modifier, busy: Boolean = false, click: () -> Unit) {
    Button(onClick = click, enabled = enabled, modifier = modifier.heightIn(min = 48.dp),
        colors = primaryActionButtonColors(), shape = RoundedCornerShape(12.dp)) {
        if (busy) {
            LobsterActivityIndicator(color = LocalContentColor.current)
            Spacer(Modifier.width(8.dp))
        }
        Text(label, style = LobsterTypography.ButtonLabel)
    }
}

@Composable internal fun BillLink(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    TextButton(onClick = onClick, enabled = enabled,
        colors = ButtonDefaults.textButtonColors(contentColor = drawerPalette().primary)) {
        Text(label, style = LobsterTypography.Emphasis)
    }
}

@Composable internal fun BillMetric(label: String, value: String) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, color = billSecondaryColor(), style = LobsterTypography.Caption)
        Text(value, style = LobsterTypography.CardTitle)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun BillingScreen(api: BillingApi, language: AppLanguage, modifier: Modifier = Modifier,
    onLogin: () -> Unit) {
    val scope = rememberCoroutineScope()
    val colors = drawerPalette()
    val large = LocalDensity.current.fontScale > 1.3f
    var orders by remember { mutableStateOf<List<BillOrder>?>(null) }
    var failure by remember { mutableStateOf<Throwable?>(null) }
    var loading by remember { mutableStateOf(false) }
    var selecting by remember { mutableStateOf(false) }
    var selected by remember { mutableStateOf(emptySet<String>()) }
    var form by remember { mutableStateOf<List<BillOrder>?>(null) }
    var detail by remember { mutableStateOf<BillOrder?>(null) }
    var submitted by remember { mutableStateOf(false) }
    val eligible = remember(orders) { orders.orEmpty().filter { it.eligible } }
    val chosen = eligible.filter { it.id in selected }
    fun t(k: String, vararg args: Any) = billingText(k, language, *args)
    suspend fun reload() {
        if (loading) return
        loading = true
        try {
            val next = api.orders()
            orders = next
            val ids = next.filter { it.eligible }.map { it.id }.toSet()
            selected = selected.intersect(ids)
            if (ids.isEmpty()) selecting = false
            failure = null
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) {
            failure = error
            orders = null
            selecting = false
            selected = emptySet()
        } finally { loading = false }
    }
    LaunchedEffect(api) { reload() }
    Column(modifier.fillMaxSize().background(profileCanvas()), horizontalAlignment = Alignment.CenterHorizontally) {
        LobsterPullToRefresh(isRefreshing = loading && orders != null, onRefresh = { scope.launch { reload() } },
            modifier = Modifier.weight(1f).widthIn(max = 660.dp).fillMaxWidth()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp,
                top = LocalNavigationContentTop.current + 12.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                val error = failure
                val rows = orders
                when {
                    error != null -> item {
                        Text(billingError(error, language))
                        BillLink(t(if (usageNeedsLogin(error)) "login" else "retry"), !loading) {
                            if (usageNeedsLogin(error)) onLogin() else scope.launch { reload() }
                        }
                    }
                    rows == null -> item { Box(Modifier.fillMaxWidth().padding(32.dp), contentAlignment = Alignment.Center) { LobsterActivityIndicator() } }
                    else -> {
                        if (rows.isEmpty()) item {
                            Column(Modifier.fillMaxWidth().profileCard().padding(vertical = 44.dp), verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                ProfileSymbol(R.drawable.profile_bill_document, 28.dp, colors.tertiary)
                                Text(t("empty"), color = colors.secondary, style = LobsterTypography.Body.copy(fontSize = 15.sp))
                            }
                        } else {
                            item {
                                BillCard {
                                    Text(t("available"), color = billSecondaryColor(), style = LobsterTypography.SecondaryBody)
                                    Text(billMoney(eligible.sumOf { it.amount }), style = LobsterTypography.DisplayTitle)
                                    HorizontalDivider(color = colors.separator)
                                    val paid = billMoney(rows.sumOf { it.amount })
                                    val count = rows.count { it.status == "issued" }.toString()
                                    if (large) {
                                        BillMetric(t("paid"), paid)
                                        BillMetric(t("issuedOrders"), count)
                                    } else Row {
                                        Box(Modifier.weight(1f)) { BillMetric(t("paid"), paid) }
                                        Box(Modifier.weight(1f)) { BillMetric(t("issuedOrders"), count) }
                                    }
                                }
                            }
                            item {
                                val actions: @Composable () -> Unit = {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        if (selecting) {
                                            val candidates = eligible.take(InvoiceDraft.LIMIT).map { it.id }.toSet()
                                            val toggle = if (selected == candidates) ToggleableState.On
                                                else if (selected.any { it in candidates }) ToggleableState.Indeterminate else ToggleableState.Off
                                            Row(Modifier.clickable(role = Role.Checkbox) {
                                                selected = if (toggle == ToggleableState.On) emptySet() else candidates
                                            }.semantics { toggleableState = toggle }.heightIn(min = 48.dp).padding(horizontal = 6.dp),
                                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                                BillCheck(toggle)
                                                Text(t(if (eligible.size > InvoiceDraft.LIMIT) "first50" else "selectAll"), style = LobsterTypography.Emphasis)
                                            }
                                        }
                                        Box(Modifier.clickable(enabled = eligible.isNotEmpty(), role = Role.Button) {
                                            selecting = !selecting
                                            selected = emptySet()
                                            submitted = false
                                        }.sizeIn(minWidth = 48.dp, minHeight = 48.dp), contentAlignment = Alignment.Center) {
                                            val shape = RoundedCornerShape(50)
                                            Text(t(if (selecting) "cancel" else "batch"), color = if (eligible.isEmpty()) supportingIconColor() else colors.primary,
                                                style = LobsterTypography.Emphasis, modifier = Modifier.clip(shape)
                                                    .background(if (selecting) Color.Transparent else colors.selectedSurface)
                                                    .padding(horizontal = 12.dp, vertical = 8.dp))
                                        }
                                    }
                                }
                                val title: @Composable () -> Unit = { Text(t("records"), Modifier.semantics { heading() }, style = LobsterTypography.NavigationTitle) }
                                if (large) Column { title(); Box(Modifier.align(Alignment.End)) { actions() } }
                                else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                    title()
                                    actions()
                                }
                            }
                            items(rows, key = { it.id }) { order ->
                                val checked = order.id in selected
                                val enabled = !loading && (!selecting || order.eligible && (checked || selected.size < InvoiceDraft.LIMIT))
                                BillRow(order, language, large, selecting, checked, enabled) {
                                    submitted = false
                                    if (selecting) selected = if (checked) selected - order.id else selected + order.id
                                    else if (order.eligible) form = listOf(order) else detail = order
                                }
                            }
                        }
                        item { BillingHelp(language) }
                    }
                }
            }
        }
        if (submitted || selecting) {
            HorizontalDivider(color = colors.separator)
            val bar = Modifier.fillMaxWidth().background(colors.iconSurface).navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 10.dp)
            val amount: @Composable () -> Unit = { BillMetric(t("selectedCount", chosen.size), billMoney(invoiceAmount(chosen))) }
            val next: @Composable (Modifier) -> Unit = { m ->
                BillButton(t("continue"), chosen.isNotEmpty() && !loading, m) { form = chosen }
            }
            if (submitted) Row(bar, verticalAlignment = Alignment.CenterVertically) {
                LobsterIcon(LobsterIconName.CheckCircleFilled, 22.dp, tint = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess)
                Column(Modifier.weight(1f).padding(horizontal = 12.dp)) {
                    Text(t("submitted"), style = LobsterTypography.Emphasis)
                    Text(t("delivery"), style = LobsterTypography.Caption)
                }
                BillLink(t("done")) { submitted = false }
            } else if (large) Column(bar) { amount(); next(Modifier.fillMaxWidth()) }
            else Row(bar, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                amount()
                next(Modifier.widthIn(min = 140.dp))
            }
        }
    }
    form?.let { batch ->
        InvoiceForm(batch, api, language) { exit ->
            form = null
            if (exit == InvoiceExit.SUBMITTED || exit == InvoiceExit.RESET) {
                selected = emptySet()
                selecting = false
                submitted = exit == InvoiceExit.SUBMITTED
            }
            if (exit != InvoiceExit.CANCEL) scope.launch { reload() }
        }
    }
    detail?.let { order ->
        InvoiceDetailSheet(order.id, api, language) { detail = null; scope.launch { reload() } }
    }
}

@Composable private fun BillCheck(state: ToggleableState) {
    val marked = state != ToggleableState.Off
    Box(Modifier.size(22.dp).then(if (marked) Modifier.background(purchaseAccent(), CircleShape)
        else Modifier.border(1.5.dp, supportingIconColor(), CircleShape)), contentAlignment = Alignment.Center) {
        if (state == ToggleableState.On) LobsterIcon(LobsterIconName.Check, 16.dp, tint = primaryActionText())
        if (state == ToggleableState.Indeterminate) Spacer(Modifier.size(10.dp, 2.dp).background(primaryActionText()))
    }
}

@Composable private fun BillRow(order: BillOrder, language: AppLanguage, large: Boolean, selecting: Boolean,
    checked: Boolean, enabled: Boolean, click: () -> Unit) {
    val colors = drawerPalette()
    val shape = RoundedCornerShape(18.dp)
    val status = billStatus(order.status)
    val statusColor = when (status) {
        "issued" -> if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess
        "processing" -> if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
        "failed" -> MaterialTheme.colorScheme.error
        else -> supportingIconColor()
    }
    Row(Modifier.fillMaxWidth().alpha(if (enabled) 1f else .65f).profileCard()
        .then(if (checked) Modifier.border(1.dp, supportingIconColor(), shape) else Modifier)
        .clickable(enabled = enabled, role = if (selecting) Role.Checkbox else Role.Button, onClick = click)
        .then(if (selecting) Modifier.semantics { toggleableState = ToggleableState(checked) } else Modifier)
        .padding(16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        if (selecting) BillCheck(ToggleableState(checked))
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val name = order.name ?: billingText("order", language)
            if (large) {
                Text(name, style = LobsterTypography.CardTitle)
                Text(billMoney(order.amount), style = LobsterTypography.NavigationTitle)
            } else Row {
                Text(name, Modifier.weight(1f), style = LobsterTypography.CardTitle)
                Text(billMoney(order.amount), style = LobsterTypography.NavigationTitle)
            }
            order.date?.let { Text(it, color = billSecondaryColor(), style = LobsterTypography.SecondaryBody) }
            Text(billingText("orderNumber", language, order.id), color = billSecondaryColor(), style = LobsterTypography.Caption)
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(billingText(status, language), color = statusColor, style = LobsterTypography.Badge,
                    modifier = Modifier.background(statusColor.copy(alpha = .09f), CircleShape).padding(horizontal = 8.dp, vertical = 3.dp))
                Spacer(Modifier.weight(1f))
                if (!selecting) {
                    Text(billingText(if (order.eligible) "apply" else "detail", language), style = LobsterTypography.Emphasis)
                    LobsterIcon(LobsterIconName.ChevronRight, 14.dp)
                }
            }
        }
    }
}

@Composable private fun BillingHelp(language: AppLanguage) {
    val context = LocalContext.current
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        HorizontalDivider(Modifier.padding(vertical = 8.dp), color = drawerPalette().separator)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LobsterIcon(LobsterIconName.InfoCircle, 18.dp, tint = supportingIconColor())
            Text(billingText("helpTitle", language), color = billSecondaryColor(), style = LobsterTypography.Emphasis)
        }
        Column(Modifier.padding(start = 26.dp)) {
            Text(billingText("scope", language), color = billSecondaryColor(), style = LobsterTypography.SecondaryBody)
            val link: @Composable (String, String, Alignment) -> Unit = { label, url, alignment ->
                Box(Modifier.clickable(role = Role.Button) {
                    try { context.startActivity(Intent(if (url.startsWith("tel:")) Intent.ACTION_DIAL else Intent.ACTION_VIEW, Uri.parse(url))) }
                    catch (_: android.content.ActivityNotFoundException) {
                        Toast.makeText(context, billingText("linkFailed", language), Toast.LENGTH_SHORT).show()
                    }
                }.heightIn(min = 48.dp), contentAlignment = alignment) {
                    Text(label, textDecoration = TextDecoration.Underline, style = LobsterTypography.SecondaryBody, color = billSecondaryColor())
                }
            }
            val history: @Composable () -> Unit = { link(billingText("appleHistory", language), "https://reportaproblem.apple.com/", Alignment.CenterStart) }
            val support: @Composable () -> Unit = { link(billingText("appleSupport", language), "https://support.apple.com/zh-cn/contact", Alignment.CenterStart) }
            if (LocalDensity.current.fontScale > 1.3f) { history(); support() }
            else Row(horizontalArrangement = Arrangement.spacedBy(20.dp)) { history(); support() }
            link(billingText("applePhone", language, "400-666-8800"), "tel:4006668800", Alignment.TopStart)
        }
    }
}
