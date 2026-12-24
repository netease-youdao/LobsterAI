package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import android.graphics.Typeface
import android.os.Build
import android.text.TextPaint
import android.text.style.MetricAffectingSpan
import android.util.TypedValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.MarkwonSpansFactory
import org.commonmark.node.StrongEmphasis
import io.noties.markwon.core.MarkwonTheme
import io.noties.markwon.ext.latex.JLatexMathPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.inlineparser.MarkwonInlineParserPlugin

/** Native Android Markdown renderer; formulas become JLaTeXMath drawables, not WebViews. */
internal object RemoteMarkdown {
    private val code = Regex("(?s)```.*?```|~~~.*?~~~|`[^`\\n]*`")
    private val math = Regex("""(?s)\$\$(.+?)\$\$|\\\[(.+?)\\\]|\\\((.+?)\\\)|(?<!\\)\$(?!\$|\s)([^$\n]*?\S)(?<!\\)\$""")

    /** Markwon accepts $$…$$ inline and $$ on separate lines for display math. */
    fun normalize(source: String): String {
        val codes = mutableListOf<String>()
        val protected = code.replace(source) { match ->
            "LOBSTERCODETOKEN${codes.size}END".also { codes += match.value }
        }
        val dollars = "$$"
        var result = math.replace(protected) { match ->
            val display = match.groups[1] != null || match.groups[2] != null
            val latex = (1..4).firstNotNullOf { match.groups[it]?.value }.trim('\n', '\r')
            if (display) "\n$dollars\n$latex\n$dollars\n" else "$dollars$latex$dollars"
        }
        codes.forEachIndexed { index, value ->
            result = result.replace("LOBSTERCODETOKEN${index}END", value)
        }
        return result
    }
}

internal val LocalCloudMessageSnapshot = staticCompositionLocalOf { false }

internal val LocalRemoteReadableFileNames = androidx.compose.runtime.compositionLocalOf<Set<String>?> { null }
internal val LocalConversationFileNames = androidx.compose.runtime.compositionLocalOf<List<String>> { emptyList() }
internal val LocalConversationLinkHandler = androidx.compose.runtime.compositionLocalOf<((String) -> Boolean)?> { null }

internal enum class RemoteMarkdownTone { Primary, Process, SettingsDocument }

// Keep emphasis visible without giving process details the weight of the final reply.
internal class RemoteMarkdownEmphasisSpan(private val weight: Int) : MetricAffectingSpan() {
    override fun updateMeasureState(textPaint: TextPaint) = applyWeight(textPaint)
    override fun updateDrawState(textPaint: TextPaint) = applyWeight(textPaint)

    private fun applyWeight(paint: TextPaint) {
        val italic = paint.typeface?.isItalic == true
        paint.typeface = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            Typeface.create(paint.typeface ?: Typeface.SANS_SERIF, weight, italic)
        } else {
            Typeface.create("sans-serif-medium", if (italic) Typeface.ITALIC else Typeface.NORMAL)
        }
        paint.isFakeBoldText = false
    }
}

@Composable
internal fun RemoteMarkdownText(
    source: String,
    modifier: Modifier = Modifier,
    tone: RemoteMarkdownTone = RemoteMarkdownTone.Primary,
    isStreaming: Boolean = false,
    displayedFileNames: List<String>? = null,
) {
    val files = displayedFileNames ?: LocalConversationFileNames.current
    val parts = remember(source, files) { RemoteMarkdownDisclosures.parse(trimDeliverableLinks(source, files)) }
    RemoteMarkdownParts(parts, modifier, tone, isStreaming)
}

@Composable
private fun RemoteMarkdownParts(
    parts: List<RemoteMarkdownDisclosures.Part>,
    modifier: Modifier = Modifier,
    tone: RemoteMarkdownTone,
    isStreaming: Boolean = false,
) {
    // Preserve the original single TextView for ordinary messages, including selection.
    if (parts.size == 1 && parts[0] is RemoteMarkdownDisclosures.Part.Markdown) {
        RemoteMarkdownLeaf((parts[0] as RemoteMarkdownDisclosures.Part.Markdown).source, modifier, tone, isStreaming)
        return
    }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        parts.forEach { part ->
            when (part) {
                is RemoteMarkdownDisclosures.Part.Markdown -> RemoteMarkdownLeaf(part.source, tone = tone, isStreaming = isStreaming)
                is RemoteMarkdownDisclosures.Part.Disclosure -> RemoteMarkdownDisclosure(part, tone)
            }
        }
    }
}

