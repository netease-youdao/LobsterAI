package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ExpertAvatarCatalogTest {
    private val url = "https://ydhardwarecommon.nosdn.127.net/8525b055a1e60bf11a73722ade9fb764.webp"
    private val catalogUrl = "https://shared.ydstatic.com/expert/catalog.json"
    private fun envelope(value: Any) = JSONObject().put("data", JSONObject().put("value", value)).toString().toByteArray()
    private fun manifest(hash: String = "a".repeat(64)) = JSONObject().put("schemaVersion", 1)
        .put("version", "2026-11-18.6").put("sha256", hash).put("catalogUrl", catalogUrl)
    private fun rejected(block: () -> Unit) { assertTrue(runCatching(block).isFailure) }

    @Test fun contentWriterHashAndLegacyPalettesMatchIOS() {
        assertEquals("expert_url_v1_87ea40fb669b450ce50c83581d03246fb94e2e8d9528e2b33d6921ff3757163b", ExpertAvatarReference.key(url))
        for (key in listOf(ExpertAvatarReference.DEFAULT, ExpertAvatarReference.key(url))) {
            assertTrue(ExpertAvatarReference.isExpert(key))
            assertEquals(AgentAvatarPalettes.fallback, AgentAvatarPalettes.resolve(key))
            assertEquals(AgentAvatarPalettes.main, AgentAvatarPalettes.resolve(key, true))
        }
        listOf(null, "", "expert_url_v1_", "expert_url_v1_" + "A".repeat(64),
            "expert_url_v1_" + "a".repeat(63), " expert_default_v1", url, "🤖", "agent-avatar-svg:code")
            .forEach { assertFalse(ExpertAvatarReference.isExpert(it)) }
    }
    @Test fun urlsUseDesktopAllowlistAndOriginalPathChecks() {
        listOf(url, "https://shared.ydstatic.com/a+b.PNG", "https://shared.ydstatic.com/a%20b.jpg")
            .forEach { assertNotNull(it, ExpertAvatarReference.imageUrl(it)) }
        listOf("http://shared.ydstatic.com/a.png", "https://evil.com/a.png", "https://shared.ydstatic.com.evil.com/a.png",
            "https://shared.ydstatic.com:443/a.png", "https://a@shared.ydstatic.com/a.png", "https://shared.ydstatic.com/a.png?x",
            "https://shared.ydstatic.com/a.png#x", "https://shared.ydstatic.com//a.png", "https://shared.ydstatic.com/a/../a.png",
            "https://shared.ydstatic.com/%2e%2e/a.png", "https://shared.ydstatic.com/a%2fb.png", "https://shared.ydstatic.com/a%252fb.png",
            "https://shared.ydstatic.com/a%00b.png", "https://shared.ydstatic.com/a.svg", "https://shared.ydstatic.com/a.gif",
            "https://shared.ydstatic.com/a%23b.png", "https://shared.ydstatic.com/a%3fb.png", "https://shared.ydstatic.com/a\\b.png")
            .forEach { assertNull(it, ExpertAvatarReference.imageUrl(it)) }
    }
    @Test fun manifestAcceptsBothEnvelopeFormatsAndRejectsMalformedTypes() {
        assertEquals(ExpertAvatarManifest.parse(envelope(manifest())), ExpertAvatarManifest.parse(envelope(manifest().toString())))
        listOf(JSONObject.NULL, 1, false, 0.5, org.json.JSONArray(), "42", "null", "oops")
            .forEach { rejected { ExpertAvatarManifest.parse(envelope(it)) } }
        listOf(manifest().put("schemaVersion", "1"), manifest().put("schemaVersion", true), manifest().put("version", 7),
            manifest().put("version", ""), manifest().put("version", "x".repeat(101)), manifest().put("sha256", "A".repeat(64)),
            manifest().put("catalogUrl", "http://evil.com/catalog.json"))
            .forEach { rejected { ExpertAvatarManifest.parse(envelope(it)) } }
        rejected { ExpertAvatarManifest.parse(ByteArray(32 * 1024 + 1)) }
    }
    @Test fun catalogVerifiesIntegrityAndPersistsOnlyValidatedMappings() {
        val raw = """{"schemaVersion":1,"version":"2026-11-18.6","experts":[{"icon":" $url ","prompt":"private prompt"},{"icon":"https://evil.com/a.png"},{"icon":42},{"icon":"expert_default_v1"}]}""".toByteArray()
        val m = ExpertAvatarManifest.parse(envelope(manifest(ExpertAvatarReference.digest(raw))))
        val catalog = ExpertAvatarCatalog.parse(raw, m)
        assertEquals(mapOf(ExpertAvatarReference.key(url) to url), catalog.images)
        assertFalse(catalog.encode().toString(Charsets.UTF_8).contains("prompt"))
        assertEquals(catalog, ExpertAvatarCatalog.restore(catalog.encode()))
        rejected { ExpertAvatarCatalog.parse(raw + 32.toByte(), m) }
        rejected { ExpertAvatarCatalog.parse(raw, m.copy(version = "different")) }
        rejected { ExpertAvatarCatalog.parse(ByteArray(4 * 1024 * 1024 + 1), m) }
        val tampered = JSONObject(catalog.encode().toString(Charsets.UTF_8)).put("images", JSONObject().put(ExpertAvatarReference.key(url), "https://shared.ydstatic.com/wrong.png"))
        assertNull(ExpertAvatarCatalog.restore(tampered.toString().toByteArray()))
        assertNull(ExpertAvatarCatalog.restore(ByteArray(3 * 1024 * 1024 + 1)))
        assertNull(ExpertAvatarCatalog.restore("garbage".toByteArray()))
    }
    @Test fun environmentsMatchIOSCatalogEndpoints() {
        assertEquals("https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/test/expert-store", AppEnvironment.TEST.expertAvatarCatalogUrl)
        assertEquals("https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/expert-store", AppEnvironment.PRODUCTION.expertAvatarCatalogUrl)
    }
}
