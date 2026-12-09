package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteMarkdownTest {
    @Test fun normalizesMathOutsideCode() {
        val normalized = RemoteMarkdown.normalize("公式 \\(x^2\\) 和 ${'$'}${'$'}\n\\frac{1}{2}\n${'$'}${'$'}\n\n`\\(raw\\)`")
        assertTrue(normalized.contains("${'$'}${'$'}x^2${'$'}${'$'}"))
        assertTrue(normalized.contains("${'$'}${'$'}\n\\frac{1}{2}\n${'$'}${'$'}"))
        assertTrue(normalized.contains("`\\(raw\\)`"))
    }

    @Test fun leavesPlainMarkdownUntouched() {
        assertEquals("# 标题\n\n**粗体**", RemoteMarkdown.normalize("# 标题\n\n**粗体**"))
    }
}
