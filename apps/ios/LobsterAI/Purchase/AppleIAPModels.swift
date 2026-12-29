import CryptoKit
import Foundation
import os.log

/// Bounded subscription diagnostics are isolated from high-volume remote-session logs.
enum IAPDiagnostics {
    static func elapsed(since start: TimeInterval) -> Int {
        Int(max(0, ProcessInfo.processInfo.systemUptime - start) * 1000)
    }
    static func record(_ event: String) {
        let uptime = ProcessInfo.processInfo.systemUptime
        #if REMOTE_UNIT_TESTS
        os_log("IAP diagnostic; %{public}@", log: AppLog.network, type: .info, event)
        #else
        DiagnosticLog.record("iap event_uptime=\(uptime) " + event, category: .purchase)
        #endif
    }
}

/// A random, local diagnostic reference follows only this async call chain.
enum IAPDiagnosticContext {
    @TaskLocal static var reference: String?
}

struct IAPRefundReview: Decodable {
    let policyVersion: Int
    let consentRevision: String
    let allowed: Bool
    let capPercent: Int
    let offsetsEnabled: Bool
    let cases: [Item]

    // Older servers cannot distinguish checkout declines from Settings opt-outs.
    var checkoutDefaultSelected: Bool?
    var checkoutConsentSelected: Bool { allowed || consentRevision == "0" || checkoutDefaultSelected == true }

    struct Item: Decodable, Identifiable {
        let id, version, appleOrderId, purchaseAt, refundedAt: String
        let state, reviewState, granted, used, loss, recovered, pending: String
        let refundPercentage: Int?
        let authorized: Bool
        let restrictedUntil: String?

        var hasPending: Bool { (IAPDisplay.nonNegativeDecimal(pending) ?? 0) > 0 }
        var canAppeal: Bool {
            state == "confirmed" && reviewState != "waived" && reviewState != "appealed"
                && (IAPDisplay.nonNegativeDecimal(loss) ?? 0) > 0
        }
    }
}

enum IAPRefundChange {
    enum EntryPoint: String { case purchase, settings }
    case consent(allowed: Bool, revision: String, entryPoint: EntryPoint = .purchase)
    case adjust(item: IAPRefundReview.Item, action: Action, reason: String? = nil)
    enum Action: String { case authorize, pause, appeal }

    func encoded() throws -> (String, Data) {
        switch self {
        case let .consent(allowed, revision, entryPoint):
            return ("refund-review/consent", try JSONSerialization.data(withJSONObject: [
                "allowed": allowed, "consentRevision": revision, "policyVersion": 1,
                "entryPoint": entryPoint.rawValue
            ] as [String: Any]))
        case let .adjust(item, action, reason):
            guard let id = Int64(item.id), id > 0 else { throw IAPError.invalidResponse }
            var body: [String: Any] = ["action": action.rawValue, "version": item.version, "policyVersion": 1]
            if action == .appeal {
                guard let reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      reason.utf16.count <= 200 else { throw IAPError.invalidResponse }
                body["reason"] = reason
            }
            return ("refund-review/cases/" + String(id), try JSONSerialization.data(withJSONObject: body))
        }
    }
}

struct IAPCatalog: Decodable {
    let environment: String
    let products: [IAPProduct]

    // The reference product supplies the storefront price only. It is never a second checkout choice.
    var storeProductIDs: [String] { products.map(\.productId) + products.compactMap(\.employeeRegularProductId) }
}

struct IAPProduct: Decodable {
    let productId: String
    let productType: String
    let displayName: String
    let subscriptionGroupId: String
    let period: String
    let creditsPerPeriod: String
    let planId: String
    let mainCreditsPerPeriod: String
    let bonusCreditsPerPeriod: String
    let entitlementLevel: Int
    let purchasable: Bool
    let unavailableReason: String?
    var referenceMonthlyPriceCny: Decimal? = nil
    var introTrialDays: Int? = nil
    var introTrialCredits: String? = nil
    var introTrialEntry: Bool? = nil
    var introTrialEligible: Bool? = nil
    var grantUpgrade: String? = nil
    var employeeOfferId: String? = nil
    var employeeRegularProductId: String? = nil
    var employeeRegularGroupId: String? = nil
    var presentation: IAPProductPresentation? = nil
    var subscriptionChannelConflict: IAPSubscriptionConflict? = nil
    var purchaseCredits: String? = nil
}

