package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigDecimal

class ModelPricingTest {
    private val format = PricingFormat(AppLanguage.SIMPLIFIED_CHINESE)
    private fun record(json: String) = PricingRecord(JSONObject(json))
    @Test fun rangeUsesOnlyExplicitTierBounds() {
        assertEquals("—", format.range(record("""{"contextWindow":1000000}""")))
        assertEquals("输入 ≤ 1,000,000 tokens", format.range(record("""{"inputTokensMin":0,"inputTokensMax":1000000}""")))
        assertEquals("500,000 < 输入 ≤ 1,000,000 tokens", format.range(record("""{"inputTokensMin":500000,"inputTokensMax":1000000}""")))
        assertEquals("输入 > 500,000 tokens", format.range(record("""{"inputTokensMin":500000}""")))
    }
    @Test fun mediaConditionsHaveWebPrecedenceAndNoInventedPixelRange() {
        assertEquals("视频生成 / 720p / 5s / 无音频 / 参考输入 / 无视频输入", format.mediaLabel(record("""{"label":"should not append","mode":"视频生成","resolution":"720p","duration":5,"audio":false,"reference":true,"hasVideoInput":false,"outputPixelsMax":999999}""")))
        assertEquals("服务端说明\n第二行", format.mediaLabel(record("""{"label":"服务端说明\\n第二行","outputPixelsMax":999999}""")))
        assertEquals("标准", format.mediaLabel(record("""{"reference":false,"outputPixelsMax":999999}""")))
    }
    @Test fun descriptionUsesOneUntruncatedServerField() {
        assertEquals("介绍\n第二行",record("""{"description":"介绍\\n第二行","pricingDescription":"不拼接","capabilities":"不拼接"}""").description)
        assertEquals("计费",record("""{"description":"  ","pricingDescription":"计费","capabilities":"能力"}""").description)
    }
    @Test fun missingPricesRemainMissingAndZeroIsPreserved() {
        val tier = record("""{"inputCredits":0,"outputCredits":null}""")
        assertEquals(BigDecimal.ZERO, tier.number("inputCredits"))
        assertNull(tier.number("outputCredits"))
        assertEquals("—", format.number(null))
        assertEquals("0 积分 / 张", format.amount(BigDecimal.ZERO,"张"))
        assertEquals("3.1256",format.amount(BigDecimal("3.1256"),null))
    }
    @Test fun optionalCapabilityFlagsAndConversionAreNotInferred() {
        val data = record("""{"description":"可读图","limitedFreeActive":true,"unitCredits":10}""")
        assertNull(data.flag("supportsImage")); assertNull(data.number("creditsPerYuan"))
        assertEquals(BigDecimal.TEN,data.number("unitCredits"))
    }
    @Test fun brandsMatchIosFallbacks() {
        assertEquals("volcengine",record("""{"modelId":"seedance-video"}""").brand)
        assertEquals("minimax",record("""{"modelName":"Hailuo"}""").brand)
        assertNull(record("""{"modelName":"Unknown Model"}""").brand)
    }
    @Test fun malformedCollectionsFailDuringDecodeInsteadOfRendering() {
        val malformed = listOf(
            """{"textModels":[null],"imageModels":[],"videoModels":[]}""",
            """{"textModels":[{"modelId":"a","modelName":"A","pricingTiers":[5]}],"imageModels":[],"videoModels":[]}""",
            """{"textModels":{},"imageModels":[],"videoModels":[]}""")
        malformed.forEach { json ->
            assertThrows(org.json.JSONException::class.java) { parsePricingCatalog(JSONObject(json)) }
        }
        assertTrue(parsePricingCatalog(JSONObject("""{"textModels":[],"imageModels":[],"videoModels":[]}""")).records("textModels").isEmpty())
    }

}
