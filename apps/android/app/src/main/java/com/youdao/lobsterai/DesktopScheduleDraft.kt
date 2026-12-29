package com.youdao.lobsterai

import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset

internal enum class DesktopPeriod(val kind: String) {
    CALENDAR("cron"), INTERVAL("every"), ONCE("at");
    val label get() = when (this) {
        CALENDAR -> scheduleText("周期", "Repeat")
        INTERVAL -> scheduleText("间隔", "Interval")
        ONCE -> scheduleText("单次", "Once")
    }
}

internal enum class DesktopRepeat {
    HOURLY, DAILY, WEEKLY, MONTHLY, CUSTOM;
    val label get() = when (this) {
        HOURLY -> scheduleText("每小时", "Hourly")
        DAILY -> ScheduleFrequency.DAILY.label
        WEEKLY -> ScheduleFrequency.WEEKLY.label
        MONTHLY -> ScheduleFrequency.MONTHLY.label
        CUSTOM -> scheduleText("自定义 cron", "Custom cron")
    }
}

internal data class DesktopMoment(val date: LocalDate, val time: LocalTime, val offset: ZoneOffset? = null) {
    fun offsets(zone: ZoneId): List<ZoneOffset> = zone.rules.getValidOffsets(LocalDateTime.of(date, time))

    fun instant(zone: ZoneId): Instant {
        val valid = offsets(zone)
        val chosen = valid.singleOrNull() ?: offset?.takeIf { it in valid }
        return LocalDateTime.of(date, time).toInstant(requireNotNull(chosen))
    }

    companion object {
        fun from(instant: Instant, zone: ZoneId) = instant.atZone(zone).let {
            DesktopMoment(it.toLocalDate(), it.toLocalTime(), it.offset)
        }
    }
}

internal data class DesktopTiming(
    val zone: ZoneId,
    val once: DesktopMoment,
    val start: DesktopMoment,
    val period: DesktopPeriod = DesktopPeriod.CALENDAR,
    val minutes: String = "60",
    val repeat: DesktopRepeat = DesktopRepeat.DAILY,
    val time: LocalTime = LocalTime.of(9, 0),
    val days: Set<Int> = (1..5).toSet(),
    val monthDay: Int = 1,
    val expression: String = "0 9 * * 1-5",
) {
    val moment get() = if (period == DesktopPeriod.INTERVAL) start else once

    private fun cron(): String {
        val prefix = "${time.minute} ${time.hour}"
        return when (repeat) {
            DesktopRepeat.HOURLY -> "${time.minute} * * * *"
            DesktopRepeat.DAILY -> "$prefix * * *"
            DesktopRepeat.WEEKLY -> {
                require(days.isNotEmpty() && days.all { it in 1..7 })
                val weekdays = if (days == (1..5).toSet()) "1-5"
                    else days.map { it % 7 }.sorted().joinToString(",")
                "$prefix * * $weekdays"
            }
            DesktopRepeat.MONTHLY -> "$prefix $monthDay * *"
            DesktopRepeat.CUSTOM -> expression.trim().split(Regex("\\s+")).also {
                require(it.size == 5)
            }.joinToString(" ")
        }
    }

    fun json(now: Instant): JSONObject = JSONObject().put("kind", period.kind).apply {
        when (period) {
            DesktopPeriod.CALENDAR -> put("expr", cron()).put("tz", zone.id)
            DesktopPeriod.INTERVAL -> {
                val interval = minutes.toLong()
                require(interval in 1..525600L)
                put("everyMs", interval * 60_000L).put("anchorMs", start.instant(zone).toEpochMilli())
            }
            DesktopPeriod.ONCE -> {
                val at = once.instant(zone)
                require(at > now)
                put("at", DesktopScheduleWire.instant(at))
            }
        }
    }

    fun summary(): String = when (period) {
        DesktopPeriod.INTERVAL -> scheduleText("每 $minutes 分钟", "Every $minutes min")
        DesktopPeriod.ONCE -> scheduleText("仅一次", "Once") + " · ${once.date} ${once.time}"
        DesktopPeriod.CALENDAR -> when (repeat) {
            DesktopRepeat.HOURLY -> scheduleText("每小时第 ${time.minute} 分钟", "Minute ${time.minute} of each hour")
            DesktopRepeat.DAILY -> repeat.label + " $time"
            DesktopRepeat.WEEKLY -> ScheduleRule(ScheduleFrequency.WEEKLY, time.toString(), zone.id, days.sorted()).summary
            DesktopRepeat.MONTHLY -> ScheduleRule(ScheduleFrequency.MONTHLY, time.toString(), zone.id, dayOfMonth = monthDay).summary
            DesktopRepeat.CUSTOM -> expression
        }
    }

    companion object {
        fun from(rule: JSONObject?, zoneFallback: ZoneId, now: Instant): DesktopTiming {
            val zone = rule?.field("tz")?.let(ZoneId::of) ?: zoneFallback
            val initial = DesktopMoment(now.atZone(zone).toLocalDate().plusDays(1), LocalTime.of(9, 0))
            val base = DesktopTiming(zone, initial, initial)
            if (rule == null) return base
            return when (rule.getString("kind")) {
                "at" -> base.copy(period = DesktopPeriod.ONCE, once = DesktopMoment.from(Instant.parse(rule.getString("at")), zone))
                "every" -> {
                    val step = rule.getLong("everyMs")
                    require(step % 60_000L == 0L && step in 60_000L..31_536_000_000L)
                    base.copy(period = DesktopPeriod.INTERVAL, minutes = (step / 60_000L).toString(),
                        start = DesktopMoment.from(Instant.ofEpochMilli(rule.getLong("anchorMs")), zone))
                }
                "cron" -> base.parseCron(rule.getString("expr"))
                else -> error("Unsupported desktop schedule")
            }
        }
    }

    private fun parseCron(value: String): DesktopTiming {
        val parts = value.trim().split(Regex("\\s+"))
        require(parts.size == 5)
        val custom = copy(repeat = DesktopRepeat.CUSTOM, expression = value)
        val (minute, hour, day, month, weekdays) = parts
        val min = minute.toIntOrNull()?.takeIf { it in 0..59 } ?: return custom
        if (month != "*") return custom
        if (hour == "*" && day == "*" && weekdays == "*")
            return copy(repeat = DesktopRepeat.HOURLY, time = LocalTime.of(0, min))
        val clock = LocalTime.of(hour.toIntOrNull()?.takeIf { it in 0..23 } ?: return custom, min)
        if (weekdays == "*" && day == "*") return copy(time = clock)
        if (weekdays == "*" && day.toIntOrNull() in 1..31)
            return copy(repeat = DesktopRepeat.MONTHLY, monthDay = day.toInt(), time = clock)
        if (day != "*") return custom
        val selected = if (weekdays == "1-5") (1..5).toSet() else weekdays.split(",").map {
            val number = it.toIntOrNull()?.takeIf { n -> n in 0..6 } ?: return custom
            if (number == 0) 7 else number
        }.toSet()
        return copy(repeat = DesktopRepeat.WEEKLY, time = clock, days = selected)
    }
}

