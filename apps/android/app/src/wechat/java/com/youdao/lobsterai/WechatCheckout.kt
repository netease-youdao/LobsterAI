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
import java.math.BigDecimal
import java.time.Instant
import java.time.LocalTime
import java.time.format.DateTimeFormatter

internal fun checkoutLabel(zh: String, en: String) = if (L10n.languageTag.startsWith("en")) en else zh
internal fun checkoutMoney(fen: Long) = "¥" + BigDecimal.valueOf(fen, 2).stripTrailingZeros().toPlainString()

private fun problem(reason: String?) = when (reason) {
    "channel_not_ready", "upgrade_template_conflict" -> checkoutLabel("该套餐暂未开通微信签约", "WeChat signing is unavailable for this plan")
    "wechat_missing" -> checkoutLabel("请先安装微信", "Install WeChat to continue")
    "wechat_version" -> checkoutLabel("请更新微信后重试", "Update WeChat to continue")
    "wechat_registration", "wechat_launch_failed" -> checkoutLabel("未能打开微信，请检查微信后重试", "Could not open WeChat. Check the app and try again.")
    "action_expired" -> checkoutLabel("本次签约链接已过期，请稍后再试。", "This signing link has expired. Try again later.")
    "order_expired" -> checkoutLabel("订单已到期，正在核对关闭结果。", "The order has expired. Checking closure.")
    "presign_rejected" -> checkoutLabel("微信未能生成签约链接，可重试当前订单。", "WeChat could not prepare the signing link. Retry this order.")
    "quote_expired", "quote_changed", "terms_changed" -> checkoutLabel("确认信息已过期，请刷新后重新确认", "Details have expired. Refresh and confirm again.")
    "purchase_in_progress" -> checkoutLabel("有一笔购买正在处理", "A purchase is in progress")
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
        payment == "refunded" -> checkoutLabel("已退款", "Refunded")
        payment == "refunding" -> checkoutLabel("退款处理中", "Refund in progress")
        granted == "revoked" -> checkoutLabel("该订单的权益已撤回", "Benefits revoked for this order")
        granted == "needs_support" -> checkoutLabel("需要客服核对", "Contact support to verify this order")
        payment == "succeeded" && granted == "granted" -> checkoutLabel("会员权益已到账", "Membership benefits delivered")
        payment == "succeeded" -> checkoutLabel("已收款，正在确认权益到账", "Payment received. Checking your benefits.")
        order.value("cancellationStatus") == "pending" -> checkoutLabel("订单取消中，可先返回。关闭后即可重新订阅。", "Cancellation is pending. You can leave and subscribe again once the order closes.")
        payment in setOf("closed", "failed") -> checkoutLabel("订单已关闭或付款失败", "Order closed or payment failed")
        sign == "signed" -> checkoutLabel("已签约，正在确认扣款结果", "Agreement signed. Confirming payment.")
        sign in setOf("not_started", "signing") && payment == "pending" -> checkoutLabel("等待微信签约", "Awaiting WeChat signing")
        else -> checkoutLabel("订单结果核对中", "Checking order status")
    }
}

private enum class OrderCheck { Manual, Reconcile }

private data class Offer(val data: JSONObject, val deadline: Long?)

