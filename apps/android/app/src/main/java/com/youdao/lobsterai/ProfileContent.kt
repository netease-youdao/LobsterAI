package com.youdao.lobsterai

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.math.BigDecimal
import java.math.RoundingMode
import java.net.HttpURLConnection
import java.net.URL

internal fun validatedAvatarUrl(raw: String?): String? =
    raw?.trim()?.takeIf { value -> runCatching {
        val uri = java.net.URI(value)
        uri.scheme?.lowercase(java.util.Locale.ROOT) in setOf("http", "https") &&
            !uri.host.isNullOrBlank() && value.toHttpUrlOrNull() != null
    }.getOrDefault(false) }

internal data class ProfileCredentials(val sessionCookie: String, val loginCookie: String)

internal data class ProfileSubscription(
    val status: String,
    val name: String?,
    val nameEn: String?,
    val planId: String? = null,
    val employeeSubscriptionRate: BigDecimal? = null,
) {
    val isTrial: Boolean get() = status == "free" || status == "expired" || status == "cancelled"
    fun employeeDiscountLabel(language: AppLanguage): String? {
        val rate = employeeSubscriptionRate?.takeIf { it > BigDecimal.ZERO && it < BigDecimal.ONE } ?: return null
        return if (language == AppLanguage.ENGLISH) {
            val off = BigDecimal.ONE.subtract(rate).movePointRight(2).stripTrailingZeros().toPlainString()
            "Staff save $off%"
        } else {
            "员工${rate.movePointRight(1).stripTrailingZeros().toPlainString()}折"
        }
    }
    fun displayName(language: AppLanguage): String? {
        if (status != "active") return null
        val localized = if (language == AppLanguage.ENGLISH) nameEn else name
        val displayName = localized?.trim()?.takeIf(String::isNotEmpty)
            ?: name?.trim()?.takeIf(String::isNotEmpty)
            ?: return null
        // Resolve at display time so cached subscriptions follow language changes.
        val source = when (displayName.lowercase(java.util.Locale.ROOT)) {
            "标准", "标准版", "standard" -> "标准版"
            "进阶", "进阶版", "advance", "advanced" -> "进阶版"
            "专业", "专业版", "pro", "professional" -> "专业版"
            "卓越", "卓越版", "excellent" -> "卓越版"
            else -> return displayName
        }
        return L10n.source(source, language)
    }
}

internal fun interface ProfileSubscriptionApi {
    fun fetchSubscription(accessToken: String): ProfileSubscription
}

internal data class TeamProfile(val team: WorkspaceTeam, val canManage: Boolean, val remaining: BigDecimal, val limit: BigDecimal) {
    val remainingFraction: Float
        get() = if (limit.signum() <= 0) 0f else remaining.coerceIn(BigDecimal.ZERO, limit)
            .divide(limit, 6, RoundingMode.HALF_UP).toFloat()

    fun formattedQuota(): String {
        val format = java.text.DecimalFormat("#,##0.##", java.text.DecimalFormatSymbols(java.util.Locale.US))
        return format.format(remaining.max(BigDecimal.ZERO)) + " / " + format.format(limit.max(BigDecimal.ZERO))
    }
}

internal data class ProfileSummary(val nickname: String?, val totalCreditsRemaining: BigDecimal?,
                                   val avatarUrl: String? = null, val team: TeamProfile? = null)

internal data class ProfileContent(
    val nickname: String?,
    val displayName: String,
    val creditsBalance: String?,
    val subscription: ProfileSubscription? = null,
    val avatarUrl: String? = null,
    val team: TeamProfile? = null,
) {
    companion object {
        fun from(summary: ProfileSummary, user: LoginUser): ProfileContent {
            val nickname = summary.nickname?.trim()?.takeIf(String::isNotEmpty)
            val name = maskPhoneNumber(nickname ?: user.baseDisplayName, user.phone)
            check(summary.team?.team?.id == user.enterpriseId)
            val nonNegative = (summary.team?.remaining ?: summary.totalCreditsRemaining)?.max(BigDecimal.ZERO)
                ?.setScale(2, RoundingMode.HALF_UP)
                ?.stripTrailingZeros()
            return ProfileContent(
                nickname,
                name,
                nonNegative?.let { if (it.signum() == 0) "0" else it.toPlainString() },
                avatarUrl = validatedAvatarUrl(summary.avatarUrl) ?: user.avatarUrl,
                team = summary.team,
            )
        }
    }
}

internal class ProfileHttpException(val status: Int, message: String, val code: Int? = null) : Exception(message)

internal enum class ProfileEndpoint(val path: String) {
    PERSONAL("/api/user/profile-summary"),
    TEAM("/api/user/profile"),
}

internal fun interface ProfileSummaryApi {
    fun fetch(accessToken: String, endpoint: ProfileEndpoint): ProfileSummary
}

internal fun interface ProfileTokenProvider {
    fun accessToken(user: LoginUser, credentials: ProfileCredentials, forceRefresh: Boolean): String
    fun refreshAccessToken(user: LoginUser, credentials: ProfileCredentials, rejectedToken: String): String =
        accessToken(user, credentials, forceRefresh = true)
}

