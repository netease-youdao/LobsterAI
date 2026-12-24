package com.youdao.lobsterai

import android.content.Context
import android.net.Uri
import android.os.Build
import com.hihonor.ads.identifier.AdvertisingIdClient as HonorId
import com.huawei.hms.ads.identifier.AdvertisingIdClient as HuaweiId
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal enum class OaidSource {
    HUAWEI, HONOR, IQOO, UMENG;

    companion object {
        val device by lazy { select(Build.MANUFACTURER.orEmpty(), Build.BRAND.orEmpty()) }

        fun select(manufacturer: String, brand: String): OaidSource = when {
            // Older HONOR devices were manufactured by Huawei and use HMS.
            manufacturer.equals("huawei", true) -> HUAWEI
            manufacturer.equals("honor", true) -> HONOR
            brand.equals("huawei", true) -> HUAWEI
            brand.equals("honor", true) -> HONOR
            manufacturer.equals("iqoo", true) || brand.equals("iqoo", true) -> IQOO
            else -> UMENG
        }
    }
}

/** Called once per delivery batch. Never cache a vendor ID or fall back after a denial. */
internal object DeviceOaid {
    private val reader = Executors.newSingleThreadExecutor { task ->
        Thread(task, "lobster-oaid").apply { isDaemon = true }
    }

    fun read(app: Context, source: OaidSource, permitted: () -> Boolean): String? {
        val pending = reader.submit<String?> {
            if (!permitted()) return@submit null
            when (source) {
                OaidSource.HUAWEI -> HuaweiId.getAdvertisingIdInfo(app)?.let {
                    allowedOaid(it.id, it.isLimitAdTrackingEnabled)
                }
                OaidSource.HONOR -> HonorId.getAdvertisingIdInfo(app)?.let {
                    allowedOaid(it.id, it.isLimit)
                }
                OaidSource.IQOO -> readIqoo(app)
                OaidSource.UMENG -> null
            }
        }
        // Honor can wait 3s for its callback. An unresponsive HMS binder must not block the queue.
        return try {
            pending.get(4, TimeUnit.SECONDS)?.takeIf { permitted() }
        } catch (_: java.util.concurrent.TimeoutException) {
            pending.cancel(true)
            null
        } catch (_: java.util.concurrent.ExecutionException) {
            null
        }
    }

    private fun readIqoo(app: Context): String? {
        // iQOO exposes the vivo provider, but the aggregated SDK dispatches only on BRAND=vivo.
        val uri = Uri.parse("content://com.vivo.vms.IdProvider/IdentifierId/OAID")
        return app.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val value = cursor.getColumnIndex("value")
            if (value < 0) return@use null
            allowedOaid(cursor.getString(value), limited = false)
        }
    }
}
