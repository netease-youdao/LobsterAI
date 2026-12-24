package com.youdao.lobsterai

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.Layout
import android.text.Spanned
import android.text.TextPaint
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.HorizontalScrollView
import android.widget.TableLayout
import android.widget.TableRow
import android.widget.TextView
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.shape.RoundedCornerShape
import kotlin.math.roundToInt
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.Markwon
import kotlinx.coroutines.delay
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.node.Node

private fun Node.children(): List<Node> = buildList {
    var child = firstChild
    while (child != null) { add(child); child = child.next }
}
internal data class MarkdownTableCell(val text: Spanned, val alignment: TableCell.Alignment?)
internal data class MarkdownTableData(val rows: List<List<MarkdownTableCell>>, val sourceKey: String)

@Composable
internal fun RemoteMarkdownTableParts(
    source: String, parts: List<RemoteMarkdownTables.Part>, modifier: Modifier,
    tone: RemoteMarkdownTone, streaming: Boolean,
) {
    val conversationLinks = LocalConversationLinkHandler.current
    val context = LocalContext.current
    val dark = isLobsterInDarkTheme()
    val process = tone == RemoteMarkdownTone.Process
    val textColor = (if (process) processTextColor() else conversationTextColor()).toArgb()
    val linkColor = MaterialTheme.colorScheme.primary.toArgb()
    val baseSize = (if (process) LobsterConversationTypography.Process else LobsterConversationTypography.Body).fontSize
    val baseSizePx = with(LocalDensity.current) { baseSize.toPx() }
    val textSize = baseSizePx * 0.875f
    val readable = LocalRemoteReadableFileNames.current
    val files = LocalConversationFileNames.current
    val parser = remember(context, textSize, tone, linkColor, dark, files, readable) { remoteMarkdownRenderer(context, textSize, tone, linkColor, dark, files = files, readable = readable) }
    val cellsRenderer = remember(context, textSize, tone, linkColor, dark, files, readable) { remoteMarkdownRenderer(context, textSize, tone, linkColor, dark, tables = false, files = files, readable = readable) }
    // Parse the full document so reference links, emphasis, escapes and formulas retain their context.
    val tables = remember(source, parser, cellsRenderer) {
        runCatching {
            // Normalization must not turn a table candidate into extra blocks (e.g. display math).
            // Keep the original renderer in that case so no content can be discarded.
            parts.filterIsInstance<RemoteMarkdownTables.Part.Table>().forEach { candidate ->
                val nodes = parser.parse(RemoteMarkdown.normalize(candidate.source)).children()
                require(nodes.size == 1 && nodes.single() is TableBlock)
            }
            val document = RemoteMarkdownQuotedStrong.parse(RemoteMarkdown.normalize(source), parser::parse)
            document.children().filterIsInstance<TableBlock>().map { table ->
                val rows = table.children().flatMap { section ->
                    section.children().map { it.children().filterIsInstance<TableCell>() }
                }
                require(rows.isNotEmpty() && rows.first().isNotEmpty() && rows.sumOf { it.size } <= 500)
                require(rows.all { it.size == rows.first().size })
                rows.map { row -> row.map { cell -> MarkdownTableCell(cellsRenderer.render(cell), cell.alignment) } }
            }
        }.getOrNull()
    }
    if (tables == null || tables.size != parts.count { it is RemoteMarkdownTables.Part.Table }) {
        RemoteMarkdownNativeLeaf(source, modifier, tone, streaming)
        return
    }
    Column(modifier.fillMaxWidth()) {
        var tableIndex = 0
        parts.forEach { part ->
            when (part) {
                is RemoteMarkdownTables.Part.Markdown -> if (part.source.isNotBlank()) RemoteMarkdownNativeLeaf(part.source, tone = tone, isStreaming = streaming)
                is RemoteMarkdownTables.Part.Table -> {
                    val data = MarkdownTableData(tables[tableIndex++], part.source)
                    val margin = with(LocalDensity.current) { baseSize.toDp() * 0.85f }
                    val hapticView = LocalView.current
                    var nativeTable by remember { mutableStateOf<NativeMarkdownTable?>(null) }
                    var canScrollLeft by remember { mutableStateOf(false) }
                    var canScrollRight by remember { mutableStateOf(false) }
                    var copied by remember { mutableStateOf(false) }
                    var copyRevision by remember { mutableIntStateOf(0) }
                    var showExportSheet by remember { mutableStateOf(false) }
                    var showFullscreen by remember { mutableStateOf(false) }
                    LaunchedEffect(copyRevision) {
                        if (copyRevision > 0) {
                            copied = true
                            delay(1800)
                            copied = false
                        }
                    }
                    val cardSurface = if (dark) Color(0xFF13161E) else Color(0xFFFFFFFF)
                    val headerSurface = if (dark) Color(0xFF1A1E29) else Color(0xFFF5F6F9)
                    val borderColor = if (dark) Color.White.copy(alpha = 0.09f) else Color(0xFFE6E8EE)
                    val toolbarInk = if (dark) Color(0xFF9EA4B8) else Color(0xFF626570)
                    val toolbarIconSize = with(LocalDensity.current) { baseSize.toDp().coerceIn(14.dp, 19.dp) }
                    val dragState = rememberDraggableState { delta ->
                        nativeTable?.scrollBy((-delta).roundToInt(), 0)
                    }
                    Surface(
                        modifier = Modifier.fillMaxWidth().padding(vertical = margin),
                        shape = RoundedCornerShape(12.dp),
                        color = cardSurface,
                        border = BorderStroke(1.dp, borderColor),
                    ) {
                        Column(Modifier.fillMaxWidth()) {
                            Row(
                                Modifier
                                    .fillMaxWidth()
                                    .background(headerSurface)
                                    .padding(start = 14.dp, end = 5.dp, top = 2.dp, bottom = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Text(
                                    L10n.source("表格"),
                                    color = toolbarInk,
                                    style = LobsterTypography.Emphasis.copy(
                                        fontSize = baseSize * 0.8125f,
                                        lineHeight = baseSize * 0.8125f * 1.2f,
                                    ),
                                )
                                CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(2.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        IconButton(
                                            onClick = {
                                                RemoteTableExportHelper.copyMarkdown(context, hapticView, data)
                                                copyRevision++
                                            },
                                            modifier = Modifier.size(34.dp),
                                        ) {
                                            Icon(
                                                painter = painterResource((if (copied) LobsterIconName.Check else LobsterIconName.Copy).drawable),
                                                contentDescription = L10n.source(if (copied) "已复制" else "复制表格"),
                                                modifier = Modifier.size(toolbarIconSize),
                                                tint = toolbarInk,
                                            )
                                        }
                                        IconButton(
                                            onClick = { showExportSheet = true },
                                            modifier = Modifier.size(34.dp),
                                        ) {
                                            Icon(
                                                painter = painterResource(LobsterIconName.Download.drawable),
                                                contentDescription = L10n.source("下载表格"),
                                                modifier = Modifier.size(toolbarIconSize),
                                                tint = toolbarInk,
                                            )
                                        }
                                        IconButton(
                                            onClick = { showFullscreen = true },
                                            modifier = Modifier.size(34.dp),
                                        ) {
                                            Icon(
                                                painter = painterResource(LobsterIconName.TableExpand.drawable),
                                                contentDescription = L10n.source("全屏阅读"),
                                                modifier = Modifier.size(toolbarIconSize),
                                                tint = toolbarInk,
                                            )
                                        }
                                    }
                                }
                            }
                            HorizontalDivider(thickness = 1.dp, color = borderColor)
                            Box(Modifier.fillMaxWidth()) {
                                // Arbitrate direction in Compose, alongside the drawer and LazyColumn.
                                // Reserving the entire native touch stream also blocks vertical history scrolling.
                                // AndroidView does not clip native child drawing to its Compose bounds.
                                AndroidView(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clipToBounds()
                                        .draggable(
                                            state = dragState,
                                            orientation = Orientation.Horizontal,
                                            onDragStopped = { velocity -> nativeTable?.fling((-velocity).roundToInt()) },
                                        ),
                                    factory = {
                                        NativeMarkdownTable(it, drawOuterBorder = false, inlineReply = true).also { view ->
                                            nativeTable = view
                                            view.onScrollEdgesChanged = { left, right ->
                                                canScrollLeft = left
                                                canScrollRight = right
                                            }
                                        }
                                    },
                                    update = {
                                        it.conversationLinkHandler = conversationLinks
                                        it.update(data, cellsRenderer, textSize, textColor, linkColor, dark)
                                    },
                                )
                                if (canScrollLeft) {
                                    Box(
                                        Modifier
                                            .align(Alignment.CenterStart)
                                            .fillMaxHeight()
                                            .width(22.dp)
                                            .background(Brush.horizontalGradient(listOf(cardSurface, Color.Transparent))),
                                    )
                                }
                                if (canScrollRight) {
                                    Box(
                                        Modifier
                                            .align(Alignment.CenterEnd)
                                            .fillMaxHeight()
                                            .width(22.dp)
                                            .background(Brush.horizontalGradient(listOf(Color.Transparent, cardSurface))),
                                    )
                                }
                            }
                        }
                    }
                    if (showExportSheet) {
                        LobsterFullScreenDialog(
                            onDismissRequest = { showExportSheet = false },
                            revealBehind = true,
                        ) {
                            RemoteTableExportSheetOverlay(
                                data = data,
                                cellsRenderer = cellsRenderer,
                                textSizePx = textSize,
                                textColor = textColor,
                                linkColor = linkColor,
                                dark = dark,
                                isLandscape = false,
                                onDismiss = { showExportSheet = false },
                                onFeedback = { msg -> Toast.makeText(context, msg, Toast.LENGTH_SHORT).show() },
                            )
                        }
                    }
                    if (showFullscreen) {
                        RemoteTableFullscreenReader(
                            data = data,
                            cellsRenderer = cellsRenderer,
                            textSizePx = baseSizePx * 0.94f,
                            textColor = textColor,
                            linkColor = linkColor,
                            dark = dark,
                            onClose = { showFullscreen = false },
                        )
                    }
                }
            }
        }
    }
}

