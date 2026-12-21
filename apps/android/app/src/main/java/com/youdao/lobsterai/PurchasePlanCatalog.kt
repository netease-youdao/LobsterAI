package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.net.HttpURLConnection
import java.net.URL
import java.text.NumberFormat
import java.util.Currency
import java.util.Locale

internal data class ServerMonthlyPresentation(
    val version: Int,
    val locale: String,
    val title: String,
    val sortOrder: Int,
    val recommended: Boolean,
    val recommendationText: String?,
    val bonusBadgeText: String?,
    val subscriptionText: String,
    val mainCreditsText: String,
    val bonusCreditsText: String?,
    val validityText: String,
    val benefits: List<PurchasePlanBenefit>,
    val nextChangeAtEpochMs: Long?,
) {
    val compactValidityText: String
        get() = when (validityText) {
            "当前订阅周期内有效" -> "有效期1个月"
            "Valid for the current subscription period" -> "Valid for 1 month"
            else -> validityText
        }

    val checkInText: String?
        get() = benefits.firstOrNull { it.code == "daily_check_in" }?.text?.let { formatCompactCheckIn(it, locale) }

    val displayBenefits: List<PurchasePlanBenefit>
        get() = benefits.filterNot { it.code == "daily_check_in" }
}

private val ZH_MONTHLY_CHECKIN_REGEX = Regex("签到\\s*30\\s*天共\\s*([0-9,]+)\\s*积分")
private val ZH_DAILY_CHECKIN_REGEX = Regex("每日在客户端签到可领\\s*([0-9,]+)\\s*积分")
private val EN_MONTHLY_CHECKIN_REGEX = Regex("([0-9,]+)\\s+credits\\s+for\\s+30\\s+check-ins", RegexOption.IGNORE_CASE)
private val EN_DAILY_CHECKIN_REGEX = Regex("Check in daily in the app to claim\\s+([0-9,]+)\\s+credits", RegexOption.IGNORE_CASE)

private fun formatCompactCheckIn(raw: String, locale: String): String {
    if (locale.startsWith("en", ignoreCase = true)) {
        EN_MONTHLY_CHECKIN_REGEX.find(raw)?.groupValues?.getOrNull(1)?.let {
            return "Check in for $it credits per month"
        }
        EN_DAILY_CHECKIN_REGEX.find(raw)?.groupValues?.getOrNull(1)?.let {
            return "Check in daily for $it credits"
        }
        return raw
    }
    ZH_MONTHLY_CHECKIN_REGEX.find(raw)?.groupValues?.getOrNull(1)?.let {
        return "签到得${it}积分每月"
    }
    ZH_DAILY_CHECKIN_REGEX.find(raw)?.groupValues?.getOrNull(1)?.let {
        return "每日签到得${it}积分"
    }
    return raw
}

internal data class PurchasePlan(
    val id: String, val name: String, val displayPrice: String, val points: String,
    val bonus: String?, val tag: String?, val sortOrder: Int, val benefits: List<PurchasePlanBenefit>,
    val bonusBadge: String? = null,
    val firstMonthBonus: Boolean = false,
    val planCode: String? = null,
    val monthlyPrice: BigDecimal = BigDecimal.ZERO,
    val monthlyCredits: BigDecimal = BigDecimal.ZERO,
    val hasMonthlyPresentation: Boolean = false,
    val monthlyPresentation: ServerMonthlyPresentation? = null,
    val trial: TrialOffer? = null,
    val checkoutPrice: SubscriptionPrice? = null,
)

internal data class EmployeeSubscriptionDiscount(val rate: BigDecimal, val originalFen: Long) {
    private val rateText get() = rate.movePointRight(1).stripTrailingZeros().toPlainString()
    val label: String get() = if (L10n.languageTag.startsWith("en"))
        "Staff ${BigDecimal.ONE.subtract(rate).movePointRight(2).stripTrailingZeros().toPlainString()}% off"
    else "员工${rateText}折"

    val renewalNote: String get() = if (L10n.languageTag.startsWith("en"))
        "Renews monthly at the staff price while eligible. Cancel anytime."
    else "员工资格有效期间，每月按 $rateText 折自动续订，可随时取消。"