extension IAPProduct {
    enum CodingKeys: String, CodingKey {
        case productId, productType, displayName, subscriptionGroupId, period, creditsPerPeriod, planId
        case mainCreditsPerPeriod, bonusCreditsPerPeriod, entitlementLevel, purchasable, unavailableReason, presentation
        case subscriptionChannelConflict, purchaseCredits, introTrialDays, introTrialCredits, introTrialEntry, employeeOfferId, grantUpgrade
        case employeeRegularProductId, employeeRegularGroupId, referenceMonthlyPriceCny, introTrialEligible
    }
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        productId = try fields.decode(String.self, forKey: .productId)
        productType = try fields.decode(String.self, forKey: .productType)
        displayName = try fields.decode(String.self, forKey: .displayName)
        subscriptionGroupId = try fields.decode(String.self, forKey: .subscriptionGroupId)
        period = try fields.decode(String.self, forKey: .period)
        creditsPerPeriod = try fields.decode(String.self, forKey: .creditsPerPeriod)
        planId = try fields.decode(String.self, forKey: .planId)
        mainCreditsPerPeriod = try fields.decode(String.self, forKey: .mainCreditsPerPeriod)
        bonusCreditsPerPeriod = try fields.decode(String.self, forKey: .bonusCreditsPerPeriod)
        entitlementLevel = try fields.decode(Int.self, forKey: .entitlementLevel)
        purchasable = try fields.decode(Bool.self, forKey: .purchasable)
        unavailableReason = try fields.decodeIfPresent(String.self, forKey: .unavailableReason)
        if let raw = try? fields.decode(String.self, forKey: .referenceMonthlyPriceCny),
           let amount = IAPDisplay.nonNegativeDecimal(raw), amount > 0 {
            referenceMonthlyPriceCny = amount
        }
        introTrialDays = try? fields.decode(Int.self, forKey: .introTrialDays)
        introTrialCredits = try? fields.decode(String.self, forKey: .introTrialCredits)
        introTrialEntry = try fields.decodeIfPresent(Bool.self, forKey: .introTrialEntry)
        introTrialEligible = try fields.decodeIfPresent(Bool.self, forKey: .introTrialEligible)
        grantUpgrade = try fields.decodeIfPresent(String.self, forKey: .grantUpgrade)
        employeeOfferId = try fields.decodeIfPresent(String.self, forKey: .employeeOfferId)
        employeeRegularProductId = try fields.decodeIfPresent(String.self, forKey: .employeeRegularProductId)
        employeeRegularGroupId = try fields.decodeIfPresent(String.self, forKey: .employeeRegularGroupId)
        presentation = try? fields.decode(IAPProductPresentation.self, forKey: .presentation)
        purchaseCredits = try? fields.decode(String.self, forKey: .purchaseCredits)
        subscriptionChannelConflict = try? fields.decode(IAPSubscriptionConflict.self, forKey: .subscriptionChannelConflict)
    }
}

struct IAPSubscriptionConflict: Decodable, Equatable {
    let reason: String
    let channel: String?
    var message: String? = nil
    var retryAfterSeconds: Int? = nil

    static let appleManagementURL = URL(string: "https://apps.apple.com/account/subscriptions")!
    var canManageApple: Bool { reason == "subscription_active" && channel == "apple" }

    func explanation(fallback: String? = nil) -> String {
        let fallbackText = [message, fallback].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty && $0.count <= 500 } ?? L10n.text("iap.error.overlap")
        if let channel = channel, !["web", "apple"].contains(channel) { return fallbackText }
        switch reason {
        case "subscription_active":
            // Retain the existing generic wording for older/null channel values.
            return L10n.text(canManageApple ? "iap.conflict.apple_active" : "iap.error.overlap")
        case "purchase_in_progress": return L10n.text("iap.conflict.in_progress")
        case "payment_conflict": return L10n.text("iap.conflict.payment")
        default: return fallbackText
        }
    }
}

extension IAPSubscriptionConflict {
    enum CodingKeys: String, CodingKey { case reason, channel, message, retryAfterSeconds }
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        reason = try fields.decode(String.self, forKey: .reason)
        channel = try? fields.decode(String.self, forKey: .channel)
        message = try? fields.decode(String.self, forKey: .message)
        retryAfterSeconds = try? fields.decode(Int.self, forKey: .retryAfterSeconds)
    }
}

/// Optional display data never grants purchase eligibility or membership.
struct IAPProductPresentation: Decodable {
    struct Credits: Decodable {
        let mainText: String
        let bonusText: String?
        let validityText: String
    }
    struct Benefit: Decodable {
        let code: String
        let text: String
        let tooltip: String?
    }
    let version: Int
    let locale: String
    let title: String
    let sortOrder: Int
    let recommended: Bool
    let recommendationText: String?
    let bonusBadgeText: String?
    let subscriptionText: String
    let credits: Credits
    let benefits: [Benefit]
    let nextChangeAtEpochMs: Int64?

    var displayValidityText: String {
        switch credits.validityText {
        case "当前订阅周期内有效": return "有效期1个月"
        case "Valid for the current subscription period": return "Valid for 1 month"
        default: return credits.validityText
        }
    }

    var displayCheckInText: String? {
        guard let raw = benefits.first(where: { $0.code == "daily_check_in" })?.text, !raw.isEmpty else { return nil }
        return Self.formatCompactCheckIn(raw, locale: locale)
    }

    var displayBenefits: [Benefit] {
        benefits.filter { $0.code != "daily_check_in" }
    }

    private static func formatCompactCheckIn(_ raw: String, locale: String) -> String {
        if locale.lowercased().hasPrefix("en") {
            if let monthly = firstCapture(in: raw, pattern: #"([0-9,]+)\s+credits\s+for\s+30\s+check-ins"#, caseInsensitive: true) {
                return "Check in for \(monthly) credits per month"
            }
            if let daily = firstCapture(in: raw, pattern: #"Check in daily in the app to claim\s+([0-9,]+)\s+credits"#, caseInsensitive: true) {
                return "Check in daily for \(daily) credits"
            }
            return raw
        }
        if let monthly = firstCapture(in: raw, pattern: #"签到\s*30\s*天共\s*([0-9,]+)\s*积分"#) {
            return "签到得\(monthly)积分每月"
        }
        if let daily = firstCapture(in: raw, pattern: #"每日在客户端签到可领\s*([0-9,]+)\s*积分"#) {
            return "每日签到得\(daily)积分"
        }
        return raw
    }

    private static func firstCapture(in text: String, pattern: String, caseInsensitive: Bool = false) -> String? {
        let options: NSRegularExpression.Options = caseInsensitive ? [.caseInsensitive] : []
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              match.numberOfRanges > 1,
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }
}

struct IAPPurchaseHistory: Codable, Equatable {
    let complete: Bool
    let signedTransactions: [String]
}

struct IAPHistorySnapshot {
    let history: IAPPurchaseHistory
    let generation: Int
    var diagnosticChains: [IAPHistoryChain] = []
    var containsOnlyServerEvidence = false
}

