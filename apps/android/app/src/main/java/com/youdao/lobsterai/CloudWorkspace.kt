package com.youdao.lobsterai

import android.content.SharedPreferences
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject

internal fun JSONObject.permitsCloud() = optBoolean("available") || field("reason") == "STORAGE_NOT_READY"
internal fun JSONObject.cloudActive() = field("status") !in setOf(null, "succeeded", "failed", "cancelled")
internal fun JSONObject.cloudMessage(modelName: String? = null): RemoteMessageItem {
    val blocks = cloudRows("blocks").filterNot { it.field("type") == "thinking" }.mapNotNull { it.field("text") }.joinToString("\n")
    val text = field("text")?.takeIf(String::isNotEmpty) ?: blocks
    return RemoteMessageItem(getString("messageId"), optString("firstSeq"), optString("revision"), getString("role"),
        text, false, blocks = if (text.isEmpty()) emptyList() else listOf(RemoteContentBlock(
            if (field("role") == "user") "text" else "markdown", text, null)), modelDisplayName = modelName, status = optString("status"), runId = field("runId"), createdAt = optString("createdAt"))
}

internal class CloudFileLimitException(message: String) : IllegalArgumentException(message)

internal fun JSONObject.validateCloudFile(name: String, size: Long, previousBytes: Long, rejected: (String) -> Unit = {}): Long {
    var limit = getLong("maxFileBytes")
    optJSONArray("fileTypes")?.let { types ->
        val ext = name.substringAfterLast('.', "").lowercase()
        val rule = (0 until types.length()).mapNotNull { types.optJSONObject(it) }.firstOrNull { type ->
            type.optBoolean("inputAllowed") && type.optJSONArray("extensions")?.let { extensions ->
                (0 until extensions.length()).any { extensions.optString(it).equals(ext, ignoreCase = true) }
            } == true
        } ?: run { rejected("file_type"); error("所选附件类型暂不支持。") }
        limit = minOf(limit, rule.getLong("maxFileBytes"))
    }
    require(size > 0) { rejected("invalid_input"); "无法读取所选附件，请重新选择。" }
    fun formatted(bytes: Long) = RemoteArtifactPresentation.fileSize(bytes, L10n.languageTag.startsWith("en"))
    if (size > limit) {
        rejected("file_size")
        throw CloudFileLimitException(L10n.source("文件 %s 超过单个附件上限 %s，请移除或更换文件。").format(name, formatted(limit)))
    }
    val maxTotal = getLong("maxInputBytes")
    if (size > maxTotal - previousBytes) {
        rejected("total_size")
        throw CloudFileLimitException(L10n.source("附件总大小超过 %s，请移除部分文件后发送。").format(formatted(maxTotal)))
    }
    return previousBytes + size
}

internal data class CloudSkill(val id: String, val version: String)

internal fun cloudTurnJournal(journal: String, route: String, body: JSONObject, imageGeneration: Boolean, attribution: TaskAttribution?) =
    cloudObject("route" to route, "body" to body, "imageGeneration" to imageGeneration,
        TaskAttribution.JOURNAL_SOURCE to attribution?.journalSource(journal, route, body.toString()))

internal fun JSONObject.attributionForCloudTurn(current: () -> TaskAttribution?, currentJournal: () -> String,
                                                route: String, body: JSONObject): TaskAttribution? =
    (opt(TaskAttribution.JOURNAL_SOURCE) as? String)?.let { current()?.forReplay(it, currentJournal, route, body.toString()) }

private fun JSONObject?.skillOptions(key: String): List<CloudSkill> {
    val rows = this?.optJSONArray(key) ?: return emptyList()
    return (0 until rows.length()).mapNotNull { index ->
        val row = rows.optJSONObject(index) ?: return@mapNotNull null
        val id = row.opt("id") as? String ?: return@mapNotNull null
        val version = row.field("version") ?: return@mapNotNull null
        if (id.isBlank()) null else CloudSkill(id, version)
    }.distinct()
}

/** Keep list-only fields while reconciling projections of the same task. */
internal fun mergeCloudTaskRow(row: JSONObject, known: JSONObject?): JSONObject {
    if (known == null) return row
    val versionOrder = RemoteSessionReadState.compare(known.field("version"), row.field("version")) ?: 0
    val newer = if (versionOrder > 0) known else row
    val older = if (versionOrder > 0) row else known
    val combined = if (versionOrder > 0) JSONObject(row.toString()).apply {
        for (key in known.keys()) put(key, known.get(key))
        if (!known.has("run")) remove("run")
    } else row
    val origin = newer.opt("isScheduledTask") as? Boolean ?: older.opt("isScheduledTask") as? Boolean
        ?: true.takeIf { newer.isScheduledTask() || older.isScheduledTask() }
    val merged = if (origin != null && combined.opt("isScheduledTask") != origin) {
        JSONObject(combined.toString()).put("isScheduledTask", origin)
    } else combined
    val previousRun = older.optJSONObject("run") ?: return merged
    val runId = previousRun.field("runId") ?: return merged
    val currentRun = newer.optJSONObject("run")
    val sameRun = runId == (currentRun?.field("runId") ?: newer.field("latestRunId"))
    val previousFinished = previousRun.field("status") != null && !previousRun.cloudActive()
    // Older task-list endpoints omit run. An explicit null clears it, and a
    // missing field alone cannot confirm that a previously active run is still active.
    if (sameRun && previousFinished && (!newer.has("run") || currentRun?.cloudActive() == true)) {
        return JSONObject(merged.toString()).put("run", previousRun)
    }
    return merged
}

