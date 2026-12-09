package com.youdao.lobsterai

/** Selection identity comes from the input summary, never from a reply's display name. */
internal object RemoteInputModelSelection {
    data class Preparation(val model: RemoteModelCatalogItem?, val thinking: String?)

    fun effectiveSessionModel(input: RemoteInputModel?, models: List<RemoteModelCatalogItem>): RemoteModelCatalogItem? {
        input ?: return null
        val version = input.version.takeIf { it.isNotEmpty() && it.all(Char::isDigit) }?.toBigIntegerOrNull() ?: return null
        return models.firstOrNull {
            it.available && it.ref == input.ref &&
                it.source.name.lowercase(java.util.Locale.ROOT) == input.source &&
                it.version.takeIf { value -> value.isNotEmpty() && value.all(Char::isDigit) }
                    ?.toBigIntegerOrNull()?.let { current -> current >= version } == true
        }
    }

    fun preparation(key: String, create: Boolean, thinking: String?, models: List<RemoteModelCatalogItem>): Preparation {
        if (key == (if (create) "__inherit_agent__" else "__keep_session__")) return Preparation(null, null)
        val model = models.firstOrNull { it.key == key && it.available }
            ?: throw IllegalArgumentException("模型列表已更新，草稿已保留，请重新选择模型后发送。")
        val level = thinking?.takeIf { it.isNotBlank() }
        require(level == null || level in model.thinkingOptions) { "思考档位已更新，草稿已保留，请重新选择后发送。" }
        return Preparation(model, level)
    }
}
