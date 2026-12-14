package com.youdao.lobsterai

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

private fun versionParts(version: String): List<Int>? {
    val parts = version.split('.')
    if (parts.size !in 1..3) return null
    return List(3) { index ->
        val part = parts.getOrNull(index) ?: return@List 0
        if (part.any { it !in '0'..'9' }) return null
        part.toIntOrNull() ?: return null
    }
}

internal fun availableAppVersion(body: String, channel: String, installed: String): String? {
    val response = runCatching { JSONObject(body) }.getOrNull() ?: return null
    if (response.opt("code") != 0) return null
    val versions = response.optJSONObject("data")?.optJSONObject("value") ?: return null
    val version = (versions.opt(channel) as? String)?.trim() ?: return null
    val current = versionParts(installed) ?: return null
    val latest = versionParts(version) ?: return null
    val difference = latest.indices.firstOrNull { latest[it] != current[it] } ?: return null
    return version.takeIf { latest[difference] > current[difference] }
}

// The public catalog needs no account headers, cookies or redirect handling.
private val updateClient by lazy {
    OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS).followRedirects(false).build()
}

@Composable
internal fun rememberAvailableAppVersion(scope: EnvironmentScope): String? {
    val context = LocalContext.current.applicationContext
    var version by remember(scope) { mutableStateOf<String?>(null) }
    LaunchedEffect(scope) {
        val result = withContext(Dispatchers.IO) {
            runCatching {
                val channel = appUpdateChannel(appInstaller(context), BuildConfig.UMENG_CHANNEL)
                val request = Request.Builder().url(scope.environment.mobileVersionUrl).build()
                updateClient.newCall(request).execute().use { response ->
                    if (response.code != 200) return@use null
                    val body = response.body ?: return@use null
                    if (body.source().request(64 * 1024L + 1)) return@use null
                    availableAppVersion(body.string(), channel, BuildConfig.VERSION_NAME)
                }
            }.getOrNull()
        }
        if (AppConfiguration.capture() === scope) version = result
    }
    return version
}

@Composable
internal fun AppUpdatePrompt(version: String, language: AppLanguage, windowFocused: Boolean,
    onDismiss: () -> Unit, onUpdate: () -> Unit) {
    // A dialog takes focus from the activity. Only require window focus before showing it.
    var visible by remember(version) { mutableStateOf(false) }
    if (!visible) {
        if (windowFocused) LaunchedEffect(version) {
            // Allow a closing sheet to hand focus to the editor without flashing the prompt.
            delay(250)
            visible = true
        }
        return
    }
    LobsterCompactConfirmationDialog(
        title = L10n.text("app.update.title", language),
        cancelTitle = L10n.text("app.update.later", language),
        confirmTitle = L10n.text("app.update.now", language),
        onCancel = onDismiss,
        onConfirm = { onDismiss(); onUpdate() },
        dismissOnClickOutside = false,
        header = { LoginBrandLogo(Modifier.size(64.dp)) },
    ) {
        Text(L10n.text("app.update.message", language).format(version), Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
            fontSize = 14.sp, lineHeight = 21.sp)
    }
}
