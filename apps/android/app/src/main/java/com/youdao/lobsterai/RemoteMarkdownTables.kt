package com.youdao.lobsterai

/** Extract only top-level pipe tables; every other Markdown container uses the existing renderer. */
internal object RemoteMarkdownTables {
    sealed interface Part {
        data class Markdown(val source: String) : Part
        data class Table(val source: String) : Part
    }
    private val separator = Regex(":?-{3,}:?")
    fun cells(line: String): List<String> {
        val text = line.trim()
        val cells = mutableListOf<String>()
        val value = StringBuilder()
        var ticks = 0
        var index = 0
        while (index < text.length) {
            val char = text[index]
            when {
                char == '\\' && index + 1 < text.length -> { value.append(char).append(text[++index]) }
                char == '`' -> {
                    val start = index
                    while (index < text.length && text[index] == '`') index++
                    val count = index - start
                    if (ticks == 0) ticks = count else if (ticks == count) ticks = 0
                    value.append(text.substring(start, index)); continue
                }
                char == '|' && ticks == 0 -> { cells += value.toString().trim(); value.clear() }
                else -> value.append(char)
            }
            index++
        }
        cells += value.toString().trim()
        if (text.startsWith('|') && cells.firstOrNull() == "") cells.removeAt(0)
        if (text.endsWith('|') && !text.endsWith("\\|") && cells.lastOrNull() == "") cells.removeAt(cells.lastIndex)
        return cells
    }
    fun parts(source: String): List<Part> {
        val lines = source.split('\n')
        val parts = mutableListOf<Part>()
        val markdown = mutableListOf<String>()
        var fence: Char? = null
        var fenceLength = 0
        var index = 0
        fun flush() { if (markdown.isNotEmpty()) { parts += Part.Markdown(markdown.joinToString("\n")); markdown.clear() } }
        while (index < lines.size) {
            val line = lines[index]
            val trimmed = line.trimStart()
            val run = trimmed.takeWhile { it == trimmed.firstOrNull() }.length
            if (trimmed.firstOrNull() in listOf('`', '~') && run >= 3) {
                if (fence == null) { fence = trimmed.first(); fenceLength = run }
                else if (fence == trimmed.first() && run >= fenceLength && trimmed.drop(run).isBlank()) fence = null
                markdown += line; index++; continue
            }
            val header = cells(line)
            val separators = lines.getOrNull(index + 1)?.let(::cells).orEmpty()
            // Never extract indented code, lists or blockquotes. The AST check at rendering also fails closed.
            val topLevel = line.takeWhile { it == ' ' }.length < 4 && !line.startsWith('\t') &&
                !Regex("^(?:>|[-+*] |[0-9]+[.)] )").containsMatchIn(trimmed)
            if (fence == null && topLevel && header.size >= 2 && header.size == separators.size && separators.all { separator.matches(it) }) {
                flush()
                val start = index
                index += 2
                while (index < lines.size && lines[index].isNotBlank() && cells(lines[index]).size >= 2) index++
                parts += Part.Table(lines.subList(start, index).joinToString("\n"))
            } else { markdown += line; index++ }
        }
        flush()
        return parts.ifEmpty { listOf(Part.Markdown(source)) }
    }

    /** Reserve ten full-width glyphs plus a rounding allowance inside the cell padding. */
    fun proseMinimum(columns: Int, contentWidth: Float, fontSize: Float, padding: Int): Float =
        if (columns >= 3 && contentWidth >= 10 * fontSize) 10.25f * fontSize + 2 * padding else 0f

    /** CSS-like auto columns: grow with content; keep legible minimums and scroll when necessary. */
    fun widths(preferred: List<Float>, available: Float, minimum: Float): List<Int> =
        widths(preferred, available, List(preferred.size) { minimum })

    fun widths(preferred: List<Float>, available: Float, minimum: List<Float>): List<Int> {
        if (preferred.isEmpty()) return emptyList()
        require(preferred.size == minimum.size)
        val minimumPixels = minimum.map { kotlin.math.ceil(it.toDouble()).toFloat() }
        val natural = preferred.mapIndexed { index, width -> width.coerceAtLeast(minimumPixels[index]) }
        val minTotal = minimumPixels.sum()
        val total = natural.sum()
        val widths = when {
            minTotal >= available -> minimumPixels
            total <= available -> natural.map { it + (available - total) / natural.size }
            else -> natural.mapIndexed { index, width -> minimumPixels[index] + (width - minimumPixels[index]) * (available - minTotal) / (total - minTotal) }
        }
        // Share rounding pixels instead of overflowing a fitting table by a few pixels.
        val pixels = widths.map { it.toInt().coerceAtLeast(1) }.toMutableList()
        val target = maxOf(minTotal.toInt(), available.toInt())
        val remaining = (target - pixels.sum()).coerceAtLeast(0)
        widths.indices.sortedByDescending { widths[it] - pixels[it] }.take(remaining).forEach { pixels[it]++ }
        return pixels
    }
}
