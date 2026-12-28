package com.youdao.lobsterai

import org.json.JSONObject
import java.time.Instant

internal data class TurnTokenDetails(
    val input: Int, val read: Int, val write: Int, val output: Int,
    val sessionTpsTenths: Int?, val estimates: Map<String, String>?, val period: String?,
) {
    val total get() = input.toLong() + read + write + output
}

internal data class TurnCreditsDisplay(
    val amount: String?,
    val formattedValue: String,
    val statusLabel: String,
    val details: TurnTokenDetails? = null,
)

internal data class RemoteTurnUsage(val amount: String?, val status: String, val mediaPending: Boolean, val raw: String,
    val details: TurnTokenDetails? = null) {
    val formattedAmount: String? get() = amount?.let { if (status == "partial") "≥$it" else it }
    val statusLabel: String get() = when {
        mediaPending || status == "pending" -> "统计中"
        status == "failed" -> "统计未完成"
        status == "partial" -> "部分统计"
        else -> "已统计"
    }
    val display: TurnCreditsDisplay
        get() = TurnCreditsDisplay(amount, formattedAmount ?: statusLabel, statusLabel, details)
}

internal data class CloudTurnUsage(
    val billingScope: String,
    val status: String,
    val displayCreditsUsed: String?,
    val details: TurnTokenDetails? = null,
) {
    val needsRefresh: Boolean get() = status == "pending" || status == "partial"

    fun shouldDisplay(runIsTerminal: Boolean): Boolean = when (status) {
        "settled", "partial" -> displayCreditsUsed != null
        "pending" -> runIsTerminal
        else -> false
    }

    val statusLabel: String
        get() = when (status) {
            "pending" -> "统计中"
            "partial" -> "部分统计"
            "settled" -> "已统计"
            else -> ""
        }

    val formattedAmount: String?
        get() = displayCreditsUsed?.let { if (status == "partial") "≥$it" else it }

    fun display(runIsTerminal: Boolean): TurnCreditsDisplay? {
        if (!shouldDisplay(runIsTerminal)) return null
        return TurnCreditsDisplay(displayCreditsUsed, formattedAmount ?: statusLabel, statusLabel, details)
    }
}

internal object RemoteTaskCredits {
    private val amount = Regex("^(0|[1-9][0-9]{0,11})\\.[0-9]{2}$")
    fun validAmount(value: String) = amount.matches(value)
    private fun JSONObject.strictString(key: String): String = (get(key) as? String) ?: error("Invalid string")
    private fun JSONObject.strictInt(key: String): Int = (get(key) as? Int) ?: error("Invalid integer")
    private fun JSONObject.strictBoolean(key: String): Boolean = (get(key) as? Boolean) ?: error("Invalid boolean")
    private fun date(value: String) = runCatching { Instant.parse(value) }.isSuccess
    private fun details(turn: JSONObject, amount: String?): TurnTokenDetails? = runCatching {
        if (amount == null) return null
        val data = turn.optJSONObject("details") ?: return null
        fun count(key: String) = data.strictInt(key).also { require(it >= 0) }
        val raw = data.optJSONObject("estimates")
        val costs = raw?.let {
            listOf("uncachedInput", "cacheRead", "cacheWrite", "output", "cacheSavings").associateWith { key ->
                it.strictString(key).also { value -> require(validAmount(value)) }
            }
        }
        TurnTokenDetails(count("uncachedInputTokens"), count("cacheReadTokens"), count("cacheWriteTokens"),
            count("outputTokens"), (data.opt("sessionTpsTenths") as? Int)?.takeIf { it > 0 },
            costs, raw?.optString("pricingPeriod")).takeIf { it.total > 0 }
    }.getOrNull()

