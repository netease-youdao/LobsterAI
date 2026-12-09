package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.unit.dp
import java.net.URI
import java.net.URLDecoder

internal object ConversationDeliverables {
    private val process = Regex("""(?:^|[-_\s.])(?:readme|changelog|todo|notes?|memo|plan|outline|draft|scratch|progress|wip|tmp|temp|intermediate|storyboard|prompts?|worklog|devlog|debug|logs?)(?:$|[-_\s.\d])|项目记录|工作记录|执行记录|任务记录|开发记录|修改记录|操作记录|过程记录|草稿|大纲|提纲|备忘|日志|暂存|中间稿|初稿""", RegexOption.IGNORE_CASE)
    private val index = setOf("index.html", "index.htm")
    fun decoded(value: String): String = runCatching { URLDecoder.decode(value.replace("+", "%2B"), "UTF-8") }.getOrDefault(value)

    fun <T> partition(items: List<T>, reply: String, name: (T) -> String): Pair<List<T>, List<T>> {
        val primary = items.toMutableList()
        val text = decoded(reply).lowercase()
        fun base(item: T) = name(item).substringAfterLast('/').lowercase()
        fun ext(item: T) = base(item).substringAfterLast('.', "")
        fun auxiliaryDeliverable(item: T) = deliverableKind(base(item)) in setOf("代码", "文本") || ext(item) in setOf("md", "mdx", "markdown")
        fun richDeliverable(item: T) = !auxiliaryDeliverable(item) && deliverableKind(base(item)) != "文件"
        fun mentioned(item: T): Boolean {
            val file = base(item)
            return file.length >= 4 && '.' in file && Regex("(?<![a-z0-9_-])" + Regex.escape(file) + "(?![a-z0-9_-])").containsMatchIn(text)
        }
        fun demote(predicate: (T) -> Boolean) {
            val keep = primary.filterNot(predicate)
            if (keep.isNotEmpty()) { primary.clear(); primary.addAll(keep) }
        }
        if (primary.size > 1) {
            demote { !mentioned(it) }
            if (primary.any { base(it) in index }) demote { ext(it) in setOf("html", "htm") && base(it) !in index && !mentioned(it) }
            val finished = primary.any { richDeliverable(it) && !process.containsMatchIn(base(it).substringBeforeLast('.')) }
            demote { process.containsMatchIn(base(it).substringBeforeLast('.')) && (finished || !mentioned(it)) }
            if (primary.any { richDeliverable(it) }) demote { auxiliaryDeliverable(it) && !mentioned(it) }
        }
        return primary to items.filterNot { it in primary }
    }
}

internal val LocalImageGridTile = compositionLocalOf { false }
internal val LocalCompactFileCard = compositionLocalOf { false }

