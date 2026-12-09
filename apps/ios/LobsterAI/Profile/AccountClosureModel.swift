import Combine
import Foundation

struct AccountClosureRisk: Decodable {
    let name: String
    let tips: [String]
    private let icon: String?

    private enum CodingKeys: String, CodingKey { case name, tips, icon }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        name = try fields.decode(String.self, forKey: .name)
        tips = try fields.decode([String].self, forKey: .tips)
        // Artwork is optional even when an upstream icon has an unexpected type.
        icon = try? fields.decode(String.self, forKey: .icon)
    }

    var iconURL: URL? {
        guard let icon, let url = URL(string: icon), url.scheme?.lowercased() == "https",
              let host = url.host, !host.isEmpty else { return nil }
        return url
    }

    static func decodeList(_ data: Data) throws -> [Self] {
        struct Envelope: Decodable {
            let code: Int
            let data: [AccountClosureRisk]
        }
        let response = try JSONDecoder().decode(Envelope.self, from: data)
        guard response.code == 0, !response.data.isEmpty,
              response.data.allSatisfy({ !$0.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }) else {
            throw AccountClosureError.unavailable
        }
        return response.data
    }
}

enum AccountClosureError: LocalizedError {
    case unavailable, hasBalance, accountChanged, sessionExpired
    var errorDescription: String? {
        switch self {
        case .sessionExpired: return L10n.text("login.session.expired")
        case .unavailable: return L10n.text("closure.network_error")
        case .hasBalance: return L10n.text("closure.balance_error")
        case .accountChanged: return L10n.text("closure.changed_error")
        }
    }
    static func validate(_ data: Data) throws {
        struct Response: Decodable { let code: Int }
        let response = try JSONDecoder().decode(Response.self, from: data)
        if response.code == 2005 { throw AccountClosureError.hasBalance }
        guard response.code == 0 else { throw AccountClosureError.unavailable }
    }
}

struct LobsterClosureEligibility {
    let hasCredits: Bool
    let hasSubscription: Bool
    var reasonKey: String? {
        if hasCredits && hasSubscription { return "closure.lobster_both_reason" }
        if hasCredits { return "closure.lobster_credits_reason" }
        if hasSubscription { return "closure.lobster_subscription_reason" }
        return nil
    }
    init(credits: Decimal, status: String) throws {
        guard credits >= 0, ["active", "free", "expired", "cancelled"].contains(status) else {
            throw AccountClosureError.unavailable
        }
        hasCredits = credits > 0
        hasSubscription = status == "active"
    }

    static func fetch(user: LoginUser, completion: @escaping (Result<Self, Error>) -> Void) {
        fetch(user: user, refresh: false, completion: completion)
    }
    private static func fetch(user: LoginUser, refresh: Bool, completion: @escaping (Result<Self, Error>) -> Void) {
        struct Summary: Decodable { let totalCreditsRemaining: Decimal }
        struct Subscription: Decodable { let subscriptionStatus: String }
        func finish(_ result: Result<Self, Error>) {
            if case .failure(let error) = result, let apiError = error as? RemoteAPIError,
               apiError.requiresProfileAuthentication, !refresh {
                fetch(user: user, refresh: true, completion: completion)
            } else { completion(result) }
        }
        let tokenReady: (Result<String, Error>) -> Void = { token in
            switch token {
            case .failure(let error): completion(.failure(error))
            case .success(let token):
                RemoteAPIClient.shared.get(path: "/api/user/profile-summary", accessToken: token,
                    additionalHeaders: ["Cache-Control": "no-cache"]) { (result: Result<Summary, RemoteAPIError>) in
                    switch result {
                    case .failure(let error): finish(.failure(error))
                    case .success(let summary):
                        RemoteAPIClient.shared.get(path: "/api/subscription", accessToken: token,
                            additionalHeaders: ["Cache-Control": "no-cache"]) { (result: Result<Subscription, RemoteAPIError>) in
                            finish(result.mapError { $0 as Error }.flatMap { subscription in
                                Result { try Self(credits: summary.totalCreditsRemaining, status: subscription.subscriptionStatus) }
                            })
                        }
                    }
                }
            }
        }
        if refresh { RemoteAuthService.shared.refreshAccessToken(for: user, completion: tokenReady) }
        else { RemoteAuthService.shared.accessToken(for: user, completion: tokenReady) }
    }
}

final class AccountClosureModel: ObservableObject {
    enum Phase { case loading, ready, blocked, submitting, success, failed }
    @Published private(set) var phase: Phase = .loading
    @Published private(set) var risks: [AccountClosureRisk] = []
    @Published var accepted = false
    @Published var needsAgreement = false
    @Published var message: String?
    @Published private(set) var lobsterEligibility: LobsterClosureEligibility?
    @Published private(set) var sharedAccountBlocked = false
    private var loadGeneration = 0
    private let fetchEligibility: (LoginUser, @escaping (Result<LobsterClosureEligibility, Error>) -> Void) -> Void
    private let client: LoginClient
    private let owner: String?

