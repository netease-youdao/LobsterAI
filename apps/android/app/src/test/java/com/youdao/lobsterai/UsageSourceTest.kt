package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.math.BigDecimal

class UsageSourceTest {
    private fun group(source: String? = null, platform: String? = null): UsageGroup {
        val item = JSONObject().put("sessionId","scheduled:im:unchanged").put("sessionTitle","report.pdf")
            .put("requestCount",3).put("displayCreditsUsed","1.2345")
            .put("sessionSource",source).put("imPlatform",platform)
        return UsageParser.turns(JSONObject().put("total",1).put("page",1).put("pageSize",20)
            .put("items",org.json.JSONArray().put(item))).items.single()
    }
    @Test fun parsesSourceWithoutChangingIdentityTitleCreditsOrMissingMessage() {
        val value=group("scheduled","popo")
        assertEquals("scheduled:im:unchanged:",value.id)
        assertEquals("report.pdf",value.title(AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals(BigDecimal("1.2345"),value.credits)
        assertEquals(3,value.calls)
        assertNull(value.message)
        assertEquals("定时任务",value.sourceLabel(AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("Scheduled task",value.sourceLabel(AppLanguage.ENGLISH))
    }
    @Test fun onlyExplicitKnownSourcesAreDisplayed() {
        listOf(null,"","manual","unknown").forEach { assertNull(group(it,"popo").sourceLabel(AppLanguage.ENGLISH)) }
        assertEquals("IM 会话",group("im","unknown").sourceLabel(AppLanguage.SIMPLIFIED_CHINESE))
        assertEquals("IM conversation",group("im").sourceLabel(AppLanguage.ENGLISH))
    }
    @Test fun allSupportedPlatformsHaveLocalizedNames() {
        listOf("weixin","dingtalk","feishu","wecom","qq","nim","netease-bee","popo","telegram","discord","email").forEach {
            AppLanguage.entries.forEach { language ->
                val label=group("im",it).sourceLabel(language)!!
                assertTrue(label.startsWith("IM · "))
                assertFalse(label.contains("platform."))
            }
        }
        assertEquals("IM · 飞书",group("im","feishu").sourceLabel(AppLanguage.SIMPLIFIED_CHINESE))
    }
}
