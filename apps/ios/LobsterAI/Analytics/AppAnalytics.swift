import Foundation
import UIKit
import os.log

/// Immutable operation context. Completion never reads a different user's identity.
struct AnalyticsOperation {
    let id: String
    private let started: TimeInterval
    private let action: RLogAction
    private let fields: [RLogField: String]
    private let context: RLogContext?
    private let reporter: RLogReporter?

    init(action: RLogAction, fields: [RLogField: String], context: RLogContext?, reporter: RLogReporter?, id: String = UUID().uuidString.lowercased()) {
        self.action = action; self.fields = fields; self.context = context; self.reporter = reporter
        self.id = id; started = ProcessInfo.processInfo.systemUptime
    }
    func canContinue(in context: RLogContext) -> Bool { self.context?.revision == context.revision }
    func record(stage: String, outcome: String, fields extra: [RLogField: String] = [:]) {
        guard let context, let reporter else { return }
        var params = fields.merging(extra) { _, new in new }
        params[.operationID] = id; params[.stage] = stage; params[.outcome] = outcome
        params[.durationMS] = String(Int(max(0, ProcessInfo.processInfo.systemUptime - started) * 1_000))
        if let event = RLogEvent(action: action, fields: params, context: context) { reporter.track(event) }
    }
}

/// One user attempt, ending at persistence failure or its first validated API receipt.
/// Background retries and reconciliation deliberately do not retain this object.
final class AnalyticsUserAction {
    private let operation: AnalyticsOperation
    private let lock = NSLock()
    private var finished = false

    init(operation: AnalyticsOperation) { self.operation = operation }

    func finish<Value>(_ result: Result<Value, Error>, success: String = "accepted", matches: (Value) -> Bool = { _ in true }) {
        switch result {
        case .success(let value):
            let accepted = matches(value)
            finish(outcome: accepted ? success : "failed", reason: accepted ? nil : "receipt_mismatch")
        case .failure(let error): fail(error)
        }
    }

    func fail(_ error: Error) {
        let reason = AppAnalytics.reason(error)
        finish(outcome: reason == "cancelled" ? "cancelled" : "failed", reason: reason)
    }

    /// Only deduplicates telemetry. Never controls a business completion or retry.
    func finish(outcome: String, reason: String? = nil, fields: [RLogField: String] = [:]) {
        lock.lock()
        guard !finished else { lock.unlock(); return }
        finished = true
        lock.unlock()
        var result = fields
        if let reason { result[.reasonCode] = reason }
        operation.record(stage: "end", outcome: outcome, fields: result)
    }
}

enum AppAnalytics {
    static func setUsageAnalyticsEnabled(_ enabled: Bool, user: LoginUser?) {
        guard Thread.isMainThread else { return }
        UserDefaults.standard.set(enabled, forKey: RLogPreferences.usageEnabledKey)
        #if !REMOTE_UNIT_TESTS
        // Apply synchronously: do not rely on a delayed defaults notification,
        // including when the app launched with analytics disabled.
        AnalyticsRuntime.shared.usagePreferenceChanged(user: user)
        #endif
    }