    companion object {
        fun read(data: JSONObject?, monthlyFen: Long?): EmployeeSubscriptionDiscount? {
            val discount = data?.optJSONObject("employeeDiscount") ?: return null
            val amount = discount.optString("monthlyAmountFen").toLongOrNull() ?: return null
            val original = discount.optString("originalMonthlyAmountFen").toLongOrNull() ?: return null
            val rate = discount.optString("subscriptionRate").toBigDecimalOrNull() ?: return null
            if (amount != monthlyFen || amount <= 0 || amount >= original || rate <= BigDecimal.ZERO || rate >= BigDecimal.ONE) return null
            // The server rounds the employee price to whole yuan, with a one-yuan minimum.
            val expected = BigDecimal.valueOf(original, 2).multiply(rate).setScale(0, RoundingMode.HALF_UP).max(BigDecimal.ONE)
            if (expected.compareTo(BigDecimal.valueOf(amount, 2)) != 0) return null
            return EmployeeSubscriptionDiscount(rate, original)
        }
    }
}

internal data class SubscriptionPrice(
    val amountFen: Long,
    val discount: EmployeeSubscriptionDiscount?,
    val trialUpgradeSamePlan: Boolean = false,
) {
    fun applyTo(plan: PurchasePlan): PurchasePlan {
        val price = BigDecimal.valueOf(amountFen, 2)
        val display = if (price.compareTo(plan.monthlyPrice) == 0) plan.displayPrice else subscriptionMoney(amountFen)
        return plan.copy(displayPrice = display, checkoutPrice = this)
    }
}

internal fun subscriptionMoney(fen: Long) = "¥" + BigDecimal.valueOf(fen, 2).stripTrailingZeros().toPlainString()

internal data class SubscriptionBonusCampaign(val rate: BigDecimal, val endsAtElapsedMs: Long) {
    companion object {
        fun from(data: JSONObject, receivedAtElapsedMs: Long): SubscriptionBonusCampaign? {
            if (!data.optBoolean("active")) return null
            val now = data.optLong("serverTimeEpochMs", -1)
            val start = data.optLong("startAtEpochMs", -1)
            val end = data.optLong("endAtEpochMs", -1)
            if (start < 0 || now < start || now >= end) return null
            val rate = data.optString("subscriptionBonusRate").toBigDecimalOrNull() ?: return null
            if (rate.signum() < 0) return null
            return SubscriptionBonusCampaign(rate, receivedAtElapsedMs + (end - now))
        }
    }

    fun applyTo(plan: PurchasePlan, language: String): PurchasePlan {
        val credits = plan.monthlyCredits
        val bonus = credits.multiply(rate).setScale(0, RoundingMode.FLOOR)
        val formatted = bonus.takeIf { it.signum() > 0 }?.let {
            NumberFormat.getIntegerInstance(Locale.forLanguageTag(language)).format(it)
        }
        return plan.copy(bonus = formatted, bonusBadge = bonusBadge(credits, bonus, true, language),
            firstMonthBonus = true)
    }
}

private fun bonusBadge(credits: BigDecimal, bonus: BigDecimal?, firstMonth: Boolean, language: String): String? {
    if (credits.signum() <= 0 || bonus == null || bonus.signum() <= 0) return null
    val percent = bonus.multiply(BigDecimal(100)).divide(credits, 2, RoundingMode.HALF_UP)
        .stripTrailingZeros().toPlainString()
    val english = language.startsWith("en", ignoreCase = true)
    return when {
        firstMonth -> if (english) "First month +$percent%" else "首月加赠$percent%"
        english -> "+$percent% bonus"
        else -> "加赠$percent%"
    }
}

private fun tierCode(code: String?) = when (code) {
    "professional_b" -> "professional"
    "excellent_c" -> "excellent"
    else -> code
}

internal val PurchasePlan.tierKey: String get() = tierCode(planCode) ?: id

