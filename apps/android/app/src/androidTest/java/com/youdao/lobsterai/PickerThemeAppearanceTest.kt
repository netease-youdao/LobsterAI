package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PickerThemeAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    // Run under both system modes: dialogs reset LocalConfiguration to the
    // Activity's system configuration, even with a saved app appearance override.
    @Test fun agentAndModelDialogsKeepTheSelectedAppAppearance() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val prefs = context.getSharedPreferences("picker-theme-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        val activity = foregroundUiTestActivity()
        val models = listOf(
            RemoteModelCatalogItem("model-a", "1", RemoteModelSource.CUSTOM, "Custom Model A", "Provider A",
                true, true, true, listOf("off", "low", "medium", "high"), "medium"),
            RemoteModelCatalogItem("model-b", "1", RemoteModelSource.CUSTOM, "Custom Model B", "Provider B",
                true, true, false, emptyList(), null),
            RemoteModelCatalogItem("model-c", "1", RemoteModelSource.SUBSCRIPTION, "Plan Model", null,
                true, true, false, emptyList(), null),
        )
        val agent = RemoteAgentCatalogItem("agent", "LobsterAI", null, "default", "1", true, true,
            "workspace", null, "Default model", null, null, null)
        try {
            for (dark in listOf(false, true)) {
                for (modelPicker in listOf(false, true)) {
                    instrumentation.runOnMainSync {
                        appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                        activity.setContent {
                            LobsterTheme(appearance) {
                                Surface {
                                    Box(Modifier.fillMaxSize()) {
                                        if (modelPicker) activity.ModelPickerSheet(
                                            models, models.first().key, null, null, null,
                                            onDismiss = {}, onCommit = { _, _ -> },
                                        ) else activity.AgentPickerSheet(
                                            RemoteAgentCatalog("agent", "ready", listOf(agent,
                                                agent.copy(id = "custom-agent", name = "Custom Agent", kind = "custom"))), models, "agent",
                                            onDismiss = {}, onCommit = {},
                                        )
                                    }
                                }
                            }
                        }
                    }
                    instrumentation.waitForIdleSync()
                    SystemClock.sleep(700)
                    val screenshot = instrumentation.uiAutomation.takeScreenshot()
                    try {
                        val kind = if (modelPicker) "model" else "agent"
                        val mode = if (dark) "dark" else "light"
                        File(context.cacheDir, "picker-$kind-$mode.png")
                            .outputStream().use { screenshot.compress(Bitmap.CompressFormat.PNG, 100, it) }
                        // Agent selection uses a filled card. Model selection uses a checkmark,
                        // with the picker-specific background on the source selector.
                        val lightControl = if (modelPicker) LobsterColors.HomeAuxiliarySurface
                            else LobsterColors.PickerSelectedSurface
                        val darkControl = if (modelPicker) LobsterColors.DarkHomeAuxiliarySurface
                            else LobsterColors.DarkPickerSelectedSurface
                        val expectedControl = (if (dark) darkControl else lightControl).toArgb()
                        val oppositeControl = (if (dark) lightControl else darkControl).toArgb()
                        val sheet = (if (dark) LobsterColors.DarkModalSurface else LobsterColors.ModalSurface).toArgb()
                        var controlPixels = 0
                        var oppositePixels = 0
                        var sheetPixels = 0
                        for (y in 0 until screenshot.height step 2) {
                            for (x in 0 until screenshot.width step 2) {
                                when (screenshot.getPixel(x, y)) {
                                    expectedControl -> controlPixels++
                                    oppositeControl -> oppositePixels++
                                    sheet -> sheetPixels++
                                }
                            }
                        }
                        assertTrue("$kind/$mode picker surface missing", sheetPixels > 200)
                        assertTrue("$kind/$mode picker control surface missing", controlPixels > 200)
                        assertTrue("$kind/$mode picker used the opposite control palette", oppositePixels < 200)
                    } finally { screenshot.recycle() }
                }
            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            prefs.edit().clear().commit()
        }
    }
}
