package com.youdao.lobsterai

import android.app.Activity
import android.app.Application
import android.content.SharedPreferences
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import okhttp3.Call
import okhttp3.Request
import java.io.File
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/** Lightweight, fail-closed façade. Business callers never await analytics. */
internal object AppAnalytics {
    @Volatile private var runtime: AnalyticsRuntime? = null
    @Synchronized fun start(application: Application) = safely {
        if (BuildConfig.RLOG_ENABLED && runtime == null && InstallationConsent.create(application).accepted) {
            runtime = AnalyticsRuntime(application).also { it.install() }
        }
    }
    fun setUsageAnalyticsEnabled(application: Application, enabled: Boolean) = safely {
        RLogPreferences.create(application).setEnabled(enabled)
        // Apply immediately even when a background-thread preference notification is pending.
        runtime?.usagePreferenceChanged()
    }
    fun selectUser(user: LoginUser?) = safely { runtime?.selectUser(user?.ownerId) }
    fun environmentChanged() = safely { runtime?.environmentChanged() }
    fun authorized(owner: String, token: String, scope: EnvironmentScope, generation: Long) = safely {
        runtime?.authorized(owner, token, scope, generation)
    }
    fun record(action: RLogAction, vararg fields: Pair<String, Any>) = safely {
        val current = runtime ?: return@safely
        current.record(action, fields.associate { it.first to it.second.toString() })
    }
    fun begin(action: RLogAction, vararg fields: Pair<String, Any>): AnalyticsOperation = try {
        val current = runtime
        AnalyticsOperation(action, fields.associate { it.first to it.second.toString() }, current?.context(), current).also {
            it.record("start", "started")
        }
    } catch (_: Exception) { AnalyticsOperation() }
    /** Wrap one business attempt; exceptions and the returned value remain unchanged. */
    fun <T> measure(action: RLogAction, vararg fields: Pair<String, Any>, block: () -> T): T {
        val operation = begin(action, *fields)
        try {
            return block().also { operation.success() }
        } catch (error: Throwable) {
            operation.failure(error)
            throw error
        }
    }
    fun setting(key: String, old: String, new: String) {
        if (old != new) record(RLogAction.SETTINGS, "setting_key" to key, "old_value" to old, "new_value" to new)
    }
    fun reason(error: Throwable): String = when (error) {
        is java.util.concurrent.CancellationException, is InterruptedException -> "cancelled"
        is java.net.SocketTimeoutException -> "timeout"
        is java.net.UnknownHostException, is java.net.ConnectException -> "offline"
        is java.io.IOException -> "network"
        else -> "failed"
    }
    private inline fun safely(block: () -> Unit) { try { block() } catch (_: Exception) { } }
}

/** Frozen identity/environment at start, terminal stage emitted at most once. No Activity capture. */
internal class AnalyticsOperation(
    private val action: RLogAction = RLogAction.AUTH,
    private val fields: Map<String, String> = emptyMap(),
    private val context: RLogContext? = null,
    private val runtime: AnalyticsRuntime? = null,
) {
    private val id = UUID.randomUUID().toString()
    private val started = System.nanoTime()
    private val ended = AtomicBoolean(false)
    fun record(stage: String, outcome: String, vararg extra: Pair<String, Any>) {
        try {
            if (context == null || runtime == null || ended.get() || (stage == "end" && !ended.compareAndSet(false, true))) return
            runtime.deliver(RLogEvent(action, fields + extra.associate { it.first to it.second.toString() } + mapOf(
                "operation_id" to id, "stage" to stage, "outcome" to outcome,
                "duration_ms" to ((System.nanoTime() - started).coerceAtLeast(0) / 1_000_000).toString()), context))
        } catch (_: Exception) { }
    }
    fun success(vararg extra: Pair<String, Any>) = record("end", "success", *extra)
    fun loginSucceeded() {
        try {
            val fresh = runtime?.context() ?: return
            if (context == null || fresh.revision != context.revision || !ended.compareAndSet(false, true)) return
            runtime.deliver(RLogEvent(action, fields + mapOf("operation_id" to id, "stage" to "end", "outcome" to "success",
                "duration_ms" to ((System.nanoTime() - started).coerceAtLeast(0) / 1_000_000).toString()), fresh))
        } catch (_: Exception) { }
    }
    fun failure(error: Throwable) = record("end", if (AppAnalytics.reason(error) == "cancelled") "cancelled" else "failed", "reason_code" to AppAnalytics.reason(error))
}

