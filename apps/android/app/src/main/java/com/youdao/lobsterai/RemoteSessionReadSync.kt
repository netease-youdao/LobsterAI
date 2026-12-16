package com.youdao.lobsterai

import java.net.URLEncoder
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

internal object RemoteSessionReads {
    const val CAPABILITY = "session_reads_v1"
    const val CHANGED = "session.read.changed"
    val headers = mapOf("X-Remote-Session-Reads" to "1")
    // The server rejects the entire batch when even one cached ID is invalid.
    private val idPattern = Regex("[A-Za-z0-9_-]{1,64}")
    fun validId(id: String): Boolean = id.matches(idPattern)

    fun receipt(item: JSONObject, device: String? = null): RemoteReadReceipt? {
        fun id(key: String) = (item.opt(key) as? String)?.takeIf(::validId)
        return RemoteReadReceipt(device ?: id("deviceId") ?: return null,
            id("sessionId") ?: return null, id("runId") ?: return null)
    }
}

internal typealias RemoteReadPost = (String, JSONObject) -> JSONObject

/** All scheduling and state access runs on the serial read store. Only HTTP leaves that executor. */
internal class RemoteSessionReadSync(
    executor: Executor,
    private val post: RemoteReadPost,
    private val entries: () -> Map<String, RemoteSessionReadState.Entry>,
    private val apply: (List<RemoteReadReceipt>) -> Unit,
    private val network: CoroutineDispatcher = Dispatchers.IO,
    private val retryDelays: List<Long> = listOf(2_000, 8_000, 30_000),
) {
    private val scope = CoroutineScope(SupervisorJob() + executor.asCoroutineDispatcher())
    private val uploadLock = Mutex()
    private val uploading = mutableSetOf<RemoteReadReceipt>()
    private val deferred = mutableMapOf<RemoteReadReceipt, Job>()
    private var generation = 0
    private var reconciling = false
    private var reconcileAll = false
    private val checks = linkedSetOf<RemoteReadReceipt>()

    fun cancel() = scope.cancel()

    fun flush() {
        generation++
        deferred.values.forEach { it.cancel() }
        deferred.clear()
        entries().values.filter { it.pendingRead }.forEach { it.receipt?.let { receipt -> upload(receipt) } }
    }

    private fun pending(receipt: RemoteReadReceipt): Boolean {
        val current = entries()[receipt.sessionId] ?: return false
        return current.pendingRead && current.receipt == receipt
    }

    fun upload(receipt: RemoteReadReceipt, attempt: Int = 0) {
        if (!uploading.add(receipt)) return
        val started = generation
        scope.launch {
            try {
                uploadLock.withLock {
                    if (!pending(receipt)) return@withLock
                    val id = URLEncoder.encode(receipt.sessionId, "UTF-8").replace("+", "%20")
                    val done = request("/api/remote/v1/sessions/$id/read", JSONObject().put("runId", receipt.runId),
                        denied = true) { result ->
                        when (result.opt("accepted") as? Boolean) {
                            true -> true
                            false -> result.opt("retryable") == false
                            null -> false
                        }
                    }
                    if (!pending(receipt)) return@withLock
                    val retry = if (started == generation) attempt else 0
                    if (done == true) {
                        apply(listOf(receipt))
                    } else if (retry < retryDelays.size) {
                        // Back off outside the mutex so another session can still make progress.
                        deferred[receipt] = scope.launch {
                            delay(retryDelays[retry])
                            deferred.remove(receipt)
                            upload(receipt, retry + 1)
                        }
                    }
                }
            } finally {
                uploading.remove(receipt)
            }
        }
    }

    fun reconcile(receipts: Collection<RemoteReadReceipt>? = null) {
        if (receipts == null) reconcileAll = true else checks.addAll(receipts)
        if (reconciling) return
        reconciling = true
        scope.launch {
            try {
                do {
                    val unread = if (reconcileAll) {
                        entries().values.mapNotNull { if (it.unread) it.receipt else null }
                    } else checks.toList()
                    reconcileAll = false
                    checks.clear()
                    for ((device, group) in unread.groupBy { it.deviceId }) {
                        for (batch in group.chunked(100)) {
                            val matches = query(device, batch) ?: run {
                                delay(retryDelays.firstOrNull() ?: 0L)
                                query(device, batch)
                            }
                            if (!matches.isNullOrEmpty()) apply(matches)
                        }
                    }
                } while (reconcileAll || checks.isNotEmpty())
            } finally {
                reconciling = false
            }
        }
    }

    private suspend fun query(device: String, batch: List<RemoteReadReceipt>): List<RemoteReadReceipt>? {
        if (!RemoteSessionReads.validId(device)) return emptyList()
        val current = entries()
        val requested = batch.filter { receipt ->
            val entry = current[receipt.sessionId]
            entry != null && entry.unread && entry.receipt == receipt && RemoteSessionReads.validId(receipt.sessionId)
        }
        if (requested.isEmpty()) return emptyList()
        val body = JSONObject().put("deviceId", device).put("sessionIds", JSONArray(requested.map { it.sessionId }))
        return request("/api/remote/v1/session-reads/query", body, denied = emptyList()) { result ->
            val items = result.optJSONArray("items") ?: return@request null
            (0 until items.length()).mapNotNull { index ->
                val item = items.optJSONObject(index) ?: return@mapNotNull null
                if (item.has("deviceId") && item.opt("deviceId") != device) return@mapNotNull null
                RemoteSessionReads.receipt(item, device)?.takeIf { it in requested }
            }
        }
    }

    private suspend fun <T> request(path: String, body: JSONObject, denied: T, decode: (JSONObject) -> T?): T? =
        withContext(network) {
            try {
                decode(post(path, body))
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                // Lost access is terminal. Other failures leave the durable pending flag intact.
                if (RemoteCachePolicy.accessRevoked(error) || error is RemoteApiException && error.httpStatus == 410)
                    denied
                else null
            }
        }
}
