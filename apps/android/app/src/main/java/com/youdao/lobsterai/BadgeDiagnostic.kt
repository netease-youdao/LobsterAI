package com.youdao.lobsterai

/** Only counts, fixed enums and a process-local correlation number; never task/account content. */
internal data class BadgeDiagnostic(
    val event: Event, val count: Int, val reason: Reason = Reason.NONE,
    val request: Long = 0, val previous: Int? = null,
    val enabled: Boolean? = null, val channelImportance: Int? = null,
    val channelBadge: Boolean? = null, val activeNotifications: Int? = null,
    val failure: Failure = Failure.NONE,
    val occurredAt: Long = System.currentTimeMillis(), val elapsedNanos: Long = System.nanoTime()
) {
    enum class Event { UNREAD_CHANGED, NOTIFICATION_REQUEST, NOTIFICATION_PERMISSION, NOTIFICATION_POSTED,
        NOTIFICATION_CANCEL_REQUESTED, NOTIFICATION_BLOCKED, NOTIFICATION_FAILED, NOTIFICATION_SNAPSHOT,
        HONOR_QUEUED, HONOR_STARTED, HONOR_PROVIDER_COMPLETED, HONOR_SKIPPED, HONOR_FAILED }
    enum class Reason { NONE, SCOPE_CHANGED, LOADED, COMPLETION_OBSERVED, MARKED_READ, FORGOTTEN, RETRY,
        FOREGROUND_UNREAD, BACKGROUND_UNREAD, PERMISSION_RESULT, CLIENT_CLEARED, BACKGROUND_FINISH,
        DIFFERENT_LAUNCHER, NO_LAUNCH_ACTIVITY }
    enum class Failure { NONE, SECURITY, INVALID_ARGUMENT, OTHER;
        companion object { fun from(error: Throwable) = when (error) {
            is SecurityException -> SECURITY
            is IllegalArgumentException -> INVALID_ARGUMENT
            else -> OTHER
        } }
    }
    val fields: String get() = "event=badge_${event.name.lowercase(java.util.Locale.ROOT)} count=$count" +
        " reason=${reason.name.lowercase(java.util.Locale.ROOT)} request=$request elapsed_ns=$elapsedNanos" +
        (previous?.let { " previous=$it" } ?: "") +
        (enabled?.let { " notifications_enabled=$it" } ?: "") +
        (channelImportance?.let { " channel_importance=$it" } ?: "") +
        (channelBadge?.let { " channel_badge=$it" } ?: "") +
        (activeNotifications?.let { " active_notifications=$it" } ?: "") +
        " failure=${failure.name.lowercase(java.util.Locale.ROOT)}"
}