/// Locally verified fields from the signed transaction selected for each preflight entry.
/// These fields are never encoded in the request.
struct IAPHistoryChain {
    let originalID: String
    let accountToken: UUID?
    let expirationDate: Date?
    let revokedOrUpgraded: Bool
    var productID: String? = nil
}

/// One latest verified fact per subscription chain, including expired/delisted SKUs.
struct IAPHistoryAccumulator {
    private var chains: [String: (signedAt: Date, jws: String, diagnostic: IAPHistoryChain)] = [:]
    // A renewal replaces the chain's request entry, but its predecessor is still verified evidence.
    private enum EvidenceIdentity: Hashable {
        case payload(SHA256.Digest)
        case envelope(SHA256.Digest)
    }
    private var verifiedEvidence = Set<EvidenceIdentity>()
    private var pendingEvidence: [SHA256.Digest: EvidenceIdentity] = [:]
    private var originalEnvelopes: [SHA256.Digest: String] = [:]

    /// Only the existing preflight verifier may interpret these original JWS values.
    /// In particular, an unverified original ID must never replace a verified chain.
    mutating func addForServerVerification(_ jws: String) throws {
        guard !jws.isEmpty else { throw IAPPreflightIssue.historyNotReady }
        guard jws.utf8.count <= 256 * 1024 else { throw IAPPreflightIssue.historyTooLarge }
        let identity = Self.identity(jws)
        guard !verifiedEvidence.contains(identity) else { return }
        let digest = SHA256.hash(data: Data(jws.utf8))
        pendingEvidence[digest] = identity
        // Keep a bounded number of full receipts while subsequent verified renewals arrive.
        if originalEnvelopes.count < 8 { originalEnvelopes[digest] = jws }
    }

    private static func identity(_ jws: String) -> EvidenceIdentity {
        if let payload = signedPayload(jws) { return .payload(SHA256.hash(data: Data(payload.utf8))) }
        return .envelope(SHA256.hash(data: Data(jws.utf8)))
    }

    private nonisolated static func signedPayload(_ jws: String) -> Substring? {
        let parts = jws.split(separator: ".", maxSplits: 3, omittingEmptySubsequences: false)
        return parts.count == 3 && !parts[1].isEmpty ? parts[1] : nil
    }

    nonisolated static func sameSignedPayload(_ candidate: String, _ verified: String) -> Bool {
        guard let lhs = signedPayload(candidate), let rhs = signedPayload(verified) else { return false }
        return lhs.utf8.elementsEqual(rhs.utf8)
    }

    mutating func add(originalID: String, signedAt: Date, jws: String, accountToken: UUID? = nil,
                      expirationDate: Date? = nil, revokedOrUpgraded: Bool = false, productID: String? = nil) throws {
        guard !originalID.isEmpty, !jws.isEmpty, jws.utf8.count <= 256 * 1024 else {
            throw IAPPreflightIssue.historyTooLarge
        }
        // A second StoreKit view may supply an authenticated copy of an old payload,
        // even when the signed envelope in the first view has a damaged signature.
        verifiedEvidence.insert(Self.identity(jws))
        if let previous = chains[originalID], previous.signedAt > signedAt { return }
        chains[originalID] = (signedAt, jws, IAPHistoryChain(originalID: originalID, accountToken: accountToken,
            expirationDate: expirationDate, revokedOrUpgraded: revokedOrUpgraded, productID: productID))
        guard chains.count <= 8 else { throw IAPPreflightIssue.historyTooLarge }
    }

    private func unresolvedEnvelopes() throws -> Set<SHA256.Digest> {
        var unresolved = Set<SHA256.Digest>()
        for (digest, identity) in pendingEvidence where !verifiedEvidence.contains(identity) {
            unresolved.insert(digest)
            guard chains.count + unresolved.count <= 8 else { throw IAPPreflightIssue.historyTooLarge }
        }
        return unresolved
    }

    mutating func missingEnvelopes() throws -> Set<SHA256.Digest> {
        let unresolved = try unresolvedEnvelopes()
        originalEnvelopes = originalEnvelopes.filter { unresolved.contains($0.key) }
        return unresolved.subtracting(originalEnvelopes.keys)
    }

    mutating func recoverEnvelope(_ jws: String, missing: inout Set<SHA256.Digest>) {
        let digest = SHA256.hash(data: Data(jws.utf8))
        if missing.remove(digest) != nil { originalEnvelopes[digest] = jws }
    }

    func snapshot(generation: Int) throws -> IAPHistorySnapshot {
        let unresolved = try unresolvedEnvelopes()
        let pending = unresolved.compactMap { originalEnvelopes[$0] }
        guard pending.count == unresolved.count else { throw IAPPreflightIssue.changed }
        let selected = chains.sorted { $0.key < $1.key }
        let signed = selected.map { $0.value.jws } + pending.sorted()
        return .init(history: .init(complete: true, signedTransactions: signed),
                     generation: generation, diagnosticChains: selected.map { $0.value.diagnostic },
                     containsOnlyServerEvidence: selected.isEmpty && !pending.isEmpty)
    }
}

enum IAPEmployeeAction: String, Codable { case trial, redeem }

struct IAPSignedPromotion {
    let id: String
    let compactJWS: String
}

struct IAPPreflightRequest: Encodable {
    let productId: String
    let idempotencyKey: String
    let history: IAPPurchaseHistory
    var employeeOffer: IAPEmployeeAction? = nil
    var grantUpgrade: String? = nil
    var introTrial: Bool? = nil
    var signedAppTransaction: String? = nil
    var declineIntroTrial: Bool? = nil