    init(client: LoginClient, fetchEligibility: @escaping (LoginUser, @escaping (Result<LobsterClosureEligibility, Error>) -> Void) -> Void = LobsterClosureEligibility.fetch) {
        self.fetchEligibility = fetchEligibility
        self.client = client
        owner = client.currentUser.map(RemoteAuthService.ownerKey)
    }

    func load() {
        guard isCurrentOwner else { message = AccountClosureError.accountChanged.localizedDescription; phase = .failed; return }
        guard phase != .submitting else { return }
        loadGeneration += 1
        let generation = loadGeneration
        lobsterEligibility = nil
        sharedAccountBlocked = false
        risks = []
        phase = .loading
        DiagnosticLog.record("account_closure_precheck_start")
        client.checkAccountClosure { [weak self] result in
            guard let self, self.loadGeneration == generation else { return }
            guard self.isCurrentOwner else { self.message = AccountClosureError.accountChanged.localizedDescription; self.phase = .failed; return }
            do {
                let data = try result.get()
                let envelope = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                let code = (envelope?["code"] as? NSNumber)?.stringValue ?? "absent"
                DiagnosticLog.record("account_closure_precheck_response code=\(code) data_array=\(envelope?["data"] is [Any]) bytes=\(data.count)")
                self.risks = try AccountClosureRisk.decodeList(data)
                DiagnosticLog.record("account_closure_precheck_decoded")
                guard let user = self.client.currentUser else { throw AccountClosureError.accountChanged }
                self.fetchEligibility(user) { [weak self] result in
                    guard let self, self.loadGeneration == generation else { return }
                    guard self.isCurrentOwner else { self.message = AccountClosureError.accountChanged.localizedDescription; self.phase = .failed; return }
                    switch result {
                    case .success(let eligibility): self.lobsterEligibility = eligibility; self.phase = .ready
                    case .failure(let error): self.recordFailure(stage: "eligibility", error: error); self.message = AccountClosureError.unavailable.localizedDescription; self.phase = .failed
                    }
                }
            } catch { self.recordFailure(stage: "precheck", error: error); self.message = (error as? AccountClosureError ?? .unavailable).localizedDescription; self.phase = .failed }
        }
    }

    func canConfirm() -> Bool {
        guard phase == .ready else { return false }
        guard isCurrentOwner else { message = AccountClosureError.accountChanged.localizedDescription; phase = .failed; return false }
        guard accepted else { needsAgreement = true; message = L10n.text("closure.accept_error"); return false }
        guard lobsterEligibility != nil else { message = AccountClosureError.unavailable.localizedDescription; return false }
        guard lobsterEligibility?.reasonKey == nil else { phase = .blocked; return false }
        return true
    }

    func submit() {
        guard canConfirm() else { return }
        message = nil
        needsAgreement = false
        phase = .submitting
        guard let user = client.currentUser else { phase = .failed; return }
        fetchEligibility(user) { [weak self] result in
            guard let self else { return }
            guard self.isCurrentOwner else { self.message = AccountClosureError.accountChanged.localizedDescription; self.phase = .failed; return }
            switch result {
            case .failure: self.phase = .ready; self.message = AccountClosureError.unavailable.localizedDescription
            case .success(let eligibility):
                self.lobsterEligibility = eligibility
                if eligibility.reasonKey != nil { self.phase = .blocked; return }
                self.performClose()
            }
        }
    }

    private func performClose() {
        client.closeAccount { [weak self] result in
            guard let self else { return }
            switch result {
            case .success: self.phase = .success
            case .failure(let error):
                if case AccountClosureError.hasBalance = error { self.sharedAccountBlocked = true; self.phase = .blocked }
                else { self.phase = .ready; self.message = (error as? AccountClosureError)?.localizedDescription ?? AccountClosureError.unavailable.localizedDescription }
            }
        }
    }

    private func recordFailure(stage: String, error: Error) {
        let failure = error as NSError
        let domain = DiagnosticLog.artifactField(failure.domain.replacingOccurrences(of: ".", with: "_"))
        DiagnosticLog.record("account_closure_failed stage=\(stage) domain=\(domain) code=\(failure.code)")
        if case DecodingError.keyNotFound(_, _) = error {
            DiagnosticLog.record("account_closure_decode_failure kind=missing_key")
        } else if error is DecodingError {
            DiagnosticLog.record("account_closure_decode_failure kind=invalid_value")
        }
    }

    private var isCurrentOwner: Bool {
        owner != nil && owner == client.currentUser.map(RemoteAuthService.ownerKey)
    }
}
