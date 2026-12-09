package com.youdao.lobsterai

import android.content.Intent
import android.graphics.BitmapFactory
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class UsageAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @org.junit.Before fun bringAppToForeground() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.uiAutomation.executeShellCommand("am start -W -n ${instrumentation.targetContext.packageName}/com.youdao.lobsterai.MainActivity").use { descriptor ->
            android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { it.readBytes() }
        }
        instrumentation.waitForIdleSync()
    }
    @Test fun detailPagingIsSilentAndFailureWaitsForReopen() {
        val ins=InstrumentationRegistry.getInstrumentation(); val auto=ins.uiAutomation
        val activity=foregroundUiTestActivity()
        val calls=java.util.concurrent.atomic.AtomicInteger(0)
        val api=UsageApi { path,query -> JSONObject(when {
            path.endsWith("profile-summary") -> """{"totalCreditsRemaining":100,"creditItems":[]}"""
            path.endsWith("usage-stats") -> """{"summary":{"todayTokensUsed":0,"todayCreditsUsed":0}}"""
            path.endsWith("token-activity") -> """{"daily":[]}"""
            path.endsWith("/turns") -> {
                val request=calls.incrementAndGet()
                kotlinx.coroutines.delay(if(request==1) 1800 else 150)
                if(request==1) throw java.net.SocketTimeoutException()
                val page=query["page"]!!.toInt()
                """{"total":2,"page":$page,"pageSize":1,"items":[{"sessionId":"s1","turnId":"t$page","userMessage":"detail $page","requestCount":1,"displayCreditsUsed":1}]}"""
            }
            else -> """{"snapshotId":"silent","sessions":{"total":1,"page":1,"pageSize":20,"items":[{"sessionId":"s1","sessionTitle":"silent-row","requestCount":2,"displayCreditsUsed":2}]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
        }) }
        fun all(node: AccessibilityNodeInfo?):List<AccessibilityNodeInfo> = if(node==null) emptyList() else listOf(node)+(0 until node.childCount).flatMap { all(node.getChild(it)) }
        fun nodes():List<AccessibilityNodeInfo> { auto.clearCache(); return all(auto.rootInActiveWindow) }
        fun find(text:String)=nodes().firstOrNull { it.text?.toString()==text || it.contentDescription?.toString()==text }
        fun scroll() {
            nodes().firstOrNull { it.actionList.any { a -> a.id==AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
                it.actionList.none { a -> a.id==AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id } }
                ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            ins.waitForIdleSync(); SystemClock.sleep(200)
        }
        fun click(label:String) {
            var n=find(label) ?: throw AssertionError("Missing $label")
            while(!n.isClickable && n.parent!=null) n=n.parent
            assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_CLICK)); ins.waitForIdleSync(); SystemClock.sleep(250)
        }
        try {
            ins.runOnMainSync { activity.setContent { LobsterTheme { Surface {
                Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    UsageScreen(api,"test",AppLanguage.SIMPLIFIED_CHINESE,onLogin={})
                }
            } } } }
            ins.waitForIdleSync(); SystemClock.sleep(600)
            repeat(8) { if(find("显示任务内容")==null) scroll() }
            click("显示任务内容"); click("silent-row")
            assertNotNull("Initial expansion must show progress",find("加载中…"))
            SystemClock.sleep(2000); assertEquals(1,calls.get())
            assertNull(find("重新加载")); assertNull(find("加载中…"))
            SystemClock.sleep(2500); assertEquals("No repeated requests/toasts",1,calls.get())
            click("silent-row"); click("silent-row")
            repeat(5) { if(find("detail 2")==null) scroll() }
            assertNotNull(find("detail 1")); assertNotNull(find("detail 2")); assertEquals(3,calls.get())
            assertEquals("Only the top-level footer remains",1,nodes().count { it.text?.toString()=="已加载全部数据~" })
            assertNull(find("重新加载")); assertNull(find("加载中…"))
        } finally { ins.runOnMainSync { activity.finish() } }
    }
    @Test fun paginationWaitsForScrollRetriesAndStopsAtEnd() {
        val ins=InstrumentationRegistry.getInstrumentation(); val auto=ins.uiAutomation
        val activity=foregroundUiTestActivity()
        val pages=java.util.concurrent.atomic.AtomicInteger(0)
        val api=UsageApi { path,query ->
            JSONObject(when {
                path.endsWith("profile-summary") -> """{"totalCreditsRemaining":100,"creditItems":[]}"""
                path.endsWith("usage-stats") -> """{"summary":{"todayTokensUsed":0,"todayCreditsUsed":0}}"""
                path.endsWith("token-activity") -> """{"daily":[]}"""
                else -> {
                    val page=query["sessionPage"]?.toInt() ?: 1
                    if(page>1 && pages.incrementAndGet()==1) throw java.net.SocketTimeoutException()
                    val items=if(page==1) (1..20).joinToString(",") { """{"sessionId":"s$it","requestCount":1,"displayCreditsUsed":1}""" }
                        else """{"sessionId":"last","requestCount":1,"displayCreditsUsed":1}"""
                    """{"snapshotId":"pagination","sessions":{"total":21,"page":$page,"pageSize":20,"items":[$items]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
                }
            })
        }
        fun all(node: AccessibilityNodeInfo?):List<AccessibilityNodeInfo> = if(node==null) emptyList() else listOf(node)+(0 until node.childCount).flatMap { all(node.getChild(it)) }
        fun nodes():List<AccessibilityNodeInfo> { auto.clearCache(); return all(auto.rootInActiveWindow) }
        fun find(text:String)=nodes().firstOrNull { it.text?.toString()==text }
        fun scroll() {
            nodes().firstOrNull { it.actionList.any { a -> a.id==AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
                it.actionList.none { a -> a.id==AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id } }
                ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
            ins.waitForIdleSync(); SystemClock.sleep(200)
        }
        try {
            ins.runOnMainSync { activity.setContent { LobsterTheme { Surface {
                Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    UsageScreen(api,"test",AppLanguage.SIMPLIFIED_CHINESE,onLogin={})
                }
            } } } }
            ins.waitForIdleSync(); SystemClock.sleep(700)
            assertEquals("Offscreen footer must not load",0,pages.get())
            repeat(20) { if(find("重新加载")==null) scroll() }
            assertEquals(1,pages.get()); assertNotNull(find("重新加载"))
            SystemClock.sleep(600); assertEquals("Failure must wait for explicit retry",1,pages.get())
            val failureImage=auto.takeScreenshot()
            try { File(ins.targetContext.cacheDir,"usage-pagination-retry.png").outputStream().use { failureImage.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) } }
            finally { failureImage.recycle() }
            var retry=find("重新加载")!!
            while(!retry.isClickable && retry.parent!=null) retry=retry.parent
            assertTrue(retry.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            ins.waitForIdleSync(); SystemClock.sleep(500)
            repeat(3) { scroll() }
            assertNotNull(find("已加载全部数据~")); assertEquals(2,pages.get())
            val footer=android.graphics.Rect(); find("已加载全部数据~")!!.getBoundsInScreen(footer)
            assertTrue(footer.height()<48*ins.targetContext.resources.displayMetrics.density)
            val image=auto.takeScreenshot()
            try { File(ins.targetContext.cacheDir,"usage-pagination-complete.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) } }
            finally { image.recycle() }
        } finally { ins.runOnMainSync { activity.finish() } }
    }
    @Test fun dailyDefaultPrivacyExclusiveExpansionAndShare() {
        val ins=InstrumentationRegistry.getInstrumentation(); val auto=ins.uiAutomation
        val activity=foregroundUiTestActivity()
        val today=UsageCalendar.today()
        val api=UsageApi { path,query -> JSONObject(when {
            path.endsWith("profile-summary") -> """{"totalCreditsRemaining":4380.23,"creditItems":[]}"""
            path.endsWith("usage-stats") -> """{"summary":{"todayTokensUsed":174321,"todayCreditsUsed":18.60}}"""
            path.endsWith("token-activity") -> """{"daily":[{"date":"${today.minusDays(2)}","totalTokens":200000},{"date":"$today","totalTokens":174321}]}"""
            path.endsWith("/turns") -> """{"total":1,"page":1,"pageSize":20,"items":[{"sessionId":"s","turnId":"t","userMessage":"turn detail","requestCount":1,"displayCreditsUsed":6.3,"models":["deepseek-flash"]}]}"""
            query["sessionPage"]=="2" -> """{"snapshotId":"test","sessions":{"total":3,"page":2,"pageSize":2,"items":[{"sessionId":"s3","sessionTitle":"last.png","requestCount":1,"displayCreditsUsed":1.2}]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
            else -> """{"snapshotId":"test","sessions":{"total":3,"page":1,"pageSize":2,"items":[{"sessionId":"s1","sessionTitle":"image-test.png","requestCount":1,"displayCreditsUsed":6.3},{"sessionId":"s2","sessionTitle":"file.pdf","requestCount":2,"displayCreditsUsed":9.8}]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
        }) }
        fun all(node: AccessibilityNodeInfo?):List<AccessibilityNodeInfo> = if(node==null) emptyList() else listOf(node)+(0 until node.childCount).flatMap { all(node.getChild(it)) }
        fun nodes():List<AccessibilityNodeInfo> { auto.clearCache(); return all(auto.rootInActiveWindow) }
        fun find(text:String)=nodes().firstOrNull { it.contentDescription?.toString()==text } ?: nodes().firstOrNull { it.text?.toString()==text }
        fun click(text:String) {
            var node=find(text) ?: throw AssertionError("Missing $text")
            while(!node.isClickable && node.parent!=null) node=node.parent
            assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK)); ins.waitForIdleSync(); SystemClock.sleep(250)
        }
        fun scroll() {
            val node=nodes().firstOrNull { it.actionList.any { a -> a.id==AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
                it.actionList.none { a -> a.id==AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id } }
            node?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD); ins.waitForIdleSync(); SystemClock.sleep(200)
        }
        fun screenshot(name:String) { val bitmap=auto.takeScreenshot(); try { File(ins.targetContext.cacheDir,name).outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) } } finally { bitmap.recycle() } }
        val activityPage = androidx.compose.runtime.mutableStateOf(false)
        try {
            ins.runOnMainSync { activity.setContent {
                val density=LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density,1.2f)) {
                    LobsterTheme { Surface { Box(Modifier.width(360.dp).fillMaxHeight().windowInsetsPadding(WindowInsets.safeDrawing)) {
                        androidx.compose.runtime.key(activityPage.value) {
                            UsageScreen(api,"140****9773",AppLanguage.SIMPLIFIED_CHINESE, activityOnly = activityPage.value, onLogin={})
                        }
                    } } }
                }
            } }
            ins.waitForIdleSync(); SystemClock.sleep(900)
            screenshot("usage-top.png")
            assertNotNull(find("今日用量"))
            assertTrue(nodes().any { it.text?.contains("174.3K") == true })
            ins.runOnMainSync { activityPage.value = true }
            ins.waitForIdleSync(); SystemClock.sleep(500)
            click("峰值 TOKEN 数")
            assertNotNull(find(usageText("overview.peak_hint",AppLanguage.SIMPLIFIED_CHINESE)))
            screenshot("usage-peak-dialog.png"); click("完成")
            repeat(4) { if(find("每日")==null) scroll() }
            assertNotNull(find("每日")); var day=find("每日")!!
            while(!day.isSelected && !day.isChecked && day.parent!=null) day=day.parent
            assertTrue("Daily must be selected initially",day.isSelected || day.isChecked)
            screenshot("usage-activity.png")
            click("分享"); SystemClock.sleep(600)
            assertNotNull(find("分享预览")); assertNotNull(find("分享图片"))
            screenshot("usage-share-sheet.png"); click("完成")
            ins.runOnMainSync { activityPage.value = false }
            ins.waitForIdleSync(); SystemClock.sleep(500)
            repeat(4) { if(find("用量详情")==null || find("****************")==null) scroll() }
            assertNotNull(find("****************")); assertNull(find("image-test.png")); click("显示任务内容")
            assertNotNull(find("image-test.png")); click("image-test.png")
            assertNotNull(find("turn detail")); screenshot("usage-expanded.png")
            repeat(3) { if(find("file.pdf")==null) scroll() }
            click("file.pdf")
            // Expansion can move its detail below this device's viewport after the previous row collapses.
            repeat(4) { if(find("turn detail")==null) scroll() }
            assertEquals(1,nodes().count { it.text?.toString()=="turn detail" })
            click("file.pdf")
            repeat(4) { if(find("已加载全部数据~")==null) scroll() }
            assertNotNull(find("已加载全部数据~")); screenshot("usage-pagination.png")
            // Render all modes: identical metric/footer pixels, different activity grid pixels.
            val days=UsageCalendar.window(listOf(UsageDay(today.minusDays(2),200000),UsageDay(today,174321)),today)
            val bitmaps=UsageMode.entries.map { mode -> BitmapFactory.decodeFile(UsageShare.render(ins.targetContext,days,mode,"140****9773",AppLanguage.SIMPLIFIED_CHINESE).absolutePath) }
            try {
                bitmaps.forEach { assertEquals(2136,it.width); assertEquals(1120,it.height); assertEquals(0,it.getPixel(0,0)); assertEquals(android.graphics.Color.WHITE,it.getPixel(1000,10)) }
                val footer=IntArray(2136*300); bitmaps[0].getPixels(footer,0,2136,0,820,2136,300)
                bitmaps.drop(1).forEach { val other=IntArray(footer.size); it.getPixels(other,0,2136,0,820,2136,300); assertArrayEquals(footer,other) }
                assertFalse(bitmaps[0].sameAs(bitmaps[2]))
            } finally { bitmaps.forEach { it.recycle() } }
            ins.runOnMainSync { activity.setContent {
                val density=LocalDensity.current
                val config=android.content.res.Configuration(androidx.compose.ui.platform.LocalConfiguration.current).apply {
                    uiMode=(uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or android.content.res.Configuration.UI_MODE_NIGHT_YES
                }
                CompositionLocalProvider(LocalDensity provides Density(density.density,1.5f),androidx.compose.ui.platform.LocalConfiguration provides config) {
                    LobsterTheme { Surface { Box(Modifier.width(320.dp).fillMaxHeight().windowInsetsPadding(WindowInsets.safeDrawing)) {
                        UsageScreen(api,"140****9773",AppLanguage.ENGLISH,onLogin={})
                    } } }
                }
            } }
            ins.waitForIdleSync()
            val label = usageText("today_credits", AppLanguage.ENGLISH)
            val deadline = SystemClock.uptimeMillis() + 5_000
            fun todayValueVisible() = nodes().any { it.text?.contains("174.3K") == true }
            while ((find(label) == null || !todayValueVisible()) && SystemClock.uptimeMillis() < deadline) {
                SystemClock.sleep(80)
            }
            assertNotNull("The English usage label must remain visible at 150% on a 320dp screen", find(label))
            assertTrue("The loaded usage value must also remain visible at 150%", todayValueVisible())
            screenshot("usage-large-font.png")
        } finally { ins.runOnMainSync { activity.finish() } }
    }
}
