package com.youdao.lobsterai

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.provider.MediaStore
import android.view.View
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import io.noties.markwon.Markwon
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

internal fun MarkdownTableData.toMarkdownString(): String {
    if (rows.isEmpty()) return ""
    val colCount = rows.maxOf { it.size }
    fun escapeCell(raw: String): String =
        raw.replace(Regex("\\s+"), " ").trim().replace("|", "\\|")
    fun formatRow(row: List<MarkdownTableCell>): String =
        (0 until colCount).joinToString(" | ", prefix = "| ", postfix = " |") { idx ->
            escapeCell(row.getOrNull(idx)?.text?.toString().orEmpty())
        }
    val separator = (0 until colCount).joinToString(" | ", prefix = "| ", postfix = " |") { "---" }
    return buildList {
        add(formatRow(rows.first()))
        add(separator)
        for (i in 1 until rows.size) add(formatRow(rows[i]))
    }.joinToString("\n")
}

internal fun MarkdownTableData.toCsvString(): String =
    rows.joinToString("\r\n") { row ->
        row.joinToString(",") { cell ->
            val text = cell.text.toString().replace(Regex("\\s+"), " ").trim()
            if (text.any { it == '"' || it == ',' || it == '\r' || it == '\n' }) {
                "\"${text.replace("\"", "\"\"")}\""
            } else {
                text
            }
        }
    }

internal object RemoteTableExportHelper {
    fun fileName(): String {
        val stamp = SimpleDateFormat("yyyyMMdd", Locale.US).format(Date())
        return "Sheet_$stamp.csv"
    }

    fun csvBytes(csv: String): ByteArray = ("\uFEFF$csv").toByteArray(Charsets.UTF_8)

    fun formatByteSize(bytes: Int): String {
        if (bytes < 1024) return "${bytes}B"
        val kb = bytes / 1024.0
        if (kb < 1024) return String.format(Locale.US, "%.1fKB", kb)
        return String.format(Locale.US, "%.1fMB", kb / 1024.0)
    }

    fun copyMarkdown(context: Context, hapticView: View, data: MarkdownTableData) {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(L10n.source("表格"), data.toMarkdownString()))
        LobsterHaptics.play(hapticView, LobsterHaptics.Event.Copied)
    }

    suspend fun shareCsv(context: Context, fileName: String, bytes: ByteArray) {
        val uri = withContext(Dispatchers.IO) {
            runCatching {
                val dir = File(context.cacheDir, "remote-downloads").apply { mkdirs() }
                val file = File(dir, fileName)
                file.writeBytes(bytes)
                FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
            }.getOrNull()
        } ?: return
        runCatching {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/csv"
                putExtra(Intent.EXTRA_STREAM, uri)
                clipData = ClipData.newRawUri(fileName, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = fileShareChooser(context, send, L10n.source("下载表格"), fileName).apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(chooser)
        }
    }

    fun renderTableBitmap(
        context: Context,
        data: MarkdownTableData,
        renderer: Markwon,
        textSizePx: Float,
        textColor: Int,
        linkColor: Int,
        dark: Boolean,
    ): Bitmap? = runCatching {
        val density = context.resources.displayMetrics.density
        val maxMeasureWidth = (1200 * density).toInt()
        val tableView = NativeMarkdownTable(context, drawOuterBorder = false).apply {
            update(data, renderer, textSizePx, textColor, linkColor, dark)
        }
        val grid = tableView.getChildAt(0) ?: return null
        val minWidth = (320 * density).toInt()
        tableView.measure(
            View.MeasureSpec.makeMeasureSpec(maxMeasureWidth, View.MeasureSpec.AT_MOST),
            View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED),
        )
        val gridWidth = grid.measuredWidth.coerceIn(minWidth, maxMeasureWidth)
        val gridHeight = grid.measuredHeight.coerceAtLeast(1)
        tableView.measure(
            View.MeasureSpec.makeMeasureSpec(gridWidth, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(gridHeight, View.MeasureSpec.EXACTLY),
        )
        tableView.layout(0, 0, gridWidth, gridHeight)

        val pad = (20 * density).toInt()
        val radius = 14 * density
        val bmpWidth = (gridWidth + pad * 2).coerceAtMost(4096)
        val bmpHeight = (gridHeight + pad * 2).coerceAtMost(8192)
        val bitmap = Bitmap.createBitmap(bmpWidth, bmpHeight, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(AndroidColor.parseColor(if (dark) "#202126" else "#F7F7F8"))

        val cardRect = RectF(pad.toFloat(), pad.toFloat(), (bmpWidth - pad).toFloat(), (bmpHeight - pad).toFloat())
        val cardPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = AndroidColor.parseColor(if (dark) "#13161E" else "#FFFFFF")
            style = Paint.Style.FILL
        }
        canvas.drawRoundRect(cardRect, radius, radius, cardPaint)

        val save = canvas.save()
        val clipPath = android.graphics.Path().apply { addRoundRect(cardRect, radius, radius, android.graphics.Path.Direction.CW) }
        canvas.clipPath(clipPath)
        canvas.translate(pad.toFloat(), pad.toFloat())
        grid.draw(canvas)
        canvas.restoreToCount(save)

        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = if (dark) 0x17FFFFFF else AndroidColor.parseColor("#E6E8EE")
            style = Paint.Style.STROKE
            strokeWidth = density
        }
        canvas.drawRoundRect(cardRect, radius, radius, borderPaint)
        bitmap
    }.getOrNull()

    suspend fun saveBitmapToGallery(context: Context, bitmap: Bitmap): Boolean = withContext(Dispatchers.IO) {
        runCatching {
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, "Sheet_${System.currentTimeMillis()}.png")
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/LobsterAI")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val uri = checkNotNull(context.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
                try {
                    context.contentResolver.openOutputStream(uri)!!.use { out ->
                        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, out))
                    }
                    check(context.contentResolver.update(uri, ContentValues().apply {
                        put(MediaStore.Images.Media.IS_PENDING, 0)
                    }, null, null) == 1)
                } catch (e: Exception) {
                    context.contentResolver.delete(uri, null, null)
                    throw e
                }
                true
            } else {
                false
            }
        }.getOrDefault(false)
    }
}

