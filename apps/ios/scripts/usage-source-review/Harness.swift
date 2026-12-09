import SwiftUI
import os.log

// Fixtures replace authentication and transport only. Card, rows, pagination, theme and models use production source.
enum AppLog { static let renderer = OSLog.disabled }
enum RemoteAPIError: Error { case invalidResponse }
enum ProfileLoadErrorPresentation { static func localizedMessage(for error: Error) -> String { "Fixture error" } }
struct Toast { init(text: String, duration: Double) {} ; func show() {} }
final class UsageService {
    func get<T: Decodable>(_ path: String, query: [URLQueryItem]) async throws -> T {
        precondition(path == "/api/user/usage-conversations/turns")
        let object: [String: Any] = ["total": 1, "page": 1, "pageSize": 20, "items": [[
            "sessionId": "scheduled", "turnId": "turn-1", "userMessage": "整理今天的重要行业资讯，并总结主要变化",
            "requestCount": 3, "turnCount": 1, "displayCreditsUsed": 12.34,
            "models": ["快速"], "lastRequestAt": "2026-10-28T09:00:00"
        ]]]
        return try JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: object))
    }
}
@MainActor final class FixtureModel: ObservableObject {
    let service = UsageService()
    let generation = 1
    let query: [URLQueryItem] = []
    let loading = false, paging = false
    let pagingLegacy: Bool? = nil
    let retrying: Set<String> = [], loginRequired: Set<String> = []
    @Published var errors: [String: String] = [:]
    let conversations: UsageConversations?
    var sessions: [UsageGroup] { conversations!.sessions.items }
    var legacy: [UsageCall] { [] }
    init() {
        func item(_ id: String, _ title: String, _ source: String? = nil, _ platform: String? = nil, _ credits: Double = 12.34) -> [String: Any] {
            var value: [String: Any] = ["sessionId": id, "sessionTitle": title, "lastRequestAt": "2026-10-28T09:00:00",
                "requestCount": 3, "turnCount": 1, "displayCreditsUsed": credits]
            value["sessionSource"] = source; value["imPlatform"] = platform
            return value
        }
        let items = [item("scheduled", "每日行业资讯", "scheduled"),
                     item("feishu", "汇总本周项目进展与后续计划", "im", "feishu", 1234.56),
                     item("wecom", "整理客户沟通记录", "im", "wecom"),
                     item("normal", "分析产品体验", nil, nil, 0.25)]
        let payload: [String: Any] = ["snapshotId": "fixture:4", "startDate": "2026-10-22", "endDate": "2026-10-28",
            "sessions": ["total": 4, "page": 1, "pageSize": 10, "items": items],
            "legacy": ["total": 0, "page": 1, "pageSize": 20, "items": []]]
        conversations = try! JSONDecoder().decode(UsageConversations.self, from: JSONSerialization.data(withJSONObject: payload))
    }
    func more(legacy: Bool) async { assertionFailure("All fixture rows are already loaded") }
}
struct UsageFixtureScreen: View {
    @StateObject private var model = FixtureModel()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var hideTitles = false
    @State private var expandedSessionID: String?
    @State private var expandedLegacy = false
    @State private var showRecordsInfo = false
    var body: some View {
        GeometryReader { viewport in
            ScrollView {
                VStack(spacing: 16) { recordsCard }
                    .padding(20)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .frame(maxWidth: .infinity)
            }
            .coordinateSpace(name: "usage-scroll")
            .environment(\.usageViewportHeight, viewport.size.height)
        }
        .background(LobsterTheme.Colors.surface)
        .lobsterAlert(isPresented: $showRecordsInfo) {
            LobsterAlert(title: Text(L10n.text("usage.recent")),
                message: Text(L10n.text("usage.records_web_hint")),
                dismissButton: .cancel(Text(L10n.text("usage.done"))))
        }
    }
    private func issue(_ section: String) -> some View { EmptyView() }
    private func performLogin() async throws { assertionFailure("Fixture must not request authentication") }
    // PRODUCTION_RECORDS_CARD
}
@main struct UsageReview: App {
    init() { L10n.configure(language: .simplifiedChinese) }
    var body: some Scene {
        WindowGroup {
            UsageFixtureScreen()
                .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
                .frame(width: ProcessInfo.processInfo.arguments.contains("--wide") ? 740 : 375)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(LobsterTheme.Colors.surface)
                .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
        }
    }
}
