import CryptoKit
import StoreKit
import os.log

struct IAPTransaction {
    let id: String
    let productID: String
    let purchaseDate: Date
    let accountToken: UUID?
    let jws: String
    let finish: () async -> Void
    var needsFinish = true
    var originalID: String? = nil
    var expirationDate: Date? = nil
    var revokedOrUpgraded = false
    var isFreeTrial = false
}

// Only errors thrown by Product.purchase, never verification errors or task cancellation.
struct IAPStoreRequestFailure: Error { let underlying: Error }

enum IAPStorePurchase { case success(IAPTransaction), pending, cancelled }

@MainActor protocol AppleIAPStoring {
    var historyGeneration: Int { get }
    func purchaseHistory(groupID: String) async throws -> IAPHistorySnapshot
    func employeeRenewal(productID: String, originalID: String, nextProductID: String) async throws -> IAPEmployeeRenewal
    func products(ids: [String]) async throws -> [IAPStoreProduct]
    func purchase(quote: IAPStoreProduct, token: UUID, historyGeneration: Int, eligibilityDeadline: TimeInterval, promotion: IAPSignedPromotion?, introEligibilityJws: String?) async throws -> IAPStorePurchase
    func restore() async throws
    /// Only returns evidence after verifying the app's sandbox environment and an
    /// entirely empty Apple history. A missing/unsupported proof must never reset state.
    func emptySandboxHistoryGeneration() async throws -> Int?
    func recover(pendingIDs: Set<String>, _ receive: (IAPTransaction) async -> Void) async throws
    func listen(_ receive: (IAPTransaction) async -> Void) async
}

extension AppleIAPStoring {
    func emptySandboxHistoryGeneration() async throws -> Int? { nil }
}

struct IAPStoreReadTimeout: Error {}

enum IAPRecoveryPhase { case unfinished, current, history }
enum IAPRecoveryEntry {
    case verified(IAPTransaction)
    case unrelated
    case unverified
}

/// Back-pressure and early stopping are preserved; an invalid item is data, not an aborted scan.
@MainActor protocol IAPRecoveryReading {
    func read(_ phase: IAPRecoveryPhase, receive: (IAPRecoveryEntry) async throws -> Bool) async throws
}

@MainActor final class StoreKitRecoveryReader: IAPRecoveryReading {
    private let timeoutNanoseconds: UInt64
    init(timeoutNanoseconds: UInt64) { self.timeoutNanoseconds = timeoutNanoseconds }

    func read(_ phase: IAPRecoveryPhase, receive: (IAPRecoveryEntry) async throws -> Bool) async throws {
        switch phase {
        case .unfinished: try await enumerate(Transaction.unfinished, receive: receive)
        case .current: try await enumerate(Transaction.currentEntitlements, receive: receive)
        case .history: try await enumerate(Transaction.all, receive: receive)
        }
    }
    func enumerate<S: AsyncSequence>(_ sequence: S, receive: (IAPRecoveryEntry) async throws -> Bool) async throws
        where S.Element == VerificationResult<Transaction> {
        var iterator = sequence.makeAsyncIterator()
        // Bound only the StoreKit read. Server confirmation and delivery run outside the timer.
        while let result = try await AppleIAPStore.withStoreKitTimeout(timeoutNanoseconds,
            timeoutEvent: "apple_scan_timeout", timeoutError: IAPStoreReadTimeout(), operation: { try await iterator.next() }) {
            try Task.checkCancellation()
            let entry: IAPRecoveryEntry
            switch result {
            case .verified(let value) where value.productType == .autoRenewable:
                entry = .verified(try AppleIAPStore.transaction(result))
            case .verified: entry = .unrelated
            case .unverified: entry = .unverified
            }
            if try await !receive(entry) { break }
        }
    }
}

@MainActor final class AppleIAPStore: AppleIAPStoring {
    private var loaded: [String: (product: Product, quote: IAPStoreProduct)] = [:]
    private(set) var historyGeneration = 0
    private let recoveryReader: IAPRecoveryReading
    private let syncWithApple: @MainActor () async throws -> Void
    private let syncTimeoutNanoseconds: UInt64
    private let historyReader: (@MainActor (String) async throws -> IAPHistoryAccumulator)?
    private var recoverySawUnverifiedEntry = false
    private let historyTimeoutNanoseconds: UInt64

