package com.youdao.lobsterai.auth

import android.app.Activity
import android.content.Context

object AuthProviderFactory {
    fun create(): AuthProvider = UnavailableAuthProvider
}

private object UnavailableAuthProvider : AuthProvider {
    override val isAvailable = false
    override fun configurationError(context: Context) = "开源版本暂不提供账号登录能力。"
    override fun initialize(context: Context) = Unit
    override fun currentSession(context: Context): AuthSession = error(configurationError(context))
    override fun sendCode(activity: Activity, phone: String, callback: (Result<Unit>) -> Unit) =
        callback(Result.failure(IllegalStateException(configurationError(activity))))
    override fun verifyCode(context: Context, phone: String, code: String, callback: (Result<Unit>) -> Unit) =
        callback(Result.failure(IllegalStateException(configurationError(context))))
    override fun exchangePhoneLogin(context: Context, callback: (Result<AuthSession>) -> Unit) =
        callback(Result.failure(IllegalStateException(configurationError(context))))
    override fun logout(context: Context) = Unit
}
