package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class ContractParityAppearanceTest {
    @get:org.junit.Rule val consent=ComposerAcceptedInstallationRule()
    private val ins=InstrumentationRegistry.getInstrumentation()
    private val auto get()=ins.uiAutomation
    private fun tree(n:AccessibilityNodeInfo?):List<AccessibilityNodeInfo> = if(n==null) emptyList() else
        listOf(n)+(0 until n.childCount).flatMap { tree(n.getChild(it)) }
    private fun nodes():List<AccessibilityNodeInfo> { auto.clearCache(); return tree(auto.rootInActiveWindow) }
    private fun find(label:String)=nodes().firstOrNull { it.text?.toString()==label || it.contentDescription?.toString()==label }
    private fun idle() { ins.waitForIdleSync(); SystemClock.sleep(350) }
    private fun scroll():Boolean {
        val n=nodes().firstOrNull { it.actionList.any { a -> a.id==AccessibilityNodeInfo.ACTION_SCROLL_FORWARD } &&
            it.actionList.none { a -> a.id==AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id } }
        val result=n?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD) ?: false
        idle(); return result
    }
    private fun click(label:String) {
        var n=find(label) ?: throw AssertionError("Missing $label")
        while(!n.isClickable && n.parent!=null) n=n.parent
        assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_CLICK)); idle()
    }
    private fun capture(name:String) {
        val image=auto.takeScreenshot()
        try { File(ins.targetContext.cacheDir,"parity-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG,100,it) } }
        finally { image.recycle() }
    }
    @Composable private fun Frame(dark:Boolean,scale:Float,short:Boolean=false,content:@Composable ()->Unit) {
        val config=Configuration(LocalConfiguration.current).apply {
            uiMode=(uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                if(dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        }
        val density=LocalDensity.current
        CompositionLocalProvider(LocalConfiguration provides config,LocalDensity provides Density(density.density,scale)) {
            LobsterTheme { Surface(Modifier.fillMaxSize()) {
                // Surface propagates its minimum size; this Box lets the fixture actually
                // constrain the tested page to 320dp and, for short screens, 420dp high.
                Box(Modifier.fillMaxSize(),contentAlignment=androidx.compose.ui.Alignment.TopCenter) {
                    Box(Modifier.width(320.dp).then(if(short) Modifier.height(420.dp) else Modifier.fillMaxHeight())
                        .windowInsetsPadding(WindowInsets.safeDrawing)) { content() }
                }
            } }
        }
    }
    @Test fun usageSourcesRespectPrivacyThemeAndLargeText() {
        val activity=ins.startActivitySync(Intent(ins.targetContext,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val language=AppLanguage.SIMPLIFIED_CHINESE
        val api=UsageApi { path,_ -> JSONObject(when {
            path.endsWith("profile-summary") -> """{"totalCreditsRemaining":12345.67,"creditItems":[]}"""
            path.endsWith("usage-stats") -> """{"summary":{"todayTokensUsed":174321,"todayCreditsUsed":18.6}}"""
            path.endsWith("token-activity") -> """{"daily":[]}"""
            path.endsWith("/turns") -> """{"total":1,"page":1,"pageSize":20,"items":[{"sessionId":"s1","turnId":"t1","userMessage":"实际轮次内容","requestCount":1,"displayCreditsUsed":1}]}"""
            else -> """{"snapshotId":"appearance","sessions":{"total":2,"page":1,"pageSize":20,"items":[{"sessionId":"s1","sessionSource":"im","imPlatform":"feishu","sessionTitle":"整理团队项目进展并生成下周工作安排与待办事项.pdf","requestCount":3,"displayCreditsUsed":12.345,"lastRequestAt":"2026-10-28T12:00:00+08:00"},{"sessionId":"s2","sessionSource":"scheduled","sessionTitle":"每日自动汇总报告","requestCount":2,"displayCreditsUsed":0.06}]},"legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}"""
        }) }
        try {
            for(dark in listOf(false,true)) for(scale in listOf(1f,2f)) {
                val tag="usage-${if(dark) "dark" else "light"}-$scale"
                ins.runOnMainSync {
                    androidx.core.view.WindowInsetsControllerCompat(activity.window,activity.window.decorView).apply {
                        isAppearanceLightStatusBars=!dark; isAppearanceLightNavigationBars=!dark
                    }
                    activity.setContent { key(tag) { Frame(dark,scale) { UsageScreen(api,"test",language,onLogin={}) } } } }
                idle(); SystemClock.sleep(500)
                repeat(12) { if(find("显示任务内容")==null) scroll() }
                assertNotNull(find("显示任务内容"))
                assertNull(find("整理团队项目进展并生成下周工作安排与待办事项.pdf"))
                click("显示任务内容")
                repeat(6) { if(find("IM · 飞书")==null) scroll() }
                assertNotNull("IM source at $tag",find("IM · 飞书"))
                val source=Rect(); find("IM · 飞书")!!.getBoundsInScreen(source)
                assertTrue("Source has a visible line",source.height()>0 && source.width()>0)
                capture("$tag-records")
                repeat(6) { if(find("定时任务")==null) scroll() }
                assertNotNull("Scheduled source at $tag",find("定时任务"))
                scroll()
                assertNotNull("Last record amount remains reachable at $tag",find("−0.06"))
                capture("$tag-scheduled")
            }
        } finally { ins.runOnMainSync { activity.finish() } }
    }
    @Test fun checkoutRemainsReachableAndDisabledInLargeTextAndShortHeight() {
        val activity=ins.startActivitySync(Intent(ins.targetContext,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val previous=if(L10n.languageTag.startsWith("en")) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE
        try {
            for(dark in listOf(false,true)) for(short in listOf(false,true)) {
                val scale=if(short) 1f else 2f
                val tag="purchase-${if(dark) "dark" else "light"}-${if(short) "short" else "large"}"
                ins.runOnMainSync {
                    androidx.core.view.WindowInsetsControllerCompat(activity.window,activity.window.decorView).apply {
                        isAppearanceLightStatusBars=!dark; isAppearanceLightNavigationBars=!dark
                    }
                    L10n.configure(if(dark) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE)
                    activity.setContent { key(tag) { Frame(dark,scale,short) {
                        PurchaseContent("12345.67",L10n.source("标准版"),catalog=PurchasePlanLoading {
                            HttpPurchasePlanCatalog.parse(JSONArray().apply {
                                listOf("标准版","进阶版","专业版","卓越版").forEachIndexed { index,name ->
                                    put(PurchasePresentationFixture.plan(index.toString(),L10n.source(name),index))
                                }
                            },L10n.languageTag)
                        }) { _,_ -> }
                    } } }
                }
                idle(); SystemClock.sleep(300); capture("$tag-top")
                repeat(15) { if(find(L10n.source("已阅读并同意"))==null) scroll() }
                assertNotNull("Agreement is reachable at $tag",find(L10n.source("已阅读并同意")))
                // Scroll to the end so legal links below the checkbox are also fully visible.
                scroll(); capture("$tag-checkout")
                click(L10n.source("已阅读并同意"))
                val subscribe=find(L10n.source("订阅套餐"))
                assertNotNull("Subscribe is visible at $tag",subscribe)
                if(short) {
                    val bounds=Rect(); subscribe!!.getBoundsInScreen(bounds)
                    assertTrue("Short-screen fixture must really constrain checkout height",bounds.bottom<=420*ins.targetContext.resources.displayMetrics.density+1)
                }
                var action=subscribe!!
                while(!action.isClickable && action.parent!=null) action=action.parent
                assertTrue("No payment channel may be enabled",!action.isClickable || !action.isEnabled)
            }
        } finally { ins.runOnMainSync { L10n.configure(previous); activity.finish() } }
    }
}
