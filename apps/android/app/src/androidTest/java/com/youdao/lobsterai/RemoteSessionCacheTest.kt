package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class RemoteSessionCacheTest {
    @Test fun snapshotAndWaterlineSurviveReopenAndStayScoped() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = UUID.randomUUID().toString()
        val other = UUID.randomUUID().toString()
        val session = UUID.randomUUID().toString()
        val first = RemoteSessionCache(context)
        try {
            first.saveSnapshot(scope, session, "desktop", "42", JSONObject().put("snapshotSeq", "42"))
            val catalogKey = "${scope.length}:$scope|7:desktop|0:"
            first.saveCatalog(catalogKey, JSONObject().put("items", org.json.JSONArray()))
            first.close()
            val reopened = RemoteSessionCache(context)
            try {
                assertEquals("42", reopened.seq(scope, session))
                assertEquals("42", reopened.snapshot(scope, session)?.getString("snapshotSeq"))
                assertNull(reopened.seq(other, session))
                assertEquals(0, reopened.catalog(catalogKey)?.getJSONArray("items")?.length())
                reopened.deleteDevice(scope, "desktop")
                assertNull(reopened.snapshot(scope, session))
                assertNull(reopened.catalog(catalogKey))
            } finally { reopened.close() }
        } finally {
            first.close()
        }
    }

    @Test fun recentCatalogDoesNotReplaceHistoryAndSurvivesReopen() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = UUID.randomUUID().toString()
        val historyKey = "${scope.length}:$scope|7:desktop|0:"
        val recentKey = "$historyKey|recent"
        val first = RemoteSessionCache(context)
        try {
            first.saveCatalog(historyKey, JSONObject().put("items", org.json.JSONArray((1..50).toList())))
            first.saveCatalog(recentKey, JSONObject().put("items", org.json.JSONArray((1..5).toList())))
            first.close()
            val reopened = RemoteSessionCache(context)
            try {
                assertEquals(50, reopened.catalog(historyKey)?.getJSONArray("items")?.length())
                assertEquals(5, reopened.catalog(recentKey)?.getJSONArray("items")?.length())
                reopened.deleteScope(scope)
                assertNull(reopened.catalog(historyKey))
                assertNull(reopened.catalog(recentKey))
            } finally { reopened.close() }
        } finally { first.close() }
    }

    @Test fun recentClientUsesOldCacheUntilRecentExistsAndDeletionCannotRestoreRows() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val owner = UUID.randomUUID().toString()
        val scope = UUID.randomUUID().toString()
        val preferenceKey = "${AppConfiguration.apiBaseUrl.host}|$owner"
        val preferences = context.getSharedPreferences("remote_cache_scopes", android.content.Context.MODE_PRIVATE)
        preferences.edit().putString(preferenceKey, scope).commit()
        val historyKey = "${scope.length}:$scope|7:desktop|0:"
        val recentKey = "$historyKey|recent"
        val store = RemoteSessionCache(context)
        fun catalog(vararg ids: String) = JSONObject().put("items", org.json.JSONArray().apply {
            ids.forEach { put(JSONObject().put("sessionId", it).put("deviceId", "desktop")) }
        })
        try {
            store.saveCatalog(historyKey, catalog("old"))
            val client = RemoteDevicesClient(context)
            assertEquals(listOf("old"), client.persistedRecentSessions(owner, "desktop")?.items?.map { it.id })
            store.saveCatalog(recentKey, catalog("new", "keep"))
            client.openCachedScope(owner)
            assertEquals(listOf("new", "keep"), client.cachedRecentSessions("desktop")?.items?.map { it.id })
            client.deleteCachedSession("new", "desktop")
            assertEquals(listOf("keep"), client.cachedRecentSessions("desktop")?.items?.map { it.id })
            assertEquals(listOf("old"), client.cachedSessions("desktop")?.items?.map { it.id })
            client.deleteCachedSession("keep", "desktop")
            assertEquals(emptyList<String>(), client.persistedRecentSessions(owner, "desktop")?.items?.map { it.id })
            client.deleteCachedDevice("desktop")
            assertNull(client.cachedRecentSessions("desktop"))
        } finally {
            preferences.edit().remove(preferenceKey).commit()
            store.deleteScope(scope)
            store.close()
        }
    }

    @Test fun invalidWaterlineCannotReplaceExistingSnapshot() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val scope = UUID.randomUUID().toString()
        val store = RemoteSessionCache(context)
        try {
            store.saveSnapshot(scope, "session", "desktop", "9", JSONObject().put("snapshotSeq", "9"))
            runCatching { store.saveSnapshot(scope, "session", "desktop", "bad", JSONObject()) }
            assertEquals("9", store.seq(scope, "session"))
            assertEquals(false, store.saveSnapshot(scope, "session", "desktop", "8",
                JSONObject().put("snapshotSeq", "8")))
            assertEquals("9", store.snapshot(scope, "session")?.getString("snapshotSeq"))
        } finally {
            store.deleteScope(scope)
            store.close()
        }
    }
}
