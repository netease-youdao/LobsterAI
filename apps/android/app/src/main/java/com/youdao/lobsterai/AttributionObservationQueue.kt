package com.youdao.lobsterai

import android.content.SharedPreferences
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId

internal enum class ObservationDelivery { ACCEPTED, UNAUTHORIZED, REJECTED, UNAVAILABLE }

/** Each file belongs to one installation and environment. The key fixes the occurrence
 * time and owner. Legacy integer values are ordinary observations with delivery progress. */
internal class AttributionObservationQueue(private val prefs: SharedPreferences) {
    companion object {
        const val ANONYMOUS = "anonymous"
        private const val WITH_OAID = 2
        private const val MAX_PENDING = 64
        private val BEIJING = ZoneId.of("Asia/Shanghai")
        private fun beijingDate(at: Long) = Instant.ofEpochMilli(at).atZone(BEIJING).toLocalDate()
    }

    data class Entry(val key: String, val sent: Int, val foreground: Boolean = false, val installationSent: Int = -1) {
        val observedAt = key.substringBefore('_').toLong()
        val owner = key.substringAfter('_')
        fun isNextDayForeground(firstOpenAt: Long?) = foreground && firstOpenAt != null &&
            beijingDate(observedAt) == beijingDate(firstOpenAt).plusDays(1)
    }

    private fun decode(key: String, value: Any?): Entry = when (value) {
        is Int -> Entry(key, value)
        else -> JSONObject(value as String).let {
            Entry(key, it.getInt("sent"), it.optString("observationType") == "foreground", it.getInt("installationSent"))
        }
    }

    private fun save(edit: SharedPreferences.Editor, entry: Entry) {
        if (entry.foreground) {
            edit.putString(entry.key, JSONObject().put("observationType", "foreground").put("sent", entry.sent)
                .put("installationSent", entry.installationSent).toString())
        } else edit.putInt(entry.key, entry.sent)
        check(edit.commit())
    }

    fun entries() = prefs.all.map { (key, value) -> decode(key, value) }.sortedBy { it.observedAt }

    fun record(at: Long, owner: String, foreground: Boolean, firstOpenAt: Long?) {
        val key = "${at}_$owner"
        val rows = prefs.all
        val existing = rows[key]?.let { decode(key, it) }
        if (existing != null && (existing.foreground || !foreground)) return
        val edit = prefs.edit()
        if (existing == null && rows.size >= MAX_PENDING) {
            val pending = entries()
            val reserved = pending.firstOrNull { it.isNextDayForeground(firstOpenAt) }
            edit.remove(pending.first { it != reserved }.key)
        }
        // Promote a same-millisecond ordinary observation even if its old payload was acknowledged.
        save(edit, Entry(key, sent = -1, foreground = foreground))
    }

    fun deliver(entry: Entry, firstOpenAt: Long?, ids: BusinessIdentifiers, hasCredential: Boolean,
                send: (authenticated: Boolean) -> ObservationDelivery): ObservationDelivery {
        val progress = when {
            ids.oaid != null -> WITH_OAID
            ids.umid != null -> 1
            else -> 0
        }
        fun attempt(authenticated: Boolean): ObservationDelivery {
            val installationOnly = entry.owner != ANONYMOUS && !authenticated
            val sent = if (installationOnly) maxOf(entry.sent, entry.installationSent) else entry.sent
            if (sent >= progress) return ObservationDelivery.ACCEPTED
            val result = send(authenticated)
            if (result == ObservationDelivery.ACCEPTED) {
                val edit = prefs.edit()
                val updated = if (installationOnly) entry.copy(installationSent = progress) else entry.copy(sent = progress)
                if (updated.sent >= 0 && maxOf(updated.sent, updated.installationSent) == WITH_OAID) {
                    check(edit.remove(entry.key).commit())
                } else save(edit, updated)
            }
            return result
        }
        if (entry.owner == ANONYMOUS) return attempt(authenticated = false)
        if (hasCredential) {
            val result = attempt(authenticated = true)
            if (result != ObservationDelivery.UNAUTHORIZED) return result
        }
        // A missing or rejected account credential must not block installation-level D1 evidence.
        return if (entry.isNextDayForeground(firstOpenAt)) attempt(authenticated = false) else ObservationDelivery.UNAUTHORIZED
    }
}
