package com.youdao.lobsterai

import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.time.Duration
import java.time.Instant

private val unavailable get() = scheduleText("服务暂时不可用，请稍后重试。", "Service unavailable. Try again later.")
private val pendingMessage get() = scheduleText("提交待核对，请勿重复提交。", "Check the pending request before submitting again.")
private val closedMessage get() = scheduleText("本次未提交，可重新确认。", "Not submitted. You can confirm again.")
private val rateLimit get() = scheduleText("请求过于频繁，请稍后刷新。", "Too many requests. Refresh later.")
private val journalFailed get() = scheduleText("无法安全保存提交记录，请检查设备存储并重试。", "Could not save the request. Check device storage and retry.")
private val offlineMessage get() = scheduleText("网络不可用，状态待更新", "Offline. Status may be out of date.")
internal val CloudFailure.definitiveScheduleRejection get() = code > 0 && status in setOf(400, 401, 402, 403, 404, 409, 413, 422, 429)
internal val CloudFailure.rejectedScheduleConfiguration get() = status == 409 && code == 48021 &&
    failure?.billing != true && reason in setOf(null, "CATALOG_CHANGED", "MODEL_UNAVAILABLE")
private val CloudFailure.cursorExpired get() = status == 410 && code == 48017 && reason == "CURSOR_EXPIRED"

internal val Throwable.scheduleMessage: String get() {
    if (this !is CloudFailure) return if (this is IOException) offlineMessage else unavailable
    if (status == 402 || failure?.billing == true) return when {
        failure?.personalCredits == true -> scheduleText("个人空间积分不足，请查看积分和用量。", "Insufficient personal credits. Check your usage.")
        failure?.code?.startsWith("ENTERPRISE_") == true ->
            scheduleText("企业空间积分已过期或额度不足，请联系企业管理员。", "Enterprise credits expired or insufficient. Contact your administrator.")
        else -> ScheduleOccurrence.reasonMessage("INSUFFICIENT_CREDITS")!!
    }
    if (status == 403 || reason == "OWNER_UNAVAILABLE") return scheduleText("需重新授权", "Reauthorization required")
    if (reason == "MODEL_UNAVAILABLE") return scheduleText("请选择可用模型", "Choose an available model")
    return when (code) {
        48011 -> scheduleText("请重新登录后再试。", "Sign in again and retry.")
        48012 -> scheduleText("内容不可用或无访问权限，请刷新。", "Content unavailable or access denied. Refresh to retry.")
        48013, 48024 -> when (this.field) {
            "title" -> scheduleText("请检查任务名称及长度。", "Check the task name and its length.")
            "prompt" -> scheduleText("请检查任务指令及长度。", "Check the instructions and their length.")
            "model", "model.modelRef" -> scheduleText("请选择可用模型", "Choose an available model")
            else -> scheduleText("没有可用的未来执行时间，请检查日期、时区和有效期。", "No future runs. Check the date, time zone and date range.")
        }
        48014, 48015, 48031 -> scheduleText("任务已更新，请核对最新设置后再操作。", "The task changed. Review its latest settings.")
        48021 -> scheduleText("请重新确认当前模型配置。", "Review the current model settings.")
        48030 -> scheduleText("下次计划时间已变化，请重新确认。", "The next run changed. Confirm again.")
        48032 -> scheduleText("上一次执行尚未结束，请查看进度。", "The previous run is still in progress.")
        48033 -> scheduleText("计划数量已达上限，请删除不再需要的计划。", "Schedule limit reached. Delete unused schedules.")
        48035 -> scheduleText("本次确认已过期，请重新确认后再运行。", "Confirmation expired. Confirm again before running.")
        48036 -> closedMessage
        else -> ScheduleOccurrence.reasonMessage(reason) ?: if (status == 429) rateLimit else unavailable
    }
}

