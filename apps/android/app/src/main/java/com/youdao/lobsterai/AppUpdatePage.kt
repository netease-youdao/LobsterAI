package com.youdao.lobsterai

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build

private const val DOWNLOAD_PAGE = "https://c.youdao.com/dict/hardware/lobsterai/m-download.html"
private const val MARKET_DETAILS = "market://details?id="
private const val XIAOMI_MARKET = "com.xiaomi.market"

private enum class UpdateStore(val channel: String?, val detailsUrl: String, vararg val packages: String) {
    XIAOMI("xiaomi", MARKET_DETAILS, XIAOMI_MARKET),
    HUAWEI("huawei", "appmarket://details?id=", "com.huawei.appmarket"),
    OPPO("oppo", MARKET_DETAILS, "com.heytap.market", "com.oppo.market"),
    VIVO("vivo", MARKET_DETAILS, "com.bbk.appstore"),
    HONOR("honor", "honormarket://details?id=", "com.hihonor.appmarket"),
    YINGYONGBAO("yingyongbao", "tmast://appdetails?pname=", "com.tencent.android.qqdownloader"),
    LENOVO("lenovo", MARKET_DETAILS, "com.lenovo.leos.appstore"),
    GOOGLE_PLAY(null, MARKET_DETAILS, "com.android.vending"),
}

// Match the store we will open, even when it differs from the APK's build channel.
internal fun appUpdateChannel(installer: String?, channel: String): String =
    UpdateStore.entries.firstOrNull { installer in it.packages }?.channel
        ?: UpdateStore.entries.firstOrNull { it.channel == channel }?.channel
        ?: "official"

internal data class UpdatePage(val url: String, val storePackage: String? = null)

internal fun appUpdatePages(appId: String, installer: String?, channel: String): List<UpdatePage> = buildList {
    val source = UpdateStore.entries.firstOrNull { installer in it.packages }
    if (source != null) add(UpdatePage(source.detailsUrl + appId, installer))
    val channelStore = UpdateStore.entries.firstOrNull { it.channel == channel }
    if (channelStore != null) {
        for (storePackage in channelStore.packages) {
            if (storePackage != installer) add(UpdatePage(channelStore.detailsUrl + appId, storePackage))
        }
    }
    add(UpdatePage(DOWNLOAD_PAGE))
}

@Suppress("DEPRECATION")
internal fun appInstaller(context: Context): String? {
    val appId = context.packageName
    return try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(appId).installingPackageName
        } else {
            context.packageManager.getInstallerPackageName(appId)
        }
    } catch (_: PackageManager.NameNotFoundException) {
        null
    } catch (_: SecurityException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

internal fun openAppUpdatePage(activity: Activity): Boolean {
    return appUpdatePages(activity.packageName, appInstaller(activity), BuildConfig.UMENG_CHANNEL).any { page ->
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(page.url)).setPackage(page.storePackage)
        if (page.storePackage == XIAOMI_MARKET) {
            // Xiaomi's self-update contract requires both flags for its market details activity.
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        try {
            activity.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }
}
