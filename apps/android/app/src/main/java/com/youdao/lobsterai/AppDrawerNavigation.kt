package com.youdao.lobsterai

/** Shared sidebar destinations; a history drill-down keeps native back semantics. */
internal object AppDrawerNavigation {
    fun showsMenu(route: String, detailFromHistory: Boolean = false): Boolean =
        route in setOf("HOME", "SCHEDULES", "DEVICES") ||
            route == "SESSION_DETAIL" && !detailFromHistory

    fun selectedMenu(route: String, detailFromHistory: Boolean = false): String? = when (route) {
        "HOME", "SCHEDULES", "SESSIONS", "DEVICES" -> route
        "SESSION_DETAIL" -> if (detailFromHistory) "SESSIONS" else null
        else -> null
    }

    /** Matches iOS conversationClosed(): only leave when viewing detail, returning to its origin. */
    fun sessionDetailClosedRoute(currentRoute: String, detailBackRoute: String): String =
        if (currentRoute != "SESSION_DETAIL") currentRoute
        else detailBackRoute.takeUnless { it == "SESSION_DETAIL" } ?: "HOME"
}
