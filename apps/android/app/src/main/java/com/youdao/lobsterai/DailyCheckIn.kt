package com.youdao.lobsterai

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

internal data class DailyCheckInDescriptor(val code: String, val revision: Int) {
    companion object {
        fun parse(json: JSONObject): DailyCheckInDescriptor {
            require(json.getString("activityType") == "daily_check_in")
            require(json.getString("templateKey") == "native_daily_check_in_v1")
            val code = json.getString("activityCode")
            val revision = json.getInt("configRevision")
            require(Regex("^[a-z0-9][a-z0-9_-]{2,63}$").matches(code) && revision > 0)
            return DailyCheckInDescriptor(code, revision)
        }
    }
}
internal data class DailyCheckInContext(val descriptor: DailyCheckInDescriptor, val active: Boolean,
    val authenticated: Boolean, val claimed: Boolean, val completed: Boolean,
    val allowsClaim: Boolean, val reward: BigDecimal, val day: String) {
    val visible get() = active && !completed
    val claimable get() = visible && authenticated && !claimed && allowsClaim
    companion object {
        fun parse(json: JSONObject): DailyCheckInContext {
            val state = json.getJSONObject("state")
            val reward = BigDecimal(state.get("rewardCredits").toString())
            require(reward > BigDecimal.ZERO)
            val actions = json.getJSONArray("actions")
            return DailyCheckInContext(DailyCheckInDescriptor(json.getString("activityCode"), json.getInt("configRevision")),
                json.getString("lifecycleState") == "active", json.getBoolean("authenticated"),
                state.getBoolean("claimedToday"), state.getBoolean("completed"),
                (0 until actions.length()).any { actions.getString(it) == "check_in" }, reward,
                Instant.parse(json.getString("serverTime")).atZone(ZoneId.of(state.getString("timezone"))).toLocalDate().toString())
        }
    }
}
internal data class DailyCheckInFeedback(val key: String, val credits: BigDecimal? = null, val days: Long? = null,
    val id: String = UUID.randomUUID().toString())
