package com.youdao.lobsterai

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Typeface
import android.graphics.Canvas
import android.graphics.Paint
import android.view.View
import android.util.TypedValue
import android.widget.TextView
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun RemoteCodeBlock(
    block: RemoteMarkdownCodeBlocks.Part.Code,
    modifier: Modifier = Modifier,
    readerMode: Boolean = false,
) {
    var collapsed by rememberSaveable { mutableStateOf(false) }
    var wrap by rememberSaveable { mutableStateOf(readerMode) }
    var reader by remember { mutableStateOf<RemoteMarkdownCodeBlocks.Part.Code?>(null) }
    var copyRevision by remember { mutableIntStateOf(0) }
    var copied by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val dark = isLobsterInDarkTheme()
    val background = if (dark) Color(0xFF2C2E34) else Color(0xFFECEEF3)
    val foreground = if (dark) Color(0xFFD6DAE3) else Color(0xFF383A42)
    val border = if (dark) LobsterColors.DarkMarkdownBorder else LobsterColors.MarkdownBorder
    LaunchedEffect(copyRevision) {
        if (copyRevision > 0) { copied = true; delay(1800); copied = false }
    }
    Surface(modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp),
        color = background, border = BorderStroke(1.dp, border)) {
        Column {
            // Wrap the header on small screens or with large text; never shrink tap targets.
            FlowRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.SpaceBetween) {
                Text(block.language.ifBlank { L10n.source("代码") },
                    modifier = Modifier.align(Alignment.CenterVertically).padding(horizontal = 8.dp, vertical = 4.dp),
                    color = foreground, style = MaterialTheme.typography.labelMedium)
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (!readerMode) CodeAction(LobsterIconName.ChevronDown,
                        L10n.source(if (collapsed) "展开代码" else "收起代码"), foreground,
                        Modifier.graphicsLayer(rotationZ = if (collapsed) 0f else 180f)) { collapsed = !collapsed }
                    CodeAction(LobsterIconName.TextWrap, L10n.source("自动换行"), foreground,
                        selected = wrap, onClick = { wrap = !wrap })
                    if (!readerMode) CodeAction(LobsterIconName.ComposerExpand, L10n.source("全屏阅读"), foreground) { reader = block }
                    CodeAction(if (copied) LobsterIconName.Check else LobsterIconName.Copy,
                        L10n.source(if (copied) "已复制" else "复制代码"), foreground) {
                        if (copyCode(context, block.code)) {
                            LobsterHaptics.play(hapticView, LobsterHaptics.Event.Copied)
                            copyRevision++
                        }
                    }
                }
            }
            if (!collapsed || readerMode) {
                HorizontalDivider(color = border)
                CodeText(block, wrap, foreground, dark)
            }
        }
    }
    // A separate dialog window leaves the conversation composed and its scroll/state intact.
    reader?.let { snapshot -> CodeReader(snapshot, onClose = { reader = null }) }
}

private fun copyCode(context: Context, code: String): Boolean {
    return try {
        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText(L10n.source("代码"), code))
        true
    } catch (_: RuntimeException) {
        // Clipboard writes can exceed the Binder transaction limit for large source files.
        android.widget.Toast.makeText(context, L10n.source("复制失败"), android.widget.Toast.LENGTH_SHORT).show()
        false
    }
}

@Composable
private fun CodeAction(
    icon: LobsterIconName, label: String, tint: Color,
    iconModifier: Modifier = Modifier, selected: Boolean? = null, onClick: () -> Unit,
) {
    IconButton(onClick, modifier = Modifier.size(48.dp)
        .semantics { if (selected != null) this.selected = selected }
        .clip(RoundedCornerShape(8.dp))
        .background(if (selected == true) tint.copy(alpha = 0.12f) else Color.Transparent)) {
        LobsterIcon(icon, 20.dp, iconModifier, tint = tint, contentDescription = label)
    }
}

@Composable
private fun CodeText(block: RemoteMarkdownCodeBlocks.Part.Code, wrap: Boolean, foreground: Color, dark: Boolean, numbered: Boolean = false) {
    val highlight = remember(dark) { remoteCodeHighlighter(dark) }
    val styled = remember(block, dark) { highlight.highlight(block.language, block.code) }
    val size = with(LocalDensity.current) { 15.sp.toPx() }
    val scroll = rememberScrollState()
    AndroidView(
        modifier = Modifier.fillMaxWidth()
            .then(if (!wrap) Modifier.horizontalScroll(scroll) else Modifier)
            .padding(14.dp),
        factory = { context -> NumberedCodeTextView(context).apply {
            includeFontPadding = false
            typeface = Typeface.MONOSPACE
            setTextIsSelectable(true)
        } },
        update = { view ->
            view.setTextColor(foreground.toArgb())
            view.setTextSize(TypedValue.COMPLEX_UNIT_PX, size)
            view.setHorizontallyScrolling(!wrap)
            view.setLineSpacing(size * 0.25f, 1f)
            view.configureNumbers(if (numbered) block.code else null,
                if (dark) 0xFF9AA3B2.toInt() else 0xFF70727A.toInt())
            // Opening/closing the reader must not reset the underlying text selection.
            if (view.tag !== styled) { view.text = styled; view.tag = styled }
        },
    )
}

