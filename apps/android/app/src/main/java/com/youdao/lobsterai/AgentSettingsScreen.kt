package com.youdao.lobsterai

import android.content.Context
import android.util.Log
import android.os.SystemClock
import androidx.activity.compose.BackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.*
import org.json.JSONObject
import org.json.JSONArray
import java.time.Instant
import java.util.UUID

internal data class AgentSettingsRequest(
    val owner: String, val deviceId: String, val agentId: String, val name: String, val icon: String?,
    val metadata: RemoteHomeMetadata?, val sourceSessionId: String? = null, val entryId: String = java.util.UUID.randomUUID().toString(),
    val deviceName: String? = null, val deviceOnline: Boolean? = null,
) {
    val isMainAgent: Boolean get() = agentId == "main" || metadata?.agents?.defaultAgentId == agentId ||
        metadata?.agents?.items?.firstOrNull { it.id == agentId }?.isMainAgent == true
}

internal enum class RemoteAgentSettingsSection(val wire: String, val title: String, val icon: LobsterIconName) {
    MODEL("model", "默认模型", LobsterIconName.Model),
    COLLABORATION("collaboration", "协作成员", LobsterIconName.Users),
    IDENTITY("identity", "助手身份", LobsterIconName.DocumentText),
    MEMORY("memory", "助手记忆", LobsterIconName.Brain),
    USER("userProfile", "关于你", LobsterIconName.UserFilled)
}

private enum class SavedSettingsRefresh { READING, RETRYING, FAILED }

internal data class AgentSettingsModelEditor(
    val models: List<RemoteModelCatalogItem>, val key: String, val thinking: String?,
    val inherited: Boolean, val cancel: () -> Unit, val save: (String, String?) -> Unit,
)

private fun recordAgentSettings(event: String, section: String, reason: String? = null, status: Int? = null) {
    val code = reason?.takeIf { it.length in 1..64 && it.all { ch -> ch in 'A'..'Z' || ch in '0'..'9' || ch == '_' } }
    Log.i("LobsterRenderer", "agent_settings event=$event section=$section reason=${code ?: "none"} http=${status ?: 0}")
}