    func encoded() throws -> Data {
        guard history.complete else { throw IAPPreflightIssue.historyNotReady }
        guard history.signedTransactions.count <= 8,
              history.signedTransactions.allSatisfy({ !$0.isEmpty }) else { throw IAPPreflightIssue.historyTooLarge }
        let data = try JSONEncoder().encode(self)
        guard data.count <= 256 * 1024 else { throw IAPPreflightIssue.historyTooLarge }
        return data
    }
}

struct IAPPurchasePreflight: Decodable {
    struct Eligibility: Decodable {
        let allowed: Bool
        let reason: String?
        let nextAction: String
        let checkedAt: String
        let validForSeconds: Int
    }
    let eligibility: Eligibility
    let purchaseContext: IAPPurchaseContext?

    func contextForPurchase(product: String, environment: String, elapsed: TimeInterval) throws
        -> (context: IAPPurchaseContext, validFor: TimeInterval) {
        guard eligibility.allowed else {
            switch (eligibility.reason, eligibility.nextAction) {
            case ("SUBSCRIPTION_ACCOUNT_CONFLICT", "SWITCH_ACCOUNT"): throw IAPPreflightIssue.accountConflict
            case ("APPLE_GROUP_ACTIVE", "MANAGE_SUBSCRIPTIONS"): throw IAPPreflightIssue.otherGroup
            case ("OWNERSHIP_REVIEW_REQUIRED", "CONTACT_SUPPORT"): throw IAPPreflightIssue.reviewRequired
            case ("HISTORY_NOT_READY", "RETRY_HISTORY"): throw IAPPreflightIssue.historyNotReady
            case ("TRIAL_UNAVAILABLE", "REFRESH_CATALOG"): throw IAPPreflightIssue.changed
            default: throw IAPPreflightIssue.unavailable
            }
        }
        guard eligibility.reason == nil, eligibility.nextAction == "PURCHASE",
              let checkedAt = IAPPurchaseContext.date(eligibility.checkedAt),
              (1...60).contains(eligibility.validForSeconds) else { throw IAPPreflightIssue.unavailable }
        guard let context = purchaseContext, !context.contextId.isEmpty, context.contextId.count <= 64,
              context.productId == product,
              let expiresAt = IAPPurchaseContext.date(context.expiresAt) else {
            throw IAPError.invalidResponse
        }
        guard context.environment == environment else {
            guard ["production", "sandbox"].contains(context.environment) else { throw IAPError.invalidResponse }
            throw IAPPreflightIssue.catalogEnvironmentChanged
        }
        // A replayed context can expire before the new eligibility decision.
        // Both timestamps come from the server. Only elapsed time comes from the device.
        let validFor = min(Double(eligibility.validForSeconds), expiresAt.timeIntervalSince(checkedAt))
        guard elapsed >= 0, elapsed < validFor else { throw IAPPreflightIssue.expired }
        return (context, validFor)
    }
}

enum IAPPreflightIssue: Error, LocalizedError {
    case historyNotReady, historyTooLarge, historyRejected, changed, catalogEnvironmentChanged, expired, accountConflict, reviewRequired, unavailable
    case employeeAccount, renewalChanged, employeeTrialRequired, promotionUnavailable, otherGroup

    var errorDescription: String? {
        let key: String
        switch self {
        case .employeeAccount: key = "iap.employee.account"
        case .otherGroup: key = "iap.employee.switch_other"
        case .employeeTrialRequired: key = "iap.employee.trial_required"
        case .promotionUnavailable: key = "iap.employee.unavailable"
        case .renewalChanged: key = "iap.employee.changed"
        case .historyNotReady: key = "iap.preflight.history_unavailable"
        case .historyTooLarge: key = "iap.preflight.history_limit"
        case .historyRejected: key = "iap.preflight.history_rejected"
        case .changed, .catalogEnvironmentChanged, .expired: key = "iap.preflight.recheck"
        case .accountConflict: key = "iap.preflight.account_conflict"
        case .reviewRequired: key = "iap.preflight.review_required"
        case .unavailable: key = "iap.preflight.unavailable"
        }
        return L10n.text(key)
    }
}

enum IAPSupportReason: String, Codable {
    case accountConflict = "ACCOUNT_OWNERSHIP_CONFLICT"
    case unverified = "OWNERSHIP_UNVERIFIED"
    case verification = "VERIFICATION_REQUIRED"

    var messageKey: String {
        switch self {
        case .accountConflict: return "iap.support.account_conflict"
        case .unverified: return "iap.support.unverified"
        case .verification: return "iap.support.verification"
        }
    }
}

struct IAPPurchaseContext: Decodable {
    let contextId: String
    let appAccountToken: UUID
    let productId: String
    let environment: String
    let expiresAt: String
    var employeeOfferId: String? = nil
    var employeeOfferJws: String? = nil
    var introTrialEligible: Bool? = nil
    var introEligibilityJws: String? = nil

    func validateIntroTrial(_ requested: Bool?) throws {
        guard introTrialEligible == requested else { throw IAPPreflightIssue.changed }
        if requested == false {
            guard let jws = introEligibilityJws, jws.split(separator: ".").count == 3 else {
                throw IAPPreflightIssue.changed
            }
        } else if introEligibilityJws != nil {
            throw IAPPreflightIssue.changed
        }
    }