internal class CloudWorkspace(val api: CloudApi, private val prefs: SharedPreferences, private val owner: String,
                             private val currentTaskAttribution: () -> TaskAttribution? = { null }) {
    var caps by mutableStateOf<JSONObject?>(null); private set
    val schedules = CloudScheduleStore(this, prefs, owner)
    var scheduleNavigation by mutableStateOf(ScheduleNavigation())
    var scheduleDraft by mutableStateOf<String?>(null)
    var scheduleDecisions = ScheduleDecisions(); private set
    val supportsScheduleAgent get() = caps.offersScheduleAgent

    fun resetSchedules(deleted: Boolean = false) {
        schedules.reset(deleted)
        scheduleDraft = null
        scheduleNavigation = ScheduleNavigation()
        scheduleDecisions = ScheduleDecisions()
    }

    fun applyScheduleReceipt(reference: ScheduleCardReference, receipt: JSONObject) {
        snapshot = snapshot?.withScheduleReceipt(reference, receipt)
    }

    var catalog by mutableStateOf<JSONObject?>(null); private set
    var creationOptions by mutableStateOf<JSONObject?>(null); private set
    var creationMode by mutableStateOf("standard"); private set
    val modes get() = catalog?.cloudRows("executionModes").orEmpty().filter { mode ->
        mode.field("executionMode") in setOf("standard", "file_processing") && mode.cloudRows("models").all {
            it.field("modelRef") != null && it.field("version") != null && it.field("displayName") != null
        }
    }
    private fun List<JSONObject>.initialModel(defaultRef: String?): JSONObject? =
        firstOrNull { it.field("modelRef") == defaultRef } ?: if (any { it.field("presetId") != null }) firstOrNull() else singleOrNull()

    fun selectCreationMode(mode: JSONObject) {
        if (hasPendingWrite || mode !in modes || mode.field("executionMode") == creationMode) return
        val choices = mode.cloudRows("models")
        model = choices.firstOrNull { it.sameModel(model) } ?: choices.initialModel(mode.field("defaultModelRef"))
        creationMode = mode.getString("executionMode")
        creationOptions = mode
        skills = skills.intersect(homeSkillOptions.toSet())
    }
    private fun JSONObject.sameModel(other: JSONObject?) = field("modelRef") == other?.field("modelRef") && field("version") == other?.field("version")
    var model by mutableStateOf<JSONObject?>(null)
    var cloud by mutableStateOf(false); private set
    var discovering by mutableStateOf(false); private set
    var tasks by mutableStateOf(listOf<JSONObject>()); private set
    private val detailSummaries = mutableMapOf<String, JSONObject>()
    var cursor by mutableStateOf<String?>(null); private set
    var tasksLoaded by mutableStateOf(false); private set
    var listBusy by mutableStateOf(false); private set
    var listError by mutableStateOf(false); private set
    enum class CatalogProblem { OFFLINE, SIGN_IN, UNSUPPORTED, SERVICE }
    var catalogProblem by mutableStateOf<CatalogProblem?>(null); private set
    val discoveryError get() = catalogProblem != null
    var writing by mutableStateOf(false); private set
    var taskId by mutableStateOf<String?>(null); private set
    var snapshot by mutableStateOf<JSONObject?>(null); private set
    var options by mutableStateOf<JSONObject?>(null); private set
    private var optionsVersion: String? = null
    data class Rejection(val taskId: String?, val error: CloudFailure)
    var rejection by mutableStateOf<Rejection?>(null)
    var followModel by mutableStateOf<JSONObject?>(null)
    val selectedFollowModel: JSONObject?
        get() {
            val choices = options?.cloudRows("models").orEmpty()
            val previous = run?.optJSONObject("selection")?.optJSONObject("model")
            followModel?.let { explicit -> return choices.firstOrNull { it.sameModel(explicit) } }
            val preferredRef = previous?.field("modelRef")
            return choices.firstOrNull { it.field("modelRef") == preferredRef }
        }
    val followModelNeedsReview get() = followModel != null && selectedFollowModel == null
    val task get() = snapshot?.optJSONObject("task")
    val run get() = snapshot?.optJSONObject("run")
    val active get() = run?.cloudActive() == true
    val canContinue get() = run != null && !active && task?.optBoolean("canContinue") == true && task?.field("recoveryState") in setOf(null, "ready")
    val canSelectCloud get() = caps != null
    val locationSubtitle get() = when {
        discovering && caps == null -> "正在连接云端…"
        caps == null -> "云端服务暂不可用"
        caps?.optJSONObject("admission")?.optBoolean("available") == true -> "无需连接电脑"
        else -> "可查看云端任务"
    }
    val creationPaused get() = caps?.optJSONObject("admission")?.permitsCloud() == false ||
        creationOptions?.optJSONObject("availability")?.permitsCloud() == false
    val canChooseCreationModel get() = !discovering && !discoveryError && catalog?.field("catalogVersion") != null &&
        caps?.optJSONObject("admission")?.permitsCloud() == true && creationOptions?.optJSONObject("availability")?.permitsCloud() != false &&
        !creationOptions?.cloudRows("models").isNullOrEmpty()
    val canCreate get() = canChooseCreationModel && model != null
    private var taskInputPolicy by mutableStateOf<JSONObject?>(null)
    private val imageGeneration get() = caps?.optJSONObject("features")?.optBoolean("imageGeneration") == true
    private var followImageAvailable = false
    private fun supportsImages(id: String?) = imageGeneration && if (id == null) {
        creationOptions?.optJSONObject("imageGeneration")?.optBoolean("available") == true
    } else taskId == id && optionsVersion != null && optionsVersion == task?.field("version") && followImageAvailable

    private val uploadTargetPolicy get() = caps?.optJSONObject("features")?.optBoolean("uploadTargetPolicy") == true
    val activityNotifications get() = caps?.optJSONObject("features")?.optBoolean("activityNotifications") == true
    val activityScope get() = if (activityNotifications) prefKey else null
    private val errorContractV2 get() = caps?.optJSONArray("errorContractVersions")?.let { versions ->
        (0 until versions.length()).any { versions.optInt(it) == 2 }
    } == true

    fun inputPolicy(followup: Boolean): JSONObject? = when {
        !uploadAllowed -> null
        !followup -> creationOptions?.optJSONObject("inputPolicy")
        !uploadTargetPolicy -> caps?.optJSONObject("limits")
        taskId != null && task?.field("id") == taskId && optionsVersion == task?.field("version") -> taskInputPolicy
        else -> null
    }

    val followupFileLimit get() = fileLimit(true)
    val uploadAllowed get() = caps?.optJSONObject("features")?.optBoolean("fileUpload") == true
    private val verifiedVideos = mutableStateMapOf<String, Boolean>()

    fun recordVideo(hash: String, verified: Boolean) {
        val key = "video.$prefKey.$hash"
        verifiedVideos[key] = verified
        prefs.edit().putBoolean(key, verified).apply()
    }

    fun attachmentVideoName(item: JSONObject): String? {
        if (item.cloudPreviewKind() == CLOUD_DOWNLOAD_ONLY) return null
        val name = item.cloudFileName() ?: return null
        val candidate = DownloadedVideo.candidate(name) ?: return null
        val wrapped = name.endsWith(".download.txt", ignoreCase = true)
        val key = item.field("sha256")?.let { "video.$prefKey.$it" }
        return candidate.takeIf { key?.let { verifiedVideos[it] ?: prefs.getBoolean(it, wrapped) } ?: wrapped }
    }

    val originalFiles = mutableStateMapOf<String, List<JSONObject>>()
    val runs = mutableStateMapOf<String, JSONObject>()
    val turnUsages = mutableStateMapOf<String, CloudTurnUsage>()
    private val turnUsageTaskMap = mutableMapOf<String, String>()
    private val inFlightTurnUsageRuns = mutableSetOf<String>()
    private val turnUsageGeneration = mutableMapOf<String, Long>()
    private var historyReadFor = emptySet<String>()
    val inputHistory get() = caps?.optJSONObject("features")?.optBoolean("inputAttachmentHistory") == true
    val turnSelection get() = caps?.optJSONObject("features")?.optBoolean("turnSelection") == true
    val turnCredits get() = caps?.optJSONObject("features")?.optBoolean("turnCredits") == true
    private val turnUsageQuery get() = if (turnCredits) mapOf("includeTurnUsage" to "true") else emptyMap()
    val messageProjectionVersion: Int?
        get() = caps?.optJSONArray("messageProjectionVersions")?.let { arr ->
            if ((0 until arr.length()).any { arr.optInt(it) == 2 }) 2 else null
        }
    val projectionQuery: Map<String, String>
        get() = messageProjectionVersion?.let { mapOf("messageProjectionVersion" to it.toString()) }.orEmpty()
    var skills by mutableStateOf(emptySet<CloudSkill>())
    var followSkills by mutableStateOf(emptySet<CloudSkill>())
    val homeSkillOptions get() = if (turnSelection) creationOptions.skillOptions("selectableSkills") else emptyList()
    val followSkillOptions get() = if (turnSelection && canContinue) options.skillOptions("selectableSkills") else emptyList()
    private val hasPendingWrite get() = writing || prefs.contains("turn." + prefKey) || prefs.contains("command." + prefKey)
    val skillSelectionEditable get() = !hasPendingWrite
    val deletionVersion get() = task?.takeIf { it.field("id") == taskId && !active && !hasPendingWrite }?.field("version")
    fun fileByteLimit(followup: Boolean) = inputPolicy(followup)?.optLong("maxFileBytes") ?: 0L
    fun fileLimit(followup: Boolean) = inputPolicy(followup)?.optInt("maxInputFiles") ?: 0

    private data class Upload(val createId: String = cloudUuid(), val completeId: String = cloudUuid(), var uploadId: String? = null)
    private var uploadDraft = cloudUuid()
    private val stagedUploads = mutableMapOf<List<String>,Upload>()
    private val loadedSections = mutableSetOf<String>()
    private val lock = Mutex()
    private val prefKey get() = listOf(owner, api.scope.environment.name, api.environment, api.identity).joinToString("|").toByteArray().cloudHash()
    private var picked: Boolean? = null

    suspend fun discover(hasComputer: Boolean) {
        if (discovering) return
        discovering = true
        try {
            discoverOptions(hasComputer, retryEnvironment = true)
        } finally {
            discovering = false
        }
    }

    private suspend fun discoverOptions(hasComputer: Boolean, retryEnvironment: Boolean) {
        val previousIdentity = api.identity
        val previousEnvironment = api.environment
        var loadingCapabilities = true
        try {
            val value = api.json("capabilities")
            val versions = value.getJSONArray("protocolVersions")
            val env = value.getString("environmentId")
            if (env.isEmpty() || (0 until versions.length()).none { versions.optInt(it) == 1 }) {
                clearCreationOptions()
                clearAllTurnUsages()
                resetSchedules()
                caps = null
                catalogProblem = CatalogProblem.UNSUPPORTED
                return
            }
            loadingCapabilities = false
            if (api.environment != null && (api.environment != env || previousIdentity != api.identity)) {
                close()
                resetSchedules()
                clearAllTurnUsages()
                listGeneration++
                listBusy = false
                listError = false
                failedNextPage = false
                tasksLoaded = false
                detailSummaries.clear()
                tasks = emptyList(); cursor = null; catalog = null; creationOptions = null; model = null; skills = emptySet(); picked = null
            }
            api.environment = env
            if (caps.offersSchedules && !value.offersSchedules) resetSchedules()
            if (!value.offersScheduleAgent) scheduleDraft = null
            caps = value
            if (!turnCredits) {
                clearAllTurnUsages()
            }
            if (!turnSelection) {
                skills = emptySet()
                followSkills = emptySet()
                followModel = null
                options = null
                if (!uploadTargetPolicy && !imageGeneration) optionsVersion = null
            }
            cloud = picked ?: if (prefs.contains(prefKey)) prefs.getBoolean(prefKey, false)
                else !hasComputer && value.getJSONObject("admission").permitsCloud()
            picked?.let { prefs.edit().putBoolean(prefKey, it).apply() }
            val mainAgent = value.optJSONObject("features")?.optBoolean("mainAgent") == true
            if (BuildConfig.DEBUG) android.util.Log.d("LobsterCloud", "mainAgent=$mainAgent")
            if (!mainAgent) {
                clearCreationOptions()
                catalogProblem = CatalogProblem.SERVICE
                return
            }
            val directory = try {
                api.json("main-agent")
            } catch (e: CloudFailure) {
                if (!retryEnvironment || e.status != 410 || e.code != 48017) throw e
                clearCreationOptions()
                return discoverOptions(hasComputer, retryEnvironment = false)
            }
            require(directory.field("catalogVersion") != null)
            if (catalog == null) creationMode = if (directory.field("defaultExecutionMode") == "file_processing") "file_processing" else "standard"
            val modeOptions = directory.cloudRows("executionModes").firstOrNull { it.field("executionMode") == creationMode }
            val choices = modeOptions?.cloudRows("models").orEmpty()
            require(choices.all { it.field("modelRef") != null && it.field("version") != null && it.field("displayName") != null })
            val previous = model
            model = if (creationOptions?.cloudRows("models").isNullOrEmpty()) {
                choices.initialModel(modeOptions?.field("defaultModelRef"))
            } else {
                choices.firstOrNull { it.field("modelRef") == previous?.field("modelRef") && it.field("version") == previous?.field("version") }
            }
            skills = if (turnSelection) skills.intersect(modeOptions.skillOptions("selectableSkills").toSet()) else emptySet()
            creationOptions = modeOptions
            catalog = directory
            catalogProblem = null
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            val invalidatesDirectory = e is CloudFailure && e.status in 400..499 && e.status !in setOf(408, 429)
            if (invalidatesDirectory || api.identity != previousIdentity || api.environment != previousEnvironment) {
                clearCreationOptions()
                if (api.identity != previousIdentity || api.environment != previousEnvironment) {
                    clearAllTurnUsages()
                }
            }
            catalogProblem = when {
                loadingCapabilities && e is CloudFailure && e.status in setOf(404, 501) -> {
                    clearCreationOptions()
                    resetSchedules()
                    caps = null
                    CatalogProblem.UNSUPPORTED
                }
                e is CloudFailure && e.status == 401 || isBusinessAuthenticationRejected(e) -> {
                    clearCreationOptions()
                    CatalogProblem.SIGN_IN
                }
                e is java.io.IOException && e !is CloudFailure -> CatalogProblem.OFFLINE
                else -> CatalogProblem.SERVICE
            }
        }
    }

    private fun clearCreationOptions() {
        creationOptions = null
        catalog = null
        model = null
        skills = emptySet()
    }

    fun select(value: Boolean) {
        if (cloud != value) AppAnalytics.record(RLogAction.DEVICE, "operation" to "switch_location", "outcome" to if (value) "cloud" else "computer")
        if (!value) scheduleDraft = null
        picked = value; cloud = value
        if (api.environment != null) prefs.edit().putBoolean(prefKey, value).apply()
    }
    private var listGeneration = 0L
    private var failedNextPage = false
    suspend fun retryList() = list(more = failedNextPage && cursor != null)

    suspend fun list(more: Boolean = false, keepVisibleRows: Boolean = false) {
        if (listBusy || api.environment == null || more && cursor == null) return
        listBusy = true
        val generation = ++listGeneration
        val before = if (more) cursor else null
        try {
            val route = if (caps?.optJSONObject("features")?.optBoolean("activityTaskList") == true) "task-activity" else "tasks"
            val rows = linkedMapOf<String, JSONObject>()
            if (more) tasks.forEach { rows[it.getString("id")] = it }
            val previous = if (keepVisibleRows && !more) tasks.map { it.getString("id") } else emptyList()
            var desired = previous.size
            var foundOverlap = previous.isEmpty()
            val cursors = mutableSetOf<String>()
            var next = before
            do {
                next?.let(cursors::add)
                val page = api.json(route, query = next?.let { mapOf("cursor" to it) }.orEmpty())
                if (listGeneration != generation) return
                for (row in page.cloudRows("items")) {
                    val id = row.getString("id")
                    if (id in rows) continue
                    if (!foundOverlap) {
                        val oldIndex = previous.indexOf(id)
                        if (oldIndex >= 0) {
                            desired += (rows.size - oldIndex).coerceAtLeast(0)
                            foundOverlap = true
                        }
                    }
                    rows[id] = row
                }
                next = page.field("nextCursor")?.takeUnless(cursors::contains)
            } while (next != null && rows.size < desired)
            val visible = tasks.associateBy { it.getString("id") }
            tasks = rows.map { (id, row) ->
                mergeCloudTaskRow(mergeCloudTaskRow(row, visible[id]), detailSummaries[id])
            }
            tasksLoaded = true
            cursor = next
            failedNextPage = false
            listError = false
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (listGeneration != generation) return
            listError = true
            failedNextPage = more
            if (more && e is CloudFailure && e.status == 410) cursor = null
        }
        finally { if (listGeneration == generation) listBusy = false }
    }
    fun open(id: String) { if (taskId != id) { close(); taskId = cloudId(id) } }
    var appliedSeq: String? = null; private set
    fun applyEvent(event: JSONObject): Boolean {
        val base = snapshot ?: return false
        if (taskId != event.field("taskId")) return false
        val before = (appliedSeq ?: base.field("snapshotSeq"))?.toLongOrNull() ?: return false
        val seq = event.field("seq")?.toLongOrNull() ?: return false
        if (seq <= before) return true
        if (seq != before + 1) return false
        val data = event.optJSONObject("payload") ?: return false
        if (event.field("eventType") == "run.updated") {
            val runId = run?.field("id")
            if (runId != null && runId == event.field("runId") && runId == data.field("id") &&
                data.field("status") == "failed") {
                data.runDisplayError()?.let { failure ->
                    snapshot = JSONObject(base.toString()).apply { getJSONObject("run").put("error", failure) }
                }
            }
            return false // Refresh the authoritative task permissions and run state.
        }
        if (event.field("eventType") == "tool.upsert") {
            val callId = data.field("toolCallId") ?: return false
            val copy = JSONObject(base.toString())
            val toolsPage = copy.getJSONObject("tools").getJSONArray("items")
            val index = (0 until toolsPage.length()).firstOrNull { toolsPage.getJSONObject(it).field("toolCallId") == callId }
            val previous = index?.let(toolsPage::getJSONObject)
            if (!validScheduleToolUpdate(event, data, previous)) return false
            val revision = data.field("revision")?.toLongOrNull() ?: return false
            if (revision != (previous?.optLong("revision") ?: 0L) + 1) return false
            val row = JSONObject(data.toString()).put("firstSeq", previous?.field("firstSeq") ?: seq.toString())
                .put("runId", data.field("runId") ?: event.field("runId"))
            if (index == null) toolsPage.put(row) else toolsPage.put(index, row)
            snapshot = copy
            appliedSeq = seq.toString()
            return true
        }
        val id = data.field("messageId") ?: return false
        val copy = JSONObject(base.toString())
        val page = copy.getJSONObject("messages").getJSONArray("items")
        val index = (0 until page.length()).firstOrNull { page.getJSONObject(it).field("messageId") == id }
        val previous = index?.let(page::getJSONObject)
        val revision = data.field("revision")?.toLongOrNull() ?: return false
        if (revision != (previous?.optLong("revision") ?: 0L) + 1) return false
        when (event.field("eventType")) {
            "message.upsert" -> {
                val row = JSONObject(data.toString()).put("firstSeq", previous?.field("firstSeq") ?: seq.toString())
                    .put("runId",event.field("runId"))
                if (index == null) page.put(row) else page.put(index, row)
            }
            "message.delta" -> {
                if (previous == null || previous.field("revision") != data.field("baseRevision") || previous.has("contentRef") && !previous.isNull("contentRef")) return false
                val block = data.field("blockId")
                val target = if (block == null) previous else previous.cloudRows("blocks").find { (it.field("blockId") ?: it.field("id")) == block } ?: return false
                target.put("text", (target.opt("text") as? String).orEmpty() + (data.takeUnless { it.isNull("text") }?.getString("text") ?: return false))
                previous.put("revision", revision.toString())
            }
            else -> return false
        }
        snapshot = copy
        appliedSeq = seq.toString()
        return true
    }
    fun close() {
        rejection = null; loadedSections.clear(); originalFiles.clear(); runs.clear(); historyReadFor = emptySet()
        inFlightTurnUsageRuns.clear(); turnUsageGeneration.clear()
        taskInputPolicy = null
        followSkills = emptySet(); appliedSeq = null; taskId = null; snapshot = null; options = null; optionsVersion = null; followModel = null
    }

    fun turnUsage(runId: String?): CloudTurnUsage? = runId?.let { turnUsages[it] }

    fun recordTurnUsage(usage: CloudTurnUsage?, runId: String?, taskId: String) {
        if (usage == null || runId.isNullOrBlank()) return
        if (turnUsages[runId]?.status == "settled" && usage.status == "pending") return
        turnUsages[runId] = usage
        turnUsageTaskMap[runId] = taskId
    }

    private fun clearAllTurnUsages() {
        turnUsages.clear()
        turnUsageTaskMap.clear()
        inFlightTurnUsageRuns.clear()
        turnUsageGeneration.clear()
    }

    private fun clearTurnUsagesForTask(id: String) {
        val keys = turnUsageTaskMap.filterValues { it == id }.keys.toList()
        keys.forEach { key ->
            turnUsages.remove(key)
            turnUsageTaskMap.remove(key)
            inFlightTurnUsageRuns.remove(key)
            turnUsageGeneration.remove(key)
        }
    }

    suspend fun refreshTurnUsage(id: String, runId: String) {
        if (!turnCredits || runId in inFlightTurnUsageRuns) return
        val validRun = runCatching { cloudId(runId) }.getOrNull() ?: return
        inFlightTurnUsageRuns.add(validRun)
        val gen = (turnUsageGeneration[validRun] ?: 0L) + 1L
        turnUsageGeneration[validRun] = gen
        val retryDelays = longArrayOf(2_000L, 5_000L, 15_000L)
        try {
            var attempt = 0
            while (taskId == id && turnCredits && turnUsageGeneration[validRun] == gen) {
                try {
                    val data = api.json("runs/" + validRun, query = turnUsageQuery)
                    if (taskId != id || turnUsageGeneration[validRun] != gen) return
                    val usage = RemoteTaskCredits.cloudTurn(data.optJSONObject("turnUsage"))
                    recordTurnUsage(usage, validRun, id)
                    val current = turnUsages[validRun]
                    val shouldRetry = !data.cloudActive() && (current == null || current.needsRefresh)
                    if (!shouldRetry || attempt >= retryDelays.size) return
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val retryable = e !is CloudFailure || e.status in setOf(408, 429) || e.status >= 500
                    if (!retryable || turnUsages[validRun]?.status == "settled" || attempt >= retryDelays.size) return
                }
                delay(retryDelays[attempt++])
            }
        } finally {
            if (turnUsageGeneration[validRun] == gen) {
                inFlightTurnUsageRuns.remove(validRun)
            }
        }
    }
    private fun rowKey(section: String, row: JSONObject): String = when (section) {
        "messages" -> row.getString("messageId")
        "tools" -> row.getString("toolCallId")
        "questions" -> row.getString("questionId")
        "artifacts" -> row.getString("artifactId") + "/" + row.getString("version")
        else -> error("Unknown section")
    }

    private fun JSONObject.pageCursor() = field("beforeCursor") ?: field("nextCursor")

    private suspend fun nextPage(id: String, section: String, snapshot: JSONObject, cursor: String): JSONObject {
        val page = api.json("tasks/" + cloudId(id) + "/" + section, query = mapOf("cursor" to cursor))
        require(page.getString("snapshotId") == snapshot.getString("snapshotId") &&
            page.getString("snapshotSeq") == snapshot.getString("snapshotSeq"))
        val previous = snapshot.getJSONObject(section).cloudRows("items")
        val extra = page.cloudRows("items")
        val items = if (section == "messages") extra + previous else previous + extra
        page.put("items", JSONArray(items.distinctBy { rowKey(section,it) }))
        for (key in listOf("beforeCursor","nextCursor")) if (page.field(key) == cursor) page.remove(key)
        return page
    }

    suspend fun refresh(id: String, refreshOptions: Boolean = false) = lock.withLock { readSnapshot(id, refreshOptions) }

    private suspend fun readSnapshot(id: String, refreshOptions: Boolean = false) {
        if (taskId != id) return
        val next = api.json("tasks/" + cloudId(id) + "/snapshot", query = projectionQuery)
        require(next.getJSONObject("task").getString("id") == id)
        if (taskId != id) return
        val previous = snapshot
        for (section in loadedSections.toList()) {
            val wanted = previous?.optJSONObject(section)?.cloudRows("items").orEmpty().mapTo(mutableSetOf()) { rowKey(section,it) }
            val seen = mutableSetOf<String>()
            while (taskId == id) {
                val page = next.getJSONObject(section)
                wanted.removeAll(page.cloudRows("items").map { rowKey(section,it) }.toSet())
                val cursor = page.pageCursor() ?: break
                if (wanted.isEmpty() || !seen.add(cursor)) break
                next.put(section,nextPage(id,section,next,cursor))
            }
        }
        if (taskId != id || (next.field("snapshotSeq")?.toLongOrNull() ?: -1L) < (appliedSeq?.toLongOrNull() ?: 0L)) return
        appliedSeq = next.field("snapshotSeq")
        snapshot = next
        if (BuildConfig.DEBUG && (previous?.field("snapshotSeq") != appliedSeq ||
                previous?.optJSONObject("run")?.field("version") != run?.field("version"))) {
            val currentRun = run
            android.util.Log.d("LobsterCloud", "snapshot task=$id run=" + currentRun?.field("id") +
                " attempt=" + currentRun?.field("attemptId") + " status=" + currentRun?.field("status") +
                " phase=" + currentRun?.field("phase") + " reason=" + currentRun?.field("reason") +
                " assistants=" + next.optJSONObject("messages")?.cloudRows("items")?.count { it.field("role") == "assistant" })
        }
        val summary = JSONObject(next.getJSONObject("task").toString())
        val latest = next.optJSONObject("run")
        summary.put("run", latest?.let {
            cloudObject("runId" to it.field("id"), "status" to it.field("status"), "phase" to it.field("phase"))
        } ?: JSONObject.NULL)
        if (summary.isNull("isScheduledTask") &&
            next.optJSONObject("messages")?.cloudRows("items")?.any { it.field("runId").isScheduledRun() } == true) {
            summary.put("isScheduledTask", true)
        }
        val latestSummary = mergeCloudTaskRow(summary, detailSummaries[id])
        detailSummaries[id] = latestSummary
        tasks = tasks.map { row ->
            if (row.field("id") != id) row else {
                val incoming = JSONObject(row.toString()).apply {
                    for (key in latestSummary.keys()) put(key, latestSummary.get(key))
                }
                mergeCloudTaskRow(incoming, row)
            }
        }
        if (!canContinue) {
            taskInputPolicy = null
            options = null
            optionsVersion = null
            followModel = null
            followSkills = emptySet()
        }
        if (canContinue && (optionsVersion != task?.field("version") || refreshOptions) && (turnSelection || uploadTargetPolicy || imageGeneration)) {
            val detail = api.json("tasks/" + cloudId(id), query = turnUsageQuery)
            if (taskId == id && detail.field("version") != null && detail.field("version") == task?.field("version")) {
                optionsVersion = detail.field("version")
                val nextOptions = detail.optJSONObject("nextRunOptions")
                followImageAvailable = nextOptions?.optJSONObject("imageGeneration")?.optBoolean("available") == true
                taskInputPolicy = nextOptions?.optJSONObject("inputPolicy") ?: detail.optJSONObject("inputPolicy")
                options = nextOptions.takeIf { turnSelection }
                followSkills = followSkills.intersect(followSkillOptions.toSet())
                detail.optJSONObject("run")?.let { detailRun ->
                    recordTurnUsage(RemoteTaskCredits.cloudTurn(detailRun.optJSONObject("turnUsage")), detailRun.field("id"), id)
                }
            }
        }
    }

    suspend fun page(section: String) = lock.withLock {
        require(section in setOf("messages","tools","questions","artifacts"))
        val base = snapshot ?: return@withLock
        val cursor = base.getJSONObject(section).pageCursor() ?: return@withLock
        val id = taskId ?: return@withLock
        try {
            val result = nextPage(id, section, base, cursor)
            if (taskId == id && snapshot === base) {
                loadedSections.add(section)
                snapshot = JSONObject(base.toString()).put(section,result)
            }
        } catch (e: CloudFailure) {
            if (e.status != 410) throw e
            readSnapshot(id)
        }
    }

    fun retire(id: String) {
        schedules.removeTask(id)
        listGeneration++
        listBusy = false
        clearTurnUsagesForTask(id)
        detailSummaries.remove(id)
        tasks = tasks.filterNot { it.field("id") == id }
        if (taskId == id) close()
    }

    suspend fun loadRuns(id: String, wanted: Set<String>, refreshPendingUsage: Boolean = false) {
        val currentRunId = run?.field("id")
        val targetRuns = wanted - setOfNotNull(currentRunId)
        val missingRuns = targetRuns - runs.keys
        val missingUsage = if (turnCredits) targetRuns.filter { runId ->
            val cached = turnUsages[runId]
            cached == null || (refreshPendingUsage && cached.needsRefresh)
        }.toSet() else emptySet()
        val missing = missingRuns + missingUsage
        if (missing.isEmpty() || (!refreshPendingUsage && missing == historyReadFor)) return
        val cursors = mutableSetOf<String>()
        val seen = mutableSetOf<String>()
        var next: String? = null
        do {
            val query = buildMap {
                putAll(turnUsageQuery)
                if (next != null) put("cursor", next)
            }
            val page = api.json("tasks/" + cloudId(id) + "/runs", query = query)
            if (taskId != id) return
            page.cloudRows("items").filter { it.field("taskId") == id }.forEach { item ->
                val runId = item.field("id") ?: return@forEach
                seen.add(runId)
                if (!item.cloudActive()) runs[runId] = item
                recordTurnUsage(RemoteTaskCredits.cloudTurn(item.optJSONObject("turnUsage")), runId, id)
            }
            next = page.field("nextCursor")
        } while (next != null && cursors.add(next) && !seen.containsAll(missing))
        historyReadFor = missing
    }
    suspend fun originals(id: String, message: String) {
        require(inputHistory)
        val page = api.json("tasks/" + cloudId(id) + "/messages/" + cloudId(message) + "/attachments")
        if (taskId == id) originalFiles[message] = page.cloudRows("items")
    }
    suspend fun toolText(id: String, tool: JSONObject, part: String): String {
        val runId = requireNotNull(tool.field("runId"))
        val callId = requireNotNull(tool.field("toolCallId"))
        val revision = requireNotNull(tool.field("revision"))
        val ref = requireNotNull(tool.cloudToolContentRef(part))
        return api.toolContent(id, runId, callId, revision, part, ref)
    }
    suspend fun fullMessage(id: String, message: JSONObject) = lock.withLock {
        val key = message.getString("messageId")
        val full = api.messageContent(id, key, message.getJSONObject("contentRef"))
        val base = snapshot ?: return@withLock
        if (taskId != id) return@withLock
        require(full.field("messageId") == key && full.field("revision") == message.field("revision"))
        val copy = JSONObject(base.toString())
        val rows = copy.getJSONObject("messages").getJSONArray("items")
        val index = (0 until rows.length()).firstOrNull { rows.getJSONObject(it).field("messageId") == key &&
            rows.getJSONObject(it).field("revision") == message.field("revision") } ?: return@withLock
        rows.put(index, full.put("firstSeq", message.field("firstSeq")).put("runId", message.field("runId")))
        snapshot = copy
    }
    /** A turn with an unknown outcome may already own its assets. Let the server expire unused drafts in that case. */
    fun discardUploads(): List<String> {
        uploadDraft = cloudUuid()
        val abortable = if (api.environment == null || prefs.contains("turn." + prefKey)) emptyList()
            else stagedUploads.values.mapNotNull(Upload::uploadId)
        stagedUploads.clear()
        return abortable
    }

    suspend fun abort(ids: List<String>) {
        for (id in ids.distinct()) {
            try { api.json("assets/uploads/" + cloudId(id) + "/abort",cloudObject("requestId" to cloudUuid())) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { /* Unbound uploads also expire on the server. */ }
        }
    }

    // Only an unacknowledged write is persisted. A lost receipt must reuse the exact request.
    suspend fun send(text: String, inputCount: Int, id: String?, analytics: AnalyticsOperation? = null,
        attribution: TaskAttribution? = null, stage: suspend (Int) -> CloudUploadFile): String {
        check(!writing)
        var localResultReported = false
        writing = true
        try {
            val journal = "turn." + prefKey
            val pending = prefs.getString(journal, null)?.let(::JSONObject)
            val submittedDraft = uploadDraft
            val requestedSkills = if (id == null) skills else followSkills
            val route = if (id == null) "tasks" else "tasks/" + cloudId(id) + "/runs"
            if (prefs.contains("command." + prefKey)) throw java.io.IOException("上一项操作正在确认，请稍后重试")
            if (pending != null) {
                val old = pending.getJSONObject("body").getJSONObject("input")
                if (pending.getString("route") != route || old.getString("text") != text ||
                    inputCount != old.getJSONArray("assets").length() || old.skillOptions("preferredSkills").toSet() != requestedSkills) {
                    val previous = pending.getString("route")
                    resolveTurn(previous, pending.getJSONObject("body"), journal, previous.takeUnless { it == "tasks" }?.split('/')?.get(1))
                    list()
                    throw java.io.IOException("上次发送已确认，请再次发送当前消息")
                }
                for (index in 0 until inputCount) {
                    if (stage(index).use { it.hash } != old.getJSONArray("assets").getJSONObject(index).getString("sha256"))
                        throw java.io.IOException("附件已变化，请先刷新确认上次发送结果")
                }
            }
            val body = pending?.getJSONObject("body") ?: run {
                check(if (id == null) canCreate else taskId == id && canContinue)
                val version = if (id == null) null else task?.field("version")
                fun explicitSelection() = followModel?.let { selectedFollowModel }
                val selected = if (id == null) model else explicitSelection()
                val mode = creationMode
                val catalogVersion = catalog?.field("catalogVersion")
                fun currentSelection(): Boolean {
                    fun sameModel(current: JSONObject?) = current?.field("modelRef") == selected?.field("modelRef") &&
                        current?.field("version") == selected?.field("version")
                    if (id == null) return canCreate && creationMode == mode && sameModel(model) && catalog?.field("catalogVersion") == catalogVersion &&
                        skills == requestedSkills && homeSkillOptions.containsAll(requestedSkills)
                    if (taskId != id || !canContinue || followModelNeedsReview || task?.field("version") != version ||
                        followSkills != requestedSkills || !sameModel(explicitSelection())) return false
                    if (selected == null && requestedSkills.isEmpty()) return true
                    return turnSelection && optionsVersion == version && options != null && followSkillOptions.containsAll(requestedSkills) &&
                        (selected == null || options?.cloudRows("models")?.any {
                            it.field("modelRef") == selected.field("modelRef") && it.field("version") == selected.field("version")
                        } == true)
                }
                if (id != null && (selected != null || requestedSkills.isNotEmpty()) && optionsVersion != version) {
                    refresh(id, refreshOptions = true)
                    error("任务状态已变化，请刷新后重试")
                }
                check(currentSelection()) { "任务状态已变化，请刷新后重试" }
                val limits = caps?.optJSONObject("limits")
                val textLimit = if ((limits?.optLong("maxFileBytes") ?: 0) >= 200L * 1024 * 1024) 512 * 1024 else 64 * 1024
                require(text.toByteArray().size <= textLimit) { "输入内容过长，请精简后重试。" }
                val assets = JSONArray()
                if (inputCount > 0) {
                    val policy = inputPolicy(id != null)
                    val target = when {
                        !uploadTargetPolicy -> null
                        id != null -> cloudObject("taskId" to id)
                        else -> cloudObject("catalogVersion" to checkNotNull(catalogVersion), "executionMode" to mode)
                    }
                    fun validation(reason: String? = null) {
                        val fields = arrayOf("operation" to "validate", "page" to if (id == null) "cloud_new" else "cloud_followup",
                            "attachment_count" to inputCount, "outcome" to if (reason == null) "accepted" else "blocked")
                        if (reason == null) AppAnalytics.record(RLogAction.FILE, *fields)
                        else AppAnalytics.record(RLogAction.FILE, *fields, "reason_code" to reason)
                    }
                    require(uploadAllowed && policy != null && inputCount <= policy.getInt("maxInputFiles")) {
                        validation(if (!uploadAllowed || policy == null) "invalid_policy" else "count_limit")
                        "附件数量或大小超过限制"
                    }
                    val draft = uploadDraft
                    var total = 0L
                    val files = mutableListOf<CloudUploadFile>()
                    try {
                        var reason = "invalid_input"
                        try {
                            repeat(inputCount) { index ->
                                val file = stage(index)
                                files.add(file)
                                total = policy.validateCloudFile(file.fileName, file.size, total) { reason = it }
                            }
                        } catch (e: Exception) {
                            validation(if (e is CancellationException) "target_changed" else reason)
                            throw e
                        }
                        validation()
                        files.forEachIndexed { index, file ->
                            check(draft == uploadDraft && currentSelection()) { "当前输入已变化" }
                            val key = listOf(target?.toString().orEmpty(), index.toString(), file.fileName, file.mimeType, file.hash)
                            val upload = stagedUploads.getOrPut(key) { Upload() }
                            try {
                                assets.put(api.upload(file, draft, upload.createId, upload.completeId, target) { upload.uploadId = it })
                            } catch (e: Exception) {
                                if (draft != uploadDraft) abort(listOfNotNull(upload.uploadId))
                                if (e is CloudFailure && e.status in setOf(404,410,422)) stagedUploads.remove(key)
                                throw e
                            }
                            if (draft != uploadDraft) {
                                abort(listOfNotNull(upload.uploadId))
                                throw java.io.IOException("当前输入已变化")
                            }
                        }
                    } finally {
                        files.forEach { it.close() }
                    }
                }
                check(currentSelection()) { "任务状态已变化，请刷新后重试" }
                val preferred = requestedSkills.takeIf { it.isNotEmpty() }?.let { selection ->
                    JSONArray(selection.sortedWith(compareBy(CloudSkill::id, CloudSkill::version)).map {
                        cloudObject("id" to it.id, "version" to it.version)
                    })
                }
                val executionMode = if (id == null) mode else task?.field("executionMode") ?: "standard"
                cloudObject("requestId" to cloudUuid(), "input" to cloudObject("text" to text, "assets" to assets,
                    "preferredSkills" to preferred, "scheduleTimeZone" to caps.scheduleTimeZone(executionMode)),
                    "executionMode" to mode.takeIf { id == null && it == "file_processing" },
                    "expectedVersion" to version, "catalogVersion" to catalogVersion?.takeIf { id == null },
                    "model" to selected?.let { cloudObject("modelRef" to it.getString("modelRef"), "version" to it.getString("version")) })
                    .also { request ->
                        val saved = cloudTurnJournal(journal, route, request, supportsImages(id), attribution)
                        check(prefs.edit().putString(journal, saved.toString()).commit()) {
                            analytics?.record("local_result", "failed", "reason_code" to "persistence")
                            localResultReported = true
                            "Check failed."
                        }
                    }
            }
            localResultReported = true
            analytics?.record("local_result", "accepted", "command_id" to body.optString("requestId"))
            return resolveTurn(route, body, journal, id, submittedDraft, analytics)
        } catch (e: Exception) {
            if (!localResultReported) analytics?.record("local_result", "blocked", "reason_code" to AppAnalytics.reason(e))
            throw e
        } finally { writing = false }
    }

    private suspend fun resolveTurn(route: String, body: JSONObject, journal: String, id: String?, submittedDraft: String? = null,
        analytics: AnalyticsOperation? = AppAnalytics.begin(RLogAction.INPUT, "operation" to "recovery",
            "page" to if (id == null) "cloud_new" else "cloud_followup", "command_id" to body.optString("requestId"))): String {
        val requestId = body.optString("requestId")
        fun receiptResult(outcome: String) = analytics?.record("receipt", outcome, "command_id" to requestId)
        val receiptDraft = uploadDraft
        val contractV2 = errorContractV2
        try {
            val savedTurn = JSONObject(checkNotNull(prefs.getString(journal, null)))
            // Both a new submit and a replay must use the provenance committed with this exact write.
            val attribution = savedTurn.attributionForCloudTurn(currentTaskAttribution, { "turn." + prefKey }, route, body)
            val receipt = api.json(route, body, errorContractV2 = contractV2, imageGeneration = savedTurn.optBoolean("imageGeneration"),
                attribution = attribution)
            require(receipt.field("requestId") == body.field("requestId"))
            if (receipt.field("resourceState") == "deleted") {
                check(prefs.edit().remove(journal).commit()); throw CloudFailure(410, 48012)
            }
            val target = cloudId(receipt.getJSONObject("task").getString("id"))
            val run = receipt.getJSONObject("run")
            cloudId(run.getString("id")); cloudId(receipt.getString("inputMessageId"))
            require((id == null || id == target) && (run.field("taskId") ?: target) == target)
            check(prefs.edit().remove(journal).commit())
            if (uploadDraft == receiptDraft) {
                // A background replay confirms the old request, not the draft on screen.
                if (submittedDraft == receiptDraft) {
                    val sent = body.getJSONObject("input").skillOptions("preferredSkills").toSet()
                    if (id == null && skills == sent) skills = emptySet()
                    if (id != null && taskId == id) {
                        if (followSkills == sent) followSkills = emptySet()
                        val sentModel = body.optJSONObject("model")
                        if (sentModel != null && followModel?.field("modelRef") == sentModel.field("modelRef") &&
                            followModel?.field("version") == sentModel.field("version")) followModel = null
                    }
                }
                stagedUploads.clear()
                uploadDraft = cloudUuid()
            }
            if (rejection?.taskId == id) rejection = null
            receiptResult("accepted")
            return target
        } catch (e: CloudFailure) {
            if (e.failure != null && (id == null || taskId == id)) rejection = Rejection(id, e)
            val rejected = (contractV2 && e.retryable == false) || (e.status in 400..499 && e.status !in setOf(401,408,410,429) && e.code != -1) ||
                (e.status == 503 && (e.failure?.billing == true || e.code == 48010 && e.reason == "STORAGE_NOT_READY"))
            receiptResult(if (rejected || e.status == 410 && e.code == 48012) "rejected" else "unconfirmed")
            if (rejected) {
                check(prefs.edit().remove(journal).commit())
                if (e.status == 422 && e.code == 48023 && uploadDraft == receiptDraft) abort(discardUploads())
            }
            throw e
        } catch (e: Exception) {
            receiptResult(if (e is java.io.IOException || e is CancellationException) "unconfirmed" else "failed")
            throw e
        }
    }

    suspend fun recover() {
        if (api.environment == null || writing) return
        val key = "turn." + prefKey
        val saved = prefs.getString(key, null)?.let(::JSONObject)
        writing = true
        try {
            if (saved != null) {
                val route = saved.getString("route")
                val id = route.takeUnless { it == "tasks" }?.split('/')?.get(1)
                resolveTurn(route, saved.getJSONObject("body"), key, id)
                list()
            }
            val cmdKey = "command." + prefKey
            prefs.getString(cmdKey, null)?.let { recoverControl(JSONObject(it), cmdKey, true) }
        } finally { writing = false }
    }

    private suspend fun recoverControl(intent: JSONObject, key: String, lookup: Boolean, analytics: AnalyticsOperation? = null) {
        val body = intent.getJSONObject("body")
        val cid = cloudId(body.getString("commandId"))
        val known = if (!lookup) null else try { api.json("commands/" + cid) }
            catch (e: CloudFailure) { if (e.status == 404) null else throw e }
        try {
            val receipt = known ?: api.json(intent.getString("route"), body)
            require(receipt.field("commandId") == cid && receipt.field("taskId") == intent.field("taskId") &&
                receipt.field("kind") == intent.field("kind") && receipt.field("status") in setOf("accepted","applied"))
            analytics?.record("end", receipt.optString("status"))
            check(prefs.edit().remove(key).commit())
        } catch (e: CloudFailure) {
            if (e.status in 400..499 && e.status !in setOf(401,408,429)) prefs.edit().remove(key).commit()
            throw e
        }
    }
    fun listDeletionReason(row: JSONObject): String? {
        val current = tasks.firstOrNull { it.field("id") == row.field("id") }
        return when {
            row.field("version") == null || current?.field("version") != row.field("version") -> "任务状态已变化，请刷新后重试"
            current?.optJSONObject("run")?.cloudActive() == true -> "任务仍在运行，请稍后再试。"
            writing -> "暂时无法完成操作，请稍后重试"
            else -> null
        }
    }

    suspend fun deleteFromList(row: JSONObject) {
        listDeletionReason(row)?.let { error(it) }
        val id = row.getString("id")
        if (row.optJSONObject("run") == null) {
            // The legacy task list omits run state. Reading metadata leaves the open conversation intact.
            val scope = prefKey
            val detail = api.json("tasks/" + cloudId(id))
            check(scope == prefKey && detail.field("id") == id && detail.field("version") == row.field("version")) {
                "任务状态已变化，请刷新后重试"
            }
            check(detail.optJSONObject("run")?.cloudActive() != true) { "任务仍在运行，请稍后再试。" }
            listDeletionReason(row)?.let { error(it) }
        }
        command("delete", row)
    }

    suspend fun command(kind: String, target: JSONObject, answer: JSONObject? = null) {
        check(!writing)
        val route = when (kind) {
            "cancel" -> "runs/" + cloudId(target.getString("id")) + "/cancel"
            "delete" -> "tasks/" + cloudId(target.getString("id")) + "/delete"
            "answer" -> "questions/" + cloudId(target.getString("questionId")) + "/answer"
            else -> error("未知操作")
        }
        val analytics = AppAnalytics.begin(RLogAction.CONVERSATION, "operation" to if (kind == "cancel") "cancel_run" else kind,
            "page" to "cloud_conversation")
        writing = true
        var dispatched = false
        try {
            check(!prefs.contains("turn." + prefKey)) { "上一条消息正在确认，请稍后重试" }
            val key = "command." + prefKey
            val existing = prefs.getString(key, null)
            if (existing != null) {
                recoverControl(JSONObject(existing), key, true)
                throw java.io.IOException("上次操作已确认，请刷新后重试")
            } else {
                if (kind == "answer") {
                    val current = snapshot?.optJSONObject("questions")?.cloudRows("items")?.firstOrNull {
                        it.field("questionId") == target.field("questionId") && it.field("version") == target.field("version") &&
                            it.field("runId") == target.field("runId") && it.cloudQuestionPending(run, java.time.Instant.now())
                    }
                    val ids = answer?.optJSONArray("optionIds")
                    val selected = ids?.let { values -> (0 until values.length()).map(values::getString).toSet() }.orEmpty()
                    check(current?.cloudAnswer(answer?.field("text").orEmpty(), selected) != null) { "问题已更新，请刷新后重试" }
                }
                val body = cloudObject("commandId" to cloudUuid(), "expectedVersion" to target.getString("version"), "answer" to answer)
                val intent = cloudObject("route" to route, "body" to body, "taskId" to (if (kind == "delete") target.getString("id") else taskId), "kind" to kind)
                check(prefs.edit().putString(key, intent.toString()).commit())
                dispatched = true
                recoverControl(intent, key, false, analytics)
            }
        } catch (e: Exception) {
            val outcome = when {
                !dispatched -> "failed"
                e is CloudFailure && e.status in 400..499 && e.status !in setOf(401,408,429) -> "rejected"
                e is java.io.IOException || e is CancellationException -> "unconfirmed"
                else -> "failed"
            }
            analytics.record("end", outcome)
            throw e
        } finally { writing = false }
    }
}
