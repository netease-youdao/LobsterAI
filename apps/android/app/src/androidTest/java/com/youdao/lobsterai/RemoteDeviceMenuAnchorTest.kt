package com.youdao.lobsterai

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteDeviceMenuAnchorTest {
    @get:Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun menuOverlapsControlAndFlipsUpAtBottomEdge() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val desktop = RemoteDesktop("menu-fixture", "Computer", null, null, "online", null,
            true, true, hasReadAccess = true, capabilities = emptySet())
        val actions = remoteDeviceMenuActions(desktop, selected = true, needsAccess = false, needsHelp = true)
        val anchor = AtomicReference<Rect>()
        val menu = AtomicReference<Rect>()
        val bottom = mutableStateOf(false)
        val expanded = mutableStateOf(false)
        val selection = AtomicReference<RemoteDeviceMenuAction>()
        fun bounds(c: LayoutCoordinates): Rect {
            val p = c.positionOnScreen()
            return Rect(p.x, p.y, p.x + c.size.width, p.y + c.size.height)
        }
        try {
            inst.runOnMainSync {
                activity.setContent {
                    LobsterTheme {
                        Box(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 64.dp)) {
                            val position = deviceMenuPosition()
                            val alignment = if (bottom.value) Alignment.BottomEnd else Alignment.TopEnd
                            Box(Modifier.align(alignment).size(44.dp).onGloballyPositioned { anchor.set(bounds(it)) }) {
                                LobsterActionMenu(expanded.value, { expanded.value = false },
                                    modifier = Modifier.onGloballyPositioned { menu.set(bounds(it)) },
                                    positionProvider = position) {
                                    val ordered = if (position.opensAbove) actions.asReversed() else actions
                                    ordered.forEachIndexed { index, action ->
                                        if (index > 0 && ordered[index - 1].destructive != action.destructive) LobsterActionMenuDivider()
                                        LobsterActionMenuItem(action.label, action.icon, destructive = action.destructive) {
                                            selection.set(action)
                                            expanded.value = false
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            for (showAbove in listOf(false, true)) {
                inst.runOnMainSync { bottom.value = showAbove }
                inst.waitForIdleSync()
                menu.set(null)
                inst.runOnMainSync { expanded.value = true }
                val deadline = SystemClock.uptimeMillis() + 5000
                while (menu.get() == null && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(30)
                SystemClock.sleep(350)
                val control = requireNotNull(anchor.get())
                requireNotNull(menu.get()) { "Menu did not open" }
                val automation = inst.uiAutomation
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                val activeBounds = android.graphics.Rect()
                requireNotNull(automation.rootInActiveWindow).getBoundsInScreen(activeBounds)
                fun itemBounds(text: String): android.graphics.Rect {
                    fun find(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
                        if (node == null || node.text?.toString() == text || node.contentDescription?.toString() == text) return node
                        return (0 until node.childCount).firstNotNullOfOrNull { find(node.getChild(it)) }
                    }
                    val node = requireNotNull(find(automation.rootInActiveWindow)) { text }
                    return android.graphics.Rect().also { node.getBoundsInScreen(it) }
                }
                assertTrue("Keep the workspace action closest to its trigger",
                    (itemBounds(actions.first().label).top > itemBounds(actions.last().label).top) == showAbove)
                val popup = Rect(activeBounds.left.toFloat(), activeBounds.top.toFloat(),
                    activeBounds.right.toFloat(), activeBounds.bottom.toFloat())
                val details = "control=$control, popup=$popup"
                val slack = control.height * .25f
                if (showAbove) {
                    assertTrue("Menu must rise above the bottom control: $details",
                        popup.top < control.top && kotlin.math.abs(popup.bottom - control.bottom) < slack)
                } else {
                    assertTrue("Menu must start beside the top control: $details",
                        popup.bottom > control.bottom && kotlin.math.abs(popup.top - control.top) < slack)
                }
                val expected = if (showAbove) RemoteDeviceMenuAction.HELP else RemoteDeviceMenuAction.OPEN
                val bounds = itemBounds(expected.label)
                val downTime = SystemClock.uptimeMillis()
                for (eventType in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
                    val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), eventType,
                        bounds.exactCenterX(), bounds.exactCenterY(), 0)
                    event.source = InputDevice.SOURCE_TOUCHSCREEN
                    try {
                        assertTrue(automation.injectInputEvent(event, true))
                    } finally {
                        event.recycle()
                    }
                }
                SystemClock.sleep(300)
                org.junit.Assert.assertEquals(expected, selection.get())
                assertTrue("Selection should dismiss the popup", !expanded.value)
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }
}
