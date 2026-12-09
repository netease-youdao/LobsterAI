package com.youdao.lobsterai

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import org.json.JSONObject
import java.net.URL
import java.net.URLEncoder
import java.net.UnknownHostException
import java.io.IOException
import java.io.ByteArrayOutputStream
import okhttp3.*
import java.util.concurrent.TimeUnit
import com.youdao.lobsterai.auth.AuthSessionExpired

internal fun interface UsageApi { suspend fun get(path: String, query: Map<String, String>): JSONObject }
internal fun usageNeedsLogin(error: Throwable): Boolean = error is AuthSessionExpired || isBusinessAuthenticationRejected(error) ||
    (error is ProfileHttpException && error.code == -1 && error.message == "未登录")
internal data class UsageFailure(val key: String, val login: Boolean = false) {
    companion object {
        fun from(error: Throwable): UsageFailure = when {
            usageNeedsLogin(error) -> UsageFailure("login_expired", true)
            error is java.io.InterruptedIOException -> UsageFailure("timeout")
            error is UnknownHostException || error is IOException -> UsageFailure("network")
            else -> UsageFailure("failure")
        }
    }
}
/** Uses the existing account recovery/deduplicated JWT provider. Only GETs are retried. */
internal class UsageService(private val token: (Boolean, String?) -> String,
    private val baseUrl: URL = AppConfiguration.apiBaseUrl,
    private val log: (String) -> Unit = {}, private val client: OkHttpClient = sharedClient) : UsageApi {
    private val environmentScope = AppConfiguration.capture()
    companion object {
        private val sharedClient = OkHttpClient.Builder().connectTimeout(20,TimeUnit.SECONDS)
            .readTimeout(30,TimeUnit.SECONDS).callTimeout(35,TimeUnit.SECONDS)
            .followRedirects(false).followSslRedirects(false).build()
    }
    override suspend fun get(path: String, query: Map<String, String>): JSONObject = withContext(Dispatchers.IO) {
        environmentScope.requireCurrent()
        val access = token(false, null)
        try { request(path, query, access) } catch (error: Exception) {
            if (!usageNeedsLogin(error)) throw error
            ensureActive()
            request(path, query, token(true, access))
        }
    }
    private suspend fun request(path: String, query: Map<String, String>, token: String): JSONObject = suspendCancellableCoroutine { continuation ->
        environmentScope.requireCurrent()
        require(path.startsWith("/api/user/") && !path.contains(".."))
        val suffix = query.entries.joinToString("&") { URLEncoder.encode(it.key, "UTF-8") + "=" + URLEncoder.encode(it.value, "UTF-8") }
        val request = Request.Builder().url(businessUrl(baseUrl,path + if(suffix.isEmpty()) "" else "?$suffix"))
            .header("Authorization","Bearer $token").header("Accept","application/json")
            .header("Accept-Language",L10n.languageTag).get().build()
        val call=client.newCall(request)
        val start=System.nanoTime()
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object: Callback {
            override fun onFailure(call: Call,error: IOException) {
                log("Usage transport failed path=$path kind=${error.javaClass.simpleName}")
                continuation.resumeWith(Result.failure(error))
            }
            override fun onResponse(call: Call,response: Response) {
                val result=runCatching { response.use {
                    if(!continuation.isActive) throw CancellationException()
                    val raw=it.body?.byteStream()?.use { input ->
                        val bytes=ByteArrayOutputStream(); val buffer=ByteArray(8192)
                        while(true) {
                            if(!continuation.isActive) throw CancellationException()
                            val count=input.read(buffer); if(count<0) break
                            check(bytes.size()+count<=2_097_152) { "Usage response too large" }
                            bytes.write(buffer,0,count)
                        }; bytes.toString("UTF-8")
                    }.orEmpty()
                    environmentScope.requireCurrent()
                    val envelope=runCatching { JSONObject(raw) }.getOrNull()
                    val code=envelope?.optInt("code",-1) ?: -1
                    log("Usage request path=$path status=${it.code} code=$code elapsed_ms=${(System.nanoTime()-start)/1_000_000}")
                    if(!it.isSuccessful || code!=0) throw ProfileHttpException(it.code,envelope?.optString("message") ?: "Usage request failed",code)
                    envelope!!.getJSONObject("data")
                } }
                continuation.resumeWith(result)
            }
        })
    }
}

