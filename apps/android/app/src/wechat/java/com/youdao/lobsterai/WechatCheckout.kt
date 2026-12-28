package com.youdao.lobsterai

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.time.Instant
import java.time.LocalTime
import java.time.format.DateTimeFormatter

internal fun checkoutLabel(zh: String, en: String) = if (L10n.languageTag.startsWith("en")) en else zh
internal fun checkoutMoney(fen: Long) = subscriptionMoney(fen)

private fun problem(reason: String?) = when (reason) {
    "trial_upgrade_hours" -> checkoutLabel("请在北京时间 7:00 至 22:00 期间提前升级", "Upgrade between 07:00 and 22:00 Beijing time.")
    "trial_renewal_in_progress" -> checkoutLabel("正在核对体验续费结果，请稍后再试", "Checking your trial renewal. Try again later.")
    "upgrade_source_changed", "upgrade_source_unverifiable" -> checkoutLabel("会员状态已变更，请重新查看套餐", "Your membership has changed. Check the plans again.")
    "trial_unavailable" -> checkoutLabel("体验活动已结束或账号不符合条件", "This offer is no longer available for this account.")
    "trial_wechat_already_claimed" -> checkoutLabel("该微信账号已参加过体验活动", "This WeChat account has already used the trial.")
    "channel_not_ready" -> checkoutLabel("该套餐暂未开通微信签约", "WeChat signing is unavailable for this plan")
    "upgrade_template_conflict", "upgrade_renewal_scheduled" -> checkoutLabel("升级前需先关闭当前套餐的微信自动续费。", "Turn off your current WeChat renewal before upgrading.")
    "invoice_conflict" -> checkoutLabel("原订单有待处理或已开具的发票，请先联系客服核对。", "Please contact support about the invoice on your current payment.")
    "wechat_missing" -> checkoutLabel("请先安装微信", "Install WeChat to continue")
    "wechat_version" -> checkoutLabel("请更新微信后重试", "Update WeChat to continue")
    "wechat_registration", "wechat_launch_failed" -> checkoutLabel("未能打开微信，请检查微信后重试", "Could not open WeChat. Check the app and try again.")
    "action_expired" -> checkoutLabel("本次签约链接已过期，请稍后再试。", "This signing link has expired. Try again later.")
    "order_expired" -> checkoutLabel("订单已到期，正在核对关闭结果。", "The order has expired. Checking closure.")
    "presign_rejected" -> checkoutLabel("微信未能生成签约链接，可重试当前订单。", "WeChat could not prepare the signing link. Retry this order.")
    "quote_expired", "quote_changed", "terms_changed" -> checkoutLabel("确认信息已过期，请刷新后重新确认", "Details have expired. Refresh and confirm again.")
    "wechat_debit_failed" -> checkoutLabel(
        "微信扣款失败，原套餐未变。请检查付款方式和可用余额后重试。",
        "WeChat could not charge your payment method. Your plan is unchanged. Check your payment method and available balance before retrying."
    )
    "refund_pending" -> checkoutLabel("原订阅退款仍需核对，请联系客服", "Contact support to check your previous subscription refund.")
    "payment_conflict" -> checkoutLabel("原订阅付款仍需核对，请联系客服", "Contact support to check your previous subscription payment.")
    "purchase_in_progress", "payment_in_progress" -> checkoutLabel("有一笔购买正在处理", "A purchase is in progress")
    "alipay_subscription" -> checkoutLabel(
        "当前使用支付宝订阅，手机端暂不支持升级。请前往网页版使用支付宝升级。",
        "You subscribed with Alipay. To upgrade, use Alipay on the website."
    )
    "apple_subscription" -> checkoutLabel(
        "此账号已通过 App Store 订阅。请前往 App Store 管理订阅。",
        "You subscribed through the App Store. Manage your subscription in the App Store."
    )
    "trial_or_grant_active" -> checkoutLabel("当前套餐暂不可升级，请稍后重试", "This plan is currently unavailable for upgrade. Please try again later.")
    "cancellation_pending" -> checkoutLabel("上一笔订阅正在取消，关闭后可重新订阅。", "Your previous subscription is being canceled. You can subscribe again once it closes.")
    "subscription_active", "same_plan", "upgrade_not_higher" -> checkoutLabel("当前会员无法购买此档套餐", "This plan is unavailable for your current subscription")
    "authentication_required" -> checkoutLabel("请重新登录个人账号", "Sign in to your personal account again")
    "rate_limited" -> checkoutLabel("请求较频繁，请稍后刷新", "Please wait before refreshing")
    "temporarily_unavailable" -> checkoutLabel("服务暂时不可用，请稍后重试。", "The service is temporarily unavailable. Try again shortly.")
    else -> checkoutLabel("暂时无法确认，请稍后重试", "Unable to confirm. Please try again.")
}

internal fun wechatOrderMessage(order: JSONObject): String {
    val payment = order.value("paymentStatus")
    val granted = order.value("fulfillmentStatus")
    val sign = order.value("signStatus")
    return when {
        order.value("actionReason") in setOf("trial_wechat_already_claimed", "trial_unavailable") -> problem(order.value("actionReason"))
        payment == "refunded" -> checkoutLabel("已退款", "Refunded")
        payment == "refunding" -> checkoutLabel("退款处理中", "Refund in progress")
        granted == "revoked" -> checkoutLabel("该订单的权益已撤回", "Benefits revoked for this order")
        granted == "needs_support" -> checkoutLabel("需要客服核对", "Contact support to verify this order")
        payment == "succeeded" && granted == "granted" && verifiedTrial(order, "amountFen") ->
            checkoutLabel("7 天标准版权益和 1000 积分已到账", "7 days of Standard and 1,000 credits delivered")
        payment == "succeeded" && granted == "granted" && order.value("operation") == "trial_upgrade" ->
            when (order.value("trialRenewalCancellationStatus")) {
                "pending", "unknown" -> checkoutLabel("正式套餐已生效，正在确认原体验续费已关闭。", "Your paid plan is active. Checking trial renewal cancellation.")
                "failed" -> checkoutLabel("正式套餐已生效，请联系客服核对原体验续费状态。", "Your paid plan is active. Contact support to check the original trial renewal.")
                else -> checkoutLabel("已结束体验，正式套餐和积分已到账", "Trial ended. Your paid plan and credits are ready.")
            }
        payment == "succeeded" && granted == "granted" -> checkoutLabel("会员权益已到账", "Membership benefits delivered")
        payment == "succeeded" -> checkoutLabel("已收款，正在确认权益到账", "Payment received. Checking your benefits.")
        order.value("cancellationStatus") == "pending" -> checkoutLabel("订单取消中，可先返回。关闭后即可重新订阅。", "Cancellation is pending. You can leave and subscribe again once the order closes.")
        payment == "closed" && order.value("actionReason") == "wechat_debit_failed" -> problem(order.value("actionReason"))
        payment in setOf("closed", "failed") && order.value("operation") == "trial_upgrade" ->
            checkoutLabel("升级未完成，体验到期日不变。已关闭的自动续费不会恢复。", "Upgrade incomplete. Your trial end date is unchanged. Canceled renewals stay off.")
        payment in setOf("closed", "failed") -> checkoutLabel("订单已关闭或付款失败", "Order closed or payment failed")
        order.optBoolean("awaitingTrialCancellation") ->
            checkoutLabel("正在关闭体验自动续费，微信确认后可继续签约", "Waiting for WeChat to cancel the trial renewal before signing.")
        sign == "signed" -> checkoutLabel("已签约，正在确认扣款结果", "Agreement signed. Confirming payment.")
        sign in setOf("not_started", "signing") && payment == "pending" -> checkoutLabel("等待微信签约", "Awaiting WeChat signing")
        else -> checkoutLabel("订单结果核对中", "Checking order status")
    }
}