/** Gutter drawing uses Android's laid-out line baselines, including wrapped source lines.
 * The selectable text remains the original code, with no injected line-number characters. */
internal class NumberedCodeTextView(context: Context) : TextView(context) {
    private val numberPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.MONOSPACE
        textAlign = Paint.Align.RIGHT
    }
    private var numberedSource: String? = null
    private var starts = intArrayOf()
    internal val logicalLineCount get() = starts.size

    init {
        layoutDirection = View.LAYOUT_DIRECTION_LTR
        textDirection = View.TEXT_DIRECTION_LTR
    }

    fun configureNumbers(source: String?, color: Int) {
        if (source != numberedSource) {
            numberedSource = source
            starts = if (source == null) intArrayOf() else buildList {
                add(0)
                source.forEachIndexed { index, c -> if (c == '\n' && index < source.lastIndex) add(index + 1) }
            }.toIntArray()
        }
        numberPaint.textSize = textSize
        numberPaint.color = color
        val gutter = if (source == null) 0 else
            (numberPaint.measureText(starts.size.toString()) + 24 * resources.displayMetrics.density).toInt()
        if (paddingLeft != gutter) setPadding(gutter, 0, 0, 0)
        invalidate()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        if (starts.isEmpty()) return
        val textLayout = layout ?: return
        val clip = canvas.clipBounds
        val first = textLayout.getLineForVertical((clip.top - totalPaddingTop).coerceAtLeast(0))
        val last = textLayout.getLineForVertical((clip.bottom - totalPaddingTop).coerceAtLeast(0))
        for (line in first..last) {
            val index = starts.binarySearch(textLayout.getLineStart(line))
            if (index >= 0) canvas.drawText((index + 1).toString(),
                paddingLeft - 12 * resources.displayMetrics.density,
                (totalPaddingTop + textLayout.getLineBaseline(line)).toFloat(), numberPaint)
        }
    }
}

@Composable
private fun CodeReader(block: RemoteMarkdownCodeBlocks.Part.Code, onClose: () -> Unit) {
    LobsterFullScreenDialog(onDismissRequest = onClose, revealBehind = true) {
        SwipeBackLayer(onBack = onClose) { requestBack ->
            ArtifactCodeReader(block, Modifier.fillMaxSize().safeDrawingPadding(), requestBack)
        }
    }
}

@Composable
internal fun ArtifactCodeReader(block: RemoteMarkdownCodeBlocks.Part.Code, modifier: Modifier, onClose: (() -> Unit)? = null) {
    var wrap by rememberSaveable { mutableStateOf(true) }
    var copied by remember { mutableStateOf(false) }
    var copyRevision by remember { mutableIntStateOf(0) }
    val context = LocalContext.current
    val hapticView = androidx.compose.ui.platform.LocalView.current
    val dark = isLobsterInDarkTheme()
    val foreground = if (dark) Color(0xFFD6DAE3) else Color(0xFF383A42)
    val toolbar = if (dark) Color(0xFF1A1E29) else Color(0xFFF0F2F7)
    val border = if (dark) LobsterColors.DarkMarkdownBorder else LobsterColors.MarkdownBorder
    LaunchedEffect(copyRevision) {
        if (copyRevision > 0) { copied = true; delay(1800); copied = false }
    }
    Column(modifier.background(if (dark) Color(0xFF13161E) else Color.White)) {
        Row(Modifier.fillMaxWidth().background(toolbar).padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Text(block.language.ifBlank { L10n.source("代码") },
                Modifier.weight(1f).padding(horizontal = 8.dp),
                color = foreground, style = MaterialTheme.typography.labelLarge, maxLines = 1,
                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis)
            CodeAction(LobsterIconName.TextWrap, L10n.source("自动换行"), foreground,
                selected = wrap) { wrap = !wrap }
            Spacer(Modifier.width(8.dp))
            CodeAction(if (copied) LobsterIconName.Check else LobsterIconName.Copy,
                L10n.source(if (copied) "已复制" else "复制代码"), foreground) {
                if (copyCode(context, block.code)) {
                    LobsterHaptics.play(hapticView, LobsterHaptics.Event.Copied)
                    copyRevision++
                }
            }
            if (onClose != null) {
                Spacer(Modifier.width(8.dp))
                Box(Modifier.width(1.dp).height(24.dp).background(border))
                Spacer(Modifier.width(8.dp))
                CodeAction(LobsterIconName.ComposerCollapse, L10n.source("关闭"), foreground, onClick = onClose)
            }
        }
        HorizontalDivider(color = border)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            CodeText(block, wrap, foreground, dark, numbered = true)
        }
    }
}