internal fun checkInValidityDays(start: String, end: String): Long? = runCatching {
    val seconds = java.time.Duration.between(Instant.parse(start), Instant.parse(end)).toMillis() / 1000.0
    if (seconds <= 0) null else maxOf(1, kotlin.math.floor(seconds / 86400 + 0.5).toLong())
}.getOrNull()
internal fun checkInCredits(value: BigDecimal): String = value.setScale(2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
internal fun checkInNeedsLogin(error: Throwable): Boolean = usageNeedsLogin(error) || (error as? ProfileHttpException)?.code == 51102
internal enum class CheckInOutcome { NONE, BALANCE_CHANGED, LOGIN }
internal interface DailyCheckInApi {
    suspend fun request(path: String, query: Map<String, String> = emptyMap(), body: JSONObject? = null): JSONObject
}

/** Main-thread state. Each instance belongs to one account/session/environment. */
internal class DailyCheckInState(private val api: DailyCheckInApi, private val isCurrent: () -> Boolean = { true }) {
    var context by mutableStateOf<DailyCheckInContext?>(null); private set
    var loading by mutableStateOf(false); private set
    var claiming by mutableStateOf(false); private set
    var loadFailed by mutableStateOf(false); private set
    var needsLogin by mutableStateOf(false); private set
    var feedback by mutableStateOf<DailyCheckInFeedback?>(null); private set
    // Home is opt-in only after a successful eligibility response. Retain that
    // confirmed state during refresh/claim so the entry does not flicker.
    val showsHomeBanner: Boolean
        get() = context?.claimable == true && !loadFailed && !needsLogin
    // Keep the gift visible while refreshing already confirmed eligibility.
    val showsLoadingIndicator: Boolean
        get() = claiming || (loading && context == null)
    private var generation = 0
    private var pendingKey: String? = null
    private var pendingContext: DailyCheckInContext? = null
    fun invalidate() {
        generation++; context = null; loading = false; claiming = false; loadFailed = false
        needsLogin = false; feedback = null; pendingKey = null; pendingContext = null
    }
    fun showAlreadyClaimed() {
        if (isCurrent() && context?.claimed == true) feedback = DailyCheckInFeedback("already_claimed")
    }
    fun dismissFeedback() { feedback = null }
    fun showLoadFailure() { feedback = DailyCheckInFeedback("load_failed") }
    private fun valid(stamp: Int) = stamp == generation && isCurrent()
    suspend fun refresh() {
        if (loading || claiming || !isCurrent()) return
        val stamp = generation
        loading = true; loadFailed = false
        try {
            // Compatibility contract shared with iOS/macOS. Host still comes from AppConfiguration.
            val slot = api.request("/api/client-activities/slot", mapOf("placement" to "desktop_sidebar",
                "clientVersion" to "2026.10.23", "containerApiVersion" to "2", "platform" to "darwin"))
            if (!valid(stamp)) return
            if (slot.getString("slotState") != "available" || slot.isNull("activity")) {
                context = null; pendingKey = null; needsLogin = false
                return
            }
            val descriptor = DailyCheckInDescriptor.parse(slot.getJSONObject("activity"))
            val next = DailyCheckInContext.parse(api.request("/api/client-activities/${descriptor.code}/context",
                mapOf("configRevision" to descriptor.revision.toString())))
            if (!valid(stamp)) return
            require(next.descriptor == descriptor)
            if (pendingContext?.descriptor != next.descriptor || pendingContext?.day != next.day || next.claimed) pendingKey = null
            context = next; needsLogin = !next.authenticated
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            checkInDiagnostic("failure type=${error.javaClass.simpleName}")
            if (valid(stamp)) { context = null; loadFailed = true; needsLogin = checkInNeedsLogin(error) }
        } finally { if (valid(stamp)) loading = false }
    }
    suspend fun claim(entry: String = "drawer"): CheckInOutcome {
        val current = context ?: return CheckInOutcome.NONE
        if (!current.claimable || loading || claiming || !isCurrent()) return CheckInOutcome.NONE
        val analytics = AppAnalytics.begin(RLogAction.CHECK_IN, "operation" to "claim", "entry" to entry)
        val stamp = generation
        claiming = true; feedback = null; needsLogin = false
        val key = pendingKey ?: UUID.randomUUID().toString()
        pendingKey = key; pendingContext = current
        var refresh = false
        val outcome = try {
            val response = api.request("/api/client-activities/${current.descriptor.code}/actions/check_in",
                body = JSONObject().put("configRevision", current.descriptor.revision).put("idempotencyKey", key).put("payload", JSONObject()))
            if (!valid(stamp)) return CheckInOutcome.NONE
            val next = DailyCheckInContext.parse(response.getJSONObject("context"))
            require(next.descriptor == current.descriptor)
            val result = response.getJSONObject("result")
            val credits = BigDecimal(result.get("creditsGranted").toString())
            require(credits >= BigDecimal.ZERO)
            context = next; pendingKey = null
            feedback = DailyCheckInFeedback("received", credits, checkInValidityDays(result.getString("claimedAt"), result.getString("expiresAt")))
            analytics.success()
            CheckInOutcome.BALANCE_CHANGED
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            checkInDiagnostic("failure type=${error.javaClass.simpleName}")
            if (!valid(stamp)) return CheckInOutcome.NONE
            if (checkInNeedsLogin(error)) {
                analytics.record("end", "login_required")
                needsLogin = true; pendingKey = null
                CheckInOutcome.LOGIN
            } else {
                refresh = true
                when ((error as? ProfileHttpException)?.code) {
                    51104 -> {
                        analytics.record("end", "already_claimed")
                        feedback = DailyCheckInFeedback("received", current.reward)
                        context = null; pendingKey = null
                        CheckInOutcome.BALANCE_CHANGED
                    }
                    51100, 51101 -> { analytics.record("end", "unavailable"); context = null; pendingKey = null; CheckInOutcome.NONE }
                    else -> {
                        analytics.record("end", "failed")
                        if ((error as? ProfileHttpException)?.code == 51106) { context = null; pendingKey = null }
                        feedback = DailyCheckInFeedback("failed")
                        CheckInOutcome.NONE
                    }
                }
            }
        } finally { if (valid(stamp)) claiming = false }
        if (refresh) refresh()
        return if (valid(stamp)) outcome else CheckInOutcome.NONE
    }
}
