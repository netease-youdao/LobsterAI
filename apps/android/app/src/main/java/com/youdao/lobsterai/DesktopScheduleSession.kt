package com.youdao.lobsterai

import android.content.SharedPreferences
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

internal class DesktopProblem(val code: Int) : Exception()

/** Journal only target/operation identifiers and timestamps. A missing reply can never cause a second POST. */
internal class DesktopScheduleSession(
    private val client: RemoteDevicesClient,
    private val device: RemoteDesktop,
    private val journal: SharedPreferences,
    private val report: (String?) -> Unit,
) {
    private val namespace = checkNotNull(client.activityTimingNamespace)
    private val epoch = client.connectionEpoch

    suspend fun <T> read(block: () -> T): T = runInterruptible(Dispatchers.IO) {
        fun verify() {
            if (namespace != client.activityTimingNamespace || epoch != client.connectionEpoch ||
                !client.desktopSchedulesSupported) throw CancellationException("Desktop connection changed")
        }
        verify()
        block().also { verify() }
    }

    private fun prefix(access: DesktopAccess, read: Boolean = false): String {
        val binding = checkNotNull(access.binding)
        val parts = listOf(namespace, device.id, device.grantId.orEmpty(), binding.id, binding.version, binding.epoch)
        val scope = parts.joinToString("") { "${it.length}:$it" }
        return (if (read) "r-" else "w-") + UUID.nameUUIDFromBytes(scope.toByteArray())
    }

    suspend fun pending(access: DesktopAccess): Map<String, String> = read {
        val scope = prefix(access) + "/"
        journal.all.entries.filter { it.key.startsWith(scope) && it.value is String }
            .associate { it.key.removePrefix(scope) to it.value as String }
    }

    suspend fun execute(access: DesktopAccess, intent: JSONObject): JSONObject {
        val request = DesktopScheduleWire.request(access, intent)
        val id = request.getString("operationId")
        val reading = request.getString("type") in DesktopScheduleWire.reads
        val key = prefix(access, reading) + "/" + if (reading) "read" else request.field("scheduleId").orEmpty()
        val start = Instant.parse(request.getString("issuedAt"))
        read {
            if (!reading && journal.contains(key)) throw DesktopProblem(PENDING)
            check(journal.edit().putString(key, "$id|${start.toEpochMilli()}").commit())
        }
        val initial = try {
            read { client.submitDesktopSchedule(device.id, request) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Only a definitive rejection before admission may release the write lock.
            if (e is RemoteApiException && e.httpStatus in setOf(400, 401, 403, 409, 413, 422, 429)
                && e.code > 0 && e.code != 47006) {
                forget(key, id)
                throw e
            }
            null
        }
        return resolve(key, id, initial, reading)
    }

    suspend fun reconcile(access: DesktopAccess, target: String, entry: String, manual: Boolean): JSONObject {
        val id = entry.substringBefore('|')
        val issued = Instant.ofEpochMilli(entry.substringAfter('|').toLong())
        if (!manual && checkNotNull(access.clock).now > issued.plusSeconds(86400)) throw DesktopProblem(PENDING)
        return resolve(prefix(access) + "/" + target, id, null, false)
    }

    private suspend fun forget(key: String, id: String) = read {
        if (journal.getString(key, null)?.substringBefore('|') == id) check(journal.edit().remove(key).commit())
    }

    private suspend fun resolve(key: String, id: String, initial: JSONObject?, reading: Boolean): JSONObject {
        val deadline = System.nanoTime() + (if (reading) 32 else 62) * 1_000_000_000L
        var data = initial
        var receipt: DesktopReceipt? = null
        var wait = 1000L
        try {
            while (true) {
                val next = try {
                    val envelope = data ?: read { client.desktopScheduleReceipt(id) }
                    data = null
                    DesktopReceipt(envelope, id, reading)
                } catch (e: RemoteApiException) {
                    if (e.httpStatus != 429) throw e
                    delay(e.retryAfterMs?.toLong()?.takeIf { it > 0 } ?: wait)
                    if (System.nanoTime() >= deadline) throw e
                    continue
                }
                if (receipt == null || next.version >= receipt.version) receipt = next
                if (receipt.final) {
                    if (!reading) forget(key, id)
                    if (!receipt.success) throw DesktopProblem(receipt.code ?: EXPIRED)
                    return receipt.result ?: if (reading) throw DesktopProblem(47306) else JSONObject()
                }
                if (receipt.status == "reconciling" || System.nanoTime() >= deadline) {
                    throw DesktopProblem(if (reading) EXPIRED else PENDING)
                }
                report(receipt.status)
                // A receipt event is an explicit completion hint. Without one honor the polling interval.
                withTimeoutOrNull(receipt.retry ?: wait) {
                    client.desktopScheduleSignals.first { it.deviceId == device.id && it.operationId == id }
                }
                wait = (wait * 2).coerceAtMost(8000)
            }
        } finally {
            if (reading) forget(key, id)
            report(null)
        }
    }

    companion object {
        const val PENDING = -51
        const val EXPIRED = -52
    }
}
