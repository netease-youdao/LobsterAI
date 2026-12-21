package com.youdao.lobsterai

import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class ModelPickerPricingTest {
    private fun record(fields: String) = PricingRecord(JSONObject(fields))
    private fun price(id: String?, records: List<PricingRecord>, presets: List<PricingRecord> = emptyList(),
        source: RemoteModelSource = RemoteModelSource.SUBSCRIPTION) = pickerPrice(id, source, records, presets, Instant.parse("2026-11-05T00:00:00Z"))
    @Test fun matchesOnlyExactIdAndNeverCustomNames() {
        val records = listOf(record("""{"modelId":"Exact-ID","modelName":"Name","costMultiplier":1.085}"""))
        assertEquals("x1.09", price("Exact-ID", records)?.label)
        for (id in listOf(null, "", "exact-id", "Name")) assertNull(price(id, records))
        assertNull(price("Exact-ID", records, source = RemoteModelSource.CUSTOM))
        assertNull(price("Exact-ID", records + records))
    }
    @Test fun presetsUseAuthenticatedCatalogAndValidatedPresetIdentity() {
        val presets = parsePresetPrices(JSONArray("""[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0},{"modelId":"yd-ultra","presetId":"ultimate","costMultiplier":2.37}]"""))
        assertEquals("x0.00", price("yd-fast", emptyList(), presets)?.label)
        assertEquals("x2.37", price("yd-ultra", emptyList(), presets)?.label)
        assertNull(price("yd-fast", presets))
        assertNull(price("yd-fast", emptyList(), presets, RemoteModelSource.CUSTOM))
        assertNull(price("yd-fast", emptyList(), listOf(record("""{"modelId":"yd-fast","presetId":"ultimate","costMultiplier":1}"""))))
        assertNull(price("yd-fast", emptyList(), presets + presets))
    }
    @Test fun promotionCanStandAloneAndMalformedTagsDoNotHidePrices() {
        val model = record("""{"modelId":"m","customTag":{"text":" 限时6折 ","textEn":"40% off"}}""")
        val promotion = price("m", listOf(model))!!
        assertTrue(promotion.hasBadges)
        assertEquals("限时6折", promotion.customTag?.text)
        assertEquals("40% off", promotion.customTag?.textEn)
        for (tag in listOf("null", """{"text":42}""", """{"text":" "}""")) {
            val malformed = record("""{"modelId":"m","costMultiplier":1,"customTag":$tag}""")
            val metadata = price("m", listOf(malformed))!!
            assertFalse(metadata.hasBadges)
            assertEquals("x1.00", metadata.label)
        }
    }
    @Test fun invalidAndExpiredPricesAreNotInvented() {
        for (rate in listOf("null", "-1", "0", "\"invalid\"")) {
            assertNull(price("m", listOf(record("""{"modelId":"m","costMultiplier":$rate}""")))?.label)
        }
        val free = record("""{"modelId":"m","costMultiplier":2,"limitedFreeActive":true,"subscriptionPriority":true}""")
        assertEquals("x0.00", price("m", listOf(free))?.label)
        assertTrue(price("m", listOf(free))!!.free)
        assertTrue(price("m", listOf(free))!!.priority)
        for (boundary in listOf("\"limitedFreeEndAt\":\"2020-01-01T00:00:00Z\"", "\"limitedFreeStartAt\":\"2099-01-01T00:00:00Z\"")) {
            val stale = record("""{"modelId":"m","costMultiplier":0,"limitedFreeActive":true,$boundary}""")
            assertFalse(price("m", listOf(stale))!!.free)
            assertNull(price("m", listOf(stale))?.label)
        }
    }
    @Test fun displayIdCannotChangeExecutionKey() {
        val model = RemoteModelCatalogItem("opaque", "7", RemoteModelSource.SUBSCRIPTION, "Name", null,
            true, true, true, listOf("off", "high"), "high")
        assertEquals(model.key, model.copy(modelId = "yd-fast").key)
        assertEquals(model.thinkingOptions, model.copy(modelId = "yd-fast").thinkingOptions)
    }
    @Test fun exactIconIdOverridesNameAndPreservesProviderAmbiguity() {
        val icons = ModelIconCatalog.parse("""{"data":{"value":{"MiniMax-M2.5":{"iconKey":"MiniMax"},"minimax-m2.5":{"iconKey":"Qianfan"},"multi":{"requiresProviderKey":true,"providers":{"moonshot":{"iconKey":"Moonshot"},"qianfan":{"iconKey":"Qianfan"}}}}}}""")
        assertEquals("MiniMax", icons.iconKey(ModelIconIdentity("wrong", "openai", "MiniMax-M2.5")))
        assertEquals("Qianfan", icons.iconKey(ModelIconIdentity("wrong", null, "minimax-m2.5")))
        assertNull(icons.iconKey(ModelIconIdentity("Kimi", "unknown", "multi")))
        assertEquals("Moonshot", icons.iconKey(ModelIconIdentity("wrong", "moonshot", "multi")))
        assertEquals("Moonshot", icons.iconKey(ModelIconIdentity("Kimi-K3.1-pro")))
    }
}
