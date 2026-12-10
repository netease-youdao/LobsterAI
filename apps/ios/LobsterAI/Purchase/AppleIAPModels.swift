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

struct IAPCatalog: Decodable {
    let environment: String
    let products: [IAPProduct]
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
    var presentation: IAPProductPresentation? = nil
    var subscriptionChannelConflict: IAPSubscriptionConflict? = nil

}

extension IAPProduct {
    enum CodingKeys: String, CodingKey {
        case productId, productType, displayName, subscriptionGroupId, period, creditsPerPeriod, planId
        case mainCreditsPerPeriod, bonusCreditsPerPeriod, entitlementLevel, purchasable, unavailableReason, presentation
        case subscriptionChannelConflict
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
        presentation = try? fields.decode(IAPProductPresentation.self, forKey: .presentation)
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

struct IAPPreflightRequest: Encodable {
    let productId: String
    let idempotencyKey: String
    let history: IAPPurchaseHistory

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
            case ("OWNERSHIP_REVIEW_REQUIRED", "CONTACT_SUPPORT"): throw IAPPreflightIssue.reviewRequired
            case ("HISTORY_NOT_READY", "RETRY_HISTORY"): throw IAPPreflightIssue.historyNotReady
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

    var errorDescription: String? {
        let key: String
        switch self {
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
    struct Source: Decodable, Identifiable {
        var id: String { sourceId }
        let sourceId: String
        let provider: String
        let planName: String
        let state: String
        let active: Bool
        let entitlementExpiresAt: String?
        let autoRenew: Bool?
        var planId: String? = nil
        var renewalProductId: String? = nil
        var renewalDate: String? = nil
        var originalTransactionId: String? = nil
        var currentPeriodEnd: String? = nil
        var currentPeriodStart: String? = nil

        // Renewal intent is not an active entitlement. Only a verified active Apple
        // source can describe an upcoming change; web sources and cancelled renewal cannot.
        func schedules(productID: String, planID: String, originalID: String? = nil) -> Bool {
            guard !productID.isEmpty, !planID.isEmpty, provider == "apple", active, autoRenew == true,
                  let currentPlan = planId, !currentPlan.isEmpty, currentPlan != planID,
                  renewalProductId == productID else { return false }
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

struct IAPStoreProduct: Identifiable {
    let id: String
    let displayName: String
    let displayPrice: String
    let subscriptionGroupID: String
    var groupLevel: Int? = nil
}

struct IAPOffer: Identifiable {
    var id: String { store.id }
    let store: IAPStoreProduct
    let credits: String
    let mainCredits: String
    let bonusCredits: String
    let entitlementLevel: Int
    var purchasable: Bool
    var unavailableReason: String?
    var planId: String? = nil
    var presentation: IAPProductPresentation? = nil
    var subscriptionChannelConflict: IAPSubscriptionConflict? = nil

    var title: String { presentation?.title ?? store.displayName }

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
            return (index, IAPOffer(store: product, credits: item.creditsPerPeriod,
                            mainCredits: item.mainCreditsPerPeriod, bonusCredits: item.bonusCreditsPerPeriod,
                            entitlementLevel: item.entitlementLevel,
                            purchasable: item.purchasable, unavailableReason: item.unavailableReason, planId: item.planId,
                            presentation: item.presentation?.version == 1 ? item.presentation : nil,
                            subscriptionChannelConflict: item.subscriptionChannelConflict))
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
        case "product_unavailable": return L10n.text("iap.error.product_unavailable")
        default: return L10n.text("iap.error.unavailable")
        }
    }
}

struct IAPPurchaseFeedback: Identifiable {
    enum Kind: Equatable { case success, scheduledChange, failure, preflightBlocked, ownershipReviewRequired, subscriptionConflict, unconfirmed, restoreResult, restoreFailure, restoreAccountConflict }
    let id = UUID()
    let kind: Kind
    let message: String
    var canManageApple = false
    var confirmsPurchase: Bool { kind == .success || kind == .scheduledChange }
}

enum IAPDisplay {
    static func price(_ value: Decimal, style: Decimal.FormatStyle.Currency, original: String) -> String {
        var valueToRound = value
        var integer = Decimal()
        NSDecimalRound(&integer, &valueToRound, 0, .plain)
        // Only hide zero fractional digits; preserve Apple's formatting for fractional prices.
        guard value == integer else { return original }
        return value.formatted(style.precision(.fractionLength(0)))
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

    static func date(_ raw: String, locale: Locale = L10n.locale, timeZone: TimeZone = .current) -> String? {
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
        formatter.timeStyle = .short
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
