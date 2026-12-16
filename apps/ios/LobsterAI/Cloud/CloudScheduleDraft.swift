import Foundation

extension CloudCatalog.Mode {
    /// A schedule follows the selected model or preset across catalog revisions.
    func scheduleModel(for ref: String?) -> CloudCatalog.Model? {
        models.first { $0.modelRef == ref }
    }
}

extension CloudCatalog.Model {
    func scheduleLabel(in mode: CloudCatalog.Mode?) -> String {
        guard let current = mode?.scheduleModel(for: modelRef) else { return displayName }
        guard let multiplier = current.costMultiplier else { return current.displayName }
        // Preset weights yield up to four decimal places. JSON round trips can add trailing digits.
        let rate = multiplier.formatted(.number.locale(L10n.locale).precision(.fractionLength(0...4)))
        return current.displayName + " · " + rate + "×"
    }
}

/// Keep calendar values as wall-clock strings. DatePicker uses GMT as an editing
/// coordinate system so changing zone (or a DST gap) cannot silently move them.
struct ScheduleDraft: Equatable {
    var title = ""
    var prompt = ""
    var model: CloudCatalog.Model?
    var frequency = ScheduleFrequency.daily
    var weekdays = Set(1...5)
    var dayOfMonth = 1
    var localTime: String
    var timeZone: String
    var date: String
    var startDate: String?
    var endDate: String?
    var original: String?
    var timeIssue: String?

