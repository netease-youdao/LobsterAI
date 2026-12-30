package com.youdao.lobsterai

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException

@RunWith(AndroidJUnit4::class)
class WechatCheckoutContractTest {
    @Test fun upgradeBreakdownIncludesOnlyTheWaivedPortionOfUsedBonus() {
        val credits = JSONObject().put("base", "70000").put("bonus", "14000")
        val settlement = JSONObject().put("baseCreditsUsed", "600").put("bonusCreditsUsed", "142.380092")
            .put("waivedBonusCredits", "100").put("carriedCredits", "642.380092").put("availableCredits", "83357.619908")
        val quote = requireNotNull(WechatUpgradeCredits.read(settlement, credits))
        assertEquals("84000", quote.plan.toPlainString())
        assertEquals("742.380092", quote.used.toPlainString())
        assertEquals("100", quote.waived.toPlainString())
        assertEquals("83357.619908", quote.available.toPlainString())
        val restored = requireNotNull(WechatUpgradeCredits.read(settlement, null))
        assertEquals(0, restored.plan.compareTo(quote.plan))
        assertNull(WechatUpgradeCredits.read(settlement.put("waivedBonusCredits", "150"), credits))
    }

    @Test fun upgradeBreakdownDoesNotInventMissingAmountsOrInferPlanFromCappedZero() {
        val credits = JSONObject().put("base", "5000").put("bonus", "0")
        val settlement = JSONObject().put("baseCreditsUsed", "6000").put("bonusCreditsUsed", "0")
            .put("waivedBonusCredits", "0").put("carriedCredits", "6000").put("availableCredits", "0")
        assertNotNull(WechatUpgradeCredits.read(settlement, credits))
        assertNull(WechatUpgradeCredits.read(settlement, null))
        assertNull(WechatUpgradeCredits.read(settlement.put("availableCredits", "1"), credits))
        settlement.remove("bonusCreditsUsed")
        assertNull(WechatUpgradeCredits.read(settlement, null))
    }

    @Test fun recoversOriginalOrderAndKeepsAgreementCancellationSeparate() = runBlocking {
        assumeTrue(BuildConfig.WECHAT_TEST_APP_ID.isNotBlank())
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val original = AppConfiguration.environment
        AppConfiguration.select(AppEnvironment.TEST)
        val account = LoginUser("checkout-fixture", null, null, null)
        val calls = mutableListOf<Pair<String, JSONObject?>>()
        val quote = JSONObject().put("quoteId", "quote-example").put("termsVersion", "v1")
            .put("renewalAmountFen", 1990).put("termsUrl", "https://example.org/terms")
        val order = JSONObject().put("orderNo", "test-order").put("signStatus", "not_started")
        val transport = WechatPaymentTransport { path, body ->
            calls.add(path to body)
            when (path) {
                "quote" -> quote
                "orders" -> {
                    if (calls.count { it.first == path } == 1) throw IOException("Lost response")
                    order
                }
                "orders/test-order" -> order
                "orders/test-order/cancel" -> order
                "orders/test-order/action" -> when (calls.count { it.first == path }) {
                    1 -> throw IOException("Signing response lost")
                    2 -> throw CheckoutError("presign_rejected")
                    else -> JSONObject().put("actionStatus", "processing")
                }
                "cancel" -> JSONObject().put("item", JSONObject().put("cancellationStatus", "pending"))
                else -> error("Unexpected fixture route")
            }
        }
        fun client() = WechatSubscriptionApi(context, account, transport = transport)
        val first = client()
        try {
            for (operation in listOf("purchase", "upgrade")) {
                first.quote("3", operation)
                assertEquals(operation, calls.last().second!!.getString("operation"))
            }
            assertTrue(runCatching { first.create(quote, agreementAccepted = false) }.exceptionOrNull() is IllegalArgumentException)
            assertTrue(calls.none { it.first == "orders" })
            assertTrue(runCatching { first.create(quote, agreementAccepted = true) }.exceptionOrNull() is IOException)
            val retry = client()
            retry.create(quote, agreementAccepted = true)
            val bodies = calls.filter { it.first == "orders" }.map { it.second!! }
            assertEquals(bodies[0].getString("requestId"), bodies[1].getString("requestId"))
            assertTrue(bodies[1].getBoolean("agreementAccepted"))
            assertEquals("test-order", client().savedOrder())
            assertEquals(1990L, client().acceptedTerms("test-order")!!.getLong("renewalAmountFen"))
            assertEquals("v1", client().acceptedTerms("test-order")!!.getString("termsVersion"))
            assertNull(client().acceptedTerms("another-order"))
            assertEquals("test-order", retry.order("test-order").getString("orderNo"))
            assertTrue(runCatching { retry.action("test-order") }.exceptionOrNull() is IOException)
            val firstSigningId = calls.last().second!!.getString("requestId")
            assertEquals("presign_rejected", (runCatching { retry.action("test-order") }.exceptionOrNull() as CheckoutError).reason)
            assertEquals(firstSigningId, calls.last().second!!.getString("requestId"))
            assertEquals("processing", retry.action("test-order").getString("actionStatus"))
            assertNotEquals(firstSigningId, calls.last().second!!.getString("requestId"))
            assertNotEquals(bodies[1].getString("requestId"), calls.last().second!!.getString("requestId"))
            retry.cancelPurchase("test-order")
            assertEquals("orders/test-order/cancel", calls.last().first)
            assertFalse(calls.last().second!!.has("managementId"))
            retry.cancelRenewal("agreement-fixture")
            assertEquals("agreement-fixture", calls.last().second!!.getString("managementId"))
            retry.rememberOrder("another-order")
            assertNull(client().acceptedTerms("another-order"))
        } finally {
            first.rememberOrder(null)
            AppConfiguration.select(original)
        }
    }

