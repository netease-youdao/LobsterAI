package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.net.Uri
import android.webkit.*
import android.view.View
import android.widget.FrameLayout
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONObject
import java.io.File
import java.io.ByteArrayInputStream
import java.util.UUID
import kotlin.coroutines.resume

internal object ConversationShareFiles {
    fun prepare(context: Context): File {
        val parent = File(context.cacheDir, "conversation-shares").apply { check(exists() || mkdirs()) }
        parent.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.deleteRecursively() }
        val folder = File(parent, UUID.randomUUID().toString()).apply { check(mkdirs()) }
        fun copy(path: String, target: File) {
            val children = context.assets.list(path).orEmpty()
            if (children.isEmpty()) context.assets.open(path).use { input -> target.outputStream().use(input::copyTo) }
            else { check(target.exists() || target.mkdirs()); children.forEach { copy("$path/$it", File(target, it)) } }
        }
        copy("conversation-share", folder)
        val logo = BitmapFactory.decodeResource(context.resources, R.drawable.launch_logo)
        try { File(folder,"brand.png").outputStream().use { check(logo.compress(Bitmap.CompressFormat.PNG,100,it)) } }
        finally { logo.recycle() }
        return folder
    }
    fun intent(context: Context, file: File): Intent {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        return Intent(Intent.ACTION_SEND).apply {
            type = "image/png"; putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newUri(context.contentResolver, shareText("对话分享", "Conversation"), uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
    fun share(context: Context, file: File) {
        val save = Intent(context, ConversationShareSaveActivity::class.java).apply { data = intent(context,file).getParcelableExtra(Intent.EXTRA_STREAM) }
        val labeled = android.content.pm.LabeledIntent(save, context.packageName, shareText("保存图片", "Save image"), android.R.drawable.ic_menu_save)
        context.startActivity(Intent.createChooser(intent(context, file), null).putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(labeled)))
    }
}

internal object ConversationShareHydration {
    /** Optional selection thumbnail; export still requires the checked full-image path. */
    suspend fun previewImage(block: RemoteContentBlock, client: RemoteDevicesClient, session: String,
                             message: String, folder: File): String? = withContext(Dispatchers.IO) {
        if (block.type != "attachment" || block.mimeType?.startsWith("image/") != true ||
            block.availability != "ready" || block.assetId.isNullOrBlank()) return@withContext null
        val bytes = client.inputAttachmentPreview(block.assetId, session, message)
        currentCoroutineContext().ensureActive()
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        check(bounds.outWidth > 0 && bounds.outHeight > 0) { "image" }
        var sample = 1
        while (bounds.outWidth / sample > 720 || bounds.outHeight / sample > 720) sample *= 2
        val image = checkNotNull(BitmapFactory.decodeByteArray(bytes, 0, bytes.size,
            BitmapFactory.Options().apply { inSampleSize = sample })) { "image" }
        try {
            currentCoroutineContext().ensureActive()
            val target = File(folder, "preview-${UUID.randomUUID()}.png")
            target.outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) }
            Uri.fromFile(target).toString()
        } finally { image.recycle() }
    }

    suspend fun load(rows: List<ConversationShareRow>, client: RemoteDevicesClient, session: String, folder: File): List<ConversationShareMessage> =
        load(rows, folder, fullText = { block, message -> client.replyContent(session, message, block) }, imageFile = { block, messageId ->
            if (block.type == "attachment") client.downloadInputAttachment(block, session, messageId).file
            else {
                val artifact = client.artifact(session, requireNotNull(block.artifactId), block.artifactVersion)
                val version = requireNotNull(artifact.selected(block.artifactVersion)) { "image" }
                check(block.artifactVersion == null || version.version == block.artifactVersion) { "changed" }
                client.downloadArtifact(session, artifact, version).file
            }
        })

    suspend fun load(rows: List<ConversationShareRow>, folder: File,
                     fullText: suspend (RemoteContentBlock, String) -> String,
                     imageFile: suspend (RemoteContentBlock, String) -> File): List<ConversationShareMessage> = withContext(Dispatchers.IO) {
        check(rows.isNotEmpty() && rows.all { it.eligible }) { "unavailable" }
        var textBytes = 0L; var imagePixels = 0L
        rows.map { row ->
            ConversationShareMessage(row.id, row.isUser, row.messages.flatMap { message ->
                ConversationShareSelection.blocks(message).mapIndexed { index, block ->
                    currentCoroutineContext().ensureActive()
                    val id = "${message.id}:${block.blockId ?: index}"
                    if (block.type in setOf("attachment", "artifact")) {
                        if (block.mimeType?.startsWith("image/") != true && block.displayKind != "image") {
                            ConversationShareBlock(id, fileName = block.name ?: shareText("文件", "File"))
                        } else {
                            val source = imageFile(block, message.id)
                            currentCoroutineContext().ensureActive()
                            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                            BitmapFactory.decodeFile(source.path, bounds)
                            check(bounds.outWidth > 0 && bounds.outHeight > 0) { "image" }
                            var sample = 1
                            while (bounds.outWidth.toLong() / sample * (bounds.outHeight / sample) > 4_000_000) sample *= 2
                            val image = checkNotNull(BitmapFactory.decodeFile(source.path, BitmapFactory.Options().apply { inSampleSize = sample })) { "image" }
                            try {
                                imagePixels += image.width.toLong() * image.height
                                check(imagePixels <= 12_000_000) { "too_large" }
                                val target = File(folder, "image-${UUID.randomUUID()}.png")
                                target.outputStream().use { check(image.compress(Bitmap.CompressFormat.PNG,100,it)) }
                                ConversationShareBlock(id, image = Uri.fromFile(target).toString())
                            } finally { image.recycle() }
                        }
                    } else {
                        val text = if (block.contentRef != null) fullText(block, message.id) else block.text.orEmpty()
                        textBytes += text.toByteArray(Charsets.UTF_8).size
                        check(textBytes <= 2_000_000) { "too_large" }
                        ConversationShareBlock(id, text, !row.isUser && block.type in setOf("text", "markdown", "notice", "error"))
                    }
                }
            })
        }
    }
}