/** A page refresh can update visible results without shifting what the user is reading. */
internal data class SchedulePageState(
    val items: List<ScheduleOccurrence> = emptyList(),
    val cursor: String? = null,
    val buffered: List<ScheduleOccurrence> = emptyList(),
    val loaded: Boolean = false,
    val loading: Boolean = false,
    val failure: String? = null,
    val more: Boolean = false,
    val generation: Long = 0,
) {
    fun reconcile(plans: List<CloudSchedule>): SchedulePageState {
        val accessible = plans.associateBy { it.id }
        fun visible(item: ScheduleOccurrence): ScheduleOccurrence? {
            val plan = accessible[item.scheduleId] ?: return null
            return plan.lastOccurrence?.takeIf { it.id == item.id && it.resultUnavailable } ?: item
        }
        return copy(items = items.mapNotNull(::visible), buffered = buffered.mapNotNull(::visible))
    }

    fun removeTask(id: String) = copy(
        items = items.filterNot { it.taskId == id }, buffered = buffered.filterNot { it.taskId == id },
        generation = generation + 1, loading = false,
    )

    fun accept(rows: List<ScheduleOccurrence>, nextCursor: String?, more: Boolean, holdTop: Boolean): SchedulePageState {
        val previous = items.associateBy { it.id }
        val fresh = rows.distinctBy { it.id }.map { previous[it.id]?.merging(it) ?: it }
        val incoming = fresh.associateBy { it.id }
        val keep = !more && holdTop && loaded && items.isNotEmpty()
        val updated = if (more || keep) items.map { incoming[it.id] ?: it } else emptyList()
        val additions = fresh.filterNot { it.id in previous }
        return copy(
            items = when {
                more -> updated + additions
                keep -> updated
                else -> fresh
            },
            buffered = when {
                more -> buffered.filterNot { it.id in incoming }
                keep -> additions
                else -> emptyList()
            },
            cursor = if (keep) cursor else nextCursor?.takeUnless { more && it == cursor },
            loading = false, loaded = true, failure = null, more = false,
        )
    }
}

/** Time-based refresh only checks for server-side changes. It never starts a run. */
internal class ScheduleRefreshPlan {
    private data class Check(val time: Instant, val step: Int)
    private val checks = mutableMapOf<String, Check>()
    private var disconnects = 0

    fun delayMs(rows: List<CloudSchedule>, now: Instant, subscribed: Boolean): Long {
        var next = now.plusSeconds(60)
        val keep = mutableSetOf<String>()
        for (row in rows) {
            val retry = ScheduleClock.parse(row.inFlight?.recovery?.retryAt)
            if (retry != null && retry > now) next = minOf(next, retry.plusSeconds(5))
            if (row.status != ScheduleStatus.ACTIVE) continue
            val due = ScheduleClock.parse(row.nextFireAt) ?: continue
            if (row.lastOccurrence?.kind == "scheduled" && row.lastOccurrence.scheduledAt == row.nextFireAt) continue
            val key = row.id + "/" + row.nextFireAt
            keep.add(key)
            var check = checks[key] ?: Check(due.plusSeconds(5), 0)
            if (now >= check.time) {
                val seconds = when (check.step) { 0 -> 10L; 1 -> 30L; else -> 60L }
                check = Check(now.plusSeconds(seconds), check.step + 1)
            }
            checks[key] = check
            next = minOf(next, check.time)
        }
        checks.keys.retainAll(keep)
        if (!subscribed && rows.any { it.inFlight != null }) {
            next = minOf(next, now.plusSeconds(when (disconnects++) { 0 -> 5L; 1 -> 10L; else -> 30L }))
        } else disconnects = 0
        return maxOf(1_000L, Duration.between(now, next).toMillis())
    }
}

/** Scope and transport come from the same authenticated workspace as normal cloud conversations. */
internal interface ScheduleSource {
    val identity: String?
    val enterprise: Boolean
    val caps: JSONObject?
    val catalog: JSONObject?
    val ready: Boolean
    suspend fun json(path: String, body: JSONObject? = null, query: Map<String, String> = emptyMap()): JSONObject
}

private class CloudScheduleSource(private val cloud: CloudWorkspace) : ScheduleSource {
    override val identity: String? get() {
        val api = cloud.api
        val env = api.environment ?: return null
        val account = api.identity ?: return null
        return JSONArray(listOf(api.scope.environment.name, env, account)).toString()
    }
    override val enterprise get() = cloud.api.identity?.let { JSONArray(it).optString(1) == "enterprise" } == true
    override val caps get() = cloud.caps
    override val catalog get() = cloud.catalog
    override val ready get() = !cloud.discovering && !cloud.discoveryError
    override suspend fun json(path: String, body: JSONObject?, query: Map<String, String>) =
        cloud.api.json(path, body, query)
}

