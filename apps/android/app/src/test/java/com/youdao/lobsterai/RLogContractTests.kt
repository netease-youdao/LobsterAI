package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test
import java.net.URLDecoder
import java.util.UUID

class RLogContractTests {
    @Test fun sharedDimensionsUseStableValuesAndNeverForwardUnknownLabels() {
        assertEquals("history", RLogContract.page("SESSIONS"))
        assertEquals("fontSize", RLogContract.page("PROFILE_FONT_SIZE"))
        assertEquals("accountClosure", RLogContract.page("ACCOUNT_CLOSURE"))
        assertEquals("unknown", RLogContract.page("private customer page"))
        assertEquals("built_in", RLogContract.agentKind("built_in"))
        assertEquals("preset", RLogContract.agentKind("preset"))
        assertEquals("unknown", RLogContract.agentKind("private-agent-name"))
        assertEquals("unknown", RLogContract.agentKind(null))
        assertEquals("online", RLogContract.connectionStatus("online"))
        assertEquals("offline", RLogContract.connectionStatus("offline"))
        assertEquals("unknown", RLogContract.connectionStatus("unexpected private value"))
        assertEquals("unknown", RLogContract.connectionStatus(null))
        assertEquals("system", RLogContract.font(true, 3))
        assertEquals("3", RLogContract.font(false, 3))
        assertEquals("4", RLogContract.font(false, 99))
        assertEquals("0", RLogContract.font(false, -1))
    }

    @Test fun recommendationIdsAreStableAndCategoryScoped() {
        assertEquals("daily-work.1", RLogContract.recommendationExample("daily-work", 0))
        assertEquals("creative.3", RLogContract.recommendationExample("creative", 2))
        assertNotEquals(RLogContract.recommendationExample("content", 0), RLogContract.recommendationExample("research", 0))
        assertNull(RLogContract.recommendationExample("user prompt", 0))
        assertNull(RLogContract.recommendationExample("content", -1))
        assertNull(RLogContract.recommendationExample("content", 3))
    }

    @Test fun newFieldsSurviveTheActualWireEncoder() {
        val installation = RLogInstallation(UUID.randomUUID().toString(), "official")
        val samples = listOf(
            RLogAction.INPUT to mapOf("operation" to "recovery", "stage" to "receipt", "outcome" to "accepted",
                "command_id" to UUID.randomUUID().toString(), "page" to "cloud_followup"),
            RLogAction.FILE to mapOf("operation" to "export", "entry" to "markdown_link", "version_mode" to "pinned"),
            RLogAction.CONVERSATION to mapOf("operation" to "media_confirm", "decision" to "allow_turn", "entry" to "video"),
            RLogAction.DEVICE to mapOf("operation" to "select", "connection_status" to RLogContract.connectionStatus("online")),
            RLogAction.HISTORY to mapOf("operation" to "filter_agent", "outcome" to "selected"),
            RLogAction.FILE to mapOf("operation" to "resume_upload", "attachment_count" to "2", "resource_source" to "input_attachment"),
            RLogAction.FILE to mapOf("operation" to "download", "file_bytes" to "512", "file_category" to RLogContract.fileCategory("application/pdf")),
            RLogAction.VOICE to mapOf("operation" to "record", "stage" to "recording_end", "recording_duration_ms" to "1234"),
            RLogAction.RECOMMENDATION to mapOf("recommendation_id" to "daily-work", "example_id" to "daily-work.1"),
            RLogAction.MODEL to mapOf("page" to "conversation", "model_source" to "unknown", "selection_mode" to "keep"),
        )
        samples.forEach { (action, fields) ->
            val event = RLogEvent(action, fields, RLogContext(1, emptyMap()))
            val url = requireNotNull(event.url(installation, "official"))
            val query = url.substringAfter('?').split('&').associate {
                it.substringBefore('=') to URLDecoder.decode(it.substringAfter('='), "UTF-8")
            }
            assertEquals("3", query["client_schema_version"])
            assertEquals("android", query["os_platform"])
            assertEquals("lobsterai_android_${action.suffix}", query["action"])
            fields.forEach { (key, value) -> assertEquals(value, query[key]) }
        }
        assertEquals("image", RLogContract.fileCategory("image/png"))
        assertEquals("other", RLogContract.fileCategory("application/x-user-format"))
    }

    @Test fun analyticsWrapperPreservesBusinessResultAndExactException() {
        val value = Any()
        var calls = 0
        assertSame(value, AppAnalytics.measure(RLogAction.FILE, "operation" to "upload") { calls++; value })
        assertEquals(1, calls)
        val failure = java.io.IOException("business failure")
        try {
            AppAnalytics.measure(RLogAction.FILE, "operation" to "upload") { calls++; throw failure }
            fail("Must preserve the business exception")
        } catch (actual: java.io.IOException) { assertSame(failure, actual) }
        assertEquals(2, calls)
        val cancellation = java.util.concurrent.CancellationException()
        try {
            AppAnalytics.measure(RLogAction.FILE) { throw cancellation }
            fail("Must preserve cancellation")
        } catch (actual: java.util.concurrent.CancellationException) { assertSame(cancellation, actual) }
    }
    @Test fun pageInteractionsRejectContentFieldsAndSerializeSharedDimensions() {
        val context = RLogContext(1, emptyMap())
        val installation = RLogInstallation(UUID.randomUUID().toString(), "official")
        val samples = mapOf(
            RLogAction.SEARCH to mapOf("operation" to "query", "result_count" to "3"),
            RLogAction.AGENT_SETTINGS to mapOf("operation" to "save", "section" to "userProfile"),
            RLogAction.CONVERSATION to mapOf("operation" to "copy_reply", "page" to "conversation"),
            RLogAction.CHECK_IN to mapOf("operation" to "claim", "entry" to "home"),
            RLogAction.STORAGE to mapOf("operation" to "clear", "category" to "temporary"),
            RLogAction.DRAWER to mapOf("operation" to "toggle_group", "outcome" to "collapsed"),
            RLogAction.HELP to mapOf("operation" to "open_document", "category" to "privacy"),
            RLogAction.PRICING to mapOf("operation" to "change_category", "category" to "video"),
            RLogAction.NAVIGATION to mapOf("page" to "agent_settings_detail", "section" to "model"),
            RLogAction.USAGE to mapOf("operation" to "retry", "category" to "sessionsPage"),
        )
        samples.forEach { (action, fields) ->
            assertNotNull(action.name, RLogEvent(action, fields, context).url(installation, "official"))
            listOf("query", "text", "title", "agent_id", "model_id", "url", "path", "email", "token", "error").forEach { key ->
                assertNull("$action leaked $key", RLogEvent(action, fields + (key to "private"), context).url(installation, "official"))
            }
        }
        assertFalse(RLogEvent(RLogAction.SEARCH, mapOf("result_count" to "-1"), context).valid())
        assertFalse(RLogEvent(RLogAction.HELP, mapOf("category" to "https://private.invalid"), context).valid())
        mapOf("HOME" to "new_task", "TASK_SEARCH" to "search", "AGENT_SETTINGS" to "agent_settings",
            "PROFILE_HELP" to "help", "PROFILE_STORAGE" to "storage", "PROFILE_PRICING" to "modelPricing")
            .forEach { (screen, page) -> assertEquals(page, RLogContract.page(screen)) }
    }

}
