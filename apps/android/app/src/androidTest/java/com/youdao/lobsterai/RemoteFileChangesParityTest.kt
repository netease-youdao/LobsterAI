package com.youdao.lobsterai

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteFileChangesParityTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()

    @Test fun switchingKeepsViewportAndFooterStableAcrossSizesAndThemes() {
        val activity = foregroundUiTestActivity()
        data class Case(val name: String, val width: Int, val scale: Float, val dark: Boolean)
        val cases = listOf(Case("light", 375, 1f, false), Case("dark", 375, 1f, true),
            Case("narrow-large", 320, 2.5f, true), Case("landscape", 640, 1f, false))
        val changes = listOf(RemoteActivityPresentation.FileChange(
            ".phone-wrap { position: relative; }\n.phone {\n  height: min(844px, calc(100vh - 116px));\n  aspect-ratio: 390/844;\n  width: auto;\n  position: relative;\n}",
            ".phone-wrap { position: relative; width: 390px; height: calc(844px * var(--ps, 1)); }\n.phone {\n  width: 390px;\n  height: 844px;\n  position: relative;\n  transform: scale(var(--ps, 1));\n  transform-origin: top left;\n}"))
        try {
            for (case in cases) {
                val footer = AtomicReference<Rect>()
                val component = AtomicReference<Rect>()
                val density = minOf(activity.resources.displayMetrics.density,
                    activity.resources.displayMetrics.widthPixels.toFloat() / case.width)
                inst.runOnMainSync { activity.setContent {
                    val config = Configuration(LocalConfiguration.current).apply {
                        uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (case.dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(LocalConfiguration provides config,
                        LocalDensity provides Density(density, case.scale)) {
                        key(case.name) { LobsterTheme {
                            Column(Modifier.width(case.width.dp).padding(horizontal = 20.dp, vertical = 48.dp)) {
                                Box(Modifier.onGloballyPositioned { component.set(it.boundsInWindow()) }) {
                                    RemoteFileChanges(changes)
                                }
                                Text("After changes", Modifier.onGloballyPositioned { footer.set(it.boundsInWindow()) })
                            }
                        } }
                    }
                } }
                await("Unified")
                inst.waitForIdleSync()
                SystemClock.sleep(400)
                val initialFooter = footer.get()
                val initialComponent = component.get()
                val unified = find("Unified")!!
                val buttonBounds = android.graphics.Rect().also(unified::getBoundsInScreen)
                capture("diff-parity-${case.name}-before-check")
                assertTrue("Android touch target is at least 48dp: $buttonBounds at $density, ${unified.className}", buttonBounds.height() >= 48 * density - 1)
                assertTrue("Unified is selected by default", unified.isSelected)
                capture("diff-parity-${case.name}-unified")
                repeat(3) {
                    tap("Split")
                    assertTrue(find("Split")!!.isSelected)
                    assertEquals(initialComponent.height, component.get().height, 1f)
                    assertEquals(initialFooter.top, footer.get().top, 1f)
                    tap("Unified")
                    assertTrue(find("Unified")!!.isSelected)
                    assertEquals(initialFooter.top, footer.get().top, 1f)
                }
                tap("Split")
                capture("diff-parity-${case.name}-split")
                // A horizontal drag in the old-code column must not move the page or footer.
                val box = component.get()
                val y = box.bottom - 100 * density
                swipe(box.left + 135 * density, y, box.left + 45 * density, y)
                assertEquals(initialComponent.height, component.get().height, 1f)
                assertEquals(initialFooter.top, footer.get().top, 1f)
            }
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun writesHaveNoInertToggleAndEmptySidesRetainComparison() {
        val activity = foregroundUiTestActivity()
        try {
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Column(Modifier.padding(24.dp)) {
                    RemoteFileChanges(listOf(RemoteActivityPresentation.FileChange(null, "new file")))
                }
            } } }
            await("new file")
            assertNull(find("Unified"))
            assertNull(find("Split"))
            inst.runOnMainSync { activity.setContent { LobsterTheme {
                Column(Modifier.padding(24.dp)) {
                    RemoteFileChanges(listOf(RemoteActivityPresentation.FileChange("removed", ""),
                        RemoteActivityPresentation.FileChange("", "inserted")))
                }
            } } }
            await("Unified")
            tap("Split")
            assertNotNull(find("removed"))
            assertNotNull(find("inserted"))
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    private fun nodes(root: AccessibilityNodeInfo?): List<AccessibilityNodeInfo> {
        if (root == null) return emptyList()
        return listOf(root) + (0 until root.childCount).flatMap { nodes(root.getChild(it)) }
    }
    private fun find(text: String): AccessibilityNodeInfo? {
        inst.uiAutomation.clearCache()
        val leaf = nodes(inst.uiAutomation.rootInActiveWindow).firstOrNull { it.text?.toString() == text || it.contentDescription?.toString() == text } ?: return null
        if (text != "Unified" && text != "Split") return leaf
        var current = leaf
        // Android exposes the selected Tab as selected, without a redundant click action.
        while (!current.isClickable && !current.isSelected) { current = current.parent ?: return null }
        return current
    }
    private fun await(text: String) {
        repeat(100) { if (find(text) != null) return; SystemClock.sleep(50) }
        fail("Missing $text: " + nodes(inst.uiAutomation.rootInActiveWindow).joinToString { "${it.text}/${it.contentDescription} clickable=${it.isClickable} selected=${it.isSelected}" })
    }
    private fun tap(text: String) {
        val node = checkNotNull(find(text))
        val bounds = android.graphics.Rect().also(node::getBoundsInScreen)
        swipe(bounds.exactCenterX(), bounds.exactCenterY(), bounds.exactCenterX(), bounds.exactCenterY())
    }
    private fun swipe(x1: Float, y1: Float, x2: Float, y2: Float) {
        val start = SystemClock.uptimeMillis()
        for (i in 0..8) {
            val action = when (i) { 0 -> MotionEvent.ACTION_DOWN; 8 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action,
                x1 + (x2 - x1) * i / 8, y1 + (y2 - y1) * i / 8, 0)
            inst.uiAutomation.injectInputEvent(event, true)
            event.recycle()
            SystemClock.sleep(20)
        }
        inst.waitForIdleSync()
        SystemClock.sleep(220)
    }
    private fun capture(name: String) {
        val bitmap = inst.uiAutomation.takeScreenshot()
        try { File(inst.targetContext.getExternalFilesDir(null), "$name.png").outputStream().use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
        } } finally { bitmap.recycle() }
    }
}
