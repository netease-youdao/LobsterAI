package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Renders login screens without issuing account or SMS requests. */
@RunWith(AndroidJUnit4::class)
class LoginPagesTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun rendersAllLoginPagesInBothThemes() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val target = instrumentation.targetContext
        val activity = foregroundUiTestActivity()
        val previousLanguage = AppLanguage.resolve(listOf(L10n.languageTag))
        L10n.configure(AppLanguage.SIMPLIFIED_CHINESE)
        try {
            for (dark in listOf(false, true)) for (page in 0..8) {
                val configuration = Configuration(target.resources.configuration).apply {
                    uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                        if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                }
                instrumentation.runOnMainSync {
                    activity.setContent {
                        CompositionLocalProvider(LocalConfiguration provides configuration) {
                            LobsterTheme() {
                                Surface(Modifier.fillMaxSize()) {
                                    Box(Modifier.fillMaxSize()) {
                                        when (page) {
                                            0 -> LoginMethodPage(false, true, true, null, {}, {}, {}, {}, {})
                                            1 -> LoginPhonePage("", false, null, {}, {}, {})
                                            2 -> LoginCodePage("13800000000", "", false, 54, null, {}, {}, {}, {})
                                            3 -> {
                                                LoginPhonePage("13800000000", false, null, {}, {}, {})
                                                LoginSmsDialog(requireNotNull(com.youdao.lobsterai.auth.AuthSmsRequired.create("12345", "VERIFY")),
                                                    false, "尚未确认收到您发送的短信，请确认发送成功后稍候重试。", {}, {})
                                            }
                                            in 5..8 -> WorkspacePicker(WorkspaceStage.entries[page - 5],
                                                listOf(WorkspaceTeam(1, "设计团队", false), WorkspaceTeam(2, "研发团队", true)),
                                                AppLanguage.SIMPLIFIED_CHINESE, {}, {}, {})
                                            else -> LoginPhonePage("13800000000", true, null, {}, {}, {})
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync()
                Thread.sleep(800)
                assertFalse(activity.isFinishing)
                val screenshot = requireNotNull(instrumentation.uiAutomation.takeScreenshot())
                if (page <= 2) {
                    // The gradient must already be visible behind the transparent status bar.
                    val x = screenshot.width / 3
                    val top = screenshot.getPixel(x, screenshot.height / 100)
                    val red = android.graphics.Color.red(top)
                    val blue = android.graphics.Color.blue(top)
                    assertTrue("Expected warm login status bar (page=$page, dark=$dark, rgb=${top.toUInt().toString(16)})",
                        red > blue && if (dark) red < 100 else red > 235)
                }
                File(target.cacheDir, "login-$page-$dark.png").outputStream().use {
                    screenshot.compress(Bitmap.CompressFormat.PNG, 100, it)
                }
                screenshot.recycle()
            }
        } finally {
            L10n.configure(previousLanguage)
            instrumentation.runOnMainSync { activity.finish() }
        }
    }
}
