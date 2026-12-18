package com.youdao.lobsterai

import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext

/** Main-thread request ownership, separate from history/device-list refresh generations. */
internal class RemoteDeviceMetadataLoader {
    private var revision = 0
    fun invalidate() { revision++ }
    suspend fun load(
        fetch: suspend () -> RemoteHomeMetadata,
        isCurrent: () -> Boolean,
        publish: (Result<RemoteHomeMetadata>) -> Unit,
    ) {
        val request = ++revision
        val result = runCatching { fetch() }
        coroutineContext.ensureActive()
        if (request == revision && isCurrent()) publish(result)
    }
}