/** Owned by the screen's coroutine scope, never persisted; each account gets a new instance. */
internal class UsageState(val api: UsageApi, private val log: (String) -> Unit = {},
    private val today: () -> java.time.LocalDate = UsageCalendar::today) {
    var balance by mutableStateOf<UsageBalance?>(null); private set
    var stats by mutableStateOf<UsageStats?>(null); private set
    var days by mutableStateOf(emptyList<UsageDay>()); private set
    var records by mutableStateOf<UsageRecords?>(null); private set
    var sessions by mutableStateOf(emptyList<UsageGroup>()); private set
    var legacy by mutableStateOf(emptyList<UsageCall>()); private set
    var errors by mutableStateOf(emptyMap<UsageSection, UsageFailure>()); private set
    var pending by mutableStateOf(emptySet<UsageSection>()); private set
    var refreshing by mutableStateOf(false); private set
    var paging by mutableStateOf(false); private set
    var pagingUnlinked by mutableStateOf<Boolean?>(null); private set
    var pageErrors by mutableStateOf(emptyMap<Boolean, UsageFailure>()); private set
    var query: Map<String, String> = emptyMap(); private set
    var generation = 0; private set
    suspend fun refresh(sections: List<UsageSection> = UsageSection.entries) {
        if (refreshing || pending.isNotEmpty()) return
        refreshing = true; generation++
        val referenceDate = today()
        pending = sections.toSet()
        try {
            val updates = coroutineScope {
                sections.map { section -> async { fetchUpdate(section, referenceDate) } }.awaitAll()
            }
            androidx.compose.runtime.snapshots.Snapshot.withMutableSnapshot {
                errors = errors - sections.toSet()
                updates.forEach { update -> update() }
            }
        } finally {
            pending = emptySet()
            refreshing = false
        }
    }
    suspend fun retry(section: UsageSection) {
        if (refreshing || paging || section in pending) return
        if (section == UsageSection.RECORDS) generation++
        log("Usage retry section=$section")
        pending = pending + section
        errors = errors - section
        try { fetchUpdate(section, today()).invoke() }
        finally { pending = pending - section }
    }

    private suspend fun fetchUpdate(section: UsageSection, referenceDate: java.time.LocalDate): () -> Unit {
        try {
            when (section) {
                UsageSection.BALANCE -> {
                    val next = UsageParser.balance(api.get("/api/user/profile-summary", emptyMap()))
                    return { balance = next }
                }
                UsageSection.STATS -> {
                    val next = UsageParser.stats(api.get("/api/user/usage-stats", mapOf("pageSize" to "1")))
                    return { stats = next }
                }
                UsageSection.ACTIVITY -> {
                    val next = UsageCalendar.window(UsageParser.days(api.get("/api/user/token-activity", emptyMap())), referenceDate)
                    return { days = next }
                }
                UsageSection.RECORDS -> {
                    val nextQuery = UsageCalendar.recent(referenceDate)
                    val result = UsageParser.records(api.get("/api/user/usage-conversations", nextQuery))
                    return {
                        query = nextQuery
                        records = result
                        sessions = result.sessions.items
                        legacy = result.legacy.items
                        pageErrors = emptyMap()
                    }
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Exception) {
            val failure = UsageFailure.from(error)
            log("Usage failed section=$section kind=${error.javaClass.simpleName}")
            return { errors = errors + (section to failure) }
        }
    }
    suspend fun more(unlinked: Boolean) {
        val current = records ?: return
        if (!(if (unlinked) current.legacy.hasMore else current.sessions.hasMore)) return
        if (refreshing || pending.isNotEmpty() || paging) return
        val revision = generation
        paging = true; pagingUnlinked = unlinked; pageErrors = pageErrors - unlinked
        try {
            val result = UsageParser.records(api.get("/api/user/usage-conversations", query + mapOf(
                "snapshotId" to current.snapshot, "sessionPage" to (current.sessions.page + if (unlinked) 0 else 1).toString(),
                "legacyPage" to (current.legacy.page + if (unlinked) 1 else 0).toString())))
            if (revision != generation) { log("Usage stale page discarded"); return }
            val validPage = if(unlinked) result.legacy.isValidNextPage(current.legacy.page,
                result.legacy.items.any { item -> legacy.none { it.id == item.id } })
            else result.sessions.isValidNextPage(current.sessions.page,
                result.sessions.items.any { item -> sessions.none { it.id == item.id } })
            check(result.snapshot == current.snapshot && validPage) { "Usage page did not advance" }
            records = result
            if (unlinked) legacy = (legacy + result.legacy.items).distinctBy { it.id }
            else sessions = (sessions + result.sessions.items).distinctBy { it.id }
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { if (revision == generation) pageErrors = pageErrors + (unlinked to UsageFailure.from(error)) }
        finally { paging = false; pagingUnlinked = null }
    }
}