    // In particular, a response from an older server cannot turn an employee checkout into
    // an ordinary full-price purchase. The compact JWS stays in memory for this request only.
    func signedPromotion(action: IAPEmployeeAction?, expectedID: String?) throws -> IAPSignedPromotion? {
        guard employeeOfferId == expectedID else { throw IAPPreflightIssue.promotionUnavailable }
        switch action {
        case nil:
            guard expectedID == nil, employeeOfferJws == nil else { throw IAPPreflightIssue.promotionUnavailable }
            return nil
        case .trial:
            guard expectedID != nil, employeeOfferJws == nil else { throw IAPPreflightIssue.promotionUnavailable }
            return nil
        case .redeem:
            guard let id = expectedID, !id.isEmpty, let jws = employeeOfferJws,
                  jws.utf8.count <= 8192 else { throw IAPPreflightIssue.promotionUnavailable }
            let parts = jws.split(separator: ".", omittingEmptySubsequences: false)
            guard parts.count == 3, parts.allSatisfy({ !$0.isEmpty }) else { throw IAPPreflightIssue.promotionUnavailable }
            return IAPSignedPromotion(id: id, compactJWS: jws)
        }
    }

    static func date(_ raw: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let fractional = formatter.date(from: raw)
        formatter.formatOptions = [.withInternetDateTime]
        return fractional ?? formatter.date(from: raw)
    }
}

struct IAPSyncResult: Decodable {
    let syncId: String
    let environment: String
    let transactionId: String
    let status: String
    let finishAllowed: Bool
    let fulfillment: String?
    let retryAfterSeconds: Int?
    let supportReference: String?
    var supportReason: String? = nil
    var nextAction: String? = nil

    func permitsFinish(transactionID: String) -> Bool {
        transactionId == transactionID && status == "completed" && finishAllowed
            && ["granted", "already_granted", "expired", "revoked"].contains(fulfillment ?? "")
    }
}

struct IAPEntitlements: Decodable {
    func renewalAfterTrial(environment: String, originalID: String?, planID: String?, productID: String?,
                           trialEnd: Date?, now: Date = Date()) -> Source? {
        guard self.environment == environment, membership.active,
              let originalID, !originalID.isEmpty, let planID, !planID.isEmpty,
              let productID, !productID.isEmpty, let trialEnd, trialEnd <= now else { return nil }
        return membership.sources.first { source in
            guard source.provider == "apple", source.active, source.originalTransactionId == originalID,
                  source.planId == planID, source.currentProductId == productID,
                  let start = source.currentPeriodStart.flatMap(IAPPurchaseContext.date),
                  let end = source.entitlementExpiresAt.flatMap(IAPPurchaseContext.date) else { return false }
            return start >= trialEnd.addingTimeInterval(-1) && start <= now && end > now
        }
    }

    struct Credits: Decodable { let remaining: String }
    struct Membership: Decodable {
        let active: Bool
        let effectivePlanName: String?
        let credits: Credits
        let sources: [Source]
        var effectivePlanId: String? = nil

        var hasMultipleActiveApplePlans: Bool {
            guard active else { return false }
            let chains = sources.filter { $0.provider == "apple" && $0.active }
                .compactMap(\.originalTransactionId).filter { !$0.isEmpty }
            return Set(chains).count > 1
        }

        struct RenewalCheck: Equatable {
            let productID: String
            let originalID: String
            let deadline: Date
        }

        /// The server may publish the renewing source before it selects the new effective period.
        /// Anchor the wait to the server's period dates so repeated reads cannot extend it.
        func renewalCheck(at now: Date) -> RenewalCheck? {
            guard !active, effectivePlanId == nil else { return nil }
            let apple = sources.filter { $0.provider == "apple" && $0.active }
            guard apple.count == 1, let source = apple.first, source.state == "active", source.autoRenew == true,
                  let product = source.renewalProductId, !product.isEmpty,
                  let chain = source.originalTransactionId, !chain.isEmpty else { return nil }
            let boundaries = [source.currentPeriodStart, source.currentPeriodEnd, source.renewalDate, source.entitlementExpiresAt]
                .compactMap { $0.flatMap(IAPPurchaseContext.date) }
            guard let boundary = boundaries.min(by: { abs($0.timeIntervalSince(now)) < abs($1.timeIntervalSince(now)) }),
                  abs(boundary.timeIntervalSince(now)) < 45 else { return nil }
            return RenewalCheck(productID: product, originalID: chain, deadline: boundary.addingTimeInterval(45))
        }