/** Only opaque identifiers and operation names reach disk. A pending key can be resolved, never replayed. */
internal interface ScheduleJournal {
    fun load(identity: String): List<ScheduleIntent>
    suspend fun record(identity: String, intent: ScheduleIntent, remove: Boolean)
    fun destroy()
}

private class PreferenceScheduleJournal(private val prefs: SharedPreferences, owner: String) : ScheduleJournal {
    private val prefix = "schedule." + owner.toByteArray().cloudHash() + "."
    private fun prefix(identity: String) = prefix + identity.toByteArray().cloudHash() + "."

    override fun load(identity: String): List<ScheduleIntent> {
        val namespace = prefix(identity)
        return prefs.all.mapNotNull { (key, value) ->
            if (!key.startsWith(namespace)) return@mapNotNull null
            ScheduleIntent.fromJson(JSONObject(value as String)).also { require(key == namespace + it.id) }
        }
    }

    override suspend fun record(identity: String, intent: ScheduleIntent, remove: Boolean) = withContext(Dispatchers.IO) {
        val key = prefix(identity) + intent.id
        val edit = prefs.edit()
        if (remove) edit.remove(key) else edit.putString(key, intent.check.put("id", intent.id).toString())
        check(edit.commit())
    }

    override fun destroy() {
        val edit = prefs.edit()
        prefs.all.keys.filter { it.startsWith(prefix) }.forEach { edit.remove(it) }
        edit.apply()
    }
}

/** UI-thread store. Reads belong to a page generation and writes survive navigation until a matching receipt. */
internal class CloudScheduleStore(private val source: ScheduleSource, private val journal: ScheduleJournal) {
    constructor(cloud: CloudWorkspace, prefs: SharedPreferences, owner: String) :
        this(CloudScheduleSource(cloud), PreferenceScheduleJournal(prefs, owner))

    var plans by mutableStateOf(emptyList<CloudSchedule>()); private set
    var loaded by mutableStateOf(false); private set
    var loading by mutableStateOf(false); private set
    var failure by mutableStateOf<String?>(null); private set
    var notice by mutableStateOf<String?>(null)
    var detail by mutableStateOf<CloudSchedule?>(null); private set
    var detailId by mutableStateOf<String?>(null); private set
    var detailFailure by mutableStateOf<String?>(null); private set
    var feed by mutableStateOf(SchedulePageState()); private set
    var history by mutableStateOf(SchedulePageState()); private set
    var pending by mutableStateOf(emptyList<ScheduleIntent>()); private set
    private enum class RequestPhase { SENDING, RESOLVING }
    private var requests by mutableStateOf(emptyMap<String, RequestPhase>())
    val submitting get() = requests.keys
    // Switches show progress inline. Keep the recovery card mounted throughout a manual check.
    val pendingNotices get() = pending.filterNot { it.operation.isToggle && requests[it.id] == RequestPhase.SENDING }
    var online by mutableStateOf(true)
    var visible by mutableStateOf(false); private set
    var clock by mutableStateOf<ScheduleClock?>(null); private set
    var syncedAt by mutableStateOf<String?>(null); private set
    var results by mutableStateOf(false)
    var filter by mutableStateOf<ScheduleStatus?>(null)
    var focusedOccurrence by mutableStateOf<String?>(null)
    var completed by mutableStateOf<ScheduleOccurrence?>(null)
    var receipt by mutableStateOf<ScheduleReceipt?>(null)
    var closedDraft by mutableStateOf<ScheduleIntent?>(null)
    var needsDiscovery by mutableStateOf(false)
    var holdFeed = false
    var holdHistory = false
    var subscribed = false
    private var journalReady by mutableStateOf(false)
    private var scope by mutableStateOf<String?>(null)
    private var readGeneration = 0L
    private var retryAt by mutableStateOf(0L)
    private var feedNeedsRefresh = false
    private var refreshAfterRead = false
    private val refreshRequests = Channel<Unit>(Channel.CONFLATED)
    private var refreshPlan = ScheduleRefreshPlan()
    private val announced = mutableSetOf<String>()
    private val uptime get() = System.nanoTime() / 1_000_000
    private val waitMs get() = maxOf(0L, retryAt - uptime)