@Composable
internal fun RemoteTableExportSheetOverlay(
    data: MarkdownTableData,
    cellsRenderer: Markwon,
    textSizePx: Float,
    textColor: Int,
    linkColor: Int,
    dark: Boolean,
    isLandscape: Boolean,
    onDismiss: () -> Unit,
    onFeedback: (String) -> Unit,
) {
    val context = LocalContext.current
    val hapticView = LocalView.current
    val scope = rememberCoroutineScope()
    val fileName = remember(data.sourceKey) { RemoteTableExportHelper.fileName() }
    val csvBytes = remember(data.sourceKey) { RemoteTableExportHelper.csvBytes(data.toCsvString()) }
    var savingImage by remember { mutableStateOf(false) }

    val saveCsvLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { uri ->
        if (uri != null) {
            scope.launch {
                val ok = withContext(Dispatchers.IO) {
                    runCatching {
                        context.contentResolver.openOutputStream(uri)?.use { it.write(csvBytes) } ?: error("stream")
                    }.isSuccess
                }
                onFeedback(L10n.source(if (ok) "保存成功" else "保存失败，请重试"))
                onDismiss()
            }
        }
    }

    val saveImageFallbackLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/png")) { uri ->
        if (uri != null) {
            val bitmap = RemoteTableExportHelper.renderTableBitmap(
                context, data, cellsRenderer, textSizePx, textColor, linkColor, dark,
            )
            scope.launch {
                val ok = bitmap != null && withContext(Dispatchers.IO) {
                    runCatching {
                        context.contentResolver.openOutputStream(uri)?.use { out ->
                            bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
                        } == true
                    }.getOrDefault(false)
                }
                bitmap?.recycle()
                onFeedback(L10n.source(if (ok) "已保存到相册" else "保存图片失败，请重试"))
                onDismiss()
            }
        }
    }

    val overlayColor = if (dark) Color.Black.copy(alpha = 0.64f) else Color.Black.copy(alpha = 0.44f)
    val sheetBg = if (dark) LobsterColors.DarkModalSurface else LobsterColors.ModalSurface
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val tableGreen = if (dark) LobsterColors.DarkFileTable else LobsterColors.FileTable
    val titleColor = if (dark) LobsterColors.DarkTitleText else LobsterColors.TitleText
    val secondaryColor = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val iconCircleBg = if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
    val primaryColor = MaterialTheme.colorScheme.onSurface

    Box(
        Modifier
            .fillMaxSize()
            .background(overlayColor)
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                onClick = onDismiss,
            ).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Surface(
            modifier = Modifier
                .then(if (isLandscape) Modifier.widthIn(max = 440.dp).fillMaxWidth(0.75f) else Modifier.fillMaxWidth())
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = {},
                ),
            shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
            color = sheetBg,
            border = BorderStroke(0.5.dp, border),
        ) {
            Column(
                Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .verticalScroll(rememberScrollState())
                    .padding(bottom = 18.dp),
            ) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(start = 20.dp, end = 12.dp, top = 16.dp, bottom = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(tableGreen.copy(alpha = 0.14f)),
                        contentAlignment = Alignment.Center,
                    ) {
                        LobsterIcon(LobsterIconName.Table, 22.dp, tint = tableGreen)
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            fileName,
                            color = titleColor,
                            style = LobsterTypography.CardTitle,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            "CSV  ${RemoteTableExportHelper.formatByteSize(csvBytes.size)}",
                            color = secondaryColor,
                            style = LobsterTypography.Caption,
                        )
                    }
                    LobsterSheetCloseButton(description = L10n.source("关闭"), onClick = onDismiss)
                }
                HorizontalDivider(Modifier.padding(horizontal = 20.dp), thickness = 0.5.dp, color = border)
                Row(
                    Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 24.dp, vertical = 18.dp),
                    horizontalArrangement = Arrangement.spacedBy(if (isLandscape) 28.dp else 24.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    TableExportActionItem(
                        title = L10n.source("本地保存"),
                        circleBg = iconCircleBg,
                        textColor = primaryColor,
                        onClick = { saveCsvLauncher.launch(fileName) },
                    ) {
                        LobsterIcon(LobsterIconName.Download, 22.dp, tint = primaryColor)
                    }
                    TableExportActionItem(
                        title = L10n.source("转存图片"),
                        circleBg = iconCircleBg,
                        textColor = primaryColor,
                        onClick = {
                            if (savingImage) return@TableExportActionItem
                            if (Build.VERSION.SDK_INT < 29) {
                                saveImageFallbackLauncher.launch("Sheet_${System.currentTimeMillis()}.png")
                                return@TableExportActionItem
                            }
                            savingImage = true
                            val bitmap = RemoteTableExportHelper.renderTableBitmap(
                                context, data, cellsRenderer, textSizePx, textColor, linkColor, dark,
                            )
                            scope.launch {
                                val ok = try {
                                    bitmap != null && RemoteTableExportHelper.saveBitmapToGallery(context, bitmap)
                                } finally {
                                    bitmap?.recycle()
                                }
                                savingImage = false
                                if (ok) LobsterHaptics.play(hapticView, LobsterHaptics.Event.Copied)
                                onFeedback(L10n.source(if (ok) "已保存到相册" else "保存图片失败，请重试"))
                                onDismiss()
                            }
                        },
                    ) {
                        LobsterIcon(LobsterIconName.Photo, 22.dp, tint = primaryColor)
                    }
                    TableExportActionItem(
                        title = L10n.source("其他"),
                        circleBg = iconCircleBg,
                        textColor = primaryColor,
                        onClick = {
                            scope.launch {
                                RemoteTableExportHelper.shareCsv(context, fileName, csvBytes)
                                onDismiss()
                            }
                        },
                    ) {
                        Row(horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
                            repeat(3) {
                                Box(Modifier.size(3.5.dp).background(primaryColor, CircleShape))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TableExportActionItem(
    title: String,
    circleBg: Color,
    textColor: Color,
    onClick: () -> Unit,
    icon: @Composable () -> Unit,
) {
    Column(
        modifier = Modifier
            .widthIn(min = 56.dp)
            .clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(
            Modifier
                .size(52.dp)
                .clip(CircleShape)
                .background(circleBg),
            contentAlignment = Alignment.Center,
        ) {
            icon()
        }
        Text(
            title,
            color = textColor,
            style = LobsterTypography.Caption,
            textAlign = TextAlign.Center,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
internal fun RemoteTableFullscreenReader(
    data: MarkdownTableData,
    cellsRenderer: Markwon,
    textSizePx: Float,
    textColor: Int,
    linkColor: Int,
    dark: Boolean,
    onClose: () -> Unit,
) {
    val conversationLinks = LocalConversationLinkHandler.current
    val context = LocalContext.current
    val hapticView = LocalView.current
    var copied by remember { mutableStateOf(false) }
    var copyRevision by remember { mutableIntStateOf(0) }
    var showExportSheet by remember { mutableStateOf(false) }
    var stageToast by remember { mutableStateOf<String?>(null) }
    var toastRevision by remember { mutableIntStateOf(0) }

    LaunchedEffect(copyRevision) {
        if (copyRevision > 0) {
            copied = true
            delay(1800)
            copied = false
        }
    }
    LaunchedEffect(toastRevision) {
        if (toastRevision > 0) {
            delay(2000)
            stageToast = null
        }
    }

    val surfaceBg = if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
    val cardBg = if (dark) Color(0xFF13161E) else Color(0xFFFFFFFF)
    val cardBorder = if (dark) Color.White.copy(alpha = 0.09f) else Color(0xFFE6E8EE)
    val titleColor = if (dark) LobsterColors.DarkTitleText else LobsterColors.TitleText
    val iconTint = MaterialTheme.colorScheme.onSurface

    LobsterFullScreenDialog(
        onDismissRequest = { if (showExportSheet) showExportSheet = false else onClose() },
        revealBehind = true,
    ) {
        androidx.activity.compose.BackHandler(enabled = showExportSheet) { showExportSheet = false }
        SwipeBackLayer(onBack = onClose, enabled = !showExportSheet) { requestBack ->
            BoxWithConstraints(
                Modifier
                    .fillMaxSize()
                    .background(surfaceBg)
                    .safeDrawingPadding(),
                contentAlignment = Alignment.Center,
            ) {
                val isPortrait = maxHeight > maxWidth
                val stageWidth = if (isPortrait) maxHeight else maxWidth
                val stageHeight = if (isPortrait) maxWidth else maxHeight

                Box(
                    Modifier
                        .requiredSize(stageWidth, stageHeight)
                        .graphicsLayer(rotationZ = if (isPortrait) 90f else 0f)
                        .background(surfaceBg),
                ) {
                    Column(
                        Modifier
                            .fillMaxSize()
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                    ) {
                        Box(Modifier.fillMaxWidth().height(44.dp)) {
                            IconButton(
                                onClick = requestBack,
                                modifier = Modifier.size(44.dp).align(Alignment.CenterStart).offset(x = (-6).dp),
                            ) {
                                LobsterBackIcon()
                            }
                            Text(
                                L10n.source("表格"),
                                modifier = Modifier.align(Alignment.Center),
                                color = titleColor,
                                style = LobsterTypography.NavigationTitle,
                            )
                            Row(
                                Modifier.align(Alignment.CenterEnd),
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                IconButton(
                                    onClick = {
                                        RemoteTableExportHelper.copyMarkdown(context, hapticView, data)
                                        copyRevision++
                                    },
                                    modifier = Modifier.size(38.dp),
                                ) {
                                    LobsterIcon(
                                        if (copied) LobsterIconName.Check else LobsterIconName.Copy,
                                        20.dp,
                                        tint = iconTint,
                                        contentDescription = L10n.source(if (copied) "已复制" else "复制表格"),
                                    )
                                }
                                IconButton(
                                    onClick = { showExportSheet = true },
                                    modifier = Modifier.size(38.dp),
                                ) {
                                    LobsterIcon(
                                        LobsterIconName.Download,
                                        20.dp,
                                        tint = iconTint,
                                        contentDescription = L10n.source("下载表格"),
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.height(10.dp))
                        Surface(
                            modifier = Modifier.fillMaxWidth().weight(1f),
                            shape = RoundedCornerShape(16.dp),
                            color = cardBg,
                            border = BorderStroke(1.dp, cardBorder),
                        ) {
                            var nativeTable by remember { mutableStateOf<NativeMarkdownTable?>(null) }
                            val dragState = rememberDraggableState { delta ->
                                nativeTable?.scrollBy((-delta).roundToInt(), 0)
                            }
                            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                                AndroidView(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clipToBounds()
                                        .draggable(
                                            state = dragState,
                                            orientation = Orientation.Horizontal,
                                            onDragStopped = { velocity -> nativeTable?.fling((-velocity).roundToInt()) },
                                        ),
                                    factory = { ctx ->
                                        NativeMarkdownTable(ctx, drawOuterBorder = false).also { nativeTable = it }
                                    },
                                    update = {
                                        it.conversationLinkHandler = conversationLinks
                                        it.update(data, cellsRenderer, textSizePx, textColor, linkColor, dark, readerMode = true)
                                    },
                                )
                            }
                        }
                    }

                    if (showExportSheet) {
                        RemoteTableExportSheetOverlay(
                            data = data,
                            cellsRenderer = cellsRenderer,
                            textSizePx = textSizePx,
                            textColor = textColor,
                            linkColor = linkColor,
                            dark = dark,
                            isLandscape = true,
                            onDismiss = { showExportSheet = false },
                            onFeedback = { msg ->
                                stageToast = msg
                                toastRevision++
                            },
                        )
                    }

                    stageToast?.let { msg ->
                        LobsterToastCard(
                            message = msg,
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .padding(horizontal = 32.dp)
                                .padding(bottom = 24.dp),
                        )
                    }
                }
            }
        }
    }
}