        /// Resolve at display time so a language change also updates cached entitlements.
        var localizedPlanName: String? {
            guard let name = effectivePlanName else { return nil }
            switch name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "标准", "标准版", "standard":
                return L10n.text("purchase.plan.standard")
            case "进阶", "进阶版", "advance", "advanced":
                return L10n.text("purchase.plan.advanced")
            case "专业", "专业版", "pro", "professional":
                return L10n.text("purchase.plan.professional")
            case "卓越", "卓越版", "excellent":
                return L10n.text("purchase.plan.excellent")
            default:
                return name
            }
        }
    }
    struct Upgrade: Decodable, Equatable {
        let transactionId: String
        let productId: String
        let adjustmentCredits: String
        let targets: [String]
        let differenceMilliunits: String?
        let currency: String?
        var settledTotalCredits: String? = nil
        var estimatedAtMs: Int64? = nil

        struct Preview: Equatable {
            let transactionId: String
            let planCredits: Decimal
            let adjustment: Decimal
            var available: Decimal { planCredits + adjustment }

            var summary: String {
                let total = IAPDisplay.credits(NSDecimalNumber(decimal: available).stringValue)
                if adjustment == 0 { return L10n.text("iap.upgrade.even", total) }
                let amount = IAPDisplay.credits(NSDecimalNumber(decimal: abs(adjustment)).stringValue)
                return adjustment > 0 ? L10n.text("iap.upgrade.preview_bonus", amount, total)
                                      : L10n.text("iap.upgrade.preview_freeze", amount, total)
            }
        }

        private func signedDecimal(_ raw: String) -> Decimal? {
            let negative = raw.hasPrefix("-")
            guard let n = IAPDisplay.nonNegativeDecimal(negative ? String(raw.dropFirst()) : raw) else { return nil }
            return negative ? -n : n
        }

        // Only an estimate. The server settles using the signed prices and the usage at upgrade.
        func estimate(for offer: IAPOffer) -> Preview? {
            let price = offer.employeeOffer?.price ?? offer.store.price
            guard targets.contains(offer.id), offer.store.hasCnyPrice, currency == offer.store.currency,
                  let raw = differenceMilliunits, let difference = signedDecimal(raw),
                  price > 0,
                  let rawTotal = offer.purchaseCredits,
                  let total = IAPDisplay.nonNegativeDecimal(rawTotal), total > 0 else { return nil }
            // The recurring catalog total can omit first-month and campaign bonuses.
            var value = abs(difference) * total / (price * 1000)
            guard !value.isNaN else { return nil }
            var rounded = Decimal()
            NSDecimalRound(&rounded, &value, 0, .plain)
            let adjustment = difference < 0 ? -min(total, rounded) : rounded
            return Preview(transactionId: transactionId, planCredits: total, adjustment: adjustment)
        }

        var settledMessage: String? {
            guard let value = signedDecimal(adjustmentCredits), let raw = settledTotalCredits,
                  IAPDisplay.nonNegativeDecimal(raw) != nil else { return nil }
            let total = IAPDisplay.credits(raw)
            if value == 0 { return L10n.text("iap.upgrade.settled_even", total) }
            let formatted = IAPDisplay.credits(NSDecimalNumber(decimal: abs(value)).stringValue)
            return value > 0 ? L10n.text("iap.upgrade.bonus", formatted, total)
                             : L10n.text("iap.upgrade.freeze", formatted, total)
        }
    }

    struct Source: Decodable, Identifiable, Equatable {
        var id: String { sourceId }
        let sourceId: String
        let provider: String
        let planName: String
        let state: String
        let active: Bool
        let entitlementExpiresAt: String?
        let autoRenew: Bool?
        var planId: String? = nil
        var currentProductId: String? = nil
        var renewalProductId: String? = nil
        var renewalDate: String? = nil
        var originalTransactionId: String? = nil
        var currentPeriodEnd: String? = nil
        var currentPeriodStart: String? = nil
        var upgrade: Upgrade? = nil

        // Renewal intent is not an active entitlement. Only a verified active Apple
        // source can describe an upcoming change; web sources and cancelled renewal cannot.
        func schedules(productID: String, planID: String, originalID: String? = nil) -> Bool {
            guard !productID.isEmpty, !planID.isEmpty, provider == "apple", active, autoRenew == true,
                  let currentPlan = planId, !currentPlan.isEmpty, renewalProductId == productID,
                  currentProductId != productID else { return false }
            if currentPlan == planID && (currentProductId ?? "").isEmpty { return false }
            return originalID == nil || originalTransactionId == originalID
        }

        var statusText: String {
            if active {
                if state == "grace_period" { return L10n.text("iap.membership.grace") }
                return L10n.text("iap.membership.active")
            }
            switch state {
            case "expired": return L10n.text("iap.membership.expired")
            case "revoked": return L10n.text("iap.membership.revoked")
            case "billing_retry": return L10n.text("iap.membership.retry")
            default: return L10n.text("iap.membership.inactive")
            }
        }
        var renewalText: String? {
            guard active, let autoRenew = autoRenew else { return nil }
            return L10n.text(autoRenew ? "iap.membership.renewal_on" : "iap.membership.renewal_off")
        }
    }
    let environment: String
    let membership: Membership
}

enum IAPEmployeePrice {
    // Compare StoreKit's actual price. The calculated amount is never shown or submitted for payment.
    static func matches(regular: Decimal, discounted: Decimal, currency: String) -> Bool {
        guard currency == "CNY", discounted > 0, discounted < regular else { return false }
        var target = regular * 7 / 10
        if discounted == target { return true }
        var rounded = Decimal()
        NSDecimalRound(&rounded, &target, 0, .plain)
        return discounted == rounded
    }
}

struct IAPMonthlyPromotion: Equatable {
    let id: String
    let price: Decimal
    let months: Int
    var displayPrice: String { IAPDisplay.cny(price) }
}

/// Snapshot of one verified StoreKit subscription and its signed next renewal, never inferred
/// from membership level, the presence of a purchase context or the purchase sheet returning.
struct IAPEmployeeRenewal: Equatable {
    let productID: String
    let originalID: String
    let currentOfferID: String?
    let nextOfferID: String?
    let isTrial: Bool
    let expiration: Date
    var nextPrice: Decimal? = nil
    var nextCurrency: String? = nil
    var currentPrice: Decimal? = nil
    var currentCurrency: String? = nil

    func applied(_ promotion: IAPMonthlyPromotion, currency: String?) -> Bool {
        currentOfferID == promotion.id && (currentPrice == nil || currentPrice == promotion.price)
            && (currentCurrency == nil || currentCurrency == currency)
    }

    // Older signed renewals may omit price/currency. Never ignore a conflicting quoted amount.
    func confirms(_ promotion: IAPMonthlyPromotion, currency: String?) -> Bool {
        nextOfferID == promotion.id && (nextPrice == nil || nextPrice == promotion.price)
            && (nextCurrency == nil || nextCurrency == currency)
    }

    func canApply(_ promotion: IAPMonthlyPromotion, currency: String?) -> Bool {
        // A subscriber can still have an earlier, price-protected renewal on the ordinary SKU.
        guard nextOfferID == nil, nextCurrency == nil || nextCurrency == currency else { return false }
        return nextPrice.map { $0 > promotion.price } ?? true
    }
}

