package com.youdao.lobsterai

import android.app.Application
import android.os.Bundle
import android.util.Log
import com.umeng.commonsdk.UMConfigure
import com.umeng.umcrash.UMCrash

/** Initializes app-wide infrastructure only after installation consent. */
class LobsterApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        AppConfiguration.initialize(this)
        if (InstallationConsent.create(this).accepted) startConsentedServices()
    }

    private var servicesStarted = false

    @Synchronized
    fun startConsentedServices() {
        if (!InstallationConsent.create(this).accepted) return
        AndroidAttribution.start(this)
        AppAnalytics.start(this)
        if (servicesStarted) return
        if (!BuildConfig.UMENG_ENABLED || BuildConfig.UMENG_APP_KEY.isBlank()) return

        servicesStarted = true
        UMConfigure.setLogEnabled(BuildConfig.DEBUG)
        UMConfigure.preInit(this, BuildConfig.UMENG_APP_KEY, BuildConfig.UMENG_CHANNEL)
        UMConfigure.submitPolicyGrantResult(this, true)
        Log.i(UmengDiagnostics.TAG, "stage=policy_grant_submitted granted=true")

        UMCrash.initConfig(Bundle().apply {
            putBoolean(UMCrash.KEY_ENABLE_CRASH_JAVA, true)
            putBoolean(UMCrash.KEY_ENABLE_CRASH_NATIVE, true)
            putBoolean(UMCrash.KEY_ENABLE_ANR, true)
            putBoolean(UMCrash.KEY_ENABLE_PA, true)
            putBoolean(UMCrash.KEY_ENABLE_LAUNCH, true)
            putBoolean(UMCrash.KEY_ENABLE_PAGE, true)
            // Memory monitoring produces frequent performance files. Keep it on
            // in release builds, but avoid exhausting the per-device flow quota
            // while repeatedly exercising U-APM's debug integration test.
            putBoolean(UMCrash.KEY_ENABLE_MEM, !BuildConfig.DEBUG)
            putBoolean(UMCrash.KEY_ENABLE_MEMLEAK, !BuildConfig.DEBUG)
        })
        // UMConfigure discovers U-APM and calls UMCrash.init(context, appKey, channel).
        UMConfigure.init(
            this,
            BuildConfig.UMENG_APP_KEY,
            BuildConfig.UMENG_CHANNEL,
            UMConfigure.DEVICE_TYPE_PHONE,
            "",
        )
        BusinessUmengIds.afterSdkInit(this)
        Log.i(UmengDiagnostics.TAG, "stage=umeng_initialized sdkApm=2.1.0")
        UmengDiagnostics.scheduleIntegrationNetworkProbe(this, "after_full_init")
    }
}