@Composable
internal fun WechatCheckout(api: WechatSubscriptionApi, plan: PurchasePlan?,
                            signing: WechatSigning = WechatOpenSdk, onBenefitsChanged: () -> Unit) {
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

    val selected = catalog?.plans?.firstOrNull { it.value("planId") == plan?.id }
    val pending = catalog?.pendingPurchase?.takeIf { trackedNumber != null && it.value("orderNo") == trackedNumber }
    val resumeSamePlan = pending?.value("planId") == plan?.id && pending?.optBoolean("canPrepareSign") == true
    val replaceOrderNo = trackedNumber?.takeIf {
        viewingOrder == null && pending != null && !resumeSamePlan && selected?.optBoolean("canReplacePendingPurchase") == true &&
            pending.value("operation") in setOf("purchase", "upgrade")
    }
    val op = when {
        replaceOrderNo != null -> pending?.value("operation")
        selected?.optBoolean("purchasable") == true -> "purchase"
        selected?.optBoolean("upgradeable") == true -> "upgrade"
        else -> null
    }
    val number = order?.value("orderNo")
    val trialOrGrantBlocksCheckout = op == null && selected?.value("unavailableReason") == "trial_or_grant_active"
    fun canContinue(current: JSONObject?): Boolean {
        if (current == null || current.value("orderNo") != trackedNumber || current.amountFen("amountFen") == null) return false
        // The catalog hint may be unavailable while the saved order can still be read.
        // The action endpoint revalidates the original order before issuing an SDK request.
        val pending = catalog?.pendingPurchase
        val permitted = if (catalog == null) current.optBoolean("canPrepareSign")
            else pending?.value("orderNo") == trackedNumber && pending?.optBoolean("canPrepareSign") == true
        return permitted && current.optBoolean("canPrepareSign", true) &&
            current.value("operation") in setOf("purchase", "upgrade") && current.value("paymentStatus") == "pending" &&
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
        if (current.optBoolean("purchaseReplaced") && current.value("paymentStatus") == "closed" &&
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
            message = checkoutLabel("订单已关闭，可重新订阅", "Order closed. You can subscribe again.")
            return null
        }
        if (order?.value("paymentStatus") != current.value("paymentStatus") ||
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
        val stamp = listOf(target, current.value("paymentStatus"), current.value("fulfillmentStatus")).joinToString("/")
        if (reported != stamp && (current.value("paymentStatus") in setOf("succeeded", "refunded") ||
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

    LaunchedEffect(api, lifecycle, revision, plan?.id, order?.value("paymentStatus"), order?.value("signStatus")) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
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
                                (it.optBoolean("purchasable") || it.optBoolean("upgradeable")) }) {
                            // Fresh eligibility permits this plan. A recovery pointer cannot block a new quote.
                            releaseOrder(saved, latest)
                        }
                        catalog = latest
                        availabilityError = null
                    }
                } catch (error: CancellationException) { throw error }
                catch (error: Exception) {
                    catalog = null
                    availabilityError = problem((error as? CheckoutError)?.reason)
                }
                val next = order?.optLong("nextPollAfterMs")?.takeIf { it > 0 } ?: break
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

    val information = orderReadError ?: order?.let(::wechatOrderMessage) ?: availabilityError ?: when {
        catalog == null -> checkoutLabel("正在读取购买资格…", "Checking availability…")
        selected == null && plan != null -> checkoutLabel("该套餐暂不可订阅", "This plan is currently unavailable")
        selected != null && op == null -> problem(selected.value("unavailableReason"))
        else -> null
    }
    if (trackedNumber == null) {
        (message ?: information)?.let { Text(it, color = drawerPalette().secondary, style = LobsterTypography.SecondaryBody) }
    }
    Button(modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp), colors = primaryActionButtonColors(),
        shape = RoundedCornerShape(13.dp), enabled = !busy && (trackedNumber != null || (plan != null && !trialOrGrantBlocksCheckout)),
        onClick = {
            message = null
            WechatCheckoutLog.ui("subscribe_tap", trackedNumber, plan?.id)
            viewingOrder = null
            confirming = true
            quoteAttempt++
            revision++
        }) {
        Text(checkoutLabel("订阅套餐", "Subscribe"), style = LobsterTypography.CardTitle)
    }

    val quoteOperation = if (selected != null) op ?: "purchase" else null
    LaunchedEffect(api, confirming, plan?.id, quoteOperation, op, trackedNumber, replaceOrderNo, quoteAttempt) {
        offer = null
        quoteError = null
        if (trackedNumber != null && replaceOrderNo == null) return@LaunchedEffect
        if (!confirming || plan == null || quoteOperation == null) return@LaunchedEffect
        try {
            val start = SystemClock.elapsedRealtime()
            val q = api.quote(plan.id, quoteOperation, replaceOrderNo)
            check(q.value("replaceOrderNo") == replaceOrderNo && q.getString("planId") == plan.id && q.getString("operation") == quoteOperation &&
                q.getString("paymentChannel") == "wechat" && q.getString("billingPeriod") == "monthly" &&
                q.getString("currency") == "CNY" && q.getString("paymentScene") == "android_app" &&
                q.amountFen("firstChargeAmountFen") != null && q.amountFen("renewalAmountFen") != null)
            if (!q.getBoolean("purchasable") || op == null) {
                offer = Offer(q, null)
                return@LaunchedEffect
            }
            check(q.value("quoteId") != null && q.value("termsVersion") != null && LegalDocumentUrl.isAllowed(q.getString("termsUrl")))
            val ttl = Instant.parse(q.getString("expiresAt")).toEpochMilli() - Instant.parse(q.getString("serverTime")).toEpochMilli()
            val deadline = start + ttl
            if (deadline <= SystemClock.elapsedRealtime()) throw CheckoutError("quote_expired")
            offer = Offer(q, deadline)
            delay(deadline - SystemClock.elapsedRealtime())
            offer = null
            quoteError = problem("quote_expired")
        } catch (error: CancellationException) { throw error }
        catch (error: Exception) { quoteError = problem((error as? CheckoutError)?.reason) }
    }

    val otherPlan = replaceOrderNo == null && number != null && number == trackedNumber && viewingOrder != number &&
        plan != null && order?.value("planId") != plan.id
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
        val knownOrder = trackedNumber != null && replaceOrderNo == null
        val current = offer?.takeIf {
            !knownOrder && it.data.value("planId") == plan?.id && it.data.value("operation") == quoteOperation &&
                it.data.value("replaceOrderNo") == replaceOrderNo
        }
        val q = current?.data
        val shownOrder = order.takeIf { knownOrder }
        val displayTerms = if (knownOrder) acceptedTerms else q
        val payableDeadline = current?.deadline?.takeIf {
            !knownOrder && op != null && q?.value("planId") == plan?.id && q?.value("operation") == op
        }
        val charge = (if (knownOrder) shownOrder?.amountFen("amountFen") else q?.amountFen("firstChargeAmountFen"))?.let(::checkoutMoney)
        SubscriptionConfirmation(
            name = if (knownOrder) shownOrder?.value("displayName") ?: "—" else plan?.name ?: "—",
            price = charge ?: (if (knownOrder) "—" else plan?.displayPrice ?: "—"),
            hasCharge = charge != null,
            renewal = ((if (knownOrder) shownOrder?.amountFen("renewalAmountFen") else null) ?: displayTerms?.amountFen("renewalAmountFen"))?.let(::checkoutMoney),
            settlement = shownOrder?.optJSONObject("upgradeSettlement") ?: q?.optJSONObject("upgradeSettlement"),
            credits = shownOrder?.optJSONObject("credits") ?: q?.optJSONObject("credits"),
            endAt = shownOrder?.value("entitlementEndAt"),
            terms = (shownOrder?.value("termsUrl") ?: displayTerms?.value("termsUrl"))?.takeIf(LegalDocumentUrl::isAllowed) ?: HttpPurchasePlanCatalog.agreementUrl,
            agreementKey = if (knownOrder) shownOrder?.value("termsVersion") ?: displayTerms?.value("termsVersion") else q?.value("quoteId"),
            existingOrder = knownOrder,
            submitting = busy,
            loading = busy || (knownOrder && orderCheck != null) || (knownOrder && shownOrder == null && orderReadError == null) ||
                (!knownOrder && quoteOperation != null && q == null && quoteError == null),
            orderDetails = buildList {
                if (replaceOrderNo != null && payableDeadline != null) add(checkoutLabel(
                    "确认购买后将替换原未完成订单。", "Confirming this purchase will replace your unfinished order."))
                shownOrder?.value("supportReference")?.let { add(checkoutLabel("客服参考号 ", "Support reference ") + it) }
                shownOrder?.optJSONObject("upgradeFollowUp")?.let {
                    add(checkoutLabel("原单退款 / 原协议终止", "Original refund / agreement closure") + " · " +
                        listOf(it.value("sourceRefundStatus"), it.value("sourceAgreementTerminationStatus")).joinToString(" / ") { value -> value ?: "—" })
                }
            },
            status = (if (knownOrder) orderReadError else null) ?: message ?: (if (knownOrder) shownOrder?.let(::wechatOrderMessage)
                ?: checkoutLabel("正在读取订单…", "Loading order…")
                else quoteError ?: q?.value("unavailableReason")?.let(::problem) ?: if (replaceOrderNo == null) information else null),
            primaryEnabled = !busy && (payableDeadline != null || knownOrder),
            orderActionLabel = when {
                !knownOrder || continueOrder -> null
                done -> checkoutLabel("完成", "Done")
                else -> checkoutLabel("查询订单状态", "Check order status")
            },
            canRetry = !knownOrder && !busy && (quoteError != null || availabilityError != null),
            onRetry = { message = null; quoteAttempt++; revision++ },
            onClose = { if (!busy) { confirming = false; offer = null; message = null } },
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
                    } else if (payableDeadline != null && q != null && trackedNumber == replaceOrderNo && offer?.data === q) {
                        if (SystemClock.elapsedRealtime() >= payableDeadline) {
                            offer = null; quoteError = problem("quote_expired"); return@runAction
                        }
                        signing.checkAvailable(context)
                        val created = try { api.create(q) } catch (error: CheckoutError) {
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
