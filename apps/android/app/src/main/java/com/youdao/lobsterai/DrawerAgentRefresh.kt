package com.youdao.lobsterai

/** Replace an expanded preview atomically, after enough fresh pages have arrived. */
internal object DrawerAgentRefresh {
    fun load(visibleCount: Int, fetch: (String?) -> RemoteSessionPage): RemoteSessionPage {
        var page = fetch(null)
        val items = page.items.toMutableList()
        val seen = mutableSetOf<String>()
        while (items.distinctBy { it.id }.size < visibleCount) {
            val cursor = page.nextCursor ?: break
            if (!seen.add(cursor)) break
            page = fetch(cursor)
            items += page.items
        }
        return RemoteSessionPage(items.distinctBy { it.id }, page.nextCursor?.takeUnless { it in seen })
    }
}
