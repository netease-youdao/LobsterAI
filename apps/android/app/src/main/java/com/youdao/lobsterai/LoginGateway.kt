package com.youdao.lobsterai

import android.app.Activity
import android.content.Context
import com.youdao.lobsterai.auth.AuthProviderFactory
import com.youdao.lobsterai.auth.AuthSession
import com.youdao.lobsterai.auth.AuthSessionExpired

/** Shared entry point for both the public stub and the private account integration. */
internal object LoginGateway {
    private val epoch = java.util.concurrent.atomic.AtomicLong()
    fun sessionGeneration(): Long = epoch.get()
    private val provider by lazy { AuthProviderFactory.create() }

    private val businessLock = Any()
    private data class BusinessContext(val scope: EnvironmentScope, val api: BusinessAuthApi,
                                       val service: BusinessSessionService)
    private var business: BusinessContext? = null
    private fun businessContext(context: Context): BusinessContext = synchronized(businessLock) {
        val scope = AppConfiguration.capture()
        business?.takeIf { it.scope === scope } ?: run {
            business?.service?.invalidate()
            val api = BusinessAuthApi(baseUrl = scope.apiBaseUrl, environmentScope = scope)
            BusinessContext(scope, api, BusinessSessionService(
                BusinessSessionStore(context.applicationContext, scope.apiBaseUrl.toExternalForm()),
                api, ::isBusinessAuthenticationRejected,
                log = { android.util.Log.d("LobsterAuth", it) },
                shouldRefresh = { businessJWTNeedsRefresh(it) },
            )).also { business = it }
        }
    }