/** Settings snapshots and binding identifiers stay in memory. */
@Composable
internal fun AgentSettingsScreen(request: AgentSettingsRequest, language: AppLanguage, close: () -> Unit,
    client: AgentSettingsClient? = null,
    onDetailVisibilityChanged: (Boolean) -> Unit = {},
    handlesRootBack: Boolean = true,
    modelPicker: @Composable (AgentSettingsModelEditor) -> Unit = {},
) {
    fun t(value: String) = L10n.source(value, language)
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var active by remember { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    var sectionName by rememberSaveable(request.entryId) { mutableStateOf<String?>(null) }
    var directOverview by rememberSaveable(request.entryId) { mutableStateOf(false) }
    var autoEdit by rememberSaveable(request.entryId) { mutableStateOf(false) }
    val shownSection = sectionName.takeUnless { directOverview }
    SideEffect { onDetailVisibilityChanged(shownSection != null) }
    DisposableEffect(request.entryId) { onDispose { onDetailVisibilityChanged(false) } }
    val section = RemoteAgentSettingsSection.entries.firstOrNull { it.wire == sectionName }
    val readSection = section
    val previews = remember(request.entryId, client) { mutableStateMapOf<String, AgentSettingsSnapshot>() }
    var refresh by remember { mutableIntStateOf(0) }
    var models by remember(request.entryId) {
        mutableStateOf(request.metadata?.models.orEmpty().ifEmpty { request.metadata?.input?.models.orEmpty() })
    }
    var fetchingModels by remember { mutableStateOf(false) }
    var content by remember(request.entryId) { mutableStateOf<JSONObject?>(null) }
    var contentSection by remember(request.entryId) { mutableStateOf<String?>(null) }
    var displayDeadline by remember(request.entryId) { mutableStateOf<Long?>(null) }
    var directEditable by remember(request.entryId) { mutableStateOf(false) }
    var conversationEditable by remember(request.entryId) { mutableStateOf(false) }
    var waitingForAccess by remember(request.entryId) { mutableStateOf(false) }
    var readBinding by remember(request.entryId) { mutableStateOf<JSONObject?>(null) }
    var editingRevision by remember(request.entryId, sectionName) { mutableStateOf<String?>(null) }
    var editing by remember(request.entryId, sectionName) { mutableStateOf(false) }
    var savingSection by remember(request.entryId) { mutableStateOf<String?>(null) }
    val saving = savingSection != null
    var saveMessage by remember(request.entryId) { mutableStateOf<String?>(null) }
    var saveNeedsCheck by remember(request.entryId, sectionName) { mutableStateOf(false) }
    var savedRefresh by remember(request.entryId) { mutableStateOf<SavedSettingsRefresh?>(null) }
    var deferredSavedSection by remember(request.entryId) { mutableStateOf<String?>(null) }
    val pendingWrites = remember(request.entryId) { mutableStateMapOf<String, String>() }
    val scope = rememberCoroutineScope()
    val reader = remember(request.entryId, client, refresh) { AgentSettingsReader(scope) }
    DisposableEffect(reader) { onDispose { reader.clear() } }
    var failure by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    fun refreshAppliedSection(key: String) {
        if (sectionName == null) {
            directOverview = true
            sectionName = key
        }
        savedRefresh = SavedSettingsRefresh.READING
        saveMessage = "设置已保存"
        refresh++
    }
    fun openSection(item: RemoteAgentSettingsSection) {
        if (sectionName == item.wire) {
            // A new direct launch must wait for its own read before opening the editor.
            content = null
            refresh++
        }
        saveNeedsCheck = false
        savedRefresh = null
        saveMessage = null
        failure = null
        directOverview = item == RemoteAgentSettingsSection.MODEL || item == RemoteAgentSettingsSection.COLLABORATION
        autoEdit = directOverview
        sectionName = item.wire
    }
    fun dismissEditor() {
        editing = false
        editingRevision = null
        if (directOverview) {
            directOverview = false
            sectionName = null
        }
    }
    fun back() {
        if (shownSection != null && section != null) {
            recordAgentSettings("detail_back", section.wire)
            editing = false
            directOverview = false; autoEdit = false; sectionName = null
            savedRefresh = null
            saveMessage = null
            deferredSavedSection?.let {
                deferredSavedSection = null
                refreshAppliedSection(it)
            }
        } else {
            content = null
            close()
        }
    }
    fun saveOrCheck(value: JSONObject? = null) {
        val target = section ?: return
        val source = client ?: return
        val sectionKey = target.wire
        val pending = pendingWrites[sectionKey]
        val revision = content?.optString("revision")
        val validUntil = displayDeadline ?: 0L
        val binding = readBinding
        if (!active || saving || (pending == null && (value == null || revision.isNullOrBlank() || binding == null))) return
        val analytics = if (pending == null) AppAnalytics.begin(RLogAction.AGENT_SETTINGS,
            "operation" to "save", "section" to sectionKey) else null
        recordAgentSettings(if (pending == null) "save_requested" else "save_check", sectionKey)
        savingSection = sectionKey
        saveMessage = null
        saveNeedsCheck = false
        scope.launch {
            val epoch = source.connectionEpoch
            var operationId = pending
            try {
                val terminal = withTimeout(65_000) {
                    var operation: JSONObject? = null
                    if (operationId == null) {
                        val caps = withContext(Dispatchers.IO) { source.agentSettingsCapabilities(request.deviceId, request.agentId) }
                        check(source.connectionEpoch == epoch && source.isReady) { "CONNECTION_NOT_READY" }
                        RemoteAgentSettingsValidation.capabilities(caps, request.deviceId, request.agentId, sectionKey)
                        check(caps.getJSONObject("sections").getJSONObject(sectionKey).optBoolean("directEditable")) { "SETTINGS_ACCESS_REVOKED" }
                        val fresh = caps.getJSONObject("binding")
                        val original = checkNotNull(binding)
                        check(listOf("id", "version", "accountEpoch").all { fresh.getString(it) == original.getString(it) }) { "SETTINGS_ACCESS_REVOKED" }
                        check(active) { "CONNECTION_NOT_READY" }
                        if (sectionName == sectionKey) {
                            check(content?.optString("revision") == revision) { "SETTINGS_REVISION_CONFLICT" }
                        }
                        check(validUntil > SystemClock.elapsedRealtime()) { "EXPIRED" }
                        val now = Instant.parse(caps.getString("serverTime"))
                        val newId = UUID.randomUUID().toString()
                        val update = JSONObject().put("schemaVersion", 1).put("type", "update")
                            .put("operationId", newId).put("section", sectionKey)
                            .put("bindingId", fresh.getString("id")).put("bindingVersion", fresh.getString("version"))
                            .put("accountEpoch", fresh.getString("accountEpoch")).put("expectedRevision", revision)
                            .put("value", value).put("issuedAt", now.toString()).put("expiresAt", now.plusSeconds(60).toString())
                        pendingWrites[sectionKey] = newId
                        operationId = newId
                        recordAgentSettings("save_submitted", sectionKey)
                        operation = try {
                            withContext(Dispatchers.IO) { source.submitAgentSettings(request.deviceId, request.agentId, update) }
                        } catch (e: RemoteApiException) {
                            if (e.httpStatus in 400..499 && e.httpStatus != 408) {
                                pendingWrites.remove(sectionKey)
                                operationId = null
                                throw e
                            }
                            null
                        } catch (_: RemoteTimeoutResponseException) { null }
                        catch (_: java.io.IOException) { null }
                    }
                    val id = checkNotNull(operationId)
                    while (true) {
                        ensureActive()
                        check(source.connectionEpoch == epoch && source.isReady) { "CONNECTION_NOT_READY" }
                        val result = operation ?: withContext(Dispatchers.IO) { source.agentSettingsOperation(id) }
                        check(result.optString("operationId") == id && result.optString("type") == "update" &&
                            result.optString("section") == sectionKey)
                        when (result.optString("status")) {
                            "accepted", "claimed", "applying", "reconciling" -> {
                                delay(result.optLong("pollAfterMs", 1500).coerceIn(1500, 5000))
                                operation = null
                            }
                            "applied" -> {
                                check(result.optJSONObject("result")?.optString("effect") == "future_safe_boundary")
                                return@withTimeout result
                            }
                            "rejected", "expired", "conflict", "failed" -> return@withTimeout result
                            else -> error("UNKNOWN")
                        }
                    }
                    @Suppress("UNREACHABLE_CODE") error("UNKNOWN")
                }
                pendingWrites.remove(sectionKey)
                if (terminal.optString("status") == "applied") analytics?.record("end", "applied")
                else analytics?.record("end", "failed", "reason_code" to "rejected")
                recordAgentSettings(if (terminal.optString("status") == "applied") "save_applied" else "save_rejected",
                    sectionKey, terminal.optJSONObject("error")?.optString("reason"))
                if (terminal.optString("status") == "applied") {
                    previews.remove(sectionKey)
                    if (sectionName == sectionKey || sectionName == null) {
                        editing = false
                        refreshAppliedSection(sectionKey)
                    } else {
                        deferredSavedSection = sectionKey
                    }
                } else if (sectionName == sectionKey) {
                    saveMessage = terminal.optJSONObject("error")?.optString("reason")?.takeIf { it.isNotBlank() }
                        ?.let(RemoteAgentSettingsValidation::failureMessage) ?: "设置未保存，请刷新后重试。"
                    saveNeedsCheck = true
                }
            } catch (e: CancellationException) {
                if (e !is TimeoutCancellationException) throw e
                analytics?.record("end", "unconfirmed", "reason_code" to "timeout")
                recordAgentSettings("save_timeout", sectionKey)
                if (sectionName == sectionKey) {
                    saveMessage = if (operationId != null) "保存结果尚未确认，请刷新以继续检查。" else "设置未保存，请刷新后重试。"
                    saveNeedsCheck = true
                }
            } catch (e: Exception) {
                val apiError = e as? RemoteApiException
                val reason = apiError?.let(RemoteAgentSettingsValidation::failureReason) ?: e.message
                analytics?.record("end", "failed", "reason_code" to "failed")
                recordAgentSettings("save_failed", sectionKey, reason, apiError?.httpStatus)
                if (sectionName == sectionKey) {
                    saveMessage = if (operationId != null) "保存结果尚未确认，请刷新以继续检查。"
                        else RemoteAgentSettingsValidation.failureMessage(reason)
                    saveNeedsCheck = true
                }
            } finally { savingSection = null }
        }
    }
    BackHandler(enabled = shownSection != null || handlesRootBack) { back() }
    DisposableEffect(lifecycle, reader) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) active = true
            if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
                active = false
                reader.clear()
                previews.clear()
                content = null
                editing = false
            }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); content = null }
    }
    LaunchedEffect(request.entryId) {
        context.getSharedPreferences("agent_settings_local", Context.MODE_PRIVATE).edit()
            .remove(JSONArray(listOf(request.owner, request.deviceId, request.agentId)).toString()).apply()
    }
    LaunchedEffect(client, request.entryId, section, active, refresh) {
        if (client == null || section != null && section != RemoteAgentSettingsSection.MODEL || !active) return@LaunchedEffect
        fetchingModels = true
        try {
            models = withContext(Dispatchers.IO) { client.agentSettingsModels(request.deviceId) }
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            // Keep the last usable catalog.
        } finally { fetchingModels = false }
    }
    LaunchedEffect(client, request.entryId, active, sectionName, refresh, saving) {
        if (client == null || !active || sectionName != null || saving) return@LaunchedEffect
        delay(250)
        prefetchAgentSettings(client, request.deviceId, request.agentId, previews, reader)
    }
    LaunchedEffect(client, request.entryId, active) {
        if (client == null || !active) return@LaunchedEffect
        while (isActive) {
            if (previews.isEmpty()) { delay(250); continue }
            val untilExpiry = previews.values.minOf { it.deadline } - SystemClock.elapsedRealtime()
            delay(untilExpiry.coerceIn(0, 15_000))
            previews.entries.removeAll { it.value.deadline <= SystemClock.elapsedRealtime() }
            if (previews.isEmpty()) continue
            val checked = previews.toMap()
            try {
                val caps = withTimeout(8000) { withContext(Dispatchers.IO) { client.agentSettingsCapabilities(request.deviceId, request.agentId) } }
                removeCheckedAgentSettings(previews, checked) { key, snapshot -> !client.isReady || !snapshot.matches(caps, client.connectionEpoch, client.settingsReadScope) ||
                    runCatching { RemoteAgentSettingsValidation.capabilities(caps, request.deviceId, request.agentId, key) }.isFailure }
            } catch (e: CancellationException) {
                if (e !is TimeoutCancellationException) throw e
                removeCheckedAgentSettings(previews, checked)
            } catch (_: Exception) { removeCheckedAgentSettings(previews, checked) }
        }
    }
    LaunchedEffect(client, request.entryId, readSection, active, refresh) {
        content = null; contentSection = null; displayDeadline = null; readBinding = null; directEditable = false; conversationEditable = false
        failure = null; loading = false; editing = false
        val section = readSection ?: return@LaunchedEffect
        if (!active) return@LaunchedEffect
        if (pendingWrites[section.wire] != null) {
            autoEdit = false
            saveOrCheck()
            return@LaunchedEffect
        }
        if (client == null) {
            failure = "CONNECTION_NOT_READY"
            if (savedRefresh != null) savedRefresh = SavedSettingsRefresh.FAILED
            recordAgentSettings("read_failed", section.wire, failure)
            return@LaunchedEffect
        }
        recordAgentSettings("read_started", section.wire)
        val epoch = client.connectionEpoch
        val readScope = client.settingsReadScope
        fun current() = client.isReady && client.connectionEpoch == epoch && client.settingsReadScope == readScope
        suspend fun authorize() = withContext(Dispatchers.IO) {
            check(current()) { "CONNECTION_NOT_READY" }
            client.agentSettingsCapabilities(request.deviceId, request.agentId)
        }
        try {
            loading = true
            val result = withTimeout(65_000) {
                val caps = awaitAgentSettingsCapabilities(request.deviceId, request.agentId, section.wire,
                    waiting = { waitingForAccess = it },
                    validConnection = ::current, fetch = ::authorize)
                directEditable = RemoteAgentSettingsValidation.directEditable(caps, section.wire)
                conversationEditable = RemoteAgentSettingsValidation.conversationEditable(caps, section.wire)
                val cached = if (refresh == 0) previews[section.wire]?.takeIf { it.matches(caps, epoch, readScope) } else null
                cached ?: reader.read(client, request.deviceId, request.agentId, section.wire, caps, epoch, readScope)
            }
            ensureActive()
            if (!active) return@LaunchedEffect
            check(current()) { "CONNECTION_NOT_READY" }
            readBinding = result.binding
            contentSection = section.wire
            previews[section.wire] = result
            savedRefresh = null
            content = result.data; loading = false
            if (conversationEditable) client.settingsConversation?.begin(request.deviceId, request.agentId, request.sourceSessionId)
            recordAgentSettings("read_loaded", section.wire)
            val until = result.deadline
            displayDeadline = until
            while (isActive) {
                val remaining = until - SystemClock.elapsedRealtime()
                if (remaining <= 0) error("EXPIRED")
                delay(minOf(15_000L, remaining))
                if (SystemClock.elapsedRealtime() >= until) error("EXPIRED")
                val caps = authorize()
                check(SystemClock.elapsedRealtime() < until) { "EXPIRED" }
                check(current()) { "CONNECTION_NOT_READY" }
                RemoteAgentSettingsValidation.capabilities(caps, request.deviceId, request.agentId, section.wire)
                val binding = caps.getJSONObject("binding")
                check(listOf("id", "version", "accountEpoch").all { binding.getString(it) == result.binding.getString(it) }) { "SETTINGS_ACCESS_REVOKED" }
                directEditable = RemoteAgentSettingsValidation.directEditable(caps, section.wire)
                conversationEditable = RemoteAgentSettingsValidation.conversationEditable(caps, section.wire)
            }
        } catch (e: Exception) {
            ensureActive()
            if (e is CancellationException && e !is TimeoutCancellationException) throw e
            previews.remove(section.wire)
            val apiError = e as? RemoteApiException
            val reason = when (e) {
                is TimeoutCancellationException, is java.net.SocketTimeoutException, is RemoteTimeoutResponseException -> "TIMEOUT"
                is RemoteApiException -> RemoteAgentSettingsValidation.failureReason(e)
                else -> e.message ?: "UNKNOWN"
            }
            recordAgentSettings("read_failed", section.wire, reason, apiError?.httpStatus)
            content = null; displayDeadline = null; readBinding = null; directEditable = false; conversationEditable = false; editing = false
            if (savedRefresh == SavedSettingsRefresh.READING && reason == "TIMEOUT") {
                savedRefresh = SavedSettingsRefresh.RETRYING
                refresh++
            } else {
                if (savedRefresh != null) savedRefresh = SavedSettingsRefresh.FAILED
                if (failure != "EXPIRED") failure = reason
            }
        } finally { loading = false }
    }
    val earliestPreviewExpiry = previews.values.minOfOrNull { it.deadline }
    LaunchedEffect(earliestPreviewExpiry) {
        if (earliestPreviewExpiry == null) return@LaunchedEffect
        delay((earliestPreviewExpiry - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        previews.entries.removeAll { it.value.deadline <= SystemClock.elapsedRealtime() }
    }
    val conversation = client?.settingsConversation
    LaunchedEffect(conversation, request.entryId) {
        conversation?.refresh()
        conversation?.revisions?.collect { snapshot ->
            if (snapshot.device == request.deviceId && snapshot.agent == request.agentId) {
                previews.entries.removeAll { (key, cached) -> snapshot.values[key]?.let { it != cached.data.optString("revision") } == true }
            }
            val current = sectionName.takeUnless { directOverview }
            if (snapshot.device == request.deviceId && snapshot.agent == request.agentId && current != null &&
                snapshot.values[current] != null && content != null && snapshot.values[current] != content?.optString("revision")) {
                refresh++
            }
        }
    }
    // A blocking authorization request must not extend the snapshot's visible lifetime.
    LaunchedEffect(displayDeadline, contentSection, active) {
        val deadline = displayDeadline ?: return@LaunchedEffect
        val sectionKey = contentSection ?: return@LaunchedEffect
        if (!active) return@LaunchedEffect
        delay((deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        if (displayDeadline == deadline && contentSection == sectionKey && content != null) {
            content = null; readBinding = null; directEditable = false; conversationEditable = false; editing = false
            failure = "EXPIRED"
            recordAgentSettings("read_failed", sectionKey, failure)
        }
    }
    var agents by remember(request, client) {
        mutableStateOf(request.metadata?.agents?.items.orEmpty().associateBy { it.id })
    }
    LaunchedEffect(request, client) {
        if (request.metadata?.agents == null && client != null) {
            agents = withContext(Dispatchers.IO) { client.cachedAgentCatalog(request.deviceId) }
                ?.items.orEmpty().associateBy { it.id }
        }
    }
    val selectedValue = content?.takeIf { contentSection == sectionName }?.optJSONObject("value")
    val editorCanOpen = active && directEditable && !saving && !saveNeedsCheck && pendingWrites[sectionName] == null &&
        selectedValue != null && when (section) {
            RemoteAgentSettingsSection.MODEL -> models.any { it.isVisibleInPicker }
            RemoteAgentSettingsSection.COLLABORATION -> !selectedValue.optBoolean("requiresLocalCleanup")
            else -> false
        }
    LaunchedEffect(autoEdit, loading, sectionName, contentSection, failure, editorCanOpen, fetchingModels) {
        if (!autoEdit || loading || !active) return@LaunchedEffect
        if (failure == null && (selectedValue == null || section == RemoteAgentSettingsSection.MODEL && fetchingModels)) return@LaunchedEffect
        autoEdit = false
        if (editorCanOpen) {
            editingRevision = content?.optString("revision")
            AppAnalytics.record(RLogAction.AGENT_SETTINGS, "operation" to "open_editor", "section" to sectionName.orEmpty())
            editing = true
        } else directOverview = false
    }
    LaunchedEffect(directEditable, editing) {
        if (editing && !directEditable) dismissEditor()
    }
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onBackground) {
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
    PageTransitionHost(
        route = shownSection ?: "agent-overview", accountKey = request.entryId,
        backPreviewKey = "agent-overview",
        onPageBack = if (shownSection != null) ({ back() }) else null,
        allowBackPreview = !editing,
        resolveMotion = { from, to -> when {
            from == to -> PageMotion.NONE
            to == "agent-overview" -> PageMotion.BACK
            else -> PageMotion.FORWARD
        } },
    ) {
    val displayedSection = shownSection
    val section = RemoteAgentSettingsSection.entries.firstOrNull { it.wire == displayedSection }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().navigationBarsPadding()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal))) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically) {
            ProfileNavigationIcon(LobsterIconName.ChevronLeft, t("返回"), Modifier.clickable(role = Role.Button) { back() })
            Text(t(section?.title ?: "助手设置"), Modifier.weight(1f), textAlign = TextAlign.Center,
                style = LobsterTypography.NavigationTitle)
            Spacer(Modifier.width(40.dp))
        }
        val config = androidx.compose.ui.platform.LocalConfiguration.current
        val wideOverview = section == null && config.screenWidthDp >= 760 && config.fontScale < 1.5f
        Column(Modifier.align(Alignment.CenterHorizontally).widthIn(max = if (wideOverview) 1080.dp else 680.dp).fillMaxWidth().weight(1f)
            .verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 28.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            if (section == null) {
                AgentSettingsOverview(request, language, wideOverview, agents, models, previews.mapValues { it.value.data },
                    busy = readSection.takeIf { loading && (autoEdit || savedRefresh != null) },
                    refreshingSavedModel = readSection == RemoteAgentSettingsSection.MODEL && savedRefresh != null,
                    saving = saving, status = {
                        if (saving || autoEdit && loading || saveMessage != null || sectionName?.let { pendingWrites[it] } != null) {
                            Column(Modifier.fillMaxWidth().profileCard().padding(horizontal = 16.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    val message = when {
                                        saving -> "正在等待电脑确认保存…"
                                        autoEdit && loading -> if (waitingForAccess) "正在连接电脑上的设置…" else "正在读取设置…"
                                        else -> saveMessage ?: "保存结果尚未确认，请刷新以继续检查。"
                                    }
                                    if (saving || autoEdit && loading) LobsterActivityIndicator(modifier = Modifier.size(16.dp))
                                    else if (message == "设置已保存") LobsterIcon(LobsterIconName.CheckCircleFilled, 16.dp,
                                        tint = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess)
                                    else LobsterIcon(LobsterIconName.AlertCircle, 16.dp, tint = RemoteDevicePalette.waiting)
                                    Text(t(message), style = LobsterTypography.SecondaryBody)
                                }
                                val retryRead = savedRefresh == SavedSettingsRefresh.FAILED
                                if (retryRead && failure != null) {
                                    Text(t(RemoteAgentSettingsValidation.failureMessage(failure)), style = LobsterTypography.SecondaryBody,
                                        color = agentSettingsSecondaryText())
                                }
                                if ((retryRead || saveNeedsCheck || sectionName?.let { pendingWrites[it] } != null) && !saving && !autoEdit) {
                                    AgentSettingsRetryButton(t("重新检查"), enabled = active) {
                                        if (retryRead) {
                                            savedRefresh = SavedSettingsRefresh.RETRYING
                                            failure = null
                                            refresh++
                                        } else if (sectionName?.let { pendingWrites[it] } != null) saveOrCheck()
                                        else readSection?.let(::openSection)
                                    }
                                }
                            }
                        }
                    }) { item ->
                    AppAnalytics.record(RLogAction.NAVIGATION, "page" to "agent_settings_detail", "entry" to "agent_settings", "section" to item.wire)
                    recordAgentSettings("detail_open", item.wire)
                    openSection(item)
                }
            } else {
                Row(Modifier.padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    AgentAvatarIcon(request.icon, 36.dp, request.isMainAgent)
                    Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(agentDisplayName(request.agentId, request.name, request.isMainAgent), style = LobsterTypography.NavigationTitle)
                        Text(t(when (section) {
                            RemoteAgentSettingsSection.MODEL -> "新建对话时默认使用"
                            RemoteAgentSettingsSection.COLLABORATION -> "允许参与协作的其他助手"
                            RemoteAgentSettingsSection.IDENTITY -> "查看定位、做事方式与输出风格"
                            RemoteAgentSettingsSection.MEMORY -> "助手在长期协作中记住的内容"
                            RemoteAgentSettingsSection.USER -> "你的身份背景与偏好设置"
                        }), style = LobsterTypography.Caption, color = agentSettingsSecondaryText())
                    }
                }
                if (conversationEditable && content != null && contentSection == section.wire && !loading && failure == null) {
                    AgentSettingsConversationHint(language)
                }
                if (savingSection == section.wire) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    LobsterActivityIndicator()
                    Text(t("正在等待电脑确认保存…"), style = LobsterTypography.SecondaryBody)
                }
                val pendingSave = pendingWrites[section.wire] != null
                (saveMessage ?: "保存结果尚未确认，请刷新以继续检查。".takeIf { pendingSave && !saving })?.let { message ->
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            if (message == "设置已保存") {
                                LobsterIcon(LobsterIconName.CheckCircleFilled, 16.dp, tint = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess)
                            }
                            Text(t(message), style = LobsterTypography.SecondaryBody)
                        }
                        if (saveNeedsCheck || pendingSave) TextButton(onClick = {
                            AppAnalytics.record(RLogAction.AGENT_SETTINGS, "operation" to "refresh", "section" to section.wire)
                            if (pendingWrites[section.wire] != null) saveOrCheck()
                            else { editing = false; saveMessage = null; saveNeedsCheck = false; refresh++ }
                        }, enabled = active && !saving) { Text(t("重新检查")) }
                    }
                }
                if (loading || (active && !saving && failure == null && content == null && displayedSection == sectionName)) {
                    Surface(shape = RoundedCornerShape(20.dp)) {
                        Row(Modifier.fillMaxWidth().padding(24.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            LobsterActivityIndicator()
                            Text(t(if (waitingForAccess) "正在连接电脑上的设置…" else "正在读取设置…"), style = LobsterTypography.Body)
                        }
                    }
                } else if (failure != null) {
                    Surface(shape = RoundedCornerShape(20.dp)) {
                        Column(Modifier.fillMaxWidth().padding(24.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Surface(shape = RoundedCornerShape(14.dp), color = MaterialTheme.colorScheme.background) {
                                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                                    LobsterIcon(LobsterIconName.Computer, 24.dp, tint = agentSettingsSecondaryText())
                                }
                            }
                            Text(t(RemoteAgentSettingsValidation.failureTitle(failure)), fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                            Text(t(RemoteAgentSettingsValidation.failureMessage(failure)), fontSize = 15.sp, lineHeight = 23.sp,
                                color = agentSettingsSecondaryText())
                            LobsterPrimaryButton(onClick = {
                                AppAnalytics.record(RLogAction.AGENT_SETTINGS, "operation" to "refresh", "section" to section.wire)
                                recordAgentSettings("read_retry", section.wire)
                                refresh++
                            }, enabled = active && displayedSection == sectionName,
                                modifier = Modifier.fillMaxWidth().padding(top = 8.dp).heightIn(min = 48.dp)) {
                                Text(t("重新检查"), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                            }
                        }
                    }
                } else content?.takeIf { displayedSection == contentSection }?.let { data ->
                    val value = data.getJSONObject("value")
                    val editable = directEditable &&
                        (section == RemoteAgentSettingsSection.MODEL ||
                            section == RemoteAgentSettingsSection.COLLABORATION && !value.optBoolean("requiresLocalCleanup"))
                    val canSave = active && !saving && !saveNeedsCheck && pendingWrites[section.wire] == null
                    val pickerModels = models.filter { it.isVisibleInPicker }
                    val currentModel = models.firstOrNull {
                        it.ref == value.optString("modelRef") && it.version == value.optString("modelVersion")
                    }
                    Column(Modifier.fillMaxWidth().profileCard().padding(18.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                            if (section == RemoteAgentSettingsSection.MODEL || section == RemoteAgentSettingsSection.COLLABORATION) {
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        val title = when (section) {
                                            RemoteAgentSettingsSection.MODEL -> "默认模型"
                                            RemoteAgentSettingsSection.COLLABORATION -> "协作成员"
                                            else -> null
                                        }
                                        title?.let { Text(t(it), style = LobsterTypography.CardTitle) }
                                    }
                                    if (displayedSection == sectionName && editable && canSave &&
                                        (section != RemoteAgentSettingsSection.MODEL || pickerModels.isNotEmpty())) {
                                        RemotePickerDoneButton(onClick = { AppAnalytics.record(RLogAction.AGENT_SETTINGS, "operation" to "open_editor", "section" to section.wire); editingRevision = data.optString("revision"); editing = true },
                                            title = t(if (section == RemoteAgentSettingsSection.MODEL) "更改模型" else "管理协作"))
                                    }
                                }
                            }
                            when (section) {
                                RemoteAgentSettingsSection.MODEL -> {
                                    val selection = value.optString("selectionState")
                                    if (selection == "available" && currentModel != null) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            verticalAlignment = Alignment.CenterVertically) {
                                            ModelBrandIcon(ModelIconIdentity(currentModel.displayName,
                                                currentModel.providerLabel, currentModel.modelId))
                                            Text(currentModel.displayName, style = LobsterTypography.SectionTitle)
                                        }
                                    } else {
                                        Text(t(when (selection) {
                                            "available" -> "已配置默认模型，请在电脑端查看详情。"
                                            "unconfigured" -> "尚未配置默认模型"
                                            else -> "默认模型暂不可用，请在电脑端查看。"
                                        }))
                                    }
                                    if (value.optBoolean("inherited") && selection != "unconfigured") {
                                        Text(t("继承电脑端默认配置"), style = LobsterTypography.SecondaryBody,
                                            color = agentSettingsSecondaryText())
                                    }
                                    if (!value.isNull("thinkingLevel")) {
                                        Text(t("思考等级") + " · " + t(remoteThinkingLevelLabel(value.getString("thinkingLevel"))),
                                            style = LobsterTypography.SecondaryBody, color = agentSettingsSecondaryText())
                                    }
                                    if (editable && canSave && pickerModels.isEmpty()) {
                                        Text(t("模型信息暂不可用"), style = LobsterTypography.Caption,
                                            color = agentSettingsSecondaryText())
                                    }
                                }
                                RemoteAgentSettingsSection.COLLABORATION ->
                                    AgentSettingsCollaborationContent(value, agents, language)
                                else -> when (data.optString("documentState")) {
                                    "missing" -> Text(t("电脑端尚未创建此项内容。"), style = LobsterTypography.Body)
                                    "empty" -> Text(t("此项内容为空。"), style = LobsterTypography.Body)
                                    else -> RemoteMarkdownNativeLeaf(value.getString("text"), Modifier.fillMaxWidth(), RemoteMarkdownTone.SettingsDocument)
                                }
                            }
                        }
                }
            }
        }
    }
    }
    if (editing && editorCanOpen && selectedValue != null) {
        val value = selectedValue
        val currentModel = models.firstOrNull { it.ref == value.optString("modelRef") && it.version == value.optString("modelVersion") }
        val cancel = ::dismissEditor
        val save: (JSONObject) -> Unit = { draft ->
            editing = false
            if (editingRevision != null && editingRevision == content?.optString("revision") &&
                (displayDeadline ?: 0) > SystemClock.elapsedRealtime()) saveOrCheck(draft)
            else { saveMessage = "设置未保存，请刷新后重试。"; saveNeedsCheck = true }
        }
        when (section) {
            RemoteAgentSettingsSection.MODEL -> modelPicker(AgentSettingsModelEditor(
                models.filter { it.isVisibleInPicker }, currentModel?.takeIf { it.available }?.key.orEmpty(),
                value.stringOrNull("thinkingLevel")?.takeIf { it in currentModel?.thinkingOptions.orEmpty() },
                value.optBoolean("inherited"), cancel,
            ) { key, thinking ->
                models.firstOrNull { it.available && it.key == key }?.let {
                    save(JSONObject().put("modelRef", it.ref).put("modelVersion", it.version)
                        .put("thinkingLevel", thinking ?: JSONObject.NULL))
                }
            })
            RemoteAgentSettingsSection.COLLABORATION -> AgentSettingsCollaborationEditor(value, agents, language, cancel, save)
            else -> Unit
        }
    }
    if (shownSection == null && handlesRootBack) PageEdgeBackGesture(onBack = { back() })
    }
    }
}

