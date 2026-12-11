package com.youdao.lobsterai

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.DisplayMetrics
import androidx.activity.ComponentActivity

/** Use the active display for rotation policy, even when the app occupies a narrow window. */
abstract class AdaptiveOrientationActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updateOrientation()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        updateOrientation()
    }

    private fun updateOrientation() {
        // Android 8.0 rejects fixed orientations on translucent activities.
        if (Build.VERSION.SDK_INT == Build.VERSION_CODES.O && this is RemoteFilePreviewActivity) return
        val density = resources.displayMetrics.density
        val shortestSidePx = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val bounds = windowManager.maximumWindowMetrics.bounds
            minOf(bounds.width(), bounds.height())
        } else {
            @Suppress("DEPRECATION")
            val display = DisplayMetrics().also { windowManager.defaultDisplay.getRealMetrics(it) }
            minOf(display.widthPixels, display.heightPixels)
        }
        val orientation = if (isInMultiWindowMode || shortestSidePx >= 600 * density) {
            ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        } else {
            ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        }
        if (requestedOrientation != orientation) requestedOrientation = orientation
    }
}
