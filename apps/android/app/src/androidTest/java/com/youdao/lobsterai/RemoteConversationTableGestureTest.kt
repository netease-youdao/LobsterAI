package com.youdao.lobsterai

import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Uses the production conversation screen, including its tap handler, refresh and scroll bridge. */
@RunWith(AndroidJUnit4::class)
class RemoteConversationTableGestureTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
    private fun views(view: View): List<View> = listOf(view) + if (view is ViewGroup)
        (0 until view.childCount).flatMap { views(view.getChildAt(it)) } else emptyList()
    private fun await(label: String, check: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 6000
        while (SystemClock.uptimeMillis() < end) {
            var done = false
            inst.runOnMainSync { done = check() }
            if (done) return
            SystemClock.sleep(50)
        }
        inst.runOnMainSync { assertTrue(label, check()) }
    }
    private fun drag(startX: Float, startY: Float, endX: Float, endY: Float) {
        val down = SystemClock.uptimeMillis()
        for (step in 0..16) {
            val action = when (step) { 0 -> MotionEvent.ACTION_DOWN; 16 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
            val fraction = step / 16f
            val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                startX + (endX - startX) * fraction, startY + (endY - startY) * fraction, 0)
            inst.uiAutomation.injectInputEvent(event, true)
            event.recycle()
            SystemClock.sleep(20)
        }
    }
    private fun assertTableStaysInsideViewport(table: NativeMarkdownTable) {
        val bounds = Rect()
        var headerHeight = 0
        inst.runOnMainSync {
            assertTrue(table.getGlobalVisibleRect(bounds))
            headerHeight = (table.getChildAt(0) as TableLayout).getChildAt(0).height
        }
        val image = inst.uiAutomation.takeScreenshot()
        try {
            val y = bounds.top + minOf(headerHeight / 2, bounds.height() / 2)
            // Sample the page gutter beside the table toolbar, since the toolbar sits directly above NativeMarkdownTable.
            val background = image.getPixel(bounds.left / 2, bounds.top - 4)
            // Layout bounds were already correct before the fix. Check rendered pixels,
            // since AndroidView can draw its wide child outside those bounds.
            val marginPixels = listOf(bounds.left / 2, (bounds.right + image.width) / 2)
            for (x in marginPixels) {
                assertEquals("Table must not paint in the page gutter at ($x,$y)", background, image.getPixel(x, y))
            }
        } finally { image.recycle() }
    }
    @Test fun horizontalDragWorksInRealConversationOverTextAndHeader() {
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val end = SystemClock.uptimeMillis() + 15000
        while (field("appearanceStore").get(activity) == null && SystemClock.uptimeMillis() < end) SystemClock.sleep(100)
        val appearance = field("appearanceStore").get(activity) as AppAppearanceStore
        val originalTheme = appearance.theme
        val originalFollows = appearance.followsSystemFont
        val originalStep = appearance.fontStep
        val source = (1..18).joinToString("\n\n") { "表格前的第 $it 段正文，用于检查纵向滚动。" } + "\n\n" + """
            | 统计标准 | 年平均工资 | 月平均工资 | 北京生活成本 | 天津生活成本 |
            | --- | --- | --- | --- | --- |
            | 全口径城镇单位就业人员 | 145,391 元 | 12,116 元 | 6,250 元 | 3,730 元 |
            | 城镇非私营单位就业人员 | 232,740 元 | 19,395 元 | 6,250 元 | 3,730 元 |
        """.trimIndent()
        val message = RemoteMessageItem("gesture-fixture", "1", "1", "assistant", "", false,
            listOf(RemoteContentBlock("markdown", source, null, "salary-table")), "complete", runId = "run")
        val session = RemoteSessionSummary("pending:table-gesture-fixture", "device", "Computer", "表格滚动验证", "", "", "succeeded", "run")
        try {
            inst.runOnMainSync {
                appearance.selectTheme(AppThemePreference.LIGHT)
                appearance.saveFont(false, 1)
                if (field("connectivityListening").getBoolean(activity)) {
                    (activity.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager)
                        .unregisterNetworkCallback(field("connectivityCallback").get(activity) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(activity, false)
                }
                field("profileOwnerId").set(activity, "table-fixture")
                set(activity, "remoteClient", null)
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "user", LoginUser("table-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "networkAvailable", true)
                set(activity, "remoteControlStateStale", false)
                set(activity, "selectedSession", session)
                set(activity, "remoteMessages", listOf(message))
                set(activity, "remoteTools", emptyList<RemoteToolState>())
                val screen = state(activity, "screen") as Enum<*>
                set(activity, "screen", screen.javaClass.enumConstants!!.first { (it as Enum<*>).name == "SESSION_DETAIL" })
            }
            lateinit var table: NativeMarkdownTable
            await("Production conversation table should overflow") {
                table = views(activity.window.decorView).filterIsInstance<NativeMarkdownTable>().firstOrNull() ?: return@await false
                table.width > 0 && table.getChildAt(0).width > table.width
            }
            inst.waitForIdleSync()
            SystemClock.sleep(600)
            assertTableStaysInsideViewport(table)
            val events = mutableListOf<Int>()
            for (row in listOf(1, 0)) {
                val rect = Rect()
                var y = 0f
                inst.runOnMainSync {
                    table.scrollTo(0, 0)
                    assertTrue(table.getGlobalVisibleRect(rect))
                    val cell = ((table.getChildAt(0) as TableLayout).getChildAt(row) as TableRow).getChildAt(0) as TextView
                    val location = IntArray(2).also(cell::getLocationOnScreen)
                    y = location[1] + cell.height / 2f
                    assertTrue("Test drag must start inside a visible cell", y > rect.top && y < rect.bottom)
                    table.setOnTouchListener { _, event -> events += event.actionMasked; false }
                }
                drag(rect.left + rect.width() * 0.85f, y, rect.left + rect.width() * 0.15f, y)
                await("Real conversation drag failed over row $row; native events=$events") { table.scrollX > 0 }
                assertTableStaysInsideViewport(table)
                val beforeRight = table.scrollX
                drag(rect.left + rect.width() * 0.1f, y, rect.left + rect.width() * 0.9f, y)
                await("Rightward drag must move back toward the first column") { table.scrollX < beforeRight }
                // Native touch slop/fling can require another swipe to reach the boundary.
                if (table.scrollX > 0) drag(rect.left + rect.width() * 0.1f, y, rect.left + rect.width() * 0.9f, y)
                val screenshot = inst.uiAutomation.takeScreenshot()
                java.io.File(activity.cacheDir, "table-real-after-right.png").outputStream().use {
                    screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
                }
                screenshot.recycle()
                await("Rightward table drag must return to the first column; row=$row offset=${table.scrollX} range=${table.getChildAt(0).width-table.width} rect=$rect events=$events") { table.scrollX == 0 }
            }
            val rect = Rect()
            var beforeTop = 0
            inst.runOnMainSync {
                assertTrue(table.getGlobalVisibleRect(rect))
                beforeTop = IntArray(2).also(table::getLocationOnScreen)[1]
            }
            val dy = 80 * activity.resources.displayMetrics.density
            // A vertical drag beginning inside the table must still scroll conversation history.
            drag(rect.exactCenterX(), rect.top + 20 * activity.resources.displayMetrics.density,
                rect.exactCenterX(), rect.top + 20 * activity.resources.displayMetrics.density + dy)
            await("Table must release vertical gestures to the conversation list") {
                IntArray(2).also(table::getLocationOnScreen)[1] > beforeTop + 10
            }
        } finally {
            inst.runOnMainSync {
                appearance.selectTheme(originalTheme)
                appearance.saveFont(originalFollows, originalStep)
                activity.finish()
            }
        }
    }
}