struct IAPStoreProduct: Identifiable, Equatable {
    let id: String
    let displayName: String
    let subscriptionGroupID: String
    var groupLevel: Int? = nil
    var freeWeek = false
    var price: Decimal
    var currency: String
    var promotions: [IAPMonthlyPromotion] = []

    var hasCnyPrice: Bool { currency == "CNY" && !price.isNaN && price > 0 }
    var displayPrice: String { hasCnyPrice ? IAPDisplay.cny(price) : "—" }
}

struct IAPOffer: Identifiable {
    var id: String { store.id }
    var store: IAPStoreProduct
    let credits: String
    let mainCredits: String
    let bonusCredits: String
    let entitlementLevel: Int
    var purchasable: Bool
    var unavailableReason: String?
    var planId: String? = nil
    var presentation: IAPProductPresentation? = nil
    var subscriptionChannelConflict: IAPSubscriptionConflict? = nil

    var purchaseCredits: String? = nil
    var referenceMonthlyPriceCny: Decimal? = nil
    var employeeOffer: IAPMonthlyPromotion? = nil
    var employeeRegularProduct: IAPStoreProduct? = nil
    var trialEntry = false
    var introTrialEligible = false
    var grantVersion: String? = nil
    var grantUpgrade: Bool { grantVersion != nil }
    var offersStandardTrial: Bool { trialEntry && introTrialEligible && store.freeWeek && purchasable && !grantUpgrade }

    var trialRenewalCredits: String {
        let regular = IAPDisplay.credits(credits)
        guard let purchaseCredits, let first = IAPDisplay.nonNegativeDecimal(purchaseCredits),
              let recurring = IAPDisplay.nonNegativeDecimal(credits), first > recurring else {
            return L10n.text("trial.credits.recurring", regular)
        }
        return L10n.text("trial.credits.first_paid", IAPDisplay.credits(purchaseCredits), regular)
    }

    var title: String { presentation?.title ?? store.displayName }
    var isEmployee: Bool { employeeOffer != nil || employeeRegularProduct != nil }
    var regularPrice: String { employeeRegularProduct?.displayPrice ?? store.displayPrice }
    var storeProducts: [IAPStoreProduct] { [store] + [employeeRegularProduct].compactMap { $0 } }
    var otherGroupOccupied: Bool { unavailableReason == "apple_group_renewing" || unavailableReason == "apple_group_active" }
    var displayPrice: String {
        guard store.hasCnyPrice else { return referenceMonthlyPriceCny.map(IAPDisplay.cny) ?? "—" }
        return employeeOffer?.displayPrice ?? store.displayPrice
    }
    func matchesProduct(_ other: IAPOffer) -> Bool {
        store == other.store && planId == other.planId && employeeOffer == other.employeeOffer
            && employeeRegularProduct == other.employeeRegularProduct
    }

    func matchesCheckout(_ other: IAPOffer) -> Bool {
        matchesProduct(other) && grantVersion == other.grantVersion && purchaseCredits == other.purchaseCredits
            && introTrialEligible == other.introTrialEligible && trialEntry == other.trialEntry
    }

    static func intersect(_ catalog: IAPCatalog, _ products: [IAPStoreProduct]) -> [IAPOffer] {
        var seen = Set<String>()
        return catalog.products.enumerated().compactMap { index, item -> (Int, IAPOffer)? in
            guard item.period == "P1M", item.productType == "auto_renewable_subscription",
                  !item.planId.isEmpty,
                  let total = IAPDisplay.nonNegativeDecimal(item.creditsPerPeriod),
                  let main = IAPDisplay.nonNegativeDecimal(item.mainCreditsPerPeriod),
                  let bonus = IAPDisplay.nonNegativeDecimal(item.bonusCreditsPerPeriod), total == main + bonus,
                  seen.insert(item.productId).inserted,
                  let product = products.first(where: { $0.id == item.productId && $0.subscriptionGroupID == item.subscriptionGroupId }) else { return nil }
            var promotion: IAPMonthlyPromotion?
            if product.hasCnyPrice, let id = item.employeeOfferId, !id.isEmpty,
               let candidate = product.promotions.first(where: { $0.id == id && $0.months == 12 }),
               IAPEmployeePrice.matches(regular: product.price, discounted: candidate.price, currency: product.currency) {
                promotion = candidate
            }
            var reference: IAPStoreProduct?
            let staff = item.employeeRegularProductId != nil || item.employeeRegularGroupId != nil
            if staff {
                guard item.employeeOfferId == nil else { return nil }
                if let regularID = item.employeeRegularProductId, !regularID.isEmpty, regularID != product.id,
                   let group = item.employeeRegularGroupId, !group.isEmpty, group != product.subscriptionGroupID,
                   let regular = products.first(where: { $0.id == regularID && $0.subscriptionGroupID == group }),
                   product.hasCnyPrice, regular.hasCnyPrice,
                   IAPEmployeePrice.matches(regular: regular.price, discounted: product.price, currency: product.currency) {
                    reference = regular
                }
            }
            let offerMissing = (item.employeeOfferId != nil && promotion == nil) || (staff && reference == nil)
            var unavailableReason = item.unavailableReason
            if !product.hasCnyPrice && (item.purchasable || unavailableReason == nil || unavailableReason == "product_unavailable") {
                unavailableReason = "cny_price_unavailable"
            } else if item.purchasable && offerMissing {
                unavailableReason = "employee_offer_unavailable"
            }
            // Do not advertise a trial or sell it as a full month against a server without trial fulfillment.
            if product.freeWeek && item.introTrialEligible != false {
                guard item.introTrialEligible == true else { return nil }
                guard item.introTrialDays == 7, let credits = item.introTrialCredits,
                      IAPDisplay.nonNegativeDecimal(credits) == 1000 else { return nil }
            }
            return (index, IAPOffer(store: product, credits: item.creditsPerPeriod,
                            mainCredits: item.mainCreditsPerPeriod, bonusCredits: item.bonusCreditsPerPeriod,
                            entitlementLevel: item.entitlementLevel,
                            purchasable: item.purchasable && product.hasCnyPrice && !offerMissing,
                            unavailableReason: unavailableReason, planId: item.planId,
                            presentation: item.presentation?.version == 1 ? item.presentation : nil,
                            subscriptionChannelConflict: item.subscriptionChannelConflict,
                            purchaseCredits: item.purchaseCredits,
                            referenceMonthlyPriceCny: item.referenceMonthlyPriceCny,
                            employeeOffer: promotion, employeeRegularProduct: reference,
                            trialEntry: item.introTrialEligible == true && item.introTrialEntry == true,
                            introTrialEligible: item.introTrialEligible == true,
                            grantVersion: item.grantUpgrade))
        }.sorted {
            let left = $0.1.presentation?.sortOrder ?? 0
            let right = $1.1.presentation?.sortOrder ?? 0
            return left == right ? $0.0 < $1.0 : left < right
        }.map { $0.1 }
    }

