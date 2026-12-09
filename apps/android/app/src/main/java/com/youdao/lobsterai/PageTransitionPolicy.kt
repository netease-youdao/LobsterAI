package com.youdao.lobsterai

internal enum class PageMotion { NONE, FORWARD, BACK, RESET }

/** Presentation direction only; this is not a navigation stack or business router. */
internal object PageTransitionPolicy {
    fun resolve(from: String, to: String, accountChanged: Boolean = false, fromSearchDetail: Boolean = false, toSearchDetail: Boolean = false): PageMotion {
        if (accountChanged) return PageMotion.RESET
        if (from == to) return PageMotion.NONE
        if (to == "TASK_SEARCH") return if (fromSearchDetail) PageMotion.BACK else PageMotion.FORWARD
        if (from == "TASK_SEARCH") return if (toSearchDetail) PageMotion.FORWARD else PageMotion.BACK
        if (to == "AGENT_SETTINGS") return PageMotion.FORWARD
        if (from == "AGENT_SETTINGS") return PageMotion.BACK
        if (from == "PROFILE" && to == "SESSIONS") return PageMotion.FORWARD
        if (from == "SESSIONS" && to == "PROFILE") return PageMotion.BACK
        if (to == "LEGAL_DOCUMENT") return PageMotion.FORWARD
        if (from == "LEGAL_DOCUMENT") return PageMotion.BACK
        // My is pushed over its conversation source, irrespective of numeric depth.
        if (from in setOf("SESSION_DETAIL", "CLOUD_DETAIL") && to == "PROFILE") return PageMotion.FORWARD
        if (from == "PROFILE" && to in setOf("SESSION_DETAIL", "CLOUD_DETAIL")) return PageMotion.BACK
        // Purchase can be opened from a conversation as well as My.
        if (to == "PROFILE_PURCHASE") return PageMotion.FORWARD
        if (from == "PROFILE_PURCHASE") return PageMotion.BACK
        if (from.startsWith("LOGIN_") && !to.startsWith("LOGIN_") && to != "HOME") return PageMotion.RESET
        val oldDepth = depth(from) ?: return PageMotion.RESET
        val newDepth = depth(to) ?: return PageMotion.RESET
        return when {
            newDepth > oldDepth -> PageMotion.FORWARD
            newDepth < oldDepth -> PageMotion.BACK
            else -> PageMotion.RESET
        }
    }

    private fun depth(route: String): Int? = when (route) {
        "HOME" -> 0
        "PROFILE", "DEVICES", "SESSIONS", "TASK_SEARCH", "LOGIN_METHOD" -> 1
        "PROFILE_PURCHASE", "PROFILE_LANGUAGE", "PROFILE_FONT_SIZE", "PROFILE_PRIVACY",
        "PROFILE_PRICING", "PROFILE_USAGE", "PROFILE_BILLING", "PROFILE_STORAGE", "PROFILE_HELP",
        "PROFILE_ABOUT", "ACCOUNT_CLOSURE", "SESSION_DETAIL", "CLOUD_DETAIL", "LOGIN_PHONE" -> 2
        "PROFILE_USAGE_ACTIVITY", "PROFILE_FEEDBACK", "LOGIN_CODE" -> 3
        else -> null
    }
}
