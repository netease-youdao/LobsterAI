package com.youdao.lobsterai

import android.content.SharedPreferences
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.runtime.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

internal val desktopOffline get() = scheduleText("请在电脑上运行应用并保持联网。", "Keep the desktop app open and connected.")
internal val desktopAuthorize get() = scheduleText("在电脑的「连接手机」中选中本机，授权查看或管理电脑定时任务。",
    "In Connect phone on your computer, select this phone and grant schedule access.")
internal val desktopPending get() = scheduleText("结果待核对，请勿重复提交。", "Confirmation pending. Avoid submitting twice.")
internal val desktopReadOnly get() = scheduleText("请在电脑上修改", "Edit this task on the computer")

private fun failure(code: Int?) = when (code) {
    47002, 47039, 47305 -> desktopAuthorize
    47001, 47003 -> desktopOffline
    47017 -> scheduleText("请升级桌面端并重试。", "Update the desktop app and try again.")
    47008 -> scheduleText("列表已变化，请刷新。", "This list has changed. Refresh to continue.")
    47011 -> scheduleText("操作过于频繁，请稍后重试。", "Too many requests. Try again later.")
    47012, 47019 -> scheduleText("请检查内容长度、时间和时区。", "Check text length, time and time zone.")
    47029, 47042 -> scheduleText("模型或工作区已更新，请重新选择。", "The model or workspace changed. Select it again.")
    47300 -> scheduleText("任务不可用或已被删除，请刷新。", "Task unavailable or deleted. Refresh to continue.")
    47301, 47302 -> scheduleText("电脑上的任务已变化，请核对后再操作。", "The task changed. Review before continuing.")
    47303 -> scheduleText("任务正在运行，请刷新。", "A run is in progress. Refresh to continue.")
    47304 -> scheduleText("预览已失效，请重新确认。", "The preview has expired. Review again.")
    47306, DesktopScheduleSession.EXPIRED -> scheduleText("请求已超时，请刷新。", "Request timed out. Refresh to continue.")
    DesktopScheduleSession.PENDING -> desktopPending
    else -> scheduleText("无法获取电脑确认，请稍后重试。", "Could not confirm with the computer. Try again later.")
}