/** Loads account profile data and retries exactly once after an unauthorized response. */
internal class ProfileContentProvider(
    private val api: ProfileSummaryApi,
    private val tokens: ProfileTokenProvider,
    private val subscriptions: ProfileSubscriptionApi? = null,
) {
    fun fetch(user: LoginUser, credentials: ProfileCredentials): ProfileContent {
        val endpoint = if (user.enterpriseId == null) ProfileEndpoint.PERSONAL else ProfileEndpoint.TEAM
        var token = tokens.accessToken(user, credentials, forceRefresh = false)
        var refreshed = false
        val summary = try {
            api.fetch(token, endpoint)
        } catch (error: ProfileHttpException) {
            if (!isBusinessAuthenticationRejected(error)) throw error
            token = tokens.refreshAccessToken(user, credentials, token)
            refreshed = true
            api.fetch(token, endpoint)
        }
        if (user.enterpriseId != null) return ProfileContent.from(summary, user)
        // Subscription availability must not prevent the original profile/credit balance from loading.
        val subscription = try {
            subscriptions?.fetchSubscription(token)
        } catch (error: Exception) {
            if (error is ProfileHttpException && isBusinessAuthenticationRejected(error) && !refreshed) {
                try {
                    token = tokens.refreshAccessToken(user, credentials, token)
                    subscriptions?.fetchSubscription(token)
                } catch (_: Exception) { null }
            } else null
        }
        return ProfileContent.from(summary, user).copy(subscription = subscription)
    }
}

internal class HttpProfileService(
    private val tokenProvider: (LoginUser, ProfileCredentials, Boolean, String?) -> String,
    private val baseUrl: URL = AppConfiguration.apiBaseUrl,
) : ProfileSummaryApi, ProfileTokenProvider, ProfileSubscriptionApi {
    private val environmentScope = AppConfiguration.capture()
    override fun accessToken(user: LoginUser, credentials: ProfileCredentials, forceRefresh: Boolean): String {
        environmentScope.requireCurrent()
        return tokenProvider(user, credentials, forceRefresh, null).also { environmentScope.requireCurrent() }
    }
    override fun refreshAccessToken(user: LoginUser, credentials: ProfileCredentials, rejectedToken: String): String {
        environmentScope.requireCurrent()
        return tokenProvider(user, credentials, true, rejectedToken).also { environmentScope.requireCurrent() }
    }

    override fun fetch(accessToken: String, endpoint: ProfileEndpoint): ProfileSummary {
        val data = request(path = endpoint.path, accessToken = accessToken)
        val credits = if (!data.has("totalCreditsRemaining") || data.isNull("totalCreditsRemaining")) null
        else runCatching { BigDecimal(data.get("totalCreditsRemaining").toString()) }
            .getOrElse { error("个人资料响应中的积分余额无效") }
        return ProfileSummary(
            nickname = data.optString("nickname").takeIf { data.has("nickname") && !data.isNull("nickname") },
            totalCreditsRemaining = credits,
            avatarUrl = data.optString("avatarUrl"),
            team = data.optJSONObject("enterpriseContext")?.let { context ->
                val team = WorkspaceTeam.parse(context)
                val quota = context.getJSONObject("memberQuota")
                TeamProfile(team, team.administrator && context.getJSONObject("permissions").getBoolean("manageEnterprise"),
                    quota.getString("remaining").toBigDecimal(), quota.getString("limit").toBigDecimal())
            },
        )
    }

    override fun fetchSubscription(accessToken: String): ProfileSubscription {
        val data = request(path = "/api/subscription", accessToken = accessToken)
        val status = data.optString("subscriptionStatus").takeIf(String::isNotBlank)
            ?: throw ProfileHttpException(200, "Subscription response has no status")
        fun text(key: String): String? = if (data.isNull(key)) null else data.optString(key).trim().take(120).takeIf(String::isNotBlank)
        val employeeRate = data.optJSONObject("employeeDiscount")
            ?.takeIf { it.optBoolean("enabled") }
            ?.takeUnless { it.isNull("subscriptionRate") }
            ?.opt("subscriptionRate")
            ?.toString()
            ?.toBigDecimalOrNull()
            ?.takeIf { it > BigDecimal.ZERO && it < BigDecimal.ONE }
        val subscription = ProfileSubscription(status, text("planName"), text("planNameEn"), text("planId"), employeeRate)
        android.util.Log.i("LobsterProfile", "Subscription loaded status=${JSONObject.quote(status)} " +
            "planName=${subscription.name?.let(JSONObject::quote) ?: "null"} " +
            "planNameEn=${subscription.nameEn?.let(JSONObject::quote) ?: "null"}")
        return subscription
    }

    fun mobileBanners(token: String?) =
        request("/api/client-banners/mobile?platform=android&clientVersion=${BuildConfig.VERSION_NAME}", token)

    fun trialStatus(token: String) = request("/api/subscription-trial?platform=android", token)

    private fun request(
        path: String,
        accessToken: String?,
    ): JSONObject {
        require(path.startsWith("/api/") && !path.contains(".."))
        environmentScope.requireCurrent()
        val connection = businessUrl(baseUrl, path).openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "GET"
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Language", L10n.languageTag)
            if (accessToken != null) connection.setRequestProperty("Authorization", "Bearer $accessToken")
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(output.size() + count <= 1_048_576) { "个人资料响应过大" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: ByteArray(0)
            environmentScope.requireCurrent()
            val envelope = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull()
                ?: throw ProfileHttpException(status, "个人资料响应格式错误")
            val code = envelope.optInt("code", -1)
            FeedbackDiagnostics.record(DiagnosticEvent.PROFILE_RESPONSE, status, code)
            android.util.Log.i("LobsterProfile", "Profile request completed path=$path status=$status code=$code")
            if (status !in 200..299 || code != 0) {
                val message = envelope.optString("message").takeIf(String::isNotBlank)?.take(160)
                throw ProfileHttpException(status, message ?: "个人资料加载失败（HTTP $status）", code)
            }
            return envelope.optJSONObject("data") ?: error("个人资料响应缺少 data")
        } finally {
            connection.disconnect()
        }
    }
}
