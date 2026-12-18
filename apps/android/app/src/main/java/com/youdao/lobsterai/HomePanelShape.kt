package com.youdao.lobsterai

import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection

/** Symmetric continuous corners for the home cards and floating panels. */
@Immutable
internal data class HomePanelShape(val radius: Dp) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val w = size.width
        val h = size.height
        val span = minOf(with(density) { radius.toPx() } * 1.5f, w / 2f, h / 2f)
        val path = Path()
        // Each corner starts on its incoming edge. The first and last pairs of
        // control points lie on the straight edges so curvature grows smoothly.
        fun corner(vertex: Offset, incoming: Offset, outgoing: Offset) {
            fun point(x: Float, y: Float) = vertex + incoming * (x * span) + outgoing * (y * span)
            fun curve(a: Offset, b: Offset, end: Offset) =
                path.cubicTo(a.x, a.y, b.x, b.y, end.x, end.y)
            val start = point(1f, 0f)
            path.lineTo(start.x, start.y)
            curve(point(.62f, 0f), point(.47f, 0f), point(.31f, .08f))
            curve(point(.21f, .13f), point(.13f, .21f), point(.08f, .31f))
            curve(point(0f, .47f), point(0f, .62f), point(0f, 1f))
        }
        val right = Offset(1f, 0f)
        val down = Offset(0f, 1f)
        path.moveTo(span, 0f)
        corner(Offset(w, 0f), -right, down)
        corner(Offset(w, h), -down, -right)
        corner(Offset(0f, h), right, -down)
        corner(Offset.Zero, down, right)
        path.close()
        return Outline.Generic(path)
    }
}

// Draw the translucent stroke directly on continuous paths; tinting a translucent
// outline mask again makes these fine edges almost white on a white canvas.
internal fun Modifier.homePanelBorder(shape: HomePanelShape, width: Dp, color: Color) = drawWithCache {
    val px = width.toPx().coerceAtMost(size.minDimension)
    val outline = shape.createOutline(Size(size.width - px, size.height - px), layoutDirection, this)
    val stroke = Stroke(px)
    onDrawWithContent {
        drawContent()
        translate(px / 2, px / 2) { drawOutline(outline, color, style = stroke) }
    }
}
