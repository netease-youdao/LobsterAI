package com.youdao.lobsterai

import android.content.Context
import android.text.format.Formatter
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun storageText(zh: String, en: String, language: AppLanguage) =
    if (language == AppLanguage.SIMPLIFIED_CHINESE) zh else en
internal enum class StorageCategory { CONVERSATIONS, FILES, TEMPORARY, LOGS, CACHES }

private fun maintainProfileCache(context: Context, category: StorageCategory, remove: Boolean, databaseName: String): Long =
    if (category == StorageCategory.CONVERSATIONS) {
        RemoteSessionCache(context, databaseName).use { it.maintainConversations(remove) }
    } else {
        require(category == StorageCategory.FILES || category == StorageCategory.TEMPORARY)
        StorageFileMaintenance.maintain(context.cacheDir, category == StorageCategory.TEMPORARY, remove)
            .also { check(it.failures == 0) }.bytes
    }

@Composable
internal fun ProfileClearCacheRow(language: AppLanguage, beforeClear: () -> Unit) {
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val categories = remember { listOf(StorageCategory.CONVERSATIONS, StorageCategory.FILES, StorageCategory.TEMPORARY) }
    var sizes by remember { mutableStateOf<Map<StorageCategory, Long?>>(emptyMap()) }
    var confirming by remember { mutableStateOf(false) }
    var scanning by remember { mutableStateOf(true) }
    var clearing by remember { mutableStateOf(false) }
    var revision by remember { mutableIntStateOf(0) }
    fun label(zh: String, en: String) = storageText(zh, en, language)
    fun format(size: Long?) = size?.let { Formatter.formatShortFileSize(context, it).replace("kB", "KB") } ?: "—"
    LaunchedEffect(revision) {
        scanning = true
        sizes = withContext(Dispatchers.IO) {
            categories.associateWith { runCatching { maintainProfileCache(context, it, false, "remote-v1.sqlite") }.getOrNull() }
        }
        scanning = false
    }
    val total = sizes.takeIf { it.size == categories.size && it.values.none { size -> size == null } }?.values?.filterNotNull()?.sum()
    val title = label("清理缓存", "Clear cache")
    ProfileMenuRow(title, LobsterIconName.Trash, value = if (clearing) label("正在清理…", "Clearing…") else format(total),
        showChevron = false, onClick = if (clearing) null else ({ confirming = true; revision++ }))
    if (confirming) {
        ProfileCacheDialog(title, language, categories, sizes, total, scanning, ::format, onRetry = { revision++ },
            onCancel = { confirming = false }, onConfirm = {
                confirming = false
                clearing = true
                beforeClear()
                val operation = AppAnalytics.begin(RLogAction.STORAGE, "operation" to "clear", "category" to "caches")
                scope.launch {
                    try {
                        val sizesCleared = withContext(Dispatchers.IO) {
                            categories.map { runCatching { maintainProfileCache(context, it, true, "remote-v1.sqlite") } }
                        }
                        val failed = sizesCleared.any { it.isFailure }
                        val message = if (failed) label("部分内容未能清理，请重试。", "Some data could not be cleared. Please retry.")
                            else {
                                val freed = format(sizesCleared.sumOf { it.getOrThrow() })
                                label("已清理 ${freed}（对话、文件及临时缓存）", "Cleaned $freed (conversation, file & temp cache)")
                            }
                        operation.record("end", if (failed) "partial" else "success")
                        android.widget.Toast.makeText(context, message, android.widget.Toast.LENGTH_SHORT).show()
                    } finally { clearing = false; revision++ }
                }
            })
    }
}

