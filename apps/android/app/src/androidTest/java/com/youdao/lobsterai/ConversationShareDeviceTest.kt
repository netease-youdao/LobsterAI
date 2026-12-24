package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.os.SystemClock
import android.webkit.WebView
import android.widget.FrameLayout
import android.view.ViewGroup
import android.view.View
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.material3.Surface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class ConversationShareDeviceTest {
    @get:org.junit.Rule val consent=ComposerAcceptedInstallationRule()
    private val inst get()=InstrumentationRegistry.getInstrumentation()
    private fun activity(): MainActivity {
        inst.uiAutomation.executeShellCommand("am start -n ${inst.targetContext.packageName}/com.youdao.lobsterai.MainActivity").use { descriptor ->
            android.os.ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { it.readBytes() }
        }
        var result: MainActivity? = null
        val deadline = SystemClock.uptimeMillis() + 10000
        while (result == null && SystemClock.uptimeMillis() < deadline) {
            inst.runOnMainSync {
                result = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                    .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).filterIsInstance<MainActivity>().firstOrNull()
            }
            SystemClock.sleep(50)
        }
        return checkNotNull(result) { "MainActivity did not resume" }.also { activity -> inst.runOnMainSync { activity.window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) } }
    }
    private fun views(v: View): List<View> = listOf(v)+(if(v is ViewGroup)(0 until v.childCount).flatMap { views(v.getChildAt(it)) } else emptyList())
    private fun evidence(file: File, name: String) { file.copyTo(File(inst.targetContext.getExternalFilesDir(null),name),true) }
    private fun assertSystemBarsMatchSurface(bitmap: android.graphics.Bitmap, dark: Boolean) {
        val surface = if (dark) 0xFF0B0C10.toInt() else 0xFFFFFFFF.toInt()
        val resources = inst.targetContext.resources
        val barHeight = resources.getDimensionPixelSize(resources.getIdentifier("status_bar_height", "dimen", "android"))
        // Use the empty top edge of the share toolbar on this same screenshot.
        val x = bitmap.width / 3
        val toolbar = bitmap.getPixel(x, barHeight + (2 * resources.displayMetrics.density).toInt())
        assertEquals("Share toolbar should use the page palette", surface, toolbar)
        assertEquals("Status bar must meet the share toolbar without a color seam", toolbar, bitmap.getPixel(x, 8))
        assertEquals("Navigation bar must use the same page surface", toolbar, bitmap.getPixel(x, bitmap.height - 8))
    }
    private suspend fun ready(web: WebView) = withTimeout(45000) {
        while(true) {
            val raw=web.shareEvaluate("window.conversationShare && JSON.stringify(conversationShare.state())")
            val state=runCatching { JSONObject(JSONTokener(raw).nextValue() as String) }.getOrNull()
            if(state?.optBoolean("ready")==true) break
            if(state!=null && !state.isNull("error")) error(state.toString())
            delay(100)
        }
    }
    @Test fun worksheetFormulasAndSupplementRemainCompleteInSelectionAndExport() = runBlocking<Unit> {
        val a=activity();val host=FrameLayout(a);inst.runOnMainSync { a.setContentView(host) }
        val folder=ConversationShareFiles.prepare(a)
        var selection: WebView?=null
        try {
            val source=inst.context.assets.open("sharing-worksheet.md").bufferedReader().use { it.readText() }
            val message=RemoteMessageItem("a","1","1","assistant","",false,listOf(RemoteContentBlock("markdown",source,null)),"complete","complete","r")
            val row=ConversationShareRow("a",listOf(message),false,true)
            val messages=listOf(ConversationShareSelection.preview(row))
            val html=ConversationShareDocument.html("等差数列示例",messages,folder.name,listOf(row),setOf("a"))
            val file=File(folder,"selection.html").apply { writeText(html) }
            inst.runOnMainSync {
                selection=conversationShareWebView(a,folder).also { host.addView(it,FrameLayout.LayoutParams(-1,-1));it.loadUrl(android.net.Uri.fromFile(file).toString()) }
            }
            val web=selection!!;ready(web)
            assertEquals("true",web.shareEvaluate("document.querySelectorAll('.math-fallback').length===0 && [...document.querySelectorAll('.math-source')].every(el=>el.scrollWidth<=el.clientWidth+2)"))
            assertEquals("true",web.shareEvaluate("document.querySelector('details')?.open === true && document.body.innerText.includes('合成样例到此结束')"))
            assertEquals("true",web.shareEvaluate("document.querySelector('.katex annotation')!==null"))
            inst.runOnMainSync { host.removeView(web);web.destroy();selection=null }
            val output=ConversationShareRenderer(a,host).render(folder,ConversationShareDocument.html("等差数列示例",messages,folder.name))
            evidence(output,"share-worksheet.png")
            val bitmap=BitmapFactory.decodeFile(output.path)
            assertEquals(1080,bitmap.width);assertTrue(bitmap.height>3000);bitmap.recycle()
        } finally { inst.runOnMainSync { selection?.destroy();a.finish() };folder.deleteRecursively() }
    }

    @Test fun selectionPhotoLoadsWithoutResettingChecksOrHidingSupplement() = runBlocking<Unit> {
        val a=activity()
        val session=RemoteSessionSummary("s","d","Desktop","图片预览测试","","","succeeded","r")
        val photo=RemoteContentBlock("attachment",null,"question.png",assetId="photo",version="1",mimeType="image/png",availability="ready")
        val broken=photo.copy(name="missing.png",assetId="missing")
        val question=RemoteMessageItem("q","1","1","user","",false,listOf(RemoteContentBlock("text","题目图片",null),photo,broken),"complete","complete","r")
        val answer=question.copy(id="a",ordinal="2",role="assistant",blocks=listOf(RemoteContentBlock("markdown","答案\n\n<details><summary>补充说明</summary>\n\n完整的末尾内容\n\n</details>",null)))
        val rows=ConversationShareSelection.rows(listOf(question,answer),session,false,false)
        var releasePreview: CompletableDeferred<Unit> = CompletableDeferred()
        var selection: WebView?=null
        try {
            inst.runOnMainSync { a.setContent { LobsterTheme { Surface {
                ConversationShareScreen(ConversationShareRequest(session,rows,setOf("q","a")),
                    { chosen,_ -> chosen.map(ConversationShareSelection::preview) },{true},{},
                    loadPreview={ block,_,folder ->
                        releasePreview.await()
                        if(block.assetId=="missing") error("image")
                        val bitmap=android.graphics.Bitmap.createBitmap(400,300,android.graphics.Bitmap.Config.ARGB_8888)
                        bitmap.eraseColor(Color.BLUE)
                        val file=File(folder,"test-preview.png")
                        try { file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) } }
                        finally { bitmap.recycle() }
                        android.net.Uri.fromFile(file).toString()
                    })
            } } } }
            withTimeout(15000) { while(selection==null) {
                inst.runOnMainSync {
                    val global=Class.forName("android.view.WindowManagerGlobal").getMethod("getInstance").invoke(null)
                    val field=global.javaClass.getDeclaredField("mViews").apply { isAccessible=true }
                    @Suppress("UNCHECKED_CAST") val roots=field.get(global) as List<View>
                    selection=roots.flatMap(::views).filterIsInstance<WebView>().firstOrNull()
                };delay(100)
            } }
            val web=selection!!;ready(web)
            web.shareEvaluate("document.querySelector('[data-id=q]').click();null")
            withTimeout(5000) { while(web.shareEvaluate("document.querySelector('[data-id=q]').getAttribute('aria-checked')")!="\"false\"")delay(50) }
            releasePreview.complete(Unit)
            withTimeout(10000) { while(web.shareEvaluate("!!document.querySelector('[data-share-block=\"q:1\"] img')")!="true")delay(50) }
            assertEquals("\"false\"",web.shareEvaluate("document.querySelector('[data-id=q]').getAttribute('aria-checked')"))
            assertEquals("true",web.shareEvaluate("document.querySelector('[data-share-block=\"q:2\"]').innerText==='missing.png'"))
            assertEquals("true",web.shareEvaluate("document.querySelector('details').open && document.body.innerText.includes('完整的末尾内容')"))
            assertEquals("true",web.shareEvaluate("(()=>{const i=document.querySelector('img');return i.naturalWidth===400 && i.getBoundingClientRect().width<=240})()"))
            inst.uiAutomation.takeScreenshot()?.let { image ->
                File(inst.targetContext.getExternalFilesDir(null),"share-photo-selection.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };image.recycle()
            }
        } finally { releasePreview.complete(Unit);inst.runOnMainSync { a.finish() } }
    }

    @Test fun closingSelectionCancelsPendingPhotoAndReopeningLoadsFreshPreview() = runBlocking<Unit> {
        val a=activity()
        val session=RemoteSessionSummary("s","d","Desktop","取消图片预览","","","succeeded","r")
        val photo=RemoteContentBlock("attachment",null,"question.png",assetId="photo",version="1",mimeType="image/png",availability="ready")
        val question=RemoteMessageItem("q","1","1","user","",false,listOf(photo,photo,photo.copy(assetId="unavailable",availability="expired"),RemoteContentBlock("attachment",null,"notes.pdf",mimeType="application/pdf",availability="ready")),"complete","complete","r")
        val row=ConversationShareRow("q",listOf(question),true,true)
        val request=ConversationShareRequest(session,listOf(row),setOf("q"))
        val visible=androidx.compose.runtime.mutableStateOf(true)
        val started=CompletableDeferred<Unit>();val cancelled=CompletableDeferred<Unit>()
        val loads=java.util.concurrent.atomic.AtomicInteger()
        try {
            inst.runOnMainSync { a.setContent { LobsterTheme { Surface {
                if(visible.value) ConversationShareScreen(request,
                    { chosen,_ -> chosen.map(ConversationShareSelection::preview) },{true},{visible.value=false},
                    loadPreview={ block,_,folder ->
                        assertEquals("Only ready image attachments load", "photo", block.assetId)
                        if(loads.incrementAndGet()==1) {
                            started.complete(Unit)
                            try { awaitCancellation() } finally { cancelled.complete(Unit) }
                        }
                        val bitmap=android.graphics.Bitmap.createBitmap(120,80,android.graphics.Bitmap.Config.ARGB_8888)
                        bitmap.eraseColor(Color.GREEN)
                        val file=File(folder,"fresh-preview.png")
                        try { file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) } }
                        finally { bitmap.recycle() }
                        android.net.Uri.fromFile(file).toString()
                    })
            } } } }
            withTimeout(15000) { started.await() }
            // Dispose the real screen while its image callback is suspended.
            inst.runOnMainSync { visible.value=false }
            withTimeout(5000) { cancelled.await() }
            assertEquals(1,loads.get())
            inst.runOnMainSync { visible.value=true }
            var selection: WebView?=null
            withTimeout(15000) { while(selection==null) {
                inst.runOnMainSync {
                    val global=Class.forName("android.view.WindowManagerGlobal").getMethod("getInstance").invoke(null)
                    val field=global.javaClass.getDeclaredField("mViews").apply { isAccessible=true }
                    @Suppress("UNCHECKED_CAST") val roots=field.get(global) as List<View>
                    selection=roots.flatMap(::views).filterIsInstance<WebView>().firstOrNull()
                };delay(100)
            } }
            val web=selection!!
            withTimeout(15000) { while(web.shareEvaluate("document.querySelectorAll('.attachment').length")!="2")delay(100) }
            assertEquals("One new request; repeated attachments share its result",2,loads.get())
            assertEquals("true",web.shareEvaluate("[...document.querySelectorAll('.attachment')].every(i=>i.naturalWidth===120)"))
            assertEquals("true",web.shareEvaluate("document.querySelector('[data-id=q]').getAttribute('aria-checked')==='true'"))
            assertEquals("true",web.shareEvaluate("document.querySelector('[data-share-block=\"q:2\"]').innerText==='question.png' && document.querySelector('[data-share-block=\"q:3\"]').innerText==='notes.pdf'"))
        } finally { inst.runOnMainSync { visible.value=false;a.finish() } }
    }

    @Test fun longImagePreservesEveryStripIncludingShortTail() = runBlocking<Unit> {
        val a=activity();val host=FrameLayout(a)
        inst.runOnMainSync { a.setContentView(host) }
        val folder=ConversationShareFiles.prepare(a)
        try {
            val colors=(0 until 121).map { Color.rgb((it*31)%210,(it*59)%210,(it*83)%210) }
            val bands=colors.map { "<div style=\"height:100px;background:#${Integer.toHexString(it).takeLast(6)}\"></div>" }.joinToString("")
            val html="""<html><head><meta name="viewport" content="width=540,initial-scale=1"><style>html,body{margin:0;width:540px}#capture{width:540px}</style></head><body><main id="capture">$bands<div style="height:37px;background:#123456"></div></main><script>window.shareConfiguration={jobID:'bands',blocks:[]}</script><script src="conversation-share.js"></script></body></html>"""
            val result=ConversationShareRenderer(a,host).render(folder,html)
            evidence(result,"share-bands.png")
            val bitmap=BitmapFactory.decodeFile(result.path)
            assertEquals(540,bitmap.width);assertEquals(12137,bitmap.height)
            colors.forEachIndexed { index,color -> assertEquals("band $index",color,bitmap.getPixel(270,index*100+50)) }
            assertEquals(Color.rgb(18,52,86),bitmap.getPixel(270,12136));bitmap.recycle()
        } finally { inst.runOnMainSync { a.finish() };folder.deleteRecursively() }
    }
    @Test fun formulasTablesLongQuestionAndNativeFileShareAreComplete() = runBlocking<Unit> {
        val a=activity();val host=FrameLayout(a);inst.runOnMainSync { a.setContentView(host) }
        val folder=ConversationShareFiles.prepare(a)
        try {
            val body=(0 until 48).joinToString("\n\n") { "## Section $it\n\n完整正文 $it，首段到末段都需要保留。\\[\\frac{a_$it+b}{\\sqrt{x^2+1}}=\\sum_{k=1}^{n} k\\]" } +
                "\n\n|A|B|C|D|E|F|\n|---|---|---|---|---|---|\n|first|second|third|fourth|fifth|last-column|\n\n\\[\\invalidformula{x}\\]\n\nFINAL-TAIL-MARKER"
            val messages=listOf(ConversationShareMessage("q",true,listOf(ConversationShareBlock("q1","多行用户问题，请完整解释下面公式并对比所有不同的情况。".repeat(6)))),ConversationShareMessage("a",false,listOf(ConversationShareBlock("a1",body,true))))
            val html=ConversationShareDocument.html("完整对话与公式",messages,folder.name)
            val result=ConversationShareRenderer(a,host).render(folder,html)
            val bounds=BitmapFactory.Options().apply { inJustDecodeBounds=true };BitmapFactory.decodeFile(result.path,bounds)
            assertTrue(bounds.outHeight>6000);assertTrue(bounds.outHeight<=32000)
            evidence(result,"share-formulas.png")
            val send=ConversationShareFiles.intent(a,result)
            assertEquals("image/png",send.type);assertEquals(Intent.ACTION_SEND,send.action)
            assertTrue(send.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION != 0)
            val uri=send.clipData!!.getItemAt(0).uri
            assertEquals(result.length(),a.contentResolver.openInputStream(uri)!!.use { it.readBytes().size.toLong() })
            inst.runOnMainSync { ConversationShareFiles.share(a,result) }
            delay(1000)
            delay(700)
            inst.uiAutomation.takeScreenshot()?.let { bitmap -> File(a.getExternalFilesDir(null),"share-native-sheet.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle() }
            fun saveAction(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
                if(node==null)return null
                if(node.text?.toString() in setOf("保存图片", "Save image"))return node
                for(i in 0 until node.childCount)saveAction(node.getChild(i))?.let { return it }
                return null
            }
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            var saveNode=checkNotNull(saveAction(inst.uiAutomation.rootInActiveWindow)) { "Native save target missing" }
            while(!saveNode.isClickable)saveNode=checkNotNull(saveNode.parent)
            assertTrue(saveNode.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK))
            delay(1200)
            if(android.os.Build.VERSION.SDK_INT>=29) {
                val saved=a.contentResolver.query(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,arrayOf("_id","_size"),"relative_path = ?",arrayOf("Pictures/LobsterAI/"),"date_added DESC")!!.use { cursor ->
                    assertTrue(cursor.moveToFirst()); assertEquals(result.length(),cursor.getLong(1)); cursor.getLong(0)
                }
                val savedUri=android.content.ContentUris.withAppendedId(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI,saved)
                assertEquals(result.readBytes().toList(),a.contentResolver.openInputStream(savedUri)!!.use { it.readBytes().toList() })
                a.contentResolver.delete(savedUri,null,null)
            }
        } finally { inst.runOnMainSync { a.finish() };folder.deleteRecursively() }
    }
    @Test fun generationErrorStaysOnCardAndCanReturnAndRetry() = errorFlow(false)
    @Test fun darkGenerationErrorStaysOnCardAndCanReturnAndRetry() = errorFlow(true)
    @Test fun generationTimeoutStaysOnCardAndCanReturnAndRetry() = errorFlow(false,true)
    private fun errorFlow(dark: Boolean, timeout: Boolean = false) = runBlocking<Unit> {
        val a=activity()
        val session=RemoteSessionSummary("error-review","d","Desktop","分享错误测试","","","succeeded","r")
        val question=RemoteMessageItem("q","1","1","user","",false,listOf(RemoteContentBlock("text","你好",null)),"complete","complete","r")
        val answer=question.copy(id="a",ordinal="2",role="assistant",blocks=listOf(RemoteContentBlock("markdown","这是一条用于验证生成与失败恢复的完整回复。",null)))
        val rows=ConversationShareSelection.rows(listOf(question,answer),session,false,false)
        val request=ConversationShareRequest(session,rows,setOf("q","a"))
        var attempts=0
        fun find(node: android.view.accessibility.AccessibilityNodeInfo?, text: String): android.view.accessibility.AccessibilityNodeInfo? {
            if(node==null)return null
            if(node.text?.toString()==text || node.contentDescription?.toString()==text)return node
            for(i in 0 until node.childCount)find(node.getChild(i),text)?.let { return it }
            return null
        }
        fun node(text: String): android.view.accessibility.AccessibilityNodeInfo? {
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            return find(inst.uiAutomation.rootInActiveWindow,text)
        }
        suspend fun waitFor(text: String) = withTimeout(45000) { while(node(text)==null)delay(100) }
        fun click(text: String) {
            var target=checkNotNull(node(text)) { "Missing $text" }
            while(!target.isClickable)target=checkNotNull(target.parent)
            assertTrue(target.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK))
        }
        try {
            val appearance=AppAppearanceStore(a.getSharedPreferences("share-error-style-test",Context.MODE_PRIVATE))
            inst.runOnMainSync {
                appearance.selectTheme(if(dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                appearance.saveFont(false,if(dark) 4 else 1)
                a.setContent { LobsterTheme(appearance) { Surface {
                    ConversationShareScreen(request,{ chosen,_ ->
                        attempts++
                        when(attempts) {
                            1 -> { delay(600); if(timeout) withTimeout(1) { delay(100) }; throw IllegalStateException("image") }
                            2 -> { awaitCancellation() }
                            else -> chosen.map(ConversationShareSelection::preview)
                        }
                    },{true},{})
                } } }
            }
            waitFor(shareText("已选 2 条", "2 selected"))
            var all=checkNotNull(node(shareText("全选", "Select all")))
            while(!all.isCheckable)all=checkNotNull(all.parent)
            assertTrue(all.isChecked)
            click(shareText("全选", "Select all")); waitFor(shareText("已选 0 条", "0 selected"))
            all=checkNotNull(node(shareText("全选", "Select all")))
            while(!all.isCheckable)all=checkNotNull(all.parent)
            assertFalse(all.isChecked)
            click(shareText("全选", "Select all")); waitFor(shareText("已选 2 条", "2 selected"))
            // Wait for the local selection document before generating.
            withTimeout(15000) { while(node(shareText("生成分享图", "Generate image"))?.isEnabled!=true)delay(100) }
            click(shareText("生成分享图", "Generate image"))
            val failure=if(timeout) shareText("准备图片超时，请返回后重试。", "Preparing the image timed out. Go back and try again.") else shareText("图片加载失败，请返回后重试。", "Could not load an image. Go back and try again.")
            waitFor(failure)
            assertNotNull(node(shareText("正在生成长图", "Generating image")))
            assertNotNull(node(shareText("未完成", "Incomplete")))
            assertNull(node(shareText("进行中", "In progress")))
            val errorBounds=android.graphics.Rect();node(failure)!!.getBoundsInScreen(errorBounds)
            val lastStep=android.graphics.Rect();node(shareText("生成长图", "Create image"))!!.getBoundsInScreen(lastStep)
            assertTrue("Error belongs below the progress card",errorBounds.top>=lastStep.bottom)
            delay(400)
            inst.uiAutomation.takeScreenshot()?.let { bitmap ->
                assertSystemBarsMatchSurface(bitmap,dark)
                File(a.getExternalFilesDir(null),if(timeout) "share-timeout.png" else if(dark) "share-error-dark.png" else "share-error.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) }
                bitmap.recycle()
            }
            click(L10n.source("返回"));waitFor(shareText("已选 2 条", "2 selected"))
            assertNull(node(failure))
            click(shareText("生成分享图", "Generate image"));waitFor(shareText("取消生成", "Cancel"))
            withTimeout(5000) { while(attempts<2)delay(100) }
            click(shareText("取消生成", "Cancel"));waitFor(shareText("已选 2 条", "2 selected"))
            // Retry while cancellation cleanup may still be finishing.
            click(shareText("生成分享图", "Generate image"));waitFor(shareText("分享", "Share"))
            assertEquals(3,attempts)
            assertNull(node(failure))
            click(L10n.source("返回"));waitFor(shareText("已选 2 条", "2 selected"))
        } finally { inst.runOnMainSync { a.finish() } }
    }
    @Test fun selectionAlignsFirstLinesAndWholeBodyToggles() = selectionFlow(false)
    @Test fun darkLargeFontHeadingAndShortQuestionStayAligned() = selectionFlow(true)
    private fun selectionFlow(dark: Boolean) = runBlocking<Unit> {
        val a=activity()
        val session=RemoteSessionSummary("s","d","Desktop","分享测试","","","succeeded","r")
        val question=RemoteMessageItem("q","1","1","user","",false,listOf(RemoteContentBlock("text","多行问题，请解释公式并提供足够完整的分析内容。".repeat(5),null)),"complete","complete","r")
        val answer=question.copy(id="a",ordinal="2",role="assistant",blocks=listOf(RemoteContentBlock("markdown","\\[\\frac{a+b}{\\sqrt{x^2+1}}\\]\n\n"+"很长的回复内容，用于验证滚动和勾选框首行对齐。\n\n".repeat(80),null)))
        val shortQuestion=question.copy(id="short",ordinal="3",runId="next",blocks=listOf(RemoteContentBlock("text","你好",null)))
        val fixtureAnswer=if(dark) answer.copy(blocks=listOf(RemoteContentBlock("markdown","### 标题开头的长回复\n\n"+answer.blocks.first().text,null))) else answer
        val rows=ConversationShareSelection.rows(listOf(question,fixtureAnswer,shortQuestion),session,false,false)
        val request=ConversationShareRequest(session,rows,setOf("q","a"))
        try {
            val appearance=AppAppearanceStore(a.getSharedPreferences("share-style-test",Context.MODE_PRIVATE))
            inst.runOnMainSync {
                appearance.selectTheme(if(dark) AppThemePreference.DARK else AppThemePreference.LIGHT)
                appearance.saveFont(false,if(dark) 4 else 1)
            }
            inst.runOnMainSync { a.setContent { LobsterTheme(appearance) { Surface { ConversationShareScreen(request,{ chosen,_ -> chosen.map(ConversationShareSelection::preview) },{true},{}) } } } }
            var web: WebView?=null
            withTimeout(12000) { while(web==null) { inst.runOnMainSync { web=views(a.window.decorView).filterIsInstance<WebView>().firstOrNull() }
                // Dialog decor lives in a separate window. Find it through the activity's Compose dialog host.
                if(web==null) inst.runOnMainSync {
                    val global=Class.forName("android.view.WindowManagerGlobal").getMethod("getInstance").invoke(null)
                    val field=global.javaClass.getDeclaredField("mViews").apply { isAccessible=true }
                    @Suppress("UNCHECKED_CAST") val roots=field.get(global) as List<View>
                    web=roots.flatMap(::views).filterIsInstance<WebView>().firstOrNull()
                }
                delay(100)
            } }
            val view=web!!;ready(view)
            delay(250)
            assertEquals("Initial selected content keeps its navigation gap",24.0,
                view.shareEvaluate("document.querySelector('.selection-row').getBoundingClientRect().top").toDouble(),1.0)
            val raw=view.shareEvaluate("JSON.stringify(selectionAlignment())")
            val alignment=JSONArray(JSONTokener(raw).nextValue() as String)
            assertEquals(3,alignment.length())
            assertEquals(if(dark) "rgb(11, 12, 16)" else "rgb(255, 255, 255)",JSONTokener(view.shareEvaluate("getComputedStyle(document.body).backgroundColor")).nextValue())
            val font=view.shareEvaluate("parseFloat(getComputedStyle(document.body).fontSize)").toFloat()
            assertEquals(if(dark) 22.95f else 17f,font,0.01f)
            assertEquals("true",view.shareEvaluate("(()=>{const q=document.querySelector('[data-id=short] .question');return q.offsetWidth<q.parentElement.clientWidth/2})()"))
            for(index in 0 until alignment.length()) assertEquals(alignment.getJSONObject(index).getDouble("center"),alignment.getJSONObject(index).getDouble("check"),0.6)
            // Tap the question text, well away from its checkbox.
            val location=IntArray(2);inst.runOnMainSync { view.getLocationOnScreen(location) }
            val center=JSONObject(JSONTokener(view.shareEvaluate("JSON.stringify((()=>{const r=document.querySelector('.question').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+25}})())")).nextValue() as String)
            val ratio=view.width.toFloat()/view.shareEvaluate("window.innerWidth").toFloat()
            val x=location[0]+center.getDouble("x").toFloat()*ratio;val y=location[1]+center.getDouble("y").toFloat()*ratio
            val tap = inst.uiAutomation.executeShellCommand("input tap ${x.toInt()} ${y.toInt()}")
            android.os.ParcelFileDescriptor.AutoCloseInputStream(tap).use { it.readBytes() }
            withTimeout(5000) {
                while (view.shareEvaluate("document.querySelector('.selection-row').getAttribute('aria-checked')") != "\"false\"") delay(50)
            }
            fun find(node: android.view.accessibility.AccessibilityNodeInfo?, text: String): android.view.accessibility.AccessibilityNodeInfo? {
                if(node==null)return null
                if(node.text?.toString()==text || node.contentDescription?.toString()==text)return node
                for(i in 0 until node.childCount)find(node.getChild(i),text)?.let { return it }
                return null
            }
            fun click(text: String) {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                var node=checkNotNull(find(inst.uiAutomation.rootInActiveWindow,text)) { "Missing $text" }
                while(!node.isClickable)node=checkNotNull(node.parent)
                assertTrue(node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK))
            }
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            val button=checkNotNull(find(inst.uiAutomation.rootInActiveWindow,shareText("生成分享图", "Generate image")))
            val bounds=android.graphics.Rect();button.getBoundsInScreen(bounds)
            val visibleFrame = android.graphics.Rect()
            inst.runOnMainSync { view.getWindowVisibleDisplayFrame(visibleFrame) }
            assertTrue("Generate label $bounds must fit inside $visibleFrame",
                visibleFrame.contains(bounds) && bounds.bottom < visibleFrame.bottom - 24)
            delay(700)
            val selectionScroll = view.shareEvaluate("window.scrollY")
            inst.uiAutomation.takeScreenshot()?.let { bitmap ->
                assertSystemBarsMatchSurface(bitmap, dark)
                File(a.getExternalFilesDir(null),if(dark) "share-selection-dark.png" else "share-selection.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle()
            }
            click(shareText("生成分享图", "Generate image"))
            withTimeout(45000) {
                while(true) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                    if(find(inst.uiAutomation.rootInActiveWindow,shareText("分享预览", "Share preview"))!=null)break
                    delay(150)
                }
            }
            delay(700)
            var preview: ConversationShareImageView?=null
            inst.runOnMainSync {
                val global=Class.forName("android.view.WindowManagerGlobal").getMethod("getInstance").invoke(null)
                val field=global.javaClass.getDeclaredField("mViews").apply { isAccessible=true }
                @Suppress("UNCHECKED_CAST") val roots=field.get(global) as List<View>
                preview=roots.flatMap(::views).filterIsInstance<ConversationShareImageView>().single()
            }
            val previewLocation=IntArray(2)
            inst.runOnMainSync { preview!!.getLocationOnScreen(previewLocation) }
            inst.uiAutomation.takeScreenshot()?.let { bitmap ->
                assertSystemBarsMatchSurface(bitmap, dark)
                assertEquals("Image drawing must stop before the footer",if(dark) 0xFF0B0C10.toInt() else 0xFFFFFFFF.toInt(),bitmap.getPixel(bitmap.width/2,previewLocation[1]+preview!!.height+6))
                bitmap.recycle()
            }
            inst.uiAutomation.takeScreenshot()?.let { bitmap -> File(a.getExternalFilesDir(null),if(dark) "share-preview-dark.png" else "share-preview.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle() }
            fun dragBack(end: Float, cancelled: Boolean, checkUnderlay: Boolean = false) {
                val width = a.resources.displayMetrics.widthPixels.toFloat()
                val y = a.resources.displayMetrics.heightPixels * 0.5f
                val down = SystemClock.uptimeMillis()
                fun event(action: Int, x: Float) {
                    val motion = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0)
                    motion.source = android.view.InputDevice.SOURCE_TOUCHSCREEN
                    inst.uiAutomation.injectInputEvent(motion, true); motion.recycle()
                }
                event(MotionEvent.ACTION_DOWN, 10f)
                for (step in 1..20) {
                    event(MotionEvent.ACTION_MOVE, 10f + (width * end - 10f) * step / 20)
                    SystemClock.sleep(16)
                }
                if (checkUnderlay) {
                    SystemClock.sleep(250)
                    val screenshot = checkNotNull(inst.uiAutomation.takeScreenshot())
                    val original = BitmapFactory.decodeFile(File(a.getExternalFilesDir(null),if(dark) "share-selection-dark.png" else "share-selection.png").path)
                    var equal = 0; var count = 0
                    // Predictive back dims the exposed page in proportion to the remaining drag.
                    val brightness = 1f - 0.10f * (1f - end)
                    fun channelMatches(original: Int, actual: Int) = kotlin.math.abs(original * brightness - actual) <= 2f
                    for (py in 350 until screenshot.height - 400 step 5) {
                        for (px in 40 until (width * 0.4f).toInt() step 5) {
                            val before = original.getPixel(px, py)
                            val shown = screenshot.getPixel(px, py)
                            count++
                            if (channelMatches(Color.red(before), Color.red(shown)) &&
                                channelMatches(Color.green(before), Color.green(shown)) &&
                                channelMatches(Color.blue(before), Color.blue(shown))) equal++
                        }
                    }
                    File(a.getExternalFilesDir(null),if(dark) "share-back-dark.png" else "share-back.png").outputStream().use { screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) }
                    screenshot.recycle(); original.recycle()
                    assertTrue("Back swipe must reveal the selection, matching pixels=$equal/$count", equal.toFloat()/count > 0.97f)
                }
                event(if(cancelled) MotionEvent.ACTION_CANCEL else MotionEvent.ACTION_UP, width * end)
                SystemClock.sleep(700)
            }
            dragBack(0.10f, false)
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            assertNotNull("A short drag must keep the preview", find(inst.uiAutomation.rootInActiveWindow,shareText("分享预览", "Share preview")))
            dragBack(0.6f, true, true)
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            assertNotNull("A cancelled gesture must keep the preview", find(inst.uiAutomation.rootInActiveWindow,shareText("分享预览", "Share preview")))
            dragBack(0.6f, false, true)
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            assertNotNull("Back must retain the chosen answer",find(inst.uiAutomation.rootInActiveWindow,shareText("已选 1 条", "1 selected")))
            assertTrue("Selection WebView must remain attached", view.isAttachedToWindow)
            assertEquals("Back must retain selection scroll position", selectionScroll, view.shareEvaluate("window.scrollY"))

            // Re-export after the swipe and exercise both visible and system back.
            click(shareText("生成分享图", "Generate image"))
            withTimeout(45000) {
                while (true) {
                    if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                    if (find(inst.uiAutomation.rootInActiveWindow,shareText("分享预览", "Share preview")) != null) break
                    delay(150)
                }
            }
            if (dark) click(L10n.source("返回")) else inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            delay(700)
            if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
            assertNotNull("Button/system back must return to selection", find(inst.uiAutomation.rootInActiveWindow,shareText("已选 1 条", "1 selected")))

            delay(700)
            inst.uiAutomation.takeScreenshot()?.let { bitmap -> File(a.getExternalFilesDir(null),if(dark) "share-selection-dark.png" else "share-selection.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle() }
        } finally { inst.runOnMainSync { a.finish() } }
    }
    @Test fun realConversationFooterOpensSelectionAndKeepsCopyAction() {
        val a=activity()
        val model = "快速（deepseek-flash）"
        fun field(name: String)=MainActivity::class.java.getDeclaredField(name).apply { isAccessible=true }
        fun set(name: String,value: Any?) {
            @Suppress("UNCHECKED_CAST")
            (field("${name}\$delegate").get(a) as androidx.compose.runtime.MutableState<Any?>).value=value
        }
        fun find(node: android.view.accessibility.AccessibilityNodeInfo?, text: String): android.view.accessibility.AccessibilityNodeInfo? {
            if(node==null)return null
            if(node.text?.toString()==text || node.contentDescription?.toString()==text)return node
            for(i in 0 until node.childCount)find(node.getChild(i),text)?.let { return it }
            return null
        }
        fun awaitNode(text: String): android.view.accessibility.AccessibilityNodeInfo {
            val end=SystemClock.uptimeMillis()+10000
            while(SystemClock.uptimeMillis()<end) {
                if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
                find(inst.uiAutomation.rootInActiveWindow,text)?.let { return it }
                SystemClock.sleep(100)
            }
            error("Missing $text")
        }
        fun tap(text: String) {
            var node=awaitNode(text)
            while(!node.isClickable)node=checkNotNull(node.parent)
            assertTrue(node.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK))
        }
        try {
            inst.runOnMainSync {
                if(field("connectivityListening").getBoolean(a)) {
                    (a.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager)
                        .unregisterNetworkCallback(field("connectivityCallback").get(a) as android.net.ConnectivityManager.NetworkCallback)
                    field("connectivityListening").setBoolean(a,false)
                }
                field("profileOwnerId").set(a,"share-fixture")
                set("profileLoading",true);set("remoteHomeLoading",true)
                set("user",LoginUser("share-fixture",null,null,null))
                set("showLaunchScreen",false);set("networkAvailable",false)
                set("selectedSession",RemoteSessionSummary("pending:share-fixture","device","Computer","分享测试","","","succeeded","share-run"))
                set("remoteMessages",listOf(
                    RemoteMessageItem("q","1","1","user","",false,listOf(RemoteContentBlock("text","你好",null)),"completed","complete","share-run"),
                    RemoteMessageItem("a","2","1","assistant","",false,listOf(RemoteContentBlock("text","你好，有什么可以帮你？",null)),"completed","complete","share-run", modelDisplayName = model)))
                val screen=(field("screen\$delegate").get(a) as androidx.compose.runtime.MutableState<*>).value as Enum<*>
                set("screen",screen.javaClass.enumConstants!!.first { (it as Enum<*>).name=="SESSION_DETAIL" })
            }
            val copy=android.graphics.Rect().also(awaitNode("复制回复")::getBoundsInScreen)
            val share=android.graphics.Rect().also(awaitNode(L10n.source("分享"))::getBoundsInScreen)
            assertEquals("Footer icon centers must stay 32dp apart",32f*a.resources.displayMetrics.density,(share.centerX()-copy.centerX()).toFloat(),1f)
            val details = L10n.source("更多信息")
            val detailsBounds = android.graphics.Rect().also(awaitNode(details)::getBoundsInScreen)
            tap(details)
            awaitNode(model)
            inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            awaitNode(L10n.source("分享"))
            // A detail poll must keep sharing and the model-details action anchored.
            inst.runOnMainSync { set("remoteMessagesLoading", true) }
            inst.waitForIdleSync()
            assertEquals(share, android.graphics.Rect().also(awaitNode(L10n.source("分享"))::getBoundsInScreen))
            assertEquals(detailsBounds, android.graphics.Rect().also(awaitNode(details)::getBoundsInScreen))
            inst.runOnMainSync { set("remoteMessagesLoading", false) }
            tap(L10n.source("分享"))
            awaitNode(shareText("已选 2 条", "2 selected"));awaitNode(shareText("全选", "Select all"))
            tap(shareText("全选", "Select all"));awaitNode(shareText("已选 0 条", "0 selected"))
            tap(shareText("全选", "Select all"));awaitNode(shareText("已选 2 条", "2 selected"))
            SystemClock.sleep(700)
            inst.uiAutomation.takeScreenshot()?.let { bitmap -> File(a.getExternalFilesDir(null),"share-selection-short.png").outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle() }
            tap(shareText("取消", "Cancel"))
            awaitNode("复制回复");awaitNode(L10n.source("分享"))
        } finally { inst.runOnMainSync { a.finish() } }
    }

    @Test fun previewZoomAndPanKeepTheLastImageRowReachable() = runBlocking<Unit> {
        val a=activity()
        val file=File(a.cacheDir,"share-preview-gesture-test.png")
        val bitmap=android.graphics.Bitmap.createBitmap(540,4000,android.graphics.Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.WHITE)
        android.graphics.Canvas(bitmap).drawRect(0f,3900f,540f,4000f,android.graphics.Paint().apply { color=Color.BLUE })
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) };bitmap.recycle()
        lateinit var preview: ConversationShareImageView
        try {
            inst.runOnMainSync {
                preview = ConversationShareImageView(a, file)
                a.setContent {
                    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                        AndroidView(factory = { preview }, modifier = Modifier.fillMaxSize())
                    }
                }
            }
            delay(500)
            fun doubleTap() {
                val start=SystemClock.uptimeMillis()
                for(offset in listOf(0L,100L)) for((i,action) in listOf(MotionEvent.ACTION_DOWN,MotionEvent.ACTION_UP).withIndex()) {
                    val event=MotionEvent.obtain(start+offset,start+offset+i*20,action,preview.width/2f,preview.height/2f,0)
                    preview.dispatchTouchEvent(event);event.recycle()
                }
            }
            inst.runOnMainSync {
                doubleTap()
                val zoom=ConversationShareImageView::class.java.getDeclaredField("zoom").apply { isAccessible=true }
                assertEquals(2.5f,zoom.getFloat(preview),0.01f)
            }
            delay(500)
            inst.runOnMainSync { doubleTap() }
            delay(500)
            inst.runOnMainSync {
                val now=SystemClock.uptimeMillis()
                // A sequence of vertical drags must reach the complete image tail.
                repeat(20) { i ->
                    val start=now+i*400
                    for((j,point) in listOf(MotionEvent.ACTION_DOWN to preview.height*0.8f,MotionEvent.ACTION_MOVE to preview.height*0.2f,MotionEvent.ACTION_UP to preview.height*0.2f).withIndex()) {
                        val event=MotionEvent.obtain(start,start+j*100,point.first,preview.width/2f,point.second,0)
                        preview.dispatchTouchEvent(event);event.recycle()
                    }
                }
            }
            delay(600)
            val location=IntArray(2);inst.runOnMainSync { preview.getLocationOnScreen(location) }
            val screenshot=checkNotNull(inst.uiAutomation.takeScreenshot())
            try {
                val lastY=location[1]+preview.height-(20*a.resources.displayMetrics.density).toInt()-3
                assertEquals("Visible final image row",Color.BLUE,screenshot.getPixel(location[0]+preview.width/2,lastY))
            } finally { screenshot.recycle() }
        } finally { inst.runOnMainSync { a.finish() };file.delete() }
    }

    @Test fun shortImageUsesTwoTimesResolutionAndKeepsFinalPixel() = runBlocking<Unit> {
        val a=activity();val host=FrameLayout(a);inst.runOnMainSync { a.setContentView(host) }
        val folder=ConversationShareFiles.prepare(a)
        try {
            val html="""<html><head><meta name="viewport" content="width=540,initial-scale=1"><style>html,body{margin:0;width:540px}</style></head><body><main id="capture"><div style="height:600px;background:#abcdef"></div><div style="height:37px;background:#123456"></div></main><script>window.shareConfiguration={jobID:'short',blocks:[]}</script><script src="conversation-share.js"></script></body></html>"""
            val result=ConversationShareRenderer(a,host).render(folder,html)
            val bitmap=BitmapFactory.decodeFile(result.path)
            assertEquals(1080,bitmap.width);assertEquals(1274,bitmap.height)
            assertEquals(Color.rgb(171,205,239),bitmap.getPixel(100,1199))
            assertEquals(Color.rgb(18,52,86),bitmap.getPixel(100,1200))
            assertEquals(Color.rgb(18,52,86),bitmap.getPixel(100,1273));bitmap.recycle()
        } finally { inst.runOnMainSync { a.finish() };folder.deleteRecursively() }
    }
    @Test fun missingImagesOversizeLayoutChangesAndCancellationNeverReturnPartialOutput() = runBlocking<Unit> {
        val a=activity();val host=FrameLayout(a);inst.runOnMainSync { a.setContentView(host) }
        val folder=ConversationShareFiles.prepare(a)
        fun page(body: String, after: String="") = """<html><head><meta name="viewport" content="width=540,initial-scale=1"><style>html,body{margin:0;width:540px}</style></head><body><main id="capture">$body</main><script>window.shareConfiguration={jobID:'failure',blocks:[]}</script><script src="conversation-share.js"></script>$after</body></html>"""
        try {
            for(html in listOf(
                page("<div style=\"height:1200px;visibility:hidden\">Valid layout, blank frame</div>"),
                page("<img src=\"missing.png\">"),
                page("<div style=\"height:32001px\">too big</div>"),
                page("<div style=\"height:100px\">change</div>","<script>conversationShare.position=async()=>({height:999,revision:999});</script>"))) {
                val result=runCatching { ConversationShareRenderer(a,host).render(folder,html) }
                assertTrue("Invalid image must fail closed",result.isFailure)
                assertFalse(File(folder,"conversation.png").exists())
                inst.runOnMainSync { assertEquals(0,host.childCount) }
            }
            val cancelled=runCatching { withTimeout(100) { ConversationShareRenderer(a,host).render(folder,page("<div style=\"height:2000px\">cancel</div>")) } }
            assertTrue(cancelled.exceptionOrNull() is TimeoutCancellationException)
            assertFalse(File(folder,"conversation.png").exists())
            inst.runOnMainSync { assertEquals(0,host.childCount) }
        } finally { inst.runOnMainSync { a.finish() };folder.deleteRecursively() }
    }

}
