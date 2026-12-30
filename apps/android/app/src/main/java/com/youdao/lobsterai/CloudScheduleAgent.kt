package com.youdao.lobsterai

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import java.time.Instant

// These exact prefixes are shared with iOS. History can contain either, regardless of the current app language.
private const val SCHEDULE_ZH_PREFIX = "请创建云端定时任务：\n"
private const val SCHEDULE_EN_PREFIX = "Create a cloud schedule:\n"
private val scheduleToolRevision = Regex("[0-9]{1,19}")
// Match the server's CloudScheduleAgentIntent.CONFIRM. Chat text never approves a write.
private val scheduleConfirmation = Regex(
    "(?:确认(?:创建)?|确定|可以|好的?|就这样|按这个来|同意|yes|ok(?:ay)?|confirm(?:ed)?)[。.!！]*", RegexOption.IGNORE_CASE)

internal val scheduleCreationExpired get() = scheduleText(
    "创建确认已失效，请重新说明执行时间。", "This confirmation has expired. Please specify the run time again.")

internal fun scheduleTaggedPrompt(text: String): String =
    scheduleText(SCHEDULE_ZH_PREFIX, SCHEDULE_EN_PREFIX) + text

internal fun untagSchedulePrompt(text: String): String? {
    val prefix = when {
        text.startsWith(SCHEDULE_ZH_PREFIX) -> SCHEDULE_ZH_PREFIX
        text.startsWith(SCHEDULE_EN_PREFIX) -> SCHEDULE_EN_PREFIX
        else -> return null
    }
    return text.substring(prefix.length).takeIf(String::isNotBlank)
}

internal enum class ScheduleAgentOperation(val wire: String, val tool: String = "schedule_$wire") {
    CREATE(ScheduleOperation.CREATE.rawValue), UPDATE(ScheduleOperation.UPDATE.rawValue),
    PAUSE(ScheduleOperation.PAUSE.rawValue), RESUME(ScheduleOperation.RESUME.rawValue),
    DELETE(ScheduleOperation.DELETE.rawValue), RUN(ScheduleOperation.RUN_NOW.rawValue, "schedule_run"),
    GET("get"), LIST("list");

    val label get() = when (this) {
        CREATE -> ScheduleOperation.CREATE.label
        UPDATE -> scheduleText("保存修改", "Save changes")
        PAUSE -> ScheduleOperation.PAUSE.label
        RESUME -> ScheduleOperation.RESUME.label
        DELETE -> ScheduleOperation.DELETE.label
        RUN -> ScheduleOperation.RUN_NOW.label
        GET, LIST -> scheduleTitle
    }
}

internal enum class ScheduleAgentAction(val wire: String) {
    REVIEW("review"), CREATED("created"), APPLIED("applied"), CANCELLED("cancelled"), DETAIL("detail"), LIST("list")
}

private fun JSONObject.stringValue(key: String) = (opt(key) as? String)?.takeIf(String::isNotBlank)

internal data class ScheduleAgentPlan(
    val scheduleId: String?, val title: String, val rule: ScheduleRule, val status: ScheduleStatus?,
) {
    companion object {
        fun from(row: JSONObject, creating: Boolean = false): ScheduleAgentPlan {
            val id = row.stringValue("scheduleId")
            if (!creating || !row.isNull("scheduleId")) cloudId(requireNotNull(id))
            val rule = ScheduleRule.fromJson(row.getJSONObject("rule"))
            // Reuse the editor's calendar validation. A review must never silently fill a missing field.
            require(rule.timeZone == "UTC" || '/' in rule.timeZone)
            require(ScheduleDraft.restore(rule, Instant.EPOCH)?.rule == rule)
            return ScheduleAgentPlan(id, requireNotNull(row.stringValue("title")), rule,
                row.stringValue("status")?.let(ScheduleStatus::from))
        }
    }
}