internal fun verifiedTrial(data: JSONObject, amount: String): Boolean {
    val credits = data.optJSONObject("credits") ?: return false
    val monthly = data.amountFen("renewalAmountFen") ?: return false
    val first = data.amountFen("firstRenewalAmountFen") ?: return false
    return data.value("operation") == "trial" && data.amountFen(amount) == 1L && data.value("currency") == "CNY" &&
        data.optInt("trialDays") == 7 && credits.optString("base") == "1000" && credits.optString("bonus") == "0" &&
        validTrialPrice(first, monthly, amount) &&
        data.value("firstRenewalDate") != null && data.value("campaignCode") != null
}

// A previously confirmed order may still carry its original discount. Never accept it on a new quote.
private fun validTrialPrice(first: Long, monthly: Long, amount: String) =
    first in 1..monthly && (first == monthly || amount == "amountFen")

internal fun verifiedTrialUpgrade(data: JSONObject, amount: String): Boolean {
    val first = data.amountFen(amount) ?: return false
    val monthly = data.amountFen("renewalAmountFen") ?: return false
    val end = data.value("trialEndsAt") ?: return false
    val credits = data.optJSONObject("credits") ?: return false
    return data.value("operation") == "trial_upgrade" && data.value("planId") != null &&
        data.value("currency") == "CNY" && data.value("paymentScene") == "android_app" &&
        data.value("paymentChannel") == "wechat" && data.value("billingPeriod") == "monthly" &&
        validTrialPrice(first, monthly, amount) && data.opt("cancelBeforeSign") is Boolean && data.isNull("upgradeSettlement") &&
        runCatching { Instant.parse(end) }.isSuccess &&
        credits.value("base")?.toBigDecimalOrNull()?.signum() == 1 &&
        credits.value("bonus")?.toBigDecimalOrNull()?.signum() in 0..1
}

internal fun trialUpgradeOrderMatches(order: JSONObject, accepted: JSONObject?): Boolean {
    if (!verifiedTrialUpgrade(order, "amountFen") || order.opt("awaitingTrialCancellation") !is Boolean) return false
    // A second device can recover a server-confirmed order without a local copy of the original offer.
    return accepted == null || (order.value("planId") == accepted.value("planId") &&
        order.amountFen("amountFen") == accepted.amountFen("firstChargeAmountFen") &&
        order.amountFen("renewalAmountFen") == accepted.amountFen("renewalAmountFen") &&
        order.value("trialEndsAt") == accepted.value("trialEndsAt") && order.opt("cancelBeforeSign") == accepted.opt("cancelBeforeSign"))
}

private enum class OrderCheck { Manual, Reconcile }

private data class Offer(val data: JSONObject, val deadline: Long?)

