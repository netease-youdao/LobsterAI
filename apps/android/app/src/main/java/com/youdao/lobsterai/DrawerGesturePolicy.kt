package com.youdao.lobsterai

import kotlin.math.abs

/** Mirrors iOS AppDrawerGesturePolicy; lengths are dp, velocity is dp/second. */
internal object DrawerGesturePolicy {
    fun targetIsOpen(width: Float, wasOpen: Boolean, translation: Float, velocity: Float,
        cancelled: Boolean = false): Boolean {
        if (cancelled) return wasOpen
        if (width <= 0f) return false
        // A decisive flick follows the release direction, even after reversal.
        if (abs(velocity) >= 450f) return velocity > 0f
        val reveal = ((if (wasOpen) width else 0f) + translation).coerceIn(0f, width)
        return reveal > width * 0.5f
    }
}