/** Only the structured schedule result can convey a successful write or an actionable proposal. */
internal data class ScheduleAgentResult(
    val action: ScheduleAgentAction,
    val operation: ScheduleAgentOperation,
    val plan: ScheduleAgentPlan? = null,
    val items: List<ScheduleAgentPlan> = emptyList(),
    val prompt: String? = null,
    val model: String? = null,
    val nextFireAt: String? = null,
    val expiresAt: Instant? = null,
    val warnings: List<String> = emptyList(),
) {
    val reviewDeadline: Instant?
        get() {
            val expiry = expiresAt ?: return null
            if (operation != ScheduleAgentOperation.CREATE) return expiry
            return minOf(expiry, ScheduleClock.parse(nextFireAt) ?: return null)
        }

    fun valid(now: Instant) = action == ScheduleAgentAction.REVIEW && reviewDeadline?.isAfter(now) == true

    companion object {
        // Ignore unsupported or malformed results without losing the rest of the conversation.
        fun from(row: JSONObject): ScheduleAgentResult? = runCatching {
            val operation = ScheduleAgentOperation.entries.first { it.wire == row.stringValue("operation") }
            val action = ScheduleAgentAction.entries.first { it.wire == row.stringValue("action") }
            if (operation == ScheduleAgentOperation.LIST) {
                require(action == ScheduleAgentAction.LIST && row.optJSONArray("items") != null)
                return@runCatching ScheduleAgentResult(action, operation,
                    items = row.cloudRows("items").map { ScheduleAgentPlan.from(it) })
            }
            val creating = operation == ScheduleAgentOperation.CREATE
            val reading = operation == ScheduleAgentOperation.GET
            val plan = ScheduleAgentPlan.from(row, creating)
            val prompt = row.stringValue("prompt")
            val expires = ScheduleClock.parse(row.stringValue("expiresAt"))
            val next = row.stringValue("nextFireAt")
            when (action) {
                ScheduleAgentAction.REVIEW -> {
                    require(!reading && prompt != null && expires != null)
                    if (creating || operation == ScheduleAgentOperation.RESUME || operation == ScheduleAgentOperation.UPDATE)
                        require(ScheduleClock.parse(next) != null)
                }
                ScheduleAgentAction.CREATED -> require(creating && plan.scheduleId != null)
                ScheduleAgentAction.APPLIED -> require(!creating && !reading)
                ScheduleAgentAction.CANCELLED -> require(!reading)
                ScheduleAgentAction.DETAIL -> require(reading)
                ScheduleAgentAction.LIST -> error("Unexpected list result")
            }
            if (!row.isNull("model")) require(row.optJSONObject("model") != null)
            if (!row.isNull("warnings")) require(row.optJSONArray("warnings") != null)
            val model = row.optJSONObject("model")?.let { it.stringValue("displayName") ?: it.stringValue("modelRef") }
            val warnings = row.optJSONArray("warnings")?.let { array ->
                (0 until array.length()).map { array.get(it) as String }
            }.orEmpty()
            ScheduleAgentResult(action, operation, plan, prompt = prompt, model = model,
                nextFireAt = next, expiresAt = expires, warnings = warnings)
        }.getOrNull()
    }
}

internal data class ScheduleCardReference(
    val task: String, val run: String, val call: String, val revision: String, val card: ScheduleAgentResult,
) {
    val path get() = "tasks/$task/runs/$run/tools/$call/schedule-confirm"
    fun request(approve: Boolean) = cloudObject("approve" to approve, "revision" to revision)

    fun matchesCreationConfirmation(snapshot: JSONObject?, text: String, hasAttachments: Boolean, hasSelection: Boolean) =
        !hasAttachments && !hasSelection && card.operation == ScheduleAgentOperation.CREATE &&
            card.action == ScheduleAgentAction.REVIEW && card.plan?.scheduleId == null &&
            scheduleConfirmation.matches(text.trim()) && matches(snapshot)

    fun accepts(receipt: JSONObject, approve: Boolean): Boolean {
        val result = ScheduleAgentResult.from(receipt) ?: return false
        if (result.operation != card.operation || card.action != ScheduleAgentAction.REVIEW) return false
        if (card.plan?.scheduleId != null && result.plan?.scheduleId != card.plan.scheduleId) return false
        return result.action == when {
            !approve -> ScheduleAgentAction.CANCELLED
            card.operation == ScheduleAgentOperation.CREATE -> ScheduleAgentAction.CREATED
            else -> ScheduleAgentAction.APPLIED
        }
    }

    fun matches(snapshot: JSONObject?): Boolean {
        val thread = snapshot?.optJSONObject("task") ?: return false
        if (thread.field("id") != task || !thread.isNull("latestRunId") && thread.field("latestRunId") != run) return false
        val current = snapshot.optJSONObject("run") ?: return false
        if (!current.isNull("taskId") && current.field("taskId") != task) return false
        if (current.field("id") != run || current.field("status") != "succeeded") return false
        val row = snapshot.optJSONObject("tools")?.cloudRows("items")?.singleOrNull { it.field("toolCallId") == call }
        return row != null && from(task, row) == this
    }

    companion object {
        fun from(task: String, item: JSONObject): ScheduleCardReference? {
            val result = ScheduleAgentResult.from(item.optJSONObject("schedule") ?: return null) ?: return null
            if (!item.isNull("taskId") && item.stringValue("taskId") != task) return null
            if (item.stringValue("name") != result.operation.tool ||
                item.stringValue("status") != "succeeded" && result.action != ScheduleAgentAction.CREATED) return null
            val revision = item.stringValue("revision")?.takeIf {
                scheduleToolRevision.matches(it) && it.toLongOrNull() != null
            } ?: return null
            return runCatching {
                ScheduleCardReference(cloudId(task), cloudId(requireNotNull(item.stringValue("runId"))),
                    cloudId(requireNotNull(item.stringValue("toolCallId"))), revision, result)
            }.getOrNull()
        }
    }
}

