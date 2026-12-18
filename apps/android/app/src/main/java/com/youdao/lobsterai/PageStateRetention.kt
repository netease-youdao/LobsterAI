package com.youdao.lobsterai

/** One saved state per route, not per conversation/filter ever visited. No business data is stored here. */
internal object PageStateRetention {
    fun discardedKeys(keys: MutableMap<String, String>, route: String, key: String, accountChanged: Boolean): Set<String> {
        val discarded = if (accountChanged) keys.values.toMutableSet() else mutableSetOf()
        if (accountChanged) keys.clear()
        keys.put(route, key)?.takeIf { it != key }?.let(discarded::add)
        discarded.remove(key)
        return discarded
    }
}
