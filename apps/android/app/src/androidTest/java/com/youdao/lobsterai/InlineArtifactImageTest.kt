package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class InlineArtifactImageTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun restoredReadAccessOnlyReloadsTheDeniedThumbnail() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val readable = androidx.compose.runtime.mutableStateOf(true)
        val attempts = java.util.concurrent.ConcurrentHashMap<Int, Int>()
        val first = CountDownLatch(3)
        val restored = CountDownLatch(1)
        val paused = CountDownLatch(1)
        try {
            inst.runOnMainSync {
                activity.setContent {
                    val allowed = readable.value
                    Column {
                        for (status in listOf(403, 404, 410)) {
                            activity.InlineArtifactImage(status, "fixture.png", {
                                val count = attempts.merge(status, 1, Int::plus)
                                if (count == 1) first.countDown() else restored.countDown()
                                throw RemoteApiException(status, 0, "fixture")
                            }, {}, remoteReadable = allowed)
                        }
                    }
                    androidx.compose.runtime.LaunchedEffect(allowed) { if (!allowed) paused.countDown() }
                }
            }
            assertTrue(first.await(5, TimeUnit.SECONDS))
            inst.waitForIdleSync()
            inst.runOnMainSync { readable.value = false }
            assertTrue(paused.await(5, TimeUnit.SECONDS))
            assertEquals(3, attempts.values.sum())
            inst.runOnMainSync { readable.value = true }
            assertTrue(restored.await(5, TimeUnit.SECONDS))
            inst.waitForIdleSync()
            assertEquals(mapOf(403 to 2, 404 to 1, 410 to 1), attempts)
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun portraitThumbnailKeepsItsBoundsAndOpensOnTap() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val file = File.createTempFile("portrait", ".png", activity.cacheDir)
        val opened = CountDownLatch(1)
        val shared = CountDownLatch(1)
        try {
            val bitmap = Bitmap.createBitmap(400, 600, Bitmap.Config.ARGB_8888)
            file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
            inst.runOnMainSync {
                activity.setContent {
                    Column(Modifier.fillMaxWidth()) {
                        activity.InlineArtifactImage(file, "portrait.png", { file }, { opened.countDown() }, { shared.countDown() })
                    }
                }
            }
            fun thumbnail(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                if (node == null || node.contentDescription == "portrait.png") return node
                return (0 until node.childCount).firstNotNullOfOrNull { thumbnail(node.getChild(it)) }
            }
            val deadline = SystemClock.uptimeMillis() + 10000
            var node = thumbnail(inst.uiAutomation.rootInActiveWindow)
            while (node == null && SystemClock.uptimeMillis() < deadline) {
                SystemClock.sleep(100)
                node = thumbnail(inst.uiAutomation.rootInActiveWindow)
            }
            val target = requireNotNull(node)
            val bounds = Rect().apply { target.getBoundsInScreen(this) }
            assertEquals(2f / 3f, bounds.width().toFloat() / bounds.height(), .01f)
            assertEquals(280f, bounds.height() / activity.resources.displayMetrics.density, 1f)
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            assertTrue(opened.await(3, TimeUnit.SECONDS))
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK))
            fun shareAction(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
                if (node == null || node.text?.toString() == L10n.source("分享文件")) return node
                return (0 until node.childCount).firstNotNullOfOrNull { shareAction(node.getChild(it)) }
            }
            val menuDeadline = SystemClock.uptimeMillis() + 5_000
            var action = shareAction(inst.uiAutomation.rootInActiveWindow)
            while (action == null && SystemClock.uptimeMillis() < menuDeadline) {
                SystemClock.sleep(100)
                action = shareAction(inst.uiAutomation.rootInActiveWindow)
            }
            var clickable = requireNotNull(action)
            while (!clickable.isClickable) clickable = requireNotNull(clickable.parent)
            assertTrue(clickable.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            assertTrue(shared.await(3, TimeUnit.SECONDS))
        } finally {
            inst.runOnMainSync { activity.finish() }
            file.delete()
        }
    }
}