/** All WebViews load only the private snapshot directory. No live chat renderer is modified. */
internal fun conversationShareWebView(context: Context, folder: File, onToggle: ((String) -> Unit)? = null, onLoaded: ((WebView) -> Unit)? = null): WebView = WebView(context).apply {
    settings.javaScriptEnabled = true
    settings.allowFileAccess = true
    settings.allowContentAccess = false
    settings.blockNetworkLoads = true
    settings.setSupportZoom(false)
    settings.textZoom = 100
    isVerticalScrollBarEnabled = false
    setBackgroundColor(android.graphics.Color.TRANSPARENT)
    webViewClient = object : WebViewClient() {
        override fun onPageFinished(view: WebView, url: String) { onLoaded?.invoke(view) }
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (request.isForMainFrame && uri.scheme == "lobster-share" && uri.host == "toggle") onToggle?.invoke(uri.lastPathSegment.orEmpty())
            return true
        }
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val uri = request.url
            val allowed = uri.scheme == "file" && runCatching {
                File(uri.path.orEmpty()).canonicalPath.startsWith(folder.canonicalPath + File.separator)
            }.getOrDefault(false)
            return if (allowed || uri.scheme == "data") null else WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(byteArrayOf()))
        }
    }
}

internal suspend fun WebView.shareEvaluate(script: String): String = withContext(Dispatchers.Main.immediate) {
    withTimeout(5000) { suspendCancellableCoroutine { continuation ->
        evaluateJavascript(script) { if (continuation.isActive) continuation.resume(it ?: "null") }
    } }
}

