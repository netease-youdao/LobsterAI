package com.youdao.lobsterai

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.math.BigDecimal
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID

internal class CheckoutError(val reason: String) : Exception(reason)

internal fun JSONObject.value(key: String): String? =
    if (isNull(key)) null else (opt(key) as? String)?.takeIf(String::isNotBlank)
internal fun JSONObject.amountFen(key: String): Long? =
    opt(key)?.toString()?.toLongOrNull()?.takeIf { it >= 0 }
internal fun JSONObject.rows(key: String): List<JSONObject> {
    val array = getJSONArray(key)
    return (0 until array.length()).map(array::getJSONObject)
}

internal data class WechatUpgradeCredits(
    val plan: BigDecimal,
    val used: BigDecimal,
    val waived: BigDecimal,
    val available: BigDecimal,
) {
    companion object {
        fun read(settlement: JSONObject, credits: JSONObject?): WechatUpgradeCredits? {
            fun JSONObject.amount(key: String) = optString(key).toBigDecimalOrNull()?.takeIf { it.signum() >= 0 }
            val available = settlement.amount("availableCredits") ?: return null
            val baseUsed = settlement.amount("baseCreditsUsed") ?: return null
            val bonusUsed = settlement.amount("bonusCreditsUsed") ?: return null
            val waived = settlement.amount("waivedBonusCredits")?.takeIf { it <= bonusUsed } ?: return null
            val used = baseUsed + bonusUsed
            val carried = used - waived
            val plan = if (credits != null) {
                val base = credits.amount("base") ?: return null
                val bonus = credits.amount("bonus") ?: return null
                base + bonus
            } else {
                // An existing order may only include settlement. A zero balance is capped,
                // so it cannot tell us the original plan total.
                if (available.signum() == 0 || settlement.amount("carriedCredits")?.compareTo(carried) != 0) return null
                available + carried
            }
            if ((plan - carried).max(BigDecimal.ZERO).compareTo(available) != 0) return null
            return WechatUpgradeCredits(plan, used, waived, available)
        }
    }
}

internal data class WechatPlanCatalog(val plans: List<JSONObject>, val pendingPurchase: JSONObject?) {
    val prices: Map<String, SubscriptionPrice> = plans.mapNotNull { item ->
        if (item.value("currency") != "CNY" || item.value("billingPeriod") != "monthly" ||
            item.value("paymentChannel") != "wechat") return@mapNotNull null
        val id = item.value("planId") ?: return@mapNotNull null
        val fen = item.amountFen("monthlyAmountFen")?.takeIf { it > 0 } ?: return@mapNotNull null
        id to SubscriptionPrice(fen, EmployeeSubscriptionDiscount.read(item, fen),
            trialUpgradeSamePlan = item.optBoolean("trialUpgradeable") && item.optBoolean("trialUpgradeSamePlan"))
    }.toMap()

    fun upgradeCancellationId(planId: String): String? {
        if (pendingPurchase != null || planId !in prices) return null
        val plan = plans.singleOrNull { it.value("planId") == planId } ?: return null
        if (plan.optBoolean("upgradeable") || plan.optBoolean("purchasable") ||
            plan.optBoolean("trialUpgradeable") || plan.optBoolean("grantUpgradeable")) return null
        return when (plan.value("upgradeUnavailableReason")) {
            "upgrade_template_conflict", "upgrade_renewal_scheduled" -> plan.value("upgradeCancellationId")
            else -> null
        }
    }
}

internal fun interface WechatPaymentTransport {
    suspend fun send(path: String, body: JSONObject?): JSONObject
}

