import AVFoundation
import Photos
import SwiftUI
import os.log

struct LoginUser { let id: String }
struct FixtureLogin { var currentUser: LoginUser? = LoginUser(id: "fixture-owner") }
enum RemoteAuthService { static func ownerKey(for user: LoginUser) -> String { user.id } }
enum AppConfiguration {
    enum Environment: String { case test, production }
    static let environment = Environment.test
    static let requestRevision = "fixture-environment"
    static let apiBaseURL = URL(string: "https://fixture.invalid")!
    static let environmentWillChange = Notification.Name("fixture.willChange")
    static let environmentDidChange = Notification.Name("fixture.didChange")
}
enum AppLog {
    static let renderer = OSLog(subsystem: "local.review.privacy", category: "renderer")
    static let network = OSLog(subsystem: "local.review.privacy", category: "network")
}
enum DiagnosticLog { static func record(_ message: String) {} }

final class FixtureStats: ObservableObject {
    static let shared = FixtureStats()
    @Published var events = 0
    @Published var identityReads = 0
    @Published var lastUser = "none"
    @Published var lastOutcome = "none"
}
final class FixtureHTTP: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let isEvent = url.host == "rlogs.youdao.com"
        let params = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        DispatchQueue.main.async {
            if isEvent {
                FixtureStats.shared.events += 1
                FixtureStats.shared.lastUser = params.first { $0.name == "user_id" }?.value ?? "none"
                FixtureStats.shared.lastOutcome = params.first { $0.name == "outcome" }?.value ?? "none"
            } else { FixtureStats.shared.identityReads += 1 }
        }
        // A stalled analytics response must never hold the UI/business callback.
        if isEvent && CommandLine.arguments.contains("stall-events") { return }
        let yid = request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture-other" ? "fixture-other-yid" : "fixture-yid"
        let body = url.path == "/api/user/profile"
            ? "{\"code\":0,\"data\":{\"yid\":\"\(yid)\",\"accountMode\":\"personal\"}}"
            : #"{"code":0,"data":{"subscriptionStatus":"active"}}"#
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: isEvent ? 204 : 200,
                                                           httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        if !isEvent { client?.urlProtocol(self, didLoad: Data(body.utf8)) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

struct PrivacyFixture: View {
    @AppStorage(RLogPreferences.usageEnabledKey) private var usageAnalyticsEnabled = true
    @AppStorage(RLogPreferences.privacyConsentKey) private var privacyConsent = true
    @ObservedObject private var stats = FixtureStats.shared
    @State private var loginClient = FixtureLogin()
    @State private var pendingAction: AnalyticsUserAction?
    @State private var probeMS = "pending"
    @State private var probeMaxMS = "pending"
    @State private var probeCallbacks = 0
    private let horizontalInset: CGFloat = 16
    private func openSystemSettings() {}
    var body: some View {
        VStack(spacing: 0) {
            Text(L10n.text("profile.privacy.title")).lobsterFont(.navigationTitle).frame(height: 56)
            privacyContent
            if CommandLine.arguments.contains("runtime") {
                Text(String(stats.events)).accessibilityIdentifier("fixture.events")
                Text(String(stats.identityReads)).accessibilityIdentifier("fixture.identity_reads")
                Text(stats.lastUser).accessibilityIdentifier("fixture.last_user")
                Text(String(privacyConsent)).accessibilityIdentifier("fixture.privacy_consent")
                if CommandLine.arguments.contains("performance") {
                    Text(probeMS).accessibilityIdentifier("fixture.probe_ms")
                    Text(probeMaxMS).accessibilityIdentifier("fixture.probe_max_ms")
                    Text(String(probeCallbacks)).accessibilityIdentifier("fixture.probe_callbacks")
                    Button("Burst Actions") {
                        let start = ProcessInfo.processInfo.systemUptime
                        var maximum: TimeInterval = 0
                        for _ in 0..<1_000 {
                            let tick = ProcessInfo.processInfo.systemUptime
                            let action = AppAnalytics.beginUserAction(.search, [.operation: "query", .page: "search"])
                            action.finish(outcome: "success", fields: [.resultCount: "1"])
                            maximum = max(maximum, ProcessInfo.processInfo.systemUptime - tick)
                            probeCallbacks += 1 // Stands for the independent business continuation.
                        }
                        probeMS = String(format: "%.3f", (ProcessInfo.processInfo.systemUptime - start) * 1_000)
                        probeMaxMS = String(format: "%.3f", maximum * 1_000)
                    }
                }
                if CommandLine.arguments.contains("page-actions") {
                    Text(stats.lastOutcome).accessibilityIdentifier("fixture.last_outcome")
                    HStack {
                        Button("Begin Save") {
                            pendingAction = AppAnalytics.beginUserAction(.agentSettings, [.operation: "save", .section: "collaboration"])
                        }
                        Button("End Save") { pendingAction?.finish(outcome: "applied") }
                        Button("Late End") { pendingAction?.finish(outcome: "failed", reason: "timeout") }
                    }
                    Button("New Actions") {
                        AppAnalytics.record(.search, [.operation: "retry", .page: "search"])
                        AppAnalytics.record(.conversation, [.operation: "copy_reply", .page: "conversation"])
                        AppAnalytics.record(.checkIn, [.operation: "login", .entry: "home"])
                        AppAnalytics.record(.storage, [.operation: "clear", .category: "caches"])
                        AppAnalytics.record(.drawer, [.operation: "toggle_group", .outcome: "expanded"])
                        AppAnalytics.record(.help, [.operation: "open_document", .category: "terms"])
                        AppAnalytics.record(.pricing, [.operation: "change_category", .category: "text"])
                    }
                }
                HStack {
                    Button("Record") { AppAnalytics.record(.navigation, [.page: "privacy", .entry: "profile"]) }
                    Button("Authorize") {
                        if let user = loginClient.currentUser { AppAnalytics.authorized(owner: user.id, token: user.id) }
                    }
                }.frame(height: 44)
                if CommandLine.arguments.contains("accounts") {
                    HStack {
                        Button("Switch Account") {
                            loginClient.currentUser = LoginUser(id: "fixture-other")
                            AppAnalytics.selectUser(loginClient.currentUser)
                        }
                        Button("Log Out") {
                            loginClient.currentUser = nil
                            AppAnalytics.selectUser(nil)
                        }
                    }.frame(height: 44)
                }
            }
        }
        .frame(maxWidth: CommandLine.arguments.contains("narrow") ? 375 : .infinity)
        .background(LobsterTheme.Colors.surface)
        .onAppear { AppAnalytics.start(user: loginClient.currentUser) }
    }
    // PRODUCTION_PRIVACY_CONTENT
}

@main struct PrivacyReview: App {
    init() {
        if CommandLine.arguments.contains("reset-off") {
            UserDefaults.standard.set(false, forKey: RLogPreferences.usageEnabledKey)
        }
        UserDefaults.standard.set(!CommandLine.arguments.contains("no-consent"), forKey: RLogPreferences.privacyConsentKey)
    }
    var body: some Scene {
        WindowGroup {
            PrivacyFixture()
                .preferredColorScheme(CommandLine.arguments.contains("dark") ? .dark : .light)
                .environment(\.sizeCategory, CommandLine.arguments.contains("large") ? .accessibilityExtraExtraExtraLarge : .large)
        }
    }
}
