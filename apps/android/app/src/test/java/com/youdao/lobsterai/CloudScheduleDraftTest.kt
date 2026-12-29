package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class CloudScheduleDraftTest {
    private val now = Instant.parse("2026-12-15T01:41:00Z")
    private val shanghai = ZoneId.of("Asia/Shanghai")
    private val mode = JSONObject("""{"defaultModelRef":"quick","models":[
        {"modelRef":"quick","version":"7","displayName":"Fast","costMultiplier":1.20000000000001}
    ]}""")
    private val base = ScheduleDraft.new(now, mode, shanghai)

    @Test fun calendarDefaultsRespectLocalMidnightAndDST() {
        assertEquals("10:00", base.localTime)
        val late = Instant.parse("2026-12-31T15:43:00Z")
        val draft = ScheduleDraft.new(late, zone = shanghai)
        assertEquals("00:00", draft.localTime)
        assertEquals("2027-01-01", draft.date)
        assertEquals("2026-12-31", ScheduleChatInput.parse("今天 23:55，读新闻", late, draft).rule?.date)
        val ny = ZoneId.of("America/New_York")
        for ((time, expected) in listOf("2026-03-08T04:30:00Z" to "2026-03-08", "2026-11-01T04:30:00Z" to "2026-11-02")) {
            val instant = Instant.parse(time)
            val next = ScheduleChatInput.parse("明天 08:30 汇总", instant, ScheduleDraft.new(instant, zone = ny))
            assertEquals(expected, next.rule?.date)
            assertEquals(ny.id, next.rule?.timeZone)
        }
    }

    @Test fun parserExtractsExactPrefixAndNeverNormalizesInstructions() {
        val phrase = "请帮我创建一个定时任务，工作日早上８点半，整理过去 24 小时的新闻🗞️\n保留编号０１２３"
        val parsed = ScheduleChatInput.parse(phrase, now, base)
        assertEquals(phrase, parsed.original)
        assertEquals("整理过去 24 小时的新闻🗞️\n保留编号０１２３", parsed.prompt)
        assertEquals(ScheduleRule(ScheduleFrequency.WEEKLY, "08:30", shanghai.id, (1..5).toList()), parsed.rule)
        for ((input, time, prompt) in listOf(
            Triple("每天八点三十分整理新闻", "08:30", "整理新闻"),
            Triple("每天八点三十分析行业新闻", "08:30", "分析行业新闻"),
            Triple("每天八点零五分读新闻", "08:05", "读新闻"),
            Triple("每天八点一次汇总", "08:00", "一次汇总"),
            Triple("每天中午十二点半，检查进度", "12:30", "检查进度"),
            Triple("每日晚上十一点59分，保留编号０１２３", "23:59", "保留编号０１２３"),
            Triple("每周五下午五点", "17:00", ""),
            Triple("Every Monday at 09:00 summarize AI news", "09:00", "summarize AI news")
        )) {
            val draft = ScheduleChatInput.parse(input, now, base)
            assertEquals(input, time, draft.rule?.localTime)
            assertEquals(input, prompt, draft.prompt)
        }
        assertEquals(31, ScheduleChatInput.parse("每月三十一日09:00 月报", now, base).rule?.dayOfMonth)
        assertEquals(listOf(7), ScheduleChatInput.parse("Every Sunday at 11:00 plan meals", now, base).rule?.weekdays)
    }

    @Test fun suggestedRequestsGiveCompleteInstructionsAndExactTimes() {
        val expected = listOf(
            ScheduleRule(ScheduleFrequency.DAILY, "08:30", shanghai.id),
            ScheduleRule(ScheduleFrequency.WEEKLY, "17:00", shanghai.id, weekdays = listOf(5)),
            ScheduleRule(ScheduleFrequency.MONTHLY, "09:00", shanghai.id, dayOfMonth = 1)
        )
        val previous = AppLanguage.resolve(listOf(L10n.languageTag))
        try {
            for (language in AppLanguage.entries) {
                L10n.configure(language)
                val examples = scheduleExamples
                assertEquals(expected.size, examples.size)
                examples.forEachIndexed { index, example ->
                    val draft = ScheduleChatInput.parse(example, now, base)
                    assertEquals(example, expected[index], draft.rule)
                    assertTrue(example, draft.prompt.isNotBlank())
                    assertFalse(example, ScheduleChatInput.needsReview(example))
                }
            }
        } finally {
            L10n.configure(previous)
        }
    }

    @Test fun invalidOrAmbiguousReplacementCannotReuseTime() {
        for (phrase in listOf("每天 3 条新闻", "每天上午12点", "每天八点六十分整理新闻", "每天八点一刻整理新闻",
            "每天 08:30:15 看新闻", "每天 24:00 提醒", "明天 12:60 提醒", "每天 8 点左右提醒",
            "每周五至周一 08:00 汇总", "每月 0 号 09:00 汇总", "每月三十二日 09:00 汇总", "每天 8 点和晚上九点读报",
            "今天 10:00 或 11:00 提醒", "请分析每天 08:00 的数据", "每天八点十分钟复盘", "每天八点三十秒提醒",
            "每天 08:00 或 09: 30 读报", "每天8点汇总新闻，周末除外", "法定工作日早上八点给我天气", "每天8点不要提醒我",
            "Every day at 08:00 report news except Sundays", "Every day at 10:00 PM", "每隔两小时查一次")) {
            val draft = ScheduleChatInput.parse(phrase, now, base)
            assertNull(phrase, draft.rule)
            assertNotNull(phrase, draft.timeIssue)
            assertEquals(phrase, draft.prompt)
        }
    }

    @Test fun timeReplyAndEditsRequireWholeResponsesAndKeepThePlan() {
        val missing = "每天帮我整理新闻"
        for (time in listOf("08:00", "早上八点", "8点吧")) {
            val parsed = ScheduleChatInput.parse(ScheduleChatInput.addingTime(time, missing)!!, now, base)
            assertEquals("08:00", parsed.rule?.localTime)
            assertEquals("帮我整理新闻", parsed.prompt)
        }
        for (reply in listOf("09:00 或 10:00", "25:00", "8点以后", "8点发给他", "改为每周五 09:00")) {
            assertNull(reply, ScheduleChatInput.addingTime(reply, missing))
        }
        val original = base.copy(title = "日报", prompt = "读新闻", startDate = "2026-12-01", endDate = "2026-12-31")
        val friday = ScheduleChatInput.changingTime("改为每周五17:00", original, now)!!
        val changed = ScheduleChatInput.changingTime("Change it to 08:30", friday, now)
        assertEquals(original.copy(frequency = ScheduleFrequency.WEEKLY, weekdays = setOf(5), localTime = "08:30"), changed)
        for (reply in listOf("9点", "改成每天9点并且发给他", "改成明天10点", "改成周末", "改为9点或10点", "不要改为8点")) {
            assertNull(reply, ScheduleChatInput.changingTime(reply, original, now))
        }
    }

    @Test fun validationRejectsBadCalendarValuesAndResetsOnlyCopiedDates() {
        for (time in listOf("24:00", "9:00", "03:60", "00:00:00")) assertNull(base.copy(localTime = time).rule)
        for (date in listOf("2026-02-29", "2026-13-12", "2026-02-31")) assertNull(base.copy(frequency = ScheduleFrequency.ONCE, date = date).rule)
        val range = base.copy(startDate = "2028-02-29")
        assertNull(range.rule)
        assertNull(range.copy(endDate = "2028-02-28").rule)
        assertEquals(range.startDate, range.copy(endDate = range.startDate).rule?.startDate)
        val single = ScheduleRule(ScheduleFrequency.ONCE, "08:30", "America/New_York", date = "2026-01-01")
        val plan = CloudSchedule("sch", "News", "1", ScheduleStatus.FINISHED, single, promptPreview = "short")
        assertNull(ScheduleDraft.fromDetail(plan, now, copying = true))
        val full = plan.copy(prompt = "full prompt", model = cloudObject("modelRef" to "quick", "version" to "3"))
        val copy = ScheduleDraft.fromDetail(full, now, copying = true)!!
        assertNull(copy.rule)
        assertEquals(full.prompt, copy.prompt)
        assertEquals("America/New_York", copy.timeZone)
        assertNotEquals(single.date, copy.date)
        assertEquals(single, ScheduleDraft.fromDetail(full, now)?.rule)
        assertNull(ScheduleDraft.restore(single.copy(date = null), now))
        assertNull(ScheduleDraft.restore(single.copy(frequency = ScheduleFrequency.WEEKLY, date = null), now))
    }

    @Test fun commandsUseLiveModelVersionAndOnlyAllowedFields() {
        val draft = base.copy(prompt = "🌊", title = "🌊🌊")
        val limits = CloudSchedulePolicy(maxTitleCodePoints = 2, maxPromptBytes = 4)
        assertNull(draft.validation(limits, mode))
        assertNotNull(draft.copy(title = "👩‍💻").validation(limits, mode))
        assertNotNull(draft.copy(prompt = "🌊x").validation(limits, mode))
        assertEquals("🌊".repeat(20), draft.copy(prompt = "🌊".repeat(30)).suggestedTitle)
        assertNull(ScheduleDraft.new(now, JSONObject(mode.toString()).apply { remove("defaultModelRef") }).modelRef)
        assertEquals("Fast · 1.2×", draft.selected(mode)?.scheduleModelLabel())
        val command = draft.command("2026-12-15T02:00:00Z", mode, "catalog7")!!
        assertEquals(setOf("title", "prompt", "model", "catalogVersion", "rule", "confirmedNextFireAt"), command.keys().asSequence().toSet())
        assertEquals("7", command.getJSONObject("model").getString("version"))
        assertEquals(draft, ScheduleDraft.recover(command, now))
        assertNull(draft.copy(modelRef = "retired").command("2026-12-15T02:00:00Z", mode, "catalog7"))
    }

    @Test fun interpreterProposalCannotReplaceIdentityModelOrCalendar() {
        val response = cloudObject("action" to "create", "prompt" to "report", "title" to "Summary", "rule" to base.rule!!.toJson(),
            "model" to cloudObject("modelRef" to "other"), "scheduleId" to "other")
        val candidate = interpretedDraft(response, "please summarize", base, now)!!
        assertEquals("quick", candidate.modelRef)
        assertFalse(candidate.command("2026-12-15T02:00:00Z", mode, "v")!!.has("scheduleId"))
        for (rule in listOf(base.rule!!.toJson().put("timeZone", "UTC"), base.rule!!.toJson().put("dayOfMonth", "3"),
            base.rule!!.toJson().put("frequency", "once"), base.rule!!.toJson().put("frequency", "weekly"),
            base.rule!!.toJson().put("localTime", "100:00"), base.rule!!.toJson().put("frequency", "unknown"))) {
            assertNull(interpretedDraft(response.put("rule", rule), "source", base, now))
        }
        assertNull(interpretedDraft(response.put("rule", base.rule!!.toJson()).put("title", 123), "source", base, now))
    }
}
