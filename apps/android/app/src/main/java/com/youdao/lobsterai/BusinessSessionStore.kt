package com.youdao.lobsterai

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** New, optional storage: old installs continue with account authentication when no record exists. */
internal class BusinessSessionStore(context: Context, private val environment: String) : BusinessSessionStoring {
    private val file = AtomicFile(File(context.applicationContext.noBackupFilesDir,
        "business-session-v1-${MessageDigest.getInstance("SHA-256").digest(environment.toByteArray()).take(12).joinToString("") { "%02x".format(it) }}.enc"))

    override fun load(owner: String): BusinessTokens? = try {
        if (!file.baseFile.exists() && !File(file.baseFile.path + ".bak").exists()) null else {
            val bytes = file.openRead().use { input ->
                val data = input.readNBytesCompat(65_536)
                require(input.read() == -1) { "Stored session too large" }
                data
            }
            require(bytes.size > 13 && bytes[0] == 1.toByte())
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes.copyOfRange(1, 13)))
            val record = JSONObject(String(cipher.doFinal(bytes.copyOfRange(13, bytes.size)), Charsets.UTF_8))
            require(record.getInt("version") == 1)
            if (record.getString("environment") != environment || record.getString("owner") != owner) null
            else BusinessTokens(record.getString("accessToken"), record.getString("refreshToken"))
        }
    } catch (error: Exception) {
        // Key loss/backup restore/corruption must never erase the account SDK or task databases.
        Log.w("LobsterAuth", "Stored business session unavailable type=${error.javaClass.simpleName}")
        clear()
        null
    }

    override fun save(owner: String, tokens: BusinessTokens) {
        val record = JSONObject().put("version", 1).put("environment", environment).put("owner", owner)
            .put("accessToken", tokens.accessToken).put("refreshToken", tokens.refreshToken)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        val bytes = byteArrayOf(1) + cipher.iv + cipher.doFinal(record.toString().toByteArray(Charsets.UTF_8))
        require(bytes.size <= 65_536)
        val output = file.startWrite()
        try { output.write(bytes); file.finishWrite(output) }
        catch (error: Exception) { file.failWrite(output); throw error }
    }
    override fun clear() { file.delete() }
    private fun key(create: Boolean): SecretKey {
        val alias = "lobster_business_session_v1"
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(alias, null) as? SecretKey)?.let { return it }
        check(create) { "Business session key unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }
}

// InputStream.readNBytes is unavailable on some supported Android releases.
private fun java.io.InputStream.readNBytesCompat(limit: Int): ByteArray {
    val output = java.io.ByteArrayOutputStream()
    val buffer = ByteArray(4096)
    while (output.size() < limit) {
        val count = read(buffer, 0, minOf(buffer.size, limit - output.size()))
        if (count < 0) break
        output.write(buffer, 0, count)
    }
    return output.toByteArray()
}
