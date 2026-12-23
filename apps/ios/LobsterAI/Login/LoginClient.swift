import Combine
import Foundation
import UIKit
import os.log

struct LoginUser {
    var usesBrowserSession = false
    var enterpriseID: Int64? = nil
    let userID: String
    let ydUserID: String?
    let phone: String?
    let nickname: String?
    let avatarURL: URL?

    var supportsDailyCheckIn: Bool { enterpriseID == nil }

    var displayName: String {
        if let nickname = nickname, !nickname.isEmpty {
            return nickname
        }
        if let phone = phone, !phone.isEmpty {
            return phone
        }
        return userID
    }

    var maskedDisplayName: String {
        Self.maskPhoneNumber(in: displayName, knownPhone: phone)
    }

    static func maskPhoneNumber(in name: String, knownPhone: String? = nil) -> String {
        // Bare numeric nicknames can also be account IDs. Only apply the new
        // international rules to them when they match the account phone.
        let digits = knownPhone?.filter { $0.isNumber }
        let isNumeric = name.utf8.allSatisfy { $0 >= 48 && $0 <= 57 }
        if isNumeric, let digits, (8...10).contains(name.count),
           digits == name || ["852", "853", "65", "886", "60"].contains(where: { digits == $0 + name }) {
            return "\(name.prefix(2))****\(name.suffix(2))"
        }
        let masked = isNumeric && name != digits ? name : name.replacingOccurrences(
            of: #"^(\+?(?:852|853|65|886|60)[- ]?)([0-9]{2})[0-9]{4,6}([0-9]{2})$"#,
            with: "$1$2****$3",
            options: .regularExpression
        )
        return masked.replacingOccurrences(
            of: #"^(\+?86[- ]?)?([0-9]{3})[0-9]{4}([0-9]{4})$"#,
            with: "$1$2****$3",
            options: .regularExpression
        )
    }
}

protocol LoginProviding: AnyObject {
    var isAvailable: Bool { get }
    var currentUser: LoginUser? { get }
    var stateChangeNotifications: [Notification.Name] { get }

    func checkAccountClosure(completion: @escaping (Result<Data, Error>) -> Void)
    func closeAccount(completion: @escaping (Result<Data, Error>) -> Void)
    func login(completion: @escaping (Bool) -> Void)
    func makeMandatoryLoginViewController(completion: @escaping (Bool) -> Void) -> UIViewController?
    func logout(completion: @escaping (Bool) -> Void)
    func refreshAccountSession(completion: @escaping (Result<Void, Error>) -> Void)
    func invalidateLocalSession(completion: @escaping (Bool) -> Void)
}

extension LoginProviding {
    func checkAccountClosure(completion: @escaping (Result<Data, Error>) -> Void) { completion(.failure(AccountClosureError.unavailable)) }
    func closeAccount(completion: @escaping (Result<Data, Error>) -> Void) { completion(.failure(AccountClosureError.unavailable)) }
    func makeMandatoryLoginViewController(completion: @escaping (Bool) -> Void) -> UIViewController? { nil }

    func refreshAccountSession(completion: @escaping (Result<Void, Error>) -> Void) {
        completion(.failure(AccountSessionRefreshError.unavailable))
    }
    func invalidateLocalSession(completion: @escaping (Bool) -> Void) { logout(completion: completion) }
}

final class UnavailableLoginProvider: LoginProviding {
    let isAvailable = false
    let currentUser: LoginUser? = nil
    let stateChangeNotifications: [Notification.Name] = []

    func login(completion: @escaping (Bool) -> Void) {
        completion(false)
    }

    func logout(completion: @escaping (Bool) -> Void) {
        completion(true)
    }
}

#if LOBSTER_REQUIRE_ACCOUNT_LOGIN && !REMOTE_UNIT_TESTS && !canImport(LobsterNativeLogin)
#error("This build requires the native account provider. Install the account extension and build the app workspace.")
#endif

