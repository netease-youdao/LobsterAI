package com.youdao.lobsterai

/** Replace an expanded preview atomically, after enough fresh pages have arrived. */
internal object DrawerAgentRefresh {
    fun load(visibleCount: Int, fetch: (String?) -> RemoteSessionPage): RemoteSessionPage {
        var page = fetch(null)
        val items = linkedMapOf<String, RemoteSessionSummary>()
        page.items.forEach { items.putIfAbsent(it.id, it) }
        val seen = mutableSetOf<String>()
        while (items.size < visibleCount) {
            val cursor = page.nextCursor ?: break
            if (!seen.add(cursor)) break
            page = fetch(cursor)
            page.items.forEach { items.putIfAbsent(it.id, it) }
        }
        return RemoteSessionPage(items.values.toList(), page.nextCursor?.takeUnless { it in seen })
    }
}
