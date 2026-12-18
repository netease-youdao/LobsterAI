package com.youdao.lobsterai

import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** Business JWTs are separate from the account SDK's persistent cookie. */
internal data class BusinessTokens(val accessToken: String, val refreshToken: String) {
    init { require(listOf(accessToken, refreshToken).all { it.isNotBlank() && it != "null" && it.length <= 16_384 && it.none(Char::isISOControl) }) { "业务登录票据无效" } }
    override fun toString(): String = "BusinessTokens(redacted)"
}
internal interface BusinessSessionStoring {
    fun load(owner: String): BusinessTokens?
    fun save(owner: String, tokens: BusinessTokens)
    fun clear()
}
internal interface BusinessSessionRefreshing { fun refresh(refreshToken: String): BusinessTokens }

/** One shared flight for profile, voice and remote reads. Network calls never hold the state lock. */
internal class BusinessSessionService(
    private val store: BusinessSessionStoring,
    private val api: BusinessSessionRefreshing,
    private val rejected: (Throwable) -> Boolean,
    private val log: (String) -> Unit = {},
    private val shouldRefresh: (String) -> Boolean = { false },
    private val waitMillis: Long = 120_000,
) {
    private data class Flight(val owner: String, val generation: Long,
                              val future: CompletableFuture<BusinessTokens> = CompletableFuture())
    private val lock = Any()
    private var generation = 0L
    private var activeOwner: String? = null
    private var cached: BusinessTokens? = null
    private var loaded = false
    private var flight: Flight? = null
    init { require(waitMillis > 0) }

    fun install(owner: String, tokens: BusinessTokens) = synchronized(lock) {
        reset(clearStored = false)
        store.save(owner, tokens)
        activeOwner = owner
        cached = tokens
        loaded = true
    }

    fun invalidate() = reset(clearStored = false)
    fun clear() = reset(clearStored = true)

    private fun reset(clearStored: Boolean) = synchronized(lock) {
        generation++
        flight?.future?.completeExceptionally(CancellationException("Account changed"))
        flight = null
        cached = null
        loaded = false
        activeOwner = null
        if (clearStored) store.clear()
        log("Business session invalidated clearStored=$clearStored")
    }

    fun accessToken(owner: String, forceRefresh: Boolean = false, rejectedToken: String? = null,
                    exchange: () -> BusinessTokens): String {
        require(owner.isNotBlank())
        var start = false
        var previous: BusinessTokens? = null
        val current = synchronized(lock) {
            if (activeOwner != owner) {
                generation++
                flight?.future?.completeExceptionally(CancellationException("Account changed"))
                flight = null
                activeOwner = owner
                cached = null
                loaded = false
            }
            if (!loaded) {
                cached = store.load(owner)
                loaded = true
                log("Business session storage read found=${cached != null}")
            }
            val saved = cached
            // A delayed 401 for the old JWT must reuse a newer JWT published by another caller.
            if (saved != null && !shouldRefresh(saved.accessToken) &&
                (!forceRefresh || (rejectedToken != null && saved.accessToken != rejectedToken))) {
                log("Business session reused source=cache")
                return saved.accessToken
            }
            flight?.also { log("Business authentication joined") } ?: Flight(owner, generation).also {
                flight = it
                previous = saved
                start = true
            }
        }
        if (start) {
            val outcome = runCatching {
                val saved = previous
                if (saved == null) {
                    log("Business session exchange started")
                    exchange()
                } else {
                    log("Business JWT refresh started")
                    try { api.refresh(saved.refreshToken) }
                    catch (error: Exception) {
                        if (!rejected(error)) throw error
                        synchronized(lock) {
                            ensureCurrent(current)
                            store.clear()
                            cached = null
                        }
                        log("Business refresh rejected; falling back to account authentication")
                        exchange()
                    }
                }
            }
            synchronized(lock) {
                if (flight === current && generation == current.generation) {
                    val committed = outcome.mapCatching { value ->
                        store.save(owner, value)
                        cached = value
                        value
                    }
                    flight = null
                    committed.fold(current.future::complete, current.future::completeExceptionally)
                    log("Business session completed success=${committed.isSuccess} error_type=${committed.exceptionOrNull()?.javaClass?.simpleName ?: "none"}")
                } else current.future.completeExceptionally(CancellationException("Account changed"))
            }
        }
        return try { current.future.get(waitMillis, TimeUnit.MILLISECONDS).accessToken }
        catch (error: ExecutionException) { throw error.cause ?: error }
        catch (error: TimeoutException) {
            synchronized(lock) {
                if (flight === current && !current.future.isDone) {
                    flight = null
                    current.future.completeExceptionally(error)
                }
            }
            try { current.future.get().accessToken }
            catch (completed: ExecutionException) { throw completed.cause ?: completed }
        }
    }
    private fun ensureCurrent(value: Flight) {
        if (flight !== value || generation != value.generation) throw CancellationException("Account changed")
    }
}

/** Only GET and the idempotent session-read endpoints can retry an authentication rejection. */
internal fun <T> withBusinessReadRecovery(method: String, token: String?, refresh: (String) -> String,
                                         idempotentSessionRead: Boolean = false, operation: (String?) -> T): T {
    try { return operation(token) }
    catch (error: Exception) {
        if (method != "GET" && !(method == "POST" && idempotentSessionRead)) throw error
        if (token == null || !isBusinessAuthenticationRejected(error)) throw error
    }
    return operation(refresh(checkNotNull(token)))
}
