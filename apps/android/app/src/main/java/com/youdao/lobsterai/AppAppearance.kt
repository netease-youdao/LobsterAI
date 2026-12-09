package com.youdao.lobsterai

import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density

internal enum class AppThemePreference(val storageValue: String, val titleKey: String) {
    SYSTEM("system", "appearance.theme.system"),
    LIGHT("light", "appearance.theme.light"),
    DARK("dark", "appearance.theme.dark");

    fun isDark(systemDark: Boolean): Boolean = when (this) {
        SYSTEM -> systemDark
        LIGHT -> false
        DARK -> true
    }

    companion object {
        fun fromStorage(value: String?) = entries.firstOrNull { it.storageValue == value } ?: SYSTEM
    }
}

internal object AppFontSize {
    val scales = listOf(0.94f, 1f, 1.12f, 1.24f, 1.35f)
    fun clamp(step: Int) = step.coerceIn(scales.indices)
    fun scale(followsSystem: Boolean, step: Int, systemScale: Float) =
        if (followsSystem) systemScale else scales[clamp(step)]
}

/** Device preferences survive logout; changes are committed only by their owning setting. */
internal class AppAppearanceStore(private val preferences: SharedPreferences) {
    var theme by mutableStateOf(AppThemePreference.fromStorage(preferences.getString(THEME_KEY, null)))
        private set
    var followsSystemFont by mutableStateOf(preferences.getBoolean(SYSTEM_FONT_KEY, true))
        private set
    var fontStep by mutableIntStateOf(AppFontSize.clamp(preferences.getInt(FONT_STEP_KEY, 1)))
        private set

    fun selectTheme(value: AppThemePreference) {
        preferences.edit().putString(THEME_KEY, value.storageValue).apply()
        AppAnalytics.setting("theme", theme.storageValue, value.storageValue)
        theme = value
    }

    fun saveFont(followsSystem: Boolean, step: Int) {
        val bounded = AppFontSize.clamp(step)
        preferences.edit().putBoolean(SYSTEM_FONT_KEY, followsSystem).putInt(FONT_STEP_KEY, bounded).apply()
        AppAnalytics.setting("font", RLogContract.font(followsSystemFont, fontStep),
            RLogContract.font(followsSystem, bounded))
        followsSystemFont = followsSystem
        fontStep = bounded
    }

    companion object {
        const val THEME_KEY = "app.appearance.theme.v1"
        const val SYSTEM_FONT_KEY = "app.appearance.systemFont.v1"
        const val FONT_STEP_KEY = "app.appearance.fontStep.v1"
        fun create(context: Context) = AppAppearanceStore(
            context.getSharedPreferences("lobster_app_settings", Context.MODE_PRIVATE))
    }
}

internal val LocalSystemFontScale = staticCompositionLocalOf { 1f }

/** Override configuration together with density so existing semantic colors and sp text agree. */
@Composable
internal fun AppAppearance(appearance: AppAppearanceStore,
    content: @Composable () -> Unit) {
    val systemConfiguration = LocalConfiguration.current
    val density = LocalDensity.current
    val dark = appearance.theme.isDark(
        systemConfiguration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES)
    val scale = AppFontSize.scale(appearance.followsSystemFont, appearance.fontStep, density.fontScale)
    val configuration = remember(systemConfiguration, dark, scale) {
        Configuration(systemConfiguration).apply {
            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            fontScale = scale
        }
    }
    CompositionLocalProvider(
        LocalSystemFontScale provides density.fontScale,
        LocalConfiguration provides configuration,
        LocalDensity provides Density(density.density, scale),
        content = content,
    )
}