    @Test fun upgradeCancellationRequiresTheSameBlockedPlanAndNoPendingPurchase() {
        val plan = JSONObject().put("planId", "3").put("monthlyAmountFen", 6900).put("currency", "CNY")
            .put("billingPeriod", "monthly").put("paymentChannel", "wechat").put("upgradeCancellationId", "contract")
        fun catalog() = WechatPlanCatalog(listOf(plan), null)
        for (reason in listOf("upgrade_template_conflict", "upgrade_renewal_scheduled")) {
            plan.put("upgradeUnavailableReason", reason)
            assertEquals("contract", catalog().upgradeCancellationId("3"))
            assertNull(catalog().upgradeCancellationId("4"))
            assertNull(WechatPlanCatalog(listOf(plan), JSONObject()).upgradeCancellationId("3"))
        }
        plan.put("upgradeUnavailableReason", "cancellation_pending")
        assertNull(catalog().upgradeCancellationId("3"))
        plan.put("trialUpgradeable", true).put("trialUpgradeSamePlan", true)
        assertTrue(catalog().prices.getValue("3").trialUpgradeSamePlan)
        assertNull(catalog().upgradeCancellationId("3"))
    }

    @Test fun pennyTrialRenewsAtTheAccountMonthlyPriceFromTheFirstPayment() {
        val data = JSONObject().put("operation", "trial").put("trialDays", 7).put("currency", "CNY")
            .put("campaignCode", "standard-week").put("firstRenewalDate", "2026-12-22")
            .put("firstChargeAmountFen", 1).put("firstRenewalAmountFen", 6900).put("renewalAmountFen", 6900)
            .put("credits", JSONObject().put("base", "1000").put("bonus", "0"))
        assertTrue(verifiedTrial(data, "firstChargeAmountFen"))
        assertFalse(verifiedTrial(data.put("firstRenewalAmountFen", 3450), "firstChargeAmountFen"))
        assertTrue(verifiedTrial(data.put("firstRenewalAmountFen", 4800).put("renewalAmountFen", 4800), "firstChargeAmountFen"))
        assertFalse(verifiedTrial(data.put("firstChargeAmountFen", 4800), "firstChargeAmountFen"))
    }