/** Render only returned selections; candidates do not imply configured membership. */
@Composable
internal fun AgentSettingsCollaborationContent(
    value: JSONObject, agents: Map<String, RemoteAgentCatalogItem>, language: AppLanguage,
) {
    fun t(value: String) = L10n.source(value, language)
    val candidates = value.getJSONArray("candidates").agentRows()
        .associateBy { it.getString("agentId") to it.getString("agentVersion") }
    val selected = value.getJSONArray("selected").agentRows()
    val needsCleanup = value.optBoolean("requiresLocalCleanup")
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (selected.isNotEmpty()) {
            Column {
                selected.forEachIndexed { index, agent ->
                    val id = agent.getString("agentId")
                    val candidate = candidates[id to agent.getString("agentVersion")]
                    Row(Modifier.padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        AgentSettingsCollaborator(id, candidate, agents[id], language, Modifier.weight(1f))
                    }
                    if (index < selected.lastIndex) HorizontalDivider(Modifier.padding(start = 44.dp))
                }
            }
        } else if (!needsCleanup) {
            Text(t("尚未配置协作 Agent"))
        }
        if (needsCleanup) {
            Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
                        LobsterIcon(LobsterIconName.InfoCircle, 18.dp, tint = agentSettingsSecondaryText())
                        Text(t(if (selected.isEmpty()) "协作成员暂无法显示" else "部分协作成员暂不可见"),
                            modifier = Modifier.weight(1f).semantics { heading() }, style = LobsterTypography.CardTitle,
                            color = MaterialTheme.colorScheme.onSurface)
                    }
                    Text(t("已配置协作，但部分成员暂不可见。请在电脑端查看完整配置。"),
                        style = LobsterTypography.SecondaryBody, lineHeight = 22.sp,
                        color = agentSettingsSecondaryText())
                }
            }
        }
    }
}