    fun environmentChanged() = synchronized(businessLock) {
        epoch.incrementAndGet()
        AndroidAttribution.forgetBearer()
        refreshes.invalidate()
        business?.service?.invalidate()
        business = null
        expiry.value = null
    }
    fun businessAccessToken(context: Context, user: LoginUser, session: AuthSession,
                            forceRefresh: Boolean = false, rejectedToken: String? = null): String {
        check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) { "Authentication requires a worker thread" }
        require(session.identity.ownerIdForSession() == user.accountOwner) { "登录账号与票据不匹配" }
        val stamp = epoch.get()
        val current = businessContext(context)
        current.scope.requireCurrent()
        require(user.browserOrigin == null || user.browserOrigin == current.scope.apiBaseUrl.toExternalForm())
        val service = current.service
        val token = service.accessToken(user.ownerId, forceRefresh, rejectedToken) {
            if (user.browserOrigin != null) {
                current.scope.requireCurrent()
                if (epoch.get() == stamp && AccountStore(context).read()?.ownerId == user.ownerId)
                    expiry.value = SessionExpiry(user.ownerId, stamp)
                throw AuthSessionExpired()
            }
            check(epoch.get() == stamp && provider.currentSession(context).identity.ownerIdForSession() == user.accountOwner) {
                "账号已变化，请重新操作"
            }
            withSessionRecovery(context, user.ownerId, session) { fresh -> current.api.exchange(user, fresh) }
        }
        check(epoch.get() == stamp) { "账号已变化，请重新操作" }
        current.scope.requireCurrent()
        FeedbackDiagnostics.record(DiagnosticEvent.AUTH_READY)
        AppAnalytics.authorized(user.ownerId, token, current.scope, stamp)
        AndroidAttribution.authorized(context, user.ownerId, token, current.scope, stamp)
        return token
    }
    private fun clearBusinessSession(context: Context) {
        // Also removes a persisted record when logout happens before the first authenticated read.
        businessContext(context).service.clear()
    }

    val browserLogin get() = provider.browserLogin

    fun discover(context: Context, session: AuthSession): WorkspaceOffer {
        val identity = session.identity
        val user = LoginUser(identity.accountId, identity.ydUserId, identity.phone, identity.nickname)
        val api = businessContext(context).api
        return withSessionRecovery(context, user.accountOwner, session) { api.discover(user, it) }
    }

    fun select(context: Context, offer: WorkspaceOffer, team: Long?): BusinessTokens =
        businessContext(context).api.select(offer, team)

    fun installWorkspace(context: Context, identity: com.youdao.lobsterai.auth.AuthIdentity,
                         team: Long?, tokens: BusinessTokens): LoginUser {
        require(team == null || team > 0)
        val owner = identity.ownerIdForSession()
        val service = businessContext(context).service
        service.install(team?.let { "$owner:enterprise:$it" } ?: owner, tokens)
        return try { AccountStore(context).save(identity, team) }
        catch (failure: Exception) { service.clear(); throw failure }
    }

    fun acceptBrowserLogin(context: Context, grant: com.youdao.lobsterai.auth.BrowserAccountGrant,
                           scope: EnvironmentScope): LoginUser {
        scope.requireCurrent()
        require(grant.identity.browserOrigin == scope.apiBaseUrl.toExternalForm())
        val tokens = BusinessTokens(grant.accessToken, grant.refreshToken)
        epoch.incrementAndGet()
        refreshes.invalidate()
        AndroidAttribution.forgetBearer()
        expiry.value = null
        return installWorkspace(context, grant.identity, grant.enterpriseId, tokens)
    }

    val isAvailable: Boolean get() = provider.isAvailable
    fun configurationError(context: Context): String? = provider.configurationError(context)
    fun currentSession(context: Context): AuthSession {
        val user = AccountStore(context).browserUser()
        return if (user != null) AuthSession(user.authIdentity(), "", "")
        else provider.currentSession(context)
    }
    fun sendCode(activity: Activity, phone: String, callback: (Result<Unit>) -> Unit) =
        provider.sendCode(activity, phone, callback)
    fun verifyCode(context: Context, phone: String, code: String, callback: (Result<Unit>) -> Unit) =
        provider.verifyCode(context, phone, code, callback)
    fun verifySentSms(context: Context, phone: String, callback: (Result<Unit>) -> Unit) =
        provider.verifySentSms(context, phone, callback)
    private val refreshes = SessionRefreshCoordinator<AuthSession>()
    private val expiry = kotlinx.coroutines.flow.MutableStateFlow<SessionExpiry?>(null)
    val sessionExpiry: kotlinx.coroutines.flow.StateFlow<SessionExpiry?> = expiry
    fun isCurrentExpiry(event: SessionExpiry): Boolean = epoch.get() == event.epoch && expiry.value == event

    fun exchangePhoneLogin(context: Context, callback: (Result<AuthSession>) -> Unit) {
        epoch.incrementAndGet()
        AndroidAttribution.forgetBearer()
        refreshes.invalidate()
        clearBusinessSession(context)
        expiry.value = null
        provider.exchangePhoneLogin(context, callback)
    }
    private fun matchesClosureOwner(context: Context, owner: String, session: AuthSession): Boolean {
        val account = AccountStore(context).read() ?: return false
        return account.ownerId == owner && account.accountOwner == session.identity.ownerIdForSession()
    }

    fun closureEligibility(context: Context, owner: String, callback: (Result<LobsterClosureEligibility>) -> Unit) {
        val app = context.applicationContext
        val stamp = epoch.get()
        Thread {
            val result = runCatching {
                val user = AccountStore(app).read() ?: throw AccountClosureChanged()
                val session = provider.accountClosureSession(app)
                if (user.ownerId != owner || epoch.get() != stamp || session.identity.ownerIdForSession() != user.accountOwner) throw AccountClosureChanged()
                val service = HttpProfileService({ account, _, refresh, rejected -> businessAccessToken(app, account, session, refresh, rejected) })
                var token = businessAccessToken(app, user, session)
                fun read(): LobsterClosureEligibility = LobsterClosureEligibility.from(
                    service.fetch(token, ProfileEndpoint.PERSONAL).totalCreditsRemaining, service.fetchSubscription(token).status)
                try { read() } catch (error: Exception) {
                    if (!isBusinessAuthenticationRejected(error)) throw error
                    token = businessAccessToken(app, user, session, true, token)
                    read()
                }
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                val current = runCatching { epoch.get() == stamp && matchesClosureOwner(app, owner, provider.accountClosureSession(app)) }.getOrDefault(false)
                callback(if (current) result else Result.failure(AccountClosureChanged()))
            }
        }.start()
    }

    private val closingAccount = java.util.concurrent.atomic.AtomicBoolean(false)
    fun accountClosure(context: Context, owner: String, checkOnly: Boolean, callback: (Result<String>) -> Unit) {
        val app = context.applicationContext
        val stamp = epoch.get()
        if (!checkOnly && !closingAccount.compareAndSet(false, true)) {
            callback(Result.failure(IllegalStateException("Account deletion already in progress"))); return
        }
        Thread {
            val result = runCatching {
                val session = provider.accountClosureSession(app)
                if (epoch.get() != stamp || !matchesClosureOwner(app, owner, session)) throw AccountClosureChanged()
                provider.accountClosure(app, checkOnly, session)
            }
            android.os.Handler(android.os.Looper.getMainLooper()).post {
                if (!checkOnly) closingAccount.set(false)
                val current = runCatching { epoch.get() == stamp && matchesClosureOwner(app, owner, provider.accountClosureSession(app)) }.getOrDefault(false)
                callback(if (current) result else Result.failure(AccountClosureChanged()))
            }
        }.start()
    }

    fun logout(context: Context) {
        FeedbackDiagnostics.configure(context, null)
        epoch.incrementAndGet()
        AndroidAttribution.forgetBearer()
        refreshes.invalidate()
        clearBusinessSession(context)
        expiry.value = null
        if (AccountStore(context).browserUser() == null) provider.logout(context)
    }

    /** Called only around authentication exchanges, never around payments or remote commands. */
    fun <T> withSessionRecovery(context: Context, owner: String, stale: AuthSession,
                               operation: (AuthSession) -> T): T {
        val requestEpoch = epoch.get()
        return authenticateWithSingleRefresh(stale, refresh = {
            check(android.os.Looper.myLooper() != android.os.Looper.getMainLooper()) { "Refresh requires a worker thread" }
            val refreshed = try {
                // Credential values are in-memory keys only; never logged or persisted here.
                refreshes.refresh("$requestEpoch|${owner.length}:$owner|${stale.sessionCookie.length}:${stale.sessionCookie}|${stale.loginCookie}") { complete ->
                    android.os.Handler(android.os.Looper.getMainLooper()).post {
                        try {
                            check(epoch.get() == requestEpoch) { "账号已变化，请重新操作" }
                            provider.refreshSession(context.applicationContext, complete)
                        }
                        catch (error: Exception) { complete(Result.failure(error)) }
                    }
                }
            } catch (error: AuthSessionExpired) {
                if (epoch.get() == requestEpoch) expiry.value = SessionExpiry(owner, requestEpoch)
                throw error
            }
            check(epoch.get() == requestEpoch) { "账号已变化，请重新操作" }
            android.util.Log.i("LobsterAuth", "Account session refreshed; retrying authentication once")
            refreshed
        }, operation = operation)
    }
}

