package com.youdao.lobsterai

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal fun scheduleExpandLabel(expanded: Boolean) =
    if (expanded) scheduleText("收起", "Collapse") else scheduleText("展开", "Expand")

@Composable
internal fun ScheduleResultCard(
    record: ScheduleOccurrence, actions: ScheduleActions, history: Boolean, nav: ScheduleNavigation, list: LazyListState,
) = key(record.id, record.resultUnavailable, record.runId) {
    val store = actions.store
    val scope = rememberCoroutineScope()
    val preview = record.visibleText
    val expanded = nav.expanded[record.id] == true
    var clipped by remember(preview) { mutableStateOf(false) }
    var removed by remember { mutableStateOf(record.resultUnavailable) }
    var text by remember(preview) { mutableStateOf<String?>(null) }
    var cursor by remember(preview) { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun read() {
        if (loading || removed || !store.online || !record.canOpen) return
        loading = true
        error = null
        scope.launch {
            try {
                val page = try { store.readText(record.id, cursor) }
                catch (failure: CloudFailure) {
                    if (cursor == null || failure.reason != "CURSOR_EXPIRED") throw failure
                    cursor = null
                    store.readText(record.id, null)
                }
                text = if (cursor == null) page.text else text.orEmpty() + page.text
                cursor = page.nextCursor
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (failure: Exception) {
                if (failure is CloudFailure && failure.status in setOf(401, 403, 404, 410)) {
                    nav.expanded.remove(record.id)
                    text = null
                    removed = true
                    store.requestRefresh()
                } else error = failure.scheduleMessage
            } finally { loading = false }
        }
    }

    LaunchedEffect(expanded, record.resultTruncated, preview, store.visible, store.online) {
        if (removed) nav.expanded.remove(record.id)
        else if (store.visible && expanded && record.resultTruncated && text == null && preview != null) read()
    }
    val stamp = ScheduleClock.display(record.scheduledAt ?: record.createdAt, record.timeZone, seconds = history)
    val end = record.missedThrough?.takeIf { it != record.scheduledAt }
    val range = if (end == null) stamp else stamp + " – " + ScheduleClock.display(end, record.timeZone)
    val highlight = if (store.focusedOccurrence == record.id) {
        Modifier.border(1.dp, MaterialTheme.colorScheme.primary, RoundedCornerShape(18.dp))
    } else Modifier
    Column(Modifier.fillMaxWidth().testTag("schedule.result." + record.id).profileCard().then(highlight)
        .padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!history && record.scheduleTitle != null) {
            Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(enabled = store.online) {
                actions.detail(record.scheduleId)
            }, verticalAlignment = Alignment.CenterVertically) {
                Text(record.scheduleTitle, Modifier.weight(1f), style = LobsterTypography.CardTitle)
                LobsterIcon(LobsterIconName.ChevronRight, 16.dp, tint = drawerPalette().secondary)
            }
        }
        val manual = if (record.kind == "manual") scheduleText("手动 · ", "Manual · ") else ""
        Text(manual + range, style = LobsterTypography.Caption, color = drawerPalette().secondary)
        if (history && record.accepted && record.scheduledAt != null && record.scheduledAt != record.createdAt) {
            Text(scheduleText("已受理", "Accepted") + " · " + ScheduleClock.display(record.createdAt, record.timeZone, seconds = true),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
        }
        if (removed) {
            Text(scheduleText("结果已删除", "Result deleted"), color = drawerPalette().secondary)
            return@Column
        }
        if (preview == null) {
            Text(record.statusText(store.clock?.now), style = LobsterTypography.SecondaryBody)
        } else {
            Text(if (expanded) text ?: preview else preview, style = LobsterTypography.Body,
                maxLines = if (expanded) Int.MAX_VALUE else 4, overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!expanded) clipped = it.hasVisualOverflow })
            if (expanded) {
                val failure = error
                when {
                    loading -> ScheduleLoading()
                    failure != null -> ScheduleRetry(failure, ::read)
                    cursor != null -> TextButton(::read, enabled = store.online) {
                        Text(scheduleText("继续阅读", "Read more"))
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            if (preview != null && (expanded || clipped || record.resultTruncated)) TextButton({
                if (expanded) {
                    nav.expanded.remove(record.id)
                    list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == record.id }?.let { list.requestScrollToItem(it.index) }
                } else nav.expanded[record.id] = true
            }) { Text(scheduleExpandLabel(expanded)) }
            Spacer(Modifier.weight(1f))
            if (record.canOpen) TextButton({ actions.open(record) }, enabled = store.online) {
                Text(record.openLabel)
                LobsterIcon(LobsterIconName.ChevronRight, 14.dp)
            }
        }
    }
}
