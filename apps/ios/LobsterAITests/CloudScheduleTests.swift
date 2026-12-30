import XCTest

final class CloudScheduleTests: XCTestCase {
    private let now = ScheduleClock.parse("2026-12-15T01:41:00.000Z")!
    private let shanghai = TimeZone(identifier: "Asia/Shanghai")!

    private func plan(status: String = "active", inFlight: Bool = false) throws -> CloudSchedule {
        let run = inFlight
            ? #"{"id":"occ","scheduleId":"sch","timeZone":"Asia/Shanghai","kind":"manual","createdAt":"2026-12-15T01:40:00Z","outcome":"accepted","taskId":"task","runId":"run","runStatus":"reconciling"}"#
            : "null"
        let json = """
        {"id":"sch","version":"12","title":"Report","status":"\(status)","nextFireAt":"2026-12-15T01:42:00Z",
         "rule":{"frequency":"daily","timeZone":"Asia/Shanghai","localTime":"09:42"},"inFlight":\(run)}
        """
        return try JSONDecoder().decode(CloudSchedule.self, from: Data(json.utf8))
    }

    private func agentTool(_ action: String = "review", name: String = "schedule_create",
                           extra: String = "") throws -> CloudTaskSnapshot.Item {
        let json = """
        {"runId":"run","toolCallId":"call","name":"\(name)","status":"succeeded","revision":"2",
         "schedule":{"action":"\(action)","operation":"create","title":"Test","prompt":"Summarize",
          "rule":{"frequency":"once","date":"2027-05-20","localTime":"10:23","timeZone":"Asia/Shanghai"},
          "nextFireAt":"2027-05-20T02:23:00Z","expiresAt":"2026-12-15T01:51:00Z"\(extra)}}
        """
        return try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(json.utf8))
    }

    func testScheduleReviewBindsToCallAndKeepsExactDate() throws {
        let tool = try agentTool()
        let ref = try XCTUnwrap(ScheduleCardReference(task: "task", item: tool))
        XCTAssertTrue(ref.matches(tool))
        XCTAssertTrue(ref.card.valid(at: now))
        XCTAssertFalse(ref.card.valid(at: now.addingTimeInterval(600)))
        XCTAssertEqual(ref.card.rule?.summary, "2027-05-20 10:23")
        var later = tool
        later.revision = "3"
        XCTAssertFalse(ref.matches(later))
        later.revision = "2"
        later.runId = "different"
        XCTAssertFalse(ref.matches(later))
    }

    func testChatAssentKeepsOnlyTheCurrentCreationCard() throws {
        let data = """
        {"snapshotId":"s","snapshotSeq":"2","task":{"id":"task","title":"Report","version":"1","canContinue":true},
         "run":{"taskId":"task","id":"run","status":"succeeded","version":"1"},
         "messages":{"snapshotId":"s","snapshotSeq":"2","items":[]},"tools":{"snapshotId":"s","snapshotSeq":"2","items":[]},
         "questions":{"snapshotId":"s","snapshotSeq":"2","items":[]},"artifacts":{"snapshotId":"s","snapshotSeq":"2","items":[]}}
        """
        var snapshot = try JSONDecoder().decode(CloudTaskSnapshot.self, from: Data(data.utf8))
        let tool = try agentTool()
        snapshot.tools.items = [tool]
        for text in ["确认。", "确认", " 确认创建！ ", "OK", "Yes."] {
            let card = try XCTUnwrap(ScheduleCardReference.creationReview(for: text, in: snapshot))
            XCTAssertTrue(card.matches(tool))
            XCTAssertTrue(card.card.valid(at: now))
            XCTAssertFalse(card.card.valid(at: now.addingTimeInterval(601)))
        }
        for text in ["不确认", "确认，改成明天", "yes, but later", "确认？", ""] {
            XCTAssertNil(ScheduleCardReference.creationReview(for: text, in: snapshot))
        }
        var old = tool
        old.runId = "previous"
        for items in [[old], [tool, tool], [try agentTool("cancelled")],
                      [try agentTool("created", extra: ",\"scheduleId\":\"plan\"")]] {
            snapshot.tools.items = items
            XCTAssertNil(ScheduleCardReference.creationReview(for: "确认", in: snapshot))
        }
        snapshot.tools.items = [tool]
        snapshot.run?.taskId = "another"
        XCTAssertNil(ScheduleCardReference.creationReview(for: "确认", in: snapshot))
    }

    func testOnlyMatchingToolReceiptsCanIndicateSuccessfulCreation() throws {
        XCTAssertNil(ScheduleCardReference(task: "task", item: try agentTool("created")))
        XCTAssertNil(ScheduleCardReference(task: "task", item: try agentTool(name: "schedule_run")))
        XCTAssertNil(ScheduleCardReference(task: "../other", item: try agentTool()))
        XCTAssertNil(ScheduleCardReference(task: "task", item: try agentTool("unknown_action")))
        XCTAssertNil(ScheduleCardReference(task: "task", item: try agentTool("clarify")))
        let success = try agentTool("created", extra: ",\"scheduleId\":\"plan\"")
        XCTAssertEqual(ScheduleCardReference(task: "task", item: success)?.card.scheduleId, "plan")
        let text = #"{"role":"assistant","text":"schedule_create created"}"#
        let item = try JSONDecoder().decode(CloudTaskSnapshot.Item.self, from: Data(text.utf8))
        XCTAssertNil(ScheduleCardReference(task: "task", item: item))
    }

    func testScheduleTagPreservesMultilineTextWhenAppLanguageChanges() {
        for locale in [AppLanguage.english, .simplifiedChinese] {
            let prefix = L10n.localizedValue(for: "cloud.schedule.agentTag.prefix", language: locale)
            XCTAssertEqual(ScheduleAgentDraft.untag(prefix + "A\nB"), "A\nB")
            XCTAssertNil(ScheduleAgentDraft.untag("Plain " + prefix + "A"))
        }
    }

    func testNewScheduleUsesDeviceZoneAndNormalizesGMTForServer() {
        let local = TimeZone.current.identifier
        XCTAssertEqual(ScheduleDraft(now: now).rule?.timeZone, local == "GMT" ? "UTC" : local)
        XCTAssertEqual(ScheduleDraft(now: now, zone: ScheduleDraft.gmt).rule?.timeZone, "UTC")
    }

    func testNextHourAndRelativeDateUseTheDraftsLocalDay() throws {
        let late = try XCTUnwrap(ScheduleClock.parse("2026-12-31T15:41:00Z"))
        var draft = ScheduleDraft(now: late, zone: shanghai)
        XCTAssertEqual(draft.localTime, "00:00")
        XCTAssertEqual(draft.date, "2027-01-01")
        draft.parse("今天 23:55，整理新闻", now: late)
        XCTAssertEqual(draft.rule?.date, "2026-12-31")
        // Shanghai is already in January while the UTC date is still December 31.
        draft.parse("明天 08:30，整理新闻", now: late.addingTimeInterval(3600))
        XCTAssertEqual(draft.rule?.date, "2027-01-02")
        XCTAssertEqual(draft.rule?.timeZone, "Asia/Shanghai")
    }

    func testEarliestOneTimeDateFollowsScheduleZoneInsteadOfDeviceTime() throws {
        let instant = try XCTUnwrap(ScheduleClock.parse("2026-12-31T16:05:00Z"))
        var draft = ScheduleDraft(now: instant, zone: shanghai)
        let wheel = ScheduleDraft.format("yyyy-MM-dd")
        XCTAssertEqual(wheel.string(from: try XCTUnwrap(draft.firstSelectableDate(now: instant))), "2027-01-01")
        draft.timeZone = "America/New_York"
        XCTAssertEqual(wheel.string(from: try XCTUnwrap(draft.firstSelectableDate(now: instant))), "2026-12-31")
    }

    func testCopyEditAndRecoveryKeepOriginalZoneAndWallTime() throws {
        let zone = TimeZone.current.identifier == "America/Los_Angeles" ? "Asia/Tokyo" : "America/Los_Angeles"
        func detail(_ status: String) throws -> CloudSchedule {
            let json = """
            {"id":"sch","version":"12","status":"\(status)","title":"Report","prompt":"Summarize news",
             "model":{"modelRef":"quick","version":"1","displayName":"Quick"},
             "rule":{"frequency":"daily","timeZone":"\(zone)","localTime":"08:30",
                     "startDate":"2026-12-01","endDate":"2026-12-31"}}
            """
            return try JSONDecoder().decode(CloudSchedule.self, from: Data(json.utf8))
        }

        let finished = try detail("finished")
        let copy = try XCTUnwrap(ScheduleDraft(detail: finished, now: now, copying: true))
        XCTAssertEqual(copy.rule, ScheduleRule(frequency: .daily, localTime: "08:30", timeZone: zone))

        let original = try detail("paused")
        var edit = try XCTUnwrap(ScheduleDraft(detail: original, now: now, copying: false))
        edit.title = "Updated report"
        var command = ScheduleCommand()
        command.title = edit.title
        command.prompt = edit.prompt
        command.rule = edit.rule
        let intent = ScheduleIntent(operation: .update, target: original, command: command)
        let encoded = try JSONEncoder().encode(XCTUnwrap(intent.body))
        let decoded = try JSONDecoder().decode(ScheduleCommand.self, from: encoded)
        XCTAssertEqual(decoded.rule, original.rule)
        let recovered = try XCTUnwrap(ScheduleDraft(recovering: decoded, now: now, mode: nil))
        XCTAssertEqual(recovered.rule, original.rule)
    }

    func testDialogExtractsOnlyExactTimePrefix() {
        let examples: [(String, ScheduleFrequency, String, String)] = [
            ("每周一至周五早上 8 点半，整理过去 24 小时的 AI 新闻", .weekly,"08:30","整理过去 24 小时的 AI 新闻"),
            ("每周五下午五点",.weekly,"17:00",""),
            ("明天 １０：００，生成清单，保留 https://example.org/２",.once,"10:00","生成清单，保留 https://example.org/２"),
            ("每月 31 日 09:00，生成月报提纲",.monthly,"09:00","生成月报提纲"),
            ("Every Monday at 09:00 summarize AI news",.weekly,"09:00","summarize AI news"),
            ("今天早上 8 点提醒我",.once,"08:00","提醒我")
        ]
        for (phrase, frequency, time, instruction) in examples {
            var draft = ScheduleDraft(now: now, zone: shanghai)
            XCTAssertEqual(draft.localTime, "10:00")
            draft.parse(phrase, now: now)
            XCTAssertEqual(draft.prompt, instruction, phrase)
            XCTAssertEqual(draft.rule?.localTime, time, phrase)
            XCTAssertEqual(draft.rule?.frequency, frequency, phrase)
            XCTAssertEqual(draft.original, phrase)
        }
    }

    func testUnsupportedOrAmbiguousTimeNeverUsesDefault() {
        for source in ["每天 8 点和 18 点各推送一次","每隔两小时查一次","工作日下班前帮我复盘","每天上午12点", "每年 9 月 1 日", "Every day at 10:00 PM"] {
            var draft = ScheduleDraft(now: now, zone: shanghai)
            draft.parse(source, now: now)
            XCTAssertNil(draft.rule, source)
            XCTAssertEqual(draft.prompt, source)
        }
    }

    func testChineseMinutesAreConsumedWithoutChangingTheInstruction() {
        let examples = [
            ("每天八点三十分整理新闻", "08:30", "整理新闻"),
            ("每天八点二十整理新闻", "08:20", "整理新闻"),
            ("每天八点零五分读新闻", "08:05", "读新闻"),
            ("每天八点三十分析行业新闻", "08:30", "分析行业新闻"),
            ("每天八点一次汇总", "08:00", "一次汇总"),
            ("每天中午十二点半，检查进度", "12:30", "检查进度"),
            ("每日晚上十一点59分，保留编号０１２３", "23:59", "保留编号０１２３"),
            ("每天 ００：００，整理🗞️\n保留第二行", "00:00", "整理🗞️\n保留第二行")
        ]
        for (source, time, body) in examples {
            var draft = ScheduleDraft(now: now, zone: shanghai)
            draft.parse(source, now: now)
            XCTAssertEqual(draft.rule?.localTime, time, source)
            XCTAssertEqual(draft.prompt, body, source)
            XCTAssertNil(draft.timeIssue, source)
        }
    }

    func testInvalidReplacementCannotReusePreviousTimeOrStripPartialPrefix() {
        for phrase in [
            "每天八点六十分整理新闻", "每天八点一刻整理新闻", "每天 08:30:15 看新闻",
            "每天 24:00 提醒", "明天 12:60 提醒", "每天 8 点左右提醒", "每周五至周一 08:00 汇总",
            "每月 0 号 09:00 汇总", "每月三十二日 09:00 汇总", "每天 8 点和晚上九点读报",
            "今天 10:00 或 11:00 提醒", "请分析每天 08:00 的数据", "每天八点十分钟复盘",
            "每天八点三十秒提醒", "每天 08:00 或 09: 30 读报"
        ] {
            var draft = ScheduleDraft(now: now, zone: shanghai)
            draft.parse("每周一 07:30 旧任务", now: now)
            XCTAssertNotNil(draft.rule)
            draft.parse(phrase, now: now)
            XCTAssertNil(draft.rule, phrase)
            XCTAssertNotNil(draft.timeIssue, phrase)
            XCTAssertEqual(draft.prompt, phrase)
        }
    }

    func testTomorrowUsesLocalCalendarAcrossShortAndLongDSTDays() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        // 23:30 before the spring change and 00:30 before the autumn change.
        // Adding 86,400 seconds would select the wrong local date in both cases.
        for (stamp, expected) in [("2026-03-08T04:30:00Z", "2026-03-08"), ("2026-11-01T04:30:00Z", "2026-11-02")] {
            let current = try XCTUnwrap(ScheduleClock.parse(stamp))
            var draft = ScheduleDraft(now: current, zone: zone)
            draft.parse("明天 08:30 汇总", now: current)
            XCTAssertEqual(draft.rule?.date, expected, stamp)
            XCTAssertEqual(draft.rule?.localTime, "08:30")
            XCTAssertEqual(draft.rule?.timeZone, zone.identifier)
        }
    }

    func testMissingCalendarFieldsNeverRestoreNewTaskDefaults() throws {
        for frequency in [ScheduleFrequency.once, .weekly, .monthly] {
            var command = ScheduleCommand()
            command.title = "Report"
            command.prompt = "Summarize"
            command.rule = ScheduleRule(frequency: frequency, localTime: "08:30", timeZone: "UTC")
            XCTAssertNil(ScheduleDraft(recovering: command, now: now, mode: nil))
            let data = """
            {"id":"sch","version":"1","status":"paused","title":"Report","prompt":"Summarize",
             "model":{"modelRef":"quick","version":"1","displayName":"Quick"},
             "rule":{"frequency":"\(frequency.rawValue)","localTime":"08:30","timeZone":"UTC"}}
            """
            let detail = try JSONDecoder().decode(CloudSchedule.self, from: Data(data.utf8))
            XCTAssertNil(ScheduleDraft(detail: detail, now: now, copying: false))
        }
    }

    func testPreviewCountMatchesTheRequestedFrequency() {
        let single = ScheduleRule(frequency: .once, localTime: "08:30", timeZone: "UTC", date: "2026-12-16")
        let daily = ScheduleRule(frequency: .daily, localTime: "08:30", timeZone: "UTC")
        let times = (16...19).map { "2026-12-\($0)T08:30:00Z" }
        for count in 0...4 {
            let preview = SchedulePreview(serverNow: ScheduleClock.utc(now), fireTimes: Array(times.prefix(count)), warnings: [])
            XCTAssertEqual(preview.isValid(for: single), count == 1)
            XCTAssertEqual(preview.isValid(for: daily), (1...3).contains(count))
        }
    }

    func testRuleRejectsMalformedClockAndImpossibleGregorianDatesBeforePreview() {
        var draft = ScheduleDraft(now: now, zone: shanghai)
        for time in ["24:00", "12:60", "8:5", "9:05", "07:3", "12-34", "１２:３０", "ab:cd", "9:300"] {
            draft.localTime = time
            XCTAssertNil(draft.rule, time)
        }
        draft.localTime = "00:00"
        draft.frequency = .once
        for date in ["", "2026-02-29", "2026-04-31", "2026-13-01", "2028-2-29", "2028-02-00"] {
            draft.date = date
            XCTAssertNil(draft.rule, date)
        }
        draft.date = "2028-02-29"
        XCTAssertEqual(draft.rule?.date, draft.date)
    }

    func testRecurringRangeMustHaveTwoValidOrderedInclusiveDates() {
        var draft = ScheduleDraft(now: now, zone: shanghai)
        draft.startDate = "2028-02-29"
        XCTAssertNil(draft.rule)
        draft.endDate = "2028-02-28"
        XCTAssertNil(draft.rule)
        draft.endDate = "2028-02-30"
        XCTAssertNil(draft.rule)
        draft.endDate = draft.startDate
        XCTAssertEqual(draft.rule?.startDate, "2028-02-29")
        XCTAssertEqual(draft.rule?.endDate, "2028-02-29")
        draft.startDate = nil
        XCTAssertNil(draft.rule)
        draft.endDate = nil
        XCTAssertNotNil(draft.rule)
    }

    func testFrequencySwitchEmitsOnlyFieldsForCurrentRule() {
        var draft = ScheduleDraft(now: now, zone: shanghai)
        draft.frequency = .weekly
        for day in [0, 8] {
            draft.weekdays = [1, day]
            XCTAssertNil(draft.rule)
        }
        draft.weekdays = Set([7, 1, 5, 1])
        XCTAssertEqual(draft.rule?.weekdays, [1, 5, 7])
        draft.frequency = .monthly
        for day in [0, 32] {
            draft.dayOfMonth = day
            XCTAssertNil(draft.rule)
        }
        draft.dayOfMonth = 31
        XCTAssertEqual(draft.rule, ScheduleRule(frequency: .monthly, localTime: "10:00", timeZone: "Asia/Shanghai", dayOfMonth: 31))
        draft.frequency = .daily
        XCTAssertEqual(draft.rule, ScheduleRule(frequency: .daily, localTime: "10:00", timeZone: "Asia/Shanghai"))
        draft.frequency = .unknown
        XCTAssertNil(draft.rule)
    }

    func testWeeklyISOAndSingleDatePayload() throws {
        var draft = ScheduleDraft(now: now, zone: shanghai)
        draft.startDate = "2026-12-16"
        draft.endDate = "2026-12-18"
        draft.parse("每周一到周五 09:00 读新闻", now: now)
        XCTAssertEqual(draft.rule?.weekdays, [1,2,3,4,5])
        draft.parse("Every Sunday at 15:00 read news", now: now)
        XCTAssertEqual(draft.rule?.weekdays, [7])
        draft.parse("明天 10:00，看看天气", now: now)
        XCTAssertEqual(draft.rule?.date, "2026-12-16")
        XCTAssertNil(draft.rule?.weekdays)
        XCTAssertNil(draft.rule?.startDate)
        draft.frequency = .weekly
        XCTAssertEqual(draft.rule?.endDate,"2026-12-18")
        draft.weekdays = []
        XCTAssertNil(draft.rule)
    }

    func testJournalIsPartitionedAndNeverStoresReauthorization() throws {
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: temp) }
        let owner = try ScheduleJournal(key: "personal", root: temp)
        let other = try ScheduleJournal(key: "business", root: temp)
        var command = ScheduleCommand()
        command.reauthorizationToken = "do-not-store"
        let intent = ScheduleIntent(operation: .resume, target: try plan(status: "paused"), command: command)
        try owner.save(intent)
        XCTAssertNil(try owner.load().first?.body)
        XCTAssertEqual(try owner.load().first?.scheduleId, "sch")
        XCTAssertTrue(try other.load().isEmpty)
        try owner.remove(intent)
        var creation = ScheduleCommand()
        creation.prompt = "private draft"
        let new = ScheduleIntent(operation: .create, target: nil, command: creation)
        try owner.save(new)
        XCTAssertEqual(try owner.load().first?.body?.prompt, creation.prompt)
        try owner.clearPrivateData(deleted: false)
        XCTAssertNil(try owner.load().first?.body)
        try owner.clearPrivateData(deleted: true)
        XCTAssertFalse(FileManager.default.fileExists(atPath: owner.directory.path))
    }

    func testRunReceiptRequiresCorrectOperationAndTarget() throws {
        let intent = ScheduleIntent(operation: .runNow, target: try plan(), command: ScheduleCommand())
        XCTAssertEqual(intent.path, "schedules/sch/run-now")
        XCTAssertEqual(intent.body?.expectedVersion, "12")
        let json = """
        {"resolution":"applied","receipt":{"commandId":"\(intent.id)","scheduleId":"sch","version":"13","status":"active","occurrenceId":"occ"}}
        """
        func matches(_ text: String) throws -> Bool {
            try JSONDecoder().decode(ScheduleResolution.self, from: Data(text.utf8)).matches(intent)
        }
        XCTAssertTrue(try matches(json))
        XCTAssertFalse(try matches(json.replacingOccurrences(of: "commandId", with: "requestId")))
        XCTAssertFalse(try matches(json.replacingOccurrences(of: "\"sch\"", with: "\"other\"")))
        XCTAssertFalse(try matches(json.replacingOccurrences(of: "applied", with: "closed")))
        XCTAssertTrue(try matches(#"{"resolution":"closed","receipt":null}"#))
        XCTAssertFalse(RemoteAPIError.decoding.definitiveScheduleRejection)
        XCTAssertFalse(RemoteAPIError.server(status: 503, code: 48010, message: "", details: nil).definitiveScheduleRejection)
    }

    func testCommandWireKeysAndRedactedChecksNeverReplayRunOrAuthorization() throws {
        let target = try plan()
        let cases: [(ScheduleOperation, String, String, Set<String>)] = [
            (.pause, "pause", "pause", []),
            (.delete, "delete", "delete", []),
            (.runNow, "run-now", "run_now", ["validUntil"]),
            (.resume, "resume", "resume", ["confirmedNextFireAt", "reviewAcknowledged", "reauthorizationToken"])
        ]
        for (operation, path, name, extra) in cases {
            var body = ScheduleCommand()
            if operation == .runNow { body.validUntil = ScheduleClock.utc(now.addingTimeInterval(120)) }
            if operation == .resume {
                body.confirmedNextFireAt = target.nextFireAt
                body.reviewAcknowledged = true
                body.reauthorizationToken = "fixture"
            }
            let intent = ScheduleIntent(operation: operation, target: target, command: body)
            XCTAssertEqual(intent.path, "schedules/sch/" + path)
            let data = try JSONEncoder().encode(XCTUnwrap(intent.body))
            let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            XCTAssertEqual(Set(payload.keys), extra.union(["commandId", "expectedVersion"]), name)
            XCTAssertEqual(payload["commandId"] as? String, intent.id)
            XCTAssertEqual(payload["expectedVersion"] as? String, target.version)
            if operation == .runNow {
                XCTAssertEqual(payload["validUntil"] as? String, "2026-12-15T01:43:00.000Z")
            }
            let redacted = intent.redacted
            XCTAssertEqual(redacted.id, intent.id)
            XCTAssertNil(redacted.body)
            let check = try JSONEncoder().encode(redacted.check)
            XCTAssertEqual(try JSONSerialization.jsonObject(with: check) as? [String: String],
                           ["operation": name, "scheduleId": target.id])
        }
    }

    func testRunReceiptWithoutUsableOccurrenceAndDeleteWithoutTombstoneAreNotSuccess() throws {
        let target = try plan()
        let run = ScheduleIntent(operation: .runNow, target: target, command: ScheduleCommand())
        let deletion = ScheduleIntent(operation: .delete, target: target, command: ScheduleCommand())
        func receipt(_ intent: ScheduleIntent, occurrence: String? = nil, resource: String? = nil) throws -> ScheduleReceipt {
            var fields = ["commandId": intent.id, "scheduleId": "sch", "version": "13", "status": "active"]
            fields["occurrenceId"] = occurrence
            fields["resourceState"] = resource
            return try JSONDecoder().decode(ScheduleReceipt.self, from: JSONEncoder().encode(fields))
        }
        for id in [nil, "", "../other"] {
            XCTAssertFalse(try receipt(run, occurrence: id).matches(run))
        }
        XCTAssertFalse(try receipt(deletion, resource: "active").matches(deletion))
        XCTAssertTrue(try receipt(deletion, resource: "deleted").matches(deletion))
    }

    func testCopyOfFinishedOneTimeTaskRequiresNewTimeAndFullPrompt() throws {
        let json = """
        {"id":"sch","version":"5","status":"finished","title":"Report",
         "promptPreview":"Truncated","prompt":"Complete instructions",
         "model":{"modelRef":"quick","version":"1","displayName":"Quick"},
         "rule":{"frequency":"once","timeZone":"Asia/Shanghai","localTime":"08:00","date":"2026-01-10"}}
        """
        let original = try JSONDecoder().decode(CloudSchedule.self, from: Data(json.utf8))
        var copy = try XCTUnwrap(ScheduleDraft(detail: original, now: now, copying: true))
        XCTAssertNil(copy.rule)
        XCTAssertEqual(copy.prompt, "Complete instructions")
        copy.localTime = "11:00"
        XCTAssertEqual(copy.rule?.date, "2026-12-15")
        XCTAssertEqual(copy.rule?.localTime, "11:00")
        let previewOnly = json.replacingOccurrences(of: #""prompt":"Complete instructions","#, with: "")
        let summary = try JSONDecoder().decode(CloudSchedule.self, from: Data(previewOnly.utf8))
        XCTAssertNil(ScheduleDraft(detail: summary, now: now, copying: true))
    }

    func testDueRefreshCoalescesAndBacksOffWithoutRunning() throws {
        let rows = [try plan(),try plan()]
        var policy = ScheduleRefreshPlan()
        XCTAssertEqual(policy.delay(for: rows, now: now, subscribed: true),60)
        XCTAssertEqual(policy.delay(for: rows, now: now.addingTimeInterval(60), subscribed: true),5)
        XCTAssertEqual(policy.delay(for: rows, now: now.addingTimeInterval(65), subscribed: true),10)
        XCTAssertEqual(policy.delay(for: rows, now: now.addingTimeInterval(75), subscribed: true),30)
        XCTAssertEqual(policy.delay(for: rows, now: now.addingTimeInterval(105), subscribed: true),60)
        let flight = try plan(status: "paused", inFlight: true)
        XCTAssertFalse(flight.canRun)
        XCTAssertEqual(policy.delay(for: [flight], now: now, subscribed: false),5)
        XCTAssertEqual(try plan(status:"new-status").status,.unknown)
        XCTAssertFalse(try plan(status:"new-status").canRun)
    }

    func testLatePagesCannotUndoTerminalOrResurrectResult() throws {
        func page(_ status: String, _ version: String, hidden: Bool = false) throws -> SchedulePage {
            let json = """
            {"items":[{"id":"occ","scheduleId":"sch","timeZone":"Asia/Shanghai","kind":"scheduled","createdAt":"2026-12-15T01:40:00Z","outcome":"accepted","taskId":"task","runId":"run","runVersion":"\(version)","runStatus":"\(status)","resultUnavailable":\(hidden),"resultPreview":"Answer"}]}
            """
            return try JSONDecoder().decode(SchedulePage.self,from: Data(json.utf8))
        }
        var state = SchedulePageState()
        state.accept(try page("succeeded","10"), more: false, holdTop: false)
        state.accept(try page("reconciling","9"), more: true, holdTop: false)
        XCTAssertEqual(state.items.count,1)
        XCTAssertEqual(state.items.first?.visibleText,"Answer")
        state.accept(try page("succeeded","11",hidden: true), more: false, holdTop: false)
        state.accept(try page("succeeded","10"), more: true, holdTop: false)
        XCTAssertNil(state.items.first?.visibleText)
        XCTAssertFalse(try XCTUnwrap(state.items.first).canOpen)
    }

    func testRefreshWhileReadingPreservesTailCursorAndSeparatesRunsOfOnePlan() throws {
        func occurrence(_ id: String, kind: String = "scheduled") throws -> ScheduleOccurrence {
            let json = """
            {"id":"\(id)","scheduleId":"sch","timeZone":"Asia/Shanghai","kind":"\(kind)",
             "createdAt":"2026-12-15T01:40:00Z","outcome":"accepted","taskId":"t_\(id)","runId":"r_\(id)"}
            """
            return try JSONDecoder().decode(ScheduleOccurrence.self, from: Data(json.utf8))
        }
        let manual = try occurrence("manual", kind: "manual")
        let recent = try occurrence("recent")
        let older = try occurrence("older")
        var page = SchedulePageState()
        page.accept(SchedulePage(items: [recent], nextCursor: "tail"), more: false, holdTop: false)
        page.accept(SchedulePage(items: [manual, recent], nextCursor: "new"), more: false, holdTop: true)
        XCTAssertEqual(page.items.map(\.id), ["recent"])
        XCTAssertEqual(page.buffered.map(\.id), ["manual"])
        XCTAssertEqual(page.cursor, "tail")
        page.accept(SchedulePage(items: [recent, older, older], nextCursor: "tail"), more: true, holdTop: true)
        XCTAssertEqual(page.items.map(\.id), ["recent", "older"])
        XCTAssertNil(page.cursor, "A repeated cursor must not trigger another request")
        XCTAssertEqual(page.buffered.map(\.id), ["manual"])
    }
}

extension CloudScheduleTests {
    @MainActor func testEmptyListLoadsOnEntryAndAfterForegroundWithoutWriting() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString, "accountMode": "personal"])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let client = RemoteAPIClient(baseURL: URL(string: "https://remote.test")!, session: RemoteURLProtocolStub.session())
        let cloud = CloudWorkspace(auth: auth, client: client)
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        var reads = 0
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            let data: String
            switch request.url?.path {
            case "/api/cloud/v1/capabilities":
                data = #"{"protocolVersions":[1],"environmentId":"test","features":{"mainAgent":true,"scheduledTasks":true},"admission":{"available":true},"schedulePolicy":{"version":1,"canActivate":true}}"#
            case "/api/cloud/v1/main-agent":
                data = #"{"catalogVersion":"v2","executionModes":[{"executionMode":"standard","defaultModelRef":"m","models":[{"modelRef":"m","version":"1","displayName":"Quick"}]}]}"#
            case "/api/cloud/v1/schedules":
                reads += 1
                data = #"{"serverNow":"2026-12-15T02:00:00.000Z","items":[]}"#
            default: throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ check: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.discovery == .ready }
        store.enter(cloud)
        until { store.loaded && !store.redacting }
        XCTAssertEqual(reads, 1)
        XCTAssertTrue(store.plans.isEmpty)
        XCTAssertTrue(store.allowsActivation)
        XCTAssertNil(store.activationMessage)

        // Opening the drawer pauses the page without redacting the cached list.
        store.suspend(privacy: false)
        XCTAssertFalse(store.allowsActivation)
        XCTAssertNil(store.activationMessage)
        store.enter(cloud)
        until { !store.loading && store.allowsActivation }
        XCTAssertEqual(reads, 2)
        XCTAssertNil(store.activationMessage)

        store.suspend(privacy: true)
        XCTAssertTrue(store.redacting)
        XCTAssertFalse(store.allowsActivation)
        store.enter(cloud)
        until { !store.redacting }
        XCTAssertEqual(reads, 3)
        XCTAssertTrue(store.canManage)
        XCTAssertTrue(store.allowsActivation)
    }

    @MainActor func testLostManualRunIsCheckedAfterRelaunchNeverResent() throws {
        let auth = RemoteAuthStub()
        let claims = try JSONEncoder().encode(["sub": UUID().uuidString, "accountMode":"personal"])
        auth.accessTokens = [.success("fixture." + claims.base64EncodedString() + ".fixture")]
        let cloud = CloudWorkspace(auth: auth, client: RemoteAPIClient(baseURL: URL(string: "https://remote.test")!,
                                                                      session: RemoteURLProtocolStub.session()))
        var sends = 0
        var checks = 0
        var commandID = ""
        let item = #"{"id":"sch","status":"paused","version":"4","title":"Example","rule":{"frequency":"daily","timeZone":"Asia/Shanghai","localTime":"12:00"}}"#
        let stamp = "2026-12-15T01:41:00.000Z"
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            if !path.hasSuffix("capabilities") {
                XCTAssertEqual(request.value(forHTTPHeaderField: "X-Cloud-Environment-Id"), "test")
                XCTAssertNil(request.value(forHTTPHeaderField: "X-Remote-Device-Credential"))
            }
            let data: String
            switch (request.httpMethod,path) {
            case ("GET","/api/cloud/v1/capabilities"):
                data = #"{"protocolVersions":[1],"environmentId":"test","features":{"mainAgent":true,"scheduledTasks":true},"admission":{"available":true},"schedulePolicy":{"version":1,"serverNow":"\#(stamp)","canActivate":true,"supportsResultFeed":true}}"#
            case ("GET","/api/cloud/v1/main-agent"):
                data = #"{"catalogVersion":"v2","executionModes":[{"executionMode":"standard","defaultModelRef":"m","models":[{"modelRef":"m","version":"1","displayName":"Quick","costMultiplier":1.25,"presetId":"balanced"}]}]}"#
            case ("GET","/api/cloud/v1/schedules"):
                data = #"{"serverNow":"\#(stamp)","items":[\#(item)]}"#
            case ("GET","/api/cloud/v1/schedule-occurrences"):
                data = #"{"items":[]}"#
            case ("GET","/api/cloud/v1/schedules/sch"):
                data = item
            case ("GET","/api/cloud/v1/schedules/sch/occurrences"):
                data = #"{"items":[{"id":"occ","scheduleId":"sch","kind":"manual","timeZone":"Asia/Shanghai","createdAt":"\#(stamp)","outcome":"accepted","runStatus":"queued","taskId":"task","runId":"run","runVersion":"1"}]}"#
            case ("POST","/api/cloud/v1/schedules/sch/run-now"):
                sends += 1
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String:String])
                commandID = try XCTUnwrap(body["commandId"])
                XCTAssertEqual(Set(body.keys), ["commandId","expectedVersion","validUntil"])
                XCTAssertEqual(body["expectedVersion"],"4")
                XCTAssertEqual(body["validUntil"],"2026-12-15T01:43:00.000Z")
                throw URLError(.networkConnectionLost)
            case ("POST","/api/cloud/v1/schedule-requests/" + commandID + "/resolve"):
                checks += 1
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String:String])
                XCTAssertEqual(body, ["operation":"run_now", "scheduleId":"sch"])
                if checks == 1 {
                    return .init(statusCode: 429, data: Data(#"{"code":48019,"data":{"reason":"RATE_LIMITED"}}"#.utf8))
                }
                data = #"{"resolution":"applied","receipt":{"commandId":"\#(commandID)","scheduleId":"sch","status":"paused","version":"5","occurrenceId":"occ","taskId":"task","runId":"run"}}"#
            default:
                XCTFail("Unexpected request")
                throw URLError(.badURL)
            }
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
        }
        func until(_ check: @escaping () -> Bool) {
            wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in check() }, object: nil)], timeout: 5)
        }
        cloud.configure(RemoteTestFixture.user)
        until { cloud.discovery == .ready }
        cloud.selectCloud(false)
        let first = CloudScheduleStore()
        first.enter(cloud)
        until { first.allowsActivation }
        XCTAssertFalse(cloud.isCloud)
        XCTAssertEqual(first.mode?.models.first?.costMultiplier,1.25)
        let schedule = try XCTUnwrap(first.plans.first)
        var body = ScheduleCommand()
        body.validUntil = ScheduleClock.utc(now.addingTimeInterval(120))
        let action = ScheduleIntent(operation: .runNow, target: schedule, command: body)
        first.send(action) { if case .success = $0 { XCTFail("Lost receipt must remain unconfirmed") } }
        first.send(action) { if case .success = $0 { XCTFail("Duplicate must not be sent") } }
        until { first.submitting.isEmpty && !first.pending.isEmpty }
        first.suspend(privacy: true)
        let restored = CloudScheduleStore()
        restored.enter(cloud)
        defer { restored.reset(); RemoteURLProtocolStub.reset() }
        until { restored.loaded }
        XCTAssertEqual(sends,1)
        XCTAssertEqual(checks,0)
        let pending = try XCTUnwrap(restored.pending.first)
        XCTAssertEqual(pending.id,action.id)
        restored.check(pending)
        until { restored.submitting.isEmpty }
        XCTAssertTrue(restored.locked("sch"))
        restored.check(pending)
        until { restored.pending.isEmpty && restored.history.loaded }
        XCTAssertEqual(restored.focusedOccurrence, "occ")
        XCTAssertEqual(restored.history.items.first?.runStatus, "queued")
        XCTAssertEqual(checks,2)
        XCTAssertEqual(sends,1)
        XCTAssertEqual(restored.receipt?.occurrenceId,"occ")
        XCTAssertFalse(cloud.isCloud)
    }

    func testBillingIdentityAndCatalogErrorsShareBusinessCode() throws {
        let json = #"{"reason":"INSUFFICIENT_CREDITS","error":{"code":"ENTERPRISE_POOL_EXCEEDED","message":"quota","businessCode":41606}}"#
        let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data(json.utf8))
        let billing = RemoteAPIError.server(status: 402, code: 48021, message: "", details: details)
        XCTAssertTrue(billing.definitiveScheduleRejection)
        XCTAssertEqual(billing.scheduleMessage,L10n.text("cloud.schedule.enterpriseCredits"))
        XCTAssertEqual(RemoteAPIError.server(status: 403, code: 48021, message: "", details: nil).scheduleMessage,
                       L10n.text("cloud.schedule.reauthorize"))
        XCTAssertEqual(RemoteAPIError.server(status: 409, code: 48021, message: "", details: nil).scheduleMessage,
                       L10n.text("cloud.schedule.catalogChanged"))
        XCTAssertFalse(billing.rejectedScheduleConfiguration)
        XCTAssertFalse(RemoteAPIError.server(status: 403, code: 48021, message: "", details: nil).rejectedScheduleConfiguration)
        for reason in ["CATALOG_CHANGED", "MODEL_UNAVAILABLE", "OWNER_UNAVAILABLE", "INSUFFICIENT_CREDITS"] {
            let data = try JSONEncoder().encode(["reason": reason])
            let detail = try JSONDecoder().decode(RemoteErrorDetails.self, from: data)
            let error = RemoteAPIError.server(status: 409, code: 48021, message: "", details: detail)
            XCTAssertEqual(error.rejectedScheduleConfiguration, ["CATALOG_CHANGED", "MODEL_UNAVAILABLE"].contains(reason))
        }
    }

    @MainActor func testRunNowConfigurationRejectionIsScopedToTheAffectedSchedule() throws {
        let details = try JSONDecoder().decode(RemoteErrorDetails.self, from: Data(#"{"reason":"MODEL_UNAVAILABLE"}"#.utf8))
        let rejection = RemoteAPIError.server(status: 409, code: 48021, message: "", details: details)
        let store = CloudScheduleStore()
        let target = try plan()
        let run = ScheduleIntent(operation: .runNow, target: target, command: ScheduleCommand())
        let message = L10n.text("cloud.schedule.runConfigurationUnavailable")

        store.showSubmissionFailure(rejection, for: run)
        XCTAssertEqual(store.notice, message)
        store.clearRunFailure(for: "other")
        XCTAssertEqual(store.notice, message)
        store.clearRunFailure(for: target.id)
        XCTAssertNil(store.notice)

        store.showSubmissionFailure(rejection, for: run)
        let update = ScheduleIntent(operation: .update, target: target, command: ScheduleCommand())
        store.showSubmissionFailure(rejection, for: update)
        store.clearRunFailure(for: target.id)
        XCTAssertEqual(store.notice, L10n.text("cloud.schedule.selectModel"))
        store.showSubmissionFailure(.server(status: 409, code: 48021, message: "", details: nil), for: run)
        XCTAssertEqual(store.notice, message)
    }

    func testBlockedScheduleAndRejectedOccurrenceExplainConfigurationFailure() throws {
        let json = """
        {"id":"occ","scheduleId":"sch","timeZone":"Asia/Shanghai","kind":"scheduled",
         "createdAt":"2026-12-15T01:40:00Z","outcome":"rejected","reason":"MODEL_UNAVAILABLE"}
        """
        let occurrence = try JSONDecoder().decode(ScheduleOccurrence.self, from: Data(json.utf8))
        let message = L10n.text("cloud.schedule.configurationUnavailable")
        XCTAssertEqual(ScheduleOccurrence.reasonMessage("MODEL_UNAVAILABLE"), message)
        XCTAssertEqual(occurrence.statusText(now: now), message)
        XCTAssertEqual(ScheduleDraft(now: now).validation(policy: nil, mode: nil), L10n.text("cloud.schedule.selectModel"))
    }

    func testTimedOutScheduleOffersProgressOnlyForAnOpenableConversation() throws {
        let json = """
        {"id":"occ","scheduleId":"sch","timeZone":"Asia/Shanghai","kind":"scheduled",
         "createdAt":"2026-12-15T01:40:00Z","outcome":"accepted","runStatus":"failed",
         "taskId":"task","runId":"run","runReason":"UPSTREAM_TIMEOUT"}
        """
        let run = try JSONDecoder().decode(ScheduleOccurrence.self, from: Data(json.utf8))
        XCTAssertEqual(run.statusText(now: now), L10n.text("cloud.schedule.modelTimeoutDetails"))
        let missing = json.replacingOccurrences(of: #""taskId":"task","#, with: "")
        let unavailable = try JSONDecoder().decode(ScheduleOccurrence.self, from: Data(missing.utf8))
        XCTAssertEqual(unavailable.statusText(now: now), L10n.text("cloud.schedule.modelTimeout"))
    }

    func testResolvedBillingCannotRegressOrCrossTask() {
        let cloud = CloudWorkspace()
        for (scope, status, amount) in [("task","settled","3.00"),("task","partial","1.00"),("other","settled","5.00")] {
            let usage = CloudTurnUsage(schemaVersion: 1, source: "cloud_ledger", billingScope: "personal", status: status, displayCreditsUsed: amount)
            cloud.recordTurnUsage(usage, for: "run", taskID: scope, runIsTerminal: true)
        }
        XCTAssertEqual(cloud.turnUsage(for: "run")?.displayCreditsUsed,"3.00")
    }
}

extension CloudScheduleTests {
    func testCreationWireFormatHasNoImplicitInputsOrBillingScope() throws {
        var draft = ScheduleDraft(now: now, zone: shanghai)
        draft.parse("每周一至周五早上 8 点半，整理新闻", now: now)
        draft.startDate = "2026-12-16"
        draft.endDate = "2026-12-18"
        var body = ScheduleCommand()
        body.rule = draft.rule
        body.title = draft.effectiveTitle
        body.prompt = draft.prompt
        body.confirmedNextFireAt = "2026-12-16T00:30:00.000Z"
        body.catalogVersion = "v2"
        body.model = .init(modelRef: "quick", version: "12")
        let intent = ScheduleIntent(operation: .create, target: nil, command: body)
        let data = try JSONEncoder().encode(intent.body)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String:Any])
        XCTAssertEqual(Set(payload.keys), ["requestId","title","prompt","rule","model","catalogVersion","confirmedNextFireAt"])
        XCTAssertEqual(payload["model"] as? [String:String], ["modelRef":"quick","version":"12"])
        XCTAssertEqual(intent.id, UUID(uuidString: intent.id)?.uuidString.lowercased())
        let rule = try XCTUnwrap(payload["rule"] as? [String:Any])
        XCTAssertEqual(Set(rule.keys), ["frequency","weekdays","localTime","timeZone","startDate","endDate"])
        XCTAssertEqual(rule["weekdays"] as? [Int], [1,2,3,4,5])
        let checkData = try JSONEncoder().encode(intent.check)
        XCTAssertEqual(try JSONSerialization.jsonObject(with:checkData) as? [String:String], ["operation":"create"])
        let recovered = try XCTUnwrap(ScheduleDraft(recovering: body, now: now, mode: nil))
        XCTAssertEqual(recovered.rule, draft.rule)
        XCTAssertNil(recovered.model)
    }

    func testDescriptionLimitsUseUTF8BytesAndUnicodeScalars() throws {
        let policy = try JSONDecoder().decode(CloudSchedulePolicy.self,
            from: Data(#"{"version":1,"canActivate":true,"maxTitleCodePoints":2,"maxPromptBytes":4}"#.utf8))
        let mode = try JSONDecoder().decode(CloudCatalog.Mode.self,
            from: Data(#"{"executionMode":"standard","models":[{"modelRef":"m","version":"v1","displayName":"M"}]}"#.utf8))
        var draft = ScheduleDraft(now: now, zone: shanghai, mode: mode)
        XCTAssertNil(draft.model, "A single choice is not an explicit default")
        draft.model = mode.models.first
        draft.title = "🌊🌊"
        draft.prompt = "🌊"
        XCTAssertNil(draft.validation(policy: policy, mode: mode))
        draft.prompt += "Z"
        XCTAssertNotNil(draft.validation(policy: policy, mode: mode))
        draft.prompt = "A"
        draft.title = "👩‍💻"
        XCTAssertNotNil(draft.validation(policy: policy, mode: mode))
    }

    func testRecoveryRefreshesTheSameModelButNeverSubstitutesTheDefault() throws {
        let json = """
        {"executionMode":"standard","defaultModelRef":"m","models":[{"modelRef":"m","version":"2","displayName":"M"}]}
        """
        let mode = try JSONDecoder().decode(CloudCatalog.Mode.self, from: Data(json.utf8))
        let fresh = ScheduleDraft(now: now, zone: shanghai, mode: mode)
        XCTAssertEqual(fresh.model?.version, "2")
        var command = ScheduleCommand()
        command.title = "Report"
        command.prompt = "Summarize news"
        command.rule = fresh.rule
        command.model = .init(modelRef: "m", version: "1")
        let restored = try XCTUnwrap(ScheduleDraft(recovering: command, now: now, mode: mode))
        XCTAssertEqual(restored.model, fresh.model)
        XCTAssertNil(restored.validation(policy: nil, mode: mode))
        command.model = .init(modelRef: "retired", version: "2")
        let missing = try XCTUnwrap(ScheduleDraft(recovering: command, now: now, mode: mode))
        XCTAssertNil(missing.model)
        XCTAssertEqual(missing.validation(policy: nil, mode: mode), L10n.text("cloud.schedule.selectModel"))
    }

    func testEditingAndCopyingUseCurrentPresetAcrossPriceChanges() throws {
        let json = """
        {"id":"sch","version":"12","title":"Report","prompt":"Summarize news","status":"paused",
         "model":{"modelRef":"quick","version":"1","displayName":"Quick","presetId":"balanced","costMultiplier":0.05},
         "rule":{"frequency":"daily","localTime":"10:00","timeZone":"Asia/Shanghai"}}
        """
        let detail = try JSONDecoder().decode(CloudSchedule.self, from: Data(json.utf8))
        let catalog = """
        {"executionMode":"standard","defaultModelRef":"other","models":[
          {"modelRef":"other","version":"1","displayName":"Other"},
          {"modelRef":"quick","version":"2","displayName":"Quick","presetId":"balanced","costMultiplier":0.10000000000000001}]}
        """
        let mode = try JSONDecoder().decode(CloudCatalog.Mode.self, from: Data(catalog.utf8))
        let saved = try XCTUnwrap(detail.model)
        XCTAssertNil(saved.matchingSelection(in: mode.models), "Interactive turns still require the exact version")
        XCTAssertEqual(saved.scheduleLabel(in: mode), "Quick · 0.1×")
        XCTAssertEqual(saved.scheduleLabel(in: nil), "Quick")
        for copying in [false, true] {
            let draft = try XCTUnwrap(ScheduleDraft(detail: detail, now: now, copying: copying))
            XCTAssertNil(draft.validation(policy: nil, mode: mode))
            XCTAssertEqual(mode.scheduleModel(for: draft.model?.modelRef), mode.models.last)
        }
    }

    func testScheduleLabelPreservesPresetPricingPrecision() throws {
        for rate in ["0.05", "0.1234"] {
            let json = """
            {"executionMode":"standard","models":[
              {"modelRef":"quick","version":"1","displayName":"Quick","costMultiplier":\(rate)}]}
            """
            let mode = try JSONDecoder().decode(CloudCatalog.Mode.self, from: Data(json.utf8))
            XCTAssertEqual(mode.models.first?.scheduleLabel(in: mode), "Quick · \(rate)×")
        }
    }

    func testChatRecognizesOnlyExplicitSchedulingRequests() {
        for text in ["每天早上8点给我整理一下AI新闻", "帮我创建一个定时任务，每周五下午5点推荐周末活动",
                     "以后每天早上9点都按照这个格式给我生成一份", "每天帮我整理一下AI新闻", "工作日提醒我看周报",
                     "明天 10:00，生成旅行打包清单", "每月 1 日 09:00，列出复盘提纲", "明天提醒我带伞", "Remind me tomorrow at 8 to call",
                     "Every Friday at 17:00 suggest weekend activities", "Please create a scheduled task: summarize AI news"] {
            XCTAssertTrue(ScheduleChatInput.matches(text), text)
        }
        for text in ["今天帮我整理一下AI新闻", "每天早上8点我会起床", "每天生成报告很费时间",
                     "每天早上8点给我整理新闻可以吗", "如何设置定时任务", "帮我分析每天8点的数据", "创建定时任务时有哪些限制",
                     "不要每天8点提醒我", "每天8点别再提醒我", "暂停每天8点的任务", "改为每周五17:00",
                     "“每天8点给我整理新闻”", "每天8点给我整理新闻这句话怎么翻译",
                     "Can you explain scheduled tasks?", "Every day at 09:00 I write reports", "Do not schedule a report"] {
            XCTAssertFalse(ScheduleChatInput.matches(text), text)
        }
    }

    func testChatCommandParsesWithoutRewritingInstructionsOrDefaultingTime() {
        let base = ScheduleDraft(now: now, zone: shanghai)
        let source = "请帮我创建一个定时任务，工作日早上８点半，整理过去 24 小时的新闻🗞️\n保留编号０１２３"
        let parsed = ScheduleChatInput.parse(source, now: now, base: base)
        XCTAssertEqual(parsed.original, source)
        XCTAssertEqual(parsed.prompt, "整理过去 24 小时的新闻🗞️\n保留编号０１２３")
        XCTAssertEqual(parsed.rule?.weekdays, [1, 2, 3, 4, 5])
        XCTAssertEqual(parsed.localTime, "08:30")
        XCTAssertEqual(parsed.timeZone, base.timeZone)
        for text in ["每天 3 条新闻", "每天帮我整理新闻", "工作日下班前复盘", "每隔两小时提醒我",
                     "每天8点汇总新闻，周末除外", "每天9点推送日报，节假日跳过", "Every day at 08:00 report news except Sundays",
                     "每天 8 点和 18 点给我整理新闻", "法定工作日早上八点给我天气", "每天8点不要提醒我"] {
            let rejected = ScheduleChatInput.parse(text, now: now, base: parsed)
            XCTAssertNil(rejected.rule, text)
            XCTAssertNotNil(rejected.timeIssue, text)
            XCTAssertEqual(rejected.prompt, text)
        }
    }

    func testMonthlyExamplesPreserveTheInstructionAndRejectInvalidDays() {
        let base = ScheduleDraft(now: now, zone: shanghai)
        for (sentence, prompt) in [
            ("每月 1 日 09:00，汇总上月国内航天发射动态", "汇总上月国内航天发射动态"),
            ("Every month on day 1 at 09:00 summarize space launches in China from the previous month",
             "summarize space launches in China from the previous month")
        ] {
            XCTAssertTrue(ScheduleChatInput.matches(sentence))
            let draft = ScheduleChatInput.parse(sentence, now: now, base: base)
            XCTAssertEqual(draft.rule?.frequency, .monthly)
            XCTAssertEqual(draft.rule?.dayOfMonth, 1)
            XCTAssertEqual(draft.rule?.localTime, "09:00")
            XCTAssertEqual(draft.prompt, prompt)
        }
        for day in ["0", "32", "113"] {
            let sentence = "Every month on day \(day) at 09:00 summarize space launches"
            XCTAssertNil(ScheduleChatInput.parse(sentence, now: now, base: base).rule)
        }
    }

    func testChatTimeReplyOnlyFillsMissingTime() throws {
        let base = ScheduleDraft(now: now, zone: shanghai)
        for time in ["08:00", "早上八点", "8点吧"] {
            let completed = try XCTUnwrap(ScheduleChatInput.addingTime(time, to: "每天帮我整理一下AI新闻"))
            let draft = ScheduleChatInput.parse(completed, now: now, base: base)
            XCTAssertEqual(draft.prompt, "帮我整理一下AI新闻")
            XCTAssertEqual(draft.rule?.localTime, "08:00")
            XCTAssertEqual(draft.rule?.frequency, .daily)
        }
        let request = try XCTUnwrap(ScheduleChatInput.addingTime("17:00", to: "Every Friday check the weather"))
        XCTAssertEqual(ScheduleChatInput.parse(request, now: now, base: base).rule?.weekdays, [5])
        for text in ["每天8点提醒我", "每天 08:30 给我新闻", "工作日下班前帮我复盘", "每周提醒我", "明天", "整理一下新闻"] {
            XCTAssertNil(ScheduleChatInput.addingTime("09:00", to: text), text)
        }
        for time in ["09:00 或 10:00", "25:00", "8点以后", "8点发给他", "改为每周五 09:00"] {
            XCTAssertNil(ScheduleChatInput.addingTime(time, to: "每天整理新闻"), time)
        }
    }

    func testChatChangingTimePreservesExistingFieldsAndRequiresACompleteReply() throws {
        var base = ScheduleDraft(now: now, zone: shanghai)
        base.title = "日报"
        base.prompt = "汇总昨天的AI新闻"
        base.startDate = "2026-12-01"
        base.endDate = "2026-12-31"
        let daily = try XCTUnwrap(ScheduleChatInput.changingTime("改成工作日早上9点吧", draft: base, now: now))
        XCTAssertEqual(daily.rule?.weekdays, [1, 2, 3, 4, 5])
        XCTAssertEqual(daily.localTime, "09:00")
        let friday = try XCTUnwrap(ScheduleChatInput.changingTime("改为每周五17:00", draft: daily, now: now))
        XCTAssertEqual(friday.rule?.weekdays, [5])
        XCTAssertEqual(friday.localTime, "17:00")
        let morning = try XCTUnwrap(ScheduleChatInput.changingTime("改成9点", draft: friday, now: now))
        XCTAssertEqual(morning.rule?.weekdays, [5])
        XCTAssertEqual(morning.localTime, "09:00")
        let edited = try XCTUnwrap(ScheduleChatInput.changingTime("Change it to 08:30", draft: morning, now: now))
        XCTAssertEqual(edited.rule?.weekdays, [5])
        XCTAssertEqual(edited.localTime, "08:30")
        XCTAssertEqual(edited.title, base.title)
        XCTAssertEqual(edited.prompt, base.prompt)
        XCTAssertEqual(edited.timeZone, base.timeZone)
        XCTAssertEqual(edited.startDate, base.startDate)
        XCTAssertEqual(edited.endDate, base.endDate)
        for text in ["9点", "改成每天9点并且发给他", "改成明天10点", "改成周末", "改为9点或10点", "不要改为8点"] {
            XCTAssertNil(ScheduleChatInput.changingTime(text, draft: base, now: now), text)
        }
    }

    func testChatContextAndSensitiveActionsNeedReview() {
        for text in ["以后每天早上9点都按照这个格式给我生成一份", "每周五17点沿用上面的模板", "Every day at 09:00 do the same"] {
            XCTAssertTrue(ScheduleChatInput.refersToContext(text), text)
            XCTAssertTrue(ScheduleChatInput.requiresConfirmation(text), text)
        }
        for text in ["每周五下午5点发给客户", "把结果发到项目群", "每天汇总后发邮件给我", "删除文件", "向好友转账", "每天8点给客户发送天气",
                     "每天8点帮我发消息给客户", "每天9点发一封信给供应商",
                     "如果明天下雨就通知我", "Every day at 08:00 email my team"] {
            XCTAssertTrue(ScheduleChatInput.requiresConfirmation(text), text)
        }
        for text in ["每天早上8点给我整理一下AI新闻", "工作日早上九点整理周报", "Every Monday at 09:00 summarize AI news"] {
            XCTAssertFalse(ScheduleChatInput.refersToContext(text), text)
            XCTAssertFalse(ScheduleChatInput.requiresConfirmation(text), text)
        }
    }
}
