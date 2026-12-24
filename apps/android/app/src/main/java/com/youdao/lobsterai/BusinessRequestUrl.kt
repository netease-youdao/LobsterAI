package com.youdao.lobsterai

import android.content.Context
import android.os.SystemClock
import com.umeng.commonsdk.UMConfigure
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.net.URL

/** Opt in at first-party HTTP call sites. Signed URLs, login and telemetry use their own transports. */
internal fun businessUrl(base: URL, path: String): URL {
    val url = URL(base, path)
    if (AppEnvironment.entries.none { it.apiBaseUrl.host == url.host }) return url
    return businessUrl(url.toExternalForm().toHttpUrl()).toUrl()
}

internal fun businessUrl(url: HttpUrl): HttpUrl {
    if (url.scheme != "https" || url.port != 443 || url.username.isNotEmpty() || url.password.isNotEmpty() ||
        AppEnvironment.entries.none { it.apiBaseUrl.host == url.host } ||
        url.pathSegments.firstOrNull() != "api" || url.pathSegments.getOrNull(1) == "auth") return url
    val ids = BusinessUmengIds.current()
    return appendBusinessQuery(url, ids.umid, ids.oaid)
}

internal fun appendBusinessQuery(url: HttpUrl, umid: String?, oaid: String?): HttpUrl =
    url.newBuilder().apply {
        setQueryParameter("client_platform", "android")
        setQueryParameter("app_version", BuildConfig.VERSION_NAME)
        setQueryParameter("app_channel", BuildConfig.UMENG_CHANNEL)
        for ((name, raw) in listOf("umid" to umid, "umoaid" to oaid)) {
            val value = usableIdentifier(raw)
            if (value != null)
                setQueryParameter(name, value)
            else removeAllQueryParameters(name)
        }
    }.build()

private fun usableIdentifier(raw: String?): String? = raw?.trim()?.takeIf {
    it.isNotEmpty() && !it.equals("null", true) && !it.equals("unknown", true) &&
        !(it.startsWith("__") && it.endsWith("__")) && it.any { ch -> ch != '0' && ch != '-' } && it.none(Char::isISOControl)
}

internal fun allowedOaid(raw: String?, limited: Boolean): String? =
    if (limited) null else usableIdentifier(raw)?.takeIf { it.length <= 128 }

internal data class BusinessIdentifiers(val umid: String? = null, val oaid: String? = null)

internal object BusinessUmengIds {
    private val scope = CoroutineScope(Dispatchers.IO)
    private val cache = BusinessIdentifierCache(SystemClock::elapsedRealtime) { read -> scope.launch { read() } }
    @Volatile private var initializedApp: Context? = null

    fun afterSdkInit(context: Context) {
        initializedApp = context.applicationContext
    }

    fun current(): BusinessIdentifiers = initializedApp?.let(::cached) ?: BusinessIdentifiers()

    // Dedicated vendor IDs belong only to the current observation, never the business URL cache.
    // Only a fully initialized Umeng installation has a UMID.
    fun cached(app: Context): BusinessIdentifiers = cache.lookup(
        permitted = { attributionPermitted(app) },
        readUmid = if (initializedApp != null) ({ UMConfigure.getUMIDString(app) }) else null,
        readOaid = if (OaidSource.device == OaidSource.UMENG) {
            { receive -> UMConfigure.getOaid(app, receive) }
        } else null,
    )

    val generation: Long get() = cache.generation
    fun clear() = cache.clear()
}

internal class BusinessIdentifierCache(private val elapsedRealtime: () -> Long, private val execute: (() -> Unit) -> Unit) {
    private var ids = BusinessIdentifiers()
    private var nextLookup = 0L
    @Volatile var generation = 0L
        private set

    @Synchronized fun clear() {
        generation++
        ids = BusinessIdentifiers()
        nextLookup = 0L
    }

    @Synchronized fun lookup(permitted: () -> Boolean, readUmid: (() -> String?)?,
                             readOaid: (((String?) -> Unit) -> Unit)?): BusinessIdentifiers {
        val stamp = generation
        if (!active(stamp, permitted)) return BusinessIdentifiers()
        val now = elapsedRealtime()
        if (((readUmid != null && ids.umid == null) || (readOaid != null && ids.oaid == null)) && now >= nextLookup) {
            nextLookup = now + 60_000
            execute {
                if (readUmid != null && active(stamp, permitted)) {
                    val umid = usableIdentifier(runCatching(readUmid).getOrNull())?.takeIf { it.length <= 256 }
                    update(stamp, permitted) { it.copy(umid = umid) }
                }
                if (readOaid != null && active(stamp, permitted)) runCatching {
                    readOaid { value ->
                        update(stamp, permitted) { it.copy(oaid = allowedOaid(value, limited = false)) }
                    }
                }
            }
        }
        return ids
    }

    @Synchronized private fun active(stamp: Long, permitted: () -> Boolean): Boolean {
        if (stamp != generation) return false
        if (permitted()) return true
        clear()
        return false
    }

    @Synchronized private fun update(stamp: Long, permitted: () -> Boolean, change: (BusinessIdentifiers) -> BusinessIdentifiers) {
        if (active(stamp, permitted)) ids = change(ids)
    }
}
