package com.youdao.lobsterai

import android.content.Context
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** Foreground and login are occurrences. SDK callbacks, business reads and retries only deliver them. */
internal object AndroidAttribution {
    const val INSTALLATION_HEADER = "X-Lobster-Attribution-Installation"
    private val retrySeconds = longArrayOf(2, 15, 60, 300)
    private val worker = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "lobster-attribution").apply { isDaemon = true }
    }
    private val http by lazy { rlogHttpClient() }

    private class Bearer(val owner: String, val token: String, val scope: EnvironmentScope, val generation: Long) {
        fun current() = scope === AppConfiguration.capture() && generation == LoginGateway.sessionGeneration()
    }
    @Volatile private var bearer: Bearer? = null
    private var awaitingLogin: String? = null
    private var cachedInstallationId: String? = null
    private var retry: ScheduledFuture<*>? = null

    @Volatile var selectedOwner: String? = null
    // Process lifecycle coalesces configuration changes and activity transitions.
    private var startedApp: Context? = null

    @Synchronized fun start(context: Context) {
        if (startedApp != null) return
        val app = context.applicationContext
        startedApp = app
        observeAttributionStarts(ProcessLifecycleOwner.get().lifecycle) { foreground ->
            record(app, selectedOwner, foreground)
        }
    }

    fun observe(context: Context, owner: String?) = record(context, owner, foreground = false)

    private fun record(context: Context, owner: String?, foreground: Boolean) {
        val app = context.applicationContext
        val at = System.currentTimeMillis()
        val scope = AppConfiguration.capture()
        if (!attributionPermitted(app)) return
        worker.execute {
            runCatching {
                if (!attributionPermitted(app)) return@runCatching
                pending(app, scope).record(at, owner?.let(::ownerKey) ?: AttributionObservationQueue.ANONYMOUS, foreground, firstOpenAt(app))
                restartDelivery(app, scope)
            }
        }
    }

    @Synchronized fun loggedIn(context: Context, owner: String) {
        // The account SDK can complete before the server creates the business account.
        if (bearer?.let { it.owner == owner && it.current() } == true) observe(context, owner)
        else awaitingLogin = owner
    }

    // A successful business exchange supplies the credential. Attribution never initiates a
    // login, refresh or logout, and neither a cookie nor an account ID goes on the wire.
    @Synchronized fun authorized(context: Context, owner: String, token: String, scope: EnvironmentScope, generation: Long) {
        if (scope !== AppConfiguration.capture() || generation != LoginGateway.sessionGeneration()) return
        val previous = bearer
        if (previous?.scope === scope && previous.generation == generation && previous.token == token && previous.owner == owner) return
        bearer = Bearer(owner, token, scope, generation)
        if (awaitingLogin == owner) {
            awaitingLogin = null
            observe(context, owner)
        } else {
            wakeDelivery(context.applicationContext, scope)
        }
    }

    @Synchronized fun forgetBearer() {
        bearer = null
        awaitingLogin = null
        startedApp?.let { wakeDelivery(it, AppConfiguration.capture()) }
    }

    @Synchronized private fun installationId(app: Context): String = cachedInstallationId
        ?: RLogInstallationStore(File(app.noBackupFilesDir, "attribution")).load(BuildConfig.UMENG_CHANNEL).uuid
            .also { cachedInstallationId = it }

    private fun pending(app: Context, scope: EnvironmentScope) = AttributionObservationQueue(
        app.getSharedPreferences("attribution_${installationId(app)}_${scope.environment.name}", Context.MODE_PRIVATE))

    private fun firstOpenAt(app: Context) =
        InstallationConsent.installTime(app)?.let { InstallationConsent.create(app).firstOpenAt(it) }

    private fun ownerKey(owner: String) = MessageDigest.getInstance("SHA-256").digest(owner.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }

    fun taskAttribution(context: Context, owner: String?): TaskAttribution? {
        val app = context.applicationContext
        if (owner == null || owner != selectedOwner || !attributionPermitted(app)) return null
        val scope = AppConfiguration.capture()
        val generation = LoginGateway.sessionGeneration()
        return TaskAttribution(scope, owner, allowed = { scope === AppConfiguration.capture() &&
            selectedOwner == owner && LoginGateway.sessionGeneration() == generation && attributionPermitted(app) },
            installation = { installationId(app) })
    }

    private fun restartDelivery(app: Context, scope: EnvironmentScope) {
        if (scope !== AppConfiguration.capture()) return
        retry?.cancel(false)
        deliver(app, scope, attempt = 0)
    }

    private fun wakeDelivery(app: Context, scope: EnvironmentScope) {
        worker.execute { runCatching { restartDelivery(app, scope) } }
    }

    private fun deliver(app: Context, scope: EnvironmentScope, attempt: Int) {
        if (scope !== AppConfiguration.capture() || !attributionPermitted(app)) return
        val queue = pending(app, scope)
        val entries = queue.entries()
        if (entries.isEmpty()) return
        val firstOpen = firstOpenAt(app)
        val identifierGeneration = BusinessUmengIds.generation
        val source = OaidSource.device
        val vendorOaid = if (source == OaidSource.UMENG) null else DeviceOaid.read(app, source) {
            scope === AppConfiguration.capture() && identifierGeneration == BusinessUmengIds.generation &&
                attributionPermitted(app)
        }
        var needsRetry = false
        for (entry in entries) {
            if (scope !== AppConfiguration.capture() || !attributionPermitted(app)) return
            // An account attempt can span an opt-out before its installation-only fallback.
            if (identifierGeneration != BusinessUmengIds.generation) return
            val cached = BusinessUmengIds.cached(app)
            val ids = if (source == OaidSource.UMENG) cached else cached.copy(oaid = vendorOaid)
            val credential = bearer?.takeIf { it.scope === scope && it.current() && it.owner == selectedOwner &&
                ownerKey(it.owner) == entry.owner && !businessJWTNeedsRefresh(it.token) }
            val result = queue.deliver(entry, firstOpen, ids, hasCredential = credential != null) { authenticated ->
                val token = if (authenticated) credential?.token else null
                when {
                    scope !== AppConfiguration.capture() || !attributionPermitted(app) ||
                        identifierGeneration != BusinessUmengIds.generation -> ObservationDelivery.UNAVAILABLE
                    authenticated && (credential == null || !credential.current() || bearer !== credential ||
                        selectedOwner != credential.owner) -> ObservationDelivery.UNAUTHORIZED
                    else -> send(androidObservationRequest(scope, installationId(app), firstOpen, entry.observedAt, ids, token, entry.foreground))
                }
            }
            when (result) {
                ObservationDelivery.UNAUTHORIZED -> continue // A fresh business credential wakes the worker.
                ObservationDelivery.REJECTED -> {
                    // Server time may lag the device. Keep the occurrence and allow later ones through.
                    needsRetry = true
                    continue
                }
                ObservationDelivery.UNAVAILABLE -> {
                    needsRetry = true
                    break
                }
                ObservationDelivery.ACCEPTED -> if (ids.oaid == null) needsRetry = true
            }
        }
        if (needsRetry && attempt < retrySeconds.size) {
            retry = worker.schedule({ runCatching { deliver(app, scope, attempt + 1) } },
                retrySeconds[attempt], TimeUnit.SECONDS)
        }
    }

    private fun send(request: Request): ObservationDelivery = runCatching {
        http.newCall(request).execute().use { response ->
            when {
                response.code == 401 -> ObservationDelivery.UNAUTHORIZED
                response.code == 400 -> ObservationDelivery.REJECTED
                !response.isSuccessful -> ObservationDelivery.UNAVAILABLE
                JSONObject(response.peekBody(8192).string()).optInt("code", -1) == 0 -> ObservationDelivery.ACCEPTED
                else -> ObservationDelivery.REJECTED
            }
        }
    }.getOrDefault(ObservationDelivery.UNAVAILABLE)
}

