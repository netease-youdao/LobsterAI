import CryptoKit
import Foundation
import Security
import os.log

enum RemoteCredentialError: LocalizedError {
    case identityMismatch
    case keychain(OSStatus)
    case randomGeneration(OSStatus)

    var errorDescription: String? {
        switch self {
        case .identityMismatch: return L10n.text("remote.identity.review")
        case .keychain, .randomGeneration:
            return L10n.source("安全凭证初始化失败，请稍后重试。")
        }
    }
}

private final class RemoteKeychainStore {
    private let service = (Bundle.main.bundleIdentifier ?? "com.example.lobsterai") + ".remote"

    func data(for account: String) throws -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else {
            throw RemoteCredentialError.keychain(status)
        }
        return data
    }

    func set(_ data: Data, for account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess { return }
        guard updateStatus == errSecItemNotFound else {
            throw RemoteCredentialError.keychain(updateStatus)
        }
        var insert = query
        attributes.forEach { insert[$0.key] = $0.value }
        let addStatus = SecItemAdd(insert as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw RemoteCredentialError.keychain(addStatus)
        }
    }

    func delete(_ account: String) throws {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw RemoteCredentialError.keychain(status)
        }
    }
}

final class RemoteCredentialStore: RemoteAuthSessionStoring {
    static let shared = RemoteCredentialStore()

    private enum Account {
        // Do not reuse unscoped credentials from builds that defaulted to test.
        static var authSession: String { "auth-session-v2-" + AppConfiguration.environment.rawValue }
        static var devicePrefix: String { "mobile-device-v2-" + AppConfiguration.environment.rawValue + "-" }
    }

    private let keychain = RemoteKeychainStore()
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    func authSession(for ownerKey: String) throws -> RemoteAuthSession? {
        guard let session = try storedSession(), session.ownerKey == ownerKey else { return nil }
        return session
    }

    // Inspect without deleting a different scope's credentials during restoration or a late request.
    func restoredUser(_ account: LoginUser) throws -> LoginUser? {
        guard let session = try storedSession() else { return nil }
        return session.restoredUser(account)
    }

    private func storedSession() throws -> RemoteAuthSession? {
        guard let data = try keychain.data(for: Account.authSession) else { return nil }
        let session: RemoteAuthSession
        do {
            session = try decoder.decode(RemoteAuthSession.self, from: data)
        } catch {
            try keychain.delete(Account.authSession)
            os_log("Discarded invalid remote auth session", log: AppLog.remote, type: .error)
            return nil
        }
        return session
    }

    func save(authSession: RemoteAuthSession) throws {
        try keychain.set(try encoder.encode(authSession), for: Account.authSession)
    }

    func clearAuthSession() {
        do {
            try keychain.delete(Account.authSession)
        } catch {
            os_log("Failed to clear remote auth session", log: AppLog.remote, type: .error)
        }
    }

    private static let deviceLock = NSLock()

    func localDevice(for ownerKey: String) throws -> RemoteLocalDeviceIdentity {
        Self.deviceLock.lock()
        defer { Self.deviceLock.unlock() }
        let account = deviceAccount(ownerKey)
        let markerKey = "remote.install." + account
        let marker = UserDefaults.standard.string(forKey: markerKey)
        if let data = try keychain.data(for: account) {
            guard var existing = try? decoder.decode(RemoteLocalDeviceIdentity.self, from: data),
                  existing.matchesInstallation(marker) else {
                throw RemoteCredentialError.identityMismatch
            }
            if existing.installMarker == nil {
                let token = UUID().uuidString
                existing.installMarker = token
                UserDefaults.standard.set(token, forKey: markerKey)
                try keychain.set(try encoder.encode(existing), for: account)
            }
            return existing
        }
        // A prior marker makes a missing item ambiguous. Never mint a second
        // identity on a transient read failure or a restored backup.
        guard marker == nil else { throw RemoteCredentialError.identityMismatch }

        var randomBytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes)
        guard status == errSecSuccess else {
            throw RemoteCredentialError.randomGeneration(status)
        }
        let identity = RemoteLocalDeviceIdentity(
            installationId: UUID().uuidString.lowercased(),
            deviceKey: Data(randomBytes).base64URLEncodedString(),
            registration: nil,
            installMarker: UUID().uuidString
        )
        try keychain.set(try encoder.encode(identity), for: account)
        UserDefaults.standard.set(identity.installMarker, forKey: markerKey)
        return identity
    }

    func save(localDevice: RemoteLocalDeviceIdentity, ownerKey: String) throws {
        Self.deviceLock.lock()
        defer { Self.deviceLock.unlock() }
        let account = deviceAccount(ownerKey)
        guard let data = try keychain.data(for: account),
              let previous = try? decoder.decode(RemoteLocalDeviceIdentity.self, from: data),
              previous.installationId == localDevice.installationId, previous.deviceKey == localDevice.deviceKey,
              previous.installMarker == localDevice.installMarker,
              localDevice.matchesInstallation(UserDefaults.standard.string(forKey: "remote.install." + account)) else {
            throw RemoteCredentialError.identityMismatch
        }
        try keychain.set(try encoder.encode(localDevice), for: account)
    }

    func resetLocalDevice(for ownerKey: String) throws {
        Self.deviceLock.lock()
        defer { Self.deviceLock.unlock() }
        let account = deviceAccount(ownerKey)
        try keychain.delete(account)
        UserDefaults.standard.removeObject(forKey: "remote.install." + account)
    }

    private func deviceAccount(_ ownerKey: String) -> String {
        let digest = SHA256.hash(data: Data(ownerKey.utf8))
        return Account.devicePrefix + digest.map { String(format: "%02x", $0) }.joined()
    }
}

private extension Data {
    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
