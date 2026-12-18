package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ModelPickerAccessUiTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val ui get() = inst.uiAutomation
    private val available = RemoteModelCatalogItem("fast", "1", RemoteModelSource.SUBSCRIPTION,
        "MiniMax-M2.7", null, true, false, true, listOf("off", "high"), "off", "fast")
    private val locked = available.copy(ref = "priority", displayName = "Qwen4-Max", modelId = "priority",
        available = false, unavailableReason = "PERMISSION_DENIED")
    private fun pricing() = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, {
        PricingRecord(JSONObject("""{"textModels":[{"modelId":"fast","costMultiplier":0.24},
            {"modelId":"priority","costMultiplier":0.71,"subscriptionPriority":true}]}"""))
    }, { emptyList() })
    private fun nodes(n: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> = if (n == null) emptyList()
        else listOf(n) + (0 until n.childCount).flatMap { nodes(n.getChild(it)) }
    private fun all(): List<AccessibilityNodeInfo> { ui.clearCache(); return nodes(ui.rootInActiveWindow) }
    private fun node(text: String) = all().firstOrNull { it.text?.toString() == text || it.contentDescription?.toString() == text }
    private fun label(text: String) = L10n.source(text)
    private fun settle() { inst.waitForIdleSync(); SystemClock.sleep(400) }
    private fun awaitText(text: String) {
        val until = SystemClock.uptimeMillis() + 5000
        while (node(text) == null && SystemClock.uptimeMillis() < until) { settle() }
        assertNotNull("Expected '$text'", node(text))
    }
    private fun action(text: String): AccessibilityNodeInfo {
        val n = node(text) ?: error("Missing '$text'")
        return generateSequence(n) { it.parent }.first { it.isClickable || it.actionList.any { action -> action.id == AccessibilityNodeInfo.ACTION_CLICK } }
    }
    private fun click(text: String) { assertTrue(action(text).performAction(AccessibilityNodeInfo.ACTION_CLICK)); settle() }
    private fun screenshot(name: String) {
        val image = ui.takeScreenshot()
        File(inst.targetContext.cacheDir, "model-access-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }
    private fun language(activity: MainActivity) = MainActivity::class.java.getDeclaredField("languageStore")
        .apply { isAccessible = true }.get(activity) as AppLanguageStore
    private fun screen(activity: MainActivity) = MainActivity::class.java.getDeclaredMethod("getScreen")
        .apply { isAccessible = true }.invoke(activity).toString()

    @Test fun lockedModelActionsPreserveSelectionInBothLanguagesAndThemes() {
        val activity = foregroundUiTestActivity()
        val activityType = MainActivity::class.java
        val setUser = activityType.getDeclaredMethod("setUser", LoginUser::class.java).apply { isAccessible = true }
        val getUser = activityType.getDeclaredMethod("getUser").apply { isAccessible = true }
        lateinit var initialScreen: String
        var initialUser: LoginUser? = null
        inst.runOnMainSync {
            initialScreen = screen(activity)
            initialUser = getUser.invoke(activity) as LoginUser?
        }
        val store = language(activity); val original = store.preference
        val prefs = inst.targetContext.getSharedPreferences("model-access-${UUID.randomUUID()}", Context.MODE_PRIVATE)
        val appearance = AppAppearanceStore(prefs)
        try {
            for ((name, dark, scale) in listOf(Triple("light", false, 1f), Triple("dark", true, 1f), Triple("large", false, 1.8f))) {
                var committed: String? = null
                var dismissals = 0
                val state = pricing()
                inst.runOnMainSync {
                    store.select(if (dark) AppLanguagePreference.ENGLISH else AppLanguagePreference.SIMPLIFIED_CHINESE)
                    appearance.selectTheme(if (dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                    activity.setContent { LobsterTheme(appearance) {
                        CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                            activity.ModelPickerSheet(listOf(available, locked), available.key, null, null, null,
                                pricingState = state, onDismiss = { dismissals++ }, onCommit = { key, _ -> committed = key })
                        }
                    } }
                }
                settle(); awaitText(locked.displayName); awaitText(pricingText("priority", store.language))
                val row = action(locked.displayName)
                assertFalse(row.isSelected || row.isChecked)
                assertEquals(label("已锁定"), row.stateDescription?.toString())
                screenshot("$name-list")
                click(locked.displayName)
                awaitText(label("订阅解锁此模型"))
                assertNotNull(node(label("此模型仅限有效订阅用户使用，也可以切换其他可用模型继续。")))
                assertNull(committed); assertEquals(0, dismissals)
                val backToModels = label(if (BuildConfig.SUBSCRIPTIONS_ENABLED) "换个模型" else "确定")
                if (BuildConfig.SUBSCRIPTIONS_ENABLED) {
                    assertNotNull(node(label("查看订阅")))
                    assertNull(node(label("确定")))
                } else {
                    assertNull(node(label("查看订阅")))
                    assertNull(node(label("换个模型")))
                }
                screenshot("$name-dialog")
                click(backToModels)
                awaitText(available.displayName)
                assertTrue(action(available.displayName).let { it.isSelected || it.isChecked })
                assertFalse(action(locked.displayName).let { it.isSelected || it.isChecked })
                if (name == "large" && BuildConfig.SUBSCRIPTIONS_ENABLED) {
                    click(locked.displayName)
                    val screenType = activityType.getDeclaredMethod("getScreen").returnType
                    val origin = screenType.enumConstants.single { it.toString() == "AGENT_SETTINGS" }
                    inst.runOnMainSync {
                        // The picker is hosted in isolation. Use an in-memory signed-in account to verify routing.
                        setUser.invoke(activity, LoginUser("model-access-test", "model-access-test", null, null))
                        activityType.getDeclaredMethod("setScreen", screenType).apply { isAccessible = true }.invoke(activity, origin)
                    }
                    click(label("查看订阅"))
                    assertNull(committed)
                    assertEquals(1, dismissals)
                    inst.runOnMainSync {
                        assertEquals("PROFILE_PURCHASE", screen(activity))
                        activityType.getDeclaredMethod("back").apply { isAccessible = true }.invoke(activity)
                        assertEquals(origin.toString(), screen(activity))
                    }
                    continue
                }
                click(available.displayName); assertEquals(available.key, committed)
                assertEquals(0, dismissals)
                inst.runOnMainSync { assertEquals(initialScreen, screen(activity)) }
            }
        } finally {
            inst.runOnMainSync { setUser.invoke(activity, initialUser); store.select(original); activity.finish() }
            prefs.edit().clear().commit()
        }
    }

    @Test fun revokedSelectionCannotBeConfirmedInConversationOrAgentSettings() {
        val activity = foregroundUiTestActivity()
        try {
            for (agentSettings in listOf(false, true)) {
                val other = available.copy(ref = "other", displayName = "Other Model")
                val models = mutableStateOf(listOf(available, locked.copy(available = true), other))
                var commits = 0
                val state = pricing()
                inst.runOnMainSync { activity.setContent { LobsterTheme {
                    activity.ModelPickerSheet(models.value, available.key, null, null, null,
                        pricingState = state, onDismiss = {}, onCommit = { _, _ -> commits++ }, agentSettings = agentSettings)
                } } }
                settle(); awaitText(locked.displayName)
                click(locked.displayName)
                inst.runOnMainSync { models.value = listOf(available, locked, other) }
                settle()
                assertFalse(action(locked.displayName).let { it.isSelected || it.isChecked })
                assertNull(node(label("更多")))
                if (agentSettings) {
                    val done = node(label("保存")) ?: error("Missing confirmation")
                    val button = generateSequence(done) { it.parent }.first { it.actionList.any { a -> a.id == AccessibilityNodeInfo.ACTION_CLICK } || !it.isEnabled }
                    assertFalse(button.isEnabled)
                    button.performAction(AccessibilityNodeInfo.ACTION_CLICK); settle()
                    assertEquals(0, commits)
                } else {
                    assertNull(node(label("完成")))
                    assertEquals(1, commits)
                }
                click(locked.displayName); awaitText(label("订阅解锁此模型")); click(label(if (BuildConfig.SUBSCRIPTIONS_ENABLED) "换个模型" else "确定"))
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

}
