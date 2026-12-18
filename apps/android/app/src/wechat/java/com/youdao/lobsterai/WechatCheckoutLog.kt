package com.youdao.lobsterai

import android.util.Log
import org.json.JSONObject
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong

/** Debug-build diagnostics. Format only selected fields, never entire responses or SDK arguments. */
internal object WechatCheckoutLog {
    private const val TAG = "LobsterCheckout"
    private val sequence = AtomicLong()
    private val fieldValue = Regex("[A-Za-z0-9_.:+-]{1,80}")
    private val statusFields = listOf("orderNo", "planId", "operation", "paymentStatus", "signStatus",
        "cancellationStatus", "cancellationReason", "fulfillmentStatus", "actionReason", "supportReference",
        "canPrepareSign", "canCancelPurchase", "replaceOrderNo", "purchaseReplaced", "firstChargeAmountFen", "signSessionExpiresAt", "nextPollAfterMs", "actionStatus",
        "renewalAmountFen", "purchasable", "unavailableReason", "serverTime")

    val enabled get() = BuildConfig.DEBUG
    private val environmentLabel get() = AppConfiguration.environment.name.lowercase(java.util.Locale.ROOT)

    fun safe(value: Any?): String = value?.toString()?.takeIf(fieldValue::matches) ?: "-"

    fun ui(event: String, orderNo: String?, planId: String? = null) {
        if (enabled) Log.i(TAG, "env=$environmentLabel ui=$event orderNo=${safe(orderNo)} planId=${safe(planId)}")
    }

    // Compare the exact UTF-8 path across the HTTP response and SDK request without exporting its token.
    private fun signingFields(appId: String, userName: String, path: String, type: Int): String {
        val fingerprint = MessageDigest.getInstance("SHA-256").digest(path.toByteArray(Charsets.UTF_8))
            .take(12).joinToString("") { "%02x".format(it) }
        return "appId=${safe(appId)} userName=${safe(userName)} miniProgramType=$type pathSha256Prefix=$fingerprint"
    }

    fun sdkRequest(appId: String, userName: String, path: String, type: Int) {
        if (enabled) Log.i(TAG, "env=$environmentLabel ui=sdk_send " + signingFields(appId, userName, path, type))
    }

    fun callbackTrace(event: String, details: () -> String) {
        if (enabled) Log.i(TAG, "env=$environmentLabel ui=$event ${details()}")
    }

    fun start(path: String, body: JSONObject?): String {
        val parts = path.split('/')
        val route = if (parts.first() == "orders" && parts.size > 1) {
            if (parts.last() == "action") "orders/{orderNo}/action" else "orders/{orderNo}"
        } else path
        val context = "env=$environmentLabel call=${sequence.incrementAndGet()} method=${if (body == null) "GET" else "POST"}" +
            " path=/api/payment/app/$route"
        Log.i(TAG, "$context begin orderNo=${safe(parts.getOrNull(1))} planId=${safe(body?.value("planId"))}" +
            " replaceOrderNo=${safe(body?.value("replaceOrderNo"))} requestId=${safe(body?.value("requestId"))}")
        return context
    }

    fun summary(path: String, data: JSONObject?): String {
        if (data == null) return ""
        fun fields(json: JSONObject, names: List<String>) =
            names.filter(json::has).joinToString(" ") { "$it=${safe(json.opt(it))}" }
        if (path != "plans") {
            val status = fields(data, statusFields)
            val action = data.optJSONObject("paymentAction") ?: return status
            val signing = signingFields(action.optString("appId"), action.optString("userName"),
                action.optString("path"), action.optInt("miniProgramType", -1))
            return "$status $signing " + fields(action, listOf("issuedAt", "firstLaunchBefore"))
        }
        val eligibility = data.optJSONObject("purchaseEligibility")
        val pending = eligibility?.optJSONObject("pendingPurchase")
        val plans = data.optJSONArray("plans")
        val items = (0 until (plans?.length() ?: 0).coerceAtMost(24)).mapNotNull { i ->
            plans?.optJSONObject(i)?.let { fields(it, listOf("planId", "purchasable", "upgradeable", "canReplacePendingPurchase", "unavailableReason", "upgradeUnavailableReason")) }
        }
        return "eligibility=[${eligibility?.let { fields(it, listOf("purchasable", "unavailableReason")) }.orEmpty()}] " +
            "pending=[${pending?.let { fields(it, statusFields) }.orEmpty()}] plans=${items.joinToString(" | ")}"
    }
}
