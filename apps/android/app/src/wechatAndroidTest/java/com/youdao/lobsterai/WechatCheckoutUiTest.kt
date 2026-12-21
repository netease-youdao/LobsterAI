package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CompletableDeferred
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Exercises checkout with an in-memory merchant and simulated WeChat responses. */
@RunWith(AndroidJUnit4::class)
class WechatCheckoutUiTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun find(text: String, prefix: Boolean = false): AccessibilityNodeInfo? {
        fun walk(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null || node.text?.toString() == text || node.contentDescription?.toString() == text) return node
            if (prefix && node.text?.startsWith(text) == true) return node
            for (i in 0 until node.childCount) walk(node.getChild(i))?.let { return it }
            return null
        }
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        return walk(inst.uiAutomation.rootInActiveWindow)
    }
    private fun await(text: String, prefix: Boolean = false): AccessibilityNodeInfo {
        val end = SystemClock.elapsedRealtime() + 8_000
        while (SystemClock.elapsedRealtime() < end) {
            find(text, prefix)?.let { return it }
            SystemClock.sleep(80)
        }
        error("Missing checkout control: $text")
    }
    private fun tap(label: String) {
        val deadline = SystemClock.elapsedRealtime() + 8_000
        while (SystemClock.elapsedRealtime() < deadline) {
            var node = find(label)
            while (node != null && !node.isClickable) node = node.parent
            if (node != null && node.isEnabled && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
            SystemClock.sleep(80)
        }
        error("Checkout control did not become actionable: $label")
    }

    @Test fun subscriptionCardSummariesAndBenefitRowsFitAtBothFontSizes() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val titles = listOf("标准", "进阶", "专业")
        val credits = listOf("5,000", "10,000", "20,000")
        val wrap = "模型折扣：Qwen4-Max 限时4折、Qwen3.8-Max/Flash、Qwen-Image-3.0、Kimi-K3/K3.1-Pro 7折、GLM-5.3 系列。"
        val short = "支持国内顶级模型"
        val tooltip = "模型折扣说明"
        val catalog = PurchasePlanLoading {
            titles.mapIndexed { index, title ->
                PurchasePlan(listOf("standard", "advanced", "professional")[index], title, listOf("¥69", "¥99", "¥199")[index], credits[index],
                    null, if (index == 1) "推荐" else null, index, listOf(
                        PurchasePlanBenefit("discount", wrap, tooltip), PurchasePlanBenefit("model", short, null)))
            }
        }
        fun bounds(label: String) = android.graphics.Rect().also(await(label)::getBoundsInScreen)
        val before = if (L10n.languageTag.startsWith("zh")) AppLanguage.SIMPLIFIED_CHINESE else AppLanguage.ENGLISH
        fun capture(name: String) {
            inst.waitForIdleSync()
            SystemClock.sleep(300)
            val bitmap = requireNotNull(inst.uiAutomation.takeScreenshot())
            try {
                java.io.File(activity.cacheDir, "purchase-parity-$name.png").outputStream().use {
                    bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
            } finally { bitmap.recycle() }
        }
        try {
            for (scale in listOf(1f, 1.3f)) {
                inst.runOnMainSync {
                    L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                    activity.setContent {
                        val density = androidx.compose.ui.platform.LocalDensity.current
                        CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides
                            androidx.compose.ui.unit.Density(density.density, scale)) {
                            LobsterTheme {
                                Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                                    androidx.compose.runtime.key(scale) {
                                        PurchaseContent(null, catalog = catalog, wechatCheckout = { plan ->
                                            androidx.compose.material3.Text("tier=${plan?.id}")
                                        }) { _, _ -> }
                                    }
                                }
                            }
                        }
                    }
                }
                for (index in listOf(1, 2, 1, 0)) {
                    if (find(titles[index]) == null) {
                        var selector = await(titles[1])
                        val direction = if (index == 0) AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
                            else AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                        while (selector.actionList.none { it.id == direction } && selector.parent != null) {
                            selector = selector.parent
                        }
                        selector.performAction(direction)
                        SystemClock.sleep(400)
                    }
                    tap(titles[index])
                    await("tier=${listOf("standard", "advanced", "professional")[index]}")
                    SystemClock.sleep(180)
                    val summary = bounds("${credits[index]}积分每月")
                    val density = activity.resources.displayMetrics.density
                    assertTrue("Monthly credits must have room for all digits", summary.width() > 55 * density * scale)
                    capture("scale-$scale-tier-$index")
                }
                val tipButton = "查看说明：$wrap"
                val content = await(short)
                content.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
                SystemClock.sleep(250)
                val multiline = bounds(wrap)
                val next = bounds(short)
                val info = bounds(tipButton)
                val density = activity.resources.displayMetrics.density
                assertTrue("Model discount must wrap", multiline.height() > next.height() * 1.5f)
                assertTrue("Adjacent benefit rows need breathing room", next.top - multiline.bottom >= 5 * density)
                assertTrue("Information glyph must follow the first line", kotlin.math.abs(info.centerY() - multiline.top) < next.height())
                capture("scale-$scale-benefits")
                tap(tipButton)
                await(tooltip)
                capture("scale-$scale-info")
                inst.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            }
        } finally {
            inst.runOnMainSync { L10n.configure(before); activity.finish() }
        }
    }

    @Test fun subscriptionDetailsBackControlReturnsWithoutPayment() {
        val activity = foregroundUiTestActivity(separateTask = true)
        val closed = AtomicInteger()
        val paid = AtomicInteger()
        var pageColor = 0
        try {
            inst.runOnMainSync { activity.setContent {
                LobsterTheme {
                    pageColor = MaterialTheme.colorScheme.background.toArgb()
                    val visible = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(true) }
                    val catalog = androidx.compose.runtime.remember { PurchasePlanLoading {
                        listOf(PurchasePlan("advanced", "进阶", "¥99", "10,000", null, null, 0, emptyList()))
                    } }
                    Box(Modifier.fillMaxSize().safeDrawingPadding()) {
                        PurchaseContent(null, catalog = catalog, wechatCheckout = {}) { _, _ -> }
                    }
                    if (visible.value) SubscriptionConfirmation("进阶", "¥99", true, "¥99", null, null,
                        HttpPurchasePlanCatalog.agreementUrl, "test", false, false, false, null, emptyList(), null,
                        true, false, {}, { closed.incrementAndGet(); visible.value = false }, { paid.incrementAndGet() })
                }
            } }
            val back = checkoutLabel("返回", "Back")
            var control = await(back)
            while (!control.isClickable) control = requireNotNull(control.parent)
            val hit = android.graphics.Rect().also(control::getBoundsInScreen)
            assertTrue("Back button retains its touch target", hit.width() >= activity.resources.displayMetrics.density * 47)
            fun capture(state: String) {
                SystemClock.sleep(300)
                val image = requireNotNull(inst.uiAutomation.takeScreenshot())
                try {
                    java.io.File(activity.cacheDir, "purchase-confirmation-$state.png").outputStream().use {
                        image.compress(Bitmap.CompressFormat.PNG, 100, it)
                    }
                } finally { image.recycle() }
            }
            capture("back")
            var bottomInset = 0
            inst.runOnMainSync {
                bottomInset = requireNotNull(ViewCompat.getRootWindowInsets(activity.window.decorView))
                    .getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()).bottom
            }
            awaitFrame("Checkout must cover the plan list down to the navigation bar") { frame ->
                frame.getPixel(frame.width / 2, frame.height - bottomInset - 1) == pageColor
            }
            tap(back)
            await(checkoutLabel("选择适合你的套餐", "Choose your plan"))
            inst.waitForIdleSync()
            capture("returned")
            assertEquals(1, closed.get())
            assertEquals(0, paid.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun creditOptionSelectionUpdatesCheckoutAndSurvivesTierSwitch() {
        val activity = foregroundUiTestActivity()
        val rows = JSONArray()
        fun add(id: String, name: String, code: String, credits: Int, price: Int) {
            rows.put(PurchasePresentationFixture.plan(id, name, 0).put("name", code)
                .put("monthlyCredits", credits).put("monthlyPrice", price))
        }
        add("3", "Advanced", "advanced", 10000, 99)
        add("4", "Professional", "professional", 20000, 199)
        add("11", "Professional", "professional_b", 40000, 399)
        val catalog = PurchasePlanLoading { language -> HttpPurchasePlanCatalog.parse(rows, language) }
        try {
            inst.runOnMainSync { activity.setContent {
                LobsterTheme {
                    PurchaseContent(balance = null, catalog = catalog, currentPlanId = "11",
                        wechatCheckout = { androidx.compose.material3.Text("checkout ${it?.id}") }) { _, _ -> }
                }
            } }
            await("checkout 3")
            tap("Professional")
            await("checkout 11")
            await("40,000", prefix = true)
            tap(checkoutLabel("选择每月积分", "Choose monthly credits"))
            tap(await("20,000", prefix = true).text.toString())
            await("checkout 4")
            tap("Advanced")
            await("checkout 3")
            tap("Professional")
            await("checkout 4")
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun renewalManagementConfirmsOnlySelectedAgreementAndReconcilesPending() {
        assumeTrue(WechatOpenSdk.enabled)
        val activity = foregroundUiTestActivity()
        val cancels = AtomicInteger()
        val confirmClosure = java.util.concurrent.atomic.AtomicBoolean(false)
        fun agreement(status: String) = JSONObject().put("managementId", "fixture-current")
            .put("paymentChannel", "wechat").put("displayName", "Fixture plan")
            .put("agreementStatus", status).put("autoRenew", status == "active").put("canCancel", status != "canceled")
            .put("hasInFlightPayment", true).put("amountStatus", "estimated").put("nextDeductAmountFen", 699)
            .put("entitlementEndAt", "2031-01-31T10:00:00Z")
            .put("nextPollAfterMs", if (status == "cancel_pending") 1000 else JSONObject.NULL)
        val client = WechatSubscriptionApi(inst.targetContext, LoginUser("renewal-fixture", null, null, null),
            transport = WechatPaymentTransport { path, body ->
                when (path) {
                    "management" -> {
                        assertNull(body)
                        val status = when {
                            confirmClosure.get() -> "canceled"
                            cancels.get() > 0 -> "cancel_pending"
                            else -> "active"
                        }
                        val old = agreement("canceled").put("managementId", "historical")
                            .put("displayName", "Old plan").put("entitlementEndAt", JSONObject.NULL)
                        JSONObject().put("items", JSONArray().put(old).put(agreement(status)))
                            .put("serverTime", "2031-01-01T10:00:00Z")
                    }
                    "cancel" -> {
                        assertEquals("fixture-current", body!!.getString("managementId"))
                        assertTrue(body.getString("requestId").isNotBlank())
                        cancels.incrementAndGet()
                        JSONObject().put("item", agreement("cancel_pending"))
                    }
                    else -> error("Unexpected renewal request: $path")
                }
            })
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme { Column { ProfileRenewalManagement(client) } } } }
            val entry = checkoutLabel("自动续费", "Auto-renewal")
            val close = checkoutLabel("关闭自动续费", "Turn off auto-renewal")
            tap(entry)
            await("Fixture plan")
            await(checkoutLabel("预计下次扣费", "Estimated next charge"))
            await(checkoutMoney(699))
            assertNull(find("Old plan"))
            tap(close)
            assertTrue(await("Fixture plan\n", prefix = true).text.contains(checkoutLabel("本期扣款正在处理中", "A payment is being processed")))
            tap(checkoutLabel("保留续费", "Keep renewal"))
            assertEquals(0, cancels.get())
            tap(close)
            tap(checkoutLabel("确认关闭", "Turn off"))
            await(checkoutLabel("关闭处理中", "Turning off"))
            assertNull(find(close))
            confirmClosure.set(true)
            await(checkoutLabel("已关闭", "Off"))
            await(checkoutLabel("权益有效期至", "Benefits valid through"))
            assertEquals(1, cancels.get())
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun renewalManagementReloadsAfterWechatReturnAndRecoversFromReadError() {
        assumeTrue(WechatOpenSdk.enabled)
        val activity = foregroundUiTestActivity()
        val owner = object : LifecycleOwner {
            override val lifecycle = LifecycleRegistry(this)
        }
        val state = java.util.concurrent.atomic.AtomicReference("active")
        val client = WechatSubscriptionApi(inst.targetContext, LoginUser("renewal-return-fixture", null, null, null),
            transport = WechatPaymentTransport { path, body ->
                assertEquals("management", path)
                assertNull(body)
                val status = state.get()
                if (status == "offline") throw IOException("offline")
                val data = JSONObject().put("paymentChannel", "wechat").put("managementId", "wx")
                    .put("agreementStatus", status).put("autoRenew", status == "active").put("canCancel", status == "active")
                    .put("entitlementEndAt", "2031-01-31T10:00:00Z")
                JSONObject().put("items", JSONArray().put(data)).put("serverTime", "2031-01-01T10:00:00Z")
            })
        try {
            inst.runOnMainSync {
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
                activity.setContent {
                    CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                        LobsterTheme { Column { ProfileRenewalManagement(client) } }
                    }
                }
            }
            tap(checkoutLabel("自动续费", "Auto-renewal"))
            await(checkoutLabel("关闭自动续费", "Turn off auto-renewal"))
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.STARTED }
            state.set("offline")
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
            await(checkoutLabel("暂时无法获取续费状态", "Couldn’t load renewal status"))
            assertNull(find(checkoutLabel("关闭自动续费", "Turn off auto-renewal")))
            state.set("canceled")
            tap(checkoutLabel("重试", "Retry"))
            await(checkoutLabel("已关闭", "Off"))
            await(checkoutLabel("权益有效期至", "Benefits valid through"))
        } finally {
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.DESTROYED; activity.finish() }
        }
    }

    private fun awaitFrame(message: String, matches: (Bitmap) -> Boolean) {
        val deadline = SystemClock.uptimeMillis() + 1500
        do {
            val frame = requireNotNull(inst.uiAutomation.takeScreenshot())
            try { if (matches(frame)) return } finally { frame.recycle() }
            SystemClock.sleep(16)
        } while (SystemClock.uptimeMillis() < deadline)
        fail(message)
    }

    private fun swipeFromLeft(dx: Float = 0.55f, dy: Float = 0f, cancel: Boolean = false, whileHeld: (() -> Unit)? = null) {
        val metrics = inst.targetContext.resources.displayMetrics
        val down = SystemClock.uptimeMillis()
        for (step in 0..10) {
            val action = when (step) {
                0 -> MotionEvent.ACTION_DOWN
                10 -> if (cancel) MotionEvent.ACTION_CANCEL else MotionEvent.ACTION_UP
                else -> MotionEvent.ACTION_MOVE
            }
            val progress = step / 10f
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                16 * metrics.density + metrics.widthPixels * dx * progress,
                metrics.heightPixels * (0.40f + dy * progress), 0)
            try { assertTrue(inst.uiAutomation.injectInputEvent(event, true)) } finally { event.recycle() }
            SystemClock.sleep(16)
            if (step == 8) whileHeld?.invoke()
        }
    }

    @Test fun returningToSavedOrderPollsEvenWhenCatalogHangsThenFails() {
        assumeTrue(BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
        val context = inst.targetContext
        val original = AppConfiguration.environment
        val activity = foregroundUiTestActivity()
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry(this) }
        val returning = java.util.concurrent.atomic.AtomicBoolean(false)
        val failCatalog = CompletableDeferred<Unit>()
        val orderReads = AtomicInteger()
        val catalogErrors = AtomicInteger()
        val granted = AtomicInteger()
        val processingOrder = JSONObject().put("orderNo", "saved-example").put("paymentStatus", "processing")
            .put("signStatus", "signed").put("fulfillmentStatus", "not_granted")
            .put("cancellationStatus", "none").put("canCancelPurchase", true)
        val paidOrder = JSONObject(processingOrder.toString()).put("paymentStatus", "succeeded")
            .put("canCancelPurchase", false).put("nextPollAfterMs", 2000)
        val deliveredOrder = JSONObject(paidOrder.toString()).put("fulfillmentStatus", "granted").put("nextPollAfterMs", JSONObject.NULL)
        val transport = WechatPaymentTransport { path, body ->
            assertNull("Reconciliation must only read server state", body)
            when (path) {
                "plans" -> {
                    if (returning.get()) {
                        failCatalog.await()
                        catalogErrors.incrementAndGet()
                        return@WechatPaymentTransport JSONObject().put("plans", "invalid")
                    }
                    JSONObject().put("plans", JSONArray())
                }
                "orders/saved-example" -> when {
                    !returning.get() -> processingOrder
                    orderReads.incrementAndGet() == 1 -> paidOrder
                    else -> deliveredOrder
                }
                "subscription" -> throw IOException("Membership summary temporarily unavailable")
                else -> error("Unexpected checkout request: $path")
            }
        }
        AppConfiguration.select(AppEnvironment.TEST)
        val api = WechatSubscriptionApi(context, LoginUser("recovery-fixture", null, null, null), transport = transport)
        try {
            api.rememberOrder("saved-example")
            inst.runOnMainSync {
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
                activity.setContent {
                    CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                        LobsterTheme { Surface { Column {
                            WechatCheckout(api, null) { granted.incrementAndGet() }
                        } } }
                    }
                }
            }
            tap(checkoutLabel("订阅套餐", "Subscribe"))
            await(wechatOrderMessage(processingOrder))
            assertNull(find(checkoutLabel("取消订单", "Cancel order")))
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.STARTED }
            returning.set(true)
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
            await(wechatOrderMessage(paidOrder)) // The catalog is still blocked.
            assertNull(find(checkoutLabel("取消订单", "Cancel order")))
            failCatalog.complete(Unit)
            await(wechatOrderMessage(deliveredOrder)) // The catalog has failed. The original order still polls.
            assertTrue(catalogErrors.get() > 0)
            assertTrue(orderReads.get() >= 2)
            assertEquals("saved-example", api.savedOrder())
            assertTrue(granted.get() > 0)
        } finally {
            failCatalog.complete(Unit)
            inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.DESTROYED; activity.finish() }
            api.rememberOrder(null)
            AppConfiguration.select(original)
        }
    }

    @Test fun missingOrderRecoversAfterNetworkReturns() = exerciseStaleOrder(orderExists = false)

    @Test fun savedOrderForAnotherPlanCannotBlockFreshPurchaseEligibility() = exerciseStaleOrder(orderExists = true)

    private fun exerciseStaleOrder(orderExists: Boolean) {
        assumeTrue(BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
        val context = inst.targetContext
        val original = AppConfiguration.environment
        val activity = foregroundUiTestActivity()
        val plan = PurchasePlan("3", "测试会员", "¥9.90", "10", null, null, 1, emptyList())
        val offline = java.util.concurrent.atomic.AtomicBoolean(!orderExists)
        val quotes = AtomicInteger()
        val transport = WechatPaymentTransport { path, body ->
            when (path) {
                "orders/stale-example" -> {
                    if (!orderExists) throw CheckoutError("resource_not_found")
                    JSONObject().put("orderNo", "stale-example").put("planId", "old-plan").put("operation", "purchase")
                        .put("paymentStatus", "pending").put("signStatus", "not_started").put("cancellationStatus", "none")
                        .put("fulfillmentStatus", "not_granted").put("amountFen", 1990)
                }
                "plans" -> {
                    if (offline.get()) throw IOException("offline")
                    JSONObject().put("purchaseEligibility", JSONObject().put("pendingPurchase", JSONObject.NULL))
                        .put("plans", JSONArray().put(JSONObject().put("planId", "3").put("purchasable", true)))
                }
                "quote" -> {
                    assertEquals("3", body!!.getString("planId"))
                    quotes.incrementAndGet()
                    JSONObject().put("planId", "3").put("operation", "purchase").put("paymentChannel", "wechat")
                        .put("billingPeriod", "monthly").put("currency", "CNY").put("paymentScene", "android_app")
                        .put("firstChargeAmountFen", 990).put("renewalAmountFen", 990).put("purchasable", true)
                        .put("quoteId", "fresh").put("termsVersion", "v1").put("termsUrl", "https://example.org/terms")
                        .put("serverTime", "2026-11-19T00:00:00Z").put("expiresAt", "2026-11-19T00:05:00Z")
                }
                else -> error("Recovery must not create or launch a payment: $path")
            }
        }
        AppConfiguration.select(AppEnvironment.TEST)
        val api = WechatSubscriptionApi(context, LoginUser("stale-order-fixture", null, null, null), transport = transport)
        try {
            api.rememberOrder("stale-example")
            inst.runOnMainSync { activity.setContent { LobsterTheme { Column { WechatCheckout(api, plan) {} } } } }
            tap(checkoutLabel("订阅套餐", "Subscribe"))
            if (!orderExists) {
                await(checkoutLabel("订单状态暂未更新，请检查网络后重试。", "Could not update the order. Check your connection and try again."))
                assertEquals("stale-example", api.savedOrder())
                offline.set(false)
                tap(checkoutLabel("查询订单状态", "Check order status"))
            }
            await(checkoutLabel("微信支付 ¥9.9", "WeChat Pay ¥9.9"))
            assertNull(api.savedOrder())
            assertTrue(quotes.get() > 0)
        } finally {
            inst.runOnMainSync { activity.finish() }
            api.rememberOrder(null)
            AppConfiguration.select(original)
        }
    }

    @Test fun checkedConsentSkipsAgreementPrompt() = exerciseCheckout(prechecked = true)

    @Test fun consentAndWechatReturnChoicesUseTheOriginalOrder() = exerciseCheckout(prechecked = false)

    @Test fun productionUsesTheSameCheckoutFlow() =
        exerciseCheckout(prechecked = false, environment = AppEnvironment.PRODUCTION)

    @Test fun replacementUsesTargetQuoteAndSwitchesOrderOnlyAfterConsent() {
        assumeTrue(BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
        val context = inst.targetContext
        val original = AppConfiguration.environment
        val activity = foregroundUiTestActivity()
        val plan = PurchasePlan("4", "进阶版", "¥99", "10", null, null, 1, emptyList())
        val writes = mutableListOf<String>()
        val quotes = AtomicInteger()
        var active = "source"
        fun order() = JSONObject().put("orderNo", active).put("planId", if (active == "source") "10" else "4")
            .put("displayName", if (active == "source") "标准" else "进阶版").put("operation", "upgrade")
            .put("amountFen", if (active == "source") 1 else 9900)
            .put("paymentStatus", if (active == "source") "closed" else "pending")
            .put("signStatus", if (active == "source") "cancel_pending" else "not_started")
            .put("cancellationStatus", if (active == "source") "pending" else "none")
            .put("fulfillmentStatus", "not_granted").put("canPrepareSign", active != "source")
        val transport = WechatPaymentTransport { path, body ->
            when (path) {
                "plans" -> JSONObject().put("plans", JSONArray().put(JSONObject().put("planId", "4")
                    .put("purchasable", false).put("canReplacePendingPurchase", active == "source")))
                    .put("purchaseEligibility", JSONObject().put("pendingPurchase", order()))
                "orders/source", "orders/target" -> order()
                "quote" -> {
                    assertEquals("source", body!!.getString("replaceOrderNo"))
                    assertEquals("4", body.getString("planId"))
                    assertEquals("upgrade", body.getString("operation"))
                    JSONObject(body.toString()).put("paymentScene", "android_app").put("currency", "CNY")
                        .put("firstChargeAmountFen", 9900).put("renewalAmountFen", 9900).put("purchasable", true)
                        .put("quoteId", "replacement-" + quotes.incrementAndGet()).put("termsVersion", "new")
                        .put("termsUrl", "https://example.org/terms").put("serverTime", "2026-11-23T00:00:00Z")
                        .put("expiresAt", "2026-11-23T00:05:00Z")
                }
                "orders" -> {
                    assertTrue(body!!.getBoolean("agreementAccepted"))
                    assertEquals("replacement-" + quotes.get(), body.getString("quoteId"))
                    writes.add(path)
                    if (writes.size == 1) throw CheckoutError("purchase_in_progress")
                    active = "target"
                    order()
                }
                "orders/target/action" -> { writes.add(path); JSONObject().put("actionStatus", "not_required") }
                else -> error("Unexpected endpoint $path")
            }
        }
        val signing = object : WechatSigning {
            override fun checkAvailable(context: Context) = Unit
            override fun launch(context: Context, action: JSONObject, requestStarted: Long) = error("unexpected SDK launch")
        }
        AppConfiguration.select(AppEnvironment.TEST)
        val api = WechatSubscriptionApi(context, LoginUser("replacement-fixture", null, null, null), transport = transport)
        try {
            api.rememberOrder("source")
            inst.runOnMainSync { activity.setContent { LobsterTheme { Column { WechatCheckout(api, plan, signing) {} } } } }
            val subscribe = checkoutLabel("订阅套餐", "Subscribe")
            val pay = checkoutLabel("微信支付 ¥99", "WeChat Pay ¥99")
            tap(subscribe)
            await(pay)
            assertFalse(await(checkoutLabel("我已阅读并同意", "I have read and agree to")).isChecked)
            tap(checkoutLabel("返回", "Back"))
            assertEquals("source", api.savedOrder())
            assertTrue(writes.isEmpty())
            tap(subscribe)
            tap(pay)
            assertTrue(writes.isEmpty())
            tap(checkoutLabel("同意", "Agree"))
            await(checkoutLabel("有一笔购买正在处理", "A purchase is in progress"))
            assertEquals("source", api.savedOrder())
            assertEquals(listOf("orders"), writes)
            tap(checkoutLabel("重新核对", "Check again"))
            tap(pay)
            tap(checkoutLabel("同意", "Agree"))
            await(checkoutLabel("等待微信签约", "Awaiting WeChat signing"))
            assertEquals("target", api.savedOrder())
            assertEquals(listOf("orders", "orders", "orders/target/action"), writes)
        } finally {
            inst.runOnMainSync { activity.finish() }
            api.rememberOrder(null)
            AppConfiguration.select(original)
        }
    }

    private fun exerciseCheckout(prechecked: Boolean, environment: AppEnvironment = AppEnvironment.TEST) {
        assumeTrue(BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
        val context = inst.targetContext
        val original = AppConfiguration.environment
        val oldLanguage = if (L10n.languageTag.startsWith("en")) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE
        val activity = foregroundUiTestActivity()
        val user = LoginUser("checkout-ui-fixture", null, null, null)
        val plan = PurchasePlan("3", "测试会员", "¥9.90", "10", null, null, 1, emptyList())
        val selectedPlan = androidx.compose.runtime.mutableStateOf(plan)
        val previousPageColor = Color(0xff345167)
        var created = 0
        var launched = 0
        val owner = object : LifecycleOwner { override val lifecycle = LifecycleRegistry(this) }
        val paid = java.util.concurrent.atomic.AtomicBoolean(false)
        val reads = AtomicInteger()
        val readGate = java.util.concurrent.atomic.AtomicReference<CompletableDeferred<Unit>?>(null)
        val nextAction = java.util.concurrent.atomic.AtomicReference("ready")
        val canPrepareSign = java.util.concurrent.atomic.AtomicBoolean(true)
        val failOrderRead = java.util.concurrent.atomic.AtomicBoolean(false)
        val createGate = CompletableDeferred<Unit>()
        var refreshed = 0
        val cancellation = java.util.concurrent.atomic.AtomicReference("none")
        fun order() = JSONObject().put("orderNo", "UI-test").put("operation", "purchase")
            .put("amountFen", 990).put("displayName", "测试会员").put("planId", "3")
            .put("paymentStatus", if (cancellation.get() == "confirmed") "closed" else if (paid.get()) "succeeded" else "pending")
            .put("fulfillmentStatus", if (paid.get()) "granted" else "not_granted")
            .put("signStatus", if (paid.get()) "signed" else "not_started").put("cancellationStatus", cancellation.get())
            .put("nextPollAfterMs", if (cancellation.get() == "pending") 2000 else JSONObject.NULL)
            .put("canPrepareSign", canPrepareSign.get() && !paid.get() && cancellation.get() == "none")
            .put("canCancelPurchase", !paid.get())
        val transport = WechatPaymentTransport { path, body ->
            if (path == "plans" && prechecked && created > 0 && cancellation.get() != "confirmed") throw IOException("catalog unavailable")
            when (path) {
                "plans" -> JSONObject().put("plans", JSONArray(listOf("3", "4").map {
                    JSONObject().put("planId", it).put("purchasable", created == 0 || cancellation.get() == "confirmed")
                }))
                    .put("purchaseEligibility", JSONObject().apply { if (created > 0 && !paid.get() && cancellation.get() != "confirmed")
                        put("pendingPurchase", JSONObject().put("orderNo", "UI-test").put("canPrepareSign", canPrepareSign.get())) })
                "quote" -> JSONObject().put("planId", body!!.getString("planId")).put("purchasable", true).put("quoteId", "test-quote")
                    .put("operation", "purchase").put("paymentChannel", "wechat").put("billingPeriod", "monthly").put("currency", "CNY")
                    .put("paymentScene", "android_app").put("firstChargeAmountFen", if (body.getString("planId") == "3") 990 else 1990).put("renewalAmountFen", 1990)
                    .put("serverTime", "2026-11-19T00:00:00Z").put("expiresAt", "2026-11-19T00:05:00Z")
                    .put("termsVersion", "test-v1").put("termsUrl", "https://example.org/terms")
                "orders" -> { assertTrue(body!!.getBoolean("agreementAccepted")); createGate.await(); created++; order() }
                "orders/UI-test/action" -> {
                    val status = nextAction.getAndSet("ready")
                    if (status != "ready") readGate.set(CompletableDeferred())
                    if (status == "offline") throw IOException("Signing response lost")
                    JSONObject().put("actionStatus", status)
                }
                "orders/UI-test" -> {
                    reads.incrementAndGet()
                    if (failOrderRead.get()) throw IOException("offline")
                    readGate.get()?.await()
                    order()
                }
                else -> error("Unexpected fixture route: $path")
            }
        }
        val signing = object : WechatSigning {
            override fun checkAvailable(context: Context) = Unit
            override fun launch(context: Context, action: JSONObject, requestStarted: Long) {
                launched++
            }
        }
        AppConfiguration.select(environment)
        val api = WechatSubscriptionApi(context, user, transport = transport)
        try {
            api.rememberOrder(null)
            inst.runOnMainSync {
                L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
                owner.lifecycle.currentState = Lifecycle.State.RESUMED
                activity.setContent { CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                    LobsterTheme { Surface { Column(Modifier.fillMaxSize().background(previousPageColor)) {
                        WechatCheckout(api, selectedPlan.value, signing) { refreshed++ }
                    } } }
                } }
            }
            fun returnFromWechat() {
                inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.STARTED }
                inst.runOnMainSync { owner.lifecycle.currentState = Lifecycle.State.RESUMED }
            }
            await("订阅套餐")
            assertNull(find("刷新"))
            assertNull(find("续费管理"))
            assertFalse(await("我已阅读并同意").isChecked)
            tap("我已阅读并同意")
            tap("订阅套餐")
            await("¥19.9")
            if (prechecked) {
                swipeFromLeft(cancel = true) {
                    awaitFrame("The drag must expose the plan list and keep the checkout visible") { frame ->
                        val y = frame.height / 2
                        frame.getPixel(frame.width / 5, y) == previousPageColor.toArgb() &&
                            frame.getPixel(frame.width * 4 / 5, y) != previousPageColor.toArgb()
                    }
                }
                await("订单信息")
                awaitFrame("Cancelling must restore the checkout to its original position") { frame ->
                    frame.getPixel(frame.width / 40, frame.height / 2) != previousPageColor.toArgb()
                }
                swipeFromLeft(dx = 0.02f)
                await("订单信息")
                swipeFromLeft(dx = 0.03f, dy = -0.2f)
                await("订单信息")
                swipeFromLeft()
                await("订阅套餐")
                assertEquals(0, created)
                assertEquals(0, launched)
                tap("订阅套餐")
                await("¥19.9")
            }
            val linkRow = await("我已阅读并同意 服务协议、隐私政策、订阅服务条款、自动续费规则")
            assertTrue(linkRow.getChild(1).performAction(AccessibilityNodeInfo.ACTION_CLICK))
            await("隐私政策")
            if (prechecked) swipeFromLeft() else tap("返回")
            await("微信支付 ¥9.9")
            assertTrue(await("我已阅读并同意").isChecked)
            if (prechecked) {
                tap("微信支付 ¥9.9")
            } else {
                tap("我已阅读并同意")
                tap("微信支付 ¥9.9")
                await("同意授权协议")
                val promptLinks = await("我已阅读并同意 服务协议、隐私政策、订阅服务条款、自动续费规则")
                inst.uiAutomation.waitForIdle(250, 3000)
                val promptFrame = requireNotNull(inst.uiAutomation.takeScreenshot())
                try {
                    assertTrue(promptLinks.getChild(2).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    await("订阅服务条款")
                    swipeFromLeft {
                        awaitFrame("Agreement swipe must reveal the original consent dialog") { frame ->
                            var matches = 0
                            var samples = 0
                            for (y in frame.height / 3 until frame.height * 2 / 3 step 8) {
                                for (x in frame.width / 8 until frame.width / 3 step 8) {
                                    samples++
                                    if (frame.getPixel(x, y) == promptFrame.getPixel(x, y)) matches++
                                }
                            }
                            matches >= samples * 0.95
                        }
                    }
                } finally { promptFrame.recycle() }
                await("同意授权协议")
                tap("取消")
                assertFalse(await("我已阅读并同意").isChecked)
                assertEquals(0, created)
                assertEquals(0, launched)
                tap("微信支付 ¥9.9")
                tap("同意")
            }
            await("处理中")
            if (prechecked) {
                swipeFromLeft()
                await("处理中")
            }
            createGate.complete(Unit)
            await("等待微信签约")
            assertEquals(1, launched)
            assertEquals(1, created)
            assertTrue(await("我已阅读并同意").isChecked)
            returnFromWechat()
            await("是否已完成支付？")
            tap("未支付")
            assertEquals(0, refreshed)
            assertEquals("UI-test", api.savedOrder())
            if (prechecked) {
                tap("返回")
                await("订阅套餐")
                assertNull(find("取消订单"))
                tap("订阅套餐")
                await("每月自动续费")
                await("¥19.9")
                for ((response, hint) in listOf(
                    "processing" to "正在查询订单状态…",
                    "not_required" to "正在查询订单状态…",
                    "offline" to "未收到签约结果，正在查询订单。",
                )) {
                    nextAction.set(response)
                    tap("微信支付 ¥9.9")
                    await(hint)
                    assertNull(find("微信支付 ¥9.9"))
                    readGate.getAndSet(null)!!.complete(Unit)
                    await("微信支付 ¥9.9")
                    assertEquals(1, launched)
                }
            }
            tap("微信支付 ¥9.9")
            inst.waitForIdleSync()
            assertEquals(2, launched)
            assertEquals(1, created)
            returnFromWechat()
            await("是否已完成支付？")
            if (prechecked) {
                tap("未支付")
                await("微信支付 ¥9.9")
                assertNull(find("取消订单"))
                tap("返回")
                await("订阅套餐")
                inst.runOnMainSync { selectedPlan.value = plan.copy(id = "4", name = "进阶版", displayPrice = "¥19.9") }
                tap("订阅套餐")
                await("暂时无法订阅进阶版")
                assertNull(find("微信支付 ¥9.9"))
                tap("返回")
                await("订阅套餐")
                // The server reports cancellation in progress for the original order.
                cancellation.set("pending")
                tap("订阅套餐")
                await("暂时无法订阅进阶版")
                tap("查看原订单")
                await("订单取消中，可先返回。关闭后即可重新订阅。")
                assertNull(find("取消订单"))
                val queryGate = CompletableDeferred<Unit>()
                readGate.set(queryGate)
                val readsBeforeQuery = reads.get()
                tap("查询订单状态")
                await("正在查询订单状态…")
                assertNull(find("查询订单状态"))
                readGate.set(null)
                queryGate.complete(Unit)
                await("订单取消中，可先返回。关闭后即可重新订阅。\n查询时间 ", prefix = true)
                assertTrue(reads.get() > readsBeforeQuery)
                assertEquals(1, created)
                assertEquals(2, launched)
                cancellation.set("confirmed")
                await("订阅套餐")
                assertNull(api.savedOrder())
                assertFalse(await("我已阅读并同意").isChecked)
                tap("我已阅读并同意")
                tap("订阅套餐")
                await("微信支付 ¥19.9")
                assertEquals(1, created)
                return
            }
            val before = reads.get()
            failOrderRead.set(true)
            tap("已支付")
            await("订单状态暂未更新，请检查网络后重试。")
            assertNull(find("微信支付 ¥9.9"))
            failOrderRead.set(false)
            await("微信支付 ¥9.9")
            assertNull(find("我确认未支付"))
            canPrepareSign.set(false)
            tap("返回")
            await("订阅套餐")
            tap("订阅套餐")
            await("查询订单状态")
            assertNull(find("微信支付 ¥9.9"))
            canPrepareSign.set(true)
            tap("查询订单状态")
            await("微信支付 ¥9.9")
            assertEquals(2, launched)
            assertTrue(reads.get() > before)
            assertEquals(0, refreshed)
            paid.set(true)
            returnFromWechat()
            await("会员权益已到账")
            assertNull(find("是否已完成支付？"))
            assertEquals(1, created)
            assertTrue(refreshed >= 1)
        } finally {
            inst.runOnMainSync { activity.finish(); L10n.configure(oldLanguage) }
            api.rememberOrder(null)
            AppConfiguration.select(original)
        }
    }
}
