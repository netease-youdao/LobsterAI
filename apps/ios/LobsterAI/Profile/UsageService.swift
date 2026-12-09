import Foundation
import Combine
import os.log

final class UsageService {
    static func requiresLogin(_ error: Error) -> Bool {
        (error as? RemoteAPIError).map { $0.requiresProfileAuthentication || $0.isAccountSessionRejected } == true
            || (error as? AccountSessionRefreshError) == .expired
    }
    let user: LoginUser
    private let api: RemoteAPIClient
    private let auth: RemoteAuthenticating
    init(user: LoginUser, api: RemoteAPIClient, auth: RemoteAuthenticating) {
        self.user = user; self.api = api; self.auth = auth
    }
    #if !REMOTE_UNIT_TESTS
    convenience init(user: LoginUser) { self.init(user: user, api: .shared, auth: RemoteAuthService.shared) }
    #endif
    func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        let token = try await token(refresh: false)
        do { return try await request(path, query: query, token: token) }
        catch let error as RemoteAPIError where error.requiresProfileAuthentication {
            return try await request(path, query: query, token: self.token(refresh: true))
        }
    }
    private func token(refresh: Bool) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            let completion: (Result<String, Error>) -> Void = { continuation.resume(with: $0) }
            if refresh { auth.refreshAccessToken(for: user, completion: completion) }
            else { auth.accessToken(for: user, completion: completion) }
        }
    }
    private func request<T: Decodable>(_ path: String, query: [URLQueryItem], token: String) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            api.get(path: path, queryItems: query, accessToken: token) { (result: Result<T, RemoteAPIError>) in
                continuation.resume(with: result.mapError { $0 as Error })
            }
        }
    }
}

/// Per-account in-memory snapshot cache so revisiting Credits or Activity renders instantaneously
/// with zero skeleton flicker or vertical layout shift while silently refreshing in the background.
@MainActor final class UsageSnapshotCache {
    static let shared = UsageSnapshotCache()
    struct Snapshot {
        var balance: UsageBalance?
        var stats: UsageStats?
        var days: [TokenActivity.Day] = []
        var conversations: UsageConversations?
        var sessions: [UsageGroup] = []
        var legacy: [UsageCall] = []
        var query: [URLQueryItem] = []
    }
    private var entries: [String: Snapshot] = [:]

    func snapshot(for key: String) -> Snapshot? { entries[key] }

    func update(for key: String, mutate: (inout Snapshot) -> Void) {
        var current = entries[key] ?? Snapshot()
        mutate(&current)
        entries[key] = current
    }
}

@MainActor final class UsageViewModel: ObservableObject {
    @Published var balance: UsageBalance?
    @Published var stats: UsageStats?
    @Published var days: [TokenActivity.Day] = []
    @Published var conversations: UsageConversations?
    @Published var sessions: [UsageGroup] = []
    @Published var legacy: [UsageCall] = []
    @Published var errors: [String: String] = [:]
    @Published var loginRequired: Set<String> = []
    @Published var retrying: Set<String> = []
    @Published var loading = false
    @Published var loadingActivity = false
    @Published var paging = false
    @Published private(set) var pagingLegacy: Bool?
    var onBalanceUpdated: ((Decimal) -> Void)?
    let service: UsageService
    private let cacheKey: String?
    private(set) var generation = 0
    private(set) var query: [URLQueryItem] = []

    var hasCachedCredits: Bool { balance != nil || conversations != nil }
    var hasCachedActivity: Bool { !days.isEmpty }

    init(service: UsageService, cacheKey: String? = nil) {
        self.service = service
        self.cacheKey = cacheKey
        if let cacheKey, let cached = UsageSnapshotCache.shared.snapshot(for: cacheKey) {
            self.balance = cached.balance
            self.stats = cached.stats
            self.days = cached.days
            self.conversations = cached.conversations
            self.sessions = cached.sessions
            self.legacy = cached.legacy
            self.query = cached.query
        }
    }
    #if !REMOTE_UNIT_TESTS
    convenience init(user: LoginUser) {
        self.init(service: UsageService(user: user), cacheKey: RemoteAuthService.ownerKey(for: user))
    }
    #endif

