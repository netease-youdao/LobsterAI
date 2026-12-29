package com.youdao.lobsterai

import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Build
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AppAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun savedAppearanceSurvivesStoreReload() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val prefs = context.getSharedPreferences("appearance-test-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        try {
            val store = AppAppearanceStore(prefs)
            assertEquals(AppThemePreference.SYSTEM, store.theme)
            assertTrue(store.followsSystemFont)
            assertEquals(1, store.fontStep)
            store.selectTheme(AppThemePreference.DARK)
            store.saveFont(false, 3)
            val reloaded = AppAppearanceStore(prefs)
            assertEquals(AppThemePreference.DARK, reloaded.theme)
            assertFalse(reloaded.followsSystemFont)
            assertEquals(3, reloaded.fontStep)
            reloaded.saveFont(true, 3)
            assertTrue(AppAppearanceStore(prefs).followsSystemFont)
        } finally { prefs.edit().clear().commit() }
    }

    @Test fun fontChangesApplyToGlobalAppearanceImmediately() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val prefs = context.getSharedPreferences("appearance-ui-test-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val activity = foregroundUiTestActivity()
        var observedDark = true
        var observedFontScale = 0f
        var followsSystem = true
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    val configuration = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or Configuration.UI_MODE_NIGHT_YES
                    }
                    val density = LocalDensity.current
                    CompositionLocalProvider(LocalConfiguration provides configuration,
                        LocalDensity provides Density(density.density, 1.1f)) {
                        LobsterTheme(appearance = appearance) {
                            val actualConfiguration = LocalConfiguration.current
                            val actualDensity = LocalDensity.current
                            SideEffect {
                                observedDark = actualConfiguration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
                                observedFontScale = actualDensity.fontScale
                                followsSystem = appearance.followsSystemFont
                            }
                            Surface {
                                ProfileFontSizeContent(Modifier.fillMaxSize().statusBarsPadding(), AppLanguage.SIMPLIFIED_CHINESE,
                                    appearance.followsSystemFont, appearance.fontStep,
                                    { appearance.saveFont(it, appearance.fontStep) }, { appearance.saveFont(false, it) })
                            }
                        }
                    }
                }
            }
            await { observedFontScale > 0f }
            assertTrue("Fresh install must follow system dark mode", observedDark)
            assertEquals(1.1f, observedFontScale, 0.001f)
            click("使用系统字号")
            await { !followsSystem }
            assertFalse(followsSystem)
            await { !appearance.followsSystemFont && observedFontScale == 1f }
            assertFalse(appearance.followsSystemFont)
            assertEquals(1f, observedFontScale, 0.001f)
            instrumentation.runOnMainSync {
                appearance.selectTheme(AppThemePreference.DARK)
                appearance.saveFont(false, 4)
            }
            await { observedDark && observedFontScale == 1.35f }
            assertTrue(observedDark)
            assertEquals(1.35f, observedFontScale, 0.001f)
            val screenshot = instrumentation.uiAutomation.takeScreenshot()
            File(context.cacheDir, "font-settings-dark.png").outputStream().use {
                screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            screenshot.recycle()
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            prefs.edit().clear().commit()
        }
    }

    @Test fun overviewThemeAndFontEntriesWorkTogether() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val prefs = context.getSharedPreferences("appearance-overview-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val activity = foregroundUiTestActivity()
        var fontOpened = false
        try {
            instrumentation.runOnMainSync {
                activity.setContent {
                    LobsterTheme(appearance = appearance) {
                        Surface {
                            ProfileOverview(modifier = Modifier.fillMaxSize().statusBarsPadding(),
                                name = "LobsterAI", language = "简体中文", balanceLabel = "可用积分",
                                planName = "标准", subscription = ProfileSubscription("active", "标准", "Standard"), languageLabel = "语言",
                                privacyLabel = "隐私与权限", logoutLabel = "退出登录",
                                onLanguage = {}, onPrivacy = {}, onAbout = {}, onVersion = {}, onLogout = {},
                                appearance = appearance, languageCode = AppLanguage.SIMPLIFIED_CHINESE,
                                onFontSize = { fontOpened = true }) {
                                androidx.compose.material3.Text("100.00")
                            }
                        }
                    }
                }
            }
            click("主题")
            click("深色模式")
            await { appearance.theme == AppThemePreference.DARK }
            click("字体大小")
            await { fontOpened }
            click("主题")
            click("浅色模式")
            await { appearance.theme == AppThemePreference.LIGHT }
            SystemClock.sleep(200)
            val screenshot = instrumentation.uiAutomation.takeScreenshot()
            File(context.cacheDir, "appearance-overview-light.png").outputStream().use {
                screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            screenshot.recycle()
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            prefs.edit().clear().commit()
        }
    }

    private fun await(condition: () -> Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val deadline = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < deadline) {
            instrumentation.waitForIdleSync()
            if (condition()) return
            SystemClock.sleep(50)
        }
        assertTrue("Appearance did not settle", condition())
    }

    private fun click(label: String) {
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        fun find(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                var target = node
                while (!target!!.isClickable) target = target.parent ?: return null
                return target
            }
            for (index in 0 until node.childCount) find(node.getChild(index))?.let { return it }
            return null
        }
        val deadline = SystemClock.uptimeMillis() + 3000
        while (SystemClock.uptimeMillis() < deadline) {
            if (Build.VERSION.SDK_INT >= 33) automation.clearCache()
            val node = find(automation.rootInActiveWindow)
            if (node != null && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return
            SystemClock.sleep(50)
        }
        error("Missing appearance control: $label")
    }
}
