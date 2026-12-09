package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AgentSettingsExcerptTest {
    @Test fun usesReadableFragmentsAndLimitsListItems() {
        val source = "# Identity\n\nUse **clear** [words](https://example.org).\n\n- One\n- Two\n- Three\n- Four\n\n## Later heading"
        assertEquals("Identity · Use clear words. · One · Two · Three", agentSettingsExcerpt(source))
    }
    @Test fun codeTablesAndDividersDoNotBecomePreviews() {
        val source = "~~~\ncode\n~~~\n\n| Name | Value |\n| --- | --- |\n| A | B |\n\n---"
        assertNull(agentSettingsExcerpt(source))
    }
}
