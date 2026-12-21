package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

private class RenewalAgreement(val data: JSONObject) {
    val id = data.getString("managementId")
    val name = data.value("displayName") ?: checkoutLabel("微信自动续费", "WeChat auto-renewal")
    val status = data.value("agreementStatus")
    val pending = status == "cancel_pending" || data.value("cancellationStatus") == "pending"
    val confirmed = status == "canceled" || data.value("cancellationStatus") == "confirmed"
    val endAt = data.value("entitlementEndAt")?.let { runCatching { Instant.parse(it) }.getOrNull() }
    val canClose = data.optBoolean("canCancel") && !pending && !confirmed
    val inFlight = data.optBoolean("hasInFlightPayment")
    val label get() = when {
        pending -> checkoutLabel("关闭处理中", "Turning off")
        confirmed -> checkoutLabel("已关闭", "Off")
        data.value("cancellationStatus") == "failed" -> checkoutLabel("关闭未完成", "Couldn’t turn off")
        data.optBoolean("autoRenew") -> checkoutLabel("已开启", "On")
        status == "active" -> checkoutLabel("已签约", "Agreement active")
        else -> checkoutLabel("待确认", "Awaiting confirmation")
    }
}

private data class RenewalAccount(val agreements: List<RenewalAgreement>, val apple: String?) {
    companion object {
        fun read(data: JSONObject): RenewalAccount {
            val now = data.value("serverTime")?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: Instant.now()
            val agreements = data.rows("items").filter {
                it.value("paymentChannel") == "wechat" && it.value("managementId") != null
            }.map(::RenewalAgreement).filter {
                // An unfinished checkout has its own recovery flow. Ended agreements belong
                // here only while they still describe this account's current paid period.
                it.pending || it.status == "active" || (it.status == "expired" && it.canClose) ||
                    (it.confirmed && it.endAt?.isAfter(now) == true)
            }
            val providers = data.optJSONArray("externalManagement")
            val apple = (0 until (providers?.length() ?: 0)).mapNotNull { providers?.optJSONObject(it) }
                .firstOrNull { it.value("provider") == "apple" }?.value("status")
            return RenewalAccount(agreements, apple)
        }
    }
}

private fun renewalDate(instant: Instant) = instant.atZone(ZoneId.systemDefault()).toLocalDate().toString()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProfileRenewalManagement(api: WechatSubscriptionApi) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    var account by remember { mutableStateOf<RenewalAccount?>(null) }
    var open by remember { mutableStateOf(false) }
    var confirmation by remember { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf<String?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    var readError by remember { mutableStateOf(false) }
    var reading by remember { mutableStateOf(false) }
    var actionMessage by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(api, lifecycle, revision, sending) {
        if (sending != null) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            do {
                val result = try {
                    reading = true
                    RenewalAccount.read(api.management())
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    readError = true
                    confirmation = null
                    break
                } finally {
                    reading = false
                }
                account = result
                if (result.agreements.none { it.id == confirmation && it.canClose }) confirmation = null
                readError = false
                val next = result.agreements.filter { it.pending }.mapNotNull {
                    it.data.optLong("nextPollAfterMs").takeIf { ms -> ms > 0 }
                }.minOrNull() ?: break
                delay(next.coerceAtLeast(1000))
            } while (true)
        }
    }
    val items = account?.agreements.orEmpty()
    val apple = account?.apple
    if (!open && items.isEmpty() && apple == null && !readError) return
    val title = checkoutLabel("自动续费", "Auto-renewal")
    val summary = when {
        readError -> checkoutLabel("查看状态", "Check status")
        items.size == 1 && apple == null -> items.single().label
        items.isEmpty() && apple == "available" -> "App Store"
        else -> checkoutLabel("查看", "View")
    }
    HorizontalDivider(Modifier.padding(start = 50.dp), thickness = 0.5.dp, color = drawerPalette().separator)
    ProfileMenuRow(title, LobsterIconName.Refresh, summary, onClick = {
        open = true
        actionMessage = null
        reading = true
        revision++
    }, iconTint = drawerPalette().primary)
    if (!open) return

    LobsterBottomSheet(onDismissRequest = { open = false; confirmation = null },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(start = 24.dp, end = 24.dp, bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            val singleAgreement = items.size == 1 && apple == null && !readError
            if (!singleAgreement) {
                Text(title, Modifier.semantics { heading() }, style = LobsterTypography.SectionTitle, color = titleTextColor())
            }
            if (readError) {
                Text(checkoutLabel("暂时无法获取续费状态", "Couldn’t load renewal status"))
                TextButton(onClick = { reading = true; revision++ }, enabled = !reading) {
                    Text(checkoutLabel("重试", "Retry"))
                }
            } else if (items.isEmpty() && apple == null) {
                Text(if (reading) checkoutLabel("正在查询…", "Checking…")
                    else checkoutLabel("当前没有自动续费项目", "No auto-renewal agreements"))
            }
            if (!readError) items.forEach { item ->
                RenewalDetails(item, singleAgreement, !reading && sending == null, sending == item.id) { confirmation = item.id }
            }
            if (!readError && apple != null) Text(if (apple == "available")
                checkoutLabel("Apple 订阅请前往 App Store 管理。", "Manage your Apple subscription in the App Store.")
                else checkoutLabel("暂时无法查询 Apple 订阅状态。", "Apple subscription status is temporarily unavailable."))
            actionMessage?.let { Text(it, style = LobsterTypography.SecondaryBody) }
            TextButton(onClick = { open = false; confirmation = null }, modifier = Modifier.fillMaxWidth()) {
                Text(checkoutLabel("完成", "Done"), color = drawerPalette().primary)
            }
        }
    }
    items.firstOrNull { it.id == confirmation && it.canClose }?.let { item ->
        val end = item.endAt?.let(::renewalDate)
        val description = listOfNotNull(item.name, end?.let {
            checkoutLabel("当前套餐权益可用至 $it。", "Current benefits remain available through $it.")
        }, if (item.inFlight) inFlightLabel() else null).joinToString("\n")
        LobsterCompactConfirmationDialog(checkoutLabel("关闭微信自动续费？", "Turn off WeChat auto-renewal?"),
            checkoutLabel("保留续费", "Keep renewal"), checkoutLabel("确认关闭", "Turn off"),
            onCancel = { confirmation = null }, confirmEnabled = !readError && !reading && sending == null,
            confirmDestructive = true, onConfirm = {
                if (confirmation == item.id && sending == null && !reading && !readError) {
                    confirmation = null
                    sending = item.id
                    actionMessage = null
                    scope.launch {
                        try {
                            val updated = RenewalAgreement(api.cancelRenewal(item.id).getJSONObject("item"))
                            check(updated.id == item.id)
                            account = account?.let { snapshot ->
                                snapshot.copy(agreements = snapshot.agreements.map { if (it.id == updated.id) updated else it })
                            }
                            actionMessage = if (updated.confirmed) checkoutLabel("已关闭微信自动续费", "WeChat auto-renewal is off") else null
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            actionMessage = checkoutLabel("未能确认关闭结果，请核对最新续费状态。", "Couldn’t confirm the change. Check the latest renewal status.")
                        } finally {
                            sending = null
                            revision++
                        }
                    }
                }
            }) { Text(description, style = LobsterTypography.Body, color = drawerPalette().secondary) }
    }
}