    func refresh() async {
        guard !loading, retrying.isEmpty else { return }
        generation += 1
        let revision = generation
        let now = Date()
        loading = true
        let refreshedQuery = UsageDates.recentQuery(now: now)
        errors = [:]
        loginRequired = []
        async let a: Void = loadBalance()
        async let b: Void = loadStats()
        async let c: Void = loadActivity(now: now)
        async let d: Void = loadRecords(query: refreshedQuery)
        _ = await (a, b, c, d)
        if revision == generation { loading = false }
        persistCache()
    }

    /// Fetches Credits Ledger sections (balance, today's usage, recent consumption) concurrently
    /// and applies all results in one atomic main-actor update to eliminate staggered layout shifts.
    func refreshCredits() async {
        guard !loading, retrying.isEmpty else { return }
        generation += 1
        let revision = generation
        let now = Date()
        loading = true
        let refreshedQuery = UsageDates.recentQuery(now: now)

        async let balanceResult = fetchBalance()
        async let statsResult = fetchStats()
        async let recordsResult = fetchRecords(query: refreshedQuery)
        let (bRes, sRes, rRes) = await (balanceResult, statsResult, recordsResult)
        guard revision == generation else { return }

        var nextErrors = errors
        var nextLoginRequired = loginRequired
        for section in ["balance", "stats", "records", "sessionsPage", "legacyPage"] {
            nextErrors[section] = nil
            nextLoginRequired.remove(section)
        }

        var updatedBalanceAmount: Decimal?
        switch bRes {
        case .success(let latest):
            balance = latest
            updatedBalanceAmount = latest.totalCreditsRemaining
        case .failure(let error):
            applyError(error, section: "balance", errors: &nextErrors, loginRequired: &nextLoginRequired)
        }

        switch sRes {
        case .success(let latest):
            stats = latest
        case .failure(let error):
            applyError(error, section: "stats", errors: &nextErrors, loginRequired: &nextLoginRequired)
        }

        switch rRes {
        case .success(let value):
            query = refreshedQuery
            conversations = value
            sessions = value.sessions.items
            legacy = value.legacy.items
        case .failure(let error):
            applyError(error, section: "records", errors: &nextErrors, loginRequired: &nextLoginRequired)
        }

        errors = nextErrors
        loginRequired = nextLoginRequired
        loading = false
        persistCache()
        if let updatedBalanceAmount { onBalanceUpdated?(updatedBalanceAmount) }
    }

    /// Fetches the 365-day token activity heatmap independently for the dedicated Activity screen.
    func refreshActivity() async {
        guard !loadingActivity, !retrying.contains("activity") else { return }
        let now = Date()
        loadingActivity = true
        errors["activity"] = nil
        loginRequired.remove("activity")
        do {
            let activity: TokenActivity = try await service.get("/api/user/token-activity")
            days = activity.window(ending: now)
            persistCache()
        } catch {
            recordError(error, section: "activity")
        }
        loadingActivity = false
    }

    func retry(_ section: String) async {
        guard !loading, !paging, !retrying.contains(section) else { return }
        os_log("Usage section retry; section=%{public}@", log: AppLog.profile, type: .info, section)
        retrying.insert(section)
        defer { retrying.remove(section) }
        errors[section] = nil; loginRequired.remove(section)
        switch section {
        case "balance": await loadBalance()
        case "stats": await loadStats()
        case "activity": await loadActivity(now: Date())
        case "records":
            generation += 1
            await loadRecords(query: UsageDates.recentQuery(now: Date()))
        default: break
        }
        persistCache()
    }

    private func persistCache() {
        guard let cacheKey else { return }
        UsageSnapshotCache.shared.update(for: cacheKey) { snapshot in
            if let balance { snapshot.balance = balance }
            if let stats { snapshot.stats = stats }
            if !days.isEmpty { snapshot.days = days }
            if let conversations {
                snapshot.conversations = conversations
                snapshot.sessions = sessions
                snapshot.legacy = legacy
                snapshot.query = query
            }
        }
    }