    private let readTimeoutNanoseconds: UInt64
    private let productReader: ([String]) async throws -> [Product]

    init(recoveryReader: IAPRecoveryReading? = nil,
         syncWithApple: @escaping @MainActor () async throws -> Void = { try await AppStore.sync() },
         syncTimeoutNanoseconds: UInt64 = 60_000_000_000,
         historyReader: (@MainActor (String) async throws -> IAPHistoryAccumulator)? = nil,
         historyTimeoutNanoseconds: UInt64 = 10_000_000_000,
         readTimeoutNanoseconds: UInt64 = 15_000_000_000,
         productReader: @escaping ([String]) async throws -> [Product] = { try await Product.products(for: $0) }) {
        self.readTimeoutNanoseconds = readTimeoutNanoseconds
        self.productReader = productReader
        self.recoveryReader = recoveryReader ?? StoreKitRecoveryReader(timeoutNanoseconds: readTimeoutNanoseconds)
        self.syncWithApple = syncWithApple
        self.syncTimeoutNanoseconds = syncTimeoutNanoseconds
        self.historyReader = historyReader
        self.historyTimeoutNanoseconds = historyTimeoutNanoseconds
    }

    func purchaseHistory(groupID: String) async throws -> IAPHistorySnapshot {
        guard !groupID.isEmpty else { throw IAPPreflightIssue.historyNotReady }
        let generation = historyGeneration
        let includeRecovery = recoverySawUnverifiedEntry
        // The reference product is in the regular group. Its period may still be active
        // after cancellation, and billing retry can outlive the latest paid transaction.
        let otherGroup = loaded.values.first { $0.quote.subscriptionGroupID != groupID }?.product.subscription
        let history = try await Self.withStoreKitTimeout(historyTimeoutNanoseconds, timeoutEvent: "apple_history_timeout") { [historyReader] in
            if let historyReader { return try await historyReader(groupID) }
            if let otherGroup {
                for status in try await otherGroup.status {
                    guard case .verified = status.transaction, case .verified = status.renewalInfo else {
                        throw IAPPreflightIssue.historyNotReady
                    }
                    guard status.state == .expired || status.state == .revoked else { throw IAPPreflightIssue.otherGroup }
                }
            }
            return try await Self.readHistory(groupID: groupID, includeRecovery: includeRecovery)
        }
        try Task.checkCancellation()
        guard generation == historyGeneration else { throw IAPPreflightIssue.changed }
        return try history.snapshot(generation: generation)
    }

