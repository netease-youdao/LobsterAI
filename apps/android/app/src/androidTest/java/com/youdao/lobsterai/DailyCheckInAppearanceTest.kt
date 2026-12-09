package com.youdao.lobsterai

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class DailyCheckInAppearanceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun gearRemainsAvailableWhenClaimButtonDisappears() {
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        val automation=instrumentation.uiAutomation
        val originalAccessibilityFlags = automation.serviceInfo.flags
        automation.serviceInfo = automation.serviceInfo.apply { flags = flags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS }
        val activity=foregroundUiTestActivity()
        val login=AtomicInteger(); val account=AtomicInteger(); val balance=AtomicInteger()
        fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
            if(node==null) return null
            if(node.text?.contains(label)==true || node.contentDescription?.contains(label)==true) return node
            for(i in 0 until node.childCount) find(node.getChild(i),label)?.let{return it}
            return null
        }
        fun node(label: String): AccessibilityNodeInfo {
            val deadline=SystemClock.uptimeMillis()+4000
            while(SystemClock.uptimeMillis()<deadline) {
                if(android.os.Build.VERSION.SDK_INT>=33) automation.clearCache()
                for(window in automation.windows) find(window.root,label)?.let{return it}
                find(automation.rootInActiveWindow,label)?.let{return it}
                SystemClock.sleep(50)
            }
            throw AssertionError("Missing $label")
        }
        fun click(label: String) {
            var target=node(label)
            while(!target.isClickable) target=target.parent ?: throw AssertionError("Not clickable $label")
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
        }
        fun render(state: DailyCheckInState?) {
            instrumentation.runOnMainSync { activity.setContent { LobsterTheme {
                Box(Modifier.fillMaxSize().background(Color.White)) {
                    Box(Modifier.width(320.dp).align(Alignment.BottomStart)) {
                        DailyCheckInAccountRow(if (state == null) "登录" else "测试用户","免费版",state,true,AppLanguage.SIMPLIFIED_CHINESE,
                            {account.incrementAndGet()},{login.incrementAndGet()},{balance.incrementAndGet()})
                    }
                }
            } } }
            instrumentation.waitForIdleSync(); SystemClock.sleep(350)
        }
        try {
            render(null); click("登录"); assertEquals(1,account.get())
            for(fail in listOf(false,true)) {
                val api=object:DailyCheckInApi {
                    var claimed=false
                    fun context()=JSONObject("""{"activityCode":"daily-gift","configRevision":2,"lifecycleState":"active","authenticated":true,"serverTime":"2026-11-03T00:00:00Z","state":{"rewardCredits":100,"claimedToday":$claimed,"completed":false,"timezone":"Asia/Shanghai"},"actions":["check_in"]}""")
                    override suspend fun request(path:String,query:Map<String,String>,body:JSONObject?):JSONObject {
                        if(body!=null) {
                            if(fail) throw ProfileHttpException(500,"failed",50000)
                            claimed=true
                            return JSONObject().put("context",context()).put("result",JSONObject("""{"creditsGranted":100,"claimedAt":"2026-11-03T00:00:00Z","expiresAt":"2026-12-03T00:00:00Z"}"""))
                        }
                        if(path.endsWith("slot")) return JSONObject("""{"slotState":"available","activity":{"activityCode":"daily-gift","configRevision":2,"activityType":"daily_check_in","templateKey":"native_daily_check_in_v1"}}""")
                        return context()
                    }
                }
                render(DailyCheckInState(api)); click("每日积分礼")
                val tip=node(if(fail) "领取失败，请重试" else "奖励到账啦")
                val tipBounds=Rect(); tip.getBoundsInScreen(tipBounds)
                val footer = Rect()
                node("测试用户").getBoundsInScreen(footer)
                assertTrue("Feedback should clear the footer", tipBounds.bottom < footer.top)
                if (!fail) {
                    node("有效期30天")
                    assertEquals(1, balance.get())
                    click("打开个人中心")
                    assertEquals(2, account.get())
                }
                SystemClock.sleep(350)
                val image=automation.takeScreenshot()
                File(instrumentation.targetContext.cacheDir,"check-in-${if(fail) "failure" else "success"}.png").outputStream().use{image.compress(Bitmap.CompressFormat.PNG,100,it)}
                image.recycle()

            }
        } finally {
            instrumentation.runOnMainSync { activity.finish() }
            automation.serviceInfo = automation.serviceInfo.apply { flags = originalAccessibilityFlags }
        }
    }
}