internal class ConversationShareRenderer(private val context: Context, private val host: FrameLayout) {
    suspend fun render(folder: File, html: String, progress: (Int) -> Unit = {}): File = withContext(Dispatchers.Main.immediate) {
        val wasKeepingScreenOn = host.keepScreenOn
        host.keepScreenOn = true
        val web = conversationShareWebView(context, folder)
        // 2 physical pixels per CSS pixel, independent of display density or font settings.
        web.setInitialScale(200)
        host.addView(web, FrameLayout.LayoutParams(1080,1200))
        web.measure(View.MeasureSpec.makeMeasureSpec(1080, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY))
        web.layout(0,0,1080,1200)
        var bitmap: Bitmap? = null
        val output = File(folder, "conversation.png")
        try {
            val document = withContext(Dispatchers.IO) { File(folder, "export.html").apply { writeText(html) } }
            web.loadUrl(Uri.fromFile(document).toString())
            progress(1)
            val state = withTimeout(45000) {
                var result: JSONObject
                while (true) {
                    ensureActive()
                    val value = web.shareEvaluate("window.conversationShare ? JSON.stringify(conversationShare.state()) : null")
                    result = decodeState(value) ?: JSONObject()
                    check(result.isNull("error")) { result.optString("error") }
                    if (result.optBoolean("ready")) break
                    delay(80)
                }
                result
            }
            val geometry = ConversationShareGeometry(state.getInt("height"))
            check(web.shareEvaluate("window.innerWidth") == "540") { "layout" }
            val revision = state.getInt("revision")
            progress(2)
            val target = Bitmap.createBitmap(geometry.pixelWidth, geometry.pixelHeight, Bitmap.Config.ARGB_8888)
            bitmap = target
            val canvas = Canvas(target)
            canvas.drawColor(android.graphics.Color.WHITE)
            for (strip in geometry.strips) {
                ensureActive()
                check(host.isAttachedToWindow && host.windowVisibility == View.VISIBLE) { "inactive" }
                web.shareEvaluate("window.sharePositionDone=null;conversationShare.position(${strip.first}).then(v=>{window.sharePositionDone=v}).catch(()=>{window.sharePositionDone={error:true}});null")
                val positioned = withTimeout(5000) {
                    var result: JSONObject?
                    do { delay(16); result = decodeState(web.shareEvaluate("JSON.stringify(window.sharePositionDone)")) } while (result == null)
                    result
                }
                check(!positioned.optBoolean("error") && positioned.getInt("revision") == revision && positioned.getInt("height") == geometry.height) { "changed" }
                var attempts = 0
                while (true) {
                    awaitFrame(web, strip.first, revision, geometry.height)
                    ensureActive()
                    check(host.isAttachedToWindow && host.windowVisibility == View.VISIBLE) { "inactive" }
                    canvas.save()
                    canvas.clipRect(0, strip.first * geometry.scale, geometry.pixelWidth, (strip.last+1) * geometry.scale)
                    canvas.translate(0f, strip.first * geometry.scale.toFloat())
                    canvas.scale(geometry.scale / 2f, geometry.scale / 2f)
                    web.draw(canvas)
                    canvas.restore()
                    // Only the first strip has guaranteed content. The last may be entirely padding.
                    if (strip.first != 0 || headerPainted(target, geometry.scale)) break
                    check(++attempts < 3) { "rendering" }
                    target.eraseColor(android.graphics.Color.WHITE)
                    web.invalidate()
                    delay(50)
                }
            }
            withContext(Dispatchers.IO) {
                StorageFileMaintenance.protect(output)
                output.outputStream().use { check(target.compress(Bitmap.CompressFormat.PNG,100,it)) }
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(output.path, bounds)
                check(bounds.outWidth == geometry.pixelWidth && bounds.outHeight == geometry.pixelHeight) { "image" }
            }
            output
        } catch (error: OutOfMemoryError) {
            output.delete(); throw IllegalStateException("too_large", error)
        } catch (error: Throwable) {
            output.delete(); throw error
        } finally {
            bitmap?.recycle(); host.removeView(web); web.stopLoading(); web.destroy(); host.keepScreenOn = wasKeepingScreenOn
        }
    }
    private suspend fun awaitFrame(web: WebView, top: Int, revision: Int, height: Int) {
        withTimeout(5000) {
            suspendCancellableCoroutine<Unit> { continuation ->
                web.postVisualStateCallback(top.toLong(), object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) {
                        if (continuation.isActive) continuation.resume(Unit)
                    }
                })
            }
        }
        val current = checkNotNull(decodeState(web.shareEvaluate("JSON.stringify(conversationShare.state())")))
        check(current.optBoolean("ready") && current.getInt("revision") == revision &&
            current.getInt("height") == height) { "changed" }
    }

    private fun headerPainted(bitmap: Bitmap, scale: Int): Boolean {
        val width = 240 * scale
        val height = minOf(bitmap.height, 80 * scale)
        val pixels = IntArray(width * height)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        return hasShareHeader(pixels)
    }

    private fun decodeState(value: String): JSONObject? {
        if (value == "null" || value == "\"null\"") return null
        return runCatching { JSONObject(org.json.JSONTokener(value).nextValue() as String) }.getOrNull()
    }
}
