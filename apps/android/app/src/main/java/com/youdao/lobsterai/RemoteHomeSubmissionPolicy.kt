package com.youdao.lobsterai

/** Local preflight only: it never submits, clears a draft or retries a command. */
internal object RemoteHomeSubmissionPolicy {
    fun connectionError(
        networkAvailable: Boolean,
        hasDevice: Boolean,
        deviceOnline: Boolean,
        connectionStale: Boolean,
    ): String? = when {
        !networkAvailable -> "网络未连接，请检查网络连接后重试。"
        !hasDevice -> "请先连接并选择一台可远程控制的电脑。"
        !deviceOnline -> "电脑未连接，请确认电脑在线并重新连接后重试。"
        connectionStale -> "暂时无法连接电脑，请检查电脑连接后重试。"
        else -> null
    }
}
