import Foundation
import os.log

/// Owns authentication only. Business requests and transactions are never replayed here.
final class RemoteAuthService: RemoteAuthenticating {
    #if REMOTE_UNIT_TESTS
    static let shared = RemoteAuthService()
    #else
    static let shared = RemoteAuthService(accountRefresh: LoginClient.shared,
                                          isActiveOwner: { LoginClient.shared.activeOwner == $0 })
    #endif
    private let api: RemoteAPIClient
    private let credentials: RemoteAuthSessionStoring
    private let accountRefresh: AccountSessionRefreshing?
    private let isActiveOwner: (String) -> Bool
    private var generation = 0
    private var completions: [(Result<String, Error>) -> Void] = []
    private var activeOwner: String?

    init(api: RemoteAPIClient = .shared, credentials: RemoteAuthSessionStoring = RemoteCredentialStore.shared,
         accountRefresh: AccountSessionRefreshing? = nil, isActiveOwner: @escaping (String) -> Bool = { _ in true }) {
        self.api = api
        self.credentials = credentials
        self.accountRefresh = accountRefresh
        self.isActiveOwner = isActiveOwner
    }

    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        onMain {
            let revision = AppConfiguration.requestRevision
            self.begin(for: user, refreshJWT: false) { result in
                completion(result)
                if case .success(let token) = result {
                    DispatchQueue.main.async {
                        guard revision == AppConfiguration.requestRevision else { return }
                        AppAnalytics.authorized(owner: Self.ownerKey(for: user), token: token)
                    }
                }
            }
        }
    }
    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        onMain {
            let revision = AppConfiguration.requestRevision
            self.begin(for: user, refreshJWT: true) { result in
                completion(result)
                if case .success(let token) = result {
                    DispatchQueue.main.async {
                        guard revision == AppConfiguration.requestRevision else { return }
                        AppAnalytics.authorized(owner: Self.ownerKey(for: user), token: token)
                    }
                }
            }
        }
    }
    func clearLocalSession() {
        onMain {
            self.cancelPending()
            self.credentials.clearAuthSession()
        }
    }

    private func begin(for user: LoginUser, refreshJWT: Bool, completion: @escaping (Result<String, Error>) -> Void) {
        DiagnosticLog.record("auth_requested refresh=\(refreshJWT)")
        let owner = Self.ownerKey(for: user)
        // A late request from the previous team must not evict the new team's session.
        guard isActiveOwner(owner) else {
            completion(.failure(AccountSessionRefreshError.cancelled))
            return
        }
        if activeOwner == owner {
            completions.append(completion)
            os_log("Remote authentication joined; waiters=%{public}ld", log: AppLog.remote, type: .debug, completions.count)
            return
        }
        if activeOwner != nil { cancelPending() }
        let stored: RemoteAuthSession?
        do { stored = try credentials.authSession(for: owner) }
        catch { completion(.failure(error)); return }
        if !refreshJWT, let stored { completion(.success(stored.accessToken)); return }
        generation += 1
        let stamp = generation
        activeOwner = owner
        completions = [completion]
        os_log("Remote authentication started; refreshing_jwt=%{public}@", log: AppLog.remote, type: .info,
               refreshJWT && stored != nil ? "true" : "false")
        if refreshJWT, let stored {
            api.post(path: "/api/auth/refresh", body: RemoteAuthRefreshRequest(refreshToken: stored.refreshToken)) {
                [weak self] (result: Result<RemoteAuthRefreshData, RemoteAPIError>) in
                guard let self, self.isCurrent(stamp) else { return }
                switch result {
                case .success(let value): self.save(owner: owner, access: value.accessToken, refresh: value.refreshToken, stamp: stamp)
                case .failure(let error) where error.requiresNewAuthentication:
                    self.credentials.clearAuthSession()
                    self.createSession(for: user, stamp: stamp, mayRefreshAccount: true)
                case .failure(let error): self.finish(.failure(error), stamp: stamp)
                }
            }
        } else {
            createSession(for: user, stamp: stamp, mayRefreshAccount: true)
        }
    }

    private func isCurrent(_ stamp: Int) -> Bool {
        guard generation == stamp, let activeOwner else { return false }
        guard isActiveOwner(activeOwner) else {
            cancelPending()
            return false
        }
        return true
    }

    private func createSession(for user: LoginUser, stamp: Int, mayRefreshAccount: Bool) {
        if user.usesBrowserSession {
            guard let accountRefresh else { finish(.failure(AccountSessionRefreshError.expired), stamp: stamp); return }
            // The refresh token was rejected or is missing. Return to the app login gate.
            accountRefresh.refreshAccountSession(for: user) { [weak self] result in
                self?.onMain {
                    switch result {
                    case .failure(let error): self?.finish(.failure(error), stamp: stamp)
                    case .success: self?.finish(.failure(AccountSessionRefreshError.expired), stamp: stamp)
                    }
                }
            }
            return
        }
        api.post(path: "/api/auth/callback", body: RemoteAuthCallbackRequest(username: String(user.displayName.prefix(100)))) {
            [weak self] (result: Result<RemoteAuthCallbackData, RemoteAPIError>) in
            guard let self, self.isCurrent(stamp) else { return }
            switch result {
            case .failure(let error) where mayRefreshAccount && error.isAccountSessionRejected:
                os_log("Account callback rejected; attempting persistent session refresh", log: AppLog.remote, type: .info)
                guard let accountRefresh = self.accountRefresh else { self.finish(.failure(error), stamp: stamp); return }
                accountRefresh.refreshAccountSession(for: user) { [weak self] refreshed in
                    self?.onMain {
                        guard let self, self.isCurrent(stamp) else { return }
                        switch refreshed {
                        case .success:
                            os_log("Account session refreshed; retrying authentication once", log: AppLog.remote, type: .info)
                            self.createSession(for: user, stamp: stamp, mayRefreshAccount: false)
                        case .failure(let error): self.finish(.failure(error), stamp: stamp)
                        }
                    }
                }
            case .failure(let error): self.finish(.failure(error), stamp: stamp)
            case .success(let callback):
                // A rejected refresh must never silently replace a team session with a personal one.
                guard let team = user.enterpriseID else {
                    self.exchange(callback.authCode, for: user, stamp: stamp)
                    return
                }
                self.api.selectIdentity(TeamSelection(code: callback.authCode, team: team)) { [weak self] selected in
                    guard let self, self.isCurrent(stamp) else { return }
                    switch selected {
                    case .success(let code): self.exchange(code, for: user, stamp: stamp)
                    case .failure(let error): self.finish(.failure(error), stamp: stamp)
                    }
                }
            }
        }
    }

    private func exchange(_ code: String, for user: LoginUser, stamp: Int) {
        api.post(path: "/api/auth/exchange", body: RemoteAuthExchangeRequest(authCode: code)) {
            [weak self] (result: Result<RemoteAuthExchangeData, RemoteAPIError>) in
            guard let self, self.isCurrent(stamp) else { return }
            switch result {
            case .failure(let error): self.finish(.failure(error), stamp: stamp)
            case .success(let value):
                guard value.user.enterpriseId == user.enterpriseID,
                      (value.user.accountMode ?? .personal) == (user.enterpriseID == nil ? .personal : .enterprise) else {
                    self.finish(.failure(RemoteAPIError.invalidResponse), stamp: stamp)
                    return
                }
                // Preserve existing server-authoritative identity mapping; do not invent a new owner.
                if let expected = user.ydUserID, let actual = value.user.yid, expected != actual {
                    os_log("Remote auth identity representations differ; using_server_identity=true", log: AppLog.remote, type: .info)
                }
                self.save(owner: Self.ownerKey(for: user), access: value.accessToken, refresh: value.refreshToken, stamp: stamp)
            }
        }
    }
    private func save(owner: String, access: String, refresh: String, stamp: Int) {
        guard generation == stamp else { return }
        do {
            try credentials.save(authSession: RemoteAuthSession(ownerKey: owner, accessToken: access, refreshToken: refresh))
            finish(.success(access), stamp: stamp)
        } catch { finish(.failure(error), stamp: stamp) }
    }
    private func finish(_ result: Result<String, Error>, stamp: Int) {
        guard generation == stamp else { return }
        DiagnosticLog.record("auth_completed outcome=\(DiagnosticLog.outcome(result))")
        let callbacks = completions
        completions = []
        activeOwner = nil
        switch result {
        case .success: os_log("Remote authentication completed; success=true", log: AppLog.remote, type: .info)
        case .failure(let error):
            os_log("Remote authentication completed; success=false error_type=%{public}@", log: AppLog.remote,
                   type: .error, String(describing: type(of: error)))
        }
        callbacks.forEach { $0(result) }
    }
    private func cancelPending() {
        generation += 1
        let callbacks = completions
        completions = []
        activeOwner = nil
        // Avoid a cancelled caller reentering while a different owner's operation is being started.
        DispatchQueue.main.async { callbacks.forEach { $0(.failure(AccountSessionRefreshError.cancelled)) } }
    }
    private func onMain(_ block: @escaping () -> Void) {
        if Thread.isMainThread { block() } else { DispatchQueue.main.async(execute: block) }
    }
    static func browserOwnerKey(_ id: String) -> String { "browser:" + id }

    static func ownerKey(for user: LoginUser) -> String {
        let base = accountKey(for: user)
        return user.enterpriseID.map { base + ":enterprise:" + String($0) } ?? base
    }

    static func accountKey(for user: LoginUser) -> String {
        if user.usesBrowserSession { return browserOwnerKey(user.userID) }
        return user.ydUserID.flatMap { $0.isEmpty ? nil : $0 } ?? user.userID
    }
}
