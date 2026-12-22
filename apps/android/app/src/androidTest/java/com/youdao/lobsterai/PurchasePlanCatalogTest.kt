package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PurchasePlanCatalogTest {
    private fun plan(id: String, order: Int = 0) = JSONObject().put("id", id).put("name", "internal")
        .put("displayName", "服务端套餐$id").put("displayNameEn", "Server plan $id")
        .put("monthlyPrice", "12.35").put("monthlyCredits", "9876.5").put("bonusCredits", "321")
        .put("tag", "服务端标签").put("tagEn", "Server tag").put("status", 1).put("sortOrder", order)
        .put("features", """{"allModels":true,"unknownFeature":true}""")

    @Test fun readsServerValuesAndUsesStableSortWithoutInventingQuotas() {
        val result = HttpPurchasePlanCatalog.parse(JSONArray().put(plan("c", 2)).put(plan("b", 1)).put(plan("a", 1)), "en")
        assertEquals(listOf("b", "a", "c"), result.map { it.id })
        assertEquals("Server plan b", result[0].name)
        assertTrue(result[0].displayPrice.contains("12.35"))
        assertEquals("9,876.5", result[0].points)
        assertEquals("321", result[0].bonus)
        assertEquals("+3.25% bonus", result[0].bonusBadge)
        assertEquals("Server tag", result[0].tag)
        assertEquals(listOf("model_access", "media_generation", "voice_input"), result[0].benefits.map { it.code })
    }

    @Test fun standardV2ReplacesOnlyTheLegacyStandardPlanWhenAvailable() {
        val legacy = plan("2").put("name", "standard").put("monthlyPrice", 49)
        val replacement = plan("10").put("name", "standard_v2").put("monthlyPrice", 69)
        val other = plan("3").put("name", "advanced").put("monthlyPrice", 49)
        fun visible(vararg rows: JSONObject) =
            purchasePlanTiers(HttpPurchasePlanCatalog.parse(JSONArray(rows.toList()), "zh-CN")).map { it.options.first().id }
        val catalog = HttpPurchasePlanCatalog.parse(JSONArray().put(legacy).put(replacement), "zh-CN")
        val trial = catalog.map { if (it.id == "2") SubscriptionPrice(4900, null, trialUpgradeSamePlan = true).applyTo(it) else it }
        assertEquals(listOf("2", "10"), purchasePlanTiers(trial).map { it.options.first().id })
        assertEquals(listOf("10", "3"), visible(legacy, replacement, other))
        assertEquals(listOf("10", "3"), visible(replacement, legacy, other))
        assertEquals(listOf("2", "3"), visible(legacy, other))
        assertEquals(listOf("2", "3"), visible(legacy, replacement.put("status", 0), other))
    }
    @Test fun portalGroupsCreditOptionsAndRetainsTheSelectedCheckoutId() {
        val rows = JSONArray()
        fun add(id: Int, code: String, price: Int) {
            rows.put(plan(id.toString()).put("name", code).put("monthlyPrice", price))
        }
        add(2, "standard", 49)
        add(10, "standard_v2", 69)
        add(3, "advanced", 99)
        add(11, "professional_b", 399)
        add(4, "professional", 199)
        add(12, "excellent_c", 999)
        add(8, "excellent", 699)
        val tiers = purchasePlanTiers(HttpPurchasePlanCatalog.parse(rows, "en"))
        assertEquals(listOf("standard_v2", "advanced", "professional", "excellent"), tiers.map { it.key })
        assertEquals(listOf(listOf("10"), listOf("3"), listOf("4", "11"), listOf("8", "12")),
            tiers.map { tier -> tier.options.map { it.id } })
        val professional = tiers[2]
        assertEquals("4", professional.selected(null, null).id)
        assertEquals("11", professional.selected(null, "11").id)
        assertEquals("4", professional.selected("4", "11").id)
        assertEquals("4", professional.selected("removed", "12").id)
        for (tier in tiers.takeLast(2)) assertEquals(tier.options.first().benefits, tier.options.last().benefits)
    }

    @Test fun localizesAndFallsBackToServerChineseName() {
        assertEquals("服务端套餐a", HttpPurchasePlanCatalog.parse(JSONArray().put(plan("a")), "zh-Hans")[0].name)
        val item = plan("a").put("displayNameEn", JSONObject.NULL).put("bonusCredits", JSONObject.NULL)
            .put("features", "malformed")
        val result = HttpPurchasePlanCatalog.parse(JSONArray().put(item), "en")[0]
        assertEquals("服务端套餐a", result.name)
        assertNull(result.bonus)
        assertNull(result.bonusBadge)
        assertTrue(result.benefits.isEmpty())
    }
    @Test fun portalQuotasAndMonthlyCreditsFollowThePlanCode() {
        val codes = listOf("standard_v2", "advanced", "professional", "excellent", "elite")
        val rows = JSONArray()
        codes.forEachIndexed { index, code -> rows.put(plan(index.toString()).put("name", code)) }
        rows.getJSONObject(2).put("firstMonthBonusCredits", 1234)
        val plans = HttpPurchasePlanCatalog.parse(rows, "en")
        assertEquals(listOf(100, 200, 500, 1000, 1000).map { "$it file shares (valid while subscribed)" },
            plans.map { it.benefits[3].text })
        assertEquals(listOf(5, 15, 40, 100, 100).map { "$it website deployments (valid while subscribed)" },
            plans.map { it.benefits[4].text })
        assertEquals("1,234", plans[2].bonus)
        assertTrue(plans[2].firstMonthBonus)
        assertTrue(plans.all { it.benefits[3].tooltip!!.contains("Word") })
    }

    @Test fun campaignOverridesBonusesOnlyDuringTheServerWindow() {
        val catalog = HttpPurchasePlanCatalog
        val rows = JSONArray()
            .put(plan("69").put("monthlyCredits", 7000).put("bonusCredits", 700))
            .put(plan("99").put("monthlyCredits", 10000).put("bonusCredits", 1000))
            .put(plan("199").put("monthlyCredits", 20000).put("firstMonthBonusCredits", 4000))
        val originals = catalog.parse(rows, "zh-CN")
        val response = JSONObject().put("active", true).put("subscriptionEligible", false)
            .put("startAtEpochMs", 1000).put("endAtEpochMs", 2000)
            .put("serverTimeEpochMs", 1000).put("subscriptionBonusRate", 0.2)
        val campaign = requireNotNull(SubscriptionBonusCampaign.from(response, 400))
        assertEquals(1400L, campaign.endsAtElapsedMs)
        val active = originals.map { campaign.applyTo(it, "zh-CN") }
        assertEquals(listOf("1,400", "2,000", "4,000"), active.map { it.bonus })
        assertTrue(active.all { it.bonusBadge == "首月加赠20%" && it.firstMonthBonus })
        assertNull(SubscriptionBonusCampaign.from(response.put("serverTimeEpochMs", 2000), 400))
        assertEquals(listOf("700", "1,000", "4,000"), originals.map { it.bonus })
        assertEquals(listOf("加赠10%", "加赠10%", "首月加赠20%"), originals.map { it.bonusBadge })
        assertNull(SubscriptionBonusCampaign.from(response.put("serverTimeEpochMs", 999), 400))
        assertNull(SubscriptionBonusCampaign.from(response.put("serverTimeEpochMs", 1500).put("active", false), 400))
        assertNull(SubscriptionBonusCampaign.from(response.put("active", true).put("subscriptionBonusRate", "invalid"), 400))
        val fractional = catalog.parse(JSONArray().put(plan("other")), "en").single()
        assertEquals("1,975", campaign.applyTo(fractional, "en").bonus)
    }

    @Test fun discountAppliesOnlyToConfiguredPlansInTheChosenLanguage() {
        val rows = JSONArray().put(plan("10").put("name", "standard_v2")).put(plan("3").put("name", "advanced"))
        val catalog = HttpPurchasePlanCatalog
        val plans = catalog.parse(rows, "en")
        val config = JSONObject().put("enabled", true).put("planNames", JSONArray().put("standard_v2"))
            .put("text", "模型折扣").put("textEn", "Member discount").put("tooltipEn", "Details")
        val discounted = catalog.applyModelDiscount(plans, config, "en")
        assertEquals(PurchasePlanBenefit("model_discount", "Member discount", "Details"), discounted[0].benefits.first())
        assertEquals(plans[1], discounted[1])
        config.put("planNames", JSONArray())
        assertTrue(catalog.applyModelDiscount(plans, config, "zh").all { it.benefits.first().text == "模型折扣" })
        assertEquals(plans, catalog.applyModelDiscount(plans, config.put("enabled", false), "en"))
    }

    @Test fun emptyInvalidFreeAndDisabledCatalogsNeverGenerateStaticPlans() {
        assertTrue(HttpPurchasePlanCatalog.parse(JSONArray(), "en").isEmpty())
        for (item in listOf(plan("a").put("monthlyPrice", -1), plan("b").put("monthlyPrice", 0),
            plan("c").put("status", 0), plan("d").put("monthlyCredits", "NaN"), plan("e").put("monthlyPrice", JSONObject.NULL))) {
            assertTrue(HttpPurchasePlanCatalog.parse(JSONArray().put(item), "en").isEmpty())
        }
        assertEquals(1, HttpPurchasePlanCatalog.parse(JSONArray().put(plan("a")).put(plan("a")), "en").size)
    }
}
