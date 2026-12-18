package com.youdao.lobsterai

import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.SpannedString
import android.text.style.ForegroundColorSpan
import android.util.LruCache
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.syntax.Prism4jSyntaxHighlight
import io.noties.markwon.syntax.Prism4jTheme
import io.noties.markwon.syntax.SyntaxHighlight
import io.noties.prism4j.Prism4j
import java.util.Locale

internal fun remoteCodeHighlighter(dark: Boolean) = RemoteCodeHighlight(
    Prism4jSyntaxHighlight.create(RemoteCodeGrammars.create(), RemoteCodeTheme(dark)))

/** Add native color spans only: keep existing code backgrounds, fonts and inline code. */
internal class RemoteCodeHighlightPlugin(dark: Boolean) : AbstractMarkwonPlugin() {
    private val highlight = remoteCodeHighlighter(dark)

    override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
        builder.syntaxHighlight(highlight)
    }
}

internal class RemoteCodeHighlight(private val delegate: SyntaxHighlight) : SyntaxHighlight {
    // Rendering runs on the UI thread. Bound work and reuse completed blocks while
    // only the message tail changes. Each renderer owns its cache/theme/grammars.
    private val cache = LruCache<String, CharSequence>(8)

    override fun highlight(info: String?, code: String): CharSequence {
        if (code.isEmpty() || code.length > MAX_CODE_LENGTH) return code
        val language = info?.trim()?.takeWhile { !it.isWhitespace() }?.lowercase(Locale.ROOT)
            ?.takeIf { it.isNotEmpty() } ?: return code
        val canonical = aliases[language] ?: language
        val key = "$canonical\u0000$code"
        cache.get(key)?.let { return it }
        return try {
            val result = delegate.highlight(canonical, code)
            val immutable = if (result is Spanned) SpannedString(result) else result.toString()
            cache.put(key, immutable)
            immutable
        } catch (_: RuntimeException) {
            code // A grammar failure must not turn the whole response into raw Markdown.
        } catch (_: StackOverflowError) {
            code // Deeply nested input can exhaust a regex grammar's stack.
        }
    }

    companion object {
        const val MAX_CODE_LENGTH = 20_000
        private val aliases = mapOf("py" to "python", "kt" to "kotlin", "yml" to "yaml",
            "c++" to "cpp", "c#" to "csharp", "cs" to "csharp", "md" to "markdown")
    }
}

/** One Light/One Dark token colors, shared visually with desktop and iOS. */
private class RemoteCodeTheme(private val dark: Boolean) : Prism4jTheme {
    override fun background() = android.graphics.Color.TRANSPARENT
    override fun textColor() = color(0x383a42, 0xabb2bf)
    private fun color(light: Int, night: Int) = (if (dark) night else light) or 0xff000000.toInt()

    override fun apply(language: String, syntax: Prism4j.Syntax, builder: SpannableStringBuilder,
                       start: Int, end: Int) {
        val tokenColor = tokenColor(syntax.type()) ?: syntax.alias()?.let(::tokenColor) ?: return
        builder.setSpan(ForegroundColorSpan(tokenColor), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

    private fun tokenColor(type: String): Int? = when (type) {
        "keyword", "atrule" -> color(0xa626a4, 0xc678dd)
        "property", "tag", "variable", "deleted" -> color(0xe45649, 0xe06c75)
        "function" -> color(0x4078f2, 0x61afef)
        "boolean", "constant", "builtin" -> color(0x986801, 0xd19a66)
        "number", "class-name" -> color(0xc18401, 0xe5c07b)
        "operator", "url", "regex", "entity" -> color(0x0184bc, 0x56b6c2)
        "comment", "prolog", "doctype", "cdata" -> color(0x70727a, 0x9aa3b2)
        "string", "char", "attr-value", "inserted", "selector", "symbol" -> color(0x50a14f, 0x98c379)
        else -> null
    }
}