    @Test fun newTrialUpgradeUsesMonthlyPriceAndOnlyExistingOrdersMayKeepTheirOldDiscount() {
        val data = JSONObject().put("operation", "trial_upgrade").put("planId", "3")
            .put("currency", "CNY").put("paymentScene", "android_app").put("paymentChannel", "wechat")
            .put("billingPeriod", "monthly").put("firstChargeAmountFen", 3450).put("renewalAmountFen", 4800)
            .put("trialEndsAt", "2026-12-22T15:59:59Z").put("cancelBeforeSign", true)
            .put("credits", JSONObject().put("base", "6000").put("bonus", "500"))
        assertFalse(verifiedTrialUpgrade(data, "firstChargeAmountFen"))
        assertTrue(verifiedTrialUpgrade(data.put("amountFen", 3450), "amountFen"))
        data.put("firstChargeAmountFen", 4800).put("amountFen", 4800)
        assertTrue(verifiedTrialUpgrade(data, "firstChargeAmountFen"))
        val accepted = JSONObject(data.toString())
        data.put("awaitingTrialCancellation", false)
        assertTrue(trialUpgradeOrderMatches(data, accepted))
        assertTrue(trialUpgradeOrderMatches(data, null))
        assertFalse(trialUpgradeOrderMatches(data.put("cancelBeforeSign", false), accepted))
        data.put("cancelBeforeSign", true)
        assertFalse(trialUpgradeOrderMatches(data.put("renewalAmountFen", 6900), accepted))
        data.put("renewalAmountFen", 4800)
        assertFalse(verifiedTrialUpgrade(data.put("amountFen", 4900), "amountFen"))
        assertFalse(verifiedTrialUpgrade(data.put("upgradeSettlement", JSONObject()), "firstChargeAmountFen"))
        data.remove("upgradeSettlement")
        data.remove("cancelBeforeSign")
        assertFalse(verifiedTrialUpgrade(data, "firstChargeAmountFen"))
        assertFalse(verifiedTrialUpgrade(data.put("cancelBeforeSign", false).put("operation", "trial"), "firstChargeAmountFen"))
    }

    @Test fun signingActionRequiresOurAppFreshDeadlineAndExplicitReady() {
        val start = SystemClock.elapsedRealtime()
        val args = JSONObject().put("appId", BuildConfig.WECHAT_TEST_APP_ID).put("type", "wechat_app_sign")
            .put("userName", "gh_fixture").put("path", "pages/sign?test=fixture").put("miniProgramType", 0)
            .put("firstLaunchBefore", "2026-11-19T00:01:30Z")
        val data = JSONObject().put("actionStatus", "ready").put("serverTime", "2026-11-19T00:00:00Z").put("paymentAction", args)
        assertEquals("pages/sign?test=fixture", WechatOpenSdk.signingRequest(data, start).path)
        assertTrue(runCatching { WechatOpenSdk.signingRequest(data, start - 90_000) }.isFailure)
        assertTrue(runCatching { WechatOpenSdk.signingRequest(data.put("actionStatus", "processing"), start) }.isFailure)
        data.put("actionStatus", "ready")
        args.put("appId", "different-app")
        assertTrue(runCatching { WechatOpenSdk.signingRequest(data, start) }.isFailure)
    }

    @Test fun paymentReceiptAndWechatReturnCannotGrantMembership() {
        val state = JSONObject().put("signStatus", "signed").put("paymentStatus", "succeeded").put("fulfillmentStatus", "granted")
        val delivered = wechatOrderMessage(state)
        assertNotEquals(delivered, wechatOrderMessage(state.put("fulfillmentStatus", "not_granted")))
        assertNotEquals(delivered, wechatOrderMessage(state.put("paymentStatus", "processing")))
        assertNotEquals(delivered, wechatOrderMessage(state.put("fulfillmentStatus", "needs_support")))
    }

    @Test fun checkoutTraceIncludesReconciliationFieldsAndOmitsLaunchCredentials() {
        val response = JSONObject().put("orderNo", "T-42").put("cancellationReason", "needs_support")
            .put("supportReference", "APP-42").put("canPrepareSign", false)
            .put("actionStatus", "ready").put("paymentAction", JSONObject().put("path", "private-launch-path"))
            .put("message", "private message")
        val summary = WechatCheckoutLog.summary("orders/T-42/action", response)
        assertTrue(summary.contains("orderNo=T-42"))
        assertTrue(summary.contains("cancellationReason=needs_support"))
        assertTrue(summary.contains("canPrepareSign=false"))
        assertFalse(summary.contains("private"))
        assertEquals("-", WechatCheckoutLog.safe("two\nlines"))
    }

    @Test fun checkoutAmountsRequireWholeNonNegativeFen() {
        val data = JSONObject()
        assertNull(data.amountFen("amountFen"))
        for (invalid in listOf(JSONObject.NULL, "invalid", -1, 69.5, "9223372036854775808")) {
            assertNull(data.put("amountFen", invalid).amountFen("amountFen"))
        }
        assertEquals(0L, data.put("amountFen", 0).amountFen("amountFen"))
        assertEquals(6900L, data.put("amountFen", "6900").amountFen("amountFen"))
    }
}
