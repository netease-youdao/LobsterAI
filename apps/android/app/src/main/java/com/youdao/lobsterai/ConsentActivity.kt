package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** No account, network, voice, or home state is initialized by this screen. */
class ConsentActivity : ComponentActivity() {
    private lateinit var language: AppLanguageStore

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (android.os.Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false
        language = AppLanguageStore.create(this)
        if (InstallationConsent.create(this).accepted) {
            enterApp()
            return
        }
        val appearance = AppAppearanceStore.create(this)
        setContent {
            LobsterTheme(appearance) {
                BackHandler { finishAndRemoveTask() }
                InstallationConsentScreen(language.language,
                    onAccept = ::acceptAndEnterApp,
                    onDecline = { finishAndRemoveTask() },
                    openLink = { url ->
                        runCatching {
                            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))
                        }.onFailure {
                            Toast.makeText(this, ConsentCopy.text("link_error", language.language), Toast.LENGTH_SHORT).show()
                        }
                    },
                )
            }
        }
    }

    internal fun acceptAndEnterApp() {
        if (isFinishing) return
        if (InstallationConsent.create(this).accept(InstallationConsent.installTime(this, freshOnly = true))) {
            (application as LobsterApplication).startConsentedServices()
            enterApp()
        } else {
            Toast.makeText(this, if (language.language == AppLanguage.SIMPLIFIED_CHINESE)
                "保存失败，请重试。" else "Unable to save. Please try again.", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onResume() {
        super.onResume()
        if (::language.isInitialized) language.refreshSystemLanguageIfNeeded()
    }

    @Suppress("DEPRECATION")
    private fun enterApp() {
        val original = intent.getParcelableExtra<Intent>("destination")
        // Preserve deep-link data/extras, but never replay launcher task-management flags.
        // NEW_TASK can merely bring this task (whose top is ConsentActivity) forward;
        // finishing the gate then closes the app without creating a home activity.
        val destination = original?.let { Intent(it) } ?: Intent()
        destination.setClass(this, MainActivity::class.java)
        destination.flags = destination.flags and (
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
        startActivity(destination)
        finish()
    }
}

@Composable
internal fun InstallationConsentScreen(
    language: AppLanguage,
    onAccept: () -> Unit,
    onDecline: () -> Unit,
    openLink: (String) -> Unit,
) {
    val dark = isLobsterInDarkTheme()
    val title = if (dark) LobsterColors.DarkTitleText else LobsterColors.TitleText
    val auxiliary = if (dark) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    val surface = modalSurfaceColor()
    val text = MaterialTheme.colorScheme.onSurface
    val buttonText = if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
    fun copy(key: String) = ConsentCopy.text(key, language)
    val agreement = buildAnnotatedString {
        append(copy("read"))
        withLink(LinkAnnotation.Url(BuildConfig.TERMS_URL,
            TextLinkStyles(LobsterTypography.Emphasis.toSpanStyle().copy(color = title, textDecoration = TextDecoration.Underline)),
            linkInteractionListener = { openLink(BuildConfig.TERMS_URL) })) { append(copy("agreement")) }
        append(copy("and"))
        withLink(LinkAnnotation.Url(BuildConfig.PRIVACY_URL,
            TextLinkStyles(LobsterTypography.Emphasis.toSpanStyle().copy(color = title, textDecoration = TextDecoration.Underline)),
            linkInteractionListener = { openLink(BuildConfig.PRIVACY_URL) })) { append(copy("privacy")) }
        append(copy("period"))
    }
    Box(Modifier.fillMaxSize().background(auxiliary)) {
        Text("LobsterAI",
            Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 64.dp),
            color = title,
            style = LobsterTypography.DisplayTitle)
        Box(Modifier.fillMaxSize().background(modalScrimColor()))
        BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).padding(16.dp),
            contentAlignment = Alignment.Center) {
            Surface(Modifier.widthIn(max = 480.dp).fillMaxWidth().heightIn(max = minOf(680.dp, maxHeight)),
                shape = RoundedCornerShape(28.dp), color = surface, border = BorderStroke(1.dp, modalBorderColor())) {
                Column(Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()),
                        verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        Text(copy("welcome"),
                            Modifier.fillMaxWidth().semantics { heading() }.padding(bottom = 8.dp),
                            color = title,
                            textAlign = TextAlign.Center,
                            style = LobsterTypography.SectionTitle)
                        Text(copy("introduction"), color = text, style = LobsterTypography.Body)
                        Text(agreement, color = text, style = LobsterTypography.Body)
                        Text(copy("details"), color = text, style = LobsterTypography.Body)
                        Text(copy("authorization"), color = text, style = LobsterTypography.Body)
                    }
                    // Keep both actions visible even at the largest accessibility font size.
                    val actionSize = (LobsterTypography.ButtonLabel.fontSize.value * LocalDensity.current.fontScale.coerceAtMost(1.5f) /
                        LocalDensity.current.fontScale).sp
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Button(onClick = onDecline, modifier = Modifier.weight(1f).heightIn(min = 56.dp),
                            shape = RoundedCornerShape(14.dp), contentPadding = PaddingValues(horizontal = 8.dp, vertical = 12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = auxiliary, contentColor = title)) {
                            Text(copy("decline"), maxLines = 1, style = LobsterTypography.ButtonLabel.copy(fontSize = actionSize))
                        }
                        Button(onClick = onAccept, modifier = Modifier.weight(1f).heightIn(min = 56.dp),
                            shape = RoundedCornerShape(14.dp), contentPadding = PaddingValues(horizontal = 8.dp, vertical = 12.dp),
                            colors = ButtonDefaults.buttonColors(containerColor = title, contentColor = buttonText)) {
                            Text(copy("accept"), maxLines = 1, style = LobsterTypography.ButtonLabel.copy(fontSize = actionSize))
                        }
                    }
                }
            }
        }
    }
}
