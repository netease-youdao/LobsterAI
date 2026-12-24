package com.youdao.lobsterai.auth

import android.app.Activity
import android.content.Context

/** The only account types exposed to the public app; SDK types stay in the private module. */
data class AuthIdentity(
    val accountId: String,
    val ydUserId: String?,
    val phone: String?,
    val nickname: String?,
    val avatarUrl: String? = null,
    val browserOrigin: String? = null,
)

fun accountOwnerId(accountId: String, ydUserId: String?, browserOrigin: String?): String =
    if (browserOrigin != null) "browser:$accountId" else ydUserId?.trim()?.takeIf(String::isNotEmpty) ?: accountId

data class AuthSession(
    val identity: AuthIdentity,
    val sessionCookie: String,
    val loginCookie: String,
)

class BrowserAccountGrant(val identity: AuthIdentity, val accessToken: String, val refreshToken: String, val enterpriseId: Long? = null)

interface BrowserAccountLogin {
    val logoResource: Int
    fun entryUri(origin: String): android.net.Uri
    fun portalBase(origin: String): String? = null
    fun callbackCode(uri: android.net.Uri): String?
    /** Blocking exchange and account verification, called on a worker thread. */
    fun exchange(origin: String, code: String): BrowserAccountGrant
}

interface AuthProvider {
    val browserLogin: BrowserAccountLogin? get() = null
    val isAvailable: Boolean
    fun configurationError(context: Context): String?
    fun initialize(context: Context)
    fun currentSession(context: Context): AuthSession
    fun sendCode(activity: Activity, phone: String, callback: (Result<Unit>) -> Unit)
    fun verifyCode(context: Context, phone: String, code: String, callback: (Result<Unit>) -> Unit)
    fun verifySentSms(context: Context, phone: String, callback: (Result<Unit>) -> Unit) =
        callback(Result.failure(IllegalStateException("当前登录服务不支持短信确认")))
    fun exchangePhoneLogin(context: Context, callback: (Result<AuthSession>) -> Unit)
    fun refreshSession(context: Context, callback: (Result<AuthSession>) -> Unit) =
        callback(Result.failure(IllegalStateException("当前登录服务不支持票据刷新")))
    fun accountClosureSession(context: Context): AuthSession = currentSession(context)
    /** Blocking account request; invoke only on a worker thread. Public builds fail closed. */
    fun accountClosure(context: Context, checkOnly: Boolean, session: AuthSession): String =
        throw IllegalStateException("Account deletion unavailable")
    fun logout(context: Context)
}

/** Instructions supplied by the account service, never synthesized by the app. */
class AuthSmsRequired private constructor(val number: String, val body: String) :
    Exception("需要发送短信以完成验证") {
    companion object {
        fun create(number: String?, body: String?): AuthSmsRequired? {
            val destination = number?.trim() ?: return null
            val content = body?.trim() ?: return null
            if (destination.length !in 3..20 || destination.any { it !in '0'..'9' } ||
                content.isEmpty() || content.length > 128 || content.any { Character.isISOControl(it) }) return null
            return AuthSmsRequired(destination, content)
        }
    }
}

/** Only authoritative account-service expiry may clear the app's login state. */
class AuthSessionExpired : Exception("登录状态已失效，请重新登录")
