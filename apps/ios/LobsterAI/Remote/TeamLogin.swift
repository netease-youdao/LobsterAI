import Foundation

enum AccountMode: String, Codable {
    case personal, enterprise
}

struct TeamIdentity: Decodable, Identifiable {
    let enterpriseId: Int64
    let enterpriseName: String?
    let enterpriseCode: String?
    let role: String
    var id: Int64 { enterpriseId }
    var name: String {
        if let name = enterpriseName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { return name }
        return L10n.text("team.unnamed", enterpriseCode ?? String(id))
    }
    var isAdministrator: Bool { role == "super_admin" }
    var roleTitle: String { isAdministrator ? L10n.text("team.admin") : L10n.text("team.member") }
}

struct TeamSelection: Encodable {
    let authCode: String
    let enterpriseId: Int64?
    let accountMode: AccountMode

    init(code: String, team: Int64?) {
        authCode = code
        enterpriseId = team
        accountMode = team == nil ? .personal : .enterprise
    }

    struct Response: Decodable {
        let authCode: String
        let accountMode: AccountMode
        let enterpriseId: Int64?
    }

    func matches(_ response: Response) -> Bool {
        !response.authCode.isEmpty && response.accountMode == accountMode && response.enterpriseId == enterpriseId
    }
}

extension RemoteAPIClient {
    @discardableResult
    func selectIdentity(_ selection: TeamSelection,
                        completion: @escaping (Result<String, RemoteAPIError>) -> Void) -> URLSessionDataTask? {
        post(path: "/api/enterprise/identity/select", body: selection) { (result: Result<TeamSelection.Response, RemoteAPIError>) in
            completion(result.flatMap {
                selection.matches($0) ? .success($0.authCode) : .failure(.invalidResponse)
            })
        }
    }
}

/// One interactive login. Keep the one-use code in memory until selection, never publish a provisional user.
final class TeamLogin {
    enum Stage {
        case loading
        case choosing([TeamIdentity])
        case entering([TeamIdentity])
        case failed
    }
    private struct Identities: Decodable {
        struct Personal: Decodable { let userId: Int64 }
        let personal: Personal
        let enterprises: [TeamIdentity]
    }

    private let api: RemoteAPIClient
    private let credentials: RemoteAuthSessionStoring
    private var task: URLSessionDataTask?
    private var pending: (code: String, identities: Identities)?
    private var generation = 0
    private var revision = ""
    private(set) var candidate: LoginUser?
    weak var provider: LoginProviding?
    var update: ((Stage) -> Void)?
    var completed: ((LoginUser) -> Void)?

    init(api: RemoteAPIClient = .shared, credentials: RemoteAuthSessionStoring = RemoteCredentialStore.shared) {
        self.api = api
        self.credentials = credentials
    }

    func restoredUser(_ account: LoginUser) -> LoginUser? {
        try? credentials.restoredUser(account)
    }

    func cancel() {
        generation += 1
        task?.cancel()
        task = nil
        pending = nil
        candidate = nil
    }

    func start(_ user: LoginUser) {
        cancel()
        candidate = user
        revision = AppConfiguration.requestRevision
        update?(.loading)
        requestCode(user, stamp: generation, mayRefresh: true)
    }

    private func requestCode(_ user: LoginUser, stamp: Int, mayRefresh: Bool) {
        task = api.post(path: "/api/auth/callback", body: RemoteAuthCallbackRequest(username: String(user.displayName.prefix(100)))) {
            [weak self] (result: Result<RemoteAuthCallbackData, RemoteAPIError>) in
            guard let self, self.isCurrent(stamp) else { return }
            if case .failure(let error) = result, error.isAccountSessionRejected, mayRefresh, let provider = self.provider {
                provider.refreshAccountSession { [weak self] refreshed in
                    DispatchQueue.main.async {
                        guard let self, self.isCurrent(stamp) else { return }
                        guard case .success = refreshed else { self.fail(); return }
                        self.requestCode(user, stamp: stamp, mayRefresh: false)
                    }
                }
                return
            }
            guard case .success(let value) = result, !value.authCode.isEmpty else { self.fail(); return }
            self.discover(value.authCode, stamp: stamp)
        }
    }

    private func isCurrent(_ stamp: Int) -> Bool {
        guard generation == stamp, revision == AppConfiguration.requestRevision else { return false }
        guard let provider else { return true }
        return provider.currentUser.map(RemoteAuthService.accountKey) == candidate.map(RemoteAuthService.accountKey)
    }