    // A system read can stay suspended after cancellation. Each attempt has its own
    // continuation, so timing out releases its caller and late results cannot reach a retry.
    fileprivate static func withStoreKitTimeout<Value>(_ nanoseconds: UInt64, timeoutEvent: String, timeoutError: Error = IAPPreflightIssue.historyNotReady,
                                             operation: @escaping @MainActor () async throws -> Value) async throws -> Value {
        try Task.checkCancellation()
        let stream = AsyncThrowingStream<Value, Error> { continuation in
            let work = Task {
                do {
                    let value = try await operation()
                    try Task.checkCancellation()
                    continuation.yield(value)
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            let timeout = Task {
                do { try await Task.sleep(nanoseconds: nanoseconds) }
                catch { return }
                IAPDiagnostics.record(timeoutEvent)
                continuation.finish(throwing: timeoutError)
            }
            continuation.onTermination = { _ in
                work.cancel()
                timeout.cancel()
            }
        }
        var iterator = stream.makeAsyncIterator()
        let result = try await iterator.next()
        try Task.checkCancellation()
        guard let result else { throw IAPPreflightIssue.historyNotReady }
        return result
    }

    private nonisolated static func readHistory(groupID: String, includeRecovery: Bool) async throws -> IAPHistoryAccumulator {
        var accumulator = IAPHistoryAccumulator()
        if includeRecovery {
            // Re-read the sources that produced the partial scan. Never reuse a receipt
            // captured under a previous Apple account or silently lose an unfinished item.
            try await collectHistory(Transaction.unfinished, groupID: groupID, into: &accumulator)
            try await collectHistory(Transaction.currentEntitlements, groupID: groupID, into: &accumulator)
        }
        try await collectHistory(Transaction.all, groupID: groupID, into: &accumulator)
        var missing = try accumulator.missingEnvelopes()
        if !missing.isEmpty {
            // Only re-read exact original envelopes that survived reconciliation but
            // exceeded the in-memory receipt buffer on the first pass.
            if includeRecovery {
                try await recoverEnvelopes(Transaction.unfinished, missing: &missing, into: &accumulator)
                try await recoverEnvelopes(Transaction.currentEntitlements, missing: &missing, into: &accumulator)
            }
            try await recoverEnvelopes(Transaction.all, missing: &missing, into: &accumulator)
            guard missing.isEmpty else { throw IAPPreflightIssue.changed }
        }
        return accumulator
    }

    private nonisolated static func recoverEnvelopes(_ transactions: Transaction.Transactions, missing: inout Set<SHA256.Digest>,
                                                     into accumulator: inout IAPHistoryAccumulator) async throws {
        guard !missing.isEmpty else { return }
        for await result in transactions {
            try Task.checkCancellation()
            accumulator.recoverEnvelope(result.jwsRepresentation, missing: &missing)
            if missing.isEmpty { break }
        }
    }

    private nonisolated static func collectHistory(_ transactions: Transaction.Transactions, groupID: String,
                                                   into accumulator: inout IAPHistoryAccumulator) async throws {
        for await result in transactions {
            try Task.checkCancellation()
            let transaction: Transaction
            let jws: String
            switch result {
            case .verified(let verified):
                transaction = verified
                jws = result.jwsRepresentation
            case .unverified(let hint, let reason):
                // Device binding cannot be independently checked by the server.
                guard reason != .invalidDeviceVerification else { throw IAPPreflightIssue.historyNotReady }
                let original = result.jwsRepresentation
                if reason == .invalidSignature,
                   let latest = await Transaction.latest(for: hint.productID),
                   case .verified(let verified) = latest, IAPHistoryAccumulator.sameSignedPayload(original, latest.jwsRepresentation) {
                    // The product ID was only a lookup hint. Use the verified copy in full.
                    transaction = verified
                    jws = latest.jwsRepresentation
                } else {
                    try accumulator.addForServerVerification(original)
                    continue
                }
            }
            guard transaction.productType == .autoRenewable else { continue }
            // Include live cross-group evidence for server preflight, never expired unrelated history.
            if transaction.subscriptionGroupID != groupID {
                guard transaction.revocationDate == nil, !transaction.isUpgraded,
                      (transaction.expirationDate ?? .distantFuture) > Date() else { continue }
            }
            try accumulator.add(originalID: String(transaction.originalID), signedAt: transaction.signedDate,
                                jws: jws, accountToken: transaction.appAccountToken,
                                expirationDate: transaction.expirationDate,
                                revokedOrUpgraded: transaction.revocationDate != nil || transaction.isUpgraded, productID: transaction.productID)
        }
    }

    func products(ids: [String]) async throws -> [IAPStoreProduct] {
        let products = try await Self.withStoreKitTimeout(readTimeoutNanoseconds, timeoutEvent: "apple_products_timeout",
                                                           timeoutError: IAPStoreReadTimeout()) { [productReader] in
            try await productReader(ids)
        }
        #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
        if AppConfiguration.environment == .test {
            Task {
                let country = await Storefront.current?.countryCode ?? "unknown"
                for product in products {
                    let intro = product.subscription?.introductoryOffer
                    IAPDiagnostics.record("store_quote storefront=\(country) currency=\(product.priceFormatStyle.currencyCode) price=\(product.price) free_intro=\(intro?.paymentMode == .freeTrial)")
                }
            }
        }
        #endif
        var results: [(product: Product, quote: IAPStoreProduct)] = []
        for product in products {
            guard product.type == .autoRenewable, let subscription = product.subscription,
                  subscription.subscriptionPeriod.unit == .month, subscription.subscriptionPeriod.value == 1 else { continue }
            let currency = product.priceFormatStyle.currencyCode
            var freeWeek = false
            if currency == "CNY", let intro = subscription.introductoryOffer, intro.paymentMode == .freeTrial,
               intro.periodCount == 1, (intro.period.unit == .week && intro.period.value == 1 ||
                                       intro.period.unit == .day && intro.period.value == 7) {
                freeWeek = try await Self.withStoreKitTimeout(readTimeoutNanoseconds, timeoutEvent: "apple_intro_timeout",
                                                             timeoutError: IAPStoreReadTimeout()) {
                    await subscription.isEligibleForIntroOffer
                }
            }
            let level: Int?
            if #available(iOS 16.4, *) { level = subscription.groupLevel > 0 ? subscription.groupLevel : nil }
            else { level = nil }
            let promotions = subscription.promotionalOffers.compactMap { offer -> IAPMonthlyPromotion? in
                guard currency == "CNY", let id = offer.id, offer.type == .promotional, offer.paymentMode == .payAsYouGo,
                      offer.period.unit == .month, offer.period.value == 1 else { return nil }
                return IAPMonthlyPromotion(id: id, price: offer.price, months: offer.periodCount)
            }.sorted { $0.id < $1.id }
            let quote = IAPStoreProduct(id: product.id, displayName: product.displayName,
                                       subscriptionGroupID: subscription.subscriptionGroupID, groupLevel: level,
                                       freeWeek: freeWeek, price: product.price, currency: currency,
                                       promotions: promotions)
            results.append((product, quote))
        }
        loaded = Dictionary(uniqueKeysWithValues: results.map { ($0.product.id, $0) })
        return results.map { $0.quote }
    }

    func employeeRenewal(productID: String, originalID: String, nextProductID: String) async throws -> IAPEmployeeRenewal {
        guard let subscription = loaded[productID]?.product.subscription else { throw IAPPreflightIssue.changed }
        let statuses = try await Self.withStoreKitTimeout(readTimeoutNanoseconds, timeoutEvent: "apple_renewal_timeout") {
            try await subscription.status
        }
        for status in statuses {
            guard status.state == .subscribed, case .verified(let transaction) = status.transaction,
                  case .verified(let renewal) = status.renewalInfo,
                  transaction.productID == productID, String(transaction.originalID) == originalID,
                  transaction.ownershipType == .purchased, transaction.revocationDate == nil, !transaction.isUpgraded,
                  let end = transaction.expirationDate, end > Date(),
                  renewal.originalTransactionID == transaction.originalID,
                  renewal.currentProductID == productID, renewal.willAutoRenew,
                  renewal.autoRenewPreference == nextProductID else { continue }
            let currentType: Transaction.OfferType?, nextType: Transaction.OfferType?
            let currentID: String?, nextID: String?
            if #available(iOS 17.2, *) {
                currentType = transaction.offer?.type
                currentID = transaction.offer?.id
            } else {
                currentType = transaction.offerType
                currentID = transaction.offerID
            }
            if #available(iOS 18.0, *) {
                nextType = renewal.offer?.type
                nextID = renewal.offer?.id
            } else {
                nextType = renewal.offerType
                nextID = renewal.offerID
            }
            // Never replace a different scheduled offer, even if the plan ID did not change.
            guard (nextType == nil && nextID == nil) || (nextType == .promotional && nextID != nil) else {
                throw IAPPreflightIssue.renewalChanged
            }
            let currency: String?, currentCurrency: String?
            if #available(iOS 16.0, *) {
                currency = renewal.currency?.identifier
                currentCurrency = transaction.currency?.identifier
            } else {
                currency = nil
                currentCurrency = nil
            }
            return IAPEmployeeRenewal(productID: productID, originalID: originalID,
                                      currentOfferID: currentType == .promotional ? currentID : nil,
                                      nextOfferID: nextID, isTrial: Self.isFreeTrial(transaction),
                                      expiration: end, nextPrice: renewal.renewalPrice, nextCurrency: currency,
                                      currentPrice: transaction.price, currentCurrency: currentCurrency)
        }
        throw IAPPreflightIssue.renewalChanged
    }

    func purchase(quote: IAPStoreProduct, token: UUID, historyGeneration: Int, eligibilityDeadline: TimeInterval,
                  promotion: IAPSignedPromotion? = nil, introEligibilityJws: String? = nil) async throws -> IAPStorePurchase {
        guard historyGeneration == self.historyGeneration else { throw IAPPreflightIssue.changed }
        guard ProcessInfo.processInfo.systemUptime < eligibilityDeadline else { throw IAPPreflightIssue.expired }
        guard AppStore.canMakePayments else { throw IAPError.paymentsUnavailable }
        // A passive catalog refresh can complete while the server is signing this offer.
        guard quote.hasCnyPrice, let entry = loaded[quote.id], entry.quote == quote else { throw IAPPreflightIssue.changed }
        let product = entry.product
        let started = ProcessInfo.processInfo.systemUptime
        IAPDiagnostics.record("apple_request_start")
        defer { IAPDiagnostics.record("apple_request_end elapsed_ms=\(IAPDiagnostics.elapsed(since: started))") }
        let result: Product.PurchaseResult
        // A storefront change invalidates the displayed CNY quote, including ordinary subscriptions.
        var options: Set<Product.PurchaseOption> = [.appAccountToken(token), .onStorefrontChange { _ in false }]
        if let introEligibilityJws {
            options.insert(.introductoryOfferEligibility(compactJWS: introEligibilityJws))
        }
        if let promotion {
            guard quote.promotions.contains(where: { $0.id == promotion.id }) else {
                throw IAPPreflightIssue.promotionUnavailable
            }
            options.formUnion(Product.PurchaseOption.promotionalOffer(promotion.id, compactJWS: promotion.compactJWS))
        }
        do { result = try await product.purchase(options: options) }
        catch {
            IAPDiagnostics.record("apple_purchase_error " + IAPStoreErrorDiagnostics.fields(error))
            if case StoreKitError.userCancelled = error { return .cancelled }
            if let purchaseError = error as? Product.PurchaseError {
                // Only explicit rejections can safely end an unpaid attempt.
                switch purchaseError {
                case .ineligibleForOffer, .invalidOfferIdentifier, .invalidOfferPrice, .invalidOfferSignature, .missingOfferParameters:
                    if promotion != nil { throw IAPPreflightIssue.promotionUnavailable }
                case .productUnavailable, .purchaseNotAllowed, .invalidQuantity:
                    IAPDiagnostics.record("apple_request_rejected category=product_or_permission")
                    throw IAPError.paymentsUnavailable
                default: break
                }
            }
            if error is CancellationError || Task.isCancelled { throw error }
            throw IAPStoreRequestFailure(underlying: error)
        }
        switch result {
        case .success(let verification):
            do { return .success(try Self.transaction(verification)) }
            catch {
                IAPDiagnostics.record("apple_verification_error " + IAPStoreErrorDiagnostics.fields(error))
                throw error
            }
        case .pending: return .pending
        case .userCancelled: return .cancelled
        @unknown default: throw IAPError.unavailable
        }
    }
    func restore() async throws {
        historyGeneration += 1
        let started = ProcessInfo.processInfo.systemUptime
        var completed = false
        IAPDiagnostics.record("apple_restore_start")
        defer { IAPDiagnostics.record("apple_restore_end completed=\(completed) cancelled=\(Task.isCancelled) elapsed_ms=\(IAPDiagnostics.elapsed(since: started))") }
        do {
            try await Self.withStoreKitTimeout(syncTimeoutNanoseconds, timeoutEvent: "apple_restore_timeout", operation: syncWithApple)
        } catch {
            IAPDiagnostics.record("apple_restore_error " + IAPStoreErrorDiagnostics.fields(error))
            if case StoreKitError.userCancelled = error {
                IAPDiagnostics.record("apple_restore_cancelled")
                throw CancellationError()
            }
            throw error
        }
        completed = true
    }
    func emptySandboxHistoryGeneration() async throws -> Int? {
        guard #available(iOS 16.0, *) else { return nil }
        let generation = historyGeneration
        guard case .verified(let app) = try await AppTransaction.shared,
              app.environment == .sandbox, app.bundleID == Bundle.main.bundleIdentifier else { return nil }
        // Do not mistake switching products or an expired entitlement for a reset.
        // Include every product and the entire history, not just current subscriptions.
        for await _ in Transaction.unfinished { try Task.checkCancellation(); return nil }
        for await _ in Transaction.currentEntitlements { try Task.checkCancellation(); return nil }
        for await _ in Transaction.all { try Task.checkCancellation(); return nil }
        try Task.checkCancellation()
        guard generation == historyGeneration else { throw IAPPreflightIssue.changed }
        return generation
    }

    func recover(pendingIDs: Set<String>, _ receive: (IAPTransaction) async -> Void) async throws {
        var seen = Set<String>()
        var missing = pendingIDs
        var invalid = 0
        var unfinishedComplete = true
        let started = ProcessInfo.processInfo.systemUptime
        var completed = false
        IAPDiagnostics.record("apple_recovery_scan_start")
        defer { IAPDiagnostics.record("apple_recovery_scan_end completed=\(completed) observed=\(seen.count) invalid=\(invalid) cancelled=\(Task.isCancelled) elapsed_ms=\(IAPDiagnostics.elapsed(since: started))") }
        for phase in [IAPRecoveryPhase.unfinished, .current, .history] {
            if phase == .history && missing.isEmpty { continue }
            try await recoveryReader.read(phase) { entry in
                try Task.checkCancellation()
                switch entry {
                case .unverified:
                    self.recoverySawUnverifiedEntry = true
                    invalid += 1
                    if phase == .unfinished { unfinishedComplete = false }
                case .unrelated:
                    break // Verified non-subscription products belong to another purchase flow.
                case .verified(var item):
                    if phase == .history && !missing.contains(item.id) { return true }
                    if seen.insert(item.id).inserted {
                        // Only a complete unfinished scan proves that this transaction is finished.
                        if phase != .unfinished && unfinishedComplete { item.needsFinish = false }
                        missing.remove(item.id)
                        await receive(item)
                    }
                }
                return phase != .history || !missing.isEmpty
            }
        }
        try Task.checkCancellation()
        // Continue valid deliveries, but never authorize cleanup or a successful restore
        // from incomplete evidence. Preflight and empty-history proof stay fail-closed.
        guard invalid == 0 else { throw IAPError.verification }
        recoverySawUnverifiedEntry = false
        completed = true
    }
    func listen(_ receive: (IAPTransaction) async -> Void) async {
        for await result in Transaction.updates {
            historyGeneration += 1
            guard !Task.isCancelled else { return }
            if let item = try? Self.transaction(result) { await receive(item) }
        }
    }
    private static func isFreeTrial(_ transaction: Transaction) -> Bool {
        if #available(iOS 17.2, *) {
            return transaction.offer?.type == .introductory
                && (transaction.offer?.paymentMode.map { $0 == .freeTrial } ?? (transaction.price == 0))
        }
        return transaction.offerType == .introductory && transaction.price == 0
    }

    fileprivate static func transaction(_ result: VerificationResult<Transaction>) throws -> IAPTransaction {
        guard case .verified(let transaction) = result, transaction.productType == .autoRenewable else {
            os_log("IAP transaction failed local verification or type check", log: AppLog.network, type: .error)
            throw IAPError.verification
        }
        return IAPTransaction(id: String(transaction.id), productID: transaction.productID, purchaseDate: transaction.purchaseDate, accountToken: transaction.appAccountToken,
                              jws: result.jwsRepresentation, finish: { await transaction.finish() }, originalID: String(transaction.originalID),
                              expirationDate: transaction.expirationDate, revokedOrUpgraded: transaction.revocationDate != nil || transaction.isUpgraded,
                              isFreeTrial: isFreeTrial(transaction))
    }
}

