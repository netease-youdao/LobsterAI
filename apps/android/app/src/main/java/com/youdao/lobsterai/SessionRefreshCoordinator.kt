package com.youdao.lobsterai

import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.CancellationException
import java.util.concurrent.TimeoutException

/** Shares refreshes of one stale credential; logout invalidates all late results. */
internal class SessionRefreshCoordinator<T>(private val timeoutMillis: Long = 30_000) {
    init { require(timeoutMillis > 0) }
    private data class Flight<T>(val key: String, val generation: Long, val future: CompletableFuture<T>)
    private val lock = Any()
    private var generation = 0L
    private var flight: Flight<T>? = null

    fun invalidate() = synchronized(lock) {
        generation++
        flight?.future?.completeExceptionally(CancellationException("Account changed"))
        flight = null
    }

    fun refresh(key: String, start: ((Result<T>) -> Unit) -> Unit): T {
        var launch = false
        val current = synchronized(lock) {
            flight?.takeIf { it.key == key } ?: Flight<T>(key, generation, CompletableFuture()).also {
                flight?.future?.completeExceptionally(CancellationException("Credential changed"))
                flight = it
                launch = true
            }
        }
        if (launch) {
            val complete: (Result<T>) -> Unit = { result ->
                synchronized(lock) {
                    if (current.generation == generation && flight === current) {
                        result.fold(current.future::complete, current.future::completeExceptionally)
                        // A transient failure can be retried by a later explicit request.
                        if (result.isFailure && result.exceptionOrNull() !is com.youdao.lobsterai.auth.AuthSessionExpired) flight = null
                    } else current.future.completeExceptionally(CancellationException("Account changed"))
                }
            }
            try { start(complete) } catch (error: Exception) { complete(Result.failure(error)) }
        }
        return try { current.future.get(timeoutMillis, TimeUnit.MILLISECONDS) }
        catch (error: TimeoutException) {
            synchronized(lock) {
                // Release all waiters and allow a later explicit retry. Ignore the old callback.
                if (flight === current && !current.future.isDone) {
                    current.future.completeExceptionally(error)
                    flight = null
                }
            }
            try { current.future.get() }
            catch (completed: ExecutionException) { throw completed.cause ?: completed }
        }
        catch (error: ExecutionException) { throw error.cause ?: error }
    }
}