    private func fail() {
        pending = nil
        update?(.failed)
    }

    private func discover(_ code: String, stamp: Int) {
        task = api.get(path: "/api/enterprise/identities", queryItems: [URLQueryItem(name: "authCode", value: code)],
                       accessToken: nil) { [weak self] (result: Result<Identities, RemoteAPIError>) in
            guard let self, self.isCurrent(stamp) else { return }
            guard case .success(let identities) = result, identities.personal.userId > 0,
                  identities.enterprises.allSatisfy({ $0.id > 0 }),
                  Set(identities.enterprises.map(\.id)).count == identities.enterprises.count else {
                self.fail(); return
            }
            self.pending = (code, identities)
            if identities.enterprises.isEmpty { self.choose(nil) }
            else { self.update?(.choosing(identities.enterprises)) }
        }
    }

    func choose(_ id: Int64?) {
        let stamp = generation
        guard isCurrent(stamp), let pending,
              id == nil || pending.identities.enterprises.contains(where: { $0.id == id }) else { return }
        self.pending = nil
        if !pending.identities.enterprises.isEmpty {
            update?(.entering(pending.identities.enterprises))
        }
        let selection = TeamSelection(code: pending.code, team: id)
        task = api.selectIdentity(selection) { [weak self] result in
            guard let self, self.isCurrent(stamp) else { return }
            guard case .success(let code) = result else { self.fail(); return }
            self.exchange(code, userID: pending.identities.personal.userId, selection: selection, stamp: stamp)
        }
    }

    private func exchange(_ code: String, userID: Int64, selection: TeamSelection, stamp: Int) {
        task = api.post(path: "/api/auth/exchange", body: RemoteAuthExchangeRequest(authCode: code)) {
            [weak self] (result: Result<RemoteAuthExchangeData, RemoteAPIError>) in
            guard let self, self.isCurrent(stamp), var user = self.candidate else { return }
            guard case .success(let value) = result, value.user.userId == String(userID),
                  value.user.accountMode == selection.accountMode, value.user.enterpriseId == selection.enterpriseId,
                  !value.accessToken.isEmpty, !value.refreshToken.isEmpty else { self.fail(); return }
            user.enterpriseID = selection.enterpriseId
            do {
                try self.credentials.save(authSession: RemoteAuthSession(ownerKey: RemoteAuthService.ownerKey(for: user),
                    accessToken: value.accessToken, refreshToken: value.refreshToken))
                self.cancel()
                self.completed?(user)
            } catch { self.fail() }
        }
    }
}

extension RemoteAuthSession {
    func restoredUser(_ account: LoginUser) -> LoginUser? {
        var user = account
        let base = RemoteAuthService.accountKey(for: account)
        if ownerKey == base { return user }
        let prefix = base + ":enterprise:"
        guard ownerKey.hasPrefix(prefix), let id = Int64(ownerKey.dropFirst(prefix.count)), id > 0 else { return nil }
        user.enterpriseID = id
        return RemoteAuthService.ownerKey(for: user) == ownerKey ? user : nil
    }

    // Browser login has already exchanged its code. Claims only partition local caches;
    // team membership and management permissions come from authenticated server responses.
    static func browserSession(id: String, access: String, refresh: String) throws -> RemoteAuthSession {
        struct Claims: Decodable {
            let sub: String
            let accountMode: AccountMode?
            let enterpriseId: Int64?
        }
        let parts = access.split(separator: ".")
        guard parts.count == 3 else { throw RemoteAPIError.invalidResponse }
        var payload = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        payload += String(repeating: "=", count: (4 - payload.count % 4) % 4)
        guard let data = Data(base64Encoded: payload), let claims = try? JSONDecoder().decode(Claims.self, from: data),
              claims.sub == id, (claims.accountMode == .enterprise) == (claims.enterpriseId != nil),
              claims.enterpriseId.map({ $0 > 0 }) ?? true else { throw RemoteAPIError.invalidResponse }
        let user = LoginUser(usesBrowserSession: true, enterpriseID: claims.enterpriseId, userID: id,
                             ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
        return RemoteAuthSession(ownerKey: RemoteAuthService.ownerKey(for: user), accessToken: access, refreshToken: refresh)
    }
}
