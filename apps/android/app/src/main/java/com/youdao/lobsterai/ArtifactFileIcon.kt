package com.youdao.lobsterai

import android.graphics.Paint
import android.graphics.Typeface
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.PathParser

private enum class FileMark(val light: Int, val dark: Int, val label: String = "", val glyph: String = "", val filled: Boolean = false) {
    Markdown(0x3B5168, 0x6D88A6, "MD"), Word(0x2F6CE0, 0x5B92FF, "W"),
    Slides(0xDF6D26, 0xF58942, "P"), Pdf(0xD9383A, 0xF0585A, "PDF"),
    JavaScript(0xE5BE20, 0xF2D24B, "JS"), TypeScript(0x3178C6, 0x539BF0, "TS"),
    Python(0x3776AB, 0x569CD6, "PY"),
    Sheet(0x1F9D55, 0x2EC26F, glyph="M10.4,12.2h7.2q1.2,0 1.2,1.2v5.2q0,1.2 -1.2,1.2h-7.2q-1.2,0 -1.2,-1.2v-5.2q0,-1.2 1.2,-1.2z M9.2,15.1h9.6 M13.5,12.2v7.6"),
    Web(0x4176E6, 0x6094FF, glyph="M9.1,16.2a4.9,4.9 0,1 0,9.8 0a4.9,4.9 0,1 0,-9.8 0 M11.85,16.2a2.15,4.9 0,1 0,4.3 0a2.15,4.9 0,1 0,-4.3 0 M9.3,16.2h9.4"),
    Code(0x6E5CE6, 0x8F7FF5, glyph="M11.1,13.8l-2.5,2.5 2.5,2.5 M16.9,13.8l2.5,2.5 -2.5,2.5 M14.8,13.2l-1.6,6.2"),
    Archive(0xC88A1E, 0xE5A93B, glyph="M14,10.6v3.8 M12.3,12.3H14 M14,13.7h1.7 M14,15.2q1.7,0 1.7,1.5v1.5q0,1.5 -1.7,1.5t-1.7,-1.5v-1.5q0,-1.5 1.7,-1.5z"),
    Audio(0xDB3A7C, 0xF45D9B, glyph="M12.2,18.4v-5l5.2,-1.2v5 M12.2,18.4a1.2,1.2 0,1 1,-2.4 0a1.2,1.2 0,1 1,2.4 0 M17.4,17.2a1.2,1.2 0,1 1,-2.4 0a1.2,1.2 0,1 1,2.4 0"),
    Video(0x7C5CE6, 0x9B82F5, glyph="M11.6,12.8l6.1,3.2 -6.1,3.2z", filled=true),
    Image(0x7C5CFF, 0x9A80FF, glyph="M8.7,19.4l2.7,-3.4 1.85,2.1 2.2,-2.85 3.65,4.15z M12.25,13.6a1.25,1.25 0,1 0,-2.5 0a1.25,1.25 0,1 0,2.5 0", filled=true),
    Text(0x7A869A, 0x94A3B8, glyph="M9.5,14.4h9 M9.5,17.6h6.1"),
    Generic(0x8C96A6, 0x9AA5B8, glyph="M9.5,14.4h9 M9.5,17.6h6.1")
}

private fun fileMark(name: String, mime: String?) = when (name.substringAfterLast('.', "").lowercase()) {
    "md", "markdown", "mdx" -> FileMark.Markdown
    "pdf" -> FileMark.Pdf
    "rtf", "odt", "pages", "numbers", "key" -> FileMark.Generic
    "js", "jsx", "mjs", "cjs" -> FileMark.JavaScript
    "ts", "tsx", "mts", "cts" -> FileMark.TypeScript
    "py", "pyi", "pyw" -> FileMark.Python
    else -> when (deliverableKind(name, mime)) {
        "文档" -> when {
            mime?.substringBefore(';')?.trim()?.equals("application/pdf", true) == true -> FileMark.Pdf
            name.substringAfterLast('.', "").lowercase() in setOf("doc", "docx") -> FileMark.Word
            else -> FileMark.Markdown
        }
        "电子表格" -> FileMark.Sheet
        "幻灯片" -> FileMark.Slides
        "网页" -> FileMark.Web
        "代码" -> FileMark.Code
        "压缩包" -> FileMark.Archive
        "音频" -> FileMark.Audio
        "视频" -> FileMark.Video
        "图片" -> FileMark.Image
        "文本" -> FileMark.Text
        else -> FileMark.Generic
    }
}