private fun inFlightLabel() = checkoutLabel("本期扣款正在处理中，关闭续费不会撤回已发起的扣款。",
    "A payment is being processed. Turning off renewal won’t withdraw that payment.")

@Composable
private fun RenewalDetails(item: RenewalAgreement, singleAgreement: Boolean, enabled: Boolean, submitting: Boolean, onClose: () -> Unit) {
    if (!singleAgreement) HorizontalDivider(color = drawerPalette().separator)
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(item.name, Modifier.weight(1f).semantics { heading() }, color = titleTextColor(),
            style = if (singleAgreement) LobsterTypography.SectionTitle else LobsterTypography.CardTitle)
        Text(item.label, color = drawerPalette().secondary, style = LobsterTypography.SecondaryBody)
    }
    if (singleAgreement) HorizontalDivider(color = drawerPalette().separator)
    if (!item.pending && !item.confirmed && item.data.optBoolean("autoRenew")) {
        item.data.value("nextDeductAt")?.let { runCatching { renewalDate(Instant.parse(it)) }.getOrNull() }?.let {
            SubscriptionDetailRow(checkoutLabel("下次扣费日期", "Next charge date"), it)
        }
        val nextFen = item.data.amountFen("nextDeductAmountFen")
        val amount = nextFen?.let(::checkoutMoney)
        val status = item.data.value("amountStatus")
        if (amount != null && status in setOf("fixed", "estimated")) {
            val label = if (status == "estimated") checkoutLabel("预计下次扣费", "Estimated next charge")
                else checkoutLabel("下次扣费金额", "Next charge amount")
            val discount = EmployeeSubscriptionDiscount.read(item.data, nextFen)
            SubscriptionDetailRow(label, renewalPrice(amount, discount))
        }
    }
    item.endAt?.let { SubscriptionDetailRow(checkoutLabel("权益有效期至", "Benefits valid through"), renewalDate(it)) }
    if (item.inFlight) Text(inFlightLabel(), style = LobsterTypography.SecondaryBody)
    item.data.value("supportReference")?.let { Text(checkoutLabel("客服参考号 ", "Support reference ") + it) }
    if (item.canClose) {
        OutlinedButton(onClick = onClose, enabled = enabled,
            colors = ButtonDefaults.outlinedButtonColors(contentColor = drawerPalette().primary), modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
            Text(if (submitting) checkoutLabel("正在提交…", "Submitting…")
                else checkoutLabel("关闭自动续费", "Turn off auto-renewal"))
        }
    }
}