    fun cloudTurn(value: JSONObject?): CloudTurnUsage? = runCatching {
        val v = value ?: return null
        require(v.strictInt("schemaVersion") == 1 && v.strictString("source") == "cloud_ledger")
        val scope = v.strictString("billingScope")
        val status = v.strictString("status")
        require(scope in setOf("personal", "enterprise"))
        require(status in setOf("pending", "partial", "settled", "unavailable"))
        val fee = if (v.isNull("displayCreditsUsed")) null else v.strictString("displayCreditsUsed")
        when (status) {
            "settled", "partial" -> require(fee != null && validAmount(fee))
            "pending", "unavailable" -> require(fee == null)
        }
        CloudTurnUsage(scope, status, fee, details(v, fee))
    }.getOrNull()
    fun turn(value: JSONObject?): RemoteTurnUsage? = runCatching {
        val v = value ?: return null
        require(v.strictInt("schemaVersion") == 1 && v.strictString("source") == "desktop_ledger_snapshot")
        require(v.strictString("status") in setOf("pending", "settled", "partial", "failed"))
        require(v.strictString("billingScope") in setOf("personal", "enterprise", "unknown"))
        val fee = if (v.isNull("displayCreditsUsed")) null else v.strictString("displayCreditsUsed")
        require(fee == null || validAmount(fee))
        val count = v.strictInt("requestCount"); val failed = v.strictInt("failedRequestCount")
        require(count >= 0 && failed in 0..count && date(v.strictString("updatedAt")))
        RemoteTurnUsage(fee, v.strictString("status"), v.strictBoolean("mediaPending"), v.toString(), details(v, fee))
    }.getOrNull()
    fun task(value: JSONObject?): String? = runCatching {
        val v = value ?: return null
        require(v.strictInt("schemaVersion") == 1 && v.strictString("source") == "desktop_ledger_snapshot")
        require(v.strictString("sourceVersion").matches(Regex("^[1-9][0-9]{0,18}$")))
        require(v.strictString("scope") == "local_session_turns" && v.strictString("coverage") in setOf("complete", "partial", "unavailable"))
        val totals = v.getJSONArray("totals"); require(totals.length() <= 2)
        val scopes = mutableSetOf<String>()
        for (i in 0 until totals.length()) {
            val t = totals.getJSONObject(i); val scope = t.strictString("billingScope")
            require(scope in setOf("personal", "enterprise") && scopes.add(scope) && validAmount(t.strictString("displayCreditsUsed")))
        }
        val count = v.strictInt("totalTurnCount"); require(count >= 0)
        for (key in listOf("knownTurnCount", "pendingTurnCount", "unavailableTurnCount")) require(v.strictInt(key) in 0..count)
        val reasons = v.getJSONArray("reasons"); require(reasons.length() <= 6)
        val seen = mutableSetOf<String>()
        for (i in 0 until reasons.length()) { val reason = (reasons.get(i) as? String ?: error("Invalid reason"))
            require(reason in setOf("missing_usage", "pending_usage", "duplicate_attribution", "scan_limit", "unknown_scope", "invalid_usage") && seen.add(reason)) }
        require(date(v.strictString("updatedAt"))); v.toString()
    }.getOrNull()
    fun newer(current: String?, incoming: String?): String? {
        if (incoming == null) return current
        if (current == null) return incoming
        return if ((RemoteSessionReadState.compare(JSONObject(current).optString("sourceVersion"), JSONObject(incoming).optString("sourceVersion")) ?: 0) >= 0) current else incoming
    }
    fun responseUsage(messages: List<RemoteMessageItem>, byAssistant: Map<String, RemoteTurnUsage>): RemoteTurnUsage? =
        messages.asReversed().firstNotNullOfOrNull { byAssistant[it.id] }

    fun byAssistantID(items: List<RemoteMessageItem>): Map<String, RemoteTurnUsage> {
        val result = mutableMapOf<String, RemoteTurnUsage>(); var user: RemoteMessageItem? = null; var assistant: String? = null
        fun flush() { val usage = user?.turnUsage; val id = assistant; if (usage != null && id != null) result[id] = usage }
        for (item in items.sortedWith { a, b -> RemoteSessionReadState.compare(a.displayOrdinal ?: a.ordinal, b.displayOrdinal ?: b.ordinal) ?: 0 }) {
            if (item.isReference) { user = null; assistant = null; continue }
            if (item.role == "user") { flush(); user = item; assistant = null }
            else if (item.role == "assistant" && user != null && (item.blocks.isEmpty() || item.blocks.any { it.type in setOf("text", "markdown", "error", "artifact", "attachment") })) assistant = item.id
        }
        flush(); return result
    }
}
