package com.youdao.lobsterai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.youdao.lobsterai.auth.accountOwnerId
import com.youdao.lobsterai.auth.AuthIdentity
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class LoginUser(
    val accountId: String,
    val ydUserId: String?,
    val phone: String?,
    val nickname: String?,
    val profileNickname: String? = null,
    val avatarUrl: String? = null,
    val browserOrigin: String? = null,
    val enterpriseId: Long? = null,
) {
    val accountOwner: String get() = accountOwnerId(accountId, ydUserId, browserOrigin)
    val ownerId: String get() = enterpriseId?.let { "$accountOwner:enterprise:$it" } ?: accountOwner
    // Existing persistence call sites use userId as the owner namespace. Keep that contract explicit.
    val userId: String get() = ownerId
    fun authIdentity() = AuthIdentity(accountId, ydUserId, phone, nickname, avatarUrl, browserOrigin)
    val baseDisplayName: String get() = nickname?.trim()?.takeIf(String::isNotEmpty)
        ?: phone?.trim()?.takeIf(String::isNotEmpty)
        ?: accountId
    val displayName: String get() = profileNickname?.trim()?.takeIf(String::isNotEmpty)
        ?: baseDisplayName
    val maskedDisplayName: String get() = maskPhoneNumber(displayName, phone)
}

private val phoneDisplayPattern = Regex("""^(\+?86[- ]?)?([0-9]{3})[0-9]{4}([0-9]{4})$""")

private val internationalPhonePattern = Regex("""^(\+?(?:852|853|65|886|60)[- ]?)([0-9]{2})[0-9]{4,6}([0-9]{2})$""")

internal fun maskPhoneNumber(name: String, knownPhone: String? = null): String {
    val digits = knownPhone?.filter { it in '0'..'9' }
    val numeric = name.all { it in '0'..'9' }
    // Bare numeric nicknames may be account IDs. Only mask local numbers tied to the account.
    if (numeric && name.length in 8..10 && (digits == name ||
            LoginPhoneRegion.entries.any { it != LoginPhoneRegion.MAINLAND && digits == it.prefix + name })) {
        return name.take(2) + "****" + name.takeLast(2)
    }
    if (!numeric || name == digits) {
        internationalPhonePattern.matchEntire(name)?.let {
            return it.groupValues[1] + it.groupValues[2] + "****" + it.groupValues[3]
        }
    }
    return phoneDisplayPattern.replace(name) { match ->
        "${match.groupValues[1]}${match.groupValues[2]}****${match.groupValues[3]}"
    }
}

/** Saves only the account identity required by the current UI, encrypted with Android Keystore. */
internal class AccountStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("lobster_account", Context.MODE_PRIVATE)

    fun browserUser(): LoginUser? = if (prefs.contains("browser_origin")) read() else null

    fun read(): LoginUser? {
        return try {
            val id = prefs.getString("id", null)?.let(::decrypt)?.takeIf(String::isNotBlank) ?: return null
            val origin = prefs.getString("browser_origin", null)?.let(::decrypt)
            if (origin != null && origin != AppConfiguration.apiBaseUrl.toExternalForm()) return null
            val ydId = prefs.getString("yd_id", null)?.let(::decrypt)?.takeIf(String::isNotBlank)
            val phone = prefs.getString("phone", null)?.let(::decrypt)?.takeIf(String::isNotBlank)
            val nickname = prefs.getString("nickname", null)?.let(::decrypt)?.takeIf(String::isNotBlank)
                // Migrate the previous display-name field without treating a stored ID as a nickname.
                ?: prefs.getString("name", null)?.let(::decrypt)?.takeIf { it.isNotBlank() && it != id }
            val profileNickname = prefs.getString("profile_nickname", null)?.let(::decrypt)?.takeIf(String::isNotBlank)
            val avatarUrl = try {
                prefs.getString("avatar_url", null)?.let(::decrypt)?.let(::validatedAvatarUrl)
            } catch (_: Exception) {
                // An unreadable optional image must not invalidate the account identity.
                null
            }
            LoginUser(id, ydId, phone, nickname, profileNickname, avatarUrl, origin,
                prefs.getString("enterprise_id", null)?.let { requireNotNull(decrypt(it).toLongOrNull()?.takeIf { id -> id > 0 }) })
        } catch (_: Exception) {
            clear()
            null
        }
    }

    fun save(user: AuthIdentity, enterpriseId: Long? = null): LoginUser {
        val id = user.accountId.takeIf(String::isNotBlank) ?: error("登录成功但没有用户标识")
        // The SDK persists the actual cookies. Do not duplicate them in our preferences.
        val phone = user.phone?.trim()?.takeIf(String::isNotEmpty)
        val ydId = user.ydUserId?.trim()?.takeIf(String::isNotEmpty)
        // Android's account SDK returns the phone username from getNickname() for SMS login.
        // It is not equivalent to iOS's real nickname and must not outrank the phone fallback.
        val sdkNickname = user.nickname?.trim()?.takeIf(String::isNotEmpty)
        val storedProfileNickname = read()?.takeIf { it.accountId == id && it.browserOrigin == user.browserOrigin && it.enterpriseId == enterpriseId }?.profileNickname
        val identity = LoginUser(
            accountId = id,
            ydUserId = ydId,
            phone = phone,
            nickname = sdkNickname,
            profileNickname = storedProfileNickname,
            avatarUrl = validatedAvatarUrl(user.avatarUrl),
            browserOrigin = user.browserOrigin,
            enterpriseId = enterpriseId,
        )
        check(prefs.edit().putString("id", encrypt(identity.accountId))
            .putEncryptedOrRemove("enterprise_id", enterpriseId?.toString())
            .putEncryptedOrRemove("browser_origin", identity.browserOrigin)
            .putEncryptedOrRemove("yd_id", identity.ydUserId)
            .putEncryptedOrRemove("phone", identity.phone)
            .putEncryptedOrRemove("nickname", identity.nickname)
            .putEncryptedOrRemove("avatar_url", identity.avatarUrl)
            .putEncryptedOrRemove("profile_nickname", identity.profileNickname)
            .remove("name")
            .commit()) { "账号保存失败" }
        return identity
    }

    fun updateProfileNickname(user: LoginUser, nickname: String?): LoginUser {
        val normalized = nickname?.trim()?.takeIf(String::isNotEmpty)
        check(prefs.edit().putEncryptedOrRemove("profile_nickname", normalized).commit()) {
            "账号昵称保存失败"
        }
        return user.copy(profileNickname = normalized)
    }

    fun clear() { prefs.edit().clear().commit() }

    private fun android.content.SharedPreferences.Editor.putEncryptedOrRemove(
        key: String,
        value: String?,
    ): android.content.SharedPreferences.Editor =
        if (value.isNullOrBlank()) remove(key) else putString(key, encrypt(value))

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return Base64.encodeToString(cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        val bytes = Base64.decode(value, Base64.NO_WRAP)
        require(bytes.size > 12)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return String(cipher.doFinal(bytes.copyOfRange(12, bytes.size)), Charsets.UTF_8)
    }

    private fun key(create: Boolean = true): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey("lobster_account_identity_v1", null) as? SecretKey)?.let { return it }
        check(create) { "账号密钥不存在" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("lobster_account_identity_v1", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
            generateKey()
        }
    }
}
