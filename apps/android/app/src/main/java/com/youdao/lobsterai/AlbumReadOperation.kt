package com.youdao.lobsterai

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.concurrent.FutureTask
import kotlin.coroutines.EmptyCoroutineContext

/** Provider/Binder reads may ignore thread interruption. Cancellation must not wait for them. */
internal object AlbumReadOperation {
    suspend fun <T> read(onCancel: () -> Unit, block: () -> T): T = suspendCancellableCoroutine { continuation ->
        val work = FutureTask<Unit> {
            val result = runCatching(block)
            continuation.resumeWith(result)
        }
        continuation.invokeOnCancellation {
            work.cancel(true)
            // CancellationSignal cooperates with Android's provider and thumbnail APIs.
            // Run it off the UI thread: a remote provider can also block cancellation IPC.
            Dispatchers.IO.dispatch(EmptyCoroutineContext, Runnable { runCatching(onCancel) })
        }
        Dispatchers.IO.dispatch(EmptyCoroutineContext, work)
    }
}