private val sheetPath = PathParser.createPathFromPathData("M7.5,2H17.1Q18.2,2 19.1,2.83L23.17,6.9Q24,7.8 24,8.9V22.5A3.5,3.5 0,0 1,20.5 26H7.5A3.5,3.5 0,0 1,4 22.5V5.5A3.5,3.5 0,0 1,7.5 2Z")
private val foldPath = PathParser.createPathFromPathData("M23.8,8.2L17.8,2.2V5.7Q17.8,8.2 20.3,8.2Z")

@Composable
internal fun ArtifactFoldedSheetIcon(name: String, mimeType: String?, size: Dp = 18.dp) {
    val mark = fileMark(name, mimeType)
    val tint = Color((if (isLobsterInDarkTheme()) mark.dark else mark.light) or 0xff000000.toInt())
    val glyph = remember(mark) { mark.glyph.takeIf { it.isNotEmpty() }?.let(PathParser::createPathFromPathData) }
    Canvas(Modifier.size(size)) {
        drawIntoCanvas {
            val canvas = it.nativeCanvas
            canvas.save()
            canvas.scale(this.size.width / 28f, this.size.height / 28f)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = tint.toArgb() }
            canvas.drawPath(sheetPath, paint)
            paint.color = if (mark == FileMark.Text || mark == FileMark.Generic) 0x29000000 else 0xadffffff.toInt()
            canvas.drawPath(foldPath, paint)
            paint.color = if (mark == FileMark.JavaScript) 0xff1f2937.toInt() else -1
            if (glyph != null) {
                paint.style = if (mark.filled) Paint.Style.FILL else Paint.Style.STROKE
                paint.strokeWidth = 1.4f
                paint.strokeCap = Paint.Cap.ROUND
                paint.strokeJoin = Paint.Join.ROUND
                canvas.drawPath(glyph, paint)
            } else {
                paint.typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
                paint.textAlign = Paint.Align.CENTER
                paint.textSize = when (mark) { FileMark.Pdf -> 6.02f; FileMark.Markdown -> 7.14f
                    FileMark.Word, FileMark.Slides -> 9.52f; else -> 7.9f }
                canvas.drawText(mark.label, 14f, 16.38f - (paint.ascent() + paint.descent()) / 2, paint)
            }
            canvas.restore()
        }
    }
}

@Composable
internal fun RemoteUserAttachmentIcon(name: String, mimeType: String?) {
    if (isDirectoryAttachmentMimeType(mimeType)) {
        LobsterIcon(
            LobsterIconName.FolderFilled,
            16.dp,
            tint = Color(if (isLobsterInDarkTheme()) 0xFFF2B94BL else 0xFFE5A93BL),
        )
    } else {
        ArtifactFoldedSheetIcon(name = name, mimeType = mimeType, size = 18.dp)
    }
}

@Composable
internal fun ArtifactFileIcon(name: String, compact: Boolean, mimeType: String?, large: Boolean = false) {
    val mark = fileMark(name, mimeType)
    val tint = Color((if (isLobsterInDarkTheme()) mark.dark else mark.light) or 0xff000000.toInt())
    val shape = RoundedCornerShape(if (large) 22.dp else if (compact) 9.dp else 12.dp)
    Box(Modifier.size(if (large) 84.dp else if (compact) 32.dp else 42.dp).background(tint.copy(alpha = .1f), shape)
        .border(.5.dp, tint.copy(alpha = .14f), shape), contentAlignment = Alignment.Center) {
        ArtifactFoldedSheetIcon(name = name, mimeType = mimeType, size = if (large) 48.dp else if (compact) 20.dp else 25.dp)
    }
}

@Composable
internal fun ArtifactTitle(name: String, modifier: Modifier, points: Float, centered: Boolean = false) {
    val color = titleTextColor().toArgb()
    val px = with(androidx.compose.ui.platform.LocalDensity.current) { points.sp.toPx() }
    androidx.compose.ui.viewinterop.AndroidView(modifier = modifier, factory = {
        android.widget.TextView(it).apply {
            setSingleLine()
            includeFontPadding = false
            ellipsize = android.text.TextUtils.TruncateAt.MIDDLE
            typeface = LobsterTypography.typeface(LobsterTypography.CardTitle)
        }
    }, update = {
        it.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, px)
        it.setTextColor(color)
        it.gravity = if (centered) android.view.Gravity.CENTER else android.view.Gravity.START
        if (it.text != name) it.text = name
    })
}
