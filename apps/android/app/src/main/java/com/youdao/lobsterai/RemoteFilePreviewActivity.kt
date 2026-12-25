package com.youdao.lobsterai

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color as AndroidColor
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.util.Log
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.text.style.TextAlign
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import android.widget.Toast
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicBoolean

/** The same local file preview route is used by message cards and artifact list items. */
internal enum class RemoteFilePreviewKind {
    PDF, IMAGE, MARKDOWN, TEXT, HTML, MEDIA, OFFICE, CSV, EXTERNAL;

    companion object {
        private val officeMimeTypes = setOf(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        )

        fun resolve(name: String, mimeType: String, previewKind: String? = null): RemoteFilePreviewKind {
            if (previewKind == CLOUD_DOWNLOAD_ONLY) return EXTERNAL
            val extension = name.substringAfterLast('.', "").lowercase()
            val mime = mimeType.substringBefore(';').trim().lowercase()
            val csv = extension == "csv" || mime == "text/csv" || mime == "application/csv"
            if (previewKind in setOf("text", "code") && (mime.startsWith("text/") ||
                mime in setOf("application/json", "application/yaml", "application/xml", "application/javascript"))) {
                return if (csv) CSV else TEXT
            }
            return when {
                extension == "pdf" || mime == "application/pdf" -> PDF
                extension in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "avif") ||
                    mime.startsWith("image/") -> IMAGE
                extension in setOf("html", "htm") || mime == "text/html" -> HTML
                name.lowercase() in setOf("readme", "changelog", "contributing") || extension in setOf("md", "mdx", "markdown") || mime == "text/markdown" -> MARKDOWN
                csv -> CSV
                deliverableKind(name) in setOf("文本", "代码") || extension in setOf("txt", "json", "xml", "log", "yaml", "yml", "ini") ||
                    mime == "text/plain" || mime in setOf("application/json", "application/xml") -> TEXT
                extension in setOf("mp3", "m4a", "aac", "wav", "ogg", "opus", "mp4", "m4v", "mov", "webm", "3gp") ||
                    mime.startsWith("audio/") || mime.startsWith("video/") -> MEDIA
                extension in setOf("docx", "xlsx", "pptx") || mime in officeMimeTypes -> OFFICE
                else -> EXTERNAL
            }
        }
    }
}

internal class RemoteFilePreviewActivity : AdaptiveOrientationActivity() {
    private var activePdfDocument: PdfDocument? = null

    override fun onDestroy() {
        activePdfDocument?.close()
        activePdfDocument = null
        super.onDestroy()
    }

    @Suppress("DEPRECATION")
    private val original by lazy { intent.getSerializableExtra("original_artifact") as? OriginalArtifactRef }
    private val copyOnly get() = intent.getBooleanExtra("copy_only", false)
    private val previewKind get() = intent.getStringExtra("preview_kind")
    private val exportMime get() = original?.mime ?: intent.getStringExtra(EXTRA_MIME) ?: "application/octet-stream"
    private val exportName get() = original?.name ?: intent.getStringExtra(EXTRA_NAME).orEmpty().let {
        if (copyOnly) previewExportName(it, previewCopyLabel()) else it
    }
    private var preparingOriginal by mutableStateOf(false)

    private fun withExportUri(fallback: Uri, operation: String? = null, action: (Uri) -> Unit) {
        val analytics = operation?.let { AppAnalytics.begin(RLogAction.FILE, "operation" to it, "resource_source" to "preview") }
        val ref = original ?: run {
            analytics?.success()
            return action(fallback)
        }
        if (preparingOriginal) {
            analytics?.record("end", "blocked", "reason_code" to "busy")
            return
        }
        preparingOriginal = true
        lifecycleScope.launch {
            try {
                val file = withContext(Dispatchers.IO) { RemoteDevicesClient(applicationContext).loadOriginal(ref) }
                val uri = androidx.core.content.FileProvider.getUriForFile(this@RemoteFilePreviewActivity,
                    "${BuildConfig.APPLICATION_ID}.fileprovider", file.file, file.exportName)
                analytics?.success()
                action(uri)
            } catch (cancel: kotlinx.coroutines.CancellationException) {
                analytics?.failure(cancel)
                throw cancel
            } catch (e: Exception) {
                analytics?.failure(e)
                Toast.makeText(this@RemoteFilePreviewActivity, wording("原文件下载失败，请重试", "Unable to download the original. Try again."), Toast.LENGTH_SHORT).show()
            } finally {
                preparingOriginal = false
            }
        }
    }

