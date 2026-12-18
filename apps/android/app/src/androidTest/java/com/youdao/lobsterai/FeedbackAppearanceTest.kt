package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class FeedbackAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val automation get() = instrumentation.uiAutomation
    private fun main(block: () -> Unit) = instrumentation.runOnMainSync(block)
    private fun await(condition: () -> Boolean) {
        val end=SystemClock.uptimeMillis()+5000
        while (!condition() && SystemClock.uptimeMillis()<end) SystemClock.sleep(30)
        assertTrue("Timed out",condition())
    }
    private fun find(label: String): AccessibilityNodeInfo? {
        if(android.os.Build.VERSION.SDK_INT>=33) automation.clearCache()
        fun visit(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
            if(node==null) return null
            if(node.text?.toString()==label || node.contentDescription?.toString()==label) return node
            for(i in 0 until node.childCount) visit(node.getChild(i))?.let {return it}
            return null
        }
        return visit(automation.rootInActiveWindow)
    }
    private fun click(label: String) {
        await { find(label)!=null }
        var node=find(label)!!
        while(!node.isClickable) node=node.parent ?: error("Not clickable: $label")
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK)); instrumentation.waitForIdleSync()
    }
    private fun activity() = instrumentation.startActivitySync(Intent(instrumentation.targetContext,
        MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    private fun show(activity: MainActivity, state: FeedbackState, dark: Boolean = false, scale: Float = 1f,
        submit: () -> Unit = {}, policy: () -> Unit = {}, done: () -> Unit = {}, language: AppLanguage = AppLanguage.SIMPLIFIED_CHINESE, width: Int = 320) {
        main {
            activity.setContent {
                val density=LocalDensity.current
                val config=Configuration(LocalConfiguration.current).apply {
                    uiMode=(uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                        if(dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                }
                CompositionLocalProvider(LocalConfiguration provides config, LocalDensity provides Density(density.density,scale)) {
                    LobsterTheme {
                        Surface(color=androidx.compose.material3.MaterialTheme.colorScheme.background) {
                            Column(Modifier.width(width.dp).fillMaxHeight().padding(top=36.dp,bottom=24.dp)) {
                                Text("意见反馈", Modifier.padding(20.dp))
                                FeedbackScreen(state,language,Modifier.weight(1f),submit,policy,
                                    onDiscard={state.reset()},onLogin={},onSuccess=done)
                            }
                        }
                    }
                }
            }
        }
        instrumentation.waitForIdleSync()
    }
    private fun capture(name: String) {
        if(InstrumentationRegistry.getArguments().getString("captureFeedback") != "true") return
        instrumentation.waitForIdleSync(); SystemClock.sleep(200)
        val image=automation.takeScreenshot()
        try { File(instrumentation.targetContext.cacheDir,"feedback-$name.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG,100,it) } }
        finally { image.recycle() }
    }
    @Test fun categoriesImeAndBottomToastsInBothThemes() {
        val activity=activity(); lateinit var state: FeedbackState
        main {state=FeedbackState();state.configure("test")}
        try {
            listOf(false,true).forEach { dark ->
                show(activity,state,dark,if(dark) 1.3f else 1f)
                capture(if(dark) "empty-dark" else "empty-light")
                click("功能建议"); main {assertEquals(FeedbackCategory.SUGGESTION,state.draft.category)}
                click("AI 内容举报"); main {assertEquals(FeedbackCategory.AI_REPORT,state.draft.category)}
                main {state.setText(TextFieldValue("nihao",TextRange(5),TextRange(0,5)))}
                await {find("nihao") != null}
                assertNull(find("请描述遇到的问题或建议。提供操作步骤、预期结果或截图，有助于我们更快定位。"))
                main {state.setText(TextFieldValue("你好，这是一条测试反馈"));state.report(FeedbackError.IMAGE_SIZE)}
                await {find(FeedbackError.IMAGE_SIZE.zh)!=null}
                capture(if(dark) "dark-large" else "light")
                val toast=android.graphics.Rect(); find(FeedbackError.IMAGE_SIZE.zh)!!.getBoundsInScreen(toast)
                val submit=android.graphics.Rect(); find("提交反馈")!!.getBoundsInScreen(submit)
                assertTrue("Toast should sit above submit",toast.bottom<=submit.top)
                assertTrue("Toast should be in the lower half",toast.centerY()>submit.centerY()/2)
            }
            main {state.setText(TextFieldValue("a".repeat(10_001)))}
            await {find(FeedbackError.TEXT.zh)!=null}
            main {assertEquals(10_000,state.draft.content.length)}
        } finally {main {state.reset();activity.finish()}}
    }
    @Test fun failedSubmitPreservesDraftAndDeduplicatesThenAllowsRetry() {
        val activity=activity(); lateinit var state:FeedbackState
        val calls=AtomicInteger(); val ids=mutableListOf<String>()
        val api=FeedbackSubmitting { draft, _ ->
            calls.incrementAndGet();ids.add(draft.requestId);delay(150)
            if(calls.get()==1) throw java.net.UnknownHostException()
            123L
        }
        main {state=FeedbackState();state.configure("test");state.setText(TextFieldValue("故障复现步骤"));state.setLogs(false)}
        try {
            show(activity,state,submit={state.submit(api)})
            main {state.submit(api);state.submit(api)}
            await {find(FeedbackError.OFFLINE.zh)!=null}
            main {assertEquals("故障复现步骤",state.draft.content);assertFalse(state.busy)}
            assertEquals(1,calls.get())
            click("提交反馈")
            await {var value=false; main {value=state.success};value}
            assertEquals(2,calls.get());assertEquals(ids[0],ids[1])
        } finally {main {state.reset();activity.finish()}}
    }
    @Test fun imageImportValidationAndAccountChangeCancellation() {
        val activity=activity(); lateinit var state:FeedbackState
        main {state=FeedbackState();state.configure("test");state.setText(TextFieldValue("测试"))}
        val directory=File(activity.cacheDir,"camera-attachments").apply {mkdirs()}
        val image=File(directory,"feedback-instrumentation.png")
        val bitmap=Bitmap.createBitmap(32,32,Bitmap.Config.ARGB_8888)
        try {
            image.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
            val uri=FileProvider.getUriForFile(activity,"${activity.packageName}.fileprovider",image)
            show(activity,state)
            main {state.importImages(activity,listOf(uri))}
            await {var done=false;main {done=!state.importing};done}
            main {assertEquals(1,state.draft.images.size)}
            capture("with-image")
            image.appendBytes(ByteArray(FeedbackLimits.IMAGE_BYTES))
            main {state.importImages(activity,listOf(uri))}
            await {find(FeedbackError.IMAGE_SIZE.zh)!=null}
            main {assertEquals(1,state.draft.images.size)}
            main {state.setLogs(false);state.submit(FeedbackSubmitting {_,_->delay(1000);123});state.configure("other")}
            SystemClock.sleep(1200)
            main {assertFalse(state.success);assertFalse(state.busy);assertTrue(state.draft.images.isEmpty());assertTrue(state.editor.text.isEmpty())}
        } finally {bitmap.recycle();image.delete();main {state.reset();activity.finish()}}
    }
    @Test fun policyAndImagePickerRemainInteractive() {
        val activity=activity(); lateinit var state:FeedbackState;val policies=AtomicInteger()
        main {state=FeedbackState();state.configure("test")}
        try {
            show(activity,state,policy={policies.incrementAndGet()})
            val paragraph = "日志包含运行状态、设备信息及订阅诊断信息，仅用于排查问题，最大 50 MB。详见 《个人信息处理规则》"
            await { find(paragraph) != null }
            val link = find(paragraph)!!
            // Compose exposes the inline link as a clickable child of the annotated paragraph.
            assertTrue(link.getChild(0).performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            assertEquals(1,policies.get())
            click("添加图片")
            await {automation.rootInActiveWindow?.packageName?.toString() != activity.packageName}
            instrumentation.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
            await {automation.rootInActiveWindow?.packageName?.toString() == activity.packageName}
            instrumentation.waitForIdleSync()
        } finally {main {state.reset();activity.finish()}}
    }
    @Test fun iosLayoutImagePreviewRemovalAndReceipt() {
        val activity=activity(); lateinit var state:FeedbackState
        val completed=AtomicInteger()
        main {state=FeedbackState();state.configure("test");state.setText(TextFieldValue("界面对齐"));state.setLogs(false)}
        val directory=File(activity.cacheDir,"camera-attachments").apply {mkdirs()}
        val image=File(directory,"feedback-layout.png")
        val bitmap=Bitmap.createBitmap(32,32,Bitmap.Config.ARGB_8888).apply {eraseColor(android.graphics.Color.BLUE)}
        try {
            image.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
            val uri=FileProvider.getUriForFile(activity,"${activity.packageName}.fileprovider",image)
            show(activity,state,done={completed.incrementAndGet()})
            val counter=android.graphics.Rect(); await {find("4 / 10,000")!=null};find("4 / 10,000")!!.getBoundsInScreen(counter)
            val editor=android.graphics.Rect();find("界面对齐")!!.getBoundsInScreen(editor)
            assertTrue("Counter belongs above the editor",counter.bottom<=editor.top)
            main {state.importImages(activity,listOf(uri,uri,uri))}
            await {var ready=false;main {ready=state.draft.images.size==3};ready}
            await {find("预览第 3 张图片")!=null}
            val first=android.graphics.Rect();find("预览第 1 张图片")!!.getBoundsInScreen(first)
            val third=android.graphics.Rect();find("预览第 3 张图片")!!.getBoundsInScreen(third)
            assertTrue("Narrow screens wrap images into rows",third.top>=first.bottom)
            capture("ios-aligned-images")
            click("预览第 1 张图片");await {find("完成")!=null};capture("image-preview");click("完成")
            click("移除第 1 张图片")
            main {assertEquals(2,state.draft.images.size)}
            click("附上诊断日志");main {assertTrue(state.draft.includeLogs)}
            main {state.submit(FeedbackSubmitting {_,_->123})}
            await {find("反馈编号：123")!=null}
            assertEquals("Success stays on its receipt until Done",0,completed.get())
            assertNull(find("提交反馈"));capture("success-receipt");click("完成")
            assertEquals(1,completed.get())
        } finally {bitmap.recycle();image.delete();main {state.reset();activity.finish()}}
    }
    @Test fun cancelAndRestartImportDoesNotRestoreRemovedImages() {
        val activity=activity(); lateinit var state:FeedbackState
        main {state=FeedbackState();state.configure("test");state.setText(TextFieldValue("Keep this draft"))}
        val directory=File(activity.cacheDir,"camera-attachments").apply {mkdirs()}
        val image=File(directory,"feedback-cancel.png")
        val bitmap=Bitmap.createBitmap(32,32,Bitmap.Config.ARGB_8888)
        try {
            image.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}
            val uri=FileProvider.getUriForFile(activity,"${activity.packageName}.fileprovider",image)
            main {state.importImages(activity,listOf(uri))}
            await {var ready=false;main {ready=state.draft.images.size==1};ready}
            main {
                val original=state.draft.images.single().id
                state.importImages(activity,listOf(uri));state.cancelImport()
                assertFalse(state.importing);assertTrue(state.canSubmit)
                state.importImages(activity,listOf(uri));state.remove(original)
            }
            await {var ready=false;main {ready=!state.importing};ready}
            main {assertEquals(1,state.draft.images.size);assertEquals("Keep this draft",state.draft.content);assertNull(state.notice)}
        } finally {bitmap.recycle();image.delete();main {state.reset();activity.finish()}}
    }
    @Test fun englishAccessibilityLayoutKeepsTabsAndCountVisible() {
        val activity=activity(); lateinit var state:FeedbackState
        main {state=FeedbackState();state.configure("test")}
        try {
            show(activity,state,dark=true,scale=1.5f,language=AppLanguage.ENGLISH)
            click("Report AI content")
            await {find("Describe the AI content you are reporting and why. Include relevant screenshots to help us review it.")!=null}
            val count=android.graphics.Rect();find("0 / 10,000")!!.getBoundsInScreen(count)
            assertTrue(count.left>=0);assertTrue(count.right<=activity.resources.displayMetrics.widthPixels)
            capture("english-accessibility")
        } finally {main {state.reset();activity.finish()}}
    }
    @Test fun typographyAtMatched375Width() {
        val activity=activity(); lateinit var state:FeedbackState
        main {state=FeedbackState();state.configure("test")}
        try {
            for (dark in listOf(false, true)) {
                show(activity,state,dark=dark,width=375)
                capture(if(dark) "typography-375-dark" else "typography-375-light")
                click("附上诊断日志");main {assertFalse(state.draft.includeLogs)}
                capture(if(dark) "switch-off-dark" else "switch-off-light")
                click("附上诊断日志");main {assertTrue(state.draft.includeLogs)}
                capture(if(dark) "switch-on-dark" else "switch-on-light")
            }
        } finally {main {state.reset();activity.finish()}}
    }
}
