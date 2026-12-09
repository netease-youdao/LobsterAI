package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.util.UUID

/** Exercises production catalog requests and SQLite search using in-process HTTP replies only. */
@RunWith(AndroidJUnit4::class)
class RemoteTaskSearchCatalogTest {
    private class Transport : URLStreamHandler() {
        var reply = JSONObject()
        var beforeReply: (() -> Unit)? = null
        val queries = mutableListOf<String>()
        override fun openConnection(url: URL): URLConnection = object : HttpURLConnection(url) {
            override fun connect() = Unit
            override fun disconnect() = Unit
            override fun usingProxy() = false
            override fun getResponseCode() = 200
            override fun getInputStream(): ByteArrayInputStream {
                check(url.path == "/api/remote/v1/sessions") { "Unexpected request: ${url.path}" }
                queries += url.query
                beforeReply?.invoke()
                return ByteArrayInputStream(JSONObject().put("code", 0).put("data", reply)
                    .toString().toByteArray())
            }
        }
    }

    private class Fixture {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = "search-catalog-${UUID.randomUUID()}"
        val owner = "owner-$scope"
        val cache = RemoteSessionCache(context, "$scope.sqlite")
        val transport = Transport()
        val client = RemoteDevicesClient(context)
        init {
            fun field(name: String, value: Any) = RemoteDevicesClient::class.java.getDeclaredField(name)
                .apply { isAccessible = true }.set(client, value)
            // Replace the client store before any request; no application/account cache is touched.
            val storeField = RemoteDevicesClient::class.java.getDeclaredField("sessionCache").apply { isAccessible = true }
            (storeField.get(client) as RemoteSessionCache).close()
            field("sessionCache", cache)
            field("baseUrl", URL(null, "https://fixture.invalid/", transport))
            field("accessToken", "fixture-token")
            field("deviceCredential", "fixture-credential")
            field("syncTarget", RemoteSyncTarget(1, "fixture-space", "1"))
            field("cacheScope", scope)
            field("cacheOwnerId", owner)
        }
        fun close() {
            client.sessionReads.forget(scope)
            client.clearSession()
            cache.close()
            context.deleteDatabase(cache.databaseName)
        }
    }

    private fun fixture(block: (Fixture) -> Unit) {
        val fixture = Fixture()
        try { block(fixture) } finally { fixture.close() }
    }

    private fun item(id: String, date: String = "2026-10-19T00:00:00Z") = JSONObject()
        .put("sessionId", id).put("deviceId", "desktop").put("title", "旧任务 $id")
        .put("updatedAt", date).put("controlVersion", "1").put("latestSeq", "1")
        .put("agent", JSONObject().put("agentId", "writer").put("name", "写作助手"))

    private fun page(id: String, next: String? = null) = JSONObject()
        .put("items", JSONArray().put(item(id))).put("nextCursor", next ?: JSONObject.NULL)

    @Test fun everyCatalogRouteIndexesSummariesBeforeDetailIsOpened() = fixture { f ->
        val client = f.client
        f.transport.reply = page("history", "history-next")
        client.sessions()
        f.transport.reply = page("recent")
        client.recentSessions("desktop")
        f.transport.reply = page("device", "device-next")
        client.sessions(deviceId = "desktop")
        f.transport.reply = page("agent", "agent-next")
        client.sessions(deviceId = "desktop", agentId = "writer")
        f.transport.reply = page("agent-older")
        client.sessions(deviceId = "desktop", agentId = "writer", cursor = "agent-next")
        f.transport.reply = page("history-older")
        client.sessions(cursor = "history-next")
        f.transport.reply = page("device-older")
        client.sessions(deviceId = "desktop", cursor = "device-next")

        val expected = setOf("history", "recent", "device", "agent", "agent-older", "history-older", "device-older")
        assertEquals(expected, client.localTaskSearch(f.owner, "旧任务").map { it.id }.toSet())
        assertEquals(expected, client.localTaskSearch(f.owner, "").map { it.id }.toSet())
        expected.forEach { id ->
            assertEquals(id, client.localTaskSearchSession(f.owner, id)?.id)
            assertNull("Search opening must not require a snapshot", f.cache.snapshot(f.scope, id))
            assertNull(f.cache.seq(f.scope, id))
        }
        assertEquals("Local search and opening must not issue requests", 7, f.transport.queries.size)
        assertTrue(f.transport.queries.any { "cursor=agent-next" in it && "agentId=writer" in it })

        // Recent and filtered pages must not replace global history or its pagination cursor.
        assertEquals(listOf("history"), client.cachedSessions()?.items?.map { it.id })
        assertEquals("history-next", client.cachedSessions()?.nextCursor)
        assertEquals(listOf("recent"), client.cachedRecentSessions("desktop")?.items?.map { it.id })
        assertEquals(listOf("device"), client.cachedSessions("desktop")?.items?.map { it.id })
        assertEquals("device-next", client.cachedSessions("desktop")?.nextCursor)
        assertEquals(listOf("agent"), client.cachedSessions("desktop", "writer")?.items?.map { it.id })
        assertEquals("agent-next", client.cachedSessions("desktop", "writer")?.nextCursor)
    }

    @Test fun catalogRefreshPreservesOlderSearchRowsAndDetailReplayPosition() = fixture { f ->
        val snapshot = JSONObject().put("session", item("detail"))
            .put("snapshotSeq", "42")
            .put("messages", JSONObject().put("items", JSONArray().put(JSONObject().put("messageId", "m1")))
                .put("beforeCursor", "older-messages"))
        assertTrue(f.cache.saveSnapshot(f.scope, "detail", "desktop", "42", snapshot))
        f.transport.reply = page("older")
        f.client.sessions(cursor = "older-page")
        f.transport.reply = page("detail")
        f.client.sessions("desktop", "writer")
        f.client.sessions("desktop", "writer")
        f.transport.reply = page("new-first-page")
        f.client.sessions()
        assertEquals(setOf("detail", "older", "new-first-page"),
            f.client.localTaskSearch(f.owner, "").map { it.id }.toSet())
        assertEquals(3, f.client.localTaskSearch(f.owner, "").size)
        assertEquals(snapshot.toString(), f.cache.snapshot(f.scope, "detail").toString())
        assertEquals("42", f.cache.seq(f.scope, "detail"))
        assertTrue(runCatching { f.client.localTaskSearch("other-owner", "") }.isFailure)
        assertTrue(runCatching { f.client.localTaskSearchSession("other-owner", "detail") }.isFailure)
        f.client.deleteCachedSession("older", "desktop")
        assertNull(f.client.localTaskSearchSession(f.owner, "older"))
        assertFalse(f.client.localTaskSearch(f.owner, "").any { it.id == "older" })
    }

    @Test fun inFlightPageCannotRestoreDeletedTaskToSearch() = fixture { f ->
        f.transport.reply = page("removed")
        f.client.sessions()
        f.transport.beforeReply = { f.client.deleteCachedSession("removed", "desktop") }
        f.client.sessions(cursor = "older-page")
        assertTrue(f.client.localTaskSearch(f.owner, "").isEmpty())
        assertNull(f.client.localTaskSearchSession(f.owner, "removed"))
        assertTrue(f.client.cachedSessions()?.items.orEmpty().isEmpty())
    }
}
