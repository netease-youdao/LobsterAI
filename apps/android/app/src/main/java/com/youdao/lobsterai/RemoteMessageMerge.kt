package com.youdao.lobsterai

/** Snapshot refresh keeps explicitly paged older history and full reference bodies. */
internal object RemoteMessageMerge {
    fun snapshot(current: List<RemoteMessageItem>, page: RemoteMessagePage, preserveHistory: Boolean = true,
                 headVerified: Boolean = false): List<RemoteMessageItem> {
        // A raw sequence without a committed replay position is not sufficient evidence
        // to delete existing rows. The detail may still verify it against its in-memory head.
        if (!headVerified && current.isNotEmpty() && page.historySeq != null && page.snapshotSeq == null) return current
        val incoming = page.items
        if (incoming.isEmpty()) return if (preserveHistory && !page.beforeCursor.isNullOrBlank()) current else emptyList()
        if (!preserveHistory) return merge(emptyList(), incoming)
        val boundary = incoming.minWithOrNull(messageOrder)!!
        val ids = incoming.mapTo(hashSetOf()) { it.id }
        val retained = current.filter { it.id in ids ||
            (!page.beforeCursor.isNullOrBlank() && messageOrder.compare(it, boundary) < 0) }
        return merge(retained, incoming, preferIncoming = true)
    }

    fun hasContinuousHistory(
        current: List<RemoteMessageItem>, page: RemoteMessagePage, historyLoaded: Boolean,
    ): Boolean {
        if (!historyLoaded || page.beforeCursor.isNullOrBlank()) return false
        val boundary = page.items.minWithOrNull(messageOrder) ?: return false
        return current.any { it.id == boundary.id && messageOrder.compare(it, boundary) == 0 }
    }

    fun history(current: List<RemoteMessageItem>, page: RemoteMessagePage): List<RemoteMessageItem> =
        merge(current, page.items)

    fun readView(current: List<RemoteMessageItem>, page: RemoteMessagePage): List<RemoteMessageItem> =
        merge(current, page.items, preferIncoming = true)

    private fun merge(current: List<RemoteMessageItem>, incoming: List<RemoteMessageItem>,
                      preferIncoming: Boolean = false): List<RemoteMessageItem> {
        val byId = LinkedHashMap<String, RemoteMessageItem>()
        current.forEach { byId[it.id] = it }
        incoming.forEach { item ->
            val previous = byId[item.id]
            val revision = previous?.let { numericOrder(item.revision, it.revision) }
            if (revision == 0 && item.status == "streaming" && previous != null &&
                previous.status.isNotBlank() && previous.status != "streaming") return@forEach
            if (previous == null || revision == 1 || (revision == 0 &&
                ((!item.isReference && previous.isReference) || (preferIncoming && item.isReference == previous.isReference)))) {
                byId[item.id] = item
            }
        }
        return byId.values.sortedWith(messageOrder)
    }

    val messageOrder = compareBy<RemoteMessageItem, String>(::compareDecimal) { it.displayOrdinal ?: it.ordinal }
        // The server cursor uses (effective display ordinal, business id), never role or creation order.
        .thenBy { it.id }

    private fun compareDecimal(a: String, b: String): Int {
        numericOrder(a, b)?.let { return it }
        if (isDecimal(a)) return -1
        if (isDecimal(b)) return 1
        return a.compareTo(b)
    }

    private fun isDecimal(value: String) = value.isNotEmpty() && value.all(Char::isDigit)

    fun numericOrder(a: String, b: String): Int? {
        if (!isDecimal(a) || !isDecimal(b)) return null
        val left = a.trimStart('0').ifEmpty { "0" }
        val right = b.trimStart('0').ifEmpty { "0" }
        return left.length.compareTo(right.length).takeUnless { it == 0 } ?: left.compareTo(right).compareTo(0)
    }
}
