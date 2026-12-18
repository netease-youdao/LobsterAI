package com.youdao.lobsterai

import java.util.UUID

/** Screen-local presentation only. Never saved or included in a command payload. */
internal data class RemoteLocalModelChanges(
    val notices: List<Notice> = emptyList(),
    private val pendingId: String? = null,
) {
    data class Selection(val ref: String, val source: String, val name: String) {
        fun matches(other: Selection) = ref == other.ref && source == other.source
    }
    data class Notice(
        val id: String, val previous: Selection, val next: Selection,
        val afterOrdinal: String, val latestUserId: String?,
    )

    private fun pendingNotice(latestUserId: String?) =
        notices.lastOrNull()?.takeIf { it.id == pendingId && it.latestUserId == latestUserId }

    fun cachedModelRequiringConfirmation(
        previous: Selection, next: Selection, latestUserId: String?, hasEarlierMessages: Boolean,
    ): Selection? {
        if (latestUserId == null && !hasEarlierMessages || previous.matches(next)) return null
        val cached = pendingNotice(latestUserId)?.previous ?: previous
        return cached.takeUnless { it.matches(next) }
    }

    fun record(previous: Selection, next: Selection, afterOrdinal: String, latestUserId: String?): RemoteLocalModelChanges {
        if (previous.matches(next)) return this
        val pending = pendingNotice(latestUserId)
        val original = pending?.previous ?: previous
        val remaining = if (pending == null) notices else notices.dropLast(1)
        if (original.matches(next)) return RemoteLocalModelChanges(remaining)
        val notice = Notice(UUID.randomUUID().toString(), original, next,
            pending?.afterOrdinal ?: afterOrdinal, latestUserId)
        return RemoteLocalModelChanges(remaining + notice, notice.id)
    }

    fun seal() = copy(pendingId = null)

    companion object {
        fun compareOrdinal(left: String, right: String): Int {
            val a = left.trimStart('0').ifEmpty { "0" }
            val b = right.trimStart('0').ifEmpty { "0" }
            return if (a.length != b.length) a.length.compareTo(b.length) else a.compareTo(b)
        }
    }
}
