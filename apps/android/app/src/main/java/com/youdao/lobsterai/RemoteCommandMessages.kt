package com.youdao.lobsterai

import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/** Mirrors RemoteSessionsViewModel.commandMessage(for:) on iOS. */
internal object RemoteCommandMessages {
    fun forLegacyLocalFailure(message: String?): String = when (message?.trim()) {
        "会话有尚未核对的启动命令" -> "任务仍在运行，请稍后再试。"
        else -> message?.trim()?.takeIf(String::isNotEmpty) ?: "远程操作失败，请稍后重试。"
    }

    fun forError(error: Throwable): String {
        if (error is RemoteApiException) {
            return when (error.code) {
                47001 -> "电脑当前离线，请上线后重试。"
                47002 -> "远程控制授权已失效。"
                47003 -> "电脑当前尚未准备好。"
                47004 -> "任务仍在运行，请稍后再试。"
                47005 -> "会话状态已变化，请确认最新内容后再次提交。"
                47006 -> "命令一致性校验失败，请重新发起操作。"
                47007 -> "该审批已处理或内容已变化。"
                else -> error.reasonDetail?.takeIf(String::isNotBlank)
                    ?: error.message?.takeIf(String::isNotBlank)
                    ?: "远程操作失败，请稍后重试。"
            }
        }
        // Walk a bounded cause chain: wrapped transport failures must never expose hostnames.
        val causes = generateSequence(error) { current ->
            current.cause?.takeUnless { it === current }
        }.take(16).toList()
        return when {
            causes.any { it is UnknownHostException || it is java.net.NoRouteToHostException } ->
                "网络不可用，请检查网络连接。"
            causes.any { it is SocketTimeoutException } -> "请求超时，请稍后重试。"
            causes.any { it is IOException } -> "网络请求失败，请稍后重试。"
            else -> error.message?.takeIf(String::isNotBlank) ?: "远程操作失败，请稍后重试。"
        }
    }
}
