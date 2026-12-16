package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences
import java.net.URL

internal enum class AppEnvironment(val apiBaseUrl: URL) {
    TEST(URL(BuildConfig.TEST_API_ORIGIN)),
    PRODUCTION(URL("https://lobsterai-server.youdao.com"));

    private val catalogBaseUrl: String get() = "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/${if (this == TEST) "test" else "prod"}"
    val expertAvatarCatalogUrl: String get() = "$catalogBaseUrl/expert-store"
    val modelIconCatalogUrl: String get() = "$catalogBaseUrl/models-by-id"
    val mobileVersionUrl: String get() = "$catalogBaseUrl/mobile-version"

    companion object {
        fun resolve(value: String?): AppEnvironment =
            entries.firstOrNull { it.name.equals(value?.trim(), ignoreCase = true) } ?: PRODUCTION
    }
}

/** A unique revision also invalidates requests when switching A -> B -> A. */
internal class EnvironmentScope(val environment: AppEnvironment) {
    val apiBaseUrl: URL get() = environment.apiBaseUrl
    fun requireCurrent() {
        if (AppConfiguration.capture() !== this) throw EnvironmentChangedException()
    }
}
internal class EnvironmentChangedException : java.io.IOException("服务环境已变化，请重新操作")

internal object AppConfiguration {
    const val REPOSITORY_URL = "https://github.com/netease-youdao/LobsterAI"
    const val LICENSE_URL = "$REPOSITORY_URL/blob/main/LICENSE"
    const val FORK_URL = "$REPOSITORY_URL/fork"

    @Volatile private var current = EnvironmentScope(AppEnvironment.resolve(BuildConfig.API_ENVIRONMENT))
    private var preferences: SharedPreferences? = null
    val revision: String get() = preferences?.getString("revision", null) ?: "initial"
    val environment: AppEnvironment get() = current.environment
    val apiBaseUrl: URL get() = current.apiBaseUrl
    fun capture(): EnvironmentScope = current

    @Synchronized fun initialize(context: Context) {
        if (preferences != null) return
        val prefs = context.applicationContext.getSharedPreferences("lobster_api_environment", Context.MODE_PRIVATE)
        current = EnvironmentScope(AppEnvironment.resolve(prefs.getString("environment", BuildConfig.API_ENVIRONMENT)))
        preferences = prefs
    }

    @Synchronized fun select(environment: AppEnvironment): Boolean {
        if (current.environment == environment) return false
        check(checkNotNull(preferences).edit().putString("environment", environment.name)
            .putString("revision", java.util.UUID.randomUUID().toString()).commit()) {
            "保存服务环境失败"
        }
        current = EnvironmentScope(environment)
        ModelIconStore.environmentChanged()
        ExpertAvatarStore.environmentChanged()
        AppAnalytics.environmentChanged()
        return true
    }
}