    private func applyError(_ error: Error, section: String, errors: inout [String: String], loginRequired: inout Set<String>) {
        os_log("Usage load failed; section=%{public}@ login_required=%{public}@", log: AppLog.profile, type: .error,
               section, UsageService.requiresLogin(error) ? "true" : "false")
        errors[section] = ProfileLoadErrorPresentation.localizedMessage(for: error)
        if UsageService.requiresLogin(error) { loginRequired.insert(section) }
    }

    private func recordError(_ error: Error, section: String) {
        os_log("Usage load failed; section=%{public}@ login_required=%{public}@", log: AppLog.profile, type: .error,
               section, UsageService.requiresLogin(error) ? "true" : "false")
        errors[section] = ProfileLoadErrorPresentation.localizedMessage(for: error)
        if UsageService.requiresLogin(error) { loginRequired.insert(section) }
    }

    private func fetchBalance() async -> Result<UsageBalance, Error> {
        do { return .success(try await service.get("/api/user/profile-summary")) }
        catch { return .failure(error) }
    }
    private func fetchStats() async -> Result<UsageStats, Error> {
        do { return .success(try await service.get("/api/user/usage-stats", query: [.init(name: "pageSize", value: "1")])) }
        catch { return .failure(error) }
    }
    private func fetchRecords(query refreshedQuery: [URLQueryItem]) async -> Result<UsageConversations, Error> {
        do { return .success(try await service.get("/api/user/usage-conversations", query: refreshedQuery)) }
        catch { return .failure(error) }
    }
    private func loadBalance() async {
        do {
            let latest: UsageBalance = try await service.get("/api/user/profile-summary")
            balance = latest
            onBalanceUpdated?(latest.totalCreditsRemaining)
        }
        catch { recordError(error, section: "balance") }
    }
    private func loadStats() async {
        do { stats = try await service.get("/api/user/usage-stats", query: [.init(name: "pageSize", value: "1")]) }
        catch { recordError(error, section: "stats") }
    }
    private func loadActivity(now: Date) async {
        do { let activity: TokenActivity = try await service.get("/api/user/token-activity"); days = activity.window(ending: now) }
        catch { recordError(error, section: "activity") }
    }
    private func loadRecords(query refreshedQuery: [URLQueryItem]) async {
        do {
            let value: UsageConversations = try await service.get("/api/user/usage-conversations", query: refreshedQuery)
            query = refreshedQuery
            conversations = value; sessions = value.sessions.items; legacy = value.legacy.items
            for section in ["sessionsPage", "legacyPage"] {
                errors[section] = nil; loginRequired.remove(section)
            }
        } catch { recordError(error, section: "records") }
    }
    func more(legacy isLegacy: Bool) async {
        guard !loading, retrying.isEmpty, !paging, let current = conversations else { return }
        guard isLegacy ? current.legacy.hasMore : current.sessions.hasMore else { return }
        let revision = generation
        let section = isLegacy ? "legacyPage" : "sessionsPage"
        paging = true; pagingLegacy = isLegacy
        errors[section] = nil; loginRequired.remove(section)
        defer { paging = false; pagingLegacy = nil }
        var params = query + [.init(name: "snapshotId", value: current.snapshotId)]
        params += [.init(name: "sessionPage", value: String(current.sessions.page + (isLegacy ? 0 : 1))),
                   .init(name: "legacyPage", value: String(current.legacy.page + (isLegacy ? 1 : 0)))]
        do {
            let value: UsageConversations = try await service.get("/api/user/usage-conversations", query: params)
            guard generation == revision else {
                os_log("Usage stale page discarded", log: AppLog.profile, type: .debug)
                return
            }
            let validPage = isLegacy
                ? value.legacy.isValidNextPage(after: current.legacy.page, existingIDs: Set(legacy.map(\.id)))
                : value.sessions.isValidNextPage(after: current.sessions.page, existingIDs: Set(sessions.map(\.id)))
            guard value.snapshotId == current.snapshotId, validPage else { throw RemoteAPIError.invalidResponse }
            conversations = value
            if isLegacy {
                var ids = Set(legacy.map(\.id))
                legacy += value.legacy.items.filter { ids.insert($0.id).inserted }
            } else {
                var ids = Set(sessions.map(\.id))
                sessions += value.sessions.items.filter { ids.insert($0.id).inserted }
            }
        } catch { if generation == revision { recordError(error, section: section) } }
    }
}