internal fun desktopRuleLabel(rule: JSONObject?, zone: String): String = runCatching {
    DesktopTiming.from(checkNotNull(rule), ZoneId.of(zone), Instant.EPOCH).summary()
}.getOrElse { scheduleText("请在电脑上查看规则", "View the rule on your computer") }

internal data class DesktopDraft(
    val name: String, val message: String, val agentId: String?, val modelRef: String?, val timing: DesktopTiming,
    val enabled: Boolean,
) {
    val validName get() = name.trim().let { it.codePointCount(0, it.length) in 1..100 }
    val validMessage get() = message.isNotBlank() && message.toByteArray().size <= 16 * 1024

    companion object {
        fun initial(plan: DesktopPlan?, access: DesktopAccess, agents: List<RemoteAgentCatalogItem>): DesktopDraft {
            if (plan != null) require(plan.message != null && plan.schedule != null)
            val timing = DesktopTiming.from(plan?.schedule, checkNotNull(access.zone), checkNotNull(access.clock).now)
            val agent = if (plan != null) plan.agentId else (agents.firstOrNull { it.isMainAgent } ?: agents.firstOrNull())?.id
            return DesktopDraft(plan?.name.orEmpty(), plan?.message.orEmpty(), agent, plan?.modelRef, timing, plan?.enabled ?: true)
        }
    }
}

internal class DesktopEditor(
    val plan: DesktopPlan?,
    val initial: DesktopDraft,
    val agents: List<RemoteAgentCatalogItem>,
    val models: List<RemoteModelCatalogItem>,
) {
    fun intent(draft: DesktopDraft, now: Instant): JSONObject {
        require(draft.validName && draft.validMessage)
        val fields = JSONObject()
        if (plan == null || draft.name != initial.name) fields.put("name", draft.name.trim())
        if (plan == null || draft.message != initial.message) fields.put("message", draft.message)
        if (plan == null || draft.timing != initial.timing) fields.put("schedule", draft.timing.json(now))
        if (plan == null || draft.modelRef != initial.modelRef) {
            val model = if (draft.modelRef == null) JSONObject().put("mode", "inherit") else {
                val item = models.single { it.ref == draft.modelRef && it.available }
                JSONObject().put("mode", "selected").put("modelRef", item.ref).put("expectedVersion", item.version)
            }
            fields.put("model", model)
        }
        if (plan != null) {
            require(fields.length() > 0)
            return plan.intent("update").put("patch", fields)
        }
        val agent = agents.single { it.id == draft.agentId && it.canCreate }
        fields.put("enabled", draft.enabled).put("agent", JSONObject().put("agentId", agent.id)
            .put("version", agent.version).put("defaultWorkspaceId", agent.defaultWorkspaceId))
        return JSONObject().put("type", "create").put("value", fields)
    }
}