internal data class PurchasePlanTier(val key: String, val options: List<PurchasePlan>) {
    fun selected(choice: String?, currentPlanId: String?): PurchasePlan =
        options.firstOrNull { it.id == choice } ?: options.firstOrNull { it.id == currentPlanId } ?: options.first()
}

internal fun purchasePlanTiers(plans: List<PurchasePlan>): List<PurchasePlanTier> {
    // Only the authenticated checkout knows whether a legacy Standard trial can convert in place.
    val hasReplacement = plans.any { it.planCode == "standard_v2" }
    val visible = plans.filterNot { hasReplacement && it.planCode == "standard" && it.checkoutPrice?.trialUpgradeSamePlan != true }
    return visible.groupBy { it.tierKey }.map { (key, options) ->
        PurchasePlanTier(key, options.sortedBy { it.monthlyPrice })
    }
}

internal data class PurchasePlanBenefit(val code: String, val text: String, val tooltip: String?)
internal fun interface PurchasePlanLoading {
    fun load(language: String): List<PurchasePlan>
    fun loadCampaign(language: String, scope: EnvironmentScope): SubscriptionBonusCampaign? = null
    fun withModelDiscount(plans: List<PurchasePlan>, language: String, scope: EnvironmentScope): List<PurchasePlan> = plans
}

/** Public plan details. Signed-in checkout supplies each account's payable monthly price. */
internal object HttpPurchasePlanCatalog : PurchasePlanLoading {
    const val renewalUrl = "https://c.youdao.com/dict/hardware/law/auto_penewal.html"
    const val agreementUrl = "https://c.youdao.com/dict/hardware/law/service_terms.html"
    override fun load(language: String): List<PurchasePlan> {
        val normalized = if (language.startsWith("en", ignoreCase = true)) "en" else "zh-CN"
        val response = request(AppConfiguration.capture(), "/api/plans?includeMonthlyPresentation=true&channel=android", normalized)
        return parse(response.getJSONArray("data"), normalized)
    }

    override fun loadCampaign(language: String, scope: EnvironmentScope): SubscriptionBonusCampaign? {
        val data = request(scope, "/api/double-eleven-campaign", language).getJSONObject("data")
        return SubscriptionBonusCampaign.from(data, android.os.SystemClock.elapsedRealtime())
    }

    override fun withModelDiscount(plans: List<PurchasePlan>, language: String, scope: EnvironmentScope): List<PurchasePlan> {
        val config = request(scope, "/api/plans/member-model-discount-display", language).getJSONObject("data")
        return applyModelDiscount(plans, config, language)
    }

    fun applyModelDiscount(plans: List<PurchasePlan>, config: JSONObject, language: String): List<PurchasePlan> {
        if (!config.optBoolean("enabled")) return plans
        val names = config.optJSONArray("planNames") ?: return plans
        val codes = (0 until names.length()).map(names::optString).toSet()
        val suffix = if (language.startsWith("en")) "En" else ""
        val text = (config.opt("text$suffix") as? String)?.takeIf { it.isNotBlank() } ?: return plans
        val tooltip = (config.opt("tooltip$suffix") as? String)?.takeIf { it.isNotBlank() }
        val discount = PurchasePlanBenefit("model_discount", text, tooltip)
        return plans.map { plan ->
            if (plan.benefits.isNotEmpty() && (codes.isEmpty() || plan.planCode in codes))
                plan.copy(benefits = listOf(discount) + plan.benefits)
            else plan
        }
    }

    private fun request(scope: EnvironmentScope, path: String, language: String): JSONObject {
        scope.requireCurrent()
        val connection = businessUrl(scope.apiBaseUrl, path).openConnection() as HttpURLConnection
        try {
            connection.connectTimeout = 20_000
            connection.readTimeout = 20_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Language", language)
            val status = connection.responseCode
            android.util.Log.d("LobsterNetwork", "Plan catalog response path=${path.substringBefore('?')} http=$status")
            if (status !in 200..299) throw BusinessAuthException(status, -1, "Plan request failed ($status)")
            val bytes = connection.inputStream.use { it.readBytesBounded() }
            scope.requireCurrent()
            val envelope = JSONObject(String(bytes, Charsets.UTF_8))
            val code = envelope.optInt("code", -1)
            android.util.Log.d("LobsterNetwork", "Plan catalog parsed code=$code")
            if (code != 0) throw BusinessAuthException(status, code, "Plan request rejected")
            return envelope
        } finally { connection.disconnect() }
    }

