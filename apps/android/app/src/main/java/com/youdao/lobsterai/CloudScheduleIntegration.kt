package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.time.ZoneId

internal fun scheduleText(zh: String, en: String) =
    if (L10n.languageTag == AppLanguage.SIMPLIFIED_CHINESE.languageTag) zh else en

internal val scheduleTitle get() = scheduleText("定时任务", "Scheduled tasks")
internal val JSONObject?.offersSchedules get() = this?.optJSONObject("features")?.opt("scheduledTasks") == true
internal val JSONObject?.offersScheduleAgent get() =
    offersSchedules && this?.optJSONObject("schedulePolicy")?.opt("supportsAgentTools") == true

internal fun JSONObject?.scheduleTimeZone(mode: String, zone: String = ZoneId.systemDefault().id): String? {
    if (!offersScheduleAgent || mode != "standard") return null
    return when {
        zone == "GMT" || zone == "UTC" -> "UTC"
        '/' in zone && zone in ZoneId.getAvailableZoneIds() -> zone
        else -> null
    }
}

internal fun JSONObject.isScheduledTask() = opt("isScheduledTask") as? Boolean
    ?: (field("latestRunId").isScheduledRun() || optJSONObject("run")?.field("runId").isScheduledRun())

internal fun String?.isScheduledRun() = this?.startsWith("run_sch_") == true

internal fun List<CloudTimelineRow>.scheduledResultIndex(runId: String): Int {
    val answer = indexOfLast { it.runId == runId && it.section == "messages" && it.item.field("role") == "assistant" }
    return if (answer >= 0) answer else indexOfLast { it.runId == runId && it.section in setOf("artifacts", "questions") }
}

/** The feed, detail and editor belong to one cloud identity. Never save prompt/result text in a Bundle. */
internal class ScheduleNavigation(val seed: String? = null, detail: String? = null) {
    var requestedDetail by mutableStateOf(detail)
    var desktopId by mutableStateOf<String?>(null)
    var desktopResults by mutableStateOf(false)
    var desktopFilter by mutableStateOf(DesktopFilter.ALL)
    var desktopNested by mutableStateOf(false)
    var desktopAccess by mutableStateOf<String?>(null)
    var desktopCanCreate by mutableStateOf(false)
    var allLocations by mutableStateOf(false)
    var locationChosen by mutableStateOf(seed != null || detail != null)
    var createAtLocation by mutableStateOf(false)
    var startedSeed by mutableStateOf(false)
    var editing by mutableStateOf(false)
    var runTarget by mutableStateOf<String?>(null)
    val plans by lazy { LazyListState() }
    val results by lazy { LazyListState() }
    var history by mutableStateOf(LazyListState())
    val expanded = mutableStateMapOf<String, Boolean>()
}

internal fun CloudWorkspace.openScheduleList(seed: String? = null, detail: String? = null) {
    schedules.closeDetail()
    schedules.filter = null
    schedules.results = false
    scheduleNavigation = ScheduleNavigation(seed, detail)
}

internal fun CloudWorkspace.beginScheduleChat(text: String): Boolean {
    if (!supportsScheduleAgent || !skillSelectionEditable) return false
    val standard = modes.firstOrNull { it.field("executionMode") == "standard" } ?: return false
    selectCreationMode(standard)
    if (creationMode != "standard") return false
    if (!cloud) select(true)
    scheduleDraft = text
    return true
}

@Composable
internal fun ScheduleComposerHeader(enabled: Boolean, remove: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.heightIn(min = 44.dp).clip(CircleShape).clickable(enabled = enabled, onClick = remove)
            .padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            LobsterIcon(LobsterIconName.ActivitySchedule, 17.dp)
            Text(scheduleTitle, style = LobsterTypography.Emphasis)
            LobsterIcon(LobsterIconName.Close, 14.dp, contentDescription = scheduleText("移除定时任务标签", "Remove schedule tag"))
        }
        Spacer(Modifier.weight(1f))
        Text(scheduleText("云端运行", "Runs in the cloud"), style = LobsterTypography.Caption,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
internal fun ScheduleSuggestions(empty: Boolean, onSelect: (String) -> Unit) {
    if (empty) Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        scheduleExamples.forEach { example ->
            Box(Modifier.heightIn(min = 44.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant)
                .clickable { onSelect(example) }.padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                Text(example, style = LobsterTypography.SecondaryBody)
            }
        }
    }
    Text(scheduleText("对话和定时执行均可能消耗积分", "Chat and scheduled runs may each use credits"),
        Modifier.padding(horizontal = 8.dp, vertical = 6.dp), style = LobsterTypography.Caption,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Page backwards in small batches. Loading a result must not silently jump to a newer answer. */
@Composable
internal fun ScheduleRunNavigation(
    ws: CloudWorkspace, run: String, list: LazyListState, timeline: List<CloudTimelineRow>, active: Boolean,
    onLocated: () -> Unit, onLatest: () -> Unit,
) {
    val target = remember(timeline, run) { timeline.scheduledResultIndex(run) }
    val cursors = remember(run) { mutableSetOf<String>() }
    val snapshots = remember(run) { mutableSetOf<String>() }
    var remaining by remember(run) { mutableIntStateOf(3) }
    var stopped by remember(run) { mutableStateOf(false) }
    var located by remember(run) { mutableStateOf(false) }
    LaunchedEffect(run, target, active, remaining > 0) {
        if (!active || located) return@LaunchedEffect
        if (target >= 0) {
            list.scrollToItem(target)
            located = true
            onLocated()
            return@LaunchedEffect
        }
        while (remaining > 0 && !stopped) {
            val snapshot = ws.snapshot ?: break
            if (snapshot.cloudTimelineEntries().scheduledResultIndex(run) >= 0) break
            val page = listOf("messages", "questions", "artifacts", "tools").firstNotNullOfOrNull { name ->
                val value = snapshot.optJSONObject(name)
                (value?.field("beforeCursor") ?: value?.field("nextCursor"))?.let { name to it }
            }
            val snapshotId = snapshot.optString("snapshotId")
            snapshots.add(snapshotId)
            if (page == null || snapshots.size > 2 || !cursors.add("$snapshotId/${page.first}/${page.second}")) {
                stopped = true
                break
            }
            try {
                ws.page(page.first)
                remaining--
            } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
            catch (_: Exception) { stopped = true }
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        when {
            target >= 0 -> Text(scheduleText("追问会接在当前会话末尾，不会修改原计划。",
                "Follow-ups continue at the end of this conversation and leave the schedule unchanged."),
                style = LobsterTypography.Caption, color = drawerPalette().secondary)
            stopped || remaining == 0 -> Text(scheduleText("暂未定位到本次结果，可以手动浏览。",
                "This run hasn't been located. You can browse the conversation."), style = LobsterTypography.Caption)
            else -> LobsterActivityIndicator()
        }
        Row {
            if (!stopped && target < 0 && remaining == 0) TextButton({ remaining = 3 }) {
                Text(scheduleText("继续查找", "Keep looking"))
            }
            TextButton(onLatest) { Text(scheduleText("前往最新", "Go to latest")) }
        }
    }
}
