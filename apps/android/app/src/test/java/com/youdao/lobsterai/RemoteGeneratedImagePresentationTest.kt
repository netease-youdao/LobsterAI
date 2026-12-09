package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class RemoteGeneratedImagePresentationTest {
    private val image = RemoteContentBlock("artifact", null, "poster.png", artifactId = "image1", availability = "ready")
    private val link = "[poster.png](file:///D:/agent/%E4%B8%BB/poster.png)"
    private fun display(source: String, type: String = "markdown", artifacts: List<RemoteContentBlock> = listOf(image)) =
        RemoteGeneratedImagePresentation.text(source, type, artifacts)

    @Test fun hidesMatchingFileOnlyNoticeAndMediaLines() {
        assertEquals("", display(link, "notice"))
        assertEquals("已生成。\n描述", display("已生成。\nMEDIA:D:/agent/主/poster.png\n描述"))
        assertEquals("", display("MEDIA:`/tmp/poster.png`", "text"))
        assertEquals("", display("MEDIA:D:\\agent\\主\\poster.png"))
    }

    @Test fun preservesErrorsAndNonPresentationBlocks() {
        for (type in listOf("error", "tool_output", "tool_input", "thinking")) {
            assertEquals(link, display(link, type))
            assertEquals("MEDIA:/tmp/poster.png", display("MEDIA:/tmp/poster.png", type))
        }
        for (value in listOf("失败：$link", "$link\n下载失败", "[下载失败](file:///D:/poster.png)",
            "[other.png](file:///D:/other.png)")) {
            assertEquals(value, display(value, "notice"))
        }
    }

    @Test fun preservesOrdinaryPathsLinksCodeAndUnmatchedMedia() {
        for (value in listOf("MEDIA:/tmp/other.png", "MEDIA:https://example.com/poster.png",
            "保存在 D:/agent/poster.png", "正文 $link", link,
            "```text\nMEDIA:/tmp/poster.png\n```", "~~~\nMEDIA:/tmp/poster.png\n~~~",
            "    MEDIA:/tmp/poster.png", "\tMEDIA:/tmp/poster.png",
            "````\n```\nMEDIA:/tmp/poster.png\n````")) {
            assertEquals(value, display(value))
        }
    }

    @Test fun requiresAuthoritativeImageArtifactButKeepsUploadStateIndependent() {
        for (artifacts in listOf(emptyList(), listOf(image.copy(artifactId = null)),
            listOf(image.copy(type = "attachment")), listOf(image.copy(name = "report.pdf")))) {
            assertEquals(link, display(link, "notice", artifacts))
            assertEquals("MEDIA:/tmp/poster.png", display("MEDIA:/tmp/poster.png", artifacts = artifacts))
        }
        assertEquals("", display(link, "notice", listOf(image.copy(availability = "pending"))))
        assertEquals("ready", image.availability)
    }

    @Test fun handlesEncodedNamesAndLiteralPlusWithoutCrashingOnMalformedEscapes() {
        val named = image.copy(name = "海报+1.png")
        assertEquals("", display("MEDIA:/tmp/%E6%B5%B7%E6%8A%A5+1.png", artifacts = listOf(named)))
        assertEquals("MEDIA:/tmp/%ZZ.png", display("MEDIA:/tmp/%ZZ.png"))
        assertEquals("", display("MEDIA:/tmp/%ZZ.png", artifacts = listOf(image.copy(name = "%ZZ.png"))))
    }

    @Test fun preservesSurroundingMarkdownWhitespace() {
        for (text in listOf("    indented code", "正文  ", "\n正文\n", "\tcode", "```\ncode\n```")) {
            assertEquals(text, display(text + "\nMEDIA:/tmp/poster.png"))
            assertEquals(text, display("MEDIA:/tmp/poster.png\n" + text))
        }
    }

    @Test fun leavesPartialStreamingTokensUntilTheyMatchAndSupportsResolvedContent() {
        assertEquals("MEDIA:/tmp/post", display("MEDIA:/tmp/post"))
        assertEquals("", display("MEDIA:/tmp/poster.png"))
        assertEquals("正文", display("正文\nMEDIA:/tmp/poster.png"))
    }
}
