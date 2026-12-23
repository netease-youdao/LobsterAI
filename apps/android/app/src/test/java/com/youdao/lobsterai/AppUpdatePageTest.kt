package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class AppUpdatePageTest {
    private val appId = "com.example.testbuild"
    private val website = UpdatePage("https://c.youdao.com/dict/hardware/lobsterai/m-download.html")
    private val xiaomi = UpdatePage("market://details?id=$appId", "com.xiaomi.market")

    @Test fun recognizedInstallerPrecedesDifferentBuildChannel() {
        val tencent = UpdatePage("tmast://appdetails?pname=$appId", "com.tencent.android.qqdownloader")
        assertEquals(listOf(tencent, xiaomi, website), appUpdatePages(appId, tencent.storePackage, "xiaomi"))
        assertEquals(listOf(xiaomi, website), appUpdatePages(appId, xiaomi.storePackage, "xiaomi"))
    }

    @Test fun unknownInstallerUsesAllPackagesForBuildChannel() {
        val oppo = UpdatePage("market://details?id=$appId", "com.oppo.market")
        val heytap = oppo.copy(storePackage = "com.heytap.market")
        assertEquals(listOf(heytap, oppo, website), appUpdatePages(appId, "com.android.shell", "oppo"))
        assertEquals(listOf(oppo, heytap, website), appUpdatePages(appId, oppo.storePackage, "oppo"))
    }

    @Test fun missingStoreFallsBackToOfficialDownloadPage() {
        assertEquals(listOf(website), appUpdatePages(appId, null, "official"))
        assertEquals(listOf(website), appUpdatePages(appId, "com.android.packageinstaller", "other"))
        assertEquals(listOf(xiaomi, website), appUpdatePages(appId, xiaomi.storePackage, "official"))
    }

    @Test fun otherVendorChannelsOpenTheirOwnDetailsPage() {
        for ((channel, page) in mapOf(
            "huawei" to UpdatePage("appmarket://details?id=$appId", "com.huawei.appmarket"),
            "honor" to UpdatePage("honormarket://details?id=$appId", "com.hihonor.appmarket"),
            "vivo" to UpdatePage("market://details?id=$appId", "com.bbk.appstore"),
            "yingyongbao" to UpdatePage("tmast://appdetails?pname=$appId", "com.tencent.android.qqdownloader"),
            "lenovo" to UpdatePage("market://details?id=$appId", "com.lenovo.leos.appstore"),
        )) {
            assertEquals(listOf(page, website), appUpdatePages(appId, null, channel))
        }
    }
}
