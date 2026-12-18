package com.youdao.lobsterai

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.youdao.lobsterai.auth.BrowserAccountGrant
import com.youdao.lobsterai.auth.BrowserAccountLogin
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Only attempt metadata survives a browser round trip. A grant lives in memory until confirmed. */
internal class BrowserLoginFlow(
    private val activity: Activity,
    private val lifecycle: CoroutineScope,
    private val provider: BrowserAccountLogin? = LoginGateway.browserLogin,
    private val openBrowser: (Uri) -> Unit = {
        activity.startActivity(Intent(Intent.ACTION_VIEW, it).addCategory(Intent.CATEGORY_BROWSABLE))
    },
) {
    private val prefs = activity.getSharedPreferences("browser_login_attempt", Context.MODE_PRIVATE)
    private var job: Job? = null
    private var grantScope: EnvironmentScope? = null
    private var grant: BrowserAccountGrant? = null
    var waiting by mutableStateOf(validAttempt())
        private set
    var confirmation by mutableStateOf<String?>(null)
        private set
    var failed by mutableStateOf(false)
        private set

    private fun validAttempt(): Boolean = prefs.getString("origin", null) == AppConfiguration.apiBaseUrl.toExternalForm()
        && prefs.getString("revision", null) == AppConfiguration.revision
        && prefs.getLong("expires", 0) - System.currentTimeMillis() in 1L..600_000L

    fun cancel() {
        job?.cancel()
        job = null
        if (prefs.contains("origin")) prefs.edit().clear().commit()
        waiting = false
        grant = null
        grantScope = null
        confirmation = null
        failed = false
    }

    fun start() {
        cancel()
        try {
            val origin = AppConfiguration.apiBaseUrl.toExternalForm()
            val destination = checkNotNull(provider).entryUri(origin)
            check(prefs.edit().putString("origin", origin).putString("revision", AppConfiguration.revision)
                .putLong("expires", System.currentTimeMillis() + 600_000L).commit())
            openBrowser(destination)
            waiting = true
        } catch (_: Exception) { cancel(); failed = true }
    }

    fun receive(uri: Uri, signedOut: Boolean): Boolean {
        val code = provider?.callbackCode(uri) ?: return false
        if (!signedOut || job?.isActive == true || grant != null) return true
        if (!validAttempt()) {
            // A cold launch has no in-memory waiting state. The persisted attempt
            // distinguishes an expired callback from one already consumed or cancelled.
            if (!prefs.contains("origin")) return true
            cancel()
            failed = true
            return true
        }
        val scope = AppConfiguration.capture()
        if (!prefs.edit().clear().commit()) { cancel(); failed = true; return true }
        waiting = true
        job = lifecycle.launch {
            try {
                val verified = withContext(Dispatchers.IO) { provider.exchange(scope.apiBaseUrl.toExternalForm(), code) }
                scope.requireCurrent()
                grant = verified
                grantScope = scope
                confirmation = checkNotNull(verified.identity.ydUserId)
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) {
                ensureActive()
                waiting = false
                failed = true
            }
        }
        return true
    }

    fun confirm(): LoginUser? {
        val verified = grant ?: return null
        val scope = grantScope ?: return null
        cancel()
        return try { LoginGateway.acceptBrowserLogin(activity, verified, scope) }
        catch (_: Exception) { failed = true; null }
    }
}