@Composable
private fun ProfileCacheDialog(title: String, language: AppLanguage, categories: List<StorageCategory>,
    sizes: Map<StorageCategory, Long?>, total: Long?, scanning: Boolean, format: (Long?) -> String,
    onRetry: () -> Unit, onCancel: () -> Unit, onConfirm: () -> Unit) {
    fun text(zh: String, en: String) = storageText(zh, en, language)
    val colors = drawerPalette()
    val scanFailed = !scanning && total == null
    val empty = !scanning && total == 0L
    LobsterCenteredDialog(onCancel, PaddingValues(20.dp), dimAmount = if (isLobsterInDarkTheme()) null else .36f) {
        val stacked = maxWidth < 300.dp || LocalDensity.current.fontScale >= 1.4f
        Column(Modifier.widthIn(max = 352.dp).fillMaxWidth().heightIn(max = maxHeight)
            .profileCard(26).verticalScroll(rememberScrollState()).padding(22.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(title, Modifier.semantics { heading() }, color = colors.primary, style = LobsterTypography.NavigationTitle)
            val summary = when {
                scanning -> text("正在计算缓存大小，清理范围包含以下本机数据：", "Calculating cache size. Clearing covers the following local data:")
                scanFailed -> text("部分缓存大小未能读取。", "Some cache sizes could not be read.")
                empty -> text("当前暂无可清理的本机缓存，以下数据产生后可在此清理：", "No local cache to clear right now. The following data can be cleared here when stored:")
                else -> text("将清理以下本机缓存，共可释放 ${format(total)}：", "Clears the following local cache data (${format(total)} total):")
            }
            Text(summary, color = colors.secondary, style = LobsterTypography.SecondaryBody)
            Column(Modifier.fillMaxWidth().background(profileCanvas(), RoundedCornerShape(14.dp)).padding(horizontal = 14.dp)) {
                val names = listOf(text("对话缓存", "Conversation cache"), text("文件缓存", "File cache"), text("临时文件", "Temporary files"))
                val hints = listOf(text("本机保存的对话消息与执行记录，再次查看需重新同步", "Locally cached messages and run records; re-syncs when reopened"),
                    text("任务产物与会话附件的本地副本，清理后需重新下载", "Local copies of task outputs and attachments; re-downloads when needed"),
                    text("已失效的分享、反馈打包与媒体中转文件", "Expired share, feedback upload, and media transfer files"))
                categories.forEachIndexed { index, category ->
                    if (index > 0) HorizontalDivider(thickness = .5.dp, color = colors.separator)
                    Column(Modifier.padding(vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Row(Modifier.fillMaxWidth()) {
                            Text(names[index], Modifier.weight(1f), color = colors.primary, style = LobsterTypography.Emphasis)
                            Text(if (scanning) "…" else format(sizes[category]), color = colors.secondary, style = LobsterTypography.Caption.copy(fontSize = 13.5.sp))
                        }
                        Text(hints[index], color = colors.secondary, style = LobsterTypography.Caption)
                    }
                }
            }
            Text(text("不会删除云端与远端记录、登录状态、草稿及待发送内容。", "Cloud and remote records, sign-in state, drafts, and pending content are preserved."),
                color = colors.tertiary, style = LobsterTypography.Caption)
            val cancel: @Composable (Modifier) -> Unit = { modifier ->
                FilledTonalButton(onClick = onCancel, modifier = modifier.heightIn(min = 46.dp),
                    colors = ButtonDefaults.filledTonalButtonColors(containerColor = if (isLobsterInDarkTheme())
                        LobsterColors.DarkModalButtonSurface else LobsterColors.ModalButtonSurface,
                        contentColor = colors.primary)) { Text(text("取消", "Cancel"), style = LobsterTypography.ButtonLabel) }
            }
            val primary: @Composable (Modifier) -> Unit = { modifier ->
                val action = if (empty) onCancel else if (scanFailed) onRetry else onConfirm
                val label = if (empty) text("知道了", "Got it") else if (scanFailed) text("重试", "Retry") else text("确认清理", "Clear Cache")
                Button(onClick = action, modifier = modifier.heightIn(min = 46.dp), colors = primaryActionButtonColors()) { Text(label, style = LobsterTypography.ButtonLabel) }
            }
            when {
                scanning -> cancel(Modifier.fillMaxWidth())
                empty -> primary(Modifier.fillMaxWidth())
                else -> if (stacked) {
                    primary(Modifier.fillMaxWidth())
                    cancel(Modifier.fillMaxWidth())
                } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    cancel(Modifier.weight(1f))
                    primary(Modifier.weight(1f))
                }
            }
        }
    }
}

@Composable
internal fun StorageSpaceScreen(context: Context, language: AppLanguage, modifier: Modifier = Modifier,
    onBusy: (Boolean) -> Unit = {}, onClearConversations: () -> Unit = {},
    databaseName: String = "remote-v1.sqlite", maintainLogs: (Boolean) -> Long = FeedbackDiagnostics::maintain) {
    val scope = rememberCoroutineScope()
    var sizes by remember { mutableStateOf<Map<StorageCategory, Long?>>(emptyMap()) }
    var busy by remember { mutableStateOf(false) }
    var confirmation by remember { mutableStateOf<StorageCategory?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    fun text(zh: String, en: String) = storageText(zh, en, language)
    fun bytes(value: Long?) = value?.let { if (it == 0L) "0 B" else Formatter.formatShortFileSize(context, it).replace("kB", "KB") }
        ?: if (busy) text("正在计算…", "Calculating…") else text("暂不可用", "Unavailable")
    suspend fun scan() {
        sizes = withContext(Dispatchers.IO) {
            mapOf(
                StorageCategory.CONVERSATIONS to runCatching { maintainProfileCache(context, StorageCategory.CONVERSATIONS, false, databaseName) }.getOrNull(),
                StorageCategory.FILES to runCatching { maintainProfileCache(context, StorageCategory.FILES, false, databaseName) }.getOrNull(),
                StorageCategory.TEMPORARY to runCatching { maintainProfileCache(context, StorageCategory.TEMPORARY, false, databaseName) }.getOrNull(),
                StorageCategory.LOGS to runCatching { maintainLogs(false) }.getOrNull())
        }
    }
    fun refresh() {
        if (busy) return
        busy = true; onBusy(true)
        scope.launch { try { scan() } finally { busy = false; onBusy(false) } }
    }
    fun clear(category: StorageCategory) {
        // Admit on the UI thread before launching: rapid taps must not queue two cleanups.
        if (busy) return
        val analytics = AppAnalytics.begin(RLogAction.STORAGE, "operation" to "clear", "category" to category.name.lowercase(java.util.Locale.ROOT))
        busy = true; onBusy(true); message = null
        scope.launch {
        var partial = false
        try {
            if (category == StorageCategory.CONVERSATIONS || category == StorageCategory.CACHES) onClearConversations()
            val removed = withContext(Dispatchers.IO) {
                var total = 0L
                if (category == StorageCategory.CONVERSATIONS || category == StorageCategory.CACHES)
                    total += RemoteSessionCache(context, databaseName).use { it.maintainConversations(true) }
                if (category == StorageCategory.FILES || category == StorageCategory.CACHES) {
                    val result = StorageFileMaintenance.maintain(context.cacheDir, false, true)
                    partial = result.failures > 0
                    check(result.failures == 0); total += result.bytes
                }
                if (category == StorageCategory.TEMPORARY || category == StorageCategory.CACHES) {
                    val result = StorageFileMaintenance.maintain(context.cacheDir, true, true)
                    partial = result.failures > 0
                    check(result.failures == 0); total += result.bytes
                }
                if (category == StorageCategory.LOGS) total += maintainLogs(true)
                total
            }
            analytics.success()
            message = text("已清理 ", "Cleaned ") + bytes(removed)
        } catch (_: Exception) { analytics.record("end", if (partial) "partial" else "failed"); message = text("部分内容未能清理，请重试。", "Some data could not be cleared. Please retry.") }
        finally { try { scan() } finally { busy = false; onBusy(false) } }
    } }
    LaunchedEffect(Unit) { refresh() }
    val dark = isLobsterInDarkTheme()
    val surface = if (dark) LobsterColors.DarkSurface else LobsterColors.Surface
    val elevated = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val primary = if (dark) LobsterColors.DarkPrimaryText else LobsterColors.PrimaryText
    val secondary = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val separator = drawerPalette().separator
    val cacheKinds = listOf(StorageCategory.CONVERSATIONS, StorageCategory.FILES, StorageCategory.TEMPORARY)
    val cacheBytes = if (cacheKinds.all { sizes[it] != null }) cacheKinds.sumOf { sizes[it]!! } else null
    val total = cacheBytes?.let { cache -> sizes[StorageCategory.LOGS]?.let { it + cache } }
    fun title(category: StorageCategory) = when (category) {
        StorageCategory.CONVERSATIONS -> text("对话缓存", "Conversation cache")
        StorageCategory.FILES -> text("文件缓存", "File cache")
        StorageCategory.TEMPORARY -> text("临时文件", "Temporary files")
        StorageCategory.LOGS -> text("诊断日志", "Diagnostic logs")
        StorageCategory.CACHES -> text("清理全部缓存", "Clear all caches")
    }
    Column(modifier.fillMaxSize().background(surface).verticalScroll(rememberScrollState()).navigationContentInset(),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(24.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(text("可清理空间", "Available to clean"), style = LobsterTypography.SecondaryBody, color = secondary)
                Text(bytes(total), style = LobsterTypography.DisplayTitle, color = primary, modifier = Modifier.testTag("storage.total"))
                Text(text("仅统计此 App 在本机可安全清理的数据，不含应用安装包。", "Only app data that can be safely cleaned on this device, excluding the app itself."), style = LobsterTypography.Caption, color = secondary)
            }
            @Composable fun row(category: StorageCategory, detail: String) {
                Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    @Composable fun heading() { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(title(category), style = LobsterTypography.Body, color = primary)
                        Text(bytes(sizes[category]), style = LobsterTypography.SectionTitle, color = primary)
                    } }
                    @Composable fun action() {
                        val enabled = !busy && (sizes[category] ?: 0) > 0
                        val label = if (category == StorageCategory.LOGS) text("清除", "Clear") else text("清理", "Clear")
                        TextButton(onClick = { confirmation = category }, enabled = enabled,
                            contentPadding = PaddingValues(0.dp),
                            colors = ButtonDefaults.textButtonColors(contentColor = primary, disabledContentColor = primary),
                            modifier = Modifier.widthIn(min = 60.dp).heightIn(min = 48.dp)
                                .alpha(if (enabled) 1f else 0.4f).testTag("storage.clear.${category.name}")
                                .semantics { contentDescription = title(category) + " " + label }) {
                            Text(label, Modifier.clip(RoundedCornerShape(50)).background(surface)
                                .padding(horizontal = 16.dp, vertical = 6.dp), style = LobsterTypography.SecondaryBody)
                        }
                    }
                    if (LocalDensity.current.fontScale > 1.3f) { heading(); action() }
                    else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp), verticalAlignment = Alignment.CenterVertically) { Box(Modifier.weight(1f)) { heading() }; action() }
                    Text(detail, style = LobsterTypography.SecondaryBody, color = secondary)
                }
            }
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(elevated)) {
                row(StorageCategory.CONVERSATIONS, text("本机保存的消息和执行记录。清理后，再次查看时需重新同步。", "Locally saved messages and execution records. Opening a conversation again requires syncing."))
                HorizontalDivider(Modifier.padding(horizontal = 20.dp), color = separator)
                row(StorageCategory.FILES, text("任务产物和会话附件的本地副本。清理后需要重新下载，可能需要对应设备在线且原文件仍可用。", "Local copies of task outputs and conversation attachments. Downloading again may require the source device to be online and the original file to remain available."))
                HorizontalDivider(Modifier.padding(horizontal = 20.dp), color = separator)
                row(StorageCategory.TEMPORARY, text("已失效的分享和反馈打包文件。", "Expired sharing and feedback upload files."))
            }
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(elevated)) {
                row(StorageCategory.LOGS, text("用于排查连接和运行问题。自动轮转，保留期限为 7 天。", "Used to troubleshoot connection and runtime issues. Automatically rotated with a 7-day retention policy."))
            }
            Button(onClick = { confirmation = StorageCategory.CACHES }, enabled = !busy && (cacheBytes ?: 0) > 0,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("storage.clearCaches"),
                colors = primaryActionButtonColors(), shape = RoundedCornerShape(12.dp)) {
                Text(title(StorageCategory.CACHES) + (cacheBytes?.let { " · " + bytes(it) } ?: ""), style = LobsterTypography.ButtonLabel)
            }
            if (busy) Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                LobsterActivityIndicator()
                Text(text("正在处理…", "Working…"), style = LobsterTypography.SecondaryBody, color = primary)
            }
            message?.let { Text(it, style = LobsterTypography.SecondaryBody, modifier = Modifier.testTag("storage.result"), color = primary) }
            if (!busy && total == null) {
                Text(text("部分空间暂时无法统计，请重试。", "Some storage could not be measured. Please try again."),
                    style = LobsterTypography.SecondaryBody, color = primary)
                TextButton(onClick = ::refresh, modifier = Modifier.heightIn(min = 48.dp)) { Text(text("重新加载", "Reload")) }
            }
        }
    }
    confirmation?.let { category ->
        val detail = when (category) {
            StorageCategory.CONVERSATIONS -> text("清理本机对话缓存，不删除远端记录。再次查看时需重新同步。", "Clear local conversation cache without deleting remote records. Viewing it again requires syncing.")
            StorageCategory.CACHES -> text("清理本机对话和文件缓存。远端记录、草稿和待发送内容不受影响。", "Clear local conversation and file caches. Remote records, drafts and pending content are preserved.")
            StorageCategory.FILES -> text("清理后，文件需重新下载。草稿和待发送内容不受影响。", "Files will need to be downloaded again. Drafts and pending content are preserved.")
            StorageCategory.TEMPORARY -> text("将清理已失效的临时文件，不影响正常使用。", "Expired temporary files will be cleared without affecting normal use.")
            StorageCategory.LOGS -> text("清除后将无法查看已有日志，可能影响问题排查。", "Clearing existing logs may affect troubleshooting.")
        }
        LobsterCompactConfirmationDialog(
            title = when (category) {
                StorageCategory.CONVERSATIONS -> text("清理对话缓存", "Clear conversation cache")
                StorageCategory.LOGS -> text("清除日志", "Clear logs")
                StorageCategory.CACHES -> title(category)
                else -> text("清理缓存", "Clear cache")
            },
            cancelTitle = text("取消", "Cancel"),
            confirmTitle = if (category == StorageCategory.LOGS) text("清除", "Clear") else text("清理", "Clear"),
            onCancel = { confirmation = null }, onConfirm = { confirmation = null; clear(category) }) {
            Text(detail, Modifier.fillMaxWidth(), style = LobsterTypography.SecondaryBody.copy(
                fontSize = 13.sp, lineHeight = 20.sp, textAlign = androidx.compose.ui.text.style.TextAlign.Center),
                color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
