package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class AccountClosureAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun consentAndTwoConfirmationsWorkInChineseLightAndEnglishDark() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
            MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        try {
            AppLanguage.entries.forEach { language ->
                var deletes = 0
                var clears = 0
                val state = AccountClosureState({ "owner" }, { _, check, complete ->
                    if (!check) deletes++
                    complete(Result.success(if (check) """{"code":0,"data":[{"name":"Risk product A","tips":["Risk detail B"]}]}""" else "{\"code\":0}"))
                }, { clears++ }, { _, done -> done(Result.success(LobsterClosureEligibility(false, false))) })
                fun text(key: String) = closureText("closure.$key", language)
                instrumentation.runOnMainSync {
                    state.start(LoginUser("owner", null, null, null))
                    activity.setContent {
                        val density = LocalDensity.current
                        val dark = language == AppLanguage.ENGLISH
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                Surface {
                                    AccountClosureScreen(state, language, Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding(),
                                        openDocument = { _, _ -> }, onLogin = {}, onFailed = {})
                                }
                            }
                        }
                    }
                }
                fun find(node: AccessibilityNodeInfo?, label: String, clickable: Boolean = true): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString() == label || node.contentDescription?.toString() == label) {
                        if (!clickable) return node
                        var target = node
                        while (!target!!.isClickable) target = target.parent ?: return null
                        return target
                    }
                    for (i in 0 until node.childCount) find(node.getChild(i), label, clickable)?.let { return it }
                    return null
                }
                fun awaitNode(label: String, clickable: Boolean): AccessibilityNodeInfo {
                    val deadline = SystemClock.uptimeMillis() + 5000
                    var node: AccessibilityNodeInfo? = null
                    while (node == null && SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        node = find(automation.rootInActiveWindow, label, clickable)
                        if (node == null) SystemClock.sleep(50)
                    }
                    return requireNotNull(node) { "Missing node: $label" }
                }
                fun click(label: String) {
                    assertTrue(awaitNode(label, true).performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    instrumentation.waitForIdleSync()
                }
                instrumentation.waitForIdleSync()
                awaitNode("Risk product A", false)
                awaitNode("Risk detail B", false)
                click(text("submit"))
                assertEquals(0, deletes)
                assertFalse(state.accepted)
                SystemClock.sleep(400)
                automation.takeScreenshot()?.let { bitmap ->
                    java.io.File(activity.getExternalFilesDir(null), "closure-${language.languageTag}.png").outputStream().use {
                        bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                    }
                }
                click(text("accept"))
                assertTrue(state.accepted)
                click(text("submit"))
                assertEquals(0, deletes)
                click(text("continue"))
                assertEquals(0, deletes)
                click(text("confirm_final"))
                assertEquals(1, deletes)
                assertEquals(1, clears)
                assertEquals(ClosurePhase.SUCCESS, state.phase)
            }
        } finally { instrumentation.runOnMainSync { activity.finish() } }
    }
}
