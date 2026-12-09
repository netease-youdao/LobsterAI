package com.youdao.lobsterai

import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONException
import java.io.IOException
import java.net.ConnectException
import java.net.UnknownHostException

internal enum class InvoiceExit { CANCEL, RECONCILE, RESET, SUBMITTED }

private enum class InvoiceAction(val key: String) { SUBMIT("submit"), VERIFY("verify"), REFRESH("refresh") }

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun InvoicePanel(title: String, language: AppLanguage, busy: Boolean, onDismiss: () -> Unit,
    horizontalInset: Dp = 20.dp, footer: (@Composable () -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val busyNow by rememberUpdatedState(busy)
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !busyNow })
    val sticky = LocalConfiguration.current.screenHeightDp >= 480 && LocalDensity.current.fontScale <= 1.3f
    LobsterBottomSheet(onDismissRequest = { if (!busy) onDismiss() }, sheetState = state, dragHandle = null,
        containerColor = profileCanvas()) {
        val focus = LocalFocusManager.current
        Column(Modifier.fillMaxWidth().fillMaxHeight(.94f).imePadding()
            .pointerInput(focus) { detectTapGestures { focus.clearFocus() } },
            horizontalAlignment = Alignment.CenterHorizontally) {
            Row(Modifier.widthIn(max = 600.dp).fillMaxWidth().padding(start = horizontalInset, end = 12.dp, top = 10.dp, bottom = 6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f).semantics { heading() }, color = titleTextColor(), style = LobsterTypography.SectionTitle)
                IconButton(onClick = onDismiss, enabled = !busy, modifier = Modifier.size(44.dp)) {
                    LobsterIcon(LobsterIconName.Close, 18.dp, contentDescription = billingText("close", language))
                }
            }
            Column(Modifier.weight(1f).widthIn(max = 600.dp).fillMaxWidth().verticalScroll(rememberScrollState())
                .padding(horizontal = horizontalInset, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
                content()
                if (!sticky) footer?.invoke()
            }
            if (sticky && footer != null) {
                HorizontalDivider(thickness = .5.dp, color = drawerPalette().separator)
                Box(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface), contentAlignment = Alignment.Center) {
                    Column(Modifier.widthIn(max = 600.dp).fillMaxWidth().padding(horizontal = horizontalInset, vertical = 10.dp)) { footer() }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable internal fun InvoiceForm(orders: List<BillOrder>, api: BillingApi, language: AppLanguage,
    onClose: (InvoiceExit) -> Unit) {
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf(InvoiceDraft()) }
    var errors by remember { mutableStateOf(emptyMap<String, String>()) }
    var notice by remember { mutableStateOf<String?>(null) }
    var action by remember { mutableStateOf(InvoiceAction.SUBMIT) }
    var needsRefresh by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val fields = remember { listOf("header", "tax", "email").associateWith { FocusRequester() } }
    var focusTarget by remember { mutableStateOf<String?>(null) }
    fun t(key: String, vararg args: Any) = billingText(key, language, *args)
    fun update(next: InvoiceDraft, field: String) {
        draft = next
        if (field in errors) errors = errors - field + next.errors().filterKeys { it == field }
        notice = null
    }
    fun show(message: String, next: InvoiceAction) {
        notice = message
        action = next
        if (next != InvoiceAction.SUBMIT) needsRefresh = true
    }
    fun submitError(error: Exception) {
        val code = (error as? ProfileHttpException)?.code
        val field = when (code) {
            40705 -> if (draft.enterprise) "tax" else null
            40706 -> "email"
            40707 -> "header"
            else -> null
        }
        when {
            usageNeedsLogin(error) -> show(t("loginExpired"), InvoiceAction.REFRESH)
            field != null -> {
                errors = mapOf(field to if (field == "header") "invalid.name" else "invalid.$field")
                focusTarget = field
            }
            code in setOf(40700, 40701, 40702, 40709, 40710) ->
                show((error.message?.takeIf { it.isNotBlank() } ?: t("invalid.orders")), InvoiceAction.REFRESH)
            error is UnknownHostException || error is ConnectException -> show(t("offline"), InvoiceAction.SUBMIT)
            error is IOException || error is JSONException || error is ProfileHttpException && error.status >= 500 ->
                show(t("resultUnknown"), InvoiceAction.VERIFY)
            else -> show(billingError(error, language), InvoiceAction.SUBMIT)
        }
    }
    fun proceed() {
        if (busy) return
        if (action == InvoiceAction.REFRESH) { onClose(InvoiceExit.RESET); return }
        if (action == InvoiceAction.SUBMIT) {
            errors = errors + draft.errors()
            if (errors.isNotEmpty()) {
                focusTarget = fields.keys.firstOrNull { it in errors }
                return
            }
        }
        notice = null
        busy = true
        scope.launch {
            try {
                if (action == InvoiceAction.VERIFY) {
                    val current = api.orders().associateBy { it.id }
                    val valid = orders.all { old -> current[old.id]?.let { it.eligible && it.amount.compareTo(old.amount) == 0 } == true }
                    if (valid) show(t("canResubmit"), InvoiceAction.SUBMIT)
                    else show(t("invalid.orders"), InvoiceAction.REFRESH)
                } else {
                    api.submit(orders, draft)
                    onClose(InvoiceExit.SUBMITTED)
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (error: Exception) {
                if (action == InvoiceAction.VERIFY) {
                    show(billingError(error, language), if (usageNeedsLogin(error)) InvoiceAction.REFRESH else InvoiceAction.VERIFY)
                } else submitError(error)
            } finally { busy = false }
        }
    }
    val errorColor = if (isLobsterInDarkTheme()) LobsterColors.DarkShareError else LobsterColors.ShareError
    val enabled = !busy && action == InvoiceAction.SUBMIT
    val wide = LocalConfiguration.current.screenWidthDp >= 600
    val pageInset = if (wide) 20.dp else 12.dp
    val cardInset = if (wide) 16.dp else 12.dp
    InvoicePanel(t("form"), language, busy, { onClose(if (needsRefresh) InvoiceExit.RECONCILE else InvoiceExit.CANCEL) }, horizontalInset = pageInset, footer = {
        val focus = LocalFocusManager.current
        notice?.let {
            val informational = it == t("canResubmit")
            val tint = if (informational) billSecondaryColor() else errorColor
            Row(Modifier.fillMaxWidth().padding(bottom = 8.dp).semantics(mergeDescendants = true) {
                liveRegion = LiveRegionMode.Polite
            }, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                ProfileSymbol(if (informational) R.drawable.profile_about_circle else R.drawable.profile_notice_error, 16.dp, tint)
                Text(it, color = tint, style = LobsterTypography.SecondaryBody)
            }
        }
        val label = t(if (busy) if (action == InvoiceAction.VERIFY) "verifying" else "submitting" else action.key)
        BillButton(label, !busy, Modifier.fillMaxWidth(), busy = busy) {
            focus.clearFocus()
            proceed()
        }
    }) {
        val focus = LocalFocusManager.current
        LaunchedEffect(focusTarget, busy) {
            val target = focusTarget
            if (target != null && !busy) { fields.getValue(target).requestFocus(); focusTarget = null }
        }
        val total = billMoney(invoiceAmount(orders))
        BillCard(horizontalInset = cardInset) {
            InvoiceLine(t("amount"), t("orderCount", orders.size), valueColor = billSecondaryColor())
            Text(total, color = titleTextColor(), style = LobsterTypography.DisplayTitle.copy(fontFeatureSettings = "tnum"))
            HorizontalDivider(thickness = .5.dp, color = drawerPalette().separator)
            InvoiceLine(t("originalPrice"), total)
            InvoiceLine(t("discountPrice"), "-")
            InvoiceLine(t("totalInvoiceable"), total)
        }
        BillCard(spacing = 16.dp, horizontalInset = cardInset) {
            InvoiceChoice(t("headerType"), t("personal"), t("enterprise"), draft.enterprise, enabled) { enterprise ->
                draft = draft.copy(enterprise = enterprise, special = enterprise && draft.special, tax = if (enterprise) draft.tax else "")
                if (!enterprise) errors = errors - "tax"
                if ("header" in errors) errors = errors - "header" + draft.errors().filterKeys { it == "header" }
                notice = null
                focus.clearFocus()
            }
            if (draft.enterprise) InvoiceChoice(t("invoiceType"), t("ordinary"), t("special"), draft.special, enabled) {
                draft = draft.copy(special = it)
                notice = null
            } else {
                Box(Modifier.fillMaxWidth().heightIn(min = 44.dp), contentAlignment = Alignment.CenterStart) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text(t("invoiceType"), Modifier.weight(1f).alignByBaseline(), style = LobsterTypography.Emphasis)
                        Text(t("ordinary"), Modifier.alignByBaseline(), color = billSecondaryColor(), style = LobsterTypography.SecondaryBody)
                    }
                    HorizontalDivider(Modifier.align(Alignment.BottomCenter), thickness = .5.dp, color = drawerPalette().separator)
                }
            }
            val visibleFields = if (draft.enterprise) listOf("header", "tax", "email") else listOf("header", "email")
            visibleFields.forEachIndexed { index, field ->
                val hint = when (field) {
                    "header" -> if (draft.enterprise) "companyHint" else "nameHint"
                    "tax" -> "taxHint"
                    else -> "emailHint"
                }
                val value = when (field) { "header" -> draft.name; "tax" -> draft.tax; else -> draft.email }
                val message = errors[field]?.let { t(it) }
                val advance = {
                    val error = draft.errors()[field]
                    if (error != null) {
                        errors = errors + (field to error)
                        focusTarget = field
                    } else if (index < visibleFields.lastIndex) fields.getValue(visibleFields[index + 1]).requestFocus()
                    else focus.clearFocus()
                }
                val visible = remember(field) { BringIntoViewRequester() }
                var focused by remember(field) { mutableStateOf(false) }
                val imeBottom = WindowInsets.ime.getBottom(LocalDensity.current)
                LaunchedEffect(focused, message, imeBottom) {
                    if (focused && message != null) visible.bringIntoView()
                }
                Column(Modifier.bringIntoViewRequester(visible), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(t(field), style = LobsterTypography.Emphasis)
                    val outline = when {
                        message != null -> errorColor
                        focused -> supportingIconColor()
                        else -> drawerPalette().separator
                    }
                    val shape = RoundedCornerShape(10.dp)
                    BasicTextField(value = value, onValueChange = { input ->
                        val next = when (field) {
                            "header" -> draft.copy(name = input)
                            "tax" -> draft.copy(tax = input)
                            else -> draft.copy(email = input)
                        }
                        update(next, field)
                    }, modifier = Modifier.fillMaxWidth().focusRequester(fields.getValue(field))
                        .onFocusChanged { focused = it.hasFocus }.semantics {
                            contentDescription = t(field)
                            if (message != null) error(message)
                        }, enabled = enabled, singleLine = true,
                        textStyle = LobsterTypography.Body.copy(color = drawerPalette().primary),
                        cursorBrush = SolidColor(primaryActionSurface()),
                        decorationBox = { input ->
                            Box(Modifier.fillMaxWidth().heightIn(min = 46.dp).background(MaterialTheme.colorScheme.background, shape)
                                .border(if (focused || message != null) 1.dp else 0.5.dp, outline, shape).padding(horizontal = 12.dp), contentAlignment = Alignment.CenterStart) {
                                if (value.isEmpty()) Text(t(hint), style = LobsterTypography.Body,
                                    color = if (isLobsterInDarkTheme()) LobsterColors.DarkPlaceholderText else LobsterColors.PlaceholderText)
                                input()
                            }
                        },
                        keyboardOptions = KeyboardOptions(keyboardType = when (field) {
                            "email" -> KeyboardType.Email; "tax" -> KeyboardType.Ascii; else -> KeyboardType.Text
                        }, capitalization = if (field == "tax") KeyboardCapitalization.Characters else KeyboardCapitalization.None,
                            autoCorrectEnabled = false, imeAction = if (field == "email") ImeAction.Done else ImeAction.Next),
                        keyboardActions = KeyboardActions(onDone = { advance() }, onNext = { advance() }))
                    if (message != null) Text(message, color = errorColor, style = LobsterTypography.Caption)
                }
            }
        }
    }
}

@Composable private fun InvoiceLine(label: String, value: String, valueColor: Color = drawerPalette().primary) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, Modifier.weight(1f).alignByBaseline(), color = billSecondaryColor(), style = LobsterTypography.SecondaryBody)
        Text(value, Modifier.alignByBaseline(), color = valueColor, style = LobsterTypography.SecondaryBody.copy(fontFeatureSettings = "tnum"))
    }
}