    val scheduleIdentity get() = source.identity
    val supported get() = source.caps.offersSchedules
    val policy get() = source.caps?.optJSONObject("schedulePolicy")?.let {
        runCatching { CloudSchedulePolicy.fromJson(it) }.getOrNull()
    }
    val catalog get() = source.catalog
    val mode get() = catalog?.cloudRows("executionModes")?.firstOrNull { it.field("executionMode") == "standard" }
    val space get() = if (source.enterprise) scheduleText("当前企业空间", "Enterprise workspace")
        else scheduleText("个人空间", "Personal workspace")
    val canShowList get() = supported && loaded && scope == scheduleIdentity
    val canManage get() = visible && canShowList && online && failure == null && journalReady && waitMs == 0L
    val allowsActivation get() = canManage && activationMessage == null
    val activationMessage: String? get() {
        val policy = policy
        val standard = mode
        return when {
            !online -> offlineMessage
            !visible || !canShowList || failure != null -> null
            !journalReady -> journalFailed
            waitMs > 0 -> rateLimit
            policy?.dispatchEnabled == false -> scheduleText("云端自动触发已暂停", "Automatic scheduling is paused")
            policy?.allowsActivation != true -> ScheduleOccurrence.reasonMessage(policy?.reason) ?:
                scheduleText("暂时无法启用或修改任务。可查看、暂停和删除已有计划。", "You can currently view, pause or delete existing schedules.")
            !source.ready || source.caps?.optJSONObject("features")?.opt("mainAgent") != true ||
                catalog?.field("catalogVersion") == null || standard?.cloudRows("models").isNullOrEmpty() ||
                standard?.optJSONObject("availability")?.permitsCloud() == false ->
                    scheduleText("暂时没有可用的定时任务模型，请刷新后重试。", "No models available for scheduling. Refresh to retry.")
            clock == null -> scheduleText("未能同步云端时间，请刷新后重试。", "Could not sync cloud time. Refresh to retry.")
            else -> null
        }
    }

    fun locked(id: String?) = pending.any { it.scheduleId == id }

    suspend fun enter() {
        if (scope != scheduleIdentity) reset()
        if (!supported) return
        val identity = scheduleIdentity ?: return
        scope = identity
        visible = true
        if (!journalReady) {
            journalReady = try {
                pending = journal.load(identity)
                true
            } catch (_: Exception) { false }
        }
        if (clock == null) clock = ScheduleClock.from(policy?.serverNow)
        if (policy?.supportsResultFeed != true) results = false
        refresh()
    }

    fun leave(privacy: Boolean = false) {
        visible = false
        invalidateReads()
        if (privacy) clearPrivateViews()
    }

    private fun clearPrivateViews() {
        loaded = false
        plans = emptyList()
        detail = null
        completed = null
        feed = SchedulePageState()
        history = SchedulePageState()
        holdFeed = false
        holdHistory = false
        clock = null
        syncedAt = null
    }

    private fun invalidateReads() {
        readGeneration++
        refreshAfterRead = false
        loading = false
        feed = feed.copy(loading = false)
        history = history.copy(loading = false)
    }

    fun reset(deleted: Boolean = false) {
        leave(privacy = true)
        if (deleted) journal.destroy()
        scope = null
        journalReady = false
        detailId = null
        detailFailure = null
        failure = null
        notice = null
        receipt = null
        closedDraft = null
        results = false
        filter = null
        focusedOccurrence = null
        pending = emptyList()
        requests = emptyMap()
        needsDiscovery = false
        retryAt = 0L
        announced.clear()
        refreshPlan = ScheduleRefreshPlan()
    }

    fun requestRefresh() {
        if (!visible) return
        if (loading) refreshAfterRead = true else refreshRequests.trySend(Unit)
    }

    suspend fun observe() {
        while (visible && supported && scope == scheduleIdentity) {
            val rows = if (detailId == null) plans else listOfNotNull(detail)
            val interval = clock?.let { refreshPlan.delayMs(rows, it.now, subscribed) } ?: 60_000L
            if (withTimeoutOrNull(interval) { refreshRequests.receive() } != null) {
                delay(350)
                refreshRequests.tryReceive()
            }
            if (waitMs > 0) delay(waitMs)
            refresh()
        }
    }

    private fun current(generation: Long) =
        visible && supported && readGeneration == generation && scope != null && scope == scheduleIdentity

