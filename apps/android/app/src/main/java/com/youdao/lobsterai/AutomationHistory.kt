package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

internal enum class AutomationKind(val wire: String, val label: Int) {
    SCHEDULED("scheduled", R.string.desktop_history_scheduled),
    IM("im", R.string.desktop_history_im),
}

internal data class RunQuestionDraft(val text: String, val requestId: String = UUID.randomUUID().toString(),
    val acceptedSessionId: String? = null) {
    val valid get() = text.isNotBlank() && text.length <= 4000
}

internal data class RunConversation(val sessionId: String, val submitted: Boolean) {
    init { require(UUID.fromString(sessionId).toString().equals(sessionId, ignoreCase = true)) }
}

internal data class AutomationHistoryEntry(
    val id: String, val title: String, val time: Instant, val status: Int,
    val question: String, val answer: String, val partial: Boolean, val missed: Boolean,
    val revision: String, val acceptsQuestion: Boolean, val linkedSession: String?, val allowsIndependentTask: Boolean,
) {
    fun request(device: String, draft: RunQuestionDraft): JSONObject {
        require((acceptsQuestion || allowsIndependentTask) && linkedSession == null && draft.valid)
        return JSONObject().put("deviceId", device).put("id", id).put("revision", revision)
            .put("requestId", draft.requestId).put("text", draft.text)
            .apply { if (allowsIndependentTask) put("createFromIm", true) }
    }
}

internal data class AutomationHistoryPage(val items: List<AutomationHistoryEntry>, val next: String?) {
    fun append(page: AutomationHistoryPage) =
        AutomationHistoryPage((items + page.items).distinctBy { it.id }, page.next)