    var unavailableMessage: String? {
        guard !purchasable else { return nil }
        switch unavailableReason {
        case "subscription_overlap": return subscriptionChannelConflict?.explanation() ?? L10n.text("iap.error.overlap")
        case "employee_offer_unavailable", "employee_product_unavailable": return L10n.text("iap.employee.unavailable")
        case "apple_group_renewing": return L10n.text("iap.employee.switch_renewing")
        case "apple_group_active": return L10n.text("iap.employee.switch_active")
        case "apple_group_pending": return L10n.text("iap.employee.switch_pending")
        case "grant_not_higher": return L10n.text("iap.grant.higher_only")
        case "cny_price_unavailable": return L10n.text("iap.error.cny_price_unavailable")
        case "product_unavailable": return L10n.text("iap.error.product_unavailable")
        default: return L10n.text("iap.error.unavailable")
        }
    }
}

struct IAPPurchaseFeedback: Identifiable {
    enum Kind: Equatable { case success, scheduledChange, employeeTrial, employeeRenewal, failure, preflightBlocked, ownershipReviewRequired, subscriptionConflict, unconfirmed, restoreResult, restoreFailure, restoreAccountConflict }
    let id = UUID()
    let kind: Kind
    let message: String
    var canManageApple = false
    var trialProductID: String? = nil
    var confirmsPurchase: Bool { kind == .success || kind == .scheduledChange || kind == .employeeTrial || kind == .employeeRenewal }

    static func unverifiedEmployeeRenewal() -> Self {
        .init(kind: .unconfirmed, message: L10n.text("iap.employee.unverified"), canManageApple: true)
    }
}

enum IAPDisplay {
    static func cny(_ value: Decimal) -> String {
        value.formatted(.currency(code: "CNY").presentation(.narrow)
            .precision(.fractionLength(0...2)).locale(Locale(identifier: "zh_CN")))
    }
    static func nonNegativeDecimal(_ raw: String) -> Decimal? {
        guard !raw.isEmpty, raw.utf8.count <= 64, raw.utf8.allSatisfy({ (48...57).contains($0) || $0 == 46 }),
              raw.filter({ $0 == "." }).count <= 1,
              let value = Decimal(string: raw, locale: Locale(identifier: "en_US_POSIX")),
              !value.isNaN, value >= 0 else { return nil }
        return value
    }

    static func credits(_ raw: String, locale: Locale = L10n.locale) -> String {
        guard let value = nonNegativeDecimal(raw) else { return "—" }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 6
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "—"
    }

    static func date(_ raw: String, locale: Locale = L10n.locale, timeZone: TimeZone = .current,
                     includeSeconds: Bool = false) -> String? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var date = parser.date(from: raw)
        if date == nil {
            parser.formatOptions = [.withInternetDateTime]
            date = parser.date(from: raw)
        }
        guard let date = date else { return nil }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.dateStyle = .medium
        formatter.timeStyle = includeSeconds ? .medium : .short
        return formatter.string(from: date)
    }
}

enum IAPError: LocalizedError {
    case unavailable, paymentsUnavailable, invalidResponse, verification, ownership, storage
    case server(Int, Int, Int?)
    case subscriptionConflict(IAPSubscriptionConflict?, String?)
    var errorDescription: String? {
        let key: String
        switch self {
        case .subscriptionConflict(let conflict, let fallback):
            return (conflict ?? IAPSubscriptionConflict(reason: "unknown", channel: nil)).explanation(fallback: fallback)
        case .unavailable, .paymentsUnavailable: key = "iap.error.unavailable"
        case .invalidResponse: key = "iap.error.response"
        case .verification: key = "iap.error.verification"
        case .ownership: key = "iap.error.ownership"
        case .storage: key = "iap.error.storage"
        case .server(let status, let code, _):
            if status == 401 || [401, 40100, 40101].contains(code) { key = "iap.error.login" }
            else if code == 42205 { key = "iap.error.overlap" }
            else if code == 42211 { key = "iap.error.personal" }
            else if code == 42203 { key = "iap.error.ownership" }
            else if code == 42202 { key = "iap.error.environment" }
            else if code == 42200 { key = "iap.error.product_unavailable" }
            else if code == 42213 { key = "iap.error.disabled" }
            else if status == 429 || code == 42209 { key = "iap.error.rate" }
            else if status == 404 || [42210, 42212].contains(code) { key = "iap.error.unavailable" }
            else { key = "iap.error.response" }
        }
        return L10n.text(key)
    }
}
