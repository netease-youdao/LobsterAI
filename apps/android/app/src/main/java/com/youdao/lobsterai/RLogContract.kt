package com.youdao.lobsterai

/** Stable analytics values, independent of UI enum names and user-provided labels. */
internal object RLogContract {
    fun page(screen: String): String = when (screen) {
        "HOME" -> "new_task"
        "PROFILE" -> "profile"
        "PROFILE_BILLING" -> "billing"
        "PROFILE_USAGE", "PROFILE_USAGE_ACTIVITY" -> "usage"
        "PROFILE_PRICING" -> "modelPricing"
        "PROFILE_STORAGE" -> "storage"
        "PROFILE_HELP" -> "help"
        "TASK_SEARCH" -> "search"
        "AGENT_SETTINGS" -> "agent_settings"
        "PROFILE_PURCHASE" -> "purchase"
        "PROFILE_LANGUAGE" -> "language"
        "PROFILE_FONT_SIZE" -> "fontSize"
        "PROFILE_PRIVACY" -> "privacy"
        "PROFILE_FEEDBACK" -> "feedback"
        "PROFILE_ABOUT" -> "about"
        "ACCOUNT_CLOSURE" -> "accountClosure"
        "DEVICES" -> "devices"
        "SESSIONS" -> "history"
        "SESSION_DETAIL" -> "conversation"
        "CLOUD_DETAIL" -> "cloud_conversation"
        "LEGAL_DOCUMENT" -> "legal_document"
        "LOGIN_METHOD" -> "login_method"
        "LOGIN_PHONE" -> "login_phone"
        "LOGIN_CODE" -> "login_code"
        else -> "unknown"
    }

    fun connectionStatus(value: String?): String =
        value?.takeIf { it in setOf("online", "offline", "unknown") } ?: "unknown"

    fun font(followsSystem: Boolean, step: Int): String =
        if (followsSystem) "system" else step.coerceIn(0, 4).toString()

    fun agentKind(kind: String?): String =
        kind?.takeIf { it in setOf("main", "custom", "built_in", "preset") } ?: "unknown"

    fun fileCategory(mime: String): String = when {
        mime.startsWith("image/") -> "image"
        mime.startsWith("audio/") -> "audio"
        mime.startsWith("video/") -> "video"
        mime == "application/pdf" -> "pdf"
        mime.startsWith("text/") -> "text"
        else -> "other"
    }

    fun recommendationExample(category: String, index: Int): String? =
        if (category in setOf("daily-work", "content", "research", "creative") && index in 0..2)
            "$category.${index + 1}" else null
}
