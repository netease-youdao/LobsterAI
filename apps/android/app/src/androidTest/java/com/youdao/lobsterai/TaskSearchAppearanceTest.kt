package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.TextFieldValue
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class TaskSearchAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun lightSearchAndReturn() = renderSearch(false)
    @Test fun darkLargeSearchAndReturn() = renderSearch(true)
    private fun renderSearch(dark: Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val owner = UUID.randomUUID().toString(); val scope = UUID.randomUUID().toString()
        val prefs = context.getSharedPreferences("remote_cache_scopes", Context.MODE_PRIVATE)
        val key = "${AppConfiguration.apiBaseUrl.host}|$owner"
        prefs.edit().putString(key, scope).commit()
        val cache = RemoteSessionCache(context)
        cache.saveSearchItems(scope, JSONObject().put("items", JSONArray().apply {
            repeat(8) { i -> put(JSONObject().put("sessionId", "task-$i").put("deviceId", "desktop-$i")
                .put("deviceName", if(i % 2 == 0) "MacBook Pro" else "工作电脑")
                .put("title", if(i % 2 == 0) "帮我看一下北京最近一周的天气情况" else "北京今天气温如何？")
                .put("agent", JSONObject().put("name", "主 Agent"))
                .put("updatedAt", if(i == 0) "2025-10-12T03:20:00Z" else "2026-11-03T03:20:00Z")) }
        }))
        val client = RemoteDevicesClient(context)
        val displayedClient = androidx.compose.runtime.mutableStateOf(client)
        val state = TaskSearchState().apply { query = TextFieldValue("北京") }
        val activity = foregroundUiTestActivity()
        fun render() = instrumentation.runOnMainSync { activity.setContent {
            val configuration = Configuration(LocalConfiguration.current).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                    if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            }
            CompositionLocalProvider(LocalConfiguration provides configuration,
                LocalDensity provides Density(LocalDensity.current.density, if (dark) 1.4f else 1f)) {
                LobsterTheme { Box(Modifier.fillMaxSize().safeDrawingPadding().imePadding()) { TaskSearchScreen(owner, AppLanguage.SIMPLIFIED_CHINESE, displayedClient.value, state, {}, {}) } }
            }
        } }
        try {
            render()
            repeat(50) { if(state.results.size != 8) SystemClock.sleep(100) }
            assertEquals(8, state.results.size); assertFalse(state.failed)
            SystemClock.sleep(600)
            instrumentation.runOnMainSync {
                val insets = androidx.core.view.ViewCompat.getRootWindowInsets(activity.window.decorView)
                assertFalse("Search must not automatically show the keyboard",
                    insets?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()) == true)
                assertFalse("Search input must not automatically focus", activity.currentFocus is android.widget.EditText)
            }
            val screenshot = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(context.getExternalFilesDir(null), "task-search-${if(dark) "dark-large" else "light"}.png").outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
            screenshot.recycle()
            instrumentation.runOnMainSync { activity.setContent { } }
            instrumentation.waitForIdleSync(); render(); SystemClock.sleep(400)
            assertEquals("北京", state.query.text); assertEquals(8, state.results.size)
            // Reconnection can replace the client without changing owner or namespace.
            val replacement = RemoteDevicesClient(context)
            replacement.openCachedScope(owner)
            cache.deleteSession(scope, "task-0")
            instrumentation.runOnMainSync { displayedClient.value = replacement }
            repeat(50) { if (state.results.size != 7) SystemClock.sleep(100) }
            assertEquals("Replacement client must refresh the current query", 7, state.results.size)
            instrumentation.runOnMainSync { state.query = TextFieldValue("不存在") }
            repeat(50) { if(state.results.isNotEmpty() || state.loading) SystemClock.sleep(100) }
            assertTrue(state.results.isEmpty()); assertFalse(state.failed)
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            prefs.edit().remove(key).commit(); cache.deleteScope(scope); cache.close()
        }
    }
}
