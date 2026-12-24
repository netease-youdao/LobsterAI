import CryptoKit
import Foundation
import Security
import os.log

enum RemoteCredentialError: LocalizedError {
    case keychain(OSStatus)
    case randomGeneration(OSStatus)

    var errorDescription: String? {
        switch self {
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

    func localDevice(for ownerKey: String) throws -> RemoteLocalDeviceIdentity {
        let account = deviceAccount(ownerKey)
        if let data = try keychain.data(for: account) {
            do {
                return try decoder.decode(RemoteLocalDeviceIdentity.self, from: data)
            } catch {
                try keychain.delete(account)
                os_log("Discarded invalid remote device credential", log: AppLog.remote, type: .error)
            }
        }

        var randomBytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes)
        guard status == errSecSuccess else {
            throw RemoteCredentialError.randomGeneration(status)
        }
        let identity = RemoteLocalDeviceIdentity(
            installationId: UUID().uuidString.lowercased(),
            deviceKey: Data(randomBytes).base64URLEncodedString(),
            registration: nil
        )
        try save(localDevice: identity, ownerKey: ownerKey)
        return identity
    }

    func save(localDevice: RemoteLocalDeviceIdentity, ownerKey: String) throws {
        try keychain.set(try encoder.encode(localDevice), for: deviceAccount(ownerKey))
    }

    func resetLocalDevice(for ownerKey: String) throws {
        try keychain.delete(deviceAccount(ownerKey))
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
