package com.youdao.lobsterai

import android.util.Log
import com.youdao.lobsterai.auth.AuthSession
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

internal class BusinessAuthException(val status: Int, val code: Int, message: String) : Exception(message)

/** Authentication transport only; never owns or replays a payment or remote command. */
internal class BusinessAuthApi(
    private val baseUrl: URL = AppConfiguration.apiBaseUrl,
    private val connection: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
    private val environmentScope: EnvironmentScope = AppConfiguration.capture(),
) : BusinessSessionRefreshing {
    init {
        require(baseUrl.protocol == "https" && baseUrl.host.isNotBlank() && baseUrl.userInfo == null &&
            baseUrl.query == null && baseUrl.ref == null && (baseUrl.path.isEmpty() || baseUrl.path == "/"))
    }
    override fun refresh(refreshToken: String): BusinessTokens = tokens(post("/api/auth/refresh",
        JSONObject().put("refreshToken", refreshToken)))

    private fun callback(user: LoginUser, session: AuthSession): String {
        val callback = post("/api/auth/callback", JSONObject().put("source", "electron")
            .put("username", user.displayName.take(100)),
            "DICT_SESS=${session.sessionCookie}; DICT_LOGIN=${session.loginCookie}")
        val code = callback.optString("authCode").takeIf { it.isNotBlank() && it != "null" }
            ?: error("认证响应缺少授权码")
        return code
    }

    fun discover(user: LoginUser, session: AuthSession): WorkspaceOffer {
        val code = callback(user, session)
        val query = java.net.URLEncoder.encode(code, "UTF-8")
        val identities = post("/api/enterprise/identities?authCode=$query", null)
        return WorkspaceOffer.parse(code, identities)
    }

    fun select(offer: WorkspaceOffer, team: Long?): BusinessTokens {
        require(team == null || offer.teams.any { it.id == team })
        return selectCode(offer.code, team, offer.userId)
    }

    fun exchange(user: LoginUser, session: AuthSession): BusinessTokens {
        val code = callback(user, session)
        if (user.enterpriseId != null) return selectCode(code, user.enterpriseId, null)
        val data = post("/api/auth/exchange", JSONObject().put("authCode", code))
        val identity = data.getJSONObject("user")
        check(identity.optString("accountMode", "personal") == "personal" && identity.isNull("enterpriseId"))
        return tokens(data)
    }

    private fun selectCode(code: String, team: Long?, expectedUser: String?): BusinessTokens {
        val selection = JSONObject().put("authCode", code)
            .put("accountMode", if (team == null) "personal" else "enterprise")
        team?.let { selection.put("enterpriseId", it) }
        val result = post("/api/enterprise/identity/select", selection)
        check(matchesWorkspace(result, team))
        val finalCode = result.get("authCode") as String
        check(finalCode.isNotBlank())
        val data = post("/api/auth/exchange", JSONObject().put("authCode", finalCode))
        val user = data.getJSONObject("user")
        check(matchesWorkspace(user, team) && (expectedUser == null || user.getString("userId") == expectedUser))
        return tokens(data)
    }

    private fun tokens(data: JSONObject) = BusinessTokens(data.getString("accessToken"), data.getString("refreshToken"))

    private fun post(path: String, body: JSONObject?, cookie: String? = null): JSONObject {
        environmentScope.requireCurrent()
        val connection = connection(URL(baseUrl, path))
        try {
            connection.requestMethod = if (body == null) "GET" else "POST"
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            connection.setRequestProperty("Accept-Language", L10n.languageTag)
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            cookie?.let { connection.setRequestProperty("Cookie", it) }
            if (body != null) {
                connection.doOutput = true
                connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            }
            val status = connection.responseCode
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use { input ->
                val output = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    check(output.size() + count <= 1_048_576) { "认证响应过大" }
                    output.write(buffer, 0, count)
                }
                output.toByteArray()
            } ?: ByteArray(0)
            environmentScope.requireCurrent()
            val envelope = runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.getOrNull()
                ?: throw BusinessAuthException(status, -1, "认证响应格式错误")
            val code = envelope.optInt("code", -1)
            Log.i("LobsterAuth", "Business auth response path=${path.substringBefore('?')} http=$status code=$code")
            if (status !in 200..299 || code != 0) {
                val message = envelope.optString("message").takeIf { it.isNotBlank() && it != "null" }?.take(160)
                throw BusinessAuthException(status, code, message ?: "登录服务暂不可用，请稍后重试")
            }
            return envelope.optJSONObject("data") ?: error("认证响应缺少 data")
        } finally { connection.disconnect() }
    }
}

/** Expiry is only a scheduling hint; server responses remain the authority for authentication. */
internal fun businessJWTNeedsRefresh(token: String, nowSeconds: Long = System.currentTimeMillis() / 1000): Boolean =
    runCatching {
        val parts = token.split('.')
        if (parts.size != 3 || parts[1].length > 12_000) return@runCatching false
        val payload = android.util.Base64.decode(parts[1], android.util.Base64.URL_SAFE or android.util.Base64.NO_WRAP)
        if (payload.size > 8192) return@runCatching false
        val expiry = JSONObject(String(payload, Charsets.UTF_8)).optLong("exp", 0)
        expiry > 0 && expiry <= nowSeconds + 30
    }.getOrDefault(false)

internal val Throwable.httpStatusForDiagnostics: Int get() = when (this) {
    is BusinessAuthException -> status
    is ProfileHttpException -> status
    is RemoteApiException -> httpStatus
    else -> 0
}
internal val Throwable.serviceCodeForDiagnostics: Int get() = when (this) {
    is BusinessAuthException -> code
    is ProfileHttpException -> code ?: 0
    is RemoteApiException -> code
    else -> 0
}