internal class DesktopScheduleStore(
    val device: RemoteDesktop,
    private val client: RemoteDevicesClient,
    private val scope: CoroutineScope,
    journal: SharedPreferences,
    val navigation: ScheduleNavigation,
) {
    private val session = DesktopScheduleSession(client, device, journal) { waiting = it }
    var access by mutableStateOf<DesktopAccess?>(null); private set
    var loaded by mutableStateOf(false); private set
    var busy by mutableStateOf(false); private set
    var waiting by mutableStateOf<String?>(null); private set
    var problem by mutableStateOf<String?>(null); private set
    var notice by mutableStateOf<String?>(null)
    private var pendingTargets by mutableStateOf<Set<String>>(emptySet())
    val pending get() = pendingTargets.isNotEmpty()
    var historyRevision by mutableIntStateOf(0); private set
    var plans by mutableStateOf<DesktopPage<DesktopPlan>?>(null); private set
    var detail by mutableStateOf<DesktopPlan?>(null); private set
    var runs by mutableStateOf<DesktopPage<DesktopRun>?>(null); private set
    var editor by mutableStateOf<DesktopEditor?>(null); private set
    var draft by mutableStateOf<DesktopDraft?>(null)
    var preview by mutableStateOf<DesktopPreview?>(null)
    var conflict by mutableStateOf<DesktopEditor?>(null); private set
    var history by mutableStateOf<DesktopHistoryRef?>(null)
    var deferredRefresh by mutableStateOf(false); private set
    val planScroll = LazyListState()
    val detailScroll = LazyListState()
    private var refreshQueued = false
    private var staleList = false

    val readable get() = access?.readable == true
    val writable get() = device.hasControlAccess && access?.manageable == true
    val canCreate get() = "" !in pendingTargets && writable && access?.allows("create") == true && access?.allows("preview") == true
    val nested get() = detail != null || editor != null || history != null || preview != null

    fun can(plan: DesktopPlan, action: String): Boolean {
        val permissions = access ?: return false
        if (action !in DesktopScheduleWire.reads && (!writable || plan.id in pendingTargets)) return false
        if (action in setOf("update", "resume", "runNow") && !permissions.allows("preview")) return false
        return plan.allows(permissions, action)
    }

    private fun launch(operation: suspend () -> Unit) {
        if (busy) return
        busy = true
        problem = null
        notice = null
        scope.launch {
            try {
                operation()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val code = (e as? DesktopProblem)?.code ?: (e as? RemoteApiException)?.code
                if (code in setOf(47002, 47039, 47305, 47001, 47003, 47017) ||
                    e is RemoteApiException && e.httpStatus in setOf(401, 403)) {
                    access = null
                    plans = null
                    clearDetail()
                    if (client.historyReadable) navigation.desktopResults = true
                } else if (code == 47300 && (detail != null || editor != null) && !pending) {
                    clearDetail()
                    staleList = true
                    plans = null
                }
                problem = failure(code)
                if (code == 47301 && editor?.plan != null && editor?.plan?.id !in pendingTargets) {
                    try {
                        val latest = get(checkNotNull(editor?.plan).id)
                        if (can(latest, "update")) conflict = loadEditor(latest)
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        clearDetail()
                        plans = null
                    }
                }
            } finally {
                loaded = true
                busy = false
                if (refreshQueued) {
                    refreshQueued = false
                    onChanged()
                }
            }
        }
    }

    private fun clearDetail() {
        closeEditor()
        detail = null
        runs = null
        history = null
    }

    fun closeEditor() {
        editor = null
        draft = null
        preview = null
        conflict = null
        problem = null
    }

    fun back() {
        when {
            history != null -> history = null
            preview != null -> preview = null
            editor != null -> closeEditor()
            else -> { clearDetail(); problem = null }
        }
        if (!nested && (staleList || deferredRefresh)) refresh()
    }

    fun onChanged() {
        if (busy) { refreshQueued = true; return }
        if (editor != null || preview != null) {
            deferredRefresh = true
            launch {
                val previous = access
                checkAccess()
                if (previous?.binding == access?.binding && readable) notice = failure(47301)
            }
        } else {
            historyRevision++
            if (history == null) refresh() else launch { checkAccess() }
        }
    }

    private suspend fun checkAccess() {
        val current = DesktopAccess(session.read { client.scheduleCapabilities(device.id) })
        if (!current.readable || (access != null && access?.binding != current.binding)) {
            clearDetail()
            plans = null
        }
        access = current
        if (!readable && client.historyReadable) navigation.desktopResults = true
    }

    fun refresh(manual: Boolean = false) = launch {
        if (manual) historyRevision++
        if (!client.desktopSchedulesSupported || !device.isOnline) {
            navigation.desktopResults = client.historyReadable
            return@launch
        }
        checkAccess()
        val permission = checkNotNull(access)
        if (!readable) return@launch
        val entries = session.pending(permission)
        pendingTargets = entries.keys
        for ((target, entry) in entries) {
            try {
                session.reconcile(permission, target, entry, manual)
                notice = scheduleText("电脑已确认上次操作。", "The computer confirmed your previous request.")
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is RemoteApiException && (e.httpStatus == 403 || e.isSyncTargetChanged)) throw e
                notice = scheduleText("请检查上次操作及最新状态。", "Check your last request and the latest task state.")
            }
        }
        if (entries.isNotEmpty()) pendingTargets = session.pending(permission).keys
        if (navigation.desktopResults && client.historyReadable) return@launch
        navigation.desktopResults = false
        deferredRefresh = false
        if (detail == null) loadPlans() else loadDetail(checkNotNull(detail).id)
    }

    private suspend fun read(request: JSONObject) = session.execute(checkNotNull(access), request)

    private suspend fun loadPlans(append: Boolean = false) {
        val before = plans.takeIf { append }
        val query = JSONObject().put("type", "list").put("stateFilter", navigation.desktopFilter.value)
            .put("cursor", before?.next)
        plans = DesktopPage.decode(read(query), before, ::DesktopPlan, DesktopPlan::id)
        staleList = false
    }

    fun morePlans() = launch { loadPlans(true) }

    fun filter(value: DesktopFilter) = launch {
        navigation.desktopFilter = value
        plans = null
        planScroll.scrollToItem(0)
        loadPlans()
    }

    private suspend fun get(id: String) = DesktopPlan(read(JSONObject().put("type", "get").put("scheduleId", id)))
        .also { require(it.id == id) }

    private suspend fun loadDetail(id: String) {
        val item = get(id)
        detail = item
        runs = null
        if (can(item, "runs")) loadRuns()
    }

    fun open(plan: DesktopPlan) = launch {
        if (can(plan, "get")) {
            detailScroll.scrollToItem(0)
            loadDetail(plan.id)
        }
    }

    private suspend fun loadRuns(append: Boolean = false) {
        val before = runs.takeIf { append }
        val query = JSONObject().put("type", "runs").put("scheduleId", checkNotNull(detail).id)
            .put("cursor", before?.next)
        runs = DesktopPage.decode(read(query), before, ::DesktopRun, DesktopRun::id)
    }

    fun moreRuns() = launch { loadRuns(true) }

    private suspend fun loadEditor(plan: DesktopPlan?): DesktopEditor {
        val agents = session.read { client.agentCatalog(device) }?.items.orEmpty().filter { it.canCreate }
        if (plan == null && agents.isEmpty()) throw DesktopProblem(47029)
        val models = session.read { client.agentSettingsModels(device.id) }.filter { it.available }
        return DesktopEditor(plan, DesktopDraft.initial(plan, checkNotNull(access), agents), agents, models)
    }

    fun edit(plan: DesktopPlan?) = launch {
        val current = plan?.let { get(it.id) }
        if (current != null && (!can(current, "update") || current.revision != plan.revision)) throw DesktopProblem(47301)
        if (current == null && !canCreate) throw DesktopProblem(47305)
        editor = loadEditor(current)
        draft = editor?.initial
    }

    fun rebase(merged: DesktopDraft) {
        val updated = checkNotNull(conflict)
        editor = updated
        detail = updated.plan
        draft = merged
        preview = null
        conflict = null
        problem = null
        staleList = true
    }

    fun review() = launch {
        val now = checkNotNull(access?.clock).now
        val intent = checkNotNull(editor).intent(checkNotNull(draft), now)
        prepare(intent)
    }

    private suspend fun prepare(intent: JSONObject) {
        val result = read(JSONObject().put("type", "preview").put("intent", intent))
        preview = DesktopPreview(intent, result, if (editor != null) editor?.plan else detail)
    }

    fun action(plan: DesktopPlan, type: String) = launch {
        check(can(plan, type))
        val intent = plan.intent(type)
        if (type == "resume" || type == "runNow") {
            if (detail == null) {
                detail = get(plan.id)
                staleList = true
            }
            prepare(intent)
        } else write(intent)
    }

    fun confirm() = launch {
        val reviewed = checkNotNull(preview)
        preview = null
        val now = checkNotNull(access?.clock).now
        if (now >= reviewed.deadline) throw DesktopProblem(47304)
        write(reviewed.confirm(now))
    }

    private suspend fun write(intent: JSONObject) {
        val permission = checkNotNull(access)
        check(writable)
        val result = try {
            session.execute(permission, intent)
        } finally {
            pendingTargets = session.pending(permission).keys
            if (intent.field("scheduleId").orEmpty() in pendingTargets) {
                clearDetail()
            }
        }
        val type = intent.getString("type")
        notice = when (type) {
            "stopRun" -> scheduleText("正在停止本次运行…", "Stopping this run…")
            "runNow" -> scheduleText("已登记启动，请查看运行记录。", "Start requested. Check run history.")
            "delete" -> scheduleText("电脑已删除任务。", "Task deleted on the computer.")
            else -> scheduleText("已保存到 ${device.displayName}", "Saved on ${device.displayName}")
        }
        val showDetail = detail != null || editor != null
        clearDetail()
        staleList = true
        val id = result.field("scheduleId") ?: intent.field("scheduleId")
        if (showDetail && type != "delete" && id != null && permission.allows("get")) loadDetail(id)
        else loadPlans()
    }
}
