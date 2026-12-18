package com.youdao.lobsterai

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.efs.sdk.base.integrationtesting.IntegrationTestingUtil
import com.efs.sdk.base.newsharedpreferences.SharedPreferencesUtils
import com.efs.sdk.base.samplingwhitelist.SamplingWhiteListUtil
import com.efs.sdk.net.OkHttpInterceptor
import com.efs.sdk.net.OkHttpListener
import com.umeng.umcrash.UMCrash
import java.io.IOException
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** Debug-only U-APM integration-test probe. Production builds return immediately. */
internal object UmengDiagnostics {
    const val TAG = "LobsterUmeng"

    private const val INTEGRATION_PREFS = "itconfig"
    private const val DEBUG_KEY = "debugkey"
    private const val EXPIRY_TIMESTAMP = "timestamp"
    private const val TEST_STATE_PREFS = "umeng_integration_test"
    private const val LAST_NETWORK_PROBE_MARKER = "last_network_probe_marker_v6"
    private const val MAX_SEND_AGING_HOURS = 6L
    private const val NETWORK_PROBE_DELAY_MS = 2_500L
    private const val REPORT_FLUSH_DELAY_MS = 1_000L
    private val networkProbeScheduled = AtomicBoolean(false)

    fun persistIntegrationMarker(
        context: Context,
        debugKey: String,
        sendAgingHours: Long,
    ): Long {
        val cappedHours = sendAgingHours.coerceAtMost(MAX_SEND_AGING_HOURS)
        val expiresAt = System.currentTimeMillis() + cappedHours * 60L * 60L * 1_000L
        SharedPreferencesUtils.getSharedPreferences(context, INTEGRATION_PREFS)
            .edit()
            .putString(DEBUG_KEY, debugKey)
            .putLong(EXPIRY_TIMESTAMP, expiresAt)
            .apply()
        return expiresAt
    }

    /** Sends one tagged, instrumented request for each integration-test QR marker. */
    fun scheduleIntegrationNetworkProbe(context: Context, stage: String) {
        if (!BuildConfig.DEBUG || !BuildConfig.UMENG_ENABLED ||
            !networkProbeScheduled.compareAndSet(false, true)
        ) return
        val applicationContext = context.applicationContext
        Handler(Looper.getMainLooper()).postDelayed({
            networkProbeScheduled.set(false)
            val integrationPreferences = SharedPreferencesUtils.getSharedPreferences(
                applicationContext,
                INTEGRATION_PREFS,
            )
            val debugKey = integrationPreferences.getString(DEBUG_KEY, null)
            val expiresAt = integrationPreferences.getLong(EXPIRY_TIMESTAMP, 0L)
            val marker = fingerprint(debugKey)
            val testPreferences = applicationContext.getSharedPreferences(
                TEST_STATE_PREFS,
                Context.MODE_PRIVATE,
            )
            if (debugKey.isNullOrBlank() || expiresAt <= System.currentTimeMillis() ||
                !IntegrationTestingUtil.isIntegrationTestingInPeriod()
            ) {
                Log.i(TAG, "stage=$stage network_probe_skipped reason=no_active_marker")
                return@postDelayed
            }
            if (testPreferences.getString(LAST_NETWORK_PROBE_MARKER, null) == marker) {
                Log.i(TAG, "stage=$stage network_probe_skipped reason=already_sent")
                return@postDelayed
            }

            // The SDK still applies network sampling during integration testing.
            SamplingWhiteListUtil.setHitWL(true)
            val client = OkHttpClient.Builder()
                .eventListenerFactory(OkHttpListener.get())
                .addNetworkInterceptor(OkHttpInterceptor())
                .build()
            val request = Request.Builder()
                .url("https://www.umeng.com/?umeng_onboarding_test=1")
                .header("User-Agent", "LobsterAI-Umeng-Onboarding-Test")
                .build()
            Log.i(TAG, "stage=network_probe_started event=umeng_onboarding_test")
            client.newCall(request).enqueue(object : Callback {
                override fun onFailure(call: Call, error: IOException) {
                    Log.e(TAG, "stage=network_probe_failed error=${error.javaClass.simpleName}")
                }

                override fun onResponse(call: Call, response: Response) {
                    response.use {
                        Log.i(TAG, "stage=network_probe_completed code=${it.code}")
                    }
                    Handler(Looper.getMainLooper()).postDelayed({
                        UMCrash.getReporter()?.flushRecordLogImmediately("netperf")
                        testPreferences.edit()
                            .putString(LAST_NETWORK_PROBE_MARKER, marker)
                            .apply()
                        Log.i(TAG, "stage=network_probe_flush_requested transport=standard_queue")
                    }, REPORT_FLUSH_DELAY_MS)
                }
            })
        }, NETWORK_PROBE_DELAY_MS)
    }

    fun fingerprint(value: String?): String {
        if (value.isNullOrBlank()) return "none"
        return runCatching {
            MessageDigest.getInstance("SHA-256")
                .digest(value.toByteArray(Charsets.UTF_8))
                .take(6)
                .joinToString("") { byte -> String.format(Locale.US, "%02x", byte) }
        }.getOrDefault("unavailable")
    }
}