    fun parse(items: JSONArray, language: String): List<PurchasePlan> {
        val english = language.startsWith("en", ignoreCase = true)
        val locale = Locale.forLanguageTag(language)
        val seen = mutableSetOf<String>()
        return (0 until items.length()).mapNotNull { index ->
            val item = items.optJSONObject(index) ?: return@mapNotNull null
            fun text(key: String) = if (item.isNull(key)) null else item.optString(key).trim().takeIf { it.isNotEmpty() }
            fun amount(key: String) = text(key)?.takeIf { it.matches(Regex("[0-9]+(\\.[0-9]+)?")) }
                ?.toBigDecimalOrNull()?.takeIf { it.signum() >= 0 }
            val id = text("id") ?: return@mapNotNull null
            val price = amount("monthlyPrice") ?: return@mapNotNull null
            val credits = amount("monthlyCredits") ?: return@mapNotNull null
            // This screen previews paid monthly subscriptions, not the free trial catalog.
            if (item.optInt("status", 1) != 1 || price.signum() == 0 || !seen.add(id)) return@mapNotNull null
            val name = (if (english) text("displayNameEn") else text("displayName"))
                ?: text("displayName") ?: text("name") ?: return@mapNotNull null
            val currency = runCatching { Currency.getInstance(text("currency") ?: "CNY") }.getOrNull()
                ?: return@mapNotNull null
            val formatter = NumberFormat.getCurrencyInstance(locale).apply {
                this.currency = currency
                minimumFractionDigits = if (price.stripTrailingZeros().scale() <= 0) 0 else currency.defaultFractionDigits.coerceAtLeast(0)
                maximumFractionDigits = maxOf(minimumFractionDigits, price.scale().coerceAtLeast(0))
            }
            val numbers = NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 6 }
            val code = text("name")
            val features = runCatching { JSONObject(item.getString("features")) }.getOrNull()
            val hasPresentation = item.has("monthlyPresentation")
            if (hasPresentation) {
                val expectedLocale = if (english) "en" else "zh-CN"
                val parsed = parsePresentation(item.optJSONObject("monthlyPresentation"), expectedLocale)
                val resolvedName = parsed?.title ?: name
                val resolvedTag = if (parsed?.recommended == true) parsed.recommendationText else null
                val resolvedOrder = parsed?.sortOrder ?: item.optInt("sortOrder", 0)
                return@mapNotNull PurchasePlan(
                    id = id,
                    name = resolvedName,
                    displayPrice = formatter.format(price),
                    points = numbers.format(credits),
                    bonus = null,
                    tag = resolvedTag,
                    sortOrder = resolvedOrder,
                    benefits = parsed?.displayBenefits ?: emptyList(),
                    bonusBadge = parsed?.bonusBadgeText,
                    firstMonthBonus = false,
                    planCode = code,
                    monthlyPrice = price,
                    monthlyCredits = credits,
                    hasMonthlyPresentation = true,
                    monthlyPresentation = parsed,
                )
            }
            val firstMonth = amount("firstMonthBonusCredits")
            val bonus = (firstMonth ?: amount("bonusCredits")
                ?: features?.optString("bonusCredits")?.toBigDecimalOrNull()?.takeIf { it.signum() > 0 }
                ?: text("tag")?.let { Regex("[0-9]+").find(it)?.value?.toBigDecimalOrNull() }
                )?.takeIf { it.signum() > 0 }
            val badge = bonusBadge(credits, bonus, firstMonth != null, language)
            PurchasePlan(id, name, formatter.format(price), numbers.format(credits), bonus?.let(numbers::format),
                if (english) text("tagEn") else text("tag"), item.optInt("sortOrder", 0),
                if (features == null) emptyList() else monthlyBenefits(code, english), badge, firstMonth != null, code, price, credits)
        }.sortedBy { it.sortOrder }
    }

    private fun parsePresentation(node: JSONObject?, expectedLocale: String): ServerMonthlyPresentation? {
        if (node == null) return null
        if (node.optInt("version", -1) != 1) return null
        fun optText(obj: JSONObject, key: String): String? =
            if (obj.isNull(key)) null else obj.optString(key).trim().takeIf { it.isNotEmpty() }
        val locale = optText(node, "locale") ?: return null
        if (!locale.equals(expectedLocale, ignoreCase = true)) return null
        val title = optText(node, "title") ?: return null
        val subscriptionText = optText(node, "subscriptionText") ?: return null
        val creditsObj = node.optJSONObject("credits") ?: return null
        val mainText = optText(creditsObj, "mainText") ?: return null
        val validityText = optText(creditsObj, "validityText") ?: return null
        val benefitsArray = node.optJSONArray("benefits") ?: return null
        val benefits = (0 until benefitsArray.length()).mapNotNull { i ->
            val row = benefitsArray.optJSONObject(i) ?: return@mapNotNull null
            val bCode = optText(row, "code") ?: return@mapNotNull null
            val bText = optText(row, "text") ?: return@mapNotNull null
            PurchasePlanBenefit(bCode, bText, optText(row, "tooltip"))
        }
        val nextChange = if (node.isNull("nextChangeAtEpochMs")) null
        else node.optLong("nextChangeAtEpochMs", -1L).takeIf { it > 0L }
        return ServerMonthlyPresentation(
            version = 1,
            locale = locale,
            title = title,
            sortOrder = node.optInt("sortOrder", 0),
            recommended = node.optBoolean("recommended", false),
            recommendationText = optText(node, "recommendationText"),
            bonusBadgeText = optText(node, "bonusBadgeText"),
            subscriptionText = if (subscriptionText.removeSuffix("。") == "自动续订，可随时取消") {
                "每月${subscriptionText}"
            } else subscriptionText,
            mainCreditsText = mainText,
            bonusCreditsText = optText(creditsObj, "bonusText"),
            validityText = validityText,
            benefits = benefits,
            nextChangeAtEpochMs = nextChange,
        )
    }

    // The published Portal monthly cards key these display quotas by plan.name.
    private fun monthlyBenefits(code: String?, english: Boolean): List<PurchasePlanBenefit> = buildList {
        add(PurchasePlanBenefit("model_access", if (english) "Top domestic models supported" else "支持国内顶级模型", null))
        add(PurchasePlanBenefit("media_generation", if (english) "Image/video generation supported" else "支持图片/视频生成", null))
        add(PurchasePlanBenefit("voice_input", if (english) "200 minutes of voice input per day" else "每天200分钟语音输入", null))
        val (files, sites) = when (tierCode(code)) {
            "standard", "standard_v2" -> 100 to 5
            "advanced" -> 200 to 15
            "professional" -> 500 to 40
            "excellent", "elite" -> 1000 to 100
            else -> return@buildList
        }
        add(PurchasePlanBenefit("file_sharing",
            if (english) "$files file shares (valid while subscribed)" else "${files}个文件分享（订阅期内有效）",
            if (english) "Share static files including Word, Excel, PowerPoint, images, videos, Markdown, and HTML."
            else "支持 Word、Excel、PPT、图片、视频、Markdown、HTML 等静态文件分享。"))
        add(PurchasePlanBenefit("site_deployment",
            if (english) "$sites website deployments (valid while subscribed)" else "${sites}个网站部署（订阅期内有效）",
            if (english) "Deploy mainstream frontend frameworks including React, Vue, Angular, Next.js, Nuxt, and Astro, as well as pure static HTML websites."
            else "支持 React、Vue、Angular、Next.js、Nuxt、Astro 等主流前端框架，以及纯静态 HTML 网站的部署。"))
    }

}

private fun java.io.InputStream.readBytesBounded(): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val count = read(buffer)
        if (count < 0) break
        check(output.size() + count <= 1_048_576) { "Plan response too large" }
        output.write(buffer, 0, count)
    }
    return output.toByteArray()
}