    private var pendingSave: Uri? = null
    private val saveDocument = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val source = pendingSave
        pendingSave = null
        val destination = result.data?.data
        if (result.resultCode != RESULT_OK && source != null) saveResult(false, "cancelled")
        if (result.resultCode == RESULT_OK && (source == null || destination == null)) saveResult(false, "failed")
        if (result.resultCode == RESULT_OK && source != null && destination != null) {
            val ref = original
            if (ref == null || (AppConfiguration.environment.name == ref.environment && AccountStore(this).read()?.ownerId == ref.owner)) {
                copyPreview(source, destination)
            } else {
                saveResult(false, "failed")
                Toast.makeText(this, wording("登录状态已变化，请重新操作", "Account changed. Please try again."), Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("pending_save_uri", pendingSave?.toString())
    }

    private fun saveToFiles(uri: Uri) = withExportUri(uri, "prepare_save") { source ->
        val picker = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = exportMime
            putExtra(Intent.EXTRA_TITLE, exportName)
        }
        pendingSave = source
        try {
            saveDocument.launch(picker)
        } catch (_: android.content.ActivityNotFoundException) {
            pendingSave = null
            saveResult(false, "failed")
            Toast.makeText(this, wording("无法打开文件选择器", "No file picker available"), Toast.LENGTH_SHORT).show()
        }
    }

    private class PdfDocument(val renderer: PdfRenderer, val pageCount: Int) {
        private val closed = AtomicBoolean(false)

        fun close() {
            synchronized(renderer) {
                if (closed.compareAndSet(false, true)) renderer.close()
            }
        }

        fun render(index: Int): Bitmap = synchronized(renderer) {
            check(!closed.get()) { "PDF preview closed" }
            renderer.openPage(index).use { page ->
                val scale = minOf(1440f / page.width, 4096f / page.height)
                val width = (page.width * scale).toInt().coerceAtLeast(1)
                val height = (page.height * scale).toInt().coerceAtLeast(1)
                Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also {
                    it.eraseColor(AndroidColor.WHITE)
                    page.render(it, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                }
            }
        }
    }

    companion object {
        private const val EXTRA_NAME = "file_name"
        private const val EXTRA_MIME = "mime_type"

        fun intent(context: Context, uri: Uri, name: String, mimeType: String, website: WebsiteEntry? = null,
            previewKind: String? = null, copyOnly: Boolean = false, original: OriginalArtifactRef? = null, sizeBytes: Long? = null): Intent =
            Intent(context, RemoteFilePreviewActivity::class.java).apply {
                data = uri
                sizeBytes?.let { putExtra("size_bytes", it) }
                putExtra("preview_kind", previewKind)
                putExtra("copy_only", copyOnly)
                putExtra("original_artifact", original)
                website?.let {
                    putExtra("website_entry", it.name)
                    putExtra("website_size", it.size)
                    putExtra("website_sha256", it.sha256)
                }
                putExtra(EXTRA_NAME, name)
                putExtra(EXTRA_MIME, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        pendingSave = savedInstanceState?.getString("pending_save_uri")?.let(Uri::parse)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(
                AndroidColor.TRANSPARENT,
                AndroidColor.TRANSPARENT,
            ),
            navigationBarStyle = SystemBarStyle.auto(
                AndroidColor.TRANSPARENT,
                if (Build.VERSION.SDK_INT < 26) AndroidColor.DKGRAY else AndroidColor.TRANSPARENT,
            ),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        AppLanguageStore.create(this)
        val uri = intent.data ?: run { finish(); return }
        val name = intent.getStringExtra(EXTRA_NAME)?.takeIf(String::isNotBlank) ?: wording("文件", "File")
        val mime = intent.getStringExtra(EXTRA_MIME)?.takeIf(String::isNotBlank) ?: "application/octet-stream"
        val website = intent.getStringExtra("website_entry")?.let {
            WebsiteEntry(it, intent.getLongExtra("website_size", 0), intent.getStringExtra("website_sha256").orEmpty())
        }
        val appearance = AppAppearanceStore.create(this)
        setContent { LobsterTheme(appearance = appearance) { PreviewPage(uri, name, mime, website) } }
    }

    private fun finishAfterSwipe() {
        if (Build.VERSION.SDK_INT >= 34) {
            overrideActivityTransition(OVERRIDE_TRANSITION_CLOSE, 0, 0)
        }
        finish()
        if (Build.VERSION.SDK_INT < 34) {
            @Suppress("DEPRECATION")
            overridePendingTransition(0, 0)
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun PreviewPage(uri: Uri, name: String, mime: String, website: WebsiteEntry?) {
        val declaredKind = RemoteFilePreviewKind.resolve(name, mime, previewKind)
        val checkVideoTracks = website == null && previewKind != CLOUD_DOWNLOAD_ONLY &&
            (declaredKind == RemoteFilePreviewKind.TEXT || declaredKind == RemoteFilePreviewKind.EXTERNAL) &&
            DownloadedVideo.candidate(name) != null
        val resolved = produceState<RemoteFilePreviewKind?>(if (checkVideoTracks) null else declaredKind, uri, name, mime) {
            if (checkVideoTracks) value = withContext(Dispatchers.IO) {
                if (DownloadedVideo.verify(this@RemoteFilePreviewActivity, uri, name) != null) RemoteFilePreviewKind.MEDIA else declaredKind
            }
        }
        val kind = resolved.value
        val isAudio = kind == RemoteFilePreviewKind.MEDIA && (mime.startsWith("audio/") ||
            name.substringAfterLast('.', "").lowercase() in setOf("mp3", "m4a", "aac", "wav", "ogg", "opus"))
        val isVideo = kind == RemoteFilePreviewKind.MEDIA && !isAudio
        var canRenderMarkdown by remember(uri, kind) { mutableStateOf(false) }
        var source by androidx.compose.runtime.saveable.rememberSaveable(uri) { mutableStateOf(false) }
        var officeFailed by remember(uri) { mutableStateOf(false) }
        var officeWarning by remember(uri) { mutableStateOf(false) }
        val isCsv = kind == RemoteFilePreviewKind.CSV
        val canSwitchSource = canRenderMarkdown || (isCsv && !officeFailed)
        val isHtml = website != null || kind == RemoteFilePreviewKind.HTML
        val loaded by produceState<Result<WebsitePreview>?>(null, uri, website) {
            if (website == null) return@produceState
            var opened: WebsitePreview? = null
            try {
                value = withContext(Dispatchers.IO) { runCatching {
                    checkNotNull(contentResolver.openInputStream(uri)).use { WebsitePreview.read(it, website, cacheDir) }
                        .also { opened = it }
                } }
                awaitDispose { }
            } finally { opened?.close() }
        }
        SwipeBackLayer(onBack = ::finishAfterSwipe) { requestBack ->
            NavigationGlassScaffold(
                containerColor = when {
                    isHtml -> MaterialTheme.colorScheme.background
                    isLobsterInDarkTheme() -> LobsterColors.DarkSurface
                    else -> androidx.compose.ui.graphics.Color.White
                },
                glassEnabled = !isHtml && !isVideo,
                topBar = {
                    Column {
                        Box(Modifier.fillMaxWidth().statusBarsPadding().height(54.dp).padding(horizontal = 8.dp)) {
                            val secondary = canSwitchSource || kind == RemoteFilePreviewKind.IMAGE
                            ArtifactTitle(website?.name ?: name, Modifier.align(Alignment.Center).fillMaxWidth()
                                .padding(horizontal = if (secondary) 96.dp else 64.dp), 15.5f, centered = true)
                            IconButton(onClick = requestBack, modifier = Modifier.align(Alignment.CenterStart).size(44.dp)) {
                                LobsterBackIcon()
                            }
                            Row(Modifier.align(Alignment.CenterEnd), verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (canSwitchSource) {
                                    Box(Modifier.height(44.dp).clickable(role = androidx.compose.ui.semantics.Role.Button) { source = !source },
                                        contentAlignment = Alignment.Center) {
                                        Box(Modifier.height(30.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                                            .border(.5.dp, drawerPalette().separator, CircleShape).padding(horizontal = 10.dp),
                                            contentAlignment = Alignment.Center) {
                                            val label = when {
                                                isCsv && source -> wording("表格", "Table")
                                                isCsv -> wording("原文", "Text")
                                                source -> wording("排版", "Rendered")
                                                else -> wording("源码", "Source")
                                            }
                                            Text(label,
                                                style = LobsterTypography.Caption.copy(fontWeight = FontWeight.Medium), color = titleTextColor())
                                        }
                                    }
                                }
                                if (kind == RemoteFilePreviewKind.IMAGE) IconButton(onClick = {
                                    if (Build.VERSION.SDK_INT >= 29) withExportUri(uri, "prepare_save") { saveImage(it, exportName, exportMime) } else saveToFiles(uri)
                                }, modifier = Modifier.size(40.dp)) {
                                    LobsterIcon(LobsterIconName.Download, 17.dp, contentDescription = wording("保存到相册", "Save to photos"))
                                }
                                FileActions(uri, warning = officeWarning && !officeFailed && !source,
                                    website = website != null, ready = website == null || loaded?.isSuccess == true)
                            }
                        }
                        if (copyOnly) Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            LobsterIcon(LobsterIconName.Copy, 14.dp)
                            Text(previewCopyLabel(), style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (preparingOriginal) androidx.compose.material3.LinearProgressIndicator(Modifier.fillMaxWidth())
                        if (isHtml) HorizontalDivider(thickness = 0.5.dp, color = drawerPalette().separator)
                    }
                },
            ) { padding ->
                val scrollBehind = kind == RemoteFilePreviewKind.PDF || kind == RemoteFilePreviewKind.TEXT || kind == RemoteFilePreviewKind.MARKDOWN
                androidx.compose.runtime.CompositionLocalProvider(LocalNavigationContentTop provides
                    if (scrollBehind) padding.calculateTopPadding() else 0.dp) {
                Box(Modifier.fillMaxSize().padding(top = if (scrollBehind) 0.dp else padding.calculateTopPadding(),
                    bottom = padding.calculateBottomPadding())) {
                    if (website != null) {
                        val page = loaded?.getOrNull()
                        if (page != null) AndroidView(factory = { page.webView(it) }, onRelease = { it.destroy() }, modifier = Modifier.fillMaxSize())
                        else if (loaded == null) LoadingPreview() else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text(wording("网页资源包校验失败", "Unable to verify the website package"), style = LobsterTypography.Body)
                        }
                    } else when (kind) {
                        null -> LoadingPreview()
                        RemoteFilePreviewKind.PDF -> PdfPreview(uri, mime)
                        RemoteFilePreviewKind.OFFICE, RemoteFilePreviewKind.CSV -> when {
                            isCsv && (source || officeFailed) -> TextPreview(uri, name, mime, RemoteFilePreviewKind.TEXT, true) {}
                            officeFailed -> PreviewError(uri, mime)
                            else -> OfficeFilePreview(officeViewerUri(uri, isCsv), onWarning = { officeWarning = true }) { officeFailed = true }
                        }
                        RemoteFilePreviewKind.IMAGE -> ImagePreview(uri, mime)
                        RemoteFilePreviewKind.MARKDOWN, RemoteFilePreviewKind.TEXT, RemoteFilePreviewKind.HTML -> TextPreview(uri, name, mime, kind, source) { canRenderMarkdown = it }
                        RemoteFilePreviewKind.MEDIA -> MediaPreview(uri, mime, isAudio)
                        RemoteFilePreviewKind.EXTERNAL -> PreviewError(uri, mime)
                    }
                }
            }
            }
        }
    }

    @Composable
    private fun PdfPreview(uri: Uri, mime: String) {
        var failed by remember(uri) { mutableStateOf(false) }
        val document by produceState<PdfDocument?>(initialValue = null, uri) {
            val loaded = withContext(Dispatchers.IO) {
                runCatching {
                    val descriptor = checkNotNull(contentResolver.openFileDescriptor(uri, "r"))
                    val renderer = try { PdfRenderer(descriptor) }
                        catch (error: Throwable) { descriptor.close(); throw error }
                    try { PdfDocument(renderer, renderer.pageCount) }
                        catch (error: Throwable) { renderer.close(); throw error }
                }.onFailure { Log.e("LobsterPreview", "Unable to open PDF", it) }.getOrNull()
            }
            if (loaded == null) failed = true
            else {
                activePdfDocument?.close()
                activePdfDocument = loaded
                value = loaded
            }
        }
        val current = document
        if (current == null) {
            if (failed) PreviewError(uri, mime) else LoadingPreview()
            return
        }
        LazyColumn(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceVariant),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(top = LocalNavigationContentTop.current)) {
            items(current.pageCount) { index ->
                var pageFailed by remember(current, index) { mutableStateOf(false) }
                val bitmap by produceState<Bitmap?>(initialValue = null, current, index) {
                    value = withContext(Dispatchers.IO) {
                        runCatching {
                            current.render(index)
                        }.onFailure {
                            Log.e("LobsterPreview", "Unable to render PDF page $index", it)
                            pageFailed = true
                        }.getOrNull()
                    }
                }
                if (pageFailed) Text(wording("当前页无法显示", "Unable to display this page"), Modifier.fillMaxWidth().padding(24.dp), style = LobsterTypography.Body)
                else if (bitmap == null) LoadingPreview(Modifier.fillMaxWidth().height(300.dp))
                else Image(checkNotNull(bitmap).asImageBitmap(), null,
                    Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth)
            }
        }
    }

    @Composable
    private fun ImagePreview(uri: Uri, mime: String) {
        var failed by remember(uri) { mutableStateOf(false) }
        val bitmap by produceState<Bitmap?>(initialValue = null, uri) {
            value = withContext(Dispatchers.IO) {
                runCatching {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                    val sample = RemoteImageDecodePolicy.sampleSize(bounds.outWidth, bounds.outHeight)
                    val options = BitmapFactory.Options().apply { inSampleSize = sample }
                    checkNotNull(contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) })
                }.onFailure {
                    Log.w("LobsterPreview", "Image decode failed type=${it.javaClass.simpleName}")
                }.getOrNull()
            }
            failed = value == null
        }
        when {
            bitmap != null -> RemoteZoomableImage(checkNotNull(bitmap), wording("图片预览", "Image preview"), Modifier.fillMaxSize())
            failed -> PreviewError(uri, mime)
            else -> LoadingPreview()
        }
    }

    @Composable
    private fun TextPreview(uri: Uri, name: String, mime: String, kind: RemoteFilePreviewKind, showSource: Boolean,
                            onRenderAvailability: (Boolean) -> Unit) {
        var index by androidx.compose.runtime.saveable.rememberSaveable(uri, kind) { mutableStateOf(0) }
        var page by remember(uri, kind) { mutableStateOf<TextPreviewPage?>(null) }
        var failed by remember(uri, kind) { mutableStateOf(false) }
        LaunchedEffect(uri, kind, index) {
            val result = withContext(Dispatchers.IO) { runCatching {
                val descriptor = checkNotNull(contentResolver.openFileDescriptor(uri, "r"))
                ParcelFileDescriptor.AutoCloseInputStream(descriptor).use {
                    TextPreviewPage.read(it.channel, index, kind)
                }
            } }
            page = result.getOrNull()
            onRenderAvailability(page?.renderMarkdown == true)
            failed = result.isFailure
        }
        val current = page
        when {
            failed -> PreviewError(uri, mime)
            current == null -> LoadingPreview()
            current.count > 1 -> PagedText(current) { index = it }
            current.renderMarkdown && !showSource -> RemoteMarkdownText(
                current.text, Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationContentInset().padding(horizontal = 20.dp, vertical = 16.dp))
            kind == RemoteFilePreviewKind.HTML -> AndroidView(factory = { context ->
                val entry = Uri.parse("https://preview.invalid/index.html")
                val html = current.text
                WebView(context).apply {
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.blockNetworkLoads = true
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                            request.url.buildUpon().fragment(null).build() != entry

                        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                            if (!request.isForMainFrame || request.url.buildUpon().fragment(null).build() != entry) {
                                return WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", emptyMap(), null)
                            }
                            // An opaque origin can run inline controls without sharing storage or loading remote code.
                            val headers = mapOf("Content-Security-Policy" to
                                "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; " +
                                "style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; " +
                                "form-action 'none'; base-uri 'none'")
                            return WebResourceResponse("text/html", "UTF-8", 200, "OK", headers, html.byteInputStream())
                        }
                    }
                    loadUrl(entry.toString())
                }
            }, onRelease = { it.destroy() }, modifier = Modifier.fillMaxSize())
            kind == RemoteFilePreviewKind.MARKDOWN || kind == RemoteFilePreviewKind.TEXT && (previewKind in setOf("text", "code") || deliverableKind(name) in setOf("代码", "文档", "文本")) ->
                ArtifactCodeReader(RemoteMarkdownCodeBlocks.Part.Code(when {
                    kind == RemoteFilePreviewKind.MARKDOWN -> "markdown"
                    previewKind == "text" && deliverableKind(name) !in setOf("代码", "文本") -> "text"
                    else -> name.substringAfterLast('.', "")
                }, current.text),
                    Modifier.fillMaxSize().navigationContentInset())
            else -> Text(current.text, Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationContentInset()
                .padding(16.dp), fontFamily = FontFamily.Monospace, fontSize = 13.sp, style = LobsterContentTypography.bodyLarge)
        }
    }

    @Composable
    private fun PagedText(page: TextPreviewPage, onPage: (Int) -> Unit) {
        Column(Modifier.fillMaxSize()) {
            key(page.index) {
                Box(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).navigationContentInset().padding(16.dp)) {
                    SelectionContainer {
                        Text(page.text, fontFamily = FontFamily.Monospace, fontSize = 13.sp, style = LobsterContentTypography.bodyLarge)
                    }
                }
            }
            HorizontalDivider(color = drawerPalette().separator)
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(enabled = page.index > 0, onClick = { onPage(page.index - 1) }) {
                    LobsterIcon(LobsterIconName.ChevronLeft, 18.dp, contentDescription = wording("上一段", "Previous section"))
                }
                val position = "${page.index + 1} / ${page.count}"
                Text(wording("纯文本 · $position", "Plain text · $position"), modifier = Modifier.weight(1f),
                    textAlign = TextAlign.Center, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                IconButton(enabled = page.index + 1 < page.count, onClick = { onPage(page.index + 1) }) {
                    LobsterIcon(LobsterIconName.ChevronRight, 18.dp, contentDescription = wording("下一段", "Next section"))
                }
            }
        }
    }

    @Composable
    private fun MediaPreview(uri: Uri, mime: String, isAudio: Boolean) {
        var failed by remember(uri) { mutableStateOf(false) }
        when {
            failed && isAudio -> PreviewError(uri, mime)
            failed -> CompatibleVideoPreview(uri, mime)
            isAudio -> AudioAttachmentPreview(uri) { failed = true }
            else -> AndroidView(
                factory = { VideoAttachmentPlayer(it, uri) { failed = true } },
                modifier = Modifier.fillMaxSize(),
                onRelease = { it.release() },
            )
        }
    }

    @Composable
    private fun CompatibleVideoPreview(uri: Uri, mime: String) {
        var rejected by remember(uri) { mutableStateOf(false) }
        val compatible by produceState<Uri?>(null, uri) {
            var temp: java.io.File? = null
            try {
                value = withContext(Dispatchers.IO) {
                    val file = java.io.File.createTempFile("hlg-preview-", ".mp4", cacheDir).also { temp = it }
                    if (writeHlgVideoPreview(this@RemoteFilePreviewActivity, uri, file)) Uri.fromFile(file) else null
                }
                rejected = value == null
                awaitDispose { }
            } catch (cancel: kotlinx.coroutines.CancellationException) {
                throw cancel
            } catch (e: Exception) {
                Log.w("LobsterPreview", "Compatible video preview failed", e)
                rejected = true
            } finally { temp?.delete() }
        }
        val playable = compatible
        when {
            rejected -> PreviewError(uri, mime, video = true)
            playable == null -> LoadingPreview()
            else -> AndroidView(factory = { VideoAttachmentPlayer(it, playable) { rejected = true } },
                onRelease = { it.release() }, modifier = Modifier.fillMaxSize())
        }
    }

    @Composable
    private fun LoadingPreview(modifier: Modifier = Modifier.fillMaxSize()) {
        Box(modifier, contentAlignment = Alignment.Center) { LobsterActivityIndicator() }
    }

    @Composable
    private fun FileActions(uri: Uri, warning: Boolean, website: Boolean, ready: Boolean) {
        fun shareFile() = withExportUri(uri, "prepare_share") { share(it, exportMime) }
        var expanded by remember(uri) { mutableStateOf(false) }
        Box {
            IconButton(onClick = { if (website) shareFile() else expanded = true },
                enabled = ready && !preparingOriginal, modifier = Modifier.size(44.dp)) {
                LobsterIcon(LobsterIconName.Share, 18.dp, contentDescription = wording("分享", "Share"))
            }
            LobsterActionMenu(expanded, { expanded = false }) {
                LobsterActionMenuItem(wording("分享文件", "Share file"), LobsterIconName.Share) {
                    expanded = false
                    shareFile()
                }
                LobsterActionMenuItem(wording("保存到“文件”", "Save to Files"), LobsterIconName.FolderFilled) {
                    expanded = false
                    saveToFiles(uri)
                }
                LobsterActionMenuItem(wording("用其他 App 打开", "Open in another app"), LobsterIconName.ShareForward) {
                    expanded = false
                    withExportUri(uri) { openExternally(it, exportMime) }
                }
                if (warning) {
                    LobsterActionMenuDivider()
                    Text(L10n.source("部分内容或格式可能与原文件不同。"),
                        modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                        style = LobsterTypography.SecondaryBody, color = drawerPalette().secondary)
                }
            }
        }
    }

    @Composable
    private fun PreviewError(uri: Uri, mime: String, video: Boolean = previewKind == "video") {
        val name = intent.getStringExtra(EXTRA_NAME).orEmpty()
        val size = intent.getLongExtra("size_bytes", 0).takeIf { it > 0 }
        val kind = L10n.source(deliverableKind(name, original?.mime ?: mime))
        val subtitle = listOfNotNull(kind, size?.let { RemoteArtifactPresentation.fileSize(it, L10n.languageTag.startsWith("en")) }).joinToString(" · ")
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
            ArtifactFileIcon(name, compact = false, mimeType = exportMime, large = true)
            Spacer(Modifier.height(18.dp))
            Text(name, style = LobsterTypography.SectionTitle, color = titleTextColor(),
                textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(6.dp))
            Text(subtitle, style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(18.dp))
            Text(if (video) wording("此设备暂不支持该视频编码。", "This device cannot play this video codec.")
                else wording("你可以将此文件保存到“文件”或使用其他 App 打开。", "You can save this file or open it in another app."),
                style = LobsterTypography.SecondaryBody, textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(24.dp))
            val button = Modifier.widthIn(max = 260.dp).fillMaxWidth().heightIn(min = 48.dp)
            Button(onClick = { saveToFiles(uri) }, enabled = !preparingOriginal, modifier = button,
                shape = CircleShape, colors = primaryActionButtonColors()) {
                LobsterIcon(LobsterIconName.FolderFilled, 16.dp, tint = LocalContentColor.current)
                Spacer(Modifier.width(8.dp))
                Text(wording("保存到“文件”", "Save to Files"), style = LobsterTypography.ButtonLabel)
            }
            Spacer(Modifier.height(10.dp))
            OutlinedButton(onClick = { withExportUri(uri) { openExternally(it, exportMime) } }, enabled = !preparingOriginal,
                modifier = button, shape = CircleShape, border = androidx.compose.foundation.BorderStroke(.75.dp, drawerPalette().separator),
                colors = ButtonDefaults.outlinedButtonColors(containerColor = MaterialTheme.colorScheme.surfaceVariant, contentColor = titleTextColor())) {
                LobsterIcon(LobsterIconName.Share, 16.dp, tint = LocalContentColor.current)
                Spacer(Modifier.width(8.dp))
                Text(wording("用其他 App 打开", "Open in another app"), style = LobsterTypography.ButtonLabel)
            }
        }
    }