    private fun failed(error: Exception) {
        if (error !is CloudFailure) return
        error.retryAfterMs?.takeIf { it > 0 }?.let {
            retryAt = maxOf(retryAt, uptime + it)
            requestRefresh()
        }
        val environmentChanged = error.status == 410 && error.code == 48017 && !error.cursorExpired
        if (error.rejectedScheduleConfiguration || environmentChanged) needsDiscovery = true
        if (error.status in setOf(401, 403) || environmentChanged) {
            invalidateReads()
            clearPrivateViews()
            detailId = null
            detailFailure = null
            focusedOccurrence = null
            failure = error.scheduleMessage
        }
    }

    private fun updateTime(stamp: String?) {
        clock = ScheduleClock.from(stamp)
        syncedAt = stamp?.takeIf { clock != null }
    }

    suspend fun refresh() {
        val generation = readGeneration
        if (!current(generation) || loading) return
        if (!online) {
            failure = offlineMessage
            return
        }
        if (waitMs > 0) {
            requestRefresh()
            return
        }
        loading = true
        val id = detailId
        try {
            // After redaction, establish list access before showing even a retained detail route.
            if (id == null || !loaded) {
                val list = source.json("schedules")
                if (!current(generation)) return
                val old = plans.associateBy { it.id }
                list.getJSONArray("items")
                plans = list.cloudRows("items").map { CloudSchedule.fromJson(it) }
                    .filterNot { it.status == ScheduleStatus.DELETED }.distinctBy { it.id }
                    .map { value -> old[value.id]?.merging(value) ?: value }
                    .sortedWith(CloudSchedule.ordered)
                for (plan in plans) {
                    val latest = plan.lastOccurrence ?: continue
                    if (old[plan.id]?.inFlight?.id == latest.id && latest.terminal && announced.add(latest.id)) completed = latest
                }
                updateTime(list.getString("serverNow"))
                loaded = true
                failure = null
                feed = feed.reconcile(plans)
                feedNeedsRefresh = true
            }
            if (id != null) {
                val value = getDetail(id)
                if (!current(generation)) return
                val merged = detail?.merging(value) ?: value
                detail = merged
                if (value.serverNow != null) updateTime(value.serverNow)
                val summary = merged.copy(reauthorizationToken = null, prompt = null, model = null)
                val old = plans.firstOrNull { it.id == id }
                plans = (plans.filterNot { it.id == id } + (old?.merging(summary) ?: summary)).sortedWith(CloudSchedule.ordered)
                failure = null
                detailFailure = null
            }
        } catch (cancelled: CancellationException) {
            // Leaving a detail can invalidate its read without cancelling the screen's refresh loop.
            if (generation == readGeneration) throw cancelled
            return
        } catch (error: Exception) {
            if (!current(generation)) return
            if (id != null && error is CloudFailure && error.status == 404) {
                removePlan(id)
                notice = error.scheduleMessage
                closeDetail()
            } else {
                if (id != null) detailFailure = error.scheduleMessage
                failure = error.scheduleMessage
                failed(error)
            }
            return
        } finally {
            if (generation == readGeneration) {
                loading = false
                if (refreshAfterRead) {
                    refreshAfterRead = false
                    requestRefresh()
                }
            }
        }
        if (id != null) loadPage(history = true)
        else if (results || !feed.loaded && feed.failure == null) loadPage(history = false)
    }

    suspend fun showDetail(id: String, focus: String? = null) {
        cloudId(id)
        invalidateReads()
        detailId = id
        detail = null
        detailFailure = null
        history = SchedulePageState()
        holdHistory = false
        focusedOccurrence = focus
        refresh()
    }

    fun closeDetail() {
        invalidateReads()
        detailId = null
        detail = null
        detailFailure = null
        history = SchedulePageState()
        focusedOccurrence = null
        requestRefresh()
    }

    suspend fun selectTab(results: Boolean) {
        this.results = results && policy?.supportsResultFeed == true
        if (detailId != null) closeDetail()
        else if (this.results && !loading && (feedNeedsRefresh || !feed.loaded || feed.failure != null)) loadPage(history = false)
    }

    private fun removePlan(id: String) {
        plans = plans.filterNot { it.id == id }
        feed = feed.reconcile(plans)
        if (completed?.scheduleId == id) completed = null
    }