// The stream advances the revision and event cursor together. An HTTP receipt only replaces the matching
// proposal, and cannot overwrite a newer event or a different turn that arrived while the request was in flight.
internal fun JSONObject.withScheduleReceipt(reference: ScheduleCardReference, receipt: JSONObject): JSONObject {
    if (!reference.matches(this)) return this
    val copy = JSONObject(toString())
    copy.getJSONObject("tools").cloudRows("items").single { it.field("toolCallId") == reference.call }
        .put("schedule", receipt)
    return copy
}

internal fun validScheduleToolUpdate(event: JSONObject, data: JSONObject, previous: JSONObject?): Boolean {
    if (data.isNull("schedule") && previous?.optJSONObject("schedule") == null) return true
    if (!data.isNull("taskId") && data.field("taskId") != event.field("taskId")) return false
    val run = event.field("runId") ?: data.field("runId") ?: return false
    if (!data.isNull("runId") && data.field("runId") != run) return false
    return previous == null || (previous.field("runId") == run && previous.field("name") == data.field("name"))
}

/** Keep uncertain decisions in the owning workspace even when the row scrolls offscreen. */
internal class ScheduleDecisions {
    data class Key(val identity: String?, val environment: String?, val task: String, val run: String,
        val call: String, val revision: String)
    data class Pending(val approve: Boolean, val submitting: Boolean)

    private val pending = mutableStateMapOf<Key, Pending>()
    operator fun get(key: Key) = pending[key]

    fun keyFor(api: CloudApi, ref: ScheduleCardReference) =
        Key(api.identity, api.environment, ref.task, ref.run, ref.call, ref.revision)

    suspend fun decide(ws: CloudWorkspace, key: Key, ref: ScheduleCardReference, approve: Boolean): String? {
        if (keyFor(ws.api, ref) != key || ws.taskId != ref.task || !ws.skillSelectionEditable ||
            !ws.supportsScheduleAgent || !ref.matches(ws.snapshot)) return null
        if (ws.scheduleDecisions !== this || runCatching { ws.api.checkScope() }.isFailure) return null
        return submit(key, approve, ref.card.valid(Instant.now())) {
            val receipt = ws.api.json(ref.path, ref.request(approve))
            require(ref.accepts(receipt, approve))
            if (ws.scheduleDecisions === this && keyFor(ws.api, ref) == key) ws.applyScheduleReceipt(ref, receipt)
        }
    }

    // After an ambiguous transport failure the same decision can be reconciled, even past expiry.
    suspend fun submit(key: Key, approve: Boolean, valid: Boolean, write: suspend () -> Unit): String? {
        val previous = pending[key]
        if (previous != null && (previous.submitting || previous.approve != approve)) return null
        if (previous == null && !valid) return null
        pending[key] = Pending(approve, submitting = true)
        try {
            write()
            pending.remove(key)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            if (error is CloudFailure && error.definitiveScheduleRejection) {
                pending.remove(key)
                return error.scheduleMessage
            }
        } finally {
            if (pending[key]?.submitting == true) pending[key] = Pending(approve, submitting = false)
        }
        return null
    }
}