private fun JSONObject.stringOrNull(key: String): String? =
    if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() }

private fun JSONArray.agentRows(): List<JSONObject> = List(length(), ::getJSONObject)

@Composable
private fun AgentSettingsCollaborator(
    id: String,
    candidate: JSONObject?,
    agent: RemoteAgentCatalogItem?,
    language: AppLanguage,
    modifier: Modifier = Modifier,
) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
        AgentAvatarIcon(agent?.icon ?: candidate?.stringOrNull("icon"), 32.dp, id == "main" || agent?.isMainAgent == true || candidate?.stringOrNull("kind") == "default")
        Text(candidate?.stringOrNull("name") ?: agent?.name ?: L10n.source("不可用的 Agent", language),
            style = LobsterTypography.Body)
    }
}

@Composable
internal fun AgentSettingsEditorHeader(
    title: String, language: AppLanguage, canSave: Boolean, cancel: () -> Unit, iconCancel: Boolean = false, save: () -> Unit,
) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(80.dp), contentAlignment = Alignment.CenterStart) {
            if (iconCancel) LobsterSheetCloseButton(L10n.source("取消", language), cancel)
            else TextButton(onClick = cancel, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(L10n.source("取消", language))
            }
        }
        Text(title, Modifier.weight(1f), style = LobsterTypography.NavigationTitle, textAlign = TextAlign.Center)
        Box(Modifier.width(80.dp), contentAlignment = Alignment.CenterEnd) {
            RemotePickerDoneButton(onClick = save, enabled = canSave, title = L10n.source("保存", language))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentSettingsCollaborationEditor(
    value: JSONObject, agents: Map<String, RemoteAgentCatalogItem>, language: AppLanguage,
    cancel: () -> Unit, save: (JSONObject) -> Unit,
) {
    fun t(text: String) = L10n.source(text, language)
    val hapticView = LocalView.current
    val original = remember(value) {
        value.getJSONArray("selected").agentRows().associate { it.getString("agentId") to it.getString("agentVersion") }
    }
    val selected = remember(original) { mutableStateMapOf<String, String>().apply { putAll(original) } }
    val candidates = remember(value) { value.getJSONArray("candidates").agentRows() }
    LobsterBottomSheet(onDismissRequest = cancel,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), dragHandle = null) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(.94f), horizontalAlignment = Alignment.CenterHorizontally) {
            AgentSettingsEditorHeader(t("管理协作"), language, selected.toMap() != original && selected.size <= 50, cancel) {
                save(JSONObject().put("selected", JSONArray(selected.toSortedMap().map { (id, version) ->
                    JSONObject().put("agentId", id).put("agentVersion", version)
                })))
            }
            LazyColumn(Modifier.widthIn(max = 680.dp).fillMaxWidth().weight(1f),
                contentPadding = PaddingValues(16.dp)) {
                item {
                    Text(t("选择要参与协作的 Agent。"), Modifier.padding(start = 4.dp, bottom = 12.dp),
                        style = LobsterTypography.SecondaryBody, color = agentSettingsSecondaryText())
                }
                if (candidates.isEmpty()) item {
                    Text(t("暂无可选的协作成员"), Modifier.padding(16.dp), style = LobsterTypography.Body)
                }
                itemsIndexed(candidates, key = { _, agent -> agent.getString("agentId") }) { index, candidate ->
                    val id = candidate.getString("agentId")
                    val checked = id in selected
                    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                        .toggleable(checked, enabled = checked || selected.size < 50, role = Role.Checkbox) {
                            if (it) selected[id] = candidate.getString("agentVersion") else selected.remove(id)
                            LobsterHaptics.play(hapticView, LobsterHaptics.Event.SelectionChanged)
                        }.padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        AgentSettingsCollaborator(id, candidate, agents[id], language, Modifier.weight(1f))
                        if (checked) RemotePickerSelectionIndicator(true)
                        else Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                            Box(Modifier.size(20.dp).border(1.dp, agentSettingsSecondaryText(), CircleShape))
                        }
                    }
                    if (index < candidates.lastIndex) HorizontalDivider(Modifier.padding(start = 60.dp))
                }
            }
        }
    }
}