enum LoginProviderFactory {
    static func makeProvider() -> LoginProviding {
        #if canImport(LobsterNativeLogin) && !REMOTE_UNIT_TESTS
        return NativeLoginProviderAdapter()
        #else
        return UnavailableLoginProvider()
        #endif
    }
}

enum LoginError: LocalizedError {
    case nativeLoginUnavailable
    case cancelledOrFailed
    case logoutFailed

    var errorDescription: String? {
        switch self {
        case .nativeLoginUnavailable:
            return L10n.source("开源版本暂不提供账号登录能力。")
        case .cancelledOrFailed:
            return L10n.source("登录未完成，请稍后重试。")
        case .logoutFailed:
            return L10n.source("退出登录失败，请检查网络后重试。")
        }
    }
}

final class LoginClient: ObservableObject, AccountSessionRefreshing {
    static let shared = LoginClient(teamLogin: TeamLogin())
    static let loginStateDidChangeNotification = Notification.Name("LoginClientLoginStateDidChangeNotification")

    @Published var isAccountClosurePresented = false
    @Published private(set) var isClosingAccount = false
    @Published private(set) var isLoggingOut = false
    // Published observers may request credentials synchronously before currentUser's setter returns.
    private(set) var activeOwner: String?
    @Published private(set) var currentUser: LoginUser? {
        willSet {
            activeOwner = newValue.map(RemoteAuthService.ownerKey)
            AppAnalytics.selectUser(newValue)
            DiagnosticLog.configureAccount(activeOwner)
        }
    }
    @Published private(set) var isLoginInProgress = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var isSessionExpired = false
    private var sessionGeneration = 0
    private var analyticsLogin: AnalyticsOperation?

    private var loginCompletions: [(Result<Void, LoginError>) -> Void] = []
    private var loginStateObservers: [NSObjectProtocol] = []
    private let provider: LoginProviding

    @Published private(set) var teamStage: TeamLogin.Stage?
    private let teamLogin: TeamLogin?
    private var loginRevision = AppConfiguration.requestRevision

    init(provider: LoginProviding = LoginProviderFactory.makeProvider(), teamLogin: TeamLogin? = nil) {
        self.teamLogin = teamLogin
        self.provider = provider
        if let account = provider.currentUser, let teamLogin {
            currentUser = teamLogin.restoredUser(account)
        } else {
            currentUser = provider.currentUser
        }
        teamLogin?.provider = provider
        teamLogin?.update = { [weak self] stage in self?.teamStage = stage }
        teamLogin?.completed = { [weak self] user in
            guard let self, self.provider.currentUser.map(RemoteAuthService.accountKey) == RemoteAuthService.accountKey(for: user) else { return }
            self.teamStage = nil
            self.currentUser = user
            self.errorMessage = nil
            self.isSessionExpired = false
            if self.isLoginInProgress { self.finishLogin(success: true) }
        }
        activeOwner = currentUser.map(RemoteAuthService.ownerKey)
        DiagnosticLog.configureAccount(activeOwner)
        var notificationNames = [Self.loginStateDidChangeNotification]
        notificationNames.append(contentsOf: provider.stateChangeNotifications)

        loginStateObservers = notificationNames.map { name in
            NotificationCenter.default.addObserver(
                forName: name,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                self?.synchronizeCurrentUser()
            }
        }
        os_log(
            "Login client initialized; logged_in=%{public}@",
            log: AppLog.account,
            type: .info,
            currentUser == nil ? "false" : "true"
        )
    }

