package com.youdao.lobsterai

import java.io.IOException
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit

private val thumbnailSlots = Semaphore(2)
private val retryDelays = listOf(1000L, 3000L, 5000L)

internal enum class RemoteThumbnailBlock(val label: String) {
    DENIED("暂不可用"), MISSING("文件已不可用");

    companion object {
        fun from(error: Exception): RemoteThumbnailBlock? = when ((error as? RemoteApiException)?.httpStatus) {
            403 -> DENIED
            404, 410 -> MISSING
            else -> null
        }
    }
}

internal fun thumbnailRetryDelay(error: Exception, attempt: Int): Long? {
    val delay = retryDelays.getOrNull(attempt) ?: return null
    return when (error) {
        is RemoteApiException -> if (error.retryable != false &&
            (error.httpStatus in listOf(408, 429) || error.httpStatus in 500..599)
        ) maxOf(delay, error.retryAfterMs?.toLong() ?: 0L) else null
        is IOException -> delay
        else -> null
    }
}

internal suspend fun <T> loadRemoteThumbnail(load: suspend () -> T): T {
    var attempt = 0
    while (true) {
        try {
            return thumbnailSlots.withPermit { load() }
        } catch (error: Exception) {
            delay(thumbnailRetryDelay(error, attempt++) ?: throw error)
        }
    }
}