    // Production bridges are disabled in isolated tests; core tests inject their own transport.
    static func start(user: LoginUser?) {
        #if !REMOTE_UNIT_TESTS
        guard Thread.isMainThread else { return }
        AnalyticsRuntime.shared.start(user: user)
        #endif
    }
    static func selectUser(_ user: LoginUser?) {
        #if !REMOTE_UNIT_TESTS
        guard Thread.isMainThread else { return }
        AnalyticsRuntime.shared.selectUser(user)
        #endif
    }
    static func authorized(owner: String, token: String) {
        #if !REMOTE_UNIT_TESTS
        guard Thread.isMainThread else { return }
        AnalyticsRuntime.shared.authorized(owner: owner, token: token)
        #endif
    }
    static func invalidateSubscription() {
        #if !REMOTE_UNIT_TESTS
        guard Thread.isMainThread else { return }
        AnalyticsRuntime.shared.invalidateSubscription()
        #endif
    }
    static func record(_ action: RLogAction, _ fields: [RLogField: String] = [:], continuing operation: AnalyticsOperation? = nil) {
        #if !REMOTE_UNIT_TESTS
        guard Thread.isMainThread else { return }
        let runtime = AnalyticsRuntime.shared
        guard let context = runtime.context(), operation?.canContinue(in: context) != false,
              let event = RLogEvent(action: action, fields: fields, context: context) else { return }
        traceUI(action)
        runtime.reporter.track(event)
        #endif
    }
    static func begin(_ action: RLogAction, _ fields: [RLogField: String] = [:], id: String = UUID().uuidString.lowercased()) -> AnalyticsOperation {
        #if REMOTE_UNIT_TESTS
        return AnalyticsOperation(action: action, fields: fields, context: nil, reporter: nil, id: id)
        #else
        guard Thread.isMainThread else { return AnalyticsOperation(action: action, fields: fields, context: nil, reporter: nil, id: id) }
        let runtime = AnalyticsRuntime.shared
        let context = runtime.context()
        let operation = AnalyticsOperation(action: action, fields: fields, context: context, reporter: runtime.reporter, id: id)
        if context != nil { traceUI(action) }
        operation.record(stage: "start", outcome: "started")
        return operation
        #endif
    }
    static func beginUserAction(_ action: RLogAction, _ fields: [RLogField: String]) -> AnalyticsUserAction {
        AnalyticsUserAction(operation: begin(action, fields))
    }
    static func fileCategory(_ mime: String) -> String {
        if mime.hasPrefix("image/") { return "image" }
        if mime.hasPrefix("audio/") { return "audio" }
        if mime.hasPrefix("video/") { return "video" }
        if mime == "application/pdf" { return "pdf" }
        if mime.hasPrefix("text/") { return "text" }
        return "other"
    }
    private static func traceUI(_ action: RLogAction) {
        #if !REMOTE_UNIT_TESTS
        switch action {
        case .navigation, .inputSubmit, .model, .agent, .settings, .recommendation:
            // Debug-level system breadcrumb; no fields, text, user IDs or request URLs.
            os_log("Analytics UI call; action=%{public}@", log: AppLog.renderer, type: .debug, action.rawValue)
        default: break
        }
        #endif
    }
    static func reason(_ error: Error) -> String {
        if let error = error as? URLError {
            switch error.code {
            case .cancelled: return "cancelled"
            case .timedOut: return "timeout"
            case .notConnectedToInternet, .networkConnectionLost: return "offline"
            default: return "network"
            }
        }
        if error is CancellationError { return "cancelled" }
        return "failed"
    }
}

#if !REMOTE_UNIT_TESTS
private final class AnalyticsRuntime {
    static let shared = AnalyticsRuntime()
    private let appleAds = AppleAdsAttribution()
    private var identity = AnalyticsIdentityState()
    private var started = false
    private var foreground = true
    private var activeSince: TimeInterval?
    private var observers: [NSObjectProtocol] = []
    private var accountTasks: [URLSessionDataTask] = []
    private var accountRequest = UUID()
    private var requestedAt: Date?
    private var collection = AnalyticsCollectionGate()
    private var changingEnvironment = false
    private var revision: String { collection.revision }
    private lazy var accountClient = AnalyticsHTTPClient()
    private let channel: String
    private let enabled: Bool
    let reporter: RLogReporter