@Composable private fun InvoiceChoice(label: String, first: String, second: String, flag: Boolean, enabled: Boolean, change: (Boolean) -> Unit) {
    val dark = isLobsterInDarkTheme()
    val selectedSurface = remember(dark) { PricingPalette(dark).selected }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = LobsterTypography.Emphasis)
        Row(Modifier.fillMaxWidth().selectableGroup().background(MaterialTheme.colorScheme.background, RoundedCornerShape(10.dp))
            .padding(3.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf(first, second).forEachIndexed { index, title ->
                val active = flag == (index == 1)
                Box(Modifier.weight(1f).clip(RoundedCornerShape(8.dp))
                    .background(if (active) selectedSurface else Color.Transparent)
                    .selectable(selected = active, enabled = enabled, role = Role.RadioButton) { change(index == 1) }
                    .heightIn(min = 44.dp).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                    Text(title, color = if (active) drawerPalette().primary else billSecondaryColor(), style = LobsterTypography.Emphasis)
                }
            }
        }
    }
}

@Composable internal fun InvoiceDetailSheet(id: String, api: BillingApi, language: AppLanguage, close: () -> Unit) {
    var detail by remember(id) { mutableStateOf<BillDetail?>(null) }
    var failure by remember(id) { mutableStateOf<Throwable?>(null) }
    var attempt by remember { mutableIntStateOf(0) }
    fun t(key: String) = billingText(key, language)
    LaunchedEffect(api, id, attempt) {
        failure = null
        try { detail = api.detail(id) }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { failure = error }
    }
    InvoicePanel(t("detail"), language, false, close) {
        val row = detail
        if (row != null) BillCard {
            Text(t(billStatus(row.status)), style = LobsterTypography.Emphasis)
            Text(billMoney(row.amount), style = LobsterTypography.DisplayTitle)
            if (row.status == "failed") row.reason?.let { Text(it, style = LobsterTypography.SecondaryBody) }
            HorizontalDivider(thickness = .5.dp, color = drawerPalette().separator)
            SelectionContainer {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    BillMetric(t("invoiceNo"), row.invoiceNo)
                    BillMetric(t("headerType"), t(if (row.headerType == "enterprise") "enterprise" else "personal"))
                    BillMetric(t("invoiceType"), t(if (row.invoiceType == "special") "special" else "ordinary"))
                    BillMetric(t("header"), row.name)
                    row.tax?.takeIf { it.isNotEmpty() }?.let { BillMetric(t("tax"), it) }
                    BillMetric(t("email"), row.email)
                }
            }
        } else if (failure != null) {
            Text(billingError(failure!!, language))
            BillLink(t("retry")) { attempt++ }
        } else LobsterActivityIndicator()
    }
}