@Composable
private fun RemoteMarkdownDisclosure(part: RemoteMarkdownDisclosures.Part.Disclosure, tone: RemoteMarkdownTone) {
    // Body changes during streaming must not reset the user's expanded state.
    var expanded by rememberSaveable(part.title, part.initiallyOpen) { mutableStateOf(part.initiallyOpen) }
    val dark = isLobsterInDarkTheme()
    val textColor = if (tone == RemoteMarkdownTone.Process) processTextColor() else conversationTextColor()
    val stateLabel = L10n.source(if (expanded) "已展开" else "已收起")
    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(10.dp),
        color = androidx.compose.ui.graphics.Color.Transparent,
        border = BorderStroke(1.dp, if (dark) LobsterColors.DarkMarkdownBorder else LobsterColors.MarkdownBorder),
    ) {
        Column {
            Row(
                Modifier.fillMaxWidth()
                    .semantics(mergeDescendants = true) { stateDescription = stateLabel }
                    .clickable(role = Role.Button) { expanded = !expanded }
                    .heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                LobsterIcon(LobsterIconName.ChevronRight, 16.dp,
                    Modifier.graphicsLayer(rotationZ = if (expanded) 90f else 0f), tint = textColor)
                Text(part.title.ifBlank { L10n.source("详细内容") }, color = textColor,
                    style = if (tone == RemoteMarkdownTone.Process) LobsterConversationTypography.ProcessDisclosure
                        else LobsterConversationTypography.Disclosure)
            }
            if (expanded) {
                RemoteMarkdownParts(part.body, Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp), tone)
            }
        }
    }
}

@Composable
private fun RemoteMarkdownLeaf(
    source: String, modifier: Modifier = Modifier,
    tone: RemoteMarkdownTone = RemoteMarkdownTone.Primary, isStreaming: Boolean = false,
) {
    val parts = remember(source) { RemoteMarkdownCodeBlocks.parts(source) }
    if (parts.none { it is RemoteMarkdownCodeBlocks.Part.Code }) {
        RemoteMarkdownWithoutCode(source, modifier, tone, isStreaming)
        return
    }
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        parts.forEach { part ->
            when (part) {
                is RemoteMarkdownCodeBlocks.Part.Markdown -> if (part.source.isNotBlank())
                    RemoteMarkdownWithoutCode(part.source, tone = tone, isStreaming = isStreaming)
                is RemoteMarkdownCodeBlocks.Part.Code -> RemoteCodeBlock(part)
            }
        }
    }
}

@Composable
private fun RemoteMarkdownWithoutCode(
    source: String, modifier: Modifier = Modifier,
    tone: RemoteMarkdownTone = RemoteMarkdownTone.Primary, isStreaming: Boolean = false,
) {
    val parts = remember(source) { RemoteMarkdownTables.parts(source) }
    if (parts.none { it is RemoteMarkdownTables.Part.Table }) {
        RemoteMarkdownNativeLeaf(source, modifier, tone, isStreaming)
    } else {
        // Conflate live table revisions, like the native text renderer's queued parsing.
        // Always flush the complete source immediately when streaming finishes.
        val latest = rememberUpdatedState(source)
        var visible by remember { mutableStateOf(source) }
        LaunchedEffect(isStreaming) {
            if (isStreaming) snapshotFlow { latest.value }.conflate().collect { value ->
                visible = value
                delay(48)
            }
        }
        val shown = if (isStreaming) visible else source
        val shownParts = remember(shown) { RemoteMarkdownTables.parts(shown) }
        RemoteMarkdownTableParts(shown, shownParts, modifier, tone, isStreaming)
    }
}