internal class AnalyticsRuntime(
    private val app: Application,
    transport: RLogTransport = RLogHttpTransport(),
    installation: () -> RLogInstallation = { RLogInstallationStore(File(app.noBackupFilesDir, "rlog")).load(BuildConfig.RLOG_CHANNEL) },
) : Application.ActivityLifecycleCallbacks, AutoCloseable {
    private val lock = Any()
    private val consent = app.getSharedPreferences("lobster_installation_consent", Application.MODE_PRIVATE)
    private val usagePreferences = app.getSharedPreferences(RLogPreferences.FILE, Application.MODE_PRIVATE)
    private val usage = RLogPreferences(usagePreferences)
    private val identity = RLogIdentity()
    private var scope = AppConfiguration.capture()
    private var revision = 1L
    private var enabled = InstallationConsent.create(app).accepted && usage.enabled
    private var foreground = false
    private var activities = 0
    private var activeSince = 0L
    private var emittedStart = false
    private var accountRestored = false
    private val channel = BuildConfig.RLOG_CHANNEL.takeIf(RLogEvent::channel) ?: "unknown"
    private val reporter = RLogReporter(transport, installation, channel,
        { Log.i("LobsterAnalytics", "delivery reason=$it") })
    private val accountClient = rlogHttpClient()
    private val accountWorker = Executors.newSingleThreadExecutor { Thread(it, "lobster-rlog-identity").apply { isDaemon = true } }
    private var accountBusy = false
    private var accountCall: Call? = null
    private var requestedAt: Long? = null
    private val consentListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
        try { usagePreferenceChanged() } catch (_: Exception) { }
    }
    fun usagePreferenceChanged() = synchronized(lock) {
        val permitted = InstallationConsent.create(app).accepted && usage.enabled
        if (enabled != permitted) {
            enabled = permitted; revision++; cancelIdentityLocked(); identity.select(identity.owner, force = true)
            activeSince = if (enabled && foreground) SystemClock.elapsedRealtime() else 0L
            reporter.configure(enabled, foreground, revision)
            emitStartupIfNeeded()
        }
    }
    fun install() {
        consent.registerOnSharedPreferenceChangeListener(consentListener)
        usagePreferences.registerOnSharedPreferenceChangeListener(consentListener)
        app.registerActivityLifecycleCallbacks(this)
        reporter.configure(enabled, foreground, revision)
    }
    fun selectUser(owner: String?) = synchronized(lock) {
        if (identity.owner != owner) { identity.select(owner); cancelIdentityLocked() }
        // Keep account/lifecycle state current while opted out, without sending events.
        accountRestored = true
        emitStartupIfNeeded()
    }
    private fun emitStartupIfNeeded() {
        if (accountRestored && !emittedStart && enabled) {
            emittedStart = true
            record(RLogAction.APP_STARTED, emptyMap())
        }
    }
    fun environmentChanged() = synchronized(lock) {
        scope = AppConfiguration.capture(); revision++; cancelIdentityLocked(); identity.select(identity.owner, force = true)
        reporter.configure(enabled, foreground, revision)
    }
    fun context(): RLogContext? = synchronized(lock) {
        if (!enabled || !usage.enabled || scope !== AppConfiguration.capture() || !InstallationConsent.create(app).accepted) return null
        RLogContext(revision, identity.fields(SystemClock.elapsedRealtime()) + mapOf(
            "app_version" to BuildConfig.VERSION_NAME, "app_build" to BuildConfig.VERSION_CODE.toString(),
            "os_version" to Build.VERSION.RELEASE, "os_arch" to (Build.SUPPORTED_ABIS.firstOrNull() ?: "unknown"),
            "language" to if (L10n.languageTag.startsWith("zh")) "zh" else "en",
            "environment" to if (scope.environment == AppEnvironment.TEST) "test" else if (BuildConfig.DEBUG) "development" else "production",
            "is_simulator" to (Build.FINGERPRINT.startsWith("generic") || Build.FINGERPRINT.contains("emulator")).toString()))
    }
    fun record(action: RLogAction, fields: Map<String, String>) {
        val context = context() ?: return
        deliver(RLogEvent(action, fields, context))
    }
    fun deliver(event: RLogEvent) = synchronized(lock) {
        if (enabled && usage.enabled && revision == event.context.revision && scope === AppConfiguration.capture() &&
            InstallationConsent.create(app).accepted) {
            reporter.track(event)
            // Operation starts use deliver directly; trace them once, without payload or IDs.
            if (BuildConfig.DEBUG) try {
                val trace = when (event.action) {
                    RLogAction.INPUT -> event.fields["stage"] == "start"
                    RLogAction.NAVIGATION, RLogAction.MODEL, RLogAction.AGENT,
                    RLogAction.SETTINGS, RLogAction.RECOMMENDATION -> true
                    else -> false
                }
                if (trace) Log.d("LobsterRenderer", "Analytics call action=${event.action.wireName}")
            } catch (_: Exception) { /* Diagnostics must not affect delivery or business code. */ }
        }
    }
    private fun cancelIdentityLocked() { accountCall?.cancel(); accountCall = null; requestedAt = null }
    fun authorized(owner: String, token: String, requestScope: EnvironmentScope, loginGeneration: Long) = synchronized(lock) {
        val now = SystemClock.elapsedRealtime()
        if (context() == null || !foreground || identity.owner != owner || token.isBlank() || accountBusy ||
            requestScope !== scope || LoginGateway.sessionGeneration() != loginGeneration || requestedAt?.let { now - it < 300_000 } == true) return
        requestedAt = now; accountBusy = true
        val stamp = identity.generation; val epoch = revision
        accountWorker.execute {
            fun current(): Boolean = synchronized(lock) {
                enabled && usage.enabled && foreground && identity.generation == stamp && revision == epoch &&
                    scope === AppConfiguration.capture() && LoginGateway.sessionGeneration() == loginGeneration &&
                    InstallationConsent.create(app).accepted
            }
            fun read(path: String): org.json.JSONObject? {
                if (!current()) return null
                val call = accountClient.newCall(Request.Builder().url(java.net.URL(requestScope.apiBaseUrl, path))
                    .header("Authorization", "Bearer $token").header("Accept", "application/json").build())
                synchronized(lock) { accountCall = call }
                if (!current()) { call.cancel(); return null }
                return readRLogIdentity(call)
            }
            try {
                val profile = read("/api/user/profile")
                if (profile != null && current()) {
                    synchronized(lock) {
                        if (current()) identity.confirm(stamp, profile.opt("yid") as? String,
                            null, profile.optString("accountMode") == "enterprise", SystemClock.elapsedRealtime())
                    }
                    val subscription = read("/api/subscription")
                    synchronized(lock) {
                        if (current()) identity.confirm(stamp, profile.opt("yid") as? String,
                            subscription?.opt("subscriptionStatus") as? String, profile.optString("accountMode") == "enterprise", SystemClock.elapsedRealtime())
                    }
                }
            } catch (_: Exception) { /* Best effort: no auth refresh, business error, or raw response logging. */ }
            finally { synchronized(lock) { accountBusy = false; accountCall = null } }
        }
    }
    override fun onActivityStarted(activity: Activity) { try { synchronized(lock) {
        activities++
        if (!foreground) {
            foreground = true; activeSince = SystemClock.elapsedRealtime(); reporter.configure(enabled, true, revision)
            if (emittedStart) record(RLogAction.LIFECYCLE, mapOf("operation" to "foreground"))
        }
    } } catch (_: Exception) { } }
    override fun onActivityStopped(activity: Activity) { try { synchronized(lock) {
        activities = (activities - 1).coerceAtLeast(0)
        if (activities == 0 && !activity.isChangingConfigurations && foreground) {
            record(RLogAction.LIFECYCLE, mapOf("operation" to "background", "duration_ms" to (SystemClock.elapsedRealtime() - activeSince).coerceAtLeast(0).toString()))
            foreground = false; accountCall?.cancel(); reporter.configure(enabled, false, revision)
        }
    } } catch (_: Exception) { } }
    override fun close() {
        synchronized(lock) { enabled = false; revision++; cancelIdentityLocked(); reporter.close(); accountWorker.shutdownNow() }
        consent.unregisterOnSharedPreferenceChangeListener(consentListener)
        usagePreferences.unregisterOnSharedPreferenceChangeListener(consentListener)
        app.unregisterActivityLifecycleCallbacks(this)
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}

internal fun <T> AnalyticsOperation.result(result: Result<T>) {
    result.onSuccess { success() }.onFailure(::failure)
}
internal fun AnalyticsOperation.commandResult(result: Result<RemoteCommandResult>) {
    result.onSuccess {
        val status = it.status.takeIf { value -> value in setOf("queued", "pending", "accepted", "applied", "rejected", "expired", "failed", "running", "completed") } ?: "unknown"
        record("end", rlogCommandOutcome(status),
            "command_id" to it.id, "command_status" to status)
    }.onFailure(::failure)
}

/** Unrecognized server states must not inflate the acceptance funnel. */
internal fun rlogCommandOutcome(status: String): String = when (status) {
    "rejected", "expired", "failed" -> "rejected"
    "queued", "pending", "accepted", "applied", "running", "completed" -> "accepted"
    else -> "unknown"
}