    static let gmt = TimeZone(secondsFromGMT: 0)!
    static func format(_ pattern: String, zone: TimeZone = gmt) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = zone
        formatter.dateFormat = pattern
        return formatter
    }

    init(now: Date, zone: TimeZone = .current, mode: CloudCatalog.Mode? = nil) {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let next = calendar.dateInterval(of: .hour, for: now)?.end ?? now
        localTime = Self.format("HH:mm", zone: zone).string(from: next)
        timeZone = zone.identifier == "GMT" ? "UTC" : zone.identifier
        date = Self.format("yyyy-MM-dd", zone: zone).string(from: next)
        model = mode?.scheduleModel(for: mode?.defaultModelRef)
    }
    private init?(rule: ScheduleRule, now: Date, copying: Bool) {
        // Never substitute the new-task defaults for missing saved calendar fields.
        guard rule.frequency != .unknown, rule.frequency != .weekly || rule.weekdays != nil,
              rule.frequency != .monthly || rule.dayOfMonth != nil,
              rule.frequency != .once || copying || rule.date != nil else { return nil }
        self.init(now: now, zone: TimeZone(identifier: rule.timeZone) ?? .current)
        timeZone = rule.timeZone
        frequency = rule.frequency
        localTime = rule.localTime
        if let days = rule.weekdays { weekdays = Set(days) }
        if let day = rule.dayOfMonth { dayOfMonth = day }
        if !copying {
            date = rule.date ?? date
            startDate = rule.startDate
            endDate = rule.endDate
        } else if frequency == .once {
            localTime = ""
            timeIssue = L10n.text("cloud.schedule.chooseTime")
        }
    }

    init?(detail: CloudSchedule, now: Date, copying: Bool) {
        guard let text = detail.prompt, let model = detail.model else { return nil }
        self.init(rule: detail.rule, now: now, copying: copying)
        title = detail.title
        prompt = text
        self.model = model
    }

    init?(recovering body: ScheduleCommand, now: Date, mode: CloudCatalog.Mode?) {
        guard let rule = body.rule, let prompt = body.prompt, let title = body.title else { return nil }
        self.init(rule: rule, now: now, copying: false)
        self.title = title
        self.prompt = prompt
        model = mode?.scheduleModel(for: body.model?.modelRef)
    }

    var suggestedTitle: String {
        String(prompt.trimmingCharacters(in: .whitespacesAndNewlines).prefix(while: { !$0.isNewline }).prefix(20))
    }
    var effectiveTitle: String { (title.isEmpty ? suggestedTitle : title).trimmingCharacters(in: .whitespacesAndNewlines) }

    enum Field { case name, prompt, model }

    func validation(policy: CloudSchedulePolicy?, mode: CloudCatalog.Mode?) -> String? {
        validationIssue(policy: policy, mode: mode)?.message
    }

    func validationIssue(policy: CloudSchedulePolicy?, mode: CloudCatalog.Mode?) -> (field: Field, message: String)? {
        if effectiveTitle.unicodeScalars.count > (policy?.maxTitleCodePoints ?? 60) || (!title.isEmpty && effectiveTitle.isEmpty) {
            return (.name, L10n.text("cloud.schedule.titleLimit", policy?.maxTitleCodePoints ?? 60))
        }
        if prompt.utf8.count > (policy?.maxPromptBytes ?? 16384) {
            return (.prompt, L10n.text("cloud.schedule.promptLimit", policy?.maxPromptBytes ?? 16384))
        }
        guard mode?.scheduleModel(for: model?.modelRef) != nil else {
            return (.model, L10n.text("cloud.schedule.selectModel"))
        }
        guard !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return (.prompt, L10n.text("cloud.schedule.enterPrompt"))
        }
        return nil
    }

    /// The date wheel uses GMT coordinates, even when the schedule is across the date line.
    func firstSelectableDate(now: Date) -> Date? {
        guard let zone = TimeZone(identifier: timeZone) else { return nil }
        let today = Self.format("yyyy-MM-dd", zone: zone).string(from: now)
        return Self.format("yyyy-MM-dd").date(from: today)
    }
    private static func validDate(_ value: String) -> Bool {
        guard value.utf8.count == 10, value.range(of: #"^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$"#, options: .regularExpression) != nil else { return false }
        let formatter = format("yyyy-MM-dd")
        guard let date = formatter.date(from: value) else { return false }
        return formatter.string(from: date) == value
    }

    var rule: ScheduleRule? {
        guard localTime.utf8.count == 5,
              localTime.range(of: #"^([01][0-9]|2[0-3]):[0-5][0-9]$"#, options: .regularExpression) != nil,
              !timeZone.isEmpty, frequency != .unknown else { return nil }
        var value = ScheduleRule(frequency: frequency, localTime: localTime, timeZone: timeZone)
        switch frequency {
        case .weekly:
            guard !weekdays.isEmpty, weekdays.allSatisfy((1...7).contains) else { return nil }
            value.weekdays = weekdays.sorted()
        case .monthly:
            guard (1...31).contains(dayOfMonth) else { return nil }
            value.dayOfMonth = dayOfMonth
        case .once:
            guard Self.validDate(date) else { return nil }
            value.date = date
        default: break
        }
        if frequency != .once && (startDate != nil || endDate != nil) {
            guard let startDate, let endDate, Self.validDate(startDate), Self.validDate(endDate),
                  startDate <= endDate else { return nil }
            value.startDate = startDate
            value.endDate = endDate
        }
        return value
    }

    private static func integer(_ text: String) -> Int? {
        if let number = Int(text) { return number }
        let digits = Array("零一二三四五六七八九")
        let parts = text.replacingOccurrences(of: "两", with: "二").components(separatedBy: "十")
        func digit(_ part: String) -> Int? {
            guard part.count == 1, let first = part.first else { return nil }
            return digits.firstIndex(of: first)
        }
        if parts.count == 1 { return digit(parts[0]) }
        guard parts.count == 2, let tens = parts[0].isEmpty ? 1 : digit(parts[0]),
              let units = parts[1].isEmpty ? 0 : digit(parts[1]) else { return nil }
        return tens * 10 + units
    }

    mutating func parse(_ input: String, now: Date) {
        let source = input.trimmingCharacters(in: .whitespacesAndNewlines)
        original = source
        prompt = source
        timeIssue = L10n.text("cloud.schedule.chooseTime")
        localTime = ""
        // Width normalization is restricted to one-to-one substitutions in the
        // prefix. Never normalize or reconstruct the actual instruction.
        let normalized = String(source.map { ch -> Character in
            guard let value = ch.asciiValue else {
                if let code = ch.unicodeScalars.first?.value, (0xFF10...0xFF1A).contains(code),
                   ch.unicodeScalars.count == 1, let scalar = UnicodeScalar(code - 0xFEE0) { return Character(scalar) }
                return ch
            }
            return Character(UnicodeScalar(value))
        })
        let days = ["monday","tuesday","wednesday","thursday","friday","saturday","sunday"]
        let zh = "一二三四五六日天"
        let number = #"[0-9一二两三四五六七八九十零]{1,3}"#
        let period = #"每天|每日|今天|明天|后天|每周[一二三四五六日天](?:\s*[至到\-]\s*(?:周)?[一二三四五六日天])?|每月\s*"# + number + #"\s*[日号]|today|tomorrow|every\s+(?:day|weekday|"# + days.joined(separator: "|") + ")"
        if normalized.range(of: #"^(每隔|每[0-9一两二三四五六七八九十]+(小时|分钟)|every\s+\d+\s+(hours?|minutes?))"#, options: [.regularExpression,.caseInsensitive]) != nil {
            timeIssue = L10n.text("cloud.schedule.intervalUnsupported")
            return
        }
        // A bare single numeral can be part of the instruction (e.g. 八点一次).
        // Require 分 for it, but accept common forms such as 八点二十 and 八点半.
        let minutePart = #"半|(?:[0-9]{1,2}|[零一二两三四五六七八九十]{1,3})分(?!析|享|类|发|配|组|解)|[一二两三四五六七八九]?十[一二三四五六七八九]?"#
        let pattern = "^(" + period + #")\s*(?:at\s+)?(早上|上午|清晨|下午|中午|晚上)?\s*("# + number + #")\s*(?::\s*([0-9]{2})|[点时](?:\s*("# + minutePart + #"))?)"#
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: normalized, range: NSRange(normalized.startIndex..., in: normalized)) else { return }
        func group(_ index: Int) -> String {
            Range(match.range(at: index), in: normalized).map { String(normalized[$0]).lowercased() } ?? ""
        }
        let remaining = (source as NSString).substring(from: match.range.location + match.range.length)
        let normalizedRemainder = (normalized as NSString).substring(from: match.range.length)
        if normalizedRemainder.range(of: number + #"\s*(:\s*[0-9]{2}|[点时])"#, options: .regularExpression) != nil {
            timeIssue = L10n.text("cloud.schedule.multipleTimes")
            return
        }
        guard normalizedRemainder.range(of: #"^\s*(?:[0-9]|[:：]|am\b|pm\b|一刻|三刻|过|左右|之前|以后|前|后|秒|钟|分钟|[零一二两三四五六七八九十]+[分秒])"#, options: [.regularExpression,.caseInsensitive]) == nil,
              var hour = Self.integer(group(3)), hour < 24 else { return }
        var minutes = group(4).isEmpty ? group(5).replacingOccurrences(of: "分", with: "") : group(4)
        if minutes.count == 2, minutes.first == "零" { minutes.removeFirst() }
        guard let minute = minutes == "半" ? 30 : Self.integer(minutes.isEmpty ? "0" : minutes), minute < 60 else { return }
        switch group(2) {
        case "": break
        case "下午","晚上":
            guard (1...11).contains(hour) else { return }
            hour += 12
        case "中午": guard hour == 12 else { return }
        default: guard (1...11).contains(hour) else { return }
        }
        let prefix = group(1).filter { !$0.isWhitespace }
        if ["每天","每日","everyday"].contains(prefix) {
            frequency = .daily
        } else if ["今天","明天","后天","today","tomorrow"].contains(prefix) {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
            let offset = ["明天","tomorrow"].contains(prefix) ? 1 : (prefix == "后天" ? 2 : 0)
            guard let next = calendar.date(byAdding: .day, value: offset, to: now) else { return }
            date = Self.format("yyyy-MM-dd", zone: calendar.timeZone).string(from: next)
            frequency = .once
        } else if prefix.hasPrefix("每月") {
            guard let day = Self.integer(String(prefix.dropFirst(2).dropLast())), (1...31).contains(day) else { return }
            frequency = .monthly
            dayOfMonth = day
        } else {
            var selection: Set<Int> = []
            if prefix.hasPrefix("每周") {
                let values = prefix.compactMap { Array(zh).firstIndex(of: $0).map { min(7, $0 + 1) } }
                guard let first = values.first, let last = values.last, last >= first else { return }
                selection = Set(first...last)
            } else if prefix == "everyweekday" { selection = Set(1...5) }
            else if let day = days.firstIndex(of: String(prefix.dropFirst(5))) { selection = [day + 1] }
            guard !selection.isEmpty else { return }
            frequency = .weekly
            weekdays = selection
        }
        localTime = String(format: "%02d:%02d", hour, minute)
        timeIssue = nil
        prompt = String(remaining.drop(while: { $0.isWhitespace || "，,、:：".contains($0) }))
    }
}