    fun removeTask(taskId: String) {
        fun CloudSchedule.retire(): CloudSchedule {
            val last = lastOccurrence
            return if (last?.taskId == taskId) copy(lastOccurrence = last.unavailable()) else this
        }
        plans = plans.map { it.retire() }
        detail = detail?.retire()
        feed = feed.removeTask(taskId)
        history = history.removeTask(taskId)
        if (completed?.taskId == taskId) completed = null
        requestRefresh()
    }

    suspend fun retryPage(history: Boolean) {
        val page = if (history) this.history else feed
        if (page.failure != null) loadPage(history, page.more)
    }

    suspend fun loadPage(history: Boolean, more: Boolean = false) {
        val generation = readGeneration
        if (!current(generation) || !online || waitMs > 0) return
        val path = when {
            history -> "schedules/" + (detailId ?: return) + "/occurrences"
            canShowList && policy?.supportsResultFeed == true -> "schedule-occurrences"
            else -> return
        }
        fun page() = if (history) this.history else feed
        fun set(value: SchedulePageState) { if (history) this.history = value else feed = value }
        val before = page()
        if (before.loading && (more || !before.more) || more && before.cursor == null) return
        val token = before.generation + 1
        fun valid() = current(generation) && page().generation == token
        set(before.copy(loading = true, more = more, generation = token))
        if (!history && !more) feedNeedsRefresh = false
        try {
            val query = if (more) mapOf("cursor" to requireNotNull(before.cursor)) else emptyMap()
            val result = source.json(path, query = query)
            if (!valid()) return
            result.getJSONArray("items")
            val rows = result.cloudRows("items").map { ScheduleOccurrence.fromJson(it) }.filter { !history || it.scheduleId == detailId }
            val accepted = page().accept(rows, result.field("nextCursor"), more, if (history) holdHistory else holdFeed)
            set(if (history) accepted else accepted.reconcile(plans))
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            if (!valid()) return
            if (more && error is CloudFailure && error.cursorExpired) {
                if (history) holdHistory = false else holdFeed = false
                set(page().copy(loading = false, cursor = null))
                loadPage(history)
                return
            }
            failed(error)
            if (!valid()) return
            val clear = error is CloudFailure && error.status in setOf(404, 410)
            val page = if (clear) SchedulePageState() else page()
            set(page.copy(loading = false, failure = error.scheduleMessage, more = more && page.cursor != null))
        } finally {
            if (valid() && page().loading) set(page().copy(loading = false))
        }
        if (valid() && !history && results && feedNeedsRefresh) loadPage(history = false)
    }

    private suspend fun read(path: String, body: JSONObject? = null, cursor: String? = null): JSONObject {
        val generation = readGeneration
        check(current(generation) && online && waitMs == 0L)
        try {
            val response = source.json(path, body, cursor?.let { mapOf("cursor" to it) }.orEmpty())
            if (!current(generation)) throw CancellationException("Schedules changed")
            return response
        } catch (error: CloudFailure) {
            if (!current(generation)) throw CancellationException("Schedules changed")
            // Interpretation has its own quota. Hitting it should not lock ordinary management.
            if (path != "schedules/interpret" || error.status in setOf(401, 403)) failed(error)
            throw error
        }
    }

    suspend fun getDetail(id: String) = CloudSchedule.fromJson(read("schedules/" + cloudId(id))).also {
        require(it.id == id && it.status != ScheduleStatus.DELETED)
    }

    suspend fun readText(id: String, cursor: String?): ScheduleResultText {
        val path = "schedule-occurrences/" + cloudId(id) + "/result"
        val data = try {
            read(path, cursor = cursor)
        } catch (error: CloudFailure) {
            if (error.status == 404) {
                feed = feed.copy(items = feed.items.map { if (it.id == id) it.unavailable() else it })
                requestRefresh()
            }
            throw error
        }
        return ScheduleResultText(data.getString("text"), data.field("nextCursor")?.takeUnless { it == cursor })
    }

    suspend fun preview(rule: ScheduleRule): SchedulePreview {
        val data = read("schedules/preview", cloudObject("rule" to rule.toJson()))
        return SchedulePreview.fromJson(data).also { require(it.isValid(rule)) }
    }

    suspend fun interpret(request: JSONObject): JSONObject {
        check(policy?.supportsDialogInterpretation == true)
        return read("schedules/interpret", request)
    }

    private fun checkWrite(identity: String, intent: ScheduleIntent) {
        if (scope != identity || scheduleIdentity != identity || intent.id !in submitting) {
            throw CancellationException("Schedule owner changed")
        }
    }