internal class WechatSubscriptionApi(
    context: Context,
    val account: LoginUser,
    private val environment: EnvironmentScope = AppConfiguration.capture(),
    private val generation: Long = LoginGateway.sessionGeneration(),
    private val transport: WechatPaymentTransport = HttpWechatPaymentTransport(context.applicationContext, account, environment, generation),
) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("wechat_checkout", Context.MODE_PRIVATE)
    private val prefix = environment.environment.name + "." + digest(account.ownerId) + "."

    private fun digest(value: String) = MessageDigest.getInstance("SHA-256")
        .digest(value.toByteArray()).joinToString("") { "%02x".format(it) }

    fun requireCurrent() {
        environment.requireCurrent()
        check(WechatOpenSdk.enabled && generation == LoginGateway.sessionGeneration())
    }

    fun savedOrder(): String? = prefs.getString(prefix + "order", null)
    fun rememberOrder(number: String?, acceptedQuote: JSONObject? = null) {
        requireCurrent()
        val edit = prefs.edit().putString(prefix + "order", number)
        if (number != savedOrder() || number == null) {
            edit.remove(prefix + "wechatReturn").remove(prefix + "acceptedTerms")
        }
        if (number != null && acceptedQuote != null) {
            // Only display fields from the accepted quote. Never store launch parameters or credentials.
            val summary = JSONObject().put("renewalAmountFen", acceptedQuote.amountFen("renewalAmountFen"))
                .put("termsVersion", acceptedQuote.value("termsVersion"))
                .put("termsUrl", acceptedQuote.value("termsUrl")?.takeIf(LegalDocumentUrl::isAllowed))
            if (acceptedQuote.value("operation") == "trial_upgrade") {
                summary.put("planId", acceptedQuote.value("planId"))
                    .put("firstChargeAmountFen", acceptedQuote.amountFen("firstChargeAmountFen"))
                    .put("trialEndsAt", acceptedQuote.value("trialEndsAt"))
                    .put("cancelBeforeSign", acceptedQuote.opt("cancelBeforeSign"))
            }
            edit.putString(prefix + "acceptedTerms", summary.toString())
        }
        check(edit.commit())
    }

    fun acceptedTerms(number: String?): JSONObject? = if (number != null && number == savedOrder())
        prefs.getString(prefix + "acceptedTerms", null)?.let { runCatching { JSONObject(it) }.getOrNull() } else null

    fun awaitingWechatReturn(): String? = prefs.getString(prefix + "wechatReturn", null)
    fun markWechatReturn(number: String?) {
        requireCurrent()
        check(prefs.edit().putString(prefix + "wechatReturn", number).commit())
    }

    private fun key(operation: String, target: String) = prefix + operation + "." + digest(target)
    private fun operationId(operation: String, target: String): String = synchronized(prefs) {
        val key = key(operation, target)
        prefs.getString(key, null) ?: UUID.randomUUID().toString().also {
            check(prefs.edit().putString(key, it).commit())
        }
    }

    private fun forget(operation: String, target: String) {
        check(prefs.edit().remove(key(operation, target)).commit())
    }

    suspend fun plans(): WechatPlanCatalog {
        val data = request("plans")
        return WechatPlanCatalog(data.rows("plans"), data.optJSONObject("purchaseEligibility")?.optJSONObject("pendingPurchase"))
    }
    suspend fun management() = request("management")
    suspend fun quote(plan: String, operation: String, replaceOrderNo: String? = null) = request("quote", JSONObject()
        .put("planId", plan).put("billingPeriod", "monthly").put("paymentChannel", "wechat").put("operation", operation)
        .put("replaceOrderNo", replaceOrderNo))

    suspend fun create(quote: JSONObject, agreementAccepted: Boolean): JSONObject {
        require(agreementAccepted) { "Subscription terms must be accepted before creating an order" }
        val id = quote.getString("quoteId")
        return request("orders", JSONObject().put("quoteId", id).put("requestId", operationId("create", id))
            .put("termsVersion", quote.getString("termsVersion")).put("agreementAccepted", agreementAccepted)).also {
            rememberOrder(it.getString("orderNo"), quote)
            forget("create", id)
        }
    }

    private fun orderPath(number: String): String {
        require(number.isNotBlank() && number.length <= 64 && number !in setOf(".", ".."))
        return "orders/" + Uri.encode(number)
    }
    suspend fun order(number: String) = request(orderPath(number))
    suspend fun cancelPurchase(number: String) = request(orderPath(number) + "/cancel",
        JSONObject().put("requestId", operationId("cancel_order", number))).also { forget("cancel_order", number) }

    suspend fun action(number: String): JSONObject {
        val body = JSONObject().put("requestId", operationId("action", number))
        return try { request(orderPath(number) + "/action", body).also { forget("action", number) } }
        catch (error: CheckoutError) {
            // The server replays the original signing session for the same request ID.
            // A definitively rejected or expired session can be retried on this same order.
            if (error.reason in setOf("action_expired", "presign_rejected")) forget("action", number)
            throw error
        }
    }
    suspend fun cancelRenewal(id: String) = request("cancel",
        JSONObject().put("managementId", id).put("requestId", operationId("cancel", id))).also { forget("cancel", id) }

    private suspend fun request(path: String, body: JSONObject? = null): JSONObject {
        requireCurrent()
        return try {
            transport.send(path, body).also { requireCurrent() }
        } catch (error: CheckoutError) {
            val operation = if (path.startsWith("orders/")) path.substringAfterLast('/').takeIf { it in setOf("action", "cancel") } ?: "order_status" else path
            val reason = error.reason.takeIf { it.matches(Regex("[a-z_]{1,64}")) } ?: "unclassified"
            android.util.Log.w("LobsterCheckout", "request=$operation reason=$reason")
            throw error
        }
    }
}