@Composable
internal fun WechatCheckout(api: WechatSubscriptionApi, plan: PurchasePlan?,
                            signing: WechatSigning = WechatOpenSdk,
                            onPrices: (Map<String, SubscriptionPrice>) -> Unit = {},
                            onBenefitsChanged: () -> Unit) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val lock = remember(api) { Mutex() }
    val notifyBenefits by rememberUpdatedState(onBenefitsChanged)
    var catalog by remember(api) { mutableStateOf<WechatPlanCatalog?>(null) }
    var trackedNumber by remember(api) { mutableStateOf(api.savedOrder()) }
    var orderCheck by remember(api) { mutableStateOf<OrderCheck?>(null) }
    val acceptedTerms = remember(api, trackedNumber) { api.acceptedTerms(trackedNumber) }
    var orderReadError by remember(api) { mutableStateOf<String?>(null) }
    var availabilityError by remember(api) { mutableStateOf<String?>(null) }
    var order by remember(api) { mutableStateOf<JSONObject?>(null) }
    var offer by remember(api) { mutableStateOf<Offer?>(null) }
    var confirming by rememberSaveable { mutableStateOf(false) }
    var returnedOrder by remember(api) { mutableStateOf<String?>(null) }
    var promptOrder by remember(api) { mutableStateOf<String?>(null) }
    var quoteAttempt by remember { mutableIntStateOf(0) }
    var quoteError by remember { mutableStateOf<String?>(null) }
    var viewingOrder by rememberSaveable { mutableStateOf<String?>(null) }
    var releasedOrder by remember(api) { mutableStateOf<String?>(null) }
    var busy by remember(api) { mutableStateOf(false) }
    var checkingEntry by remember(api) { mutableStateOf(false) }
    var manualEntryCheck by remember(api) { mutableStateOf(false) }
    var message by remember(api) { mutableStateOf<String?>(null) }
    var revision by remember(api) { mutableIntStateOf(0) }
    var reported by remember(api) { mutableStateOf<String?>(null) }
    var foregroundGeneration by remember { mutableIntStateOf(0) }
    DisposableEffect(lifecycle, api) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_PAUSE) foregroundGeneration++
            if (event == Lifecycle.Event.ON_RESUME) {
                api.awaitingWechatReturn()?.let {
                    WechatCheckoutLog.ui("wechat_return", it)
                    returnedOrder = it; viewingOrder = it; confirming = true
                }
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }

    // Publish prices only from this account's authenticated eligibility response.
    LaunchedEffect(api, catalog, availabilityError) {
        val prices = catalog?.prices
        if (prices != null) onPrices(prices)
        else if (availabilityError != null) onPrices(emptyMap())
    }
    val trial = plan?.trial
    var trialDelivered by remember(api, trial?.campaign) { mutableStateOf(false) }
    val selected = catalog?.plans?.firstOrNull { it.value("planId") == plan?.id }
    val trialUpgradePrice = selected?.amountFen("trialUpgradeAmountFen")?.takeIf { it > 0 }
    val pending = catalog?.pendingPurchase?.takeIf { trackedNumber != null && it.value("orderNo") == trackedNumber }
    val resumeSamePlan = pending?.value("planId") == plan?.id && pending?.optBoolean("canPrepareSign") == true
    val replaceOrderNo = trackedNumber?.takeIf {
        trial == null && viewingOrder == null && pending != null && !resumeSamePlan && selected?.optBoolean("canReplacePendingPurchase") == true &&
            pending.value("operation") in setOf("purchase", "upgrade", "grant_upgrade")
    }
    val op = when {
        trial != null -> if (trial.available && selected?.optBoolean("purchasable") == true) "trial" else null
        replaceOrderNo != null -> pending?.value("operation")
        selected?.optBoolean("trialUpgradeable") == true && trialUpgradePrice != null -> "trial_upgrade"
        selected?.optBoolean("purchasable") == true -> "purchase"
        selected?.optBoolean("grantUpgradeable") == true -> "grant_upgrade"
        selected?.optBoolean("upgradeable") == true -> "upgrade"
        else -> null
    }
    val number = order?.value("orderNo")
    val upgradeCancellationId = if (plan != null && trial == null && trackedNumber == null && op == null)
        catalog?.upgradeCancellationId(plan.id) else null
    var confirmCancellation by remember(api, plan?.id, upgradeCancellationId) { mutableStateOf(false) }
    val trialOrGrantBlocksCheckout = op == null && (selected?.value("unavailableReason") == "trial_or_grant_active" ||
        selected?.value("trialUpgradeUnavailableReason") != null)
    fun canContinue(current: JSONObject?): Boolean {
        if (current == null || current.value("orderNo") != trackedNumber || current.amountFen("amountFen") == null) return false
        // The catalog hint may be unavailable while the saved order can still be read.
        // The action endpoint revalidates the original order before issuing an SDK request.
        val pending = catalog?.pendingPurchase
        val permitted = if (catalog == null) current.optBoolean("canPrepareSign")
            else pending?.value("orderNo") == trackedNumber && pending?.optBoolean("canPrepareSign") == true
        return permitted && current.optBoolean("canPrepareSign", true) &&
            (current.value("operation") in setOf("purchase", "upgrade", "grant_upgrade") ||
                current.value("operation") == "trial_upgrade" && trialUpgradeOrderMatches(current, acceptedTerms) &&
                    current.optBoolean("canPrepareSign") && !current.optBoolean("awaitingTrialCancellation") ||
                current.value("operation") == "trial" && verifiedTrial(current, "amountFen")) && current.value("paymentStatus") == "pending" &&
            current.value("signStatus") in setOf("not_started", "signing") && current.value("cancellationStatus") == "none" &&
            current.value("fulfillmentStatus") == "not_granted" && current.value("supportReference") == null
    }
    val continueOrder = orderCheck == null && orderReadError == null && canContinue(order)
    val done = orderReadError == null && order?.value("cancellationStatus") != "pending" && order?.value("paymentStatus") in setOf("succeeded", "failed", "refunded", "closed") &&
        order?.optLong("nextPollAfterMs") == 0L && order?.value("supportReference") == null &&
        order?.value("fulfillmentStatus") != "needs_support" &&
        !(order?.value("paymentStatus") == "succeeded" && order?.value("fulfillmentStatus") != "granted")

    fun releaseOrder(target: String, latest: WechatPlanCatalog? = null) {
        if (trackedNumber != target) return
        val keepSelection = latest != null && confirming && viewingOrder == null && plan != null
        val replacement = latest?.pendingPurchase?.value("orderNo")
        api.rememberOrder(replacement)
        // Only suppress a stale catalog echo when closure came from the order endpoint alone.
        releasedOrder = target.takeIf { latest == null }
        trackedNumber = replacement
        orderCheck = null
        order = null
        orderReadError = null
        catalog = latest
        offer = null
        promptOrder = null
        returnedOrder = null
        viewingOrder = null
        confirming = keepSelection
        message = null
        revision++
    }

    suspend fun refreshOrder(target: String): Long? {
        val current = try { api.order(target) } catch (error: CheckoutError) {
            if (error.reason != "resource_not_found" || trackedNumber != target) throw error
            // Confirm against fresh eligibility, even if the concurrent catalog load was offline.
            val latest = api.plans()
            if (trackedNumber == target && latest.pendingPurchase?.value("orderNo") != target) {
                releaseOrder(target, latest)
                return null
            }
            throw error
        }
        check(current.value("orderNo") == target)
        if (trackedNumber != target) return null
        if ((current.optBoolean("purchaseReplaced") || current.optBoolean("unsignedCheckoutExpired")) &&
            current.value("paymentStatus") == "closed" &&
            current.value("supportReference") == null && current.isNull("paidAt")) {
            val latest = api.plans()
            if (trackedNumber == target && latest.pendingPurchase?.value("orderNo") != target) {
                releaseOrder(target, latest)
                notifyBenefits()
                return null
            }
        }
        if (current.value("paymentStatus") == "closed" && current.value("cancellationStatus") == "confirmed" &&
            current.isNull("nextPollAfterMs") && current.value("supportReference") == null &&
            current.value("fulfillmentStatus") == "not_granted") {
            android.util.Log.i("LobsterCheckout", "order closure confirmed")
            releaseOrder(target)
            message = if (current.value("operation") == "trial_upgrade" ||
                current.value("actionReason") in setOf("trial_wechat_already_claimed", "trial_unavailable", "wechat_debit_failed")) wechatOrderMessage(current)
                else checkoutLabel("订单已关闭，可重新订阅", "Order closed. You can subscribe again.")
            return null
        }
        if (order?.value("paymentStatus") != current.value("paymentStatus") ||
            order?.optBoolean("awaitingTrialCancellation") != current.optBoolean("awaitingTrialCancellation") ||
            order?.value("trialRenewalCancellationStatus") != current.value("trialRenewalCancellationStatus") ||
            order?.value("signStatus") != current.value("signStatus") ||
            order?.value("cancellationStatus") != current.value("cancellationStatus") ||
            order?.value("fulfillmentStatus") != current.value("fulfillmentStatus")) {
            message = null
            val states = listOf("paymentStatus", "signStatus", "cancellationStatus", "fulfillmentStatus").joinToString(" ") { key ->
                val value = current.value(key)?.takeIf { it.matches(Regex("[a-z_]{1,32}")) } ?: "unknown"
                "$key=$value"
            }
            android.util.Log.i("LobsterCheckout", states)
        }
        order = current
        orderReadError = null
        val status = current.value("paymentStatus")
        if (returnedOrder == target || promptOrder == target) {
            if (status in setOf("succeeded", "refunded", "refunding", "failed", "closed", "processing") ||
                current.value("cancellationStatus") == "pending" || current.value("signStatus") == "signed") {
                api.markWechatReturn(null)
                promptOrder = null
            } else {
                promptOrder = target
            }
            returnedOrder = null
        }
        if ((plan == null || trial != null && current.value("campaignCode") == trial.campaign) &&
            verifiedTrial(current, "amountFen")) {
            trialDelivered = current.value("paymentStatus") == "succeeded" && current.value("fulfillmentStatus") == "granted"
        }
        val stamp = listOf(target, current.value("paymentStatus"), current.value("fulfillmentStatus")).joinToString("/")
        if (reported != stamp && (current.value("paymentStatus") in setOf("succeeded", "refunded") ||
                current.value("operation") == "trial_upgrade" && current.optBoolean("cancelBeforeSign") ||
                current.value("fulfillmentStatus") == "revoked")) {
            // The profile refresh reads current membership separately from order polling.
            notifyBenefits()
            reported = stamp
        }
        return current.optLong("nextPollAfterMs").takeIf { it > 0 }
    }

    // An action is initiated only by a click. Lifecycle recovery only reads server state.
    fun runAction(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        message = null
        scope.launch {
            try { lock.withLock { api.requireCurrent(); block() } }
            catch (error: CancellationException) { throw error }
            catch (error: Exception) { message = problem((error as? CheckoutError)?.reason) }
            finally { busy = false; revision++ }
        }
    }

    // Known orders have their own resume/refresh/poll cycle. The catalog is only needed
    // to discover an order made on another device or to check eligibility for a new action.
    val requestedRevision = revision
    LaunchedEffect(api, lifecycle, requestedRevision, trackedNumber) {
        val target = trackedNumber ?: return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var failures = 0
            while (trackedNumber == target) {
                val next = try {
                    val wait = lock.withLock { refreshOrder(target) }
                    if (trackedNumber != target || requestedRevision != revision) break
                    when (orderCheck) {
                        OrderCheck.Manual -> message = if (confirming) order?.let {
                            val time = LocalTime.now().withNano(0).format(DateTimeFormatter.ISO_LOCAL_TIME)
                            wechatOrderMessage(it) + "\n" + checkoutLabel("查询时间 $time", "Checked at $time")
                        } else null
                        OrderCheck.Reconcile -> message = null
                        null -> Unit
                    }
                    orderCheck = null
                    failures = 0
                    wait ?: break
                } catch (error: CancellationException) { throw error }
                catch (error: Exception) {
                    if (trackedNumber != target || requestedRevision != revision) break
                    orderCheck = null
                    message = null
                    orderReadError = if (error is java.io.IOException)
                        checkoutLabel("订单状态暂未更新，请检查网络后重试。", "Could not update the order. Check your connection and try again.")
                    else problem((error as? CheckoutError)?.reason)
                    if (returnedOrder == target) {
                        promptOrder = target
                        returnedOrder = null
                    }
                    val transient = error is java.io.IOException || (error as? CheckoutError)?.reason == "temporarily_unavailable"
                    if (!transient || ++failures > 3) break
                    2000L shl (failures - 1)
                }
                delay(next.coerceIn(2000L, 15000L))
            }
        }
    }

    LaunchedEffect(api, lifecycle, revision, plan?.id, order?.value("paymentStatus"), order?.value("signStatus"), order?.optBoolean("canPrepareSign")) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var cancellationChecks = 0
            while (true) {
                val manual = manualEntryCheck
                if (manual) {
                    checkingEntry = true
                    notifyBenefits()
                }
                try {
                    val requestedFor = trackedNumber
                    val latest = api.plans()
                    // A write in progress will refresh eligibility when it finishes.
                    if (!busy && requestedFor == trackedNumber) {
                        val remoteNumber = latest.pendingPurchase?.value("orderNo")
                        if (remoteNumber != releasedOrder) releasedOrder = null
                        if (remoteNumber != null && remoteNumber != releasedOrder && trackedNumber != remoteNumber) {
                            api.rememberOrder(remoteNumber)
                            trackedNumber = remoteNumber
                            orderCheck = null
                            message = null
                            order = null
                            orderReadError = null
                            offer = null
                        }
                        val saved = trackedNumber
                        if (saved != null && remoteNumber == null && confirming && viewingOrder == null &&
                            returnedOrder == null && promptOrder == null && api.awaitingWechatReturn() == null &&
                            latest.plans.any { it.value("planId") == plan?.id &&
                                (it.optBoolean("purchasable") || it.optBoolean("upgradeable") || it.optBoolean("grantUpgradeable") ||
                                    it.optBoolean("trialUpgradeable") || it.value("upgradeCancellationId") != null) }) {
                            // Fresh eligibility permits this plan. A recovery pointer cannot block a new quote.
                            releaseOrder(saved, latest)
                        }
                        catalog = latest
                        availabilityError = null
                        if (manual) {
                            val latestSelected = latest.plans.firstOrNull { it.value("planId") == plan?.id }
                            val unlocked = latest.pendingPurchase != null || latestSelected != null && (
                                latestSelected.optBoolean("purchasable") || latestSelected.optBoolean("upgradeable") ||
                                latestSelected.optBoolean("grantUpgradeable") || latestSelected.optBoolean("trialUpgradeable") ||
                                latest.upgradeCancellationId(latestSelected.value("planId").orEmpty()) != null
                            )
                            message = if (unlocked) null else {
                                val reason = latestSelected?.let {
                                    it.value("trialUpgradeUnavailableReason") ?: it.value("grantUpgradeUnavailableReason")
                                        ?: it.value("upgradeUnavailableReason")?.takeUnless { r -> r == "no_active_monthly_subscription" }
                                        ?: it.value("unavailableReason")
                                }
                                val time = LocalTime.now().withNano(0).format(DateTimeFormatter.ISO_LOCAL_TIME)
                                problem(reason) + "\n" + checkoutLabel("核对时间 $time", "Checked at $time")
                            }
                        }
                    } else if (manual) {
                        message = null
                    }
                } catch (error: CancellationException) { throw error }
                catch (error: Exception) {
                    catalog = null
                    availabilityError = problem((error as? CheckoutError)?.reason)
                    if (manual) message = null
                } finally {
                    if (manual) {
                        checkingEntry = false
                        manualEntryCheck = false
                    }
                }
                // Contract termination and closure of its scheduled debit can finish on separate worker ticks.
                val pendingCancellation = trackedNumber == null && catalog?.plans?.any {
                    val reason = it.value("upgradeUnavailableReason")
                    it.value("planId") == plan?.id && (reason == "cancellation_pending" ||
                        cancellationChecks > 0 && reason == "purchase_in_progress")
                } == true
                val next = if (pendingCancellation && cancellationChecks++ < 8) 3000L
                    else order?.optLong("nextPollAfterMs")?.takeIf { it > 0 } ?: break
                delay(next.coerceIn(2000L, 15000L))
            }
        }
    }

    suspend fun prepare(numberToSign: String, foreground: Int) {
        if (foreground != foregroundGeneration || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        signing.checkAvailable(context)
        val start = SystemClock.elapsedRealtime()
        val response = try { api.action(numberToSign) } catch (error: java.io.IOException) {
            orderCheck = OrderCheck.Reconcile
            message = checkoutLabel("未收到签约结果，正在查询订单。", "No signing response received. Checking the order.")
            return
        }
        api.requireCurrent()
        if (foreground != foregroundGeneration || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        when (response.getString("actionStatus")) {
            "ready" -> {
                api.markWechatReturn(numberToSign)
                try {
                    signing.launch(context, response, start)
                    WechatCheckoutLog.ui("sdk_launch_accepted", numberToSign)
                }
                catch (error: Exception) { api.markWechatReturn(null); throw error }
            }
            "processing", "not_required" -> {
                orderCheck = OrderCheck.Reconcile
                message = checkoutLabel("正在查询订单状态…", "Checking order status…")
            }
            else -> throw CheckoutError("unknown_action")
        }
    }

    if (trialDelivered && trackedNumber == null) {
        Text(checkoutLabel("7 天标准版权益和 1000 积分已到账", "7 days of Standard and 1,000 credits delivered"),
            color = drawerPalette().primary, style = LobsterTypography.CardTitle)
        return
    }
    val knownOrder = trackedNumber != null && replaceOrderNo == null
    val quoteOperation = if (selected == null || trial?.available == false) null else op ?: if (trial != null) "trial" else "purchase"
    val listedPrice = plan?.checkoutPrice?.amountFen
    val expectedFirst = if (quoteOperation == "trial_upgrade") trialUpgradePrice else listedPrice
    val current = offer?.takeIf {
        !knownOrder && it.data.value("planId") == plan?.id && it.data.value("operation") == quoteOperation &&
            it.data.value("replaceOrderNo") == replaceOrderNo &&
            (trial == null || it.data.value("campaignCode") == trial.campaign) &&
            (listedPrice == null || it.deadline == null || it.data.amountFen("firstChargeAmountFen") == expectedFirst &&
                it.data.amountFen("renewalAmountFen") == listedPrice)
    }
    val q = current?.data
    val payableDeadline = current?.deadline?.takeIf { op != null && q?.value("operation") == op }
    // Consent is scoped to the exact quote shown, and is never restored across accounts or new quotes.
    val agreement = remember(api, plan?.id, trial, q) { mutableStateOf(false) }
    val newCheckout = trackedNumber == null && op != null
    val pendingUpgrade = trial == null && op == null &&
        (selected?.value("trialUpgradeUnavailableReason") ?: selected?.value("grantUpgradeUnavailableReason")
            ?: selected?.value("upgradeUnavailableReason") ?: selected?.value("unavailableReason")) in
        setOf("cancellation_pending", "trial_renewal_in_progress", "purchase_in_progress")
    val retryEntry = trackedNumber == null && (pendingUpgrade || availabilityError != null || quoteError != null ||
        (newCheckout && current != null && current.deadline == null))
    val checkingTrial = trial?.available == true && trackedNumber == null && !retryEntry &&
        (catalog == null || (newCheckout && current == null))
    val shownTrial = if (trial != null) {
        TrialOfferCard()
        // After checkout only the matching trial order can supply the renewal price.
        val terms = q?.takeIf { payableDeadline != null } ?: order?.takeIf {
            knownOrder && !done && orderReadError == null && it.value("orderNo") == trackedNumber &&
                it.value("planId") == trial.planId && it.value("campaignCode") == trial.campaign &&
                verifiedTrial(it, "amountFen") && it.amountFen("firstRenewalAmountFen") == it.amountFen("renewalAmountFen")
        }
        val renewal = terms?.amountFen("renewalAmountFen")
        if (terms != null && renewal != null) trial.copy(
            monthly = checkoutMoney(renewal).removePrefix("¥"),
            discount = EmployeeSubscriptionDiscount.read(terms, renewal),
        ) else trial.takeIf { checkingTrial }
    } else null
    val information = orderReadError ?: order?.let(::wechatOrderMessage) ?: availabilityError ?: when {
        trial?.available == false -> problem("trial_unavailable")
        trial != null && trialOrGrantBlocksCheckout -> checkoutLabel("已有会员权益，请在用量与积分中查看", "See Usage & Credits for your current benefits.")
        catalog == null -> if (checkingTrial) null else checkoutLabel("正在读取购买资格…", "Checking availability…")
        plan == null -> checkoutLabel("当前暂无可订阅的套餐", "No plans available right now")
        selected == null -> checkoutLabel("该套餐暂不可订阅", "This plan is currently unavailable")
        op == null -> problem(selected.value("trialUpgradeUnavailableReason") ?: selected.value("grantUpgradeUnavailableReason")
            ?: selected.value("upgradeUnavailableReason")?.takeUnless { it == "no_active_monthly_subscription" } ?: selected.value("unavailableReason"))
        else -> null
    }
    if (trackedNumber == null) {
        (message ?: quoteError ?: q?.value("unavailableReason")?.let(::problem) ?: information)?.let {
            Text(it, color = drawerPalette().secondary, style = LobsterTypography.SecondaryBody)
        }
        if (plan == null && !confirming) return
    }
    var showTrialConsent by remember(agreement) { mutableStateOf(false) }
    val trialCheckout = trial != null && newCheckout && !retryEntry && payableDeadline != null
    fun showOrder() {
        if (busy || confirming) return
        if (trialCheckout) {
            if (trackedNumber != null || offer?.data !== q || SystemClock.elapsedRealtime() >= payableDeadline) return
            if (!agreement.value) {
                showTrialConsent = true
                return
            }
            showTrialConsent = false
        }
        message = null
        WechatCheckoutLog.ui("subscribe_tap", trackedNumber, plan?.id)
        viewingOrder = null
        confirming = true
        revision++
    }
    Column(Modifier.fillMaxWidth().padding(top = if (trial != null) 24.dp else 0.dp),
        verticalArrangement = Arrangement.spacedBy(if (trial != null) 8.dp else 6.dp)) {
        if (shownTrial != null) TrialRenewalNotice(shownTrial, checking = checkingTrial)
        Button(modifier = Modifier.fillMaxWidth().heightIn(min = if (trial != null) 54.dp else 50.dp),
            colors = if (trial != null) trialActionButtonColors() else primaryActionButtonColors(),
            border = if (trial != null) trialActionBorder() else null,
            shape = RoundedCornerShape(if (trial != null) 15.dp else 13.dp),
            enabled = !busy && !checkingEntry && (trackedNumber != null || upgradeCancellationId != null || retryEntry || trialCheckout || (payableDeadline != null && agreement.value)),
            onClick = {
                if (upgradeCancellationId != null) {
                    confirmCancellation = true
                } else if (retryEntry) {
                    manualEntryCheck = true
                    checkingEntry = true
                    message = checkoutLabel("正在核对购买资格…", "Checking availability…")
                    quoteAttempt++
                    revision++
                } else showOrder()
            }) {
            Text(when {
                upgradeCancellationId != null -> checkoutLabel("关闭原续费并继续升级", "Turn off renewal to upgrade")
                retryEntry -> if (checkingEntry) checkoutLabel("正在核对…", "Checking…") else checkoutLabel("重新核对", "Check again")
                trackedNumber != null && (order?.value("operation") ?: pending?.value("operation")) == "trial_upgrade" ->
                    checkoutLabel("查看升级订单", "View upgrade order")
                trackedNumber != null && plan == null -> checkoutLabel("查看订单", "View order")
                op == "trial_upgrade" && trialUpgradePrice != null ->
                    (if (selected?.optBoolean("trialUpgradeSamePlan") == true) checkoutLabel("立即转正", "Start paid plan")
                     else checkoutLabel("提前升级", "Upgrade now")) + " " + checkoutMoney(trialUpgradePrice)
                op == "upgrade" -> checkoutLabel("升级套餐", "Upgrade plan")
                trial == null && selected?.value("trialUpgradeUnavailableReason") != null -> checkoutLabel("暂不可升级", "Upgrade unavailable")
                trial == null -> checkoutLabel("订阅套餐", "Subscribe")
                trackedNumber != null -> checkoutLabel("查看订单", "View order")
                !trial.available || trialOrGrantBlocksCheckout -> checkoutLabel("暂不可参加", "Unavailable")
                else -> checkoutLabel("¥0.01 体验 7 天", "Try 7 days for ¥0.01")
            }, style = if (trial != null) LobsterTypography.NavigationTitle.copy(fontSize = 18.sp) else LobsterTypography.CardTitle)
        }
        val terms = q?.value("termsUrl")?.takeIf { newCheckout && payableDeadline != null }
        if (checkingTrial || terms != null) {
            SubscriptionTermsEntry(terms, agreement.value, !busy && !confirming, trialPage = trial != null) { agreement.value = it }
        }
        if (showTrialConsent && trialCheckout && terms != null && !busy && !confirming) {
            TrialConsentDialog(terms, agreement.value, onChange = { agreement.value = it },
                onDismiss = { showTrialConsent = false }, onContinue = ::showOrder)
        }
    }

    if (confirmCancellation && upgradeCancellationId != null && plan != null) {
        LobsterConfirmationDialog(
            title = checkoutLabel("关闭原微信自动续费？", "Turn off WeChat renewal?"),
            message = checkoutLabel("升级前需先关闭原套餐的微信自动续费。本期权益保留至到期，即使未完成升级，原自动续费也不会恢复。",
                "Turn off WeChat renewal before upgrading. Your current benefits last until expiry. Renewal stays off even if you do not finish upgrading."),
            cancelTitle = checkoutLabel("返回", "Back"),
            confirmTitle = checkoutLabel("关闭并继续", "Continue"),
            onCancel = { confirmCancellation = false },
            onConfirm = {
                confirmCancellation = false
                runAction {
                    val latest = api.plans()
                    if (trackedNumber != null || latest.upgradeCancellationId(plan.id) != upgradeCancellationId)
                        throw CheckoutError("upgrade_source_changed")
                    val item = api.cancelRenewal(upgradeCancellationId).getJSONObject("item")
                    check(item.value("managementId") == upgradeCancellationId &&
                        item.value("cancellationStatus") in setOf("pending", "confirmed"))
                    catalog = null
                    offer = null
                    notifyBenefits()
                }
            },
        )
    }

    // Fetch the terms and renewal amounts before accepting. Opening the order page keeps the same quote.
    val needsQuote = newCheckout || confirming
    LaunchedEffect(api, needsQuote, plan?.id, listedPrice, expectedFirst, trial, quoteOperation, op, trackedNumber, replaceOrderNo, quoteAttempt) {
        offer = null
        quoteError = null
        if (trackedNumber != null && replaceOrderNo == null) return@LaunchedEffect
        if (!needsQuote || plan == null || quoteOperation == null) return@LaunchedEffect
        try {
            val start = SystemClock.elapsedRealtime()
            val response = api.quote(plan.id, quoteOperation, replaceOrderNo)
            check(response.value("replaceOrderNo") == replaceOrderNo && response.getString("planId") == plan.id && response.getString("operation") == quoteOperation &&
                response.getString("paymentChannel") == "wechat" && response.getString("billingPeriod") == "monthly" &&
                response.getString("currency") == "CNY" && response.getString("paymentScene") == "android_app" &&
                response.amountFen("firstChargeAmountFen") != null && response.amountFen("renewalAmountFen") != null)
            if (trial != null && (!verifiedTrial(response, "firstChargeAmountFen") || response.value("campaignCode") != trial.campaign))
                throw CheckoutError("quote_changed")
            if (!response.getBoolean("purchasable") || op == null) {
                offer = Offer(response, null)
                return@LaunchedEffect
            }
            if (quoteOperation == "trial_upgrade" && (listedPrice == null || !verifiedTrialUpgrade(response, "firstChargeAmountFen")))
                throw CheckoutError("quote_changed")
            if (listedPrice != null && (response.amountFen("firstChargeAmountFen") != expectedFirst ||
                    response.amountFen("renewalAmountFen") != listedPrice)) throw CheckoutError("quote_changed")
            check(response.value("quoteId") != null && response.value("termsVersion") != null && LegalDocumentUrl.isAllowed(response.getString("termsUrl")))
            val ttl = Instant.parse(response.getString("expiresAt")).toEpochMilli() - Instant.parse(response.getString("serverTime")).toEpochMilli()
            val deadline = start + ttl
            if (deadline <= SystemClock.elapsedRealtime()) throw CheckoutError("quote_expired")
            offer = Offer(response, deadline)
            delay(deadline - SystemClock.elapsedRealtime())
            offer = null
            quoteError = problem("quote_expired")
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { quoteError = problem((error as? CheckoutError)?.reason) }
    }

    val otherPlan = replaceOrderNo == null && number != null && number == trackedNumber && viewingOrder != number &&
        plan != null && (order?.value("planId") != plan.id || (trial != null) != (order?.value("operation") == "trial"))
    if (confirming && otherPlan && plan != null && number != null) {
        if (done) {
            LaunchedEffect(number) {
                releaseOrder(number)
                confirming = true
            }
        } else {
            val original = order?.value("displayName") ?: checkoutLabel("原套餐", "previous plan")
            val status = orderReadError ?: order?.let(::wechatOrderMessage).orEmpty()
            LobsterConfirmationDialog(
                title = checkoutLabel("暂时无法订阅${plan.name}", "${plan.name} is currently unavailable"),
                message = checkoutLabel("「$original」订单\n$status", "Your $original order\n$status"),
                cancelTitle = checkoutLabel("返回", "Back"),
                confirmTitle = checkoutLabel("查看原订单", "View original order"),
                onCancel = { confirming = false },
                onConfirm = { viewingOrder = number },
            )
        }
    } else if (confirming) {
        val shownOrder = order.takeIf { knownOrder }
        val upgrade = (shownOrder ?: q)?.takeIf { it.value("operation") == "trial_upgrade" && (knownOrder || it.optBoolean("purchasable")) }
        val cancelable = number?.takeIf { target ->
            target == trackedNumber && knownOrder && orderReadError == null && shownOrder?.optBoolean("canCancelPurchase") == true &&
                shownOrder.value("paymentStatus") == "pending" && shownOrder.value("cancellationStatus") == "none" &&
                shownOrder.value("signStatus") in setOf("not_started", "signing") && shownOrder.value("supportReference") == null
        }
        val displayTerms = if (knownOrder) acceptedTerms else q
        val charge = (if (knownOrder) shownOrder?.amountFen("amountFen") else q?.amountFen("firstChargeAmountFen"))?.let(::checkoutMoney)
        val renewal = shownOrder?.amountFen("renewalAmountFen") ?: displayTerms?.amountFen("renewalAmountFen")
        SubscriptionConfirmation(
            name = if (knownOrder) shownOrder?.value("displayName") ?: "—" else plan?.name ?: "—",
            price = charge ?: (if (knownOrder) "—" else plan?.displayPrice ?: "—"),
            hasCharge = charge != null,
            renewal = renewal?.let(::checkoutMoney),
            discount = EmployeeSubscriptionDiscount.read(shownOrder ?: q, renewal),
            trial = if (knownOrder) shownOrder?.takeIf { it.value("operation") == "trial" }
                else if (trial != null) q ?: JSONObject() else null,
            settlement = shownOrder?.optJSONObject("upgradeSettlement") ?: q?.optJSONObject("upgradeSettlement"),
            credits = shownOrder?.optJSONObject("credits") ?: q?.optJSONObject("credits"),
            endAt = shownOrder?.value("entitlementEndAt"),
            terms = (shownOrder?.value("termsUrl") ?: displayTerms?.value("termsUrl"))?.takeIf(LegalDocumentUrl::isAllowed) ?: HttpPurchasePlanCatalog.agreementUrl,
            agreementKey = if (knownOrder) shownOrder?.value("termsVersion") ?: displayTerms?.value("termsVersion") else q?.value("quoteId"),
            agreement = agreement,
            existingOrder = knownOrder,
            submitting = busy,
            loading = busy || (knownOrder && orderCheck != null) || (knownOrder && shownOrder == null && orderReadError == null) ||
                (!knownOrder && quoteOperation != null && q == null && quoteError == null),
            orderDetails = buildList {
                if (upgrade != null && (!knownOrder || upgrade.value("paymentStatus") == "pending")) {
                    add(checkoutLabel("付款后立即开始新的计费月，完整发放套餐积分。剩余体验积分失效，体验费 ¥0.01 不退。",
                        "Payment starts a new month with full plan credits. Unused trial credits expire and the ¥0.01 trial fee is nonrefundable."))
                    if (upgrade.optBoolean("cancelBeforeSign")) {
                        add(checkoutLabel("需先关闭体验自动续费，再签约新套餐。未付款可体验至原到期日，已关闭的续费不会恢复。",
                            "Trial renewal is canceled before signing. If unpaid, the trial lasts until its original end date without restarting renewal."))
                    } else {
                        add(checkoutLabel("升级成功后，原体验不再续费。", "The trial will no longer renew once you upgrade."))
                    }
                }
                if ((shownOrder?.value("operation") ?: q?.value("operation")) == "grant_upgrade") {
                    add(checkoutLabel("付款后新套餐立即生效，剩余赠送会员和套餐积分不再保留。",
                        "Your paid plan starts immediately and replaces the remaining gift membership and its plan credits."))
                }
                if (replaceOrderNo != null && payableDeadline != null) add(checkoutLabel(
                    "确认购买后将替换原未完成订单。", "Confirming this purchase will replace your unfinished order."))
                shownOrder?.value("supportReference")?.let { add(checkoutLabel("客服参考号 ", "Support reference ") + it) }
                shownOrder?.optJSONObject("upgradeFollowUp")?.let {
                    add(checkoutLabel("原单退款 / 原协议终止", "Original refund / agreement closure") + " · " +
                        listOf(it.value("sourceRefundStatus"), it.value("sourceAgreementTerminationStatus")).joinToString(" / ") { value -> value ?: "—" })
                }
            },
            status = (if (knownOrder) orderReadError else null) ?: message ?: (if (knownOrder) shownOrder?.let {
                if (it.value("operation") == "trial_upgrade" && it.optBoolean("canPrepareSign") && !trialUpgradeOrderMatches(it, acceptedTerms))
                    checkoutLabel("订单与确认信息不一致，请放弃本次升级后重新选择。", "This order differs from the confirmed offer. Cancel this upgrade and select a plan again.")
                else wechatOrderMessage(it)
            }
                ?: checkoutLabel("正在读取订单…", "Loading order…")
                else quoteError ?: q?.value("unavailableReason")?.let(::problem) ?: if (replaceOrderNo == null) information else null),
            primaryEnabled = !busy && (payableDeadline != null || knownOrder),
            orderActionLabel = when {
                !knownOrder && upgrade?.optBoolean("cancelBeforeSign") == true -> checkoutLabel("关闭体验续费并继续", "Cancel trial renewal and continue")
                continueOrder && upgrade != null -> checkoutLabel("继续微信支付", "Continue with WeChat") + " " + charge.orEmpty()
                !knownOrder || continueOrder -> null
                done -> checkoutLabel("完成", "Done")
                else -> checkoutLabel("查询订单状态", "Check order status")
            },
            canRetry = !knownOrder && !busy && (quoteError != null || availabilityError != null),
            onRetry = { message = null; quoteAttempt++; revision++ },
            onClose = { if (!busy) { confirming = false; message = null } },
            cancelIsTrialUpgrade = upgrade != null,
            onCancelUpgrade = cancelable?.let { target ->
                {
                    runAction {
                        if (target != trackedNumber) return@runAction
                        val result = api.cancelPurchase(target)
                        if (target == trackedNumber && result.value("orderNo") == target) {
                            order = result
                            orderCheck = OrderCheck.Reconcile
                            notifyBenefits()
                        }
                    }
                }
            },
            onPay = {
                if (knownOrder && done && number != null) releaseOrder(number)
                else if (knownOrder && !continueOrder) {
                    if (orderCheck == null) {
                        WechatCheckoutLog.ui("query_tap", trackedNumber, plan?.id)
                        orderCheck = OrderCheck.Manual
                        orderReadError = null
                        message = checkoutLabel("正在查询订单状态…", "Checking order status…")
                        revision++
                    }
                } else runAction {
                    val foreground = foregroundGeneration
                    if (knownOrder) {
                        val target = number ?: trackedNumber ?: return@runAction
                        if (target != trackedNumber) return@runAction
                        refreshOrder(target)
                        if (trackedNumber == target && canContinue(order)) prepare(target, foreground)
                    } else if (payableDeadline != null && q != null && trackedNumber == replaceOrderNo && offer?.data === q && agreement.value) {
                        if (SystemClock.elapsedRealtime() >= payableDeadline) {
                            offer = null; quoteError = problem("quote_expired"); return@runAction
                        }
                        signing.checkAvailable(context)
                        val created = try { api.create(q, agreementAccepted = agreement.value) } catch (error: CheckoutError) {
                            if (error.reason in setOf("quote_expired", "quote_changed", "terms_changed", "purchase_in_progress")) {
                                offer = null
                                quoteError = problem(error.reason)
                            }
                            throw error
                        }
                        val id = created.getString("orderNo")
                        trackedNumber = id
                        viewingOrder = id
                        catalog = null
                        order = created
                        orderReadError = null
                        if (created.value("planId") != q.value("planId") ||
                            created.value("operation") != q.value("operation") ||
                            created.amountFen("amountFen") != q.amountFen("firstChargeAmountFen") ||
                            created.amountFen("renewalAmountFen")?.let { it != q.amountFen("renewalAmountFen") } == true)
                            throw CheckoutError("quote_changed")
                        if (trial != null && (!verifiedTrial(created, "amountFen") || created.value("campaignCode") != trial.campaign ||
                                created.amountFen("firstRenewalAmountFen") != q.amountFen("firstRenewalAmountFen") ||
                                created.value("planId") != trial.planId)) throw CheckoutError("quote_changed")
                        if (q.value("operation") == "trial_upgrade") {
                            if (!trialUpgradeOrderMatches(created, q)) throw CheckoutError("quote_changed")
                            if (created.optBoolean("awaitingTrialCancellation") || !created.optBoolean("canPrepareSign")) return@runAction
                        }
                        if (created.optBoolean("canPrepareSign", true) && created.value("paymentStatus") == "pending" && created.value("signStatus") == "not_started" &&
                            created.value("cancellationStatus") == "none") prepare(id, foreground)
                    }
                }
            })
    }

    promptOrder?.takeIf { it == trackedNumber }?.let { target ->
        fun acknowledge() {
            if (target != trackedNumber) return
            api.markWechatReturn(null)
            promptOrder = null
            message = checkoutLabel("正在确认支付结果…", "Checking the payment result…")
            orderCheck = OrderCheck.Reconcile
            revision++
        }
        PaymentReturnPrompt(onUnpaid = ::acknowledge, onPaid = ::acknowledge)
    }
}