    deinit {
        for observer in loginStateObservers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    var isNativeLoginAvailable: Bool {
        provider.isAvailable
    }

    var isLoggedIn: Bool {
        currentUser != nil
    }

    var requiresMandatoryLogin: Bool {
        isNativeLoginAvailable && !isLoggedIn && !isAccountClosurePresented
    }

    func makeMandatoryLoginViewController() -> UIViewController? {
        provider.makeMandatoryLoginViewController { [weak self] success in
            self?.performOnMain {
                self?.completeMandatoryLogin(success: success)
            }
        }
    }

    func refreshLoginState() {
        performOnMain { [weak self] in
            self?.synchronizeCurrentUser()
        }
    }

    func checkAndLogin(completion: @escaping (Result<Void, LoginError>) -> Void) {
        performOnMain { [weak self] in
            guard let self = self else { return }
            self.synchronizeCurrentUser()
            if self.isLoggedIn {
                os_log("Login check reused current session", log: AppLog.account, type: .info)
                completion(.success(()))
                return
            }
            self.beginLogin(completion: completion)
        }
    }

    func login(completion: @escaping (Result<Void, LoginError>) -> Void) {
        performOnMain { [weak self] in
            self?.beginLogin(completion: completion)
        }
    }

    func logout(completion: @escaping (Result<Void, LoginError>) -> Void) {
        performOnMain { [self] in
            guard !isLoggingOut else { completion(.failure(.cancelledOrFailed)); return }
            teamLogin?.cancel()
            teamStage = nil
            sessionGeneration += 1
            let stamp = sessionGeneration
            isSessionExpired = false
            let analytics = AppAnalytics.begin(.auth, [.operation: "logout"])
            DiagnosticLog.record("logout_started")
            os_log("Logout requested", log: AppLog.account, type: .info)
            // Block credential use first. Start cookie deletion before synchronous view-model resets.
            if !isClosingAccount {
                isLoggingOut = true
                activeOwner = nil
            }
            let started = ProcessInfo.processInfo.systemUptime
            provider.logout { [weak self] success in
                self?.performOnMain {
                    guard let self = self else { return }
                    guard self.sessionGeneration == stamp else {
                        os_log("Stale logout callback discarded", log: AppLog.account, type: .debug)
                        completion(.failure(.cancelledOrFailed))
                        return
                    }
                    analytics.record(stage: "end", outcome: success ? "success" : "failed")
                    self.isLoggingOut = false
                    let elapsed = Int((ProcessInfo.processInfo.systemUptime - started) * 1000)
                    os_log("Logout finished in %{public}ld ms", log: AppLog.account, type: .info, elapsed)
                    DiagnosticLog.record("logout_completed success=\(success) duration_ms=\(elapsed)")
                    if success {
                        if self.currentUser != nil { self.currentUser = nil }
                        self.errorMessage = nil
                        NotificationCenter.default.post(name: Self.loginStateDidChangeNotification, object: self)
                        os_log("Logout completed", log: AppLog.account, type: .info)
                        completion(.success(()))
                    } else {
                        self.synchronizeCurrentUser()
                        self.errorMessage = LoginError.logoutFailed.localizedDescription
                        os_log("Logout failed", log: AppLog.account, type: .error)
                        completion(.failure(.logoutFailed))
                    }
                }
            }
            // A synchronous completion (or a newer login) already resolved the session.
            if isLoggingOut, sessionGeneration == stamp {
                currentUser = nil
            }
        }
    }

    func checkAccountClosure(completion: @escaping (Result<Data, Error>) -> Void) {
        provider.checkAccountClosure { result in self.performOnMain { completion(result) } }
    }

    func closeAccount(completion: @escaping (Result<Void, Error>) -> Void) {
        guard !isClosingAccount, let user = currentUser else {
            completion(.failure(AccountClosureError.accountChanged)); return
        }
        let stamp = sessionGeneration
        let owner = RemoteAuthService.ownerKey(for: user)
        let analytics = AppAnalytics.begin(.auth, [.operation: "close_account"])
        isClosingAccount = true
        provider.closeAccount { result in
            self.performOnMain {
                guard self.sessionGeneration == stamp,
                      self.currentUser.map(RemoteAuthService.ownerKey) == owner else {
                    self.isClosingAccount = false
                    completion(.failure(AccountClosureError.accountChanged)); return
                }
                do { try AccountClosureError.validate(result.get()) }
                catch {
                    analytics.record(stage: "server_result", outcome: "failed")
                    self.isClosingAccount = false; completion(.failure(error)); return
                }
                analytics.record(stage: "server_result", outcome: "success")
                try? ScheduleJournal.destroy(owner: owner)
                self.logout { result in
                    self.isClosingAccount = false
                    guard self.sessionGeneration == stamp + 1 else {
                        completion(.failure(AccountClosureError.accountChanged)); return
                    }
                    switch result {
                    case .success: completion(.success(()))
                    case .failure:
                        // The account is already closed: clear remaining local credentials.
                        self.provider.invalidateLocalSession { cleared in
                            self.performOnMain {
                                if cleared { self.synchronizeCurrentUser(); completion(.success(())) }
                                else { completion(.failure(LoginError.logoutFailed)) }
                            }
                        }
                    }
                }
            }
        }
    }

    func dismissSessionExpired() {
        isSessionExpired = false
        os_log("Session expiry prompt acknowledged", log: AppLog.renderer, type: .info)
    }

    func refreshAccountSession(for user: LoginUser, completion: @escaping (Result<Void, Error>) -> Void) {
        performOnMain {
            let owner = RemoteAuthService.ownerKey(for: user)
            guard self.currentUser.map(RemoteAuthService.ownerKey) == owner, !self.isLoginInProgress else {
                completion(.failure(AccountSessionRefreshError.cancelled)); return
            }
            let stamp = self.sessionGeneration
            self.provider.refreshAccountSession { result in
                self.performOnMain {
                    guard self.sessionGeneration == stamp,
                          self.currentUser.map(RemoteAuthService.ownerKey) == owner else {
                        completion(.failure(AccountSessionRefreshError.cancelled)); return
                    }
                    guard case .failure(let error) = result,
                          (error as? AccountSessionRefreshError) == .expired else {
                        completion(result); return
                    }
                    self.provider.invalidateLocalSession { cleared in
                        self.performOnMain {
                            guard self.sessionGeneration == stamp,
                                  self.currentUser == nil || self.currentUser.map(RemoteAuthService.ownerKey) == owner else {
                                completion(.failure(AccountSessionRefreshError.cancelled)); return
                            }
                            guard cleared else { completion(.failure(AccountSessionRefreshError.unavailable)); return }
                            self.sessionGeneration += 1
                            self.currentUser = nil
                            self.errorMessage = AccountSessionRefreshError.expired.localizedDescription
                            self.isSessionExpired = true
                            NotificationCenter.default.post(name: Self.loginStateDidChangeNotification, object: self)
                            DiagnosticLog.record("account_session_expired")
                            os_log("Account session expired; local sign-in cleared", log: AppLog.account, type: .info)
                            completion(.failure(AccountSessionRefreshError.expired))
                        }
                    }
                }
            }
        }
    }

    private func beginLogin(completion: @escaping (Result<Void, LoginError>) -> Void) {
        isLoggingOut = false
        sessionGeneration += 1
        isSessionExpired = false
        loginCompletions.append(completion)
        guard !isLoginInProgress else {
            os_log("Login request joined in-flight operation", log: AppLog.account, type: .debug)
            return
        }

        isLoginInProgress = true
        errorMessage = nil
        analyticsLogin = AppAnalytics.begin(.auth, [.operation: "login"])
        DiagnosticLog.record("login_started")
        os_log("Login presentation requested", log: AppLog.account, type: .info)
        provider.login { [weak self] success in
            self?.performOnMain {
                if success {
                    self?.synchronizeCurrentUser()
                    if self?.teamStage != nil { return }
                }
                if self?.isLoginInProgress == true { self?.finishLogin(success: success) }
            }
        }
    }

    private func finishLogin(success: Bool) {
        let result: Result<Void, LoginError>
        if success {
            synchronizeCurrentUser()
            if isLoggedIn {
                result = .success(())
                os_log("Login completed", log: AppLog.account, type: .info)
            } else {
                let error = LoginError.cancelledOrFailed
                errorMessage = error.localizedDescription
                result = .failure(error)
                os_log("Login callback succeeded without a current user", log: AppLog.account, type: .error)
            }
        } else {
            let error: LoginError = isNativeLoginAvailable ? .cancelledOrFailed : .nativeLoginUnavailable
            errorMessage = error.localizedDescription
            result = .failure(error)
            os_log("Login cancelled or failed", log: AppLog.account, type: .info)
        }

        if let analyticsLogin {
            AppAnalytics.record(.auth, [.operation: "login", .operationID: analyticsLogin.id,
                                        .stage: "end", .outcome: success && isLoggedIn ? "success" : "cancelled_or_failed"],
                                continuing: analyticsLogin)
        }
        analyticsLogin = nil
        DiagnosticLog.record("login_completed outcome=\(DiagnosticLog.outcome(result))")
        let completions = loginCompletions
        loginCompletions.removeAll()
        isLoginInProgress = false
        completions.forEach { $0(result) }
    }

    private func completeMandatoryLogin(success: Bool) {
        if success {
            synchronizeCurrentUser()
            if teamStage != nil { return }
            if isLoggedIn {
                isSessionExpired = false
                errorMessage = nil
                DiagnosticLog.record("mandatory_login_completed outcome=success")
                os_log("Mandatory login completed", log: AppLog.account, type: .info)
                return
            }
        }
        DiagnosticLog.record("mandatory_login_completed outcome=failed")
        os_log("Mandatory login did not produce a signed-in user", log: AppLog.account, type: .error)
    }

    func selectTeam(_ id: Int64?) { teamLogin?.choose(id) }

    func retryTeamLogin() {
        guard case .failed = teamStage, let account = teamLogin?.candidate else { return }
        teamLogin?.start(account)
    }

    func leaveFailedTeamLogin() {
        guard case .failed = teamStage else { return }
        teamLogin?.cancel()
        teamStage = nil
        provider.invalidateLocalSession { [weak self] _ in
            guard let self else { return }
            if self.isLoginInProgress { self.finishLogin(success: false) }
        }
    }

    private func synchronizeCurrentUser() {
        guard !isLoggingOut else { return }
        let wasLoggedIn = currentUser != nil
        var next = provider.currentUser
        if let teamLogin {
            let changedEnvironment = loginRevision != AppConfiguration.requestRevision
            loginRevision = AppConfiguration.requestRevision
            if let account = next {
                let key = RemoteAuthService.accountKey(for: account)
                if !changedEnvironment, let currentUser, RemoteAuthService.accountKey(for: currentUser) == key {
                    next?.enterpriseID = currentUser.enterpriseID
                } else if account.usesBrowserSession {
                    teamLogin.cancel()
                    teamStage = nil
                    // Portal already selected the identity before returning the browser callback.
                    next = teamLogin.restoredUser(account)
                } else {
                    if changedEnvironment || teamLogin.candidate.map(RemoteAuthService.accountKey) != key {
                        if wasLoggedIn { currentUser = nil }
                        teamLogin.start(account)
                    }
                    return
                }
            } else {
                teamLogin.cancel()
                teamStage = nil
            }
        }
        currentUser = next
        if currentUser != nil {
            errorMessage = nil
            isSessionExpired = false
        }
        let isNowLoggedIn = currentUser != nil
        if wasLoggedIn != isNowLoggedIn {
            os_log(
                "Login state changed; logged_in=%{public}@",
                log: AppLog.account,
                type: .info,
                isNowLoggedIn ? "true" : "false"
            )
        }
    }

    private func performOnMain(_ action: @escaping () -> Void) {
        if Thread.isMainThread {
            action()
        } else {
            DispatchQueue.main.async(execute: action)
        }
    }
}
