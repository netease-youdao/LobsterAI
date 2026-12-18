package com.youdao.lobsterai

import android.net.Uri
import android.widget.FrameLayout
import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.border
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.*
import org.json.JSONArray
import java.io.File

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConversationShareScreen(request: ConversationShareRequest,
    hydrate: suspend (List<ConversationShareRow>, File) -> List<ConversationShareMessage>,
    validate: (List<ConversationShareRow>) -> Boolean, onDismiss: () -> Unit, entry: String = "conversation",
    loadPreview: suspend (RemoteContentBlock, String, File) -> String? = { _, _, _ -> null }) {
    val context = LocalContext.current
    val dark = isLobsterInDarkTheme()
    val pageColor = if (dark) LobsterColors.DarkSurface else Color.White
    val fontScale = LocalDensity.current.fontScale
    val scope = rememberCoroutineScope()
    var selected by remember(request) { mutableStateOf(request.initial) }
    val latestSelected = rememberUpdatedState(selected)
    var folder by remember { mutableStateOf<File?>(null) }
    var document by remember { mutableStateOf<File?>(null) }
    var selector by remember { mutableStateOf<WebView?>(null) }
    var loadedSelector by remember { mutableStateOf<WebView?>(null) }
    var host by remember { mutableStateOf<FrameLayout?>(null) }
    var output by remember { mutableStateOf<File?>(null) }
    var stage by remember { mutableIntStateOf(-1) }
    var error by remember { mutableStateOf<String?>(null) }
    var job by remember { mutableStateOf<Job?>(null) }
    var generation by remember { mutableIntStateOf(0) }
    fun back() {
        if (stage >= 0) {
            generation++
            job?.cancel(); job = null
            stage = -1; error = null
        } else if (output != null) { output = null; error = null }
        else onDismiss()
    }
    fun fail(throwable: Throwable) {
        error = when (throwable.message) {
            "too_large" -> shareText("内容较长，请返回减少选择后重试。", "This selection is too large. Go back, select fewer messages, and try again.")
            "changed" -> shareText("消息内容已更新，请返回后重新选择", "Messages changed. Return and select again.")
            "timeout" -> shareText("准备图片超时，请返回后重试。", "Preparing the image timed out. Go back and try again.")
            "image" -> shareText("图片加载失败，请返回后重试。", "Could not load an image. Go back and try again.")
            else -> shareText("图片生成失败，请返回后重试。", "Could not generate the image. Go back and try again.")
        }
    }
    LaunchedEffect(request, dark, fontScale) {
        try {
            val prepared = withContext(Dispatchers.IO) {
                val directory = ConversationShareFiles.prepare(context)
                val html = ConversationShareDocument.html(request.session.title,request.rows.map(ConversationShareSelection::preview),directory.name,
                    request.rows,selected,dark,fontScale)
                directory to File(directory,"selection.html").apply { writeText(html) }
            }
            folder=prepared.first;document=prepared.second
        } catch (cancel: CancellationException) { throw cancel } catch (e: Exception) { fail(e) }
    }
    LaunchedEffect(loadedSelector, document) {
        val web = loadedSelector ?: return@LaunchedEffect
        val directory = folder ?: return@LaunchedEffect
        if (web.url != document?.let { Uri.fromFile(it).toString() }) return@LaunchedEffect
        val previews = mutableMapOf<String, String?>()
        for (row in request.rows) for (message in row.messages) {
            ConversationShareSelection.blocks(message).forEachIndexed { index, block ->
                if (block.type == "attachment" && block.mimeType?.startsWith("image/") == true &&
                    block.availability == "ready" && !block.assetId.isNullOrBlank()) {
                    val key = "${block.assetId}:${block.version}"
                    try {
                        val image = if (previews.containsKey(key)) previews[key] else
                            loadPreview(block, message.id, directory).also { previews[key] = it }
                        ensureActive()
                        if (image != null) {
                            val args = JSONArray(listOf("${message.id}:${block.blockId ?: index}", image))
                            web.shareEvaluate("window.updateAttachmentPreview && updateAttachmentPreview(...$args);null")
                        }
                    } catch (cancel: CancellationException) { throw cancel }
                      catch (_: Exception) { previews[key] = null } // Filename remains; generation validates the full asset.
                }
            }
        }
    }
    LaunchedEffect(selected,selector) { selector?.shareEvaluate("window.updateSelection && updateSelection(${JSONArray(selected.toList())});null") }
    DisposableEffect(Unit) { onDispose { job?.cancel() } }
    LobsterFullScreenDialog(onDismissRequest = ::back, revealBehind = true, backgroundColor = pageColor) {
        val exporting = stage >= 0 || output != null
        @Composable fun SharePage(exportPage: Boolean, modifier: Modifier = Modifier) {
            Surface(modifier.fillMaxSize(),color=pageColor) {
                Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    Row(Modifier.widthIn(max=720.dp).fillMaxWidth().align(Alignment.CenterHorizontally)
                        .heightIn(min=56.dp).padding(horizontal=8.dp), verticalAlignment=Alignment.CenterVertically) {
                        Box(Modifier.width(if(exportPage) 60.dp else 106.dp)) {
                            if (!exportPage) {
                                val eligible = request.rows.filter { it.eligible }.map { it.id }.toSet()
                                val allSelected = eligible.isNotEmpty() && selected == eligible
                                Row(Modifier.fillMaxWidth().heightIn(min=48.dp)
                                    .toggleable(value=allSelected, enabled=eligible.isNotEmpty(), role=Role.Checkbox,
                                        onValueChange={ selected=if(allSelected) emptySet() else eligible }),
                                    verticalAlignment=Alignment.CenterVertically) {
                                    Box(Modifier.width(46.dp), contentAlignment=Alignment.Center) {
                                        ShareSelectionCheckbox(allSelected)
                                    }
                                    Text(shareText("全选","Select all"),color=MaterialTheme.colorScheme.onSurface,
                                        style=LobsterTypography.Body,maxLines=1,overflow=TextOverflow.Ellipsis)
                                }
                            } else IconButton(onClick=::back) { LobsterBackIcon() }
                        }
                        Text(if (exportPage && stage>=0) shareText("生成分享图","Generate image") else if(exportPage && output!=null) shareText("分享预览","Share preview") else shareText("已选 ${selected.size} 条","${selected.size} selected"),
                            Modifier.weight(1f).semantics { heading() },style=LobsterTypography.NavigationTitle,
                            textAlign=androidx.compose.ui.text.style.TextAlign.Center,maxLines=1,overflow=TextOverflow.Ellipsis)
                        Box(Modifier.width(if(exportPage) 60.dp else 106.dp),contentAlignment=Alignment.CenterEnd) {
                            if(!exportPage) TextButton(onClick=onDismiss) {
                                Text(shareText("取消","Cancel"),color=MaterialTheme.colorScheme.onSurface,style=LobsterTypography.Body)
                            }
                        }
                    }
                    HorizontalDivider(thickness=0.5.dp,color=if(dark) LobsterColors.DarkNavigationBorder else LobsterColors.NavigationBorder)
                    Box(Modifier.fillMaxWidth().weight(1f)) {
                        when {
                            exportPage && stage>=0 -> SharePreparation(stage,error)
                            exportPage && output!=null -> key(output) { AndroidView(factory={ ConversationShareImageView(it,output!!) },modifier=Modifier.fillMaxSize()) }
                            !exportPage && document!=null -> key(document) {
                                AndroidView(factory={ conversationShareWebView(it,folder!!, onToggle = { id ->
                                    if(request.rows.any { row -> row.id==id && row.eligible }) selected=if(id in selected) selected-id else selected+id
                                }, onLoaded = { web -> loadedSelector=web;web.evaluateJavascript("window.updateSelection && updateSelection(${JSONArray(latestSelected.value.toList())});null", null) }).also { selector=it;it.loadUrl(Uri.fromFile(document).toString()) } },
                                    onRelease={ it.stopLoading();it.destroy();if(selector===it)selector=null;if(loadedSelector===it)loadedSelector=null },modifier=Modifier.fillMaxSize().background(pageColor))
                            }
                            else -> Box(Modifier.fillMaxSize().background(pageColor),contentAlignment=Alignment.Center) { CircularProgressIndicator() }
                        }
                    }
                    if(stage<0) error?.let { Text(it,Modifier.padding(horizontal=20.dp,vertical=8.dp).semantics { liveRegion=LiveRegionMode.Polite },color=MaterialTheme.colorScheme.error,style=LobsterTypography.SecondaryBody) }
                    HorizontalDivider(thickness=0.5.dp,color=if(dark) LobsterColors.DarkNavigationBorder else LobsterColors.NavigationBorder)
                    Button(onClick={
                        if(stage>=0) { back() }
                        else if(output!=null) { AppAnalytics.record(RLogAction.CONVERSATION, "operation" to "open_share_sheet", "page" to "conversation_share", "entry" to entry); runCatching { ConversationShareFiles.share(context,output!!) }.onFailure(::fail) }
                        else {
                            error=null
                            val rows=request.rows.filter { it.id in selected }
                            val analytics=AppAnalytics.begin(RLogAction.CONVERSATION, "operation" to "generate_share_image", "page" to "conversation_share", "entry" to entry)
                            val token=++generation
                            stage=0
                            job=scope.launch {
                                var exportFolder: File?=null
                                try {
                                    check(validate(rows)) { "changed" }
                                    exportFolder=withContext(Dispatchers.IO) { ConversationShareFiles.prepare(context) }
                                    val messages=hydrate(rows,exportFolder)
                                    check(validate(rows)) { "changed" }
                                    val html=withContext(Dispatchers.Default) { ConversationShareDocument.html(request.session.title,messages,exportFolder.name) }
                                    val result=ConversationShareRenderer(context,checkNotNull(host)).render(exportFolder,html) { if(generation==token) stage=it }
                                    check(validate(rows)) { "changed" }
                                    if(generation!=token) throw CancellationException()
                                    output=result
                                    analytics.success()
                                } catch(timeout: TimeoutCancellationException) {
                                    analytics.record("end", "failed")
                                    if(generation==token) fail(IllegalStateException("timeout",timeout))
                                } catch(cancel: CancellationException) { analytics.record("end", "cancelled"); throw cancel }
                                  catch(e: Exception) { analytics.record("end", "failed"); if(generation==token) fail(e) }
                                finally {
                                    if(output?.parentFile!=exportFolder) withContext(NonCancellable+Dispatchers.IO) { exportFolder?.deleteRecursively() }
                                    // Keep a failed export on its last stage until the user goes back.
                                    if(generation==token) {
                                        if(error==null) stage=-1
                                        job=null
                                    }
                                }
                            }
                        }
                    },enabled=stage>=0 || output!=null || (selected.isNotEmpty() && document!=null),
                        shape=RoundedCornerShape(14.dp),
                        colors=ButtonDefaults.buttonColors(containerColor=if(dark) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface,contentColor=if(dark) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText),
                        modifier=Modifier.widthIn(max=720.dp).fillMaxWidth().align(Alignment.CenterHorizontally).padding(horizontal=22.dp,vertical=16.dp).heightIn(min=52.dp)) {
                        if(!exportPage || stage<0) { LobsterIcon(if(exportPage && output!=null) LobsterIconName.Share else LobsterIconName.Photo,22.dp,tint=if(dark) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText);Spacer(Modifier.width(8.dp)) }
                        Text(if(exportPage && stage>=0) shareText("取消生成","Cancel") else if(exportPage && output!=null) shareText("分享","Share") else shareText("生成分享图","Generate image"),style=LobsterTypography.ButtonLabel)
                    }
                }
            }
        }
        SwipeBackLayer(onBack = ::back, enabled = !exporting) {
            Box(Modifier.fillMaxSize()) {
                // Attach the render host before generation starts and keep it covered.
                AndroidView(factory={ FrameLayout(it).also { host=it } },modifier=Modifier.fillMaxSize())
                SharePage(false, if (exporting) Modifier.clearAndSetSemantics { } else Modifier)
                if (exporting) {
                    // This stationary surface blocks touches to the revealed selection.
                    Surface(Modifier.fillMaxSize(), color=Color.Transparent) { }
                    SwipeBackLayer(onBack=::back) { SharePage(true) }
                }
            }
        }
    }
}

