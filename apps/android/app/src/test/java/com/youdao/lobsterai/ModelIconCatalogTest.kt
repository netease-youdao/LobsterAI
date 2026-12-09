package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class ModelIconCatalogTest {
    private val catalog = ModelIconCatalog.parse("""{"data":{"value":{
        "yd-fast":{"displayName":"快速","iconKey":"BalancedModel"},
        "yd-ultra":{"displayName":"旗舰","iconKey":"UltimateModel"},
        "new-model":{"displayName":"New Model","iconKey":"Gemini"},
        "glm-5.1":{"displayName":"GLM-5.1","requiresProviderKey":true,"providers":{
            "zhipu":{"displayName":"GLM-5.1","iconKey":"Zhipu"},"qianfan":{"displayName":"GLM-5.1","iconKey":"Qianfan"}}},
        "deepseek":{"displayName":"DeepSeek-V4-Pro","iconKey":"DeepSeek"}
    }}}""")
    @Test fun presetsPrecedeProvider() {
        assertEquals("BalancedModel", catalog.iconKey(ModelIconIdentity("快速", "openai")))
        assertEquals("UltimateModel", catalog.iconKey(ModelIconIdentity("旗舰")))
        assertEquals("BalancedModel", ModelIconCatalog.desktopFallback(ModelIconIdentity("Fast")))
        assertEquals("UltimateModel", ModelIconCatalog.desktopFallback(ModelIconIdentity("Flagship")))
    }
    @Test fun nameMappingAndProviderPrecedenceMatchIOS() {
        assertEquals("Gemini", catalog.iconKey(ModelIconIdentity(" New Model ")))
        assertEquals("DeepSeek", catalog.iconKey(ModelIconIdentity("DeepSeek-V4-Pro")))
        assertEquals("OpenAI", catalog.iconKey(ModelIconIdentity("DeepSeek-V4-Pro", "openai")))
    }
    @Test fun ambiguousProviderUsesDesktopHintUnlessSpecified() {
        assertEquals("Zhipu", catalog.iconKey(ModelIconIdentity("GLM-5.1")))
        assertEquals("Qianfan", catalog.iconKey(ModelIconIdentity("GLM-5.1", "qianfan")))
    }
    @Test fun unknownModelsUseDesktopFallbackWithoutInventedAliases() {
        assertEquals("Qwen", catalog.iconKey(ModelIconIdentity("Qwen-New-Version")))
        assertEquals("Doubao", catalog.iconKey(ModelIconIdentity("豆包")))
        assertNull(catalog.iconKey(ModelIconIdentity("Unknown")))
        assertNull(catalog.iconKey(ModelIconIdentity("通义千问")))
        assertEquals("Custom", catalog.iconKey(ModelIconIdentity("GPT", "custom")))
    }
    @Test fun futureRealModelIdPrecedesDisplayName() {
        assertEquals("Gemini", catalog.iconKey(ModelIconIdentity("DeepSeek-V4-Pro", modelId="new-model")))
    }
    @Test fun malformedMappingIsRejected() {
        assertTrue(runCatching { ModelIconCatalog.parse("{\"data\":{}}") }.isFailure)
    }
    @Test fun catalogUrlsFollowAppEnvironment() {
        assertEquals("https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/models-by-id", AppEnvironment.TEST.modelIconCatalogUrl)
        assertEquals("https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/models-by-id", AppEnvironment.PRODUCTION.modelIconCatalogUrl)
    }
}
