package com.youdao.lobsterai

import org.json.JSONObject
import java.math.RoundingMode
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale

internal val scheduleExamples get() = listOf(
    scheduleText("每天 08:30，整理三条 AI 新闻", "Every day at 08:30 summarize three AI news stories"),
    scheduleText("每周五 17:00，推荐三部适合周末看的科幻电影", "Every Friday at 17:00 suggest three sci-fi films for the weekend"),
    scheduleText("每月 1 日 09:00，汇总上月国内航天发射动态", "Every month on day 1 at 09:00 summarize space launches in China from the previous month")
)

internal fun JSONObject.scheduleModelLabel(): String {
    val rate = opt("costMultiplier")?.toString()?.toBigDecimalOrNull()?.setScale(4, RoundingMode.HALF_UP)
        ?.stripTrailingZeros()?.toPlainString()
    return field("displayName").orEmpty() + (rate?.let { " · $it×" } ?: "")
}

private val wallClock = Regex("""(?:[01][0-9]|2[0-3]):[0-5][0-9]""")
private fun validDate(text: String) = text.length == 10 && text.first() in '1'..'9' &&
    runCatching { LocalDate.parse(text).toString() == text }.getOrDefault(false)

internal enum class DraftTimeIssue {
    CHOOSE, INTERVAL, MULTIPLE;
    val label get() = when (this) {
        CHOOSE -> scheduleText("请确认重复周期并选择执行时间。", "Check the repeat schedule and choose a time.")
        INTERVAL -> scheduleText("暂不支持按间隔重复，请选择其他周期和时间。", "Intervals aren't supported. Choose another frequency and time.")
        MULTIPLE -> scheduleText("每个任务只能选一个执行时间。", "Choose only one time per schedule.")
    }
}