/** Real cells preserve selection/link actions; only a too-wide table scrolls horizontally. */
internal class NativeMarkdownTable(
    context: Context,
    drawOuterBorder: Boolean = true,
    private val inlineReply: Boolean = false,
) : HorizontalScrollView(context) {
    internal var conversationLinkHandler: ((String) -> Boolean)? = null
    private val grid = Grid(context, drawOuterBorder)
    private var signature: List<Any>? = null
    private var textSize = 0f
    private var preferred = emptyList<Float>()
    private var minimum = emptyList<Float>()
    internal var onScrollEdgesChanged: ((canScrollLeft: Boolean, canScrollRight: Boolean) -> Unit)? = null
    init {
        isFillViewport = true
        isHorizontalScrollBarEnabled = true
        overScrollMode = View.OVER_SCROLL_NEVER
        isHorizontalFadingEdgeEnabled = false
        addView(grid, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT))
    }

    private fun reportScrollEdges() {
        val child = getChildAt(0) ?: return
        val maxScroll = (child.width - width).coerceAtLeast(0)
        onScrollEdgesChanged?.invoke(maxScroll > 2 && scrollX > 2, maxScroll > 2 && scrollX < maxScroll - 2)
    }

    override fun onScrollChanged(l: Int, t: Int, oldl: Int, oldt: Int) {
        super.onScrollChanged(l, t, oldl, oldt)
        reportScrollEdges()
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        reportScrollEdges()
    }
    internal fun update(
        data: MarkdownTableData,
        renderer: Markwon,
        size: Float,
        foreground: Int,
        link: Int,
        dark: Boolean,
        readerMode: Boolean = false,
    ) {
        // Table content is independent of later paragraphs, so they cannot reset selection or scroll.
        val next = listOf(data.sourceKey, size, foreground, link, dark, readerMode, data.rows.map { row -> row.map { cell ->
            val urls = cell.text.getSpans(0, cell.text.length, android.text.style.URLSpan::class.java).map { it.url }
            val fileStates = cell.text.getSpans(0, cell.text.length, ArtifactLinkChip::class.java).map { it.ready }
            urls to fileStates
        } })
        if (signature == next) return
        signature = next
        textSize = size
        grid.border.color = if (dark) 0x0FFFFFFF else AndroidColor.parseColor("#ECEEF3")
        grid.border.strokeWidth = resources.displayMetrics.density
        grid.headerBorder.color = if (dark) 0x17FFFFFF else AndroidColor.parseColor("#E6E8EE")
        grid.headerBorder.strokeWidth = resources.displayMetrics.density
        val headerColor = AndroidColor.TRANSPARENT
        val rebuild = grid.childCount != data.rows.size || (grid.getChildAt(0) as? TableRow)?.childCount != data.rows.first().size
        if (rebuild) grid.removeAllViews()
        val padX = (size * if (readerMode) 1.15f else 0.88f).roundToInt()
        val padY = (size * if (readerMode) 0.85f else 0.68f).roundToInt()
        // Match iOS CSS table proportions: compact 3-4 column tables fit the viewport cleanly
        // with natural CJK wrapping, while wide or unbreakable tables scroll horizontally.
        val wideDescriptions = data.rows.first().size >= 5 && data.rows.drop(1).any { it.first().text.length >= 10 }
        val minimums = MutableList(data.rows.first().size) { column ->
            if (wideDescriptions) size * (if (column == 0) 6.5f else 5.5f) + 2 * padX
            else size * if (column == 0) 3.8f else 4.8f
        }
        preferred = List(data.rows.first().size) { 0f }.toMutableList().also { widths ->
            data.rows.forEachIndexed { index, row ->
                val nativeRow = if (rebuild) TableRow(context).also { grid.addView(it) } else grid.getChildAt(index) as TableRow
                nativeRow.setBackgroundColor(if (index == 0) headerColor else AndroidColor.TRANSPARENT)
                row.forEachIndexed { column, cell ->
                    val view = if (rebuild) Cell(context).also { nativeRow.addView(it) } else nativeRow.getChildAt(column) as Cell
                    view.setTextSize(TypedValue.COMPLEX_UNIT_PX, size)
                    view.setTextColor(foreground)
                    view.setLinkTextColor(link)
                    view.setPadding(padX, padY, padX, padY)
                    view.includeFontPadding = false
                    view.typeface = if (index == 0) {
                        if (Build.VERSION.SDK_INT >= 28) Typeface.create(Typeface.DEFAULT, 600, false) else Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    } else Typeface.DEFAULT
                    // CSS line-height is relative to font size, not Android's larger font spacing.
                    view.setLineSpacing((size * 1.48f - view.paint.fontSpacing).coerceAtLeast(0f), 1f)
                    view.gravity = Gravity.TOP or when (cell.alignment) {
                        TableCell.Alignment.CENTER -> Gravity.CENTER_HORIZONTAL
                        TableCell.Alignment.RIGHT -> Gravity.RIGHT
                        else -> Gravity.LEFT
                    }
                    if (Build.VERSION.SDK_INT >= 28) view.isAccessibilityHeading = index == 0
                    view.setTextIsSelectable(true)
                    view.publish(cell.text, renderer)
                    val contentWidth = Layout.getDesiredWidth(cell.text, view.paint)
                    val ideal = contentWidth + 2 * padX
                    widths[column] = maxOf(widths[column], ideal.coerceAtMost(size * 18))
                    if (index == 0) {
                        minimums[column] = maxOf(minimums[column], ideal.coerceAtMost(size * 5.2f))
                    } else if (inlineReply) {
                        minimums[column] = maxOf(minimums[column],
                            RemoteMarkdownTables.proseMinimum(row.size, contentWidth, size, padX))
                    }
                    // Localized short amounts (including their units) stay together like iOS cells.
                    val value = cell.text.toString().trim()
                    // Descriptive first columns need more measure (matching iOS 6.5em first-child floor);
                    // dates and short labels stay compact.
                    if (column == 0 && value.length >= 10) {
                        minimums[column] = maxOf(minimums[column], size * 6.5f)
                    }
                    if (value.length <= 24 && Regex("""^(?:约\s*)?[-+¥￥$€£]?\d[\d,.]*(?:\s*(?:元|万元|亿元|%|℃|°C|[A-Za-z]+))?$""").matches(value)) {
                        minimums[column] = maxOf(minimums[column], ideal.coerceAtMost(size * 10f))
                    }
                    // Keep short dates/numbers/words intact instead of breaking e.g. “10/2” + “2”.
                    Regex("[A-Za-z0-9]+(?:[,./:%°_-][A-Za-z0-9]+)*").findAll(cell.text).forEach { word ->
                        minimums[column] = maxOf(minimums[column],
                            (Layout.getDesiredWidth(word.value, view.paint) + 2 * padX).coerceAtMost(size * 7f))
                    }
                }
            }
        }
        minimum = minimums
        requestLayout()
        grid.invalidate()
    }
    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val available = View.MeasureSpec.getSize(widthMeasureSpec) - paddingLeft - paddingRight
        if (available > 0 && preferred.isNotEmpty()) {
            val widths = RemoteMarkdownTables.widths(preferred, available.toFloat(), minimum)
            for (rowIndex in 0 until grid.childCount) {
                val row = grid.getChildAt(rowIndex) as TableRow
                for (column in widths.indices) {
                    val view = row.getChildAt(column)
                    if (view.layoutParams.width != widths[column]) view.layoutParams = TableRow.LayoutParams(widths[column], ViewGroup.LayoutParams.WRAP_CONTENT)
                }
            }
        }
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }
    private class Cell(context: Context) : TextView(context) {
        private var pending: Pair<Spanned, Markwon>? = null
        fun publish(value: Spanned, renderer: Markwon) {
            if (hasSelection()) { pending = value to renderer; return }
            renderer.setParsedMarkdown(this, value)
        }
        override fun onSelectionChanged(start: Int, end: Int) {
            super.onSelectionChanged(start, end)
            if (start == end && pending != null) post {
                val next = pending ?: return@post
                if (!hasSelection()) { pending = null; next.second.setParsedMarkdown(this, next.first) }
            }
        }
    }
    private class Grid(context: Context, private val drawOuterBorder: Boolean) : TableLayout(context) {
        val border = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        val headerBorder = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
        override fun dispatchDraw(canvas: Canvas) {
            super.dispatchDraw(canvas)
            if (childCount == 0) return
            if (drawOuterBorder) {
                val half = border.strokeWidth / 2
                val lastX = width - half
                canvas.drawRect(half, half, lastX, height - half, border)
            }
            for (index in 0 until childCount) {
                val row = getChildAt(index) as TableRow
                if (index > 0) {
                    val linePaint = if (index == 1) headerBorder else border
                    canvas.drawLine(0f, row.top.toFloat(), width.toFloat(), row.top.toFloat(), linePaint)
                }
                for (column in 1 until row.childCount) {
                    val x = row.getChildAt(column).left.toFloat()
                    canvas.drawLine(x, row.top.toFloat(), x, row.bottom.toFloat(), border)
                }
            }
        }
    }
}
