package com.youdao.lobsterai

import org.json.JSONObject
import java.util.Locale

/** Presentation only: the opaque model ref is never used as a model ID. */
internal data class ModelIconIdentity(val name: String, val provider: String? = null, val modelId: String? = null)
internal class ModelIconCatalog(private val entries: JSONObject) {
    fun iconKey(identity: ModelIconIdentity): String? {
        val name = normalize(identity.name)
        val exact = identity.modelId?.let(entries::optJSONObject)
        if (exact != null) {
            if (!exact.optBoolean("requiresProviderKey")) exact.string("iconKey")?.let { return it }
            val provider = identity.provider?.let(::normalize)
            val variants = exact.optJSONObject("providers")
            return variants?.keys()?.asSequence()?.firstOrNull { normalize(it) == provider }
                ?.let { variants.optJSONObject(it)?.string("iconKey") }
        }
        val matches = entries.keys().asSequence().mapNotNull { id ->
            val entry = entries.optJSONObject(id) ?: return@mapNotNull null
            entry.takeIf { normalize(id) == name || normalize(it.optString("displayName")) == name ||
                variants(it).any { variant -> normalize(variant.optString("displayName")) == name } }
        }.toList().takeIf { name.isNotEmpty() }.orEmpty()
        if (matches.isEmpty()) return desktopFallback(identity)
        val presets = matches.mapNotNull { it.string("iconKey") }.filter { it in setOf("BalancedModel", "UltimateModel") }.toSet()
        if (presets.size == 1) return presets.first()
        providerIcon(identity.provider)?.let { return it }
        val keys = matches.flatMap { entry ->
            val icon = entry.string("iconKey")
            if (!entry.optBoolean("requiresProviderKey") && icon != null) listOf(icon)
            else variants(entry).mapNotNull { it.string("iconKey") }
        }.toSet()
        return keys.singleOrNull() ?: desktopFallback(identity)
    }
    companion object {
        fun parse(text: String) = ModelIconCatalog(JSONObject(text).getJSONObject("data").getJSONObject("value"))
        private fun normalize(value: String) = value.trim().lowercase(Locale.ROOT)
        private fun JSONObject.string(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotEmpty() }
        private fun variants(entry: JSONObject): List<JSONObject> {
            val providers = entry.optJSONObject("providers") ?: return emptyList()
            return providers.keys().asSequence().mapNotNull(providers::optJSONObject).toList()
        }
        private val providers = mapOf("openai" to "OpenAI",
            "anthropic" to "Anthropic",
            "deepseek" to "DeepSeek",
            "qwen" to "Qwen",
            "zhipu" to "Zhipu",
            "qianfan" to "Qianfan",
            "volcengine" to "Volcengine",
            "moonshot" to "Moonshot",
            "minimax" to "MiniMax",
            "gemini" to "Gemini",
            "ollama" to "Ollama",
            "openrouter" to "OpenRouter",
            "github-copilot" to "GitHubCopilot",
            "youdaozhiyun" to "YouDaoZhiYun",
            "happyhorse" to "HappyHorse",
            "xai" to "Xai",
            "stepfun" to "Stepfun",
            "xiaomi" to "Xiaomi",
            "doubao" to "Doubao",
            "lm-studio" to "LmStudio",
            "custom" to "Custom")
        private val hints = listOf("Doubao" to listOf("doubao", "豆包"),
            "DeepSeek" to listOf("deepseek"),
            "MiniMax" to listOf("minimax"),
            "Moonshot" to listOf("kimi", "moonshot"),
            "Zhipu" to listOf("glm", "zhipu"),
            "Qwen" to listOf("qwen", "qwq", "qvq"),
            "Anthropic" to listOf("claude", "anthropic"),
            "Gemini" to listOf("gemini"),
            "OpenAI" to listOf("gpt", "openai"),
            "YouDaoZhiYun" to listOf("hy3", "youdao"))
        private fun providerIcon(provider: String?) = provider?.let { providers[normalize(it)] }
        fun desktopFallback(identity: ModelIconIdentity): String? {
            val name = normalize(identity.name)
            if (name in listOf("快速", "fast")) return "BalancedModel"
            if (name in listOf("旗舰", "flagship")) return "UltimateModel"
            providerIcon(identity.provider)?.let { return it }
            return hints.firstOrNull { (_, words) -> words.any(name::contains) }?.first
        }
    }
}
