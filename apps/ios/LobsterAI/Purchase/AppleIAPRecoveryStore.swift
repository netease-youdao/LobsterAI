import Foundation
import CryptoKit

/// Only ownership/retry metadata and support references are saved. StoreKit retains the unfinished signed transactions.
/// Account logout deliberately does not erase this metadata or transfer it to another owner.
@MainActor final class AppleIAPRecoveryStore {
    struct Intent: Codable {
        let product: String
        let key: UUID
        var awaitingApple: Bool
        var employeeOffer: IAPEmployeeAction? = nil
        var grantVersion: String? = nil
        var introTrial: Bool? = nil
        var createdAt = Date()
        // Absent in older files. A real Ask to Buy result must remain protected,
        // even if an older subscription currently grants the same entitlement.
        var approvalPending: Bool? = nil
        // Explicit thrown purchase request; absent legacy records remain ambiguous.
        var requestFailed: Bool? = nil
        // Verified StoreKit result rejected by this attempt's account-token check.
        // Audit only: never grants ownership or permission to finish the transaction.
        var rejectedTransactionID: String? = nil
    }
    struct Confirmation: Codable, Equatable { let syncID: String; let environment: String }
    /// Non-blocking audit trail after a user-requested, verified empty sandbox restore.
    /// This is not evidence of ownership, fulfillment, or StoreKit finish.
    struct ArchivedSandboxSupport: Codable, Equatable {
        let owner: String
        let confirmation: Confirmation
        let supportReference: String?
        let supportReason: String
        let archivedAt: Date
    }
    /// A terminal, server-confirmed purchase whose account read model has not caught up.
    /// This record never grants access or finishes a transaction.
    struct EntitlementRefresh: Codable, Equatable {
        let owner: String
        let planID: String
        let productID: String
        let originalID: String?
        let environment: String
        var downgradeFromPlanID: String? = nil
        var downgradePeriodEnd: String? = nil
    }
    struct State: Codable {
        var tokenOwners: [String: String] = [:]
        var transactionOwners: [String: String] = [:]
        var intents: [String: Intent] = [:]
        var pending: [String: String] = [:]
        var needsSupport: [String: String] = [:]
        // References belong to the transaction's needsSupport owner and confirmation.
        // Older recovery files omit this display-only metadata.
        var supportReferences: [String: String] = [:]
        var supportReasons: [String: String] = [:]
        var confirmations: [String: Confirmation] = [:]
        // Only previously owned, already-finished transactions undergoing a fresh state check.
        // Missing in older files means unknown: retain the purchase protection until verified.
        var historicalChecks: [String: String] = [:]
        // Server-confirmed delivery with a fresh entitlement read, awaiting only StoreKit finish.
        // Keep pending + confirmation so late Apple delivery is checked again before finish.
        var awaitingStoreFinish: [String: String] = [:]
        var entitlementRefreshes: [String: EntitlementRefresh] = [:]
        var archivedSandboxSupport: [String: ArchivedSandboxSupport] = [:]
        func canQueryStatus(for id: String, owner: String) -> Bool {
            pending[id] == owner && confirmations[id] != nil && awaitingStoreFinish[id] != owner
        }
        init() {}
        private enum CodingKeys: String, CodingKey { case tokenOwners, transactionOwners, intents, pending, needsSupport, supportReferences, supportReasons, confirmations, historicalChecks, awaitingStoreFinish, archivedSandboxSupport, entitlementRefreshes }
        init(from decoder: Decoder) throws {
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            tokenOwners = try fields.decodeIfPresent([String: String].self, forKey: .tokenOwners) ?? [:]
            transactionOwners = try fields.decodeIfPresent([String: String].self, forKey: .transactionOwners) ?? [:]
            intents = try fields.decodeIfPresent([String: Intent].self, forKey: .intents) ?? [:]
            pending = try fields.decodeIfPresent([String: String].self, forKey: .pending) ?? [:]
            needsSupport = try fields.decodeIfPresent([String: String].self, forKey: .needsSupport) ?? [:]
            // Display-only metadata must not make payment recovery unreadable.
            supportReferences = (try? fields.decodeIfPresent([String: String].self, forKey: .supportReferences)) ?? [:]
            supportReasons = (try? fields.decodeIfPresent([String: String].self, forKey: .supportReasons)) ?? [:]
            confirmations = try fields.decodeIfPresent([String: Confirmation].self, forKey: .confirmations) ?? [:]
            historicalChecks = try fields.decodeIfPresent([String: String].self, forKey: .historicalChecks) ?? [:]
            awaitingStoreFinish = try fields.decodeIfPresent([String: String].self, forKey: .awaitingStoreFinish) ?? [:]
            entitlementRefreshes = (try? fields.decodeIfPresent([String: EntitlementRefresh].self, forKey: .entitlementRefreshes)) ?? [:]
            archivedSandboxSupport = try fields.decodeIfPresent([String: ArchivedSandboxSupport].self, forKey: .archivedSandboxSupport) ?? [:]
        }
    }
    private let url: URL
    private(set) var state: State
    init(url: URL) throws {
        self.url = url
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            state = State()
            return
        }
        do {
            state = try JSONDecoder().decode(State.self, from: data)
        } catch is DecodingError {
            // Preserve the original bytes for recovery. Rebuild from StoreKit and the
            // account APIs after an incompatible or damaged local file is encountered.
            let archive = url.deletingLastPathComponent()
                .appendingPathComponent("recovery-unreadable-\(UUID().uuidString).json")
            try FileManager.default.moveItem(at: url, to: archive)
            state = State()
            IAPDiagnostics.record("recovery_file_archived")
        }
    }
    static func owner(_ user: LoginUser, base: URL = AppConfiguration.apiBaseURL) -> String {
        let identity = user.ydUserID.flatMap { $0.isEmpty ? nil : $0 } ?? user.userID
        return SHA256.hash(data: Data("\(base.absoluteString)|\(identity)".utf8)).map { String(format: "%02x", $0) }.joined()
    }
    func change(_ update: (inout State) throws -> Void) throws {
        var next = state
        try update(&next)
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(next).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            var directory = url.deletingLastPathComponent()
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try directory.setResourceValues(values)
            state = next
        } catch {
            IAPDiagnostics.record("recovery_write_failed")
            throw error
        }
    }
    func owner(of transaction: IAPTransaction) -> String? {
        state.transactionOwners[transaction.id] ?? transaction.accountToken.flatMap { state.tokenOwners[$0.uuidString] }
    }

    func conflictsWithRecoveryOwner(_ transaction: IAPTransaction, owner: String) -> Bool {
        if let knownOwner = self.owner(of: transaction), knownOwner != owner { return true }
        let id = transaction.id
        guard let pendingOwner = state.pending[id], pendingOwner != owner else { return false }
        // A bare pending entry records who tried to sync, even if the request timed out.
        // Keep account-specific cases and previously confirmed delivery work with their owner.
        return state.confirmations[id] != nil || state.needsSupport[id] != nil
            || state.awaitingStoreFinish[id] != nil || state.historicalChecks[id] != nil
    }
}