@Composable
internal fun <T> DeliverableRows(items: List<T>, reply: String, name: (T) -> String,
    isImage: (T) -> Boolean, image: @Composable (T) -> Unit, card: @Composable (T) -> Unit) {
    val (images, files) = items.partition(isImage)
    val (primary, process) = remember(files, reply) { ConversationDeliverables.partition(files, reply, name) }
    var moreImages by remember(images) { mutableStateOf(false) }
    var expanded by remember(items) { mutableStateOf(false) }
    var showProcess by remember(items) { mutableStateOf(false) }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (images.size == 1) image(images.single())
        else if (images.isNotEmpty()) {
            val visible = if (moreImages) images else images.take(4)
            Column(Modifier.widthIn(max = 360.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                visible.chunked(2).forEach { row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        row.forEach { item ->
                            Box(Modifier.weight(1f).aspectRatio(1f), contentAlignment = Alignment.Center) {
                                CompositionLocalProvider(LocalImageGridTile provides true) { image(item) }
                                if (!moreImages && item == visible.last() && images.size > visible.size)
                                    Box(Modifier.matchParentSize().clip(RoundedCornerShape(12.dp)).background(Color.Black.copy(alpha = .45f)).clickable { moreImages = true },
                                        contentAlignment = Alignment.Center) {
                                        Text("+" + (images.size - visible.size), color = Color.White, style = LobsterTypography.Emphasis)
                                    }
                            }
                        }
                        if (row.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
        (if (expanded) primary else primary.take(3)).forEach { card(it) }
        if (primary.size > 3) Row(Modifier.clickable { expanded = !expanded }.padding(horizontal = 8.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (expanded) L10n.source("收起") else L10n.source("展开其余 %d 个文件").format(primary.size - 3),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
            LobsterDisclosureIcon(expanded, color = drawerPalette().secondary)
        }
        if (process.isNotEmpty()) Row(Modifier.clickable { showProcess = !showProcess }.padding(vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
            LobsterIcon(if (showProcess) LobsterIconName.ChevronDown else LobsterIconName.ChevronRight, 10.5.dp, tint = drawerPalette().secondary)
            Text(if (process.size == 1) L10n.source("过程文件（1 个）") else L10n.source("过程文件（%d 个）").format(process.size),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
        }
        if (showProcess) CompositionLocalProvider(LocalCompactFileCard provides true) { process.forEach { card(it) } }
    }
}

internal sealed interface ConversationLink {
    data class File(val index: Int) : ConversationLink
    object Desktop : ConversationLink
    object CopyAddress : ConversationLink
    object External : ConversationLink
    object Blocked : ConversationLink
}

internal fun conversationLink(raw: String, names: List<String>): ConversationLink {
    if (raw.isBlank() || raw.startsWith('#')) return ConversationLink.Blocked
    val path = raw.replace('\\', '/')
    val uri = runCatching { URI(path.replace(" ", "%20")) }.getOrNull()
    val scheme = uri?.scheme?.lowercase()
    if (scheme == "http" || scheme == "https") {
        val host = uri.host?.lowercase() ?: return ConversationLink.Blocked
        return if (host == "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host == "127.0.0.1" ||
            host == "[::1]" || host == "0.0.0.0") ConversationLink.CopyAddress else ConversationLink.External
    }
    if (scheme == "mailto" || scheme == "tel") return ConversationLink.External
    val local = scheme in setOf(null, "file", "localfile", "sandbox") || Regex("^[A-Za-z]:/").containsMatchIn(path)
    if (!local) return ConversationLink.Blocked
    val base = ConversationDeliverables.decoded(path.substringBefore('#').substringBefore('?')).substringAfterLast('/')
    val index = names.indices.singleOrNull { base.isNotBlank() && names[it].substringAfterLast('/').equals(base, true) }
    return index?.let { ConversationLink.File(it) } ?: ConversationLink.Desktop
}

internal fun inlineDeliverable(name: String?, mime: String?, size: Long?): Boolean {
    if (size != null && size !in 0..10_485_760L) return false
    return name.orEmpty().substringAfterLast('.').lowercase() in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif") ||
        (mime.orEmpty().startsWith("image/", true) && listOf("svg", "tiff", "icon").none { mime.orEmpty().contains(it, true) })
}

internal fun deliverableKind(name: String, mimeType: String? = null): String = when (name.substringAfterLast('.', "").lowercase()) {
    "xls", "xlsx", "csv", "tsv", "ods" -> "电子表格"
    "ppt", "pptx", "odp" -> "幻灯片"
    "doc", "docx", "md", "markdown", "mdx", "pdf", "rtf", "odt", "pages", "numbers", "key" -> "文档"
    "html", "htm" -> "网页"
    "png", "jpg", "jpeg", "gif", "bmp", "webp", "heic", "heif", "svg", "avif", "tiff", "tif", "ico" -> "图片"
    "mov", "mp4", "m4v", "webm", "avi", "mkv", "wmv", "flv" -> "视频"
    "mp3", "wav", "m4a", "aac", "ogg", "opus", "flac", "wma" -> "音频"
    "zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz" -> "压缩包"
    "txt", "json", "jsonc", "json5", "yaml", "yml", "ini", "log", "cfg", "conf", "toml", "properties", "patch", "diff", "env", "gitignore", "gitattributes", "dockerignore", "editorconfig", "npmrc", "lock", "srt", "vtt" -> "文本"
    "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx", "py", "pyi", "pyw", "java", "go", "rs", "c", "cpp", "cc", "cxx", "h", "hpp", "cs", "kt", "swift", "rb", "css", "scss", "sh", "sql", "xml", "php", "sass", "less", "plist", "bash", "zsh", "fish", "ps1", "bat", "cmd", "kts", "lua", "r", "scala", "dart",
    "graphql", "gql", "proto", "vue", "svelte", "astro", "tf", "hcl", "cmake", "gradle", "groovy", "zig", "m", "mm" -> "代码"
    else -> when (name.substringAfterLast('/').lowercase()) {
        "dockerfile", "makefile", "gnumakefile", "gemfile", "rakefile", "podfile" -> "代码"
        "readme", "changelog", "contributing" -> "文档"
        else -> when (val mime = mimeType?.substringBefore(';')?.trim()?.lowercase().orEmpty()) {
            "text/markdown", "application/pdf" -> "文档"
            "text/html" -> "网页"
            "application/json" -> "文本"
            else -> when (mime.substringBefore('/')) {
                "image" -> "图片"
                "video" -> "视频"
                "audio" -> "音频"
                "text" -> "文本"
                else -> "文件"
            }
        }
    }
}

private val standaloneLinkParser = org.commonmark.parser.Parser.builder().build()

/** Remove duplicate file-only lines when the reply has other text. Preserve fenced and indented code. */
internal fun trimDeliverableLinks(source: String, files: List<String>): String {
    if (files.isEmpty() || '\n' !in source) return source
    var fence: Char? = null
    var length = 0
    var prose = false
    val lines = source.lines()
    val keep = lines.filter { line ->
        val trimmed = line.trim()
        val first = trimmed.firstOrNull()
        if (first == '`' || first == '~') {
            val count = trimmed.takeWhile { it == first }.length
            if (count >= 3) {
                if (fence == null) { fence = first; length = count }
                else if (first == fence && count >= length && trimmed.drop(count).isBlank()) fence = null
                return@filter true
            }
        }
        if (fence != null || line.startsWith("    ") || line.startsWith('\t')) return@filter true
        val destination = when {
            trimmed.startsWith("MEDIA:") -> trimmed.removePrefix("MEDIA:").trim()
            trimmed.startsWith("[") || trimmed.startsWith("<") -> {
                val paragraph = standaloneLinkParser.parse(trimmed).firstChild
                val link = paragraph?.firstChild as? org.commonmark.node.Link
                link?.takeIf { it.next == null && paragraph.next == null }?.destination
            }
            else -> null
        }
        val duplicate = destination != null && conversationLink(destination, files) is ConversationLink.File
        if (!duplicate && trimmed.isNotEmpty()) prose = true
        !duplicate
    }
    return if (prose && keep.size < lines.size) keep.joinToString("\n").trimEnd() else source
}