@Composable
internal fun RemoteMarkdownNativeLeaf(
    source: String,
    modifier: Modifier = Modifier,
    tone: RemoteMarkdownTone = RemoteMarkdownTone.Primary,
    isStreaming: Boolean = false,
    typography: TextStyle? = null,
    textColor: Color? = null,
) {
    val context = LocalContext.current
    val dark = isLobsterInDarkTheme()
    val process = tone == RemoteMarkdownTone.Process
    val resolvedTextColor = (textColor ?: if (process) processTextColor() else conversationTextColor()).toArgb()
    val linkColor = (if (process) {
        if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
    } else MaterialTheme.colorScheme.primary).toArgb()
    val style = typography ?: if (process) LobsterConversationTypography.Process else LobsterConversationTypography.Body
    val textSizePx = with(LocalDensity.current) { style.fontSize.toPx() }
    val lineHeightPx = textSizePx * (style.lineHeight.value / style.fontSize.value)
    val names = LocalConversationFileNames.current
    val readable = LocalRemoteReadableFileNames.current
    val markwon = remember(context, textSizePx, tone, linkColor, dark, names, readable) {
        remoteMarkdownRenderer(context, textSizePx, tone, linkColor, dark, files = names, readable = readable)
    }
    val linkHandler = LocalConversationLinkHandler.current
    val cloudSnapshot = LocalCloudMessageSnapshot.current
    AndroidView(
        modifier = modifier.fillMaxWidth(),
        factory = { ctx ->
            RemoteStreamingTextView(ctx).apply {
                includeFontPadding = false
                setTextIsSelectable(true)
            }
        },
        onRelease = { view -> view.streaming.dispose() },
        update = { view ->
            view.conversationLinkHandler = linkHandler
            val renderKey = listOf(textSizePx, tone, resolvedTextColor, linkColor, dark, names, readable, style)
            if (view.appliedStyleKey != renderKey) {
                view.appliedStyleKey = renderKey
                view.setTextColor(resolvedTextColor)
                view.setLinkTextColor(linkColor)
                view.setTextSize(TypedValue.COMPLEX_UNIT_PX, textSizePx)
                view.typeface = LobsterTypography.typeface(style)
                // Match CSS line-height rather than multiplying Android font spacing.
                view.setLineSpacing((lineHeightPx - view.paint.fontSpacing).coerceAtLeast(0f), 1f)
            }
            view.streaming.submit(source, renderKey, markwon, isStreaming, showInitialSnapshot = cloudSnapshot)
        },
    )
}

private data class MarkwonCacheKey(
    val textSizeBits: Int,
    val tone: RemoteMarkdownTone,
    val linkColor: Int,
    val dark: Boolean,
    val tables: Boolean,
    val files: List<String>,
    val readable: Set<String>?,
    val width: Int,
)

private val markwonCache = object : LinkedHashMap<MarkwonCacheKey, Markwon>(16, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<MarkwonCacheKey, Markwon>?): Boolean = size > 12
}

