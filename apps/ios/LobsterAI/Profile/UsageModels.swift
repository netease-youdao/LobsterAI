import Foundation

struct UsageBalance: Decodable {
    let totalCreditsRemaining: Decimal
    let creditItems: [Credit]

    // A trial can have a zero-balance subscription alongside its spendable campaign credits.
    var availableCreditItems: [Credit] {
        creditItems.filter { $0.creditsRemaining > 0 }
    }

    struct Credit: Decodable {
        let type: String
        let label: String
        let labelEn: String?
        let creditsRemaining: Decimal
        let expiresAt: String?
    }
}
struct UsageStats: Decodable {
    let summary: Summary
    struct Summary: Decodable {
        let totalCalls: Int64
        let todayCreditsUsed: Decimal
        let todayTokensUsed: Int64
    }
}
struct TokenActivity: Decodable {
    let daily: [Day]
    struct Day: Decodable, Identifiable, Equatable {
        let date: String
        let totalTokens: Int64
        var id: String { date }
    }
    // Calculate from the displayed window: the legacy server summary can include an extra day.
    func window(ending end: Date) -> [Day] {
        let calendar = UsageDates.calendar
        let start = calendar.date(byAdding: .day, value: -364, to: end)!
        let values = Dictionary(daily.map { ($0.date, max(0, $0.totalTokens)) }, uniquingKeysWith: { _, last in last })
        return (0..<365).map { offset in
            let key = UsageDates.key(calendar.date(byAdding: .day, value: offset, to: start)!)
            return Day(date: key, totalTokens: values[key] ?? 0)
        }
    }
}
enum ActivityMode: String, CaseIterable, Identifiable {
    case daily, weekly, cumulative
    var id: String { rawValue }
    var title: String {
        switch self {
        case .daily: return L10n.text("usage.mode.daily")
        case .weekly: return L10n.text("usage.mode.weekly")
        case .cumulative: return L10n.text("usage.mode.cumulative")
        }
    }
}
struct ActivityMetrics {
    let total: Int64
    let peak: Int64
    let current: Int
    let longest: Int
    init(days: [TokenActivity.Day]) {
        total = days.reduce(0) { $0 + $1.totalTokens }
        peak = days.map(\.totalTokens).max() ?? 0
        current = days.reversed().prefix { $0.totalTokens > 0 }.count
        var streak = 0, best = 0
        for day in days { streak = day.totalTokens > 0 ? streak + 1 : 0; best = max(best, streak) }
        longest = best
    }
}
struct ActivityCell: Identifiable {
    let day: TokenActivity.Day
    let value: Int64
    let colorValue: Int64
    let column: Int
    let row: Int
    var id: String { day.date }
    var weekStartDate: Date? {
        guard let date = UsageDates.parse(day.date) else { return nil }
        return UsageDates.calendar.date(byAdding: .day, value: -row, to: date)
    }
    func consumptionText(mode: ActivityMode) -> String {
        guard mode == .weekly, let monday = weekStartDate else {
            return L10n.text("usage.activity_consumption", day.date, UsageFormat.compact(value))
        }
        let parts = UsageDates.calendar.dateComponents([.year, .month, .day], from: monday)
        let label = L10n.language == .english ? UsageDates.key(monday)
            : "\(parts.year!)年\(parts.month!)月\(parts.day!)日"
        return L10n.text("usage.activity_week_consumption", label, UsageFormat.compact(value))
    }
    static func make(days: [TokenActivity.Day], mode: ActivityMode) -> [ActivityCell] {
        guard let first = days.first, let date = UsageDates.parse(first.date) else { return [] }
        let offset = (UsageDates.calendar.component(.weekday, from: date) + 5) % 7
        var running: Int64 = 0
        var weeks: [Int: Int64] = [:]
        for (index, day) in days.enumerated() { weeks[(offset + index) / 7, default: 0] += day.totalTokens }
        return days.enumerated().map { index, day in
            running += day.totalTokens
            let column = (offset + index) / 7
            let value = mode == .cumulative ? running : mode == .weekly ? weeks[column, default: 0] : day.totalTokens
            // Weekly totals determine intensity only on days with actual usage.
            let colorValue = mode == .weekly && day.totalTokens == 0 ? 0 : value
            return ActivityCell(day: day, value: value, colorValue: colorValue, column: column, row: (offset + index) % 7)
        }
    }
}
struct UsagePage<Item: Decodable>: Decodable {
    let total: Int
    let page: Int
    let pageSize: Int
    let items: [Item]
    var hasMore: Bool { page > 0 && pageSize > 0 && total > 0 && page <= (total - 1) / pageSize }
}
extension UsagePage where Item: Identifiable {
    func isValidNextPage(after previous: Int, existingIDs: Set<Item.ID>) -> Bool {
        guard page == previous + 1, pageSize > 0, total >= 0 else { return false }
        // A repeated/empty nonterminal page must not drive an automatic request loop.
        return items.isEmpty ? !hasMore : items.contains { !existingIDs.contains($0.id) }
    }
}
struct UsageGroup: Decodable, Identifiable {
    let sessionId: String
    let sessionTitle: String?
    let sessionSource: String?
    let imPlatform: String?
    let turnId: String?
    let userMessage: String?
    let lastRequestAt: String?
    let requestCount: Int
    let turnCount: Int
    let displayCreditsUsed: Decimal
    let models: [String]?
    var id: String { sessionId + ":" + (turnId ?? "") }
    var sourceLabel: String? {
        switch sessionSource {
        case "scheduled": return L10n.text("usage.source.scheduled")
        case "im":
            let platform: String
            switch imPlatform {
            case "weixin": platform = L10n.text("usage.platform.weixin")
            case "dingtalk": platform = L10n.text("usage.platform.dingtalk")
            case "feishu": platform = L10n.text("usage.platform.feishu")
            case "wecom": platform = L10n.text("usage.platform.wecom")
            case "qq": platform = L10n.text("usage.platform.qq")
            case "nim": platform = L10n.text("usage.platform.nim")
            case "netease-bee": platform = L10n.text("usage.platform.netease-bee")
            case "popo": platform = L10n.text("usage.platform.popo")
            case "telegram": platform = L10n.text("usage.platform.telegram")
            case "discord": platform = L10n.text("usage.platform.discord")
            case "email": platform = L10n.text("usage.platform.email")
            default:
                return L10n.text("usage.source.im")
            }
            return L10n.text("usage.source.im_platform", platform)
        default: return nil
        }
    }
    var title: String {
        if let sessionTitle, !sessionTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return sessionTitle
        }
        return L10n.text("usage.session_fallback", String(sessionId.prefix(8)))
    }
    var turnTitle: String {
        guard let userMessage, !userMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return L10n.text("usage.model_call")
        }
        return userMessage
    }
}
struct UsageCall: Decodable, Identifiable {
    let id: Int64
    let userMessage: String?
    let model: String?
    let inputTokens: Int64?
    let outputTokens: Int64?
    let displayCreditsUsed: Decimal
    let createdAt: String?
}
struct UsageConversations: Decodable {
    let snapshotId: String
    let startDate: String
    let endDate: String
    let sessions: UsagePage<UsageGroup>
    let legacy: UsagePage<UsageCall>
}
struct UsageTurn: Decodable { let calls: UsagePage<UsageCall> }

