#if !REMOTE_UNIT_TESTS
import AdServices
import CryptoKit
import Foundation

/// Main queue, owned by the consent-gated analytics runtime. No IDFA or advertising SDK.
final class AppleAdsAttribution {
    static let firstOpenKey = "installation.appleAds.firstOpenMS"
    private struct Observation: Encodable {
        let installationId: String
        let firstOpenAt: Int64
        let observedAt: Int64
        let foreground: Bool
        var token: String?
    }
    private struct Receipt: Decodable {
        let code: Int
        let data: Bool?
    }

    private lazy var client = AnalyticsHTTPClient()
    private var request: URLSessionDataTask?
    private var generation = UUID()
    private var sending = false
    private var bearer: String?
    private var authorizedAt: Int64?
    private var pendingKey: String?
    private var linked = false
    private var foregroundAt: Int64?
    private var active = false

    func foreground() {
        active = true
        foregroundAt = Self.now
        deliver()
    }

    func authorize(owner: String, token: String) {
        guard active, !linked, let id = installationId() else { return }
        // A user may switch to the desktop immediately. Reuse the original mobile occurrence
        // on a later business authentication, without persisting a JWT or a raw account ID.
        let digest = SHA256.hash(data: Data((id + ":" + owner).utf8))
        let key = "appleAds.pending." + Data(digest).base64EncodedString()
        let now = Self.now
        let saved = (UserDefaults.standard.object(forKey: key) as? NSNumber)?.int64Value
        let at = saved.flatMap { $0 <= now && $0 >= now - 604_800_000 ? $0 : nil } ?? now
        pendingKey = key
        authorizedAt = at
        if saved != at { UserDefaults.standard.set(at, forKey: key) }
        bearer = token
        deliver()
    }

    private func clearAuthorization() {
        if let pendingKey { UserDefaults.standard.removeObject(forKey: pendingKey) }
        pendingKey = nil
        authorizedAt = nil
        bearer = nil
    }

    func reset(background: Bool, discardPending: Bool = false) {
        if discardPending || !background { clearAuthorization() }
        generation = UUID()
        request?.cancel()
        request = nil
        sending = false
        bearer = nil
        authorizedAt = nil
        linked = false
        if background {
            active = false
            foregroundAt = nil
        } else {
            // Changing accounts can resume a cancelled foreground, but cannot create one.
            deliver()
        }
    }

    private static var now: Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

    private func installationId() -> String? {
        guard RLogPreferences.isEnabled(), UserDefaults.standard.bool(forKey: InstallationConsent.key),
              UserDefaults.standard.object(forKey: Self.firstOpenKey) != nil,
              let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { return nil }
        let environment = AppConfiguration.environment
        let store = AnalyticsInstallationStore(directory: directory.appendingPathComponent("AppleAds-" + environment.rawValue))
        return try? store.load(channel: "app_store").id
    }

    private func deliver() {
        let defaults = UserDefaults.standard
        guard active, !sending, foregroundAt != nil || bearer != nil,
              let first = defaults.object(forKey: Self.firstOpenKey) as? NSNumber,
              let id = installationId() else { return }
        let receipt = "appleAds.receipt." + id
        let resolved = defaults.string(forKey: receipt)
        if resolved == "organic" {
            linked = true
            clearAuthorization()
            return
        }
        let credential = bearer
        // An older login being retried must never count as today's foreground or D1.
        let observation = Observation(installationId: id, firstOpenAt: first.int64Value,
                                      observedAt: authorizedAt ?? foregroundAt ?? Self.now,
                                      foreground: authorizedAt == nil && foregroundAt != nil)
        let stamp = generation
        sending = true
        if resolved == "attributed" {
            send(observation, credential: credential, receipt: receipt, stamp: stamp, attempt: 1)
            return
        }
        // AAAttribution can block. Keep the token in memory only for this short retry sequence.
        fetchToken(observation, credential: credential, receipt: receipt, stamp: stamp, attempt: 1)
    }

    private func fetchToken(_ body: Observation, credential: String?, receipt: String, stamp: UUID, attempt: Int) {
        guard generation == stamp, active, RLogPreferences.isEnabled(),
              UserDefaults.standard.bool(forKey: InstallationConsent.key) else { return }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let token = try? AAAttribution.attributionToken()
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == stamp else { return }
                if let token, !token.isEmpty {
                    var signed = body
                    signed.token = token
                    self.send(signed, credential: credential, receipt: receipt, stamp: stamp, attempt: 1)
                } else if attempt < 3 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
                        self?.fetchToken(body, credential: credential, receipt: receipt, stamp: stamp, attempt: attempt + 1)
                    }
                } else {
                    self.sending = false
                    if self.bearer != credential { self.deliver() }
                }
            }
        }
    }

    private func send(_ body: Observation, credential: String?, receipt: String, stamp: UUID, attempt: Int) {
        guard generation == stamp, active, RLogPreferences.isEnabled(),
              UserDefaults.standard.bool(forKey: InstallationConsent.key) else { return }
        var message = URLRequest(url: AppConfiguration.apiBaseURL.appendingPathComponent("api/attribution/ios/observation"))
        message.httpMethod = "POST"
        message.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let credential { message.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization") }
        message.httpBody = try? JSONEncoder().encode(body)
        request = client.send(message, bodyLimit: 2048) { [weak self] data, response in
            DispatchQueue.main.async {
                guard let self, self.generation == stamp else { return }
                self.request = nil
                if response.succeeded, let data, let result = try? JSONDecoder().decode(Receipt.self, from: data),
                   result.code == 0, let attributed = result.data {
                    UserDefaults.standard.set(attributed ? "attributed" : "organic", forKey: receipt)
                    self.sending = false
                    if body.foreground { self.foregroundAt = nil }
                    if credential != nil { self.linked = true; self.clearAuthorization() }
                    self.deliver() // Login may have completed during the anonymous lookup.
                } else if response.retryable && attempt < 3 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
                        self?.send(body, credential: credential, receipt: receipt, stamp: stamp, attempt: attempt + 1)
                    }
                } else {
                    self.sending = false
                    if response.status == 409 && body.token == nil {
                        UserDefaults.standard.removeObject(forKey: receipt)
                        self.deliver()
                    } else if self.bearer != credential {
                        // Login or a fresh business credential arrived during the failed request.
                        self.deliver()
                    } else if credential != nil {
                        if response.status == 401 { self.clearAuthorization() }
                        self.bearer = nil
                        self.authorizedAt = nil
                    }
                }
            }
        }
    }
}
#endif
