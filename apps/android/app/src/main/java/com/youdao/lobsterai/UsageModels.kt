package com.youdao.lobsterai

import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal enum class UsageMode { DAILY, WEEKLY, CUMULATIVE }
internal enum class UsageSection { BALANCE, STATS, ACTIVITY, RECORDS }
internal data class UsageDay(val date: LocalDate, val tokens: Long)
internal data class UsageCell(val day: UsageDay, val value: Long, val colorValue: Long, val column: Int, val row: Int) {
    val monday: LocalDate get() = day.date.minusDays(row.toLong())
    fun description(mode: UsageMode, language: AppLanguage): String {
        val date = if (mode == UsageMode.WEEKLY && language != AppLanguage.ENGLISH)
            monday.format(DateTimeFormatter.ofPattern("yyyy年M月d日"))
        else (if (mode == UsageMode.WEEKLY) monday else day.date).toString()
        return usageText(if (mode == UsageMode.WEEKLY) "activity_week_consumption" else "activity_consumption", language,
            date, UsageFormat.compact(value, language))
    }
}
internal object UsageCalendar {
    val zone: ZoneId = ZoneId.of("Asia/Shanghai")
    fun today(): LocalDate = LocalDate.now(zone)
    fun recent(end: LocalDate) = mapOf("startDate" to end.minusDays(6).toString(), "endDate" to end.toString())
    fun window(daily: List<UsageDay>, end: LocalDate): List<UsageDay> {
        val indexed = daily.associateBy { it.date }
        return (364 downTo 0).map { end.minusDays(it.toLong()) }.map { UsageDay(it, indexed[it]?.tokens?.coerceAtLeast(0) ?: 0) }
    }
    fun cells(days: List<UsageDay>, mode: UsageMode): List<UsageCell> {
        if (days.isEmpty()) return emptyList()
        val offset = days.first().date.dayOfWeek.value - 1
        val weeks = days.withIndex().groupBy { (offset + it.index) / 7 }.mapValues { it.value.sumOf { d -> d.value.tokens } }
        var total = 0L
        return days.mapIndexed { index, day ->
            total += day.tokens
            val col = (offset + index) / 7
            val value = when (mode) { UsageMode.DAILY -> day.tokens; UsageMode.WEEKLY -> weeks[col] ?: 0; UsageMode.CUMULATIVE -> total }
            UsageCell(day, value, if (mode == UsageMode.WEEKLY && day.tokens == 0L) 0 else value, col, (offset + index) % 7)
        }
    }
    fun level(value: Long, maximum: Long): Int = if (value <= 0 || maximum <= 0) 0 else kotlin.math.ceil(value.toDouble() / maximum * 4).toInt().coerceIn(1, 4)
}
internal data class UsageMetrics(val total: Long, val peak: Long, val current: Int, val longest: Int) {
    companion object {
        fun from(days: List<UsageDay>): UsageMetrics {
            var streak = 0; var longest = 0
            days.forEach { streak = if (it.tokens > 0) streak + 1 else 0; longest = maxOf(longest, streak) }
            return UsageMetrics(days.sumOf { it.tokens }, days.maxOfOrNull { it.tokens } ?: 0, streak, longest)
        }
    }
}
internal object UsageFormat {
    fun credits(value: BigDecimal) = java.text.DecimalFormat("#,##0.00", java.text.DecimalFormatSymbols(Locale.US)).apply { roundingMode = RoundingMode.HALF_UP }.format(value)
    fun today(value: Long): String = when {
        value >= 1_000_000 -> String.format(Locale.US, "%.1fM", value / 1_000_000.0)
        value >= 1_000 -> String.format(Locale.US, "%.1fK", value / 1_000.0)
        else -> value.toString()
    }
    fun compact(value: Long, language: AppLanguage): String {
        val english = language == AppLanguage.ENGLISH
        val units = if (english) listOf(1_000_000_000L to "B", 1_000_000L to "M", 1_000L to "K")
            else listOf(100_000_000L to "亿", 10_000L to "万")
        val unit = units.firstOrNull { value >= it.first }
        return if (unit != null) String.format(Locale.US, "%.1f%s", value.toDouble() / unit.first, unit.second)
            else String.format(Locale.US, "%,d", value)
    }
    fun time(value: String?) = value?.replace('T', ' ')?.take(16) ?: "—"
}
internal data class UsageCredit(val label: String, val labelEn: String?, val remaining: BigDecimal, val expires: String?)
internal data class UsageBalance(val total: BigDecimal, val credits: List<UsageCredit>) {
    // Trial credits are granted separately from the zero-balance subscription.
    val availableCredits get() = credits.filter { it.remaining.signum() > 0 }
}
internal data class UsageStats(val todayTokens: Long, val todayCredits: BigDecimal)
internal data class UsageGroup(val sessionId: String, val turnId: String?, val sessionTitle: String?, val message: String?,
    val time: String?, val calls: Int, val credits: BigDecimal, val models: List<String>,
    val sessionSource: String? = null, val imPlatform: String? = null) {
    val id get() = "$sessionId:${turnId.orEmpty()}"
    fun title(language: AppLanguage) = sessionTitle?.takeIf { it.isNotBlank() } ?: usageText("session_fallback", language, sessionId.take(8))
    fun turnTitle(language: AppLanguage) = message?.takeIf { it.isNotBlank() } ?: usageText("model_call", language)
    fun sourceLabel(language: AppLanguage): String? = when (sessionSource) {
        "scheduled" -> usageText("source.scheduled", language)
        "im" -> if (imPlatform in setOf("weixin", "dingtalk", "feishu", "wecom", "qq", "nim", "netease-bee", "popo", "telegram", "discord", "email"))
            usageText("source.im_platform", language, usageText("platform.$imPlatform", language))
            else usageText("source.im", language)
        else -> null
    }
}
internal data class UsageCall(val id: String, val message: String?, val model: String?, val time: String?, val credits: BigDecimal, val input: Long, val output: Long)
internal data class UsagePage<T>(val total: Int, val page: Int, val size: Int, val items: List<T>) {
    val hasMore get() = page.toLong() * size < total
    fun isValidNextPage(previous: Int, hasNewItems: Boolean): Boolean =
        page == previous + 1 && size > 0 && total >= 0 &&
            (if(items.isEmpty()) !hasMore else hasNewItems)
}
internal data class UsageRecords(val snapshot: String, val sessions: UsagePage<UsageGroup>, val legacy: UsagePage<UsageCall>)
internal object UsageParser {
    private fun JSONObject.text(key: String): String? = if (isNull(key)) null else optString(key).takeIf(String::isNotBlank)
    private fun JSONObject.decimal(key: String) = BigDecimal(get(key).toString())
    private fun <T> JSONObject.array(key: String, parse: (JSONObject) -> T): List<T> {
        val values = getJSONArray(key)
        return (0 until values.length()).map { parse(values.getJSONObject(it)) }
    }
    fun balance(data: JSONObject) = UsageBalance(data.decimal("totalCreditsRemaining"), data.array("creditItems") {
        UsageCredit(it.getString("label"), it.text("labelEn"), it.decimal("creditsRemaining"), it.text("expiresAt"))
    })
    fun stats(data: JSONObject): UsageStats = data.getJSONObject("summary").let { UsageStats(it.getLong("todayTokensUsed"), it.decimal("todayCreditsUsed")) }
    fun days(data: JSONObject) = data.array("daily") { UsageDay(LocalDate.parse(it.getString("date")), it.getLong("totalTokens")) }
    private fun group(data: JSONObject): UsageGroup = with(data) {
        val models = optJSONArray("models")
        UsageGroup(getString("sessionId"), text("turnId"), text("sessionTitle"), text("userMessage"), text("lastRequestAt"),
            getInt("requestCount"), decimal("displayCreditsUsed"), (0 until (models?.length() ?: 0)).map { models!!.getString(it) },
            text("sessionSource"), text("imPlatform"))
    }
    private fun call(data: JSONObject): UsageCall = with(data) { UsageCall(get("id").toString(), text("userMessage"), text("model"), text("createdAt"), decimal("displayCreditsUsed"), optLong("inputTokens"), optLong("outputTokens")) }
    private fun <T> page(data: JSONObject, parse: (JSONObject) -> T) = with(data) {
        UsagePage(getInt("total"), getInt("page").also { require(it >= 1) }, getInt("pageSize").also { require(it >= 1) }, array("items", parse))
    }
    fun turns(data: JSONObject) = page(data, ::group)
    fun records(data: JSONObject) = UsageRecords(data.getString("snapshotId"), page(data.getJSONObject("sessions"), ::group), page(data.getJSONObject("legacy"), ::call))
}
