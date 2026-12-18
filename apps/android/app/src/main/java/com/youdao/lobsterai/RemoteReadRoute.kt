package com.youdao.lobsterai

/** Per-client, in-memory endpoint choice. No persisted cursor format changes. */
internal class RemoteReadRoute {
    @Volatile var generation: Int = 0
        private set
    @Volatile var unavailable: Boolean = false
        private set

    @Synchronized fun reset() { generation++; unavailable = false }

    @Synchronized fun reject(status: Int, code: Int, expectedGeneration: Int): Boolean {
        if (expectedGeneration != generation || status !in 400..499 || code != 47017) return false
        unavailable = true
        generation++
        return true
    }

    fun requiresBaseline(cursorPresent: Boolean, expectedGeneration: Int?): Boolean =
        cursorPresent && expectedGeneration != generation
}

internal class RemoteReadBaselineRequired : Exception("会话读取方式已更新，正在重新同步")