    private init() {
        let value = Bundle.main.object(forInfoDictionaryKey: "LobsterAnalyticsEnabled")
        enabled = (value as? Bool) == true || (value as? String)?.uppercased() == "YES"
        let configured = Bundle.main.object(forInfoDictionaryKey: "LobsterAnalyticsChannel") as? String ?? "unknown"
        channel = AnalyticsInstallationStore.channels.contains(configured) ? configured : "unknown"
        let store = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            .map { AnalyticsInstallationStore(directory: $0.appendingPathComponent("Analytics", isDirectory: true)) }
        let channel = self.channel
        reporter = RLogReporter(transport: RLogHTTPTransport(), channel: channel, diagnostic: { reason in
            os_log("Analytics delivery; reason=%{public}@", log: AppLog.network, type: .info, reason.rawValue)
            DiagnosticLog.record("analytics_delivery reason=\(reason.rawValue)")
        }, installation: {
            guard let store else { throw CocoaError(.fileNoSuchFile) }
            return try store.load(channel: channel)
        })
    }
    private var permitted: Bool {
        RLogPreferences.permitsCollection(buildEnabled: enabled)
    }
    func usagePreferenceChanged(user: LoginUser?) {
        if permitted {
            start(user: user)
        } else {
            changed(UserDefaults.didChangeNotification)
        }
    }
    func start(user: LoginUser?) {
        guard permitted, !changingEnvironment else { return }
        foreground = UIApplication.shared.applicationState != .background
        let changed = collection.update(enabled: true, environmentRevision: AppConfiguration.requestRevision)
        if started {
            selectUser(user)
            if changed && foreground { appleAds.foreground() }
            if changed || activeSince == nil { activeSince = foreground ? ProcessInfo.processInfo.systemUptime : nil }
            reporter.configure(enabled: true, revision: revision, active: foreground)
            return
        }
        started = true
        identity.select(owner: user.map(RemoteAuthService.ownerKey))
        reporter.configure(enabled: true, revision: revision, active: foreground)
        activeSince = foreground ? ProcessInfo.processInfo.systemUptime : nil
        if foreground { appleAds.foreground() }
        AppAnalytics.record(.appStarted)
        DiagnosticLog.record("analytics_started schema=1 channel=\(channel)")
        let center = NotificationCenter.default
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willEnterForegroundNotification,
                     AppConfiguration.environmentWillChange, AppConfiguration.environmentDidChange,
                     UserDefaults.didChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in self?.changed(note.name) })
        }
    }
    func selectUser(_ user: LoginUser?) {
        let owner = user.map(RemoteAuthService.ownerKey)
        guard owner != identity.owner else { return }
        appleAds.reset(background: false)
        identity.select(owner: owner)
        cancelAccountRead()
    }
    func context() -> RLogContext? {
        guard started, permitted, collection.enabled else { return nil }
        var fields = identity.fields(at: Date())
        fields["app_version"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        fields["app_build"] = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        fields["os_version"] = UIDevice.current.systemVersion
        fields["language"] = L10n.language == .simplifiedChinese ? "zh" : "en"
        #if arch(arm64)
        fields["os_arch"] = "arm64"
        #elseif arch(x86_64)
        fields["os_arch"] = "x64"
        #else
        fields["os_arch"] = "unknown"
        #endif
        #if targetEnvironment(simulator)
        fields["is_simulator"] = "true"
        #else
        fields["is_simulator"] = "false"
        #endif
        #if DEBUG
        fields["environment"] = AppConfiguration.environment == .test ? "test" : "development"
        #else
        fields["environment"] = AppConfiguration.environment.rawValue
        #endif
        return RLogContext(revision: revision, fields: fields)
    }
    private func changed(_ name: Notification.Name) {
        switch name {
        case UIApplication.didEnterBackgroundNotification:
            if let since = activeSince {
                AppAnalytics.record(.lifecycle, [.operation: "background", .durationMS: String(Int(max(0, ProcessInfo.processInfo.systemUptime - since) * 1_000))])
            }
            appleAds.reset(background: true)
            activeSince = nil; foreground = false
            // Revoke callbacks as well as cancelling transport: a queued profile response
            // must not start the subscription lookup after entering the background.
            cancelAccountRead(resetThrottle: false)
        case UIApplication.willEnterForegroundNotification:
            foreground = true; activeSince = ProcessInfo.processInfo.systemUptime
            if permitted && !changingEnvironment { appleAds.foreground() }
            AppAnalytics.record(.lifecycle, [.operation: "foreground"])
        case AppConfiguration.environmentWillChange:
            appleAds.reset(background: true)
            changingEnvironment = true
            cancelAccountRead()
            identity.select(owner: identity.owner, force: true)
        case AppConfiguration.environmentDidChange:
            changingEnvironment = false
        default: break
        }
        let changed = collection.update(enabled: permitted && !changingEnvironment,
                                        environmentRevision: AppConfiguration.requestRevision)
        if name == UserDefaults.didChangeNotification && !changed { return }
        if changed && permitted && !changingEnvironment && foreground { appleAds.foreground() }
        if !permitted { appleAds.reset(background: true, discardPending: true); cancelAccountRead(); identity.select(owner: nil, force: true); activeSince = nil }
        reporter.configure(enabled: collection.enabled, revision: revision, active: foreground)
    }
    func invalidateSubscription() {
        identity.invalidateSubscription()
        cancelAccountRead()
    }
    private func cancelAccountRead(resetThrottle: Bool = true) {
        accountTasks.forEach { $0.cancel() }; accountTasks.removeAll()
        accountRequest = UUID()
        // Foreground/background toggles must not bypass the five-minute read limit.
        if resetThrottle { requestedAt = nil }
    }

    // Piggybacks a token already obtained by business code. Never refreshes login or retries business requests.
    func authorized(owner: String, token: String) {
        guard started, foreground, permitted, collection.enabled, identity.owner == owner, !token.isEmpty else { return }
        appleAds.authorize(owner: owner, token: token)
        if let requestedAt, Date().timeIntervalSince(requestedAt) < 300 { return }
        requestedAt = Date(); accountTasks.removeAll()
        let stamp = identity.generation, requestID = UUID(), revision = self.revision
        accountRequest = requestID
        let baseURL = AppConfiguration.apiBaseURL
        struct Profile: Decodable { let yid: String?; let accountMode: String? }
        struct Subscription: Decodable { let subscriptionStatus: String? }
        read(Profile.self, path: "/api/user/profile", baseURL: baseURL, token: token) { [weak self] profile in
            guard let self, self.foreground, self.permitted, self.identity.generation == stamp, self.revision == revision, self.accountRequest == requestID else { return }
            guard let profile else {
                self.accountTasks.removeAll()
                DiagnosticLog.record("analytics_identity profile=unavailable")
                return
            }
            self.identity.confirm(yid: profile.yid, status: nil, enterprise: profile.accountMode == "enterprise", generation: stamp, at: Date())
            self.read(Subscription.self, path: "/api/subscription", baseURL: baseURL, token: token) { [weak self] subscription in
                guard let self, self.foreground, self.permitted, self.identity.generation == stamp, self.revision == revision, self.accountRequest == requestID else { return }
                self.identity.confirm(yid: profile.yid, status: subscription?.subscriptionStatus, enterprise: profile.accountMode == "enterprise", generation: stamp, at: Date())
                self.accountTasks.removeAll()
                DiagnosticLog.record("analytics_identity profile=loaded subscription=\(subscription == nil ? "unavailable" : "loaded")")
            }
        }
    }
    private struct Envelope<T: Decodable>: Decodable { let code: Int; let data: T? }
    private func read<T: Decodable>(_ type: T.Type, path: String, baseURL: URL, token: String, completion: @escaping (T?) -> Void) {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else { completion(nil); return }
        components.path = path
        guard let url = components.url, url.scheme == "https" else { completion(nil); return }
        var request = URLRequest(url: url); request.httpShouldHandleCookies = false
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = accountClient.send(request, bodyLimit: 256 * 1024) { data, response in
            var value: T?
            if let data, response.error == nil, response.status == 200,
               let envelope = try? JSONDecoder().decode(Envelope<T>.self, from: data), envelope.code == 0 { value = envelope.data }
            DispatchQueue.main.async { completion(value) }
        }
        accountTasks.append(task)
    }
}

#endif
