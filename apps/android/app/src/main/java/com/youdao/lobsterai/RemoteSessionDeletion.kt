package com.youdao.lobsterai

import kotlinx.coroutines.delay

/** Acceptance is not completion. Only a completed operation may remove the conversation. */
internal suspend fun awaitRemoteSessionDeletion(
    initial: RemoteSessionDeletionOperation,
    read: suspend (String) -> RemoteSessionDeletionOperation,
    pause: suspend (Long) -> Unit = { delay(it) },
): RemoteSessionDeletionOperation {
    var operation = initial
    while (true) {
        when (operation.state) {
            "completed" -> return operation
            "cancelled" -> error("删除已取消，任务已保留。")
            "blocked" -> error("删除暂时受阻，尚未完成。")
            "needs_confirmation" -> error("任务状态已变化，删除尚未完成。")
        }
        pause((operation.retryAfterMs ?: 5_000).toLong().coerceAtLeast(1_000))
        val next = read(initial.operationId)
        check(next.operationId == initial.operationId && next.sessionId == initial.sessionId &&
            next.deviceId == initial.deviceId) { "服务返回的删除任务不匹配，请刷新后重试。" }
        if (next.stateVersion.toBigInteger() >= operation.stateVersion.toBigInteger()) operation = next
    }
}
