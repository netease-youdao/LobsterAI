import CryptoKit
import Foundation

struct RemoteAPIEnvelope<Value: Decodable>: Decodable {
    let code: Int
    let message: String?
    let data: Value?
}

struct RemoteAPIEnvelopeHeader: Decodable {
    let code: Int
    let message: String?
}

enum RemoteProjectionVersion: Int, Codable, CaseIterable, Comparable {
    case v1 = 1
    case v2 = 2
    case v3 = 3
    case v4 = 4
    case v5 = 5
    case v6 = 6

    var supportsQuestionResponse: Bool { self >= .v5 }

    static func < (lhs: RemoteProjectionVersion, rhs: RemoteProjectionVersion) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

enum RemoteProjectionPolicy {
    // Raise this only after every DTO, reducer, cache, and UI path for the new
    // projection has passed its dedicated compatibility and recovery tests.
    static let supportedVersions: Set<RemoteProjectionVersion> = [.v4, .v5, .v6]

    static func negotiate(
        serverVersions: [Int]?,
        serverCapabilities: [String] = [],
        clientVersions: Set<RemoteProjectionVersion> = supportedVersions
    ) -> RemoteProjectionVersion? {
        let advertised = Set((serverVersions ?? [RemoteProjectionVersion.v1.rawValue]).compactMap(RemoteProjectionVersion.init(rawValue:)))
        var eligible = clientVersions
        if !serverCapabilities.contains("reply_content_v1") { eligible.remove(.v4) }
        if !serverCapabilities.contains("question_response_v1") { eligible.remove(.v5) }
        // Preserve v5 chat features when opting into the additive reader.
        if !serverCapabilities.contains("task_credits_v1")
            || !serverCapabilities.contains("reply_content_v1")
            || !serverCapabilities.contains("question_response_v1") { eligible.remove(.v6) }
        return eligible.intersection(advertised).max()
    }
}

struct CloudFailure: Decodable {
    let code: String
    let message: String
    let businessCode: Int?

    var isBillingRejection: Bool {
        isPersonalCreditLimit || [41606, 41607, 41608, 50203].contains(businessCode ?? 0)
            || ["ENTERPRISE_MEMBER_QUOTA_EXCEEDED", "ENTERPRISE_POOL_EXCEEDED", "ENTERPRISE_CREDITS_EXPIRED",
                "UPSTREAM_BALANCE_INSUFFICIENT", "BILLING_CONTEXT_DENIED"].contains(code)
    }

    var isPersonalCreditLimit: Bool {
        switch businessCode {
        case 40201, 40202: return true
        case nil: return ["FREE_QUOTA_EXCEEDED", "MONTHLY_QUOTA_EXCEEDED"].contains(code)
        default: return false
        }
    }
}

struct RemoteErrorDetails: Decodable {
    var field, currentVersion: String?
    var error: CloudFailure? = nil
    var diagnosticId: String? = nil
    let reason: String?
    let retryable: Bool?
    let retryAfterMs: Int?
    let reasonDetail: String?
    let requestId: String?
    let limitKind: String?
    let limit: Int?
    let current: Int?
    let counts: RemoteMobileConnectionCounts?
    let syncTarget: RemoteSyncTarget?
}

struct RemoteSyncTarget: Codable, Equatable {
    let version: Int
    let dataSpaceId: String
    let dataGeneration: String

    var isValid: Bool {
        guard version == 1,
              !dataSpaceId.isEmpty, dataSpaceId.utf8.count <= 64,
              dataSpaceId.utf8.allSatisfy({ byte in
                  (48...57).contains(byte) || (65...90).contains(byte)
                      || (97...122).contains(byte) || byte == 95 || byte == 45
              }),
              !dataGeneration.isEmpty, dataGeneration.count <= 19,
              dataGeneration.first != "0",
              dataGeneration.utf8.allSatisfy({ (48...57).contains($0) }) else {
            return false
        }
        return true
    }
}

enum RemoteSyncTargetPolicy {
    @discardableResult
    static func validate(capabilities: RemoteCapabilities) throws -> RemoteSyncTarget {
        guard capabilities.capabilities.contains("sync_target_v1"),
              let target = capabilities.syncTarget,
              target.isValid else {
            throw RemoteSyncTargetValidationError.inconsistentTarget
        }
        return target
    }

    static func validate(
        capabilities: RemoteCapabilities,
        registration: RemoteDeviceRegistration
    ) throws {
        guard let discovered = try? validate(capabilities: capabilities),
              let registered = registration.syncTarget,
              discovered.isValid,
              registered.isValid,
              discovered == registered else {
            throw RemoteSyncTargetValidationError.inconsistentTarget
        }
    }
}

private enum RemoteSyncTargetValidationError: LocalizedError {
    case inconsistentTarget

    var errorDescription: String? {
        L10n.source("服务数据身份校验失败，请稍后重试。")
    }
}

struct RemoteCapabilities: Decodable {
    let enabled: Bool
    let protocolVersions: [Int]
    let projectionVersions: [Int]?
    let sessionSyncPolicy: String?
    let capabilities: [String]
    let features: RemoteFeatures
    let limits: RemoteLimits
    let serverTime: String
    let deviceConnectionPolicy: RemoteDeviceConnectionPolicy?
    let mobileConnectionPolicy: RemoteMobileConnectionPolicy?
    let sessionDeletion: RemoteSessionDeletionAvailability?
    let syncTarget: RemoteSyncTarget?