    companion object {
        fun decode(data: JSONObject, kind: AutomationKind): AutomationHistoryPage {
            val entries = data.getJSONArray("items")
            require(entries.length() <= 8)
            val items = List(entries.length()) { i ->
                val item = entries.getJSONObject(i)
                require(item.getString("kind") == kind.wire)
                val status = when (item.getString("status")) {
                    "success" -> R.string.desktop_history_success
                    "error" -> R.string.desktop_history_failed
                    "skipped" -> R.string.desktop_history_skipped
                    "stopped" -> R.string.desktop_history_stopped
                    else -> error("Unsupported history status")
                }
                val scheduled = kind == AutomationKind.SCHEDULED
                val link = if ((!scheduled && !item.has("canCreateTask")) || item.isNull("sessionId")) null
                    else RunConversation(item.getString("sessionId"), false).sessionId
                val accepts = scheduled && link == null && status == R.string.desktop_history_success &&
                    item.optBoolean("canFollowUp") && item.getString("answer").isNotBlank()
                AutomationHistoryEntry(item.getString("id"), item.getString("title"),
                    Instant.parse(item.getString("occurredAt")), status, item.getString("question"),
                    item.getString("answer"), item.getBoolean("partial"), item.getBoolean("deliveryFailed"),
                    item.getString("revision"), accepts, link, !scheduled && link == null &&
                        status == R.string.desktop_history_success && item.optBoolean("canCreateTask") &&
                        item.getString("answer").isNotBlank())
            }
            val cursor = if (data.isNull("nextCursor")) null else data.getString("nextCursor")
            return AutomationHistoryPage(items, cursor)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AutomationHistoryButtons(device: RemoteDesktop, client: RemoteDevicesClient,
    networkAvailable: Boolean, onScheduled: (() -> Unit)? = null, open: (RemoteSessionSummary) -> Unit) {
    val drafts = remember { mutableStateMapOf<String, RunQuestionDraft>() }
    var selection by remember { mutableStateOf<AutomationKind?>(null) }
    Row(Modifier.padding(horizontal = 12.dp)) {
        AutomationKind.entries.forEach { kind ->
            TextButton(onClick = {
                if (kind == AutomationKind.SCHEDULED && onScheduled != null) onScheduled() else selection = kind
            }) { Text(stringResource(kind.label)) }
        }
    }
    val kind = selection ?: return
    ModalBottomSheet(onDismissRequest = { selection = null }) {
        AutomationHistoryContents(device, client, networkAvailable, kind, drafts, open = {
            selection = null
            open(it)
        }, dismiss = { selection = null })
    }
}

@Composable
internal fun AutomationHistoryContents(
    device: RemoteDesktop, client: RemoteDevicesClient, networkAvailable: Boolean, kind: AutomationKind,
    drafts: MutableMap<String, RunQuestionDraft>, reference: DesktopHistoryRef? = null,
    embedded: Boolean = false, interactive: Boolean = true,
    open: (RemoteSessionSummary) -> Unit, dismiss: () -> Unit,
) {
    val epoch = client.connectionEpoch
    val scope = rememberCoroutineScope()
    val namespace = client.activityTimingNamespace
    fun current() = client.connectionEpoch == epoch && namespace == client.activityTimingNamespace && client.historyReadable
    val links = remember { mutableStateMapOf<String, String>() }
    var sending by remember { mutableStateOf<String?>(null) }
    var pending by remember { mutableStateOf<String?>(null) }
    fun submit(item: AutomationHistoryEntry) {
        if (sending != null || !current()) return
        val existing = item.linkedSession ?: links[item.id]
        val draft = drafts[item.id]
        if (existing == null && (draft?.valid != true || !device.availableForHomeTask || !networkAvailable)) return
        sending = item.id
        pending = null
        scope.launch {
            try {
                val sessionId = existing ?: run {
                    val response = runInterruptible(Dispatchers.IO) {
                        check(current())
                        client.askAboutRun(device, item, checkNotNull(draft))
                    }
                    if (!current()) return@launch
                    links[item.id] = response.sessionId
                    if (!response.submitted) return@launch
                    drafts[item.id] = checkNotNull(draft).copy(acceptedSessionId = response.sessionId)
                    response.sessionId
                }
                // Only repeat the read while the desktop publishes the new session.
                for (attempt in 0..4) {
                    if (!current()) return@launch
                    try {
                        val session = runInterruptible(Dispatchers.IO) { client.snapshot(sessionId, device.id).session }
                        if (session != null && current()) {
                            if (drafts[item.id]?.acceptedSessionId == sessionId) drafts.remove(item.id)
                            open(session)
                            return@launch
                        }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        if (attempt == 4) pending = item.id
                    }
                    if (attempt < 4) delay(1400)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                pending = item.id
            } finally {
                sending = null
            }
        }
    }
    var page by remember { mutableStateOf(AutomationHistoryPage(emptyList(), null)) }
    var request by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf(true) }
    var failed by remember { mutableStateOf(false) }
    var unavailable by remember { mutableStateOf(false) }
    LaunchedEffect(request, epoch) {
        busy = true
        failed = false
        try {
            val next = runInterruptible(Dispatchers.IO) {
                if (reference == null) client.automationHistory(device.id, kind, page.next)
                else client.scheduleHistory(device.id, reference)
            }
            if (current()) page = page.append(next)
            else dismiss()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (e: Exception) {
            unavailable = reference != null && (e as? RemoteApiException)?.code in setOf(47300, 47002)
            failed = true
        } finally {
            busy = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
        if (!embedded) {
            Text(stringResource(kind.label), style = MaterialTheme.typography.titleLarge)
            Text(if (kind == AutomationKind.IM) device.name + " · " + stringResource(R.string.desktop_history_read) else device.name,
                style = MaterialTheme.typography.bodySmall)
        }
        LazyColumn(Modifier.fillMaxWidth().weight(1f, fill = false),
            contentPadding = PaddingValues(vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            itemsIndexed(page.items, key = { _, row -> row.id }) { index, item ->
                if (embedded) {
                    val zone = java.time.ZoneId.systemDefault()
                    val day = item.time.atZone(zone).toLocalDate()
                    val previous = page.items.getOrNull(index - 1)
                    if (day != previous?.time?.atZone(zone)?.toLocalDate()) {
                        Text(day.toString(), Modifier.padding(bottom = 6.dp), style = LobsterTypography.Emphasis)
                    }
                }
                Card(Modifier.fillMaxWidth()) {
                    SelectionContainer {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (embedded) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                LobsterIcon(LobsterIconName.Computer, 16.dp)
                                Text(device.displayName, style = LobsterTypography.Caption)
                            }
                            Text(item.title, style = MaterialTheme.typography.titleMedium)
                            Text(RemoteSessionTimeFormatter.format(item.time) + " · " + stringResource(item.status),
                                style = MaterialTheme.typography.bodySmall)
                            if (item.missed) Text(stringResource(R.string.desktop_history_missed), color = MaterialTheme.colorScheme.error)
                            if (item.question.isNotEmpty()) Text(item.question, style = MaterialTheme.typography.titleSmall)
                            var expanded by remember { mutableStateOf(false) }
                            var clipped by remember { mutableStateOf(false) }
                            Text(item.answer.ifEmpty { stringResource(R.string.desktop_history_none) },
                                maxLines = if (embedded && !expanded) 5 else Int.MAX_VALUE,
                                overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                                onTextLayout = { if (embedded && !expanded) clipped = it.hasVisualOverflow })
                            if (embedded && (expanded || clipped)) TextButton({ expanded = !expanded }) {
                                Text(scheduleExpandLabel(expanded))
                            }
                            if (item.partial && item.answer.isNotEmpty()) Text(stringResource(R.string.desktop_history_partial))
                        }
                    }
                    if (interactive && (item.linkedSession != null || (item.acceptsQuestion || item.allowsIndependentTask) && client.supportsRunQuestions)) {
                        RunQuestionEditor(device, item.allowsIndependentTask, item.linkedSession != null || item.id in links,
                            sending != null, pending == item.id, networkAvailable,
                            drafts[item.id]?.takeUnless { it.acceptedSessionId != null &&
                                it.acceptedSessionId == (item.linkedSession ?: links[item.id]) },
                            { drafts[item.id] = RunQuestionDraft(it) }, { submit(item) })
                    }
                }
            }
            item {
                when {
                    busy -> CircularProgressIndicator()
                    unavailable -> Text(scheduleText("暂无可读结果", "No result available"))
                    failed -> {
                        Text(stringResource(R.string.desktop_history_error))
                        TextButton(onClick = { request++ }) { Text(stringResource(R.string.desktop_history_retry)) }
                    }
                    page.next != null -> TextButton(onClick = { request++ }) { Text(stringResource(R.string.desktop_history_more)) }
                    page.items.isEmpty() -> Text(stringResource(R.string.desktop_history_empty))
                }
            }
        }
    }
}

@Composable
private fun RunQuestionEditor(device: RemoteDesktop, fromIm: Boolean, linked: Boolean, busy: Boolean, pending: Boolean,
    online: Boolean, draft: RunQuestionDraft?, update: (String) -> Unit, send: () -> Unit) {
    var creatingTask by remember { mutableStateOf(false) }
    Column(Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (linked) {
            if (draft?.valid == true) {
                Text(stringResource(R.string.desktop_history_unsent), style = MaterialTheme.typography.bodySmall)
                SelectionContainer { Text(draft.text) }
            }
            TextButton(enabled = !busy, onClick = send) { Text(stringResource(R.string.desktop_history_open)) }
        } else if (fromIm && draft == null && !creatingTask) {
            TextButton(onClick = { creatingTask = true }) { Text(stringResource(R.string.desktop_history_im_create)) }
        } else if (!device.hasControlAccess || "session.create" !in device.capabilities) {
            Text(stringResource(R.string.desktop_history_control), style = MaterialTheme.typography.bodySmall)
        } else {
            Text(stringResource(if (fromIm) R.string.desktop_history_im_hint else R.string.desktop_history_hint), style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(value = draft?.text.orEmpty(), onValueChange = { if (it.length <= 4000) update(it) },
                modifier = Modifier.fillMaxWidth(), enabled = !busy, maxLines = 5,
                placeholder = { Text(stringResource(if (fromIm) R.string.desktop_history_im_ask else R.string.desktop_history_ask)) })
            if (!online || !device.isOnline) {
                Text(stringResource(R.string.desktop_history_offline), style = MaterialTheme.typography.bodySmall)
            }
            Button(enabled = !busy && draft?.valid == true && online && device.availableForHomeTask, onClick = send) {
                Text(stringResource(if (fromIm) R.string.desktop_history_im_send else R.string.desktop_history_send))
            }
        }
        if (pending) Text(stringResource(R.string.desktop_history_pending), style = MaterialTheme.typography.bodySmall)
    }
}
