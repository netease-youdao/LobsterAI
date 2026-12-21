package com.youdao.lobsterai

import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.compose.runtime.MutableState
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DeviceListRefreshPresentationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun backgroundRefreshKeepsRowsInPlaceAndPullRequestsNewSnapshot() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val view = activity.window.decorView
        val studio = RemoteDesktop("studio", "Studio", null, null, "offline", null,
            true, true, true, capabilities = setOf("session.read"))
        val office = studio.copy(id = "office", name = "Office", connectionStatus = "online")
        fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        fun state(name: String) = field("${name}\$delegate").get(activity) as MutableState<Any?>
        fun roots(v: View): List<SemanticsNode> = when (v) {
            is ViewRootForTest -> listOf(v.semanticsOwner.unmergedRootSemanticsNode)
            is ViewGroup -> (0 until v.childCount).flatMap { roots(v.getChildAt(it)) }
            else -> emptyList()
        }
        fun findRow(node: SemanticsNode, device: RemoteDesktop): SemanticsNode? {
            if (node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == device.name }) return node
            return node.children.firstNotNullOfOrNull { findRow(it, device) }
        }
        fun rowTop(device: RemoteDesktop): Float = roots(view).firstNotNullOf { findRow(it, device) }.boundsInRoot.top
        try {
            SystemClock.sleep(500)
            inst.runOnMainSync {
                field("profileOwnerId").set(activity, "device-refresh-fixture")
                state("profileLoading").value = true
                state("remoteLoading").value = true
                state("user").value = LoginUser("device-refresh-fixture", null, null, null)
                val route = state("screen")
                route.value = route.value!!.javaClass.enumConstants!!.first { (it as Enum<*>).name == "DEVICES" }
            }
            SystemClock.sleep(500)
            inst.runOnMainSync {
                state("remoteSnapshot").value = RemoteDesktopSnapshot(listOf(studio, office), 1)
                state("selectedRemoteDeviceId").value = studio.id
                state("remoteDevicesSnapshotLoaded").value = true
                state("remoteLoading").value = false
            }
            SystemClock.sleep(400)
            var top = 0f
            inst.runOnMainSync {
                top = rowTop(office)
                assertTrue("Online computer should precede offline history", top < rowTop(studio))
                state("remoteLoading").value = true
            }
            SystemClock.sleep(400)
            inst.runOnMainSync {
                assertEquals("Background reconciliation moved the device row", top, rowTop(office), 1f)
                state("remoteSnapshot").value = RemoteDesktopSnapshot(
                    listOf(studio.copy(connectionStatus = "online"), office.copy(connectionStatus = "offline")), 1,
                )
                state("remoteLoading").value = false
                state("networkAvailable").value = true
            }
            SystemClock.sleep(400)
            inst.runOnMainSync {
                assertTrue("Newly online computer should move up", rowTop(studio) < rowTop(office))
                assertEquals(studio.id, state("selectedRemoteDeviceId").value)
                top = rowTop(studio)
            }
            val down = SystemClock.uptimeMillis()
            fun touch(action: Int, fraction: Float) {
                inst.runOnMainSync {
                    val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                        view.width / 2f, view.height * fraction, 0)
                    try { view.dispatchTouchEvent(event) } finally { event.recycle() }
                }
            }
            var generation = 0
            inst.runOnMainSync { generation = field("remoteGeneration").getInt(activity) }
            touch(MotionEvent.ACTION_DOWN, .35f)
            repeat(14) {
                SystemClock.sleep(16)
                touch(MotionEvent.ACTION_MOVE, .35f + (it + 1) * .035f)
            }
            inst.runOnMainSync { assertTrue("Pull must reveal refresh feedback", rowTop(studio) > top) }
            touch(MotionEvent.ACTION_UP, .84f)
            SystemClock.sleep(300)
            inst.runOnMainSync {
                assertTrue("Pull must start a device request", field("remoteGeneration").getInt(activity) > generation)
            }
        } finally {
            inst.runOnMainSync { activity.finish() }
        }
    }
}