internal fun observeAttributionStarts(lifecycle: Lifecycle, record: (foreground: Boolean) -> Unit) {
    // On first consent, addObserver can replay ON_START for an already visible app.
    var alreadyStarted = lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    lifecycle.addObserver(object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
            record(!alreadyStarted)
            alreadyStarted = false
        }
    })
}

internal class TaskAttribution(private val scope: EnvironmentScope, private val owner: String,
                               private val allowed: () -> Boolean, private val installation: () -> String?) {
    companion object {
        const val JOURNAL_SOURCE = "userSubmissionSourceV1"
    }

    fun installationId(requestScope: EnvironmentScope, authenticatedOwner: String?): String? {
        if (scope !== requestScope || owner != authenticatedOwner || !allowed()) return null
        // An optional header must never make a task fail if UUID storage is unavailable.
        return runCatching(installation).getOrNull()?.takeIf { allowed() }
    }

    /** Local metadata for a new user-initiated write, outside the idempotent business body. */
    fun journalSource(journal: String, route: String, body: String): String? =
        installationId(scope, owner)?.let { fingerprint(it, journal, route, body) }

    /** Recompute with the current installation, account and journal namespace at each HTTP attempt. */
    fun forReplay(source: String, currentJournal: () -> String, route: String, body: String) =
        TaskAttribution(scope, owner, allowed) {
            installation()?.takeIf { source == fingerprint(it, currentJournal(), route, body) }
        }

    private fun fingerprint(id: String, journal: String, route: String, body: String): String =
        JSONArray(listOf(JOURNAL_SOURCE, id, owner, scope.environment.name, journal, route, body))
            .toString().toByteArray(Charsets.UTF_8).cloudHash()
}

internal fun androidObservationRequest(scope: EnvironmentScope, installationId: String, firstOpenAt: Long?,
                                      observedAt: Long, ids: BusinessIdentifiers, accessToken: String?, foreground: Boolean = false): Request {
    val body = JSONObject().put("installationId", installationId)
        .put("firstOpenAt", firstOpenAt ?: JSONObject.NULL).put("observedAt", observedAt)
        .put("oaid", ids.oaid).put("umid", ids.umid)
    if (foreground) body.put("observationType", "foreground")
    return Request.Builder().url(URL(scope.apiBaseUrl, "/api/attribution/android/observation"))
        .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType()))
        .apply { if (accessToken != null) header("Authorization", "Bearer $accessToken") }
        .build()
}