/** Calendar fields are wall-clock values. Only the server maps a rule to execution instants. */
internal data class ScheduleDraft(
    val timeZone: String,
    val date: String,
    val localTime: String,
    val modelRef: String? = null,
    val title: String = "",
    val prompt: String = "",
    val frequency: ScheduleFrequency = ScheduleFrequency.DAILY,
    val weekdays: Set<Int> = (1..5).toSet(),
    val dayOfMonth: Int = 1,
    val startDate: String? = null,
    val endDate: String? = null,
    val original: String? = null,
    val timeIssue: DraftTimeIssue? = null
) {
    companion object {
        fun new(now: Instant, mode: JSONObject? = null, zone: ZoneId = ZoneId.systemDefault()): ScheduleDraft {
            val selected = zone.takeIf { '/' in it.id } ?: ZoneId.of("UTC")
            val next = now.atZone(selected).truncatedTo(ChronoUnit.HOURS).plusHours(1)
            return ScheduleDraft(selected.id, next.toLocalDate().toString(),
                next.toLocalTime().toString(), mode?.field("defaultModelRef"))
        }

        fun restore(rule: ScheduleRule, now: Instant, copying: Boolean = false): ScheduleDraft? {
            val zone = runCatching { ZoneId.of(rule.timeZone) }.getOrNull() ?: return null
            val base = new(now, zone = zone)
            // A missing field in a saved rule must never inherit a new task's defaults.
            if (rule.frequency == ScheduleFrequency.UNKNOWN ||
                rule.frequency == ScheduleFrequency.WEEKLY && rule.weekdays == null ||
                rule.frequency == ScheduleFrequency.MONTHLY && rule.dayOfMonth == null ||
                rule.frequency == ScheduleFrequency.ONCE && !copying && rule.date == null) return null
            val resetTime = copying && rule.frequency == ScheduleFrequency.ONCE
            return base.copy(timeZone = rule.timeZone, frequency = rule.frequency,
                localTime = if (resetTime) "" else rule.localTime, timeIssue = if (resetTime) DraftTimeIssue.CHOOSE else null,
                date = rule.date?.takeUnless { copying } ?: base.date, weekdays = rule.weekdays?.toSet() ?: base.weekdays,
                dayOfMonth = rule.dayOfMonth ?: base.dayOfMonth, startDate = rule.startDate?.takeUnless { copying },
                endDate = rule.endDate?.takeUnless { copying })
        }

        fun fromDetail(plan: CloudSchedule, now: Instant, copying: Boolean = false): ScheduleDraft? {
            val prompt = plan.prompt ?: return null
            val modelRef = plan.model?.field("modelRef") ?: return null
            return restore(plan.rule, now, copying)?.copy(title = plan.title, prompt = prompt, modelRef = modelRef)
        }

        fun recover(command: JSONObject, now: Instant): ScheduleDraft? {
            val rule = command.optJSONObject("rule")?.let { runCatching { ScheduleRule.fromJson(it) }.getOrNull() } ?: return null
            val title = command.opt("title") as? String ?: return null
            val prompt = command.opt("prompt") as? String ?: return null
            return restore(rule, now)?.copy(title = title, prompt = prompt, modelRef = command.optJSONObject("model")?.field("modelRef"))
        }
    }

    val suggestedTitle: String get() {
        val first = prompt.trim().lineSequence().first()
        return first.substring(0, first.offsetByCodePoints(0, minOf(20, first.codePointCount(0, first.length))))
    }
    val effectiveTitle get() = title.ifEmpty { suggestedTitle }.trim()
    fun selected(mode: JSONObject?) = mode?.cloudRows("models")?.firstOrNull {
        modelRef != null && it.field("modelRef") == modelRef && it.field("version") != null
    }

    fun validation(policy: CloudSchedulePolicy?, mode: JSONObject?): String? {
        val maxTitle = policy?.maxTitleCodePoints ?: 60
        val maxPrompt = policy?.maxPromptBytes ?: 16384
        val name = effectiveTitle
        return when {
            name.codePointCount(0, name.length) > maxTitle || title.isNotEmpty() && name.isEmpty() ->
                scheduleText("请输入不超过 $maxTitle 个字符的名称。", "Enter a name of up to $maxTitle characters.")
            prompt.toByteArray().size > maxPrompt ->
                scheduleText("指令最多 $maxPrompt 个 UTF-8 字节。", "Instructions are limited to $maxPrompt UTF-8 bytes.")
            selected(mode) == null -> scheduleText("请选择可用模型", "Choose an available model")
            prompt.isBlank() -> scheduleText("请输入任务指令", "Enter task instructions")
            policy?.frequencies?.contains(frequency.rawValue) == false ->
                scheduleText("请选择可用的重复周期", "Choose an available frequency")
            else -> null
        }
    }

    val rule: ScheduleRule? get() {
        if (!wallClock.matches(localTime) || timeZone.isBlank() || timeIssue != null) return null
        val basic = ScheduleRule(frequency, localTime, timeZone)
        val repeat = when (frequency) {
            ScheduleFrequency.UNKNOWN -> return null
            ScheduleFrequency.ONCE -> return basic.copy(date = date).takeIf { validDate(date) }
            ScheduleFrequency.WEEKLY -> {
                if (weekdays.isEmpty() || weekdays.any { it !in 1..7 }) return null
                basic.copy(weekdays = weekdays.sorted())
            }
            ScheduleFrequency.MONTHLY -> {
                if (dayOfMonth !in 1..31) return null
                basic.copy(dayOfMonth = dayOfMonth)
            }
            ScheduleFrequency.DAILY -> basic
        }
        if (startDate == null && endDate == null) return repeat
        if (startDate == null || endDate == null || !validDate(startDate) || !validDate(endDate) || startDate > endDate) return null
        return repeat.copy(startDate = startDate, endDate = endDate)
    }

    fun command(first: String, mode: JSONObject?, catalogVersion: String?): JSONObject? {
        val model = selected(mode) ?: return null
        return cloudObject("title" to effectiveTitle, "prompt" to prompt, "rule" to (rule?.toJson() ?: return null),
            "confirmedNextFireAt" to first, "catalogVersion" to (catalogVersion ?: return null),
            "model" to cloudObject("modelRef" to modelRef, "version" to model.getString("version")))
    }
}

