package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class CustomModelBadgeUiTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun bothModelButtonsKeepClickActionsAndUpdateSourceAtSmallWidth() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val prefs = context.getSharedPreferences("badge-review-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val activity = foregroundUiTestActivity()
        val originalLanguage = if (L10n.languageTag == "en") AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE
        val custom = mutableStateOf(true)
        val homeTaps = AtomicInteger()
        val sessionTaps = AtomicInteger()
        val automation = inst.uiAutomation
        fun nodes(node: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> =
            if (node == null) emptyList() else listOf(node) + (0 until node.childCount).flatMap { nodes(node.getChild(it)) }
        fun all(): List<AccessibilityNodeInfo> { automation.clearCache(); return nodes(automation.rootInActiveWindow) }
        fun modelNode(title: String): AccessibilityNodeInfo {
            val end = SystemClock.uptimeMillis() + 4000
            do {
                all().firstOrNull { it.contentDescription?.contains(title) == true || it.text?.contains(title) == true }
                    ?.let { return it }
                SystemClock.sleep(50)
            } while (SystemClock.uptimeMillis() < end)
            error("Missing model: $title")
        }
        fun buttonBounds(title: String): Rect {
            var node = modelNode(title)
            while (!node.isClickable) node = node.parent ?: error("Model lost click action")
            return Rect().also(node::getBoundsInScreen)
        }
        fun click(title: String) {
            var node = modelNode(title)
            while (!node.isClickable) node = node.parent ?: error("Model lost click action")
            val bounds = Rect().also(node::getBoundsInScreen)
            assertTrue("Model target remains 48dp", bounds.height() >= 48 * context.resources.displayMetrics.density - 1)
            assertTrue("Long names must not consume the composer", bounds.height() <= 160 * context.resources.displayMetrics.density)
            assertTrue("Target remains inside screen", bounds.left >= 0 && bounds.right <= context.resources.displayMetrics.widthPixels)
            assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            inst.waitForIdleSync()
            SystemClock.sleep(150)
        }
        try {
            for (language in listOf(AppLanguage.SIMPLIFIED_CHINESE, AppLanguage.ENGLISH)) {
                for (dark in listOf(false, true)) {
                    for (scale in listOf(1f, 2f)) {
                        inst.runOnMainSync {
                            L10n.configure(language)
                            custom.value = true
                            appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                            activity.setContent {
                                LobsterTheme(appearance) {
                                    val density = LocalDensity.current.density
                                    CompositionLocalProvider(LocalDensity provides Density(density, scale)) {
                                        Surface {
                                            Column(Modifier.width(375.dp).fillMaxHeight().statusBarsPadding()
                                                .verticalScroll(rememberScrollState()).padding(16.dp),
                                                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                                                HomeDeviceModelBar(null, "Home Kimi K2.6 long name", language, false, null,
                                                    onDevice = {}, onModel = { homeTaps.incrementAndGet(); custom.value = false },
                                                    isCustomModel = custom.value)
                                                Row(Modifier.fillMaxWidth()) {
                                                    Spacer(Modifier.weight(1f))
                                                    Box(Modifier.weight(1f)) {
                                                        HomeOptionButton("Session Kimi K2.6 long name", LobsterIconName.Waveform,
                                                            onClick = { sessionTaps.incrementAndGet(); custom.value = false },
                                                            emphasized = true, isCustomModel = custom.value)
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        inst.waitForIdleSync(); SystemClock.sleep(400)
                        val source = L10n.source("自定义模型")
                        assertTrue(modelNode("Home Kimi").contentDescription?.contains(source) == true)
                        assertTrue(modelNode("Session Kimi").contentDescription?.contains(source) == true)
                        val image = automation.takeScreenshot()
                        File(context.cacheDir, "custom-badge-${language.languageTag}-$dark-$scale.png").outputStream()
                            .use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }; image.recycle()
                        val customHomeBounds = buttonBounds("Home Kimi")
                        val customSessionBounds = buttonBounds("Session Kimi")
                        val previousHome = homeTaps.get()
                        click("Home Kimi")
                        assertEquals(previousHome + 1, homeTaps.get())
                        assertFalse(modelNode("Home Kimi").contentDescription?.contains(source) == true)
                        assertEquals(customHomeBounds.width(), buttonBounds("Home Kimi").width())
                        assertEquals(customHomeBounds.height(), buttonBounds("Home Kimi").height())
                        assertEquals(customSessionBounds.width(), buttonBounds("Session Kimi").width())
                        assertEquals(customSessionBounds.height(), buttonBounds("Session Kimi").height())
                        inst.runOnMainSync { custom.value = true }; inst.waitForIdleSync()
                        val previousSession = sessionTaps.get()
                        click("Session Kimi")
                        assertEquals(previousSession + 1, sessionTaps.get())
                        assertFalse(modelNode("Session Kimi").contentDescription?.contains(source) == true)
                    }
                }
            }
        } finally {
            inst.runOnMainSync { L10n.configure(originalLanguage); activity.finish() }
            prefs.edit().clear().commit()
        }
    }
}
