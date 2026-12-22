import SwiftUI
import os.log

enum DiagnosticLog {
    static func artifactField(_ value: String?) -> String { value ?? "none" }
}

struct LoginUser { let userID: String; var ydUserID: String? = nil }
enum AppConfiguration {
    static let apiBaseURL = URL(string: "https://fixture.invalid")!
    static let requestRevision = "fixture"
}
enum AppLog {
    static let network = OSLog.disabled
    static let renderer = OSLog.disabled
    static let lifecycle = OSLog.disabled
}
struct AnalyticsOperation { func record(stage: String, outcome: String, fields: [RLogField: String] = [:]) {} }
enum AppAnalytics {
    static func record(_ action: RLogAction, _ fields: [RLogField: String] = [:]) {}
    static func begin(_ action: RLogAction, _ fields: [RLogField: String] = [:]) -> AnalyticsOperation { .init() }
    static func invalidateSubscription() {}
    static func reason(_ error: Error) -> String { "fixture" }
}
final class LobsterLegalDocumentPresenter {
    static let shared = LobsterLegalDocumentPresenter()
    func present(url: URL, title: String) {}
}
@MainActor final class FixtureAPI: AppleIAPServing {
    private var refundAllowed = true
    private var consentRevision = 1
    func refundReview(_ change: IAPRefundChange?, user: LoginUser) async throws -> IAPRefundReview {
        if case let .consent(allowed, revision, _)? = change {
            guard revision == String(consentRevision) else { throw IAPError.invalidResponse }
            if refundAllowed != allowed { consentRevision += 1 }
            refundAllowed = allowed
        }
        return .init(policyVersion: 1, consentRevision: String(consentRevision), allowed: refundAllowed,
                     capPercent: 50, offsetsEnabled: true, cases: [])
    }