/// Codes and fixed categories only. Never persist descriptions, userInfo, URLs,
/// receipt payloads, or arbitrary error domains supplied by an underlying error.
enum IAPStoreErrorDiagnostics {
    static func fields(_ error: Error) -> String {
        let category: String
        var nested: Error? = nil
        if let storeError = error as? StoreKitError {
            switch storeError {
            case .userCancelled: category = "cancelled"
            case .networkError(let cause): category = "network"; nested = cause
            case .systemError(let cause): category = "system"; nested = cause
            case .notAvailableInStorefront: category = "storefront"
            case .unknown: category = "unknown"
            default: category = "storekit_other"
            }
        } else if error is Product.PurchaseError { category = "purchase_rejection" }
        else if error is URLError { category = "network" }
        else if case IAPError.verification = error { category = "verification" }
        else { category = "other" }
        var parts = ["category=\(category)"]
        var current = error as NSError
        for depth in 0..<3 {
            let domains = ["SKErrorDomain", "StoreKitErrorDomain", "ASDErrorDomain", "AMSErrorDomain",
                           NSURLErrorDomain, NSCocoaErrorDomain]
            let domain = domains.contains(current.domain) ? current.domain : "other"
            parts.append("error\(depth)_domain=\(domain) error\(depth)_code=\(current.code)")
            if current.domain == "AMSErrorDomain", let status = current.userInfo["AMSStatusCode"] as? Int,
               (100...599).contains(status) { parts.append("error\(depth)_http_status=\(status)") }
            if depth == 0, let cause = nested { current = cause as NSError }
            else if let cause = current.userInfo[NSUnderlyingErrorKey] as? NSError { current = cause }
            else { break }
        }
        return parts.joined(separator: " ")
    }
}