enum UsageDates {
    static let calendar: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        c.firstWeekday = 2
        return c
    }()
    private static let formatterLock = NSLock()
    private static let sharedFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = calendar
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = calendar.timeZone
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()
    static func formatter() -> DateFormatter {
        let f = DateFormatter(); f.calendar = calendar; f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = calendar.timeZone; f.dateFormat = "yyyy-MM-dd"; return f
    }
    static func key(_ date: Date) -> String {
        formatterLock.lock()
        defer { formatterLock.unlock() }
        return sharedFormatter.string(from: date)
    }
    static func parse(_ text: String) -> Date? {
        formatterLock.lock()
        defer { formatterLock.unlock() }
        return sharedFormatter.date(from: text)
    }
    static func recentQuery(now: Date) -> [URLQueryItem] {
        [URLQueryItem(name: "startDate", value: key(calendar.date(byAdding: .day, value: -6, to: now)!)),
         URLQueryItem(name: "endDate", value: key(now))]
    }
}
enum UsageFormat {
    private static let lock = NSLock()
    private static var creditsFormatters: [String: NumberFormatter] = [:]
    private static var tokensFormatters: [String: NumberFormatter] = [:]

    static func credits(_ value: Decimal) -> String {
        let locale = L10n.locale
        lock.lock()
        defer { lock.unlock() }
        let formatter: NumberFormatter
        if let cached = creditsFormatters[locale.identifier] {
            formatter = cached
        } else {
            let f = NumberFormatter()
            f.locale = locale
            f.numberStyle = .decimal
            f.minimumFractionDigits = 2
            f.maximumFractionDigits = 2
            creditsFormatters[locale.identifier] = f
            formatter = f
        }
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "—"
    }
    static func tokens(_ value: Int64) -> String {
        let locale = L10n.locale
        lock.lock()
        defer { lock.unlock() }
        let formatter: NumberFormatter
        if let cached = tokensFormatters[locale.identifier] {
            formatter = cached
        } else {
            let f = NumberFormatter()
            f.locale = locale
            f.numberStyle = .decimal
            f.maximumFractionDigits = 0
            tokensFormatters[locale.identifier] = f
            formatter = f
        }
        return formatter.string(from: NSNumber(value: value)) ?? "—"
    }
    // The portal's daily metric uses K/M in both languages; activity totals retain localized units.
    static func todayTokens(_ value: Int64) -> String {
        if value >= 1_000_000 { return String(format: "%.1fM", Double(value) / 1_000_000) }
        if value >= 1_000 { return String(format: "%.1fK", Double(value) / 1_000) }
        return String(value)
    }
    static func compact(_ value: Int64) -> String {
        if L10n.language != .english {
            if value >= 100_000_000 { return String(format: "%.1f", Double(value) / 100_000_000) + L10n.text("usage.hundred_million") }
            if value >= 10_000 { return String(format: "%.1f", Double(value) / 10_000) + L10n.text("usage.ten_thousand") }
            return tokens(value)
        }
        if value >= 1_000_000_000 { return String(format: "%.1fB", Double(value) / 1_000_000_000) }
        if value >= 1_000_000 { return String(format: "%.1fM", Double(value) / 1_000_000) }
        if value >= 1_000 { return String(format: "%.1fK", Double(value) / 1_000) }
        return tokens(value)
    }
    static func time(_ text: String?) -> String { text.map { String($0.replacingOccurrences(of: "T", with: " ").prefix(16)) } ?? "—" }
}