    private fun wording(chinese: String, english: String): String =
        if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) english else chinese

    private fun saveResult(photo: Boolean, outcome: String) = AppAnalytics.record(RLogAction.FILE,
        "operation" to if (photo) "save_to_photos" else "save_to_files", "resource_source" to "preview", "outcome" to outcome)

    private fun copyPreview(uri: Uri, destination: Uri, publishPhoto: Boolean = false) {
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    requireNotNull(contentResolver.openInputStream(uri)).use { input ->
                        requireNotNull(contentResolver.openOutputStream(destination, "wt")).use { output -> input.copyTo(output) }
                    }
                    if (publishPhoto) check(contentResolver.update(destination, android.content.ContentValues().apply {
                        put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0)
                    }, null, null) == 1)
                }.onFailure { if (publishPhoto) contentResolver.delete(destination, null, null) }
            }
            saveResult(publishPhoto, if (result.isSuccess) "saved" else "failed")
            Toast.makeText(this@RemoteFilePreviewActivity, if (result.isSuccess) wording("已保存", "Saved") else wording("保存失败", "Save failed"), Toast.LENGTH_SHORT).show()
        }
    }

    @androidx.annotation.RequiresApi(29)
    private fun saveImage(uri: Uri, name: String, mime: String) {
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
            put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/LobsterAI")
            put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val dest = runCatching { contentResolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) }.getOrNull()
        if (dest != null) copyPreview(uri, dest, true)
        else {
            saveResult(true, "failed")
            Toast.makeText(this, wording("保存失败", "Save failed"), Toast.LENGTH_SHORT).show()
        }
    }

    private fun share(uri: Uri, mime: String) {
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newUri(contentResolver, "file", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "open_share_sheet", "resource_source" to "preview")
        runCatching { startActivity(fileShareChooser(this, send, wording("分享文件", "Share file"), exportName)) }
            .onSuccess { analytics.record("end", "presented") }.onFailure(analytics::failure)
    }

    private fun openExternally(uri: Uri, mime: String) {
        val view = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        runCatching { startActivity(view) }.onFailure {
            Toast.makeText(this, wording("没有可打开此文件的应用", "No app can open this file"), Toast.LENGTH_SHORT).show()
        }
    }
}
