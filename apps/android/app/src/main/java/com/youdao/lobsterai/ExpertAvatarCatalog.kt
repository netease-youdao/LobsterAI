package com.youdao.lobsterai

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.Locale

/** Wire protocol shared with iOS and desktop. The hash uses the original URL's UTF-8 bytes. */
internal object ExpertAvatarReference {
    const val DEFAULT = "expert_default_v1"
    const val PREFIX = "expert_url_v1_"
    fun isDigest(value: String) = value.matches(Regex("[0-9a-f]{64}"))
    fun isImage(value: String) = value.startsWith(PREFIX) && isDigest(value.removePrefix(PREFIX))
    fun isExpert(value: String?) = value != null && (value == DEFAULT || isImage(value))
    fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
    fun key(url: String) = PREFIX + digest(url.toByteArray(Charsets.UTF_8))
    fun assetUrl(value: String): URI? = runCatching {
        require(value.length <= 2048 && value.none { it.isWhitespace() || it.isISOControl() || it == '\\' })
        URI(value).also {
            require(it.scheme.equals("https", true) && it.host?.lowercase(Locale.ROOT) in
                setOf("shared.ydstatic.com", "ydhardwarecommon.nosdn.127.net"))
            require(it.rawUserInfo == null && it.port == -1 && it.rawFragment == null)
        }
    }.getOrNull()
    fun imageUrl(value: String): URI? = runCatching {
        val uri = requireNotNull(assetUrl(value))
        require(uri.rawQuery == null && value.matches(Regex("https://[a-z0-9.-]+/.+", RegexOption.IGNORE_CASE)))
        require(uri.path.substringAfterLast('.').lowercase(Locale.ROOT) in setOf("webp", "png", "jpg", "jpeg"))
        uri.rawPath.removePrefix("/").split('/').forEach { encoded ->
            // URLDecoder is a form decoder: preserve literal '+' in paths.
            val segment = URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8")
            require(segment.isNotEmpty() && segment != "." && segment != "..")
            require(segment.none { it.isISOControl() || it in "%/\\?#" || it == '\uFFFD' })
        }
        uri
    }.getOrNull()
}

internal data class ExpertAvatarManifest(val version: String, val catalogUrl: String, val sha256: String) {
    companion object {
        fun parse(bytes: ByteArray): ExpertAvatarManifest {
            require(bytes.size <= 32 * 1024)
            val value = JSONObject(bytes.toString(Charsets.UTF_8)).getJSONObject("data").get("value")
            val json = when (value) {
                is JSONObject -> value
                is String -> JSONObject(value)
                else -> error("Invalid expert manifest")
            }
            require(json.get("schemaVersion") == 1)
            val version = json.get("version") as String
            val url = json.get("catalogUrl") as String
            val hash = json.get("sha256") as String
            require(version.isNotEmpty() && version.length <= 100)
            require(ExpertAvatarReference.assetUrl(url) != null && ExpertAvatarReference.isDigest(hash))
            return ExpertAvatarManifest(version, url, hash)
        }
    }
}

/** Persist only public avatar mappings, never prompts or account/session data. */
internal data class ExpertAvatarCatalog(val version: String, val sha256: String, val images: Map<String, String>) {
    fun encode(): ByteArray = JSONObject().put("version", version).put("sha256", sha256)
        .put("images", JSONObject(images)).toString().toByteArray(Charsets.UTF_8)
    companion object {
        fun parse(bytes: ByteArray, manifest: ExpertAvatarManifest): ExpertAvatarCatalog {
            require(bytes.size <= 4 * 1024 * 1024 && ExpertAvatarReference.digest(bytes) == manifest.sha256)
            val root = JSONObject(bytes.toString(Charsets.UTF_8))
            require(root.get("schemaVersion") == 1 && root.get("version") == manifest.version)
            val experts = root.getJSONArray("experts")
            require(experts.length() <= 1000)
            val images = mutableMapOf<String, String>()
            for (i in 0 until experts.length()) {
                val raw = experts.getJSONObject(i).opt("icon") as? String ?: continue
                val url = raw.trim()
                if (ExpertAvatarReference.imageUrl(url) != null) images[ExpertAvatarReference.key(url)] = url
            }
            return ExpertAvatarCatalog(manifest.version, manifest.sha256, images)
        }
        fun restore(bytes: ByteArray): ExpertAvatarCatalog? = runCatching {
            require(bytes.size <= 3 * 1024 * 1024)
            val root = JSONObject(bytes.toString(Charsets.UTF_8))
            val version = root.get("version") as String
            val hash = root.get("sha256") as String
            require(version.isNotEmpty() && version.length <= 100 && ExpertAvatarReference.isDigest(hash))
            val json = root.getJSONObject("images")
            require(json.length() <= 1000)
            val images = json.keys().asSequence().associateWith { key ->
                (json.get(key) as String).also { url ->
                    require(ExpertAvatarReference.imageUrl(url) != null && ExpertAvatarReference.key(url) == key)
                }
            }
            ExpertAvatarCatalog(version, hash, images)
        }.getOrNull()
    }
}