internal fun remoteMarkdownRenderer(
    context: android.content.Context, textSizePx: Float, tone: RemoteMarkdownTone,
    linkColor: Int, dark: Boolean, tables: Boolean = true, files: List<String> = emptyList(), readable: Set<String>? = null,
): Markwon {
    val metrics = context.resources.displayMetrics
    val width = (metrics.widthPixels - 48 * metrics.density).toInt().coerceAtLeast(1)
    val cacheKey = MarkwonCacheKey(textSizePx.toBits(), tone, linkColor, dark, tables, files, readable, width)
    synchronized(markwonCache) { markwonCache[cacheKey]?.let { return it } }
    val appContext = context.applicationContext ?: context
    val process = tone == RemoteMarkdownTone.Process
    val created = Markwon.builder(appContext)
            .usePlugin(object : AbstractMarkwonPlugin() {
                override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
                    builder.linkResolver { view, link ->
                        if (tone == RemoteMarkdownTone.SettingsDocument) return@linkResolver
                        val handler = (view as? RemoteStreamingTextView)?.conversationLinkHandler
                            ?: generateSequence(view.parent) { it.parent }.filterIsInstance<NativeMarkdownTable>().firstOrNull()?.conversationLinkHandler
                        if (handler?.invoke(link) == true) return@linkResolver
                        val uri = Uri.parse(link).normalizeScheme()
                        if ((uri.scheme in setOf("http", "https") && !uri.host.isNullOrBlank()) || uri.scheme in setOf("tel", "mailto")) {
                            val action = when (uri.scheme) {
                                "tel" -> Intent.ACTION_DIAL
                                "mailto" -> Intent.ACTION_SENDTO
                                else -> Intent.ACTION_VIEW
                            }
                            val intent = Intent(action, uri).apply { if (action == Intent.ACTION_VIEW) addCategory(Intent.CATEGORY_BROWSABLE) }
                            val opened = try {
                                view.context.startActivity(intent)
                                true
                            } catch (_: ActivityNotFoundException) {
                                false
                            } catch (_: SecurityException) {
                                false
                            }
                            if (!opened) Toast.makeText(view.context, L10n.source("无法打开链接"), Toast.LENGTH_SHORT).show()
                        }
                    }
                }

                override fun configureTheme(builder: MarkwonTheme.Builder) {
                    builder.isLinkUnderlined(false)
                    builder.linkColor(linkColor)
                    builder.headingTypeface(if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        Typeface.create(Typeface.SANS_SERIF, 600, false)
                    } else Typeface.create("sans-serif-medium", Typeface.NORMAL))
                    builder.headingTextSizeMultipliers(if (process) floatArrayOf(1.12f, 1.06f, 1f, 1f, 1f, 1f)
                        else floatArrayOf(1.25f, 1.15f, 1.06f, 1f, 1f, 1f))
                    builder.headingBreakHeight(0)
                    if (tone != RemoteMarkdownTone.SettingsDocument) {
                        val density = appContext.resources.displayMetrics.density
                        builder.bulletWidth((textSizePx * .32f).toInt().coerceAtLeast(1))
                        builder.blockQuoteWidth((2 * density).toInt().coerceAtLeast(1))
                        builder.thematicBreakHeight(density.toInt().coerceAtLeast(1))
                    }
                }

                override fun configureSpansFactory(builder: MarkwonSpansFactory.Builder) {
                    if (tone == RemoteMarkdownTone.SettingsDocument) {
                        builder.setFactory(org.commonmark.node.Link::class.java) { _, _ -> null }
                        builder.setFactory(org.commonmark.node.Image::class.java) { _, _ -> null }
                    }
                    if (tone != RemoteMarkdownTone.SettingsDocument) {
                        val links = builder.requireFactory(org.commonmark.node.Link::class.java)
                        builder.setFactory(org.commonmark.node.Link::class.java) { config, props ->
                            val destination = io.noties.markwon.core.CoreProps.LINK_DESTINATION.get(props).orEmpty()
                            when (val target = conversationLink(destination, files)) {
                                ConversationLink.Blocked -> null
                                ConversationLink.External -> links.getSpans(config, props)
                                ConversationLink.Desktop -> if (readable != null) null else
                                    arrayOf(links.getSpans(config, props), ArtifactLinkChip(dark, target, width))
                                else -> arrayOf(links.getSpans(config, props), ArtifactLinkChip(dark, target, width,
                                    ready = target is ConversationLink.File && (readable == null || files[target.index] in readable)))
                            }
                        }
                    }
                    builder.setFactory(StrongEmphasis::class.java) { _, _ ->
                        RemoteMarkdownEmphasisSpan(if (process) 500 else 600)
                    }
                }
            })
            .usePlugin(RemoteCodeBackgroundPlugin(appContext.resources.displayMetrics.density, dark))
            .usePlugin(RemoteCodeHighlightPlugin(dark))
            .usePlugin(MarkwonInlineParserPlugin.create())
            .apply { if (tables) usePlugin(TablePlugin.create(
                io.noties.markwon.ext.tables.TableTheme.buildWithDefaults(appContext)
                    .tableBorderColor(if (dark) 0x17ffffff else android.graphics.Color.parseColor("#eceef3"))
                    .tableHeaderRowBackgroundColor(0x00ffffff)
                    // Zero means “default stripe” in Markwon; transparent white disables it.
                    .tableOddRowBackgroundColor(0x00ffffff)
                    .tableEvenRowBackgroundColor(android.graphics.Color.TRANSPARENT)
                    .tableCellPadding((textSizePx * 0.68f).toInt()).build())) }
            .usePlugin(JLatexMathPlugin.create(textSizePx,
                JLatexMathPlugin.BuilderConfigure { builder -> builder.inlinesEnabled(true) }))
            .build()
    synchronized(markwonCache) { markwonCache[cacheKey] = created }
    return created
}