@Composable
private fun ShareSelectionCheckbox(selected: Boolean) {
    val dark=isLobsterInDarkTheme()
    val accent=if(dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
    val outline=if(dark) LobsterColors.DarkSupportingIcon else LobsterColors.SupportingIcon
    Box(Modifier.size(24.dp).background(if(selected) accent else Color.Transparent,CircleShape)
        .border(1.dp,if(selected) accent else outline,CircleShape),contentAlignment=Alignment.Center) {
        if(selected) LobsterIcon(LobsterIconName.Check,17.dp,tint=if(dark) Color(0xFF1C1C1E) else Color.White)
    }
}

@Composable
private fun SharePreparation(stage: Int, error: String?) {
    val dark=isLobsterInDarkTheme()
    val secondary=if(dark) LobsterColors.DarkProcessText else LobsterColors.ProcessText
    val border=if(dark) LobsterColors.DarkNavigationBorder else LobsterColors.NavigationBorder
    val success=if(dark) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess
    val failure=if(dark) LobsterColors.DarkShareError else LobsterColors.ShareError
    val supporting=if(dark) LobsterColors.DarkSupportingIcon else LobsterColors.SupportingIcon
    val selectedSurface=if(dark) LobsterColors.DarkPickerSelectedSurface else LobsterColors.PickerSelectedSurface
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val viewportHeight=maxHeight
        val opticalInset=minOf(64.dp,viewportHeight*0.1f)
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min=viewportHeight),
            verticalArrangement=Arrangement.Center,horizontalAlignment=Alignment.CenterHorizontally) {
            Column(Modifier.widthIn(max=540.dp).fillMaxWidth().padding(horizontal=22.dp,vertical=32.dp).padding(bottom=opticalInset)) {
                Text(shareText("正在生成长图","Generating image"),style=LobsterTypography.PageTitle)
                Spacer(Modifier.height(12.dp))
                Text(shareText("内容较长时，请稍等片刻。","Longer conversations may take a moment."),style=LobsterTypography.SecondaryBody,color=secondary)
                Spacer(Modifier.height(24.dp))
                Surface(shape=RoundedCornerShape(18.dp),color=if(dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface,
                    border=androidx.compose.foundation.BorderStroke(1.dp,border)) {
                    Column(Modifier.fillMaxWidth().padding(horizontal=18.dp,vertical=10.dp)) {
                        listOf(shareText("准备内容","Prepare content"),shareText("正在排版","Prepare layout"),shareText("生成长图","Create image")).forEachIndexed { index,label ->
                            Row(Modifier.fillMaxWidth().padding(vertical=17.dp),verticalAlignment=Alignment.CenterVertically) {
                                Box(Modifier.size(24.dp).background(if(index<stage) success.copy(alpha=0.1f) else selectedSurface,CircleShape),contentAlignment=Alignment.Center) {
                                    when {
                                        index<stage -> LobsterIcon(LobsterIconName.Check,15.dp,tint=success)
                                        index==stage && error!=null -> LobsterIcon(LobsterIconName.AlertCircle,20.dp,tint=failure)
                                        index==stage -> CircularProgressIndicator(Modifier.size(16.dp),strokeWidth=2.dp,color=secondary)
                                        else -> Box(Modifier.size(24.dp).border(1.dp,supporting,CircleShape))
                                    }
                                }
                                Spacer(Modifier.width(12.dp))
                                Text(label,Modifier.weight(1f),style=LobsterTypography.SecondaryBody)
                                Spacer(Modifier.width(8.dp))
                                Text(when {
                                    index<stage -> shareText("已完成","Done")
                                    index==stage && error!=null -> shareText("未完成","Incomplete")
                                    index==stage -> shareText("进行中","In progress")
                                    else -> shareText("等待中","Waiting")
                                },style=LobsterTypography.Caption,color=secondary)
                            }
                            if(index<2) HorizontalDivider(thickness=0.5.dp,color=border)
                        }
                    }
                }
                if(error!=null) Text(error,Modifier.padding(top=16.dp).semantics { liveRegion=LiveRegionMode.Polite },
                    style=LobsterTypography.SecondaryBody,color=failure)
            }
        }
    }
}