internal data class SessionExpiry(val owner: String, val epoch: Long)

internal fun needsSessionRefresh(error: Throwable): Boolean {
    val status: Int
    val code: Int?
    when (error) {
        is RemoteApiException -> { status = error.httpStatus; code = error.code }
        is ProfileHttpException -> { status = error.status; code = error.code }
        is BusinessAuthException -> { status = error.status; code = error.code }
        else -> return false
    }
    return status == 401 || code in listOf(401, 40100, 40101) ||
        (code == -1 && error.message == "未获取到有道用户信息")
}

/** A refreshed credential authorizes one more authentication attempt, never an unbounded loop. */
internal fun <S, T> authenticateWithSingleRefresh(stale: S, refresh: () -> S, operation: (S) -> T): T {
    try { return operation(stale) }
    catch (error: Exception) { if (!needsSessionRefresh(error)) throw error }
    return operation(refresh())
}

/** Business JWT rejection is distinct from an upstream account-cookie rejection. */
internal fun isBusinessAuthenticationRejected(error: Throwable): Boolean = when (error) {
    is BusinessAuthException -> error.status == 401 || error.code in setOf(401, 40100, 40101)
    is ProfileHttpException -> error.status == 401 || error.code in setOf(401, 40100, 40101)
    is RemoteApiException -> error.httpStatus == 401 || error.code in setOf(401, 40100, 40101)
    else -> false
}

private fun com.youdao.lobsterai.auth.AuthIdentity.ownerIdForSession(): String =
    com.youdao.lobsterai.auth.accountOwnerId(accountId, ydUserId, browserOrigin)

internal class AccountClosureChanged : Exception()