/** Used only by the explicit schedule dialog. Ordinary chat input bypasses this parser. */
internal object ScheduleChatInput {
    private val days = listOf("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
    private const val number = """[0-9一二两三四五六七八九十零]{1,3}"""
    private val period = """每天|每日|今天|明天|后天|每周[一二三四五六日天](?:\s*[至到\-]\s*周?[一二三四五六日天])?|每月\s*$number\s*[日号]|today|tomorrow|every\s+(?:day|weekday|month\s+on\s+day\s+[0-9]{1,2}|${days.joinToString("|")})\b"""
    private const val minutes = """半|(?:[0-9]{1,2}|[零一二两三四五六七八九十]{1,3})分(?!析|享|类|发|配|组|解)|[一二两三四五六七八九]?十[一二三四五六七八九]?"""
    private val prefix = Regex("""^($period)\s*(?:at\s+)?(早上|上午|清晨|下午|中午|晚上)?\s*($number)\s*(?::\s*([0-9]{2})|[点时](?:\s*($minutes))?)""", RegexOption.IGNORE_CASE)
    private val recurring = Regex("""^($period)""", RegexOption.IGNORE_CASE)
    private val clock = Regex("""$number\s*(?::\s*[0-9]{2}|[点时](?!间|区))""")
    private val partial = Regex("""^\s*(?:[0-9]|[:：]|am\b|pm\b|一刻|三刻|过|左右|之前|以后|前|后|秒|钟|分钟|[零一二两三四五六七八九十]+[分秒])""", RegexOption.IGNORE_CASE)
    private val interval = Regex("""^(每隔|每[0-9一两二三四五六七八九十]+(小时|分钟)|every\s+[0-9]+\s+(hours?|minutes?))""", RegexOption.IGNORE_CASE)
    private val ambiguous = Regex("""[?？「」『』“”"‘’`]|吗|如何|怎么|能否|可不可以|能不能|是否|为什么|例如|比如|示例|假设|假如|不要|不用|不想|不必|无需|别再|请勿|取消|暂停|改为|改成|停止|不再|除外|除[^，。\n]{1,12}以外|法定|节假日|调休|跳过周|仅在周|周末不|\b(?:except|excluding|skip weekends|holidays?|no|not|never|don't|cancel|pause|instead|example|explain|how|whether)\b""", RegexOption.IGNORE_CASE)
    private val sensitive = Regex("""发(?:送)?(?:给|到|至)(?!我)|(?:给|向)(?!我)[^，。！？\n]{1,20}(?:发|推送|投递)|群发|推送(?:给|到|至)|转发|邮件|邮箱|短信|微信|群里|通知(?!我)|发布|分享|上传|提交|发(?:信|消息|通知|公告|一封信)|钉钉|飞书|修改|删除|清空|覆盖|下单|购买|支付|转账|汇款|付款|交易|密码|密钥|验证码|身份证|银行卡|隐私|保密|客户资料|执行脚本|运行命令|如果|除非|时区|https?://|@|\b(?:message|text|sms|slack|telegram|webhook|e-?mail|post|publish|share|forward|send (?!me\b)|upload|submit|modify|delete|erase|overwrite|order|buy|pay|transfer|password|token|secret|private|script|command|if|unless)\b""", RegexOption.IGNORE_CASE)
    private val context = Regex("""按(?:照)?(?:这个|这种|这样|上[面述文]|刚才|之前|上次)|(?:这个|这种|上面|刚才|上次|之前)的?(?:格式|模板|报告|内容|结果|回答)|上文|照旧|跟刚才一样|\b(?:this|that|same|previous|above) (?:format|template|report|answer|summary|style)\b|\bdo (?:this|that|the same)\b""", RegexOption.IGNORE_CASE)
    private val directive = Regex("""^(?:请你?|麻烦你?|please\b)?\s*(?:帮我|替我|给我|为我)?\s*(?:(?:创建|新建|添加|设置|安排|建|设)(?:一个|一条|个)?(?:定时任务|定时提醒|定时计划)|(?:create|add|set up) (?:a )?(?:scheduled|recurring) (?:task|reminder)\b)?[\s,，:：]*(?:以后|今后|从现在起|从今天起)?[\s，,]*""", RegexOption.IGNORE_CASE)
    private val change = Regex("""^(?:(?:把时间|时间)?(?:改成|改为|改到|调整为|调整到|换成)|(?:move|change|switch|reschedule)(?: it| the time)? to\b)""", RegexOption.IGNORE_CASE)
    private val imprecise = Regex("""早上|上午|下午|中午|晚上|之前|以后|上班|下班|左右|法定|节假日|调休|每周|每月|每天|^[0-9]|\b(?:at|before|after|morning|night|am|pm)\b""", RegexOption.IGNORE_CASE)

    fun needsReview(source: String) = sensitive.containsMatchIn(source) || ambiguous.containsMatchIn(source) || refersToContext(source)
    fun refersToContext(source: String) = context.containsMatchIn(source)
    private fun body(input: String) = input.trim().replaceFirst(directive, "").replaceFirst(Regex("^(?:每个?)?工作日"), "每周一至周五")
    private fun normalize(text: String) = buildString {
        for (c in text) append(if (c in '０'..'：') c - 0xFEE0 else c)
    }

    private fun integer(text: String): Int? {
        text.toIntOrNull()?.let { return it }
        fun digit(value: String) = value.singleOrNull()?.let { "零一二三四五六七八九".indexOf(it) }?.takeIf { it >= 0 }
        val parts = text.replace('两', '二').split('十')
        if (parts.size == 1) return digit(parts[0])
        if (parts.size != 2) return null
        val tens = if (parts[0].isEmpty()) 1 else digit(parts[0]) ?: return null
        val units = if (parts[1].isEmpty()) 0 else digit(parts[1]) ?: return null
        return tens * 10 + units
    }

    fun parse(input: String, now: Instant, base: ScheduleDraft): ScheduleDraft {
        val source = input.trim()
        val raw = body(source)
        val normalized = normalize(raw)
        val invalid = base.copy(original = source, prompt = source, localTime = "", timeIssue = DraftTimeIssue.CHOOSE)
        if (interval.containsMatchIn(normalized)) return invalid.copy(timeIssue = DraftTimeIssue.INTERVAL)
        if (ambiguous.containsMatchIn(normalized)) return invalid
        val match = prefix.find(normalized) ?: return invalid
        val end = match.range.last + 1
        val rest = normalized.substring(end)
        if (clock.containsMatchIn(rest)) return invalid.copy(timeIssue = DraftTimeIssue.MULTIPLE)
        if (partial.containsMatchIn(rest)) return invalid
        val (repeat, halfDay, hours, mm, chinese) = match.destructured
        val h = integer(hours)?.takeIf { it in 0..23 } ?: return invalid
        val hour = when (halfDay) {
            "" -> h
            "中午" -> if (h == 12) h else return invalid
            "下午", "晚上" -> if (h in 1..11) h + 12 else return invalid
            else -> if (h in 1..11) h else return invalid
        }
        val value = mm.ifEmpty { chinese.removeSuffix("分") }.ifEmpty { "0" }
        val minute = if (value == "半") 30 else integer(if (value.length == 2) value.removePrefix("零") else value)
            ?.takeIf { it in 0..59 } ?: return invalid
        val periodText = repeat.lowercase(Locale.ROOT).filterNot(Char::isWhitespace)
        val result = when {
            periodText in setOf("每天", "每日", "everyday") -> base.copy(frequency = ScheduleFrequency.DAILY)
            periodText in setOf("今天", "明天", "后天", "today", "tomorrow") -> {
                val offset = when (periodText) { "明天", "tomorrow" -> 1L; "后天" -> 2L; else -> 0L }
                val day = now.atZone(ZoneId.of(base.timeZone)).toLocalDate().plusDays(offset)
                base.copy(frequency = ScheduleFrequency.ONCE, date = day.toString())
            }
            periodText.startsWith("每月") || periodText.startsWith("everymonthonday") -> {
                val str = if (periodText.startsWith("每月")) periodText.drop(2).dropLast(1) else periodText.removePrefix("everymonthonday")
                val day = integer(str)?.takeIf { it in 1..31 } ?: return invalid
                base.copy(frequency = ScheduleFrequency.MONTHLY, dayOfMonth = day)
            }
            else -> {
                val selected = when {
                    periodText.startsWith("每周") -> {
                        val parsed = periodText.mapNotNull { c -> "一二三四五六日天".indexOf(c).takeIf { it >= 0 }?.let { minOf(7, it + 1) } }
                        (parsed.first()..parsed.last()).toSet()
                    }
                    periodText == "everyweekday" -> (1..5).toSet()
                    else -> setOf(days.indexOf(periodText.removePrefix("every")) + 1)
                }
                if (selected.isEmpty() || 0 in selected) return invalid
                base.copy(frequency = ScheduleFrequency.WEEKLY, weekdays = selected)
            }
        }
        // Length-preserving normalization is confined to the matched prefix.
        val prompt = raw.substring(end).trimStart { it.isWhitespace() || it in "，,、:：" }
        return result.copy(original = source, prompt = prompt, localTime = LocalTime.of(hour, minute).toString(), timeIssue = null)
    }

    private fun timeOnly(input: String): String? {
        val value = input.trim().replace(Regex("""(?:吧|钟)?[。.!！]?$"""), "")
        val draft = parse("每天 $value", Instant.EPOCH, ScheduleDraft.new(Instant.EPOCH, zone = ZoneId.of("UTC")))
        return draft.rule?.localTime?.takeIf { draft.prompt.isEmpty() }
    }

    fun addingTime(time: String, request: String): String? {
        val text = body(request)
        val prefix = recurring.find(normalize(text)) ?: return null
        val remainder = text.drop(prefix.value.length).trim()
        if (remainder.isEmpty() || clock.containsMatchIn(normalize(remainder)) || imprecise.containsMatchIn(normalize(remainder))) return null
        return "${prefix.value} ${timeOnly(time) ?: return null} $remainder"
    }

    fun changingTime(input: String, base: ScheduleDraft, now: Instant): ScheduleDraft? {
        if (!change.containsMatchIn(input)) return null
        val value = input.replaceFirst(change, "").trim().replace(Regex("""吧?[。.!！]?$"""), "")
        timeOnly(value)?.let { return base.copy(localTime = it, timeIssue = null) }
        val updated = parse(value, now, base)
        if (updated.prompt.isNotEmpty() || updated.rule == null || updated.frequency == ScheduleFrequency.ONCE && base.startDate != null) return null
        return updated.copy(original = base.original, prompt = base.prompt)
    }
}