    var supportsProtocolV1: Bool {
        enabled && protocolVersions.contains(1)
    }

    var negotiatedProjectionVersion: RemoteProjectionVersion? {
        guard supportsProtocolV1 else { return nil }
        return RemoteProjectionPolicy.negotiate(
            serverVersions: projectionVersions,
            serverCapabilities: capabilities
        )
    }
}

struct RemoteSessionDeletionAvailability: Decodable, Equatable {
    let available: Bool
    let reason: String?
}

struct RemoteFeatures: Decodable {
    let sessionRead: Bool
    let sessionControl: Bool
    let remoteApproval: Bool
    let textInput: Bool
    let fileUpload: Bool
    let artifactDownload: Bool
    let modelSelection: Bool?
    let artifactPublish: Bool?
    let cloudExecution: Bool
}

struct RemoteLimits: Decodable {
    let desktopLimitScope: String
    let maxRegisteredDesktops: Int
    let maxOnlineDesktops: Int
    let reconnectSlotRetentionSeconds: Int
    let maxSessionSubscriptions: Int
    let maxTextBytes: Int
    let maxWsFrameBytes: Int
    let maxRemoteMessageBytes: Int
    let maxHttpResponseBytes: Int
    let maxPageSize: Int
    let heartbeatIntervalSeconds: Int
    let heartbeatTimeoutSeconds: Int
    let reconcileIntervalSeconds: Int
    let eventRetentionDays: Int
    let maxAgentCatalogItems: Int?
    let maxAgentCatalogBytes: Int?
    let replyContentChunkBytes: Int?
    let maxReplyContentBytes: Int?
}

struct RemoteDeviceRegistrationRequest: Encodable {
    let installationId: String
    let deviceKey: String
    let kind = "mobile"
    let name: String
    let platform = "ios"
    let appVersion: String
    let protocolVersion = 1
}

struct RemoteDeviceRegistration: Codable {
    let deviceId: String
    let userId: String
    let scopeKey: String
    let metadataVersion: String
    let registeredAt: String
    let syncTarget: RemoteSyncTarget?

    var shortLabel: String? {
        // Match the App Connections API's shortLabel for the same registration.
        guard let numericUserId = Int64(userId),
              let data = try? JSONSerialization.data(withJSONObject: [numericUserId, scopeKey, deviceId],
                                                     options: [.withoutEscapingSlashes]) else { return nil }
        return SHA256.hash(data: data).prefix(3).map { String(format: "%02X", $0) }.joined()
    }
}

struct RemoteLocalDeviceIdentity: Codable {
    let installationId: String
    let deviceKey: String
    var registration: RemoteDeviceRegistration?
    // Optional for existing installations. Once paired, Keychain data alone
    // cannot restore the previous device after app data was removed.
    var installMarker: String? = nil

    func matchesInstallation(_ marker: String?) -> Bool {
        guard !installationId.isEmpty, !deviceKey.isEmpty else { return false }
        guard let installMarker else { return true }
        return !installMarker.isEmpty && marker == installMarker
    }

    var credentialHeader: String? {
        guard let registration = registration else { return nil }
        return "\(registration.deviceId).\(deviceKey)"
    }
}

struct RemoteOwnerScope: Equatable {
    let userId: String
    let scopeKey: String
    let mobileDeviceId: String
    let syncTarget: RemoteSyncTarget?

    init(
        userId: String,
        scopeKey: String,
        mobileDeviceId: String,
        syncTarget: RemoteSyncTarget? = nil
    ) {
        self.userId = userId
        self.scopeKey = scopeKey
        self.mobileDeviceId = mobileDeviceId
        self.syncTarget = syncTarget
    }

    var namespaceKey: String {
        let components = [userId, scopeKey, mobileDeviceId] + (syncTarget.map {
            ["sync-target-v\($0.version)", $0.dataSpaceId, $0.dataGeneration]
        } ?? [])
        return components
            .map { "\($0.utf8.count):\($0)" }
            .joined(separator: "|")
    }
}

protocol RemoteRestrictedCacheClearing: AnyObject {
    func clearRemoteData(scope: RemoteOwnerScope)
}

struct RemoteAuthSession: Codable {
    let ownerKey: String
    let accessToken: String
    let refreshToken: String
}

struct RemoteAuthCallbackRequest: Encodable {
    // The server currently issues one-time JWT auth codes only for this source.
    // Identity still comes exclusively from the URS cookie resolved by account-filter.
    let source = "electron"
    let username: String
}

struct RemoteAuthCallbackData: Decodable {
    let authCode: String
}

struct RemoteAuthExchangeRequest: Encodable {
    let authCode: String
}

struct RemoteAuthExchangeData: Decodable {
    let accessToken: String
    let refreshToken: String
    let user: RemoteAuthenticatedUser
}

struct RemoteAuthenticatedUser: Decodable {
    let accountMode: AccountMode?
    let enterpriseId: Int64?
    let userId: String
    let yid: String?
    let nickname: String?
    let avatarUrl: String?
}

struct RemoteAuthRefreshRequest: Encodable {
    let refreshToken: String
}

struct RemoteAuthRefreshData: Decodable {
    let accessToken: String
    let refreshToken: String
}