internal fun remoteThinkingLevelLabel(level: String): String = when (level) {
    "off" -> "关闭"
    "minimal" -> "极低"
    "low" -> "低"
    "medium" -> "中"
    "high" -> "高"
    "xhigh" -> "超高"
    "max" -> "最大"
    else -> level
}

@Composable
internal fun AgentSettingsConversationHint(language: AppLanguage) {
    Row(Modifier.fillMaxWidth().profileCard(14).padding(horizontal = 14.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        LobsterIcon(LobsterIconName.Messages, 17.dp, tint = agentSettingsSecondaryText())
        Text(L10n.source("如需修改，请在与这个 Agent 的对话中告诉它你的要求。", language),
            style = LobsterTypography.SecondaryBody, color = agentSettingsSecondaryText())
    }
}

@Composable
private fun AgentSettingsRetryButton(label: String, enabled: Boolean, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Box(
        Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
            .clickable(enabled = enabled, role = Role.Button, interactionSource = interaction, indication = null, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.alpha(if (pressed) 0.7f else 1f)
            .background(if (enabled) primaryActionSurface() else primaryActionDisabledSurface(), CircleShape)
            .heightIn(min = 36.dp).padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
            Text(label, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = primaryActionText())
        }
    }
}

@Composable
private fun agentSettingsSecondaryText() = if (isLobsterInDarkTheme())
    LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
