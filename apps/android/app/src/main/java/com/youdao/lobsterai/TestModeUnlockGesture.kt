package com.youdao.lobsterai

/** Ten taps inside one fixed window; later taps never postpone the deadline. */
internal class TestModeUnlockGesture {
    companion object { const val WINDOW_MILLIS = 3_000L }
    var deadline: Long? = null
        private set
    var count: Int = 0
        private set

    fun tap(now: Long): Boolean {
        val end = deadline
        if (end != null && (now >= end || now < end - WINDOW_MILLIS)) reset()
        if (deadline == null) deadline = now + WINDOW_MILLIS
        count++
        if (count < 10) return false
        reset()
        return true
    }

    fun reset() { deadline = null; count = 0 }
}
