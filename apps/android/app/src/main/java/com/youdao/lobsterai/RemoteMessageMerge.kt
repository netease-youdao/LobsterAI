package com.youdao.lobsterai

/** Snapshot refresh keeps explicitly paged older history and full reference bodies. */
internal object RemoteMessageMerge {
    fun snapshot(current: List<RemoteMessageItem>, page: RemoteMessagePage, preserveHistory: Boolean = true): List<RemoteMessageItem> {
        val incoming = page.items
        if (incoming.isEmpty()) return if (preserveHistory && !page.beforeCursor.isNullOrBlank()) current else emptyList()
        val firstOrdinal = firstByDisplayOrdinal(incoming)!!
        val boundary = firstOrdinal.displayOrdinal ?: firstOrdinal.ordinal
        val older = if (!preserveHistory || page.beforeCursor.isNullOrBlank()) emptyList() else current.filter {
            numericOrder(it.displayOrdinal ?: it.ordinal, boundary) == -1
        }
        return merge(older + current.filter { old -> incoming.any { it.id == old.id } }, incoming, preferIncoming = true)
    }

    fun hasContinuousHistory(
        current: List<RemoteMessageItem>, page: RemoteMessagePage, historyLoaded: Boolean,
    ): Boolean {
        if (!historyLoaded || page.beforeCursor.isNullOrBlank()) return false
        val boundary = firstByDisplayOrdinal(page.items) ?: return false
        return current.any { it.id == boundary.id }
    }

    private fun firstByDisplayOrdinal(items: List<RemoteMessageItem>) = items.reduceOrNull { best, next ->
        if (compareDecimal(next.displayOrdinal ?: next.ordinal, best.displayOrdinal ?: best.ordinal) < 0) next else best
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
            if (previous == null || revision == 1 || (revision == 0 &&
                ((!item.isReference && previous.isReference) || (preferIncoming && item.isReference == previous.isReference)))) {
                byId[item.id] = item
            }
        }
        return byId.values.sortedWith(messageOrder)
    }

    val messageOrder = compareBy<RemoteMessageItem, String>(::compareDecimal) { it.displayOrdinal ?: it.ordinal }
        .thenComparator { a, b -> compareDecimal(a.ordinal, b.ordinal) }
        .thenBy { it.isReference || it.role != "user" }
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