    private var catalogReads = 0
    private var entitlementReads = 0
    var renewalPhase = 0
    var expiryNetworkRestored = false
    private let expiry = ISO8601DateFormatter().string(from: Date().addingTimeInterval(4))
    func catalog(for user: LoginUser) async throws -> IAPCatalog {
        catalogReads += 1
        if ProcessInfo.processInfo.arguments.contains("--auto-availability") {
            let available = catalogReads >= 3 && !ProcessInfo.processInfo.arguments.contains("--stay-unavailable")
            return .init(environment: "sandbox", products: ["monthly", "advanced"].enumerated().map { index, id in
                var product = IAPProduct(productId: id, productType: "auto_renewable_subscription", displayName: index == 0 ? "标准版" : "进阶版",
                      subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "5000", planId: String(index + 1),
                      mainCreditsPerPeriod: "5000", bonusCreditsPerPeriod: "0", entitlementLevel: index + 1,
                      purchasable: available, unavailableReason: available ? nil : "product_unavailable")
                product.presentation = .init(version: 1, locale: "zh-CN", title: product.displayName, sortOrder: index,
                    recommended: false, recommendationText: nil, bonusBadgeText: "测试套餐权益", subscriptionText: "每月自动续订",
                    credits: .init(mainText: "每月 5,000 积分", bonusText: nil, validityText: "当前订阅周期内有效"),
                    benefits: ["支持顶级模型", "支持图片和视频生成", "每天 200 分钟语音输入", "200 个文件分享（订阅期间有效）",
                               "15 个网站部署（订阅期间有效）", "支持文件分析", "支持联网搜索", "支持多设备同步"].enumerated().map {
                        .init(code: "fixture_\($0.offset)", text: $0.element, tooltip: nil)
                    })
                return product
            })
        }
        if ProcessInfo.processInfo.arguments.contains("--legacy-unknown") {
            let products = reviewOffers.enumerated().map { index, offer in
                IAPProduct(productId: offer.id, productType: "auto_renewable_subscription", displayName: offer.displayName,
                           subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "5000", planId: String(index + 1),
                           mainCreditsPerPeriod: "5000", bonusCreditsPerPeriod: "0", entitlementLevel: index + 1,
                           purchasable: true, unavailableReason: nil)
            }
            return .init(environment: "sandbox", products: products)
        }
        return .init(environment: "sandbox", products: [.init(productId: "monthly", productType: "auto_renewable_subscription",
            displayName: "标准版", subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "5000", planId: "1",
            mainCreditsPerPeriod: "5000", bonusCreditsPerPeriod: "0", entitlementLevel: 1, purchasable: true, unavailableReason: nil)])
    }
    func preflight(product: String, key: UUID, history: IAPPurchaseHistory, user: LoginUser, employeeOffer: IAPEmployeeAction?, grantUpgrade: String?, introTrial: Bool?, declineIntroTrial: Bool) async throws -> IAPPurchasePreflight {
        if ProcessInfo.processInfo.arguments.contains("--persistent-unverified") {
            precondition(history.complete && history.signedTransactions == ["verified-chain", "old-opaque-jws"])
            if ProcessInfo.processInfo.arguments.contains("--invalid-server-proof") {
                throw IAPPreflightIssue.historyRejected
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--checking") { try await Task.sleep(nanoseconds: 30_000_000_000) }
        if ProcessInfo.processInfo.arguments.contains("--delayed-preflight") { try await Task.sleep(nanoseconds: 5_000_000_000) }
        if ProcessInfo.processInfo.arguments.contains("--ownership-review") {
            return .init(eligibility: .init(allowed: false, reason: "OWNERSHIP_REVIEW_REQUIRED", nextAction: "CONTACT_SUPPORT",
                                            checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        }
        if ProcessInfo.processInfo.arguments.contains("--purchase-request-failure") || ProcessInfo.processInfo.arguments.contains("--legacy-unknown") {
            let date = ISO8601DateFormatter()
            return .init(eligibility: .init(allowed: true, reason: nil, nextAction: "PURCHASE",
                                            checkedAt: date.string(from: Date()), validForSeconds: 60),
                         purchaseContext: .init(contextId: "fixture", appAccountToken: UUID(), productId: product,
                                                environment: "sandbox", expiresAt: date.string(from: Date().addingTimeInterval(60))))
        }
        return .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT", nextAction: "SWITCH_ACCOUNT",
                                       checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
    }
    func sync(jws: String, context: String?, user: LoginUser) async throws -> IAPSyncResult {
        guard jws == "current-purchase", ProcessInfo.processInfo.arguments.contains("--restore-active") else { throw IAPError.unavailable }
        return .init(syncId: "current-sync", environment: "sandbox", transactionId: "current", status: "completed",
                     finishAllowed: true, fulfillment: "already_granted", retryAfterSeconds: nil, supportReference: nil)
    }
    func result(id: String, user: LoginUser) async throws -> IAPSyncResult {
        if ProcessInfo.processInfo.arguments.contains("--processing-case"), id == "sync" {
            return .init(syncId: id, environment: "sandbox", transactionId: "transaction", status: "processing",
                         finishAllowed: false, fulfillment: nil, retryAfterSeconds: 30, supportReference: nil)
        }
        if ProcessInfo.processInfo.arguments.contains("--restore-active"), id == "sync" {
            return .init(syncId: id, environment: "sandbox", transactionId: "transaction", status: "needs_support",
                         finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: "SUPPORT-EXAMPLE-0001")
        }
        guard ProcessInfo.processInfo.arguments.contains("--status-completed") else { throw IAPError.unavailable }
        return .init(syncId: "sync", environment: "sandbox", transactionId: "transaction", status: "completed",
                     finishAllowed: true, fulfillment: "expired", retryAfterSeconds: nil, supportReference: nil)
    }
    func entitlements(for user: LoginUser) async throws -> IAPEntitlements {
        entitlementReads += 1
        if ProcessInfo.processInfo.arguments.contains("--renewal-transition") {
            let expired = renewalPhase == 2 && ProcessInfo.processInfo.arguments.contains("--renewal-expired")
            let effective = renewalPhase == 2 && !expired
            let source = IAPEntitlements.Source(sourceId: "apple", provider: "apple", planName: "专业版",
                state: expired ? "expired" : "active", active: !expired, entitlementExpiresAt: expiry,
                autoRenew: !expired, planId: "3", renewalProductId: "monthly", originalTransactionId: "chain", currentPeriodEnd: expiry)
            return .init(environment: "sandbox", membership: .init(active: renewalPhase == 0 || effective,
                effectivePlanName: effective ? "标准版" : nil, credits: .init(remaining: "300"),
                sources: [source], effectivePlanId: effective ? "1" : (renewalPhase == 0 ? "3" : nil)))
        }
        if ProcessInfo.processInfo.arguments.contains("--current-standard") {
            let source = IAPEntitlements.Source(sourceId: "apple", provider: "apple", planName: "Standard", state: "active",
                active: true, entitlementExpiresAt: "2099-01-01T00:00:00Z", autoRenew: true, planId: "1", originalTransactionId: "current-chain")
            return .init(environment: "sandbox", membership: .init(active: true, effectivePlanName: "Standard",
                credits: .init(remaining: "10700"), sources: [source], effectivePlanId: "1"))
        }
        if ProcessInfo.processInfo.arguments.contains("--downgrade-syncing") {
            let source = IAPEntitlements.Source(sourceId: "apple", provider: "apple", planName: "进阶版", state: "active", active: true,
                entitlementExpiresAt: nil, autoRenew: true, planId: "2", renewalProductId: entitlementReads > 1 ? "monthly" : "advanced",
                originalTransactionId: "chain")
            return .init(environment: "sandbox", membership: .init(active: true, effectivePlanName: "进阶版", credits: .init(remaining: "300"),
                sources: [source], effectivePlanId: "2"))
        }
        if ProcessInfo.processInfo.arguments.contains("--expiry-recheck") {
            if entitlementReads == 1 {
                let source = IAPEntitlements.Source(sourceId: "apple", provider: "apple", planName: "标准版", state: "active", active: true,
                    entitlementExpiresAt: expiry, autoRenew: false, planId: "1")
                return .init(environment: "sandbox", membership: .init(active: true, effectivePlanName: "标准版", credits: .init(remaining: "300"),
                    sources: [source], effectivePlanId: "1"))
            }
            if !expiryNetworkRestored { throw URLError(.notConnectedToInternet) }
        }
        return .init(environment: "sandbox", membership: .init(active: false, effectivePlanName: nil, credits: .init(remaining: "300"), sources: []))
    }
}
private let reviewOffers = [
    IAPStoreProduct(id: "standard", displayName: "Standard", subscriptionGroupID: "group", price: 69, currency: "CNY"),
    IAPStoreProduct(id: "advanced", displayName: "Advanced", subscriptionGroupID: "group", price: 99, currency: "CNY"),
    IAPStoreProduct(id: "professional", displayName: "Professional", subscriptionGroupID: "group", price: 199, currency: "CNY"),
    IAPStoreProduct(id: "elite", displayName: "Elite", subscriptionGroupID: "group", price: 699, currency: "CNY")
]

@MainActor private struct UnverifiedReceiptReader: IAPRecoveryReading {
    func read(_ phase: IAPRecoveryPhase, receive: (IAPRecoveryEntry) async throws -> Bool) async throws {
        if phase == .unfinished { _ = try await receive(.unverified) }
    }
}

@MainActor final class FixtureStore: AppleIAPStoring {
    private(set) var historyGeneration = 0
    private var firstCatalogTimeout = ProcessInfo.processInfo.arguments.contains("--first-catalog-timeout")
    private var simulateSlowHistory = ProcessInfo.processInfo.arguments.contains("--slow-first-history")
    private var suspendedHistory: CheckedContinuation<Void, Never>?
    func purchaseHistory(groupID: String) async throws -> IAPHistorySnapshot {
        if ProcessInfo.processInfo.arguments.contains("--persistent-unverified") {
            var evidence = IAPHistoryAccumulator()
            try evidence.addForServerVerification("old-opaque-jws")
            try evidence.add(originalID: "current-chain", signedAt: .distantPast, jws: "verified-chain")
            return try evidence.snapshot(generation: historyGeneration)
        }
        if simulateSlowHistory {
            simulateSlowHistory = false
            let delayed = AppleIAPStore(historyReader: { _ in
                await withCheckedContinuation { self.suspendedHistory = $0 }
                return IAPHistoryAccumulator()
            }, historyTimeoutNanoseconds: 100_000_000)
            return try await delayed.purchaseHistory(groupID: groupID)
        }
        suspendedHistory?.resume()
        suspendedHistory = nil
        let needsSync = ProcessInfo.processInfo.arguments.contains("--empty-history") && historyGeneration == 0
        return .init(history: .init(complete: true, signedTransactions: needsSync ? [] : ["fixture-signed-history"]),
                     generation: historyGeneration)
    }
    func employeeRenewal(productID: String, originalID: String, nextProductID: String) async throws -> IAPEmployeeRenewal {
        throw IAPPreflightIssue.historyNotReady // This fixture has no signed renewal preferences.
    }
    func products(ids: [String]) async throws -> [IAPStoreProduct] {
        if firstCatalogTimeout {
            firstCatalogTimeout = false
            throw IAPStoreReadTimeout()
        }
        if ProcessInfo.processInfo.arguments.contains("--legacy-unknown") { return reviewOffers }
        let standard = IAPStoreProduct(id: "monthly", displayName: "标准版", subscriptionGroupID: "group", price: 69, currency: "CNY")
        return ProcessInfo.processInfo.arguments.contains("--auto-availability")
            ? [standard, .init(id: "advanced", displayName: "进阶版", subscriptionGroupID: "group", price: 99, currency: "CNY")]
            : [standard]
    }
    func purchase(quote: IAPStoreProduct, token: UUID, historyGeneration: Int, eligibilityDeadline: TimeInterval, promotion: IAPSignedPromotion?, introEligibilityJws: String?) async throws -> IAPStorePurchase {
        if ProcessInfo.processInfo.arguments.contains("--purchase-request-failure") {
            throw IAPStoreRequestFailure(underlying: URLError(.networkConnectionLost))
        }
        if ProcessInfo.processInfo.arguments.contains("--legacy-unknown") {
            precondition(quote.id == "elite")
            return .pending
        }
        fatalError("Unexpected purchase in UI fixture")
    }
    func restore() async throws {
        historyGeneration += 1
        if historyGeneration == 1 && ProcessInfo.processInfo.arguments.contains("--first-sync-error") {
            throw NSError(domain: "SKInternalErrorDomain", code: 21)
        }
        precondition(!ProcessInfo.processInfo.arguments.contains("--status-completed"), "Status check must not authenticate with Apple")
    }
    func recover(pendingIDs: Set<String>, _ receive: (IAPTransaction) async -> Void) async throws {
        if historyGeneration > 0, ProcessInfo.processInfo.arguments.contains("--restore-active") {
            await receive(.init(id: "current", productID: "monthly", purchaseDate: Date(), accountToken: nil,
                                jws: "current-purchase", finish: {}, originalID: "current-chain"))
        }
        if ProcessInfo.processInfo.arguments.contains("--read-error-at-entry"), historyGeneration < 2 {
            throw IAPPreflightIssue.historyNotReady
        }
        if ProcessInfo.processInfo.arguments.contains("--persistent-unverified") {
            try await AppleIAPStore(recoveryReader: UnverifiedReceiptReader()).recover(pendingIDs: pendingIDs, receive)
            return
        }
        if ProcessInfo.processInfo.arguments.contains("--legacy-unknown") {
            await receive(.init(id: "old-payment", productID: "elite", purchaseDate: .distantPast,
                                accountToken: nil, jws: "fixture", finish: { fatalError("Unknown transaction must not finish") },
                                originalID: "old-chain"))
        }
        if ProcessInfo.processInfo.arguments.contains("--foreign-restore") {
            await receive(IAPTransaction(id: "foreign", productID: "monthly", purchaseDate: .distantPast,
                accountToken: nil, jws: "fixture", finish: { fatalError("Foreign transaction must not finish") }))
        }
    }
    func listen(_ receive: (IAPTransaction) async -> Void) async {}
}
@main struct PurchaseHarness: App {
    private let api: FixtureAPI
    @StateObject private var model: AppleIAPCoordinator
    @StateObject private var language = AppLanguageStore()
    init() {
        let recovery = try! AppleIAPRecoveryStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/recovery.json"))
        if ProcessInfo.processInfo.arguments.contains("--support") {
            let owner = AppleIAPRecoveryStore.owner(LoginUser(userID: "fixture"))
            try! recovery.change {
                $0.pending["transaction"] = owner
                $0.needsSupport["transaction"] = owner
                $0.confirmations["transaction"] = .init(syncID: "sync", environment: "sandbox")
                $0.supportReferences["transaction"] = "SUPPORT-EXAMPLE-0001"
                $0.supportReasons["transaction"] = "ACCOUNT_OWNERSHIP_CONFLICT"
            }
        }
        let owner = AppleIAPRecoveryStore.owner(LoginUser(userID: "fixture"))
        if ProcessInfo.processInfo.arguments.contains("--processing-case") {
            try! recovery.change {
                $0.pending["transaction"] = owner
                $0.confirmations["transaction"] = .init(syncID: "sync", environment: "sandbox")
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--unconfirmed") {
            try! recovery.change {
                $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, requestFailed: true)
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--approval") {
            try! recovery.change {
                $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, approvalPending: true)
            }
        }
        if ProcessInfo.processInfo.arguments.contains("--foreign-restore") {
            try! recovery.change { $0.transactionOwners["foreign"] = "other-account" }
        }
        if ProcessInfo.processInfo.arguments.contains("--downgrade-syncing") {
            try! recovery.change {
                $0.entitlementRefreshes["finished"] = .init(owner: owner, planID: "1", productID: "monthly", originalID: "chain",
                    environment: "sandbox", downgradeFromPlanID: "2")
            }
        }
        let api = FixtureAPI()
        self.api = api
        _model = StateObject(wrappedValue: AppleIAPCoordinator(api: api, store: FixtureStore(), recovery: recovery,
            readInterval: 0, entitlementRetryDelay: { _ in 30 }, catalogRecheckDelays: [10, 10, 10], expiryRecheckDelays: [0.05, 0.1]))
    }
    var body: some Scene {
        WindowGroup {
            PurchaseView(model: model)
                .overlay(alignment: .topTrailing) {
                    if ProcessInfo.processInfo.arguments.contains("--renewal-transition") {
                        Button("Advance renewal") { api.renewalPhase += 1; model.recheckMembershipStatus() }
                    }
                    if ProcessInfo.processInfo.arguments.contains("--expiry-recheck") {
                        Button("Restore fixture network") { api.expiryNetworkRestored = true }
                    }
                }
                .environmentObject(language)
                .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
                .frame(width: ProcessInfo.processInfo.arguments.contains("--compact") ? 320 : nil,
                       height: ProcessInfo.processInfo.arguments.contains("--compact") ? 568 : nil)
                .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
                .task {
                    language.select(ProcessInfo.processInfo.arguments.contains("--english") ? .english : .simplifiedChinese)
                    model.configure(user: LoginUser(userID: "fixture"))
                    if !ProcessInfo.processInfo.arguments.contains(where: { ["--legacy-unknown", "--support", "--approval", "--foreign-restore", "--unconfirmed", "--auto-availability", "--ownership-review", "--purchase-request-failure", "--empty-history", "--downgrade-syncing", "--expiry-recheck", "--renewal-transition"].contains($0) }) {
                        for _ in 0..<100 {
                            if model.checkoutReady { break }
                            try? await Task.sleep(nanoseconds: 10_000_000)
                        }
                        model.buy("monthly")
                    }
                }
        }
    }
}
