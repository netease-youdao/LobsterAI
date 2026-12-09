package com.youdao.lobsterai

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject

internal data class AccountClosureRisk(val name: String, val tips: List<String>, val iconUrl: String?) {
    companion object {
        fun decodeList(raw: String): List<AccountClosureRisk> {
            val envelope = JSONObject(raw)
            require(envelope.get("code") == 0)
            val risks = envelope.getJSONArray("data")
            require(risks.length() > 0)
            return (0 until risks.length()).map { index ->
                val item = risks.getJSONObject(index)
                val name = item.get("name") as String
                require(name.isNotBlank())
                val tips = item.getJSONArray("tips")
                val iconUrl = (item.opt("icon") as? String)?.toHttpUrlOrNull()
                    ?.takeIf { it.isHttps }?.toString()
                AccountClosureRisk(name, (0 until tips.length()).map { tips.get(it) as String }, iconUrl)
            }
        }
    }
}

internal data class LobsterClosureEligibility(val hasCredits: Boolean, val hasSubscription: Boolean) {
    val reasonKey: String? get() = when {
        hasCredits && hasSubscription -> "closure.lobster_both_reason"
        hasCredits -> "closure.lobster_credits_reason"
        hasSubscription -> "closure.lobster_subscription_reason"
        else -> null
    }
    companion object {
        fun from(credits: java.math.BigDecimal?, status: String): LobsterClosureEligibility {
            require(credits != null && credits.signum() >= 0)
            require(status in listOf("active", "free", "expired", "cancelled"))
            return LobsterClosureEligibility(credits.signum() > 0, status == "active")
        }
    }
}
internal enum class ClosurePhase { LOADING, READY, BLOCKED, SUBMITTING, SUCCESS, FAILED }
internal enum class ClosureResult { SUCCESS, BLOCKED, FAILURE }
internal fun closureResult(code: Int) = when (code) { 0 -> ClosureResult.SUCCESS; 2005 -> ClosureResult.BLOCKED; else -> ClosureResult.FAILURE }

/** Activity-scoped state survives rotation and opening the legal document. */
internal class AccountClosureModel(application: Application) : AndroidViewModel(application) {
    val state = AccountClosureState(
        currentOwner = { AccountStore(application).read()?.ownerId },
        request = { owner, checkOnly, callback -> LoginGateway.accountClosure(application, owner, checkOnly, callback) },
        fetchEligibility = { owner, callback -> LoginGateway.closureEligibility(application, owner, callback) },
        clearSession = {
            runCatching { LoginGateway.logout(application) }
            AccountStore(application).clear()
            AppAnalytics.selectUser(null)
        },
    )
}

internal class AccountClosureState(
    private val currentOwner: () -> String?,
    private val request: (String, Boolean, (Result<String>) -> Unit) -> Unit,
    private val clearSession: () -> Unit,
    private val fetchEligibility: (String, (Result<LobsterClosureEligibility>) -> Unit) -> Unit,

) {
    var phase by mutableStateOf(ClosurePhase.LOADING); private set
    var risks by mutableStateOf(emptyList<AccountClosureRisk>()); private set
    var lobsterEligibility by mutableStateOf<LobsterClosureEligibility?>(null); private set
    var sharedAccountBlocked by mutableStateOf(false); private set
    var accepted by mutableStateOf(false)
    var message by mutableStateOf<String?>(null); private set
    var agreementPrompt by mutableStateOf(0); private set
    var confirmation by mutableStateOf(0)
    var owner: String? = null; private set
    private var generation = 0

    fun start(account: LoginUser) {
        if (phase == ClosurePhase.SUBMITTING) return
        lobsterEligibility = null; sharedAccountBlocked = false
        owner = account.ownerId
        val stamp = ++generation
        accepted = false; confirmation = 0; message = null; risks = emptyList(); phase = ClosurePhase.LOADING
        request(account.ownerId, true) { result ->
            if (generation != stamp) return@request
            if (currentOwner() != owner) { fail("closure.changed_error"); return@request }
            result.fold(onSuccess = { raw ->
                runCatching { AccountClosureRisk.decodeList(raw) }.onSuccess {
                    risks = it
                    fetchEligibility(account.ownerId) { eligibility ->
                        if (generation != stamp) return@fetchEligibility
                        if (currentOwner() != owner) { fail("closure.changed_error"); return@fetchEligibility }
                        eligibility.onSuccess { lobsterEligibility = it; phase = ClosurePhase.READY }
                            .onFailure { fail("closure.network_error") }
                    }
                }.onFailure { fail("closure.network_error") }
            }, onFailure = { fail(if (it is AccountClosureChanged) "closure.changed_error" else "closure.network_error") })
        }
    }
    private fun fail(key: String) { message = key; phase = ClosurePhase.FAILED }
    fun confirm(): Boolean {
        if (phase != ClosurePhase.READY) return false
        if (currentOwner() != owner) { fail("closure.changed_error"); return false }
        if (!accepted) { message = "closure.accept_error"; agreementPrompt++; return false }
        message = null
        if (lobsterEligibility == null) { message = "closure.network_error"; return false }
        if (lobsterEligibility?.reasonKey != null) { phase = ClosurePhase.BLOCKED; return false }
        return true
    }
    fun submit() {
        confirmation = 0
        if (!confirm()) return
        phase = ClosurePhase.SUBMITTING
        fetchEligibility(checkNotNull(owner)) { result ->
            if (currentOwner() != owner) { fail("closure.changed_error"); return@fetchEligibility }
            result.onSuccess {
                lobsterEligibility = it
                if (it.reasonKey != null) phase = ClosurePhase.BLOCKED else performClose()
            }.onFailure { phase = ClosurePhase.READY; message = "closure.network_error" }
        }
    }
    private fun performClose() {
        val analytics = AppAnalytics.begin(RLogAction.AUTH, "operation" to "close_account")
        request(checkNotNull(owner), false) { result ->
            if (currentOwner() != owner) { fail("closure.changed_error"); return@request }
            result.fold(onSuccess = { raw ->
                val outcome = runCatching {
                    val code = JSONObject(raw).get("code") as Number
                    require(code.toDouble() == code.toInt().toDouble())
                    closureResult(code.toInt())
                }.getOrDefault(ClosureResult.FAILURE)
                analytics.record("end", if (outcome == ClosureResult.FAILURE) "failed" else outcome.name.lowercase(java.util.Locale.ROOT))
                when (outcome) {
                    ClosureResult.SUCCESS -> {
                        // Clear persisted authentication even if the Activity has been recreated.
                        clearSession()
                        phase = ClosurePhase.SUCCESS
                    }
                    ClosureResult.BLOCKED -> { sharedAccountBlocked = true; phase = ClosurePhase.BLOCKED }
                    ClosureResult.FAILURE -> { phase = ClosurePhase.READY; message = "closure.network_error" }
                }
            }, onFailure = {
                analytics.failure(it)
                if (it is AccountClosureChanged) fail("closure.changed_error")
                else { phase = ClosurePhase.READY; message = "closure.network_error" }
            })
        }
    }
}