    suspend fun send(
        operation: ScheduleOperation,
        target: CloudSchedule? = null,
        command: JSONObject = JSONObject(),
    ): ScheduleReceipt {
        check(canManage && !locked(target?.id))
        check(allowsActivation || operation == ScheduleOperation.PAUSE || operation == ScheduleOperation.DELETE)
        if (operation == ScheduleOperation.RUN_NOW) check(target?.canRun == true)
        val identity = checkNotNull(scope)
        val generation = readGeneration
        val intent = ScheduleIntent.create(operation, target, command)
        // Lock synchronously, before suspending for durable storage or touching the network.
        pending += if (command.has("reauthorizationToken")) intent.redacted else intent
        requests += intent.id to RequestPhase.SENDING
        if (closedDraft?.scheduleId == target?.id) closedDraft = null
        try {
            try {
                journal.record(identity, intent, remove = false)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                checkWrite(identity, intent)
                pending = pending.filterNot { it.id == intent.id }
                notice = journalFailed
                journalReady = false
                throw error
            }
            checkWrite(identity, intent)
            if (!current(generation) || !canManage) throw CancellationException("Left schedules before submission")
            val value = try {
                ScheduleReceipt.fromJson(source.json(intent.path, intent.command)).also { require(it.matches(intent)) }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) {
                checkWrite(identity, intent)
                if (error is CloudFailure && error.definitiveScheduleRejection) {
                    settle(identity, intent, null)
                    notice = when {
                        operation == ScheduleOperation.RUN_NOW && error.rejectedScheduleConfiguration ->
                            scheduleText("未能立即运行。云端无法确认任务的模型或工具配置。", "Could not run. Check the saved model and tools.")
                        operation == ScheduleOperation.RESUME && error.rejectedScheduleConfiguration ->
                            scheduleText("未能开启任务。请编辑并保存任务后再试。", "Could not resume. Edit and save the task before retrying.")
                        else -> error.scheduleMessage
                    }
                } else notice = pendingMessage
                failed(error)
                throw error
            }
            settle(identity, intent, value)
            return value
        } finally {
            requests -= intent.id
            if (scope == identity) requestRefresh()
        }
    }

    suspend fun resolve(intent: ScheduleIntent): ScheduleReceipt? {
        check(visible && supported && online && waitMs == 0L && intent in pending && intent.id !in submitting)
        val identity = checkNotNull(scope)
        requests += intent.id to RequestPhase.RESOLVING
        try {
            checkWrite(identity, intent)
            val response = source.json("schedule-requests/" + intent.id + "/resolve", intent.check)
            checkWrite(identity, intent)
            val value = when (response.field("resolution")) {
                "applied" -> ScheduleReceipt.fromJson(response.getJSONObject("receipt")).also { require(it.matches(intent)) }
                "closed" -> null.also { require(response.isNull("receipt")) }
                else -> error("Invalid resolution")
            }
            settle(identity, intent, value)
            if (value == null && intent.command?.field("prompt") != null) closedDraft = intent
            notice = if (value == null) closedMessage else scheduleText("已提交，正在刷新状态", "Submitted. Updating status.")
            return value
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            checkWrite(identity, intent)
            failed(error)
            notice = if (error is CloudFailure) error.scheduleMessage else pendingMessage
            throw error
        } finally {
            requests -= intent.id
            if (scope == identity) requestRefresh()
        }
    }

    private suspend fun settle(identity: String, intent: ScheduleIntent, value: ScheduleReceipt?) {
        checkWrite(identity, intent)
        try {
            journal.record(identity, intent, remove = true)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) {
            checkWrite(identity, intent)
            notice = journalFailed
            throw error
        }
        checkWrite(identity, intent)
        pending = pending.filterNot { it.id == intent.id }
        if (value == null) return
        receipt = value
        notice = null
        if (value.deleted) {
            // Even an older in-flight list must never bring a removed result back.
            invalidateReads()
            removePlan(value.scheduleId)
            if (detailId == value.scheduleId) closeDetail()
        } else if (intent.operation.isToggle) {
            plans = plans.map { it.toggled(value, intent.operation) }.sortedWith(CloudSchedule.ordered)
            detail = detail?.toggled(value, intent.operation)
        }
    }
}
