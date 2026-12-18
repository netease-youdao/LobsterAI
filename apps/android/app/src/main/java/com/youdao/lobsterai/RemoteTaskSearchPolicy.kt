package com.youdao.lobsterai

/** Mirrors desktop: 100 title matches plus Agent matches within 100 recent tasks. */
internal object RemoteTaskSearchPolicy {
    private val whitespace = Regex("\\s+")

    fun tokens(query: String): List<String> =
        query.trim().takeIf { it.isNotEmpty() }?.split(whitespace).orEmpty()

    fun select(items: List<RemoteSessionSummary>, query: String): List<RemoteSessionSummary> {
        val recent = items.sortedWith(compareByDescending<RemoteSessionSummary> { it.updatedAt }.thenBy { it.id })
        val tokens = tokens(query)
        if (tokens.isEmpty()) return recent.take(100)
        val titles = recent.filter { session ->
            tokens.all { session.title.contains(it, ignoreCase = true) }
        }.take(100)
        val agents = recent.take(100).filter { session ->
            tokens.all { token ->
                session.title.contains(token, ignoreCase = true) ||
                    session.agentName.orEmpty().contains(token, ignoreCase = true)
            }
        }
        return (titles + agents).distinctBy { it.id }
    }
}