private class HttpWechatPaymentTransport(
    private val app: Context, private val account: LoginUser,
    private val environment: EnvironmentScope, private val generation: Long,
) : WechatPaymentTransport {
    private fun requireCurrent() {
        environment.requireCurrent()
        check(generation == LoginGateway.sessionGeneration())
    }
    @Volatile private var catalogRetryAfter = 0L
    @Volatile private var retryAfter = 0L
    override suspend fun send(path: String, body: JSONObject?): JSONObject = withContext(Dispatchers.IO) {
        requireCurrent()
        val deadline = if (path == "plans") catalogRetryAfter else retryAfter
        if (SystemClock.elapsedRealtime() < deadline) throw CheckoutError("rate_limited")
        val session = LoginGateway.currentSession(app)
        val token = LoginGateway.businessAccessToken(app, account, session)
        try { exchange(path, body, token) }
        catch (error: CheckoutError) {
            if (error.reason != "authentication_required") throw error
            exchange(path, body, LoginGateway.businessAccessToken(app, account, session, true, token))
        }
    }

    private fun exchange(path: String, body: JSONObject?, token: String): JSONObject {
        requireCurrent()
        val conn = businessUrl(environment.apiBaseUrl, "/api/payment/app/$path").openConnection() as HttpURLConnection
        val trace = if (WechatCheckoutLog.enabled) WechatCheckoutLog.start(path, body) else null
        val started = SystemClock.elapsedRealtime()
        var status: Int? = null
        try {
            conn.useCaches = false
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 15_000
            conn.readTimeout = 20_000
            conn.setRequestProperty("Authorization", "Bearer $token")
            conn.setRequestProperty("Accept", "application/json")
            if (body != null) {
                conn.requestMethod = "POST"
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.doOutput = true
                conn.outputStream.use { it.write(body.toString().toByteArray()) }
            }
            status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else conn.errorStream
            val bytes = ByteArrayOutputStream()
            stream?.use {
                val buffer = ByteArray(8192)
                while (true) {
                    val n = it.read(buffer)
                    if (n < 0) break
                    check(bytes.size() + n <= 1_048_576)
                    bytes.write(buffer, 0, n)
                }
            }
            requireCurrent()
            val envelope = try { JSONObject(bytes.toString("UTF-8")) } catch (_: org.json.JSONException) { null }
            val data = envelope?.optJSONObject("data")
            if (trace != null) {
                val code = envelope?.optInt("code", -1)
                val reason = WechatCheckoutLog.safe(data?.value("reason"))
                android.util.Log.i("LobsterCheckout", "$trace response http=$status code=$code reason=$reason " +
                    "elapsedMs=${SystemClock.elapsedRealtime() - started} ${WechatCheckoutLog.summary(path, data)}")
            }
            if (status !in 200..299 || envelope?.optInt("code", -1) != 0) {
                if (status == 429) {
                    val retryAt = SystemClock.elapsedRealtime() + (data?.optLong("retryAfterMs")?.takeIf { it > 0 }
                        ?: ((conn.getHeaderField("Retry-After")?.toLongOrNull() ?: 2) * 1000))
                    if (path == "plans") catalogRetryAfter = retryAt else retryAfter = retryAt
                }
                val fallback = when (status) {
                    401 -> "authentication_required"
                    429 -> "rate_limited"
                    in 500..599 -> "temporarily_unavailable"
                    else -> "unavailable"
                }
                throw CheckoutError(data?.value("reason") ?: fallback)
            }
            return checkNotNull(data)
        } catch (error: java.io.IOException) {
            if (trace != null) android.util.Log.w("LobsterCheckout", "$trace failed http=${status ?: "-"} " +
                "error=${error.javaClass.simpleName} elapsedMs=${SystemClock.elapsedRealtime() - started}")
            throw error
        } finally { conn.disconnect() }
    }
}
