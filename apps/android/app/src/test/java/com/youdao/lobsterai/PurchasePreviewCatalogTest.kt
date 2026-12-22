package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PurchasePreviewCatalogTest {
    @Test fun accountAndUsageRequireAnEligiblePennyTrialAndShareTheMenuSwitch() {
        val data = JSONObject().put("campaignCode", "standard-week").put("planId", 8)
            .put("active", true).put("eligible", true).put("clientMenuEntryVisible", true)
            .put("trialDays", 7).put("credits", 1000).put("price", "0.01")
            .put("firstRenewalPrice", "69.00").put("renewalPrice", 69)
        val offer = requireNotNull(TrialOffer.read(data))
        assertEquals("69", offer.monthly)
        assertTrue(offer.visibleInAccount(ProfileSubscription("free", null, null)))
        assertFalse(offer.visibleInAccount(ProfileSubscription("active", "标准版", "Standard")))
        assertFalse(offer.copy(available = false).visibleInAccount(null))
        assertFalse(requireNotNull(TrialOffer.read(data.put("clientMenuEntryVisible", false))).visibleInAccount(null))
        data.put("clientMenuEntryVisible", true)
        for ((field, value) in mapOf("eligible" to false, "active" to false, "price" to "0.10",
            "trialDays" to 3, "credits" to 500, "planId" to 0, "renewalPrice" to 0,
            "firstRenewalPrice" to 34.50, "firstRenewalDiscountEnabled" to true)) {
            assertNull(field, TrialOffer.read(JSONObject(data.toString()).put(field, value)))
        }
        data.put("firstRenewalPrice", 48).put("renewalPrice", 48).put("employeeDiscount",
            JSONObject().put("subscriptionRate", "0.70").put("originalMonthlyAmountFen", 6900).put("monthlyAmountFen", 4800))
        val staff = requireNotNull(TrialOffer.read(data))
        assertEquals("48", staff.monthly)
        assertEquals(6900L, staff.discount?.originalFen)
    }

    @Test fun employeeMonthlyPriceUsesAccountAmountOnceAndPreservesCredits() {
        val plan = PurchasePlan("1", "标准版", "¥69", "5000", null, null, 1, emptyList(),
            monthlyPrice = 69.toBigDecimal(), monthlyCredits = 5000.toBigDecimal())
        val data = JSONObject().put("employeeDiscount", JSONObject().put("subscriptionRate", "0.70")
            .put("originalMonthlyAmountFen", 6900).put("monthlyAmountFen", 4800))
        val price = SubscriptionPrice(4800, EmployeeSubscriptionDiscount.read(data, 4800))
        val displayed = price.applyTo(plan)
        assertEquals("¥48", displayed.displayPrice)
        assertEquals(6900L, displayed.checkoutPrice?.discount?.originalFen)
        assertEquals(displayed, price.applyTo(displayed))
        assertEquals(plan.monthlyCredits, displayed.monthlyCredits)
        assertNull(EmployeeSubscriptionDiscount.read(JSONObject(), 4800))
        assertNull(EmployeeSubscriptionDiscount.read(data, 1))
        assertNull(EmployeeSubscriptionDiscount.read(data, 3450))
    }

    @Test fun employeeRateMustMatchTheMonthlyChargeForEveryTier() {
        for ((original, monthly) in listOf(6900L to 4800L, 9900L to 6900L, 19900L to 13900L, 69900L to 48900L)) {
            val terms = JSONObject().put("subscriptionRate", "0.70")
                .put("originalMonthlyAmountFen", original).put("monthlyAmountFen", monthly)
            val response = JSONObject().put("employeeDiscount", terms)
            assertNotNull(EmployeeSubscriptionDiscount.read(response, monthly))
            terms.put("subscriptionRate", "0.50")
            assertNull(EmployeeSubscriptionDiscount.read(response, monthly))
        }
    }

    @Test fun agreementRemainsHttps() {
        assertTrue(HttpPurchasePlanCatalog.agreementUrl.startsWith("https://"))
    }

    @Test fun parsesServerDrivenMonthlyPresentationWithCampaignAndCheckIn() {
        val presentation = JSONObject()
            .put("version", 1)
            .put("locale", "zh-CN")
            .put("title", "进阶版")
            .put("sortOrder", 2)
            .put("recommended", true)
            .put("recommendationText", "稳定使用推荐")
            .put("bonusBadgeText", "新年首月加赠25%")
            .put("subscriptionText", "自动续订，可随时取消")
            .put("credits", JSONObject()
                .put("mainText", "10,000积分每月")
                .put("bonusText", "新年首月加赠 2,500 积分，2027-01-10 00:00 前有效")
                .put("validityText", "当前订阅周期内有效"))
            .put("benefits", JSONArray()
                .put(JSONObject().put("code", "member_model_discount").put("text", "会员模型 8 折").put("tooltip", "折扣说明"))
                .put(JSONObject().put("code", "daily_check_in").put("text", "每日在客户端签到可领 100 积分，签到 30 天共 3,000 积分"))
                .put(JSONObject().put("code", "holiday_priority").put("text", "新年专属算力通道").put("tooltip", "活动期间生效")))
            .put("nextChangeAtEpochMs", 1799510400000L)

        val item = JSONObject()
            .put("id", "3")
            .put("name", "advanced")
            .put("displayName", "进阶")
            .put("displayNameEn", "Advanced")
            .put("monthlyPrice", "99")
            .put("monthlyCredits", "10000")
            .put("bonusCredits", "1000")
            .put("status", 1)
            .put("sortOrder", 2)
            .put("features", "{}")
            .put("monthlyPresentation", presentation)

        val plans = HttpPurchasePlanCatalog.parse(JSONArray().put(item), "zh-CN")
        assertEquals(1, plans.size)
        val plan = plans.first()
        assertTrue(plan.hasMonthlyPresentation)
        assertNotNull(plan.monthlyPresentation)
        assertEquals("进阶版", plan.name)
        assertEquals("稳定使用推荐", plan.tag)
        assertEquals("新年首月加赠25%", plan.bonusBadge)
        assertEquals("每月自动续订，可随时取消", plan.monthlyPresentation!!.subscriptionText)
        assertEquals("10,000积分每月", plan.monthlyPresentation!!.mainCreditsText)
        assertEquals("新年首月加赠 2,500 积分，2027-01-10 00:00 前有效", plan.monthlyPresentation!!.bonusCreditsText)
        assertEquals("有效期1个月", plan.monthlyPresentation!!.compactValidityText)
        assertEquals("签到得3,000积分每月", plan.monthlyPresentation!!.checkInText)
        assertEquals(listOf("member_model_discount", "holiday_priority"), plan.benefits.map { it.code })
        assertEquals(1799510400000L, plan.monthlyPresentation!!.nextChangeAtEpochMs)
    }

    @Test fun explicitNullOrMismatchedPresentationOmitsUnverifiedOffersWithoutDroppingPlan() {
        val nullItem = JSONObject()
            .put("id", "8")
            .put("name", "standard_v2")
            .put("displayName", "标准")
            .put("monthlyPrice", "69")
            .put("monthlyCredits", "7000")
            .put("bonusCredits", "700")
            .put("status", 1)
            .put("features", "{}")
            .put("monthlyPresentation", JSONObject.NULL)

        val plans = HttpPurchasePlanCatalog.parse(JSONArray().put(nullItem), "zh-CN")
        assertEquals(1, plans.size)
        val plan = plans.first()
        assertTrue(plan.hasMonthlyPresentation)
        assertNull(plan.monthlyPresentation)
        assertNull(plan.bonusBadge)
        assertTrue(plan.benefits.isEmpty())
        assertEquals("标准", plan.name)

        // Locale mismatch also fails closed.
        val enPresentation = JSONObject()
            .put("version", 1)
            .put("locale", "en")
            .put("title", "Standard")
            .put("subscriptionText", "Renews automatically.")
            .put("credits", JSONObject().put("mainText", "7,000 credits").put("validityText", "Current period"))
            .put("benefits", JSONArray())
        val mismatchItem = JSONObject(nullItem.toString()).put("monthlyPresentation", enPresentation)
        val mismatchPlans = HttpPurchasePlanCatalog.parse(JSONArray().put(mismatchItem), "zh-CN")
        assertTrue(mismatchPlans.first().hasMonthlyPresentation)
        assertNull(mismatchPlans.first().monthlyPresentation)
    }

    @Test fun legacyServerWithoutMonthlyPresentationKeyFallsBackToLegacyBenefits() {
        val legacyItem = JSONObject()
            .put("id", "8")
            .put("name", "standard_v2")
            .put("displayName", "标准")
            .put("monthlyPrice", "69")
            .put("monthlyCredits", "7000")
            .put("bonusCredits", "700")
            .put("status", 1)
            .put("features", "{}")

        val plans = HttpPurchasePlanCatalog.parse(JSONArray().put(legacyItem), "zh-CN")
        assertEquals(1, plans.size)
        val plan = plans.first()
        assertFalse(plan.hasMonthlyPresentation)
        assertNull(plan.monthlyPresentation)
        assertEquals("700", plan.bonus)
        assertEquals("加赠10%", plan.bonusBadge)
        assertTrue(plan.benefits.any { it.code == "file_sharing" })
    }
}
