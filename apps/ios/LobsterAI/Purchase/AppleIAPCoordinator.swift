import Foundation
import Combine
import os.log

@MainActor final class AppleIAPCoordinator: ObservableObject {
    #if !REMOTE_UNIT_TESTS
    static let shared: AppleIAPCoordinator = {
        let value = AppleIAPCoordinator(api: AppleIAPAPI(auth: RemoteAuthService.shared), store: AppleIAPStore())
        value.observeConnectivity(RemoteConnectivity.shared.$isAvailable.eraseToAnyPublisher())
        return value
    }()
    #endif
    @Published private(set) var offers: [IAPOffer] = []
    @Published private(set) var entitlements: IAPEntitlements?
    @Published private(set) var entitlementError: String?
    @Published private(set) var refundReview: IAPRefundReview?
    @Published private var checkoutRefundChoice: (revision: String, selected: Bool)?
    @Published private(set) var updatingRefund = false
    @Published private(set) var refundError: String?
    var refundSession: Int { generation }
    // Only an explicit purchase/restore owns busy. Passive refresh never owns checkout.
    @Published private(set) var busy = false
    @Published private(set) var refreshing = false
    enum CheckoutReadiness { case notReady, historyUnavailable, ready }
    @Published private(set) var checkoutReadiness: CheckoutReadiness = .notReady
    var checkoutReady: Bool { checkoutReadiness == .ready }
    @Published private(set) var message: String?
    @Published private(set) var hasUnresolvedPurchase = false
    @Published private(set) var entitlementRevision = 0
    @Published private(set) var supportReference: String?
    @Published private(set) var supportBlocksPurchase = false
    @Published private(set) var supportReason: IAPSupportReason?
    @Published private(set) var purchaseInProgress = false
    @Published private(set) var restoreInProgress = false
    @Published private(set) var checkingStatus = false
    @Published private(set) var membershipStatusStale = false
    @Published private(set) var checkingMembershipStatus = false
    @Published private(set) var renewalCheck: IAPEntitlements.Membership.RenewalCheck?
    private var renewalCheckTask: Task<Void, Never>?
    @Published private(set) var purchaseHistorySyncProductID: String?
    enum CheckoutStage: String {
        case idle, preparing, apple, confirming, deferred, approval, support
        var titleKey: String {
            switch self {
            case .idle: return "purchase.action.subscribe"
            case .preparing: return "iap.preflight.checking"
            case .apple: return "iap.purchase.requesting"
            case .confirming: return "iap.purchase.requesting"
            case .deferred: return "iap.purchase.waiting"
            case .approval: return "iap.purchase.approval"
            case .support: return "iap.purchase.review"
            }
        }
        var showsProgress: Bool { self == .preparing || self == .apple || self == .confirming }
    }
    @Published private(set) var checkoutStage: CheckoutStage = .idle {
        didSet {
            if oldValue != checkoutStage {
                trace("stage value=\(checkoutStage.rawValue) previous=\(oldValue.rawValue) previous_ms=\(IAPDiagnostics.elapsed(since: stageStarted))")
                stageStarted = ProcessInfo.processInfo.systemUptime
            }
        }
    }
    @Published private(set) var accountRefreshRevision = 0 {
        didSet { if oldValue != accountRefreshRevision { AppAnalytics.invalidateSubscription() } }
    }
    private var analyticsPurchase: AnalyticsOperation?
    @Published private(set) var feedback: IAPPurchaseFeedback? {
        didSet {
            guard let feedback, feedback.id != oldValue?.id else { return }
            let outcome: String
            switch feedback.kind {
            case .success, .employeeTrial: outcome = "active"
            case .scheduledChange, .employeeRenewal: outcome = "scheduled_change"
            case .failure: outcome = "failed"
            case .subscriptionConflict, .preflightBlocked, .ownershipReviewRequired: outcome = "subscription_conflict"
            case .unconfirmed: outcome = "unconfirmed"
            case .restoreResult, .restoreFailure, .restoreAccountConflict: return // Restore has an explicit result below.
            }
            analyticsPurchase?.record(stage: "confirmation", outcome: outcome)
            if feedback.kind != .unconfirmed { analyticsPurchase = nil }
        }
    }
    private var purchaseTransactionID: String?
    private var purchaseMatchesRequest = false
    private var purchasePlanID: String?
    private var purchaseProductID: String?
    private var purchaseOriginalID: String?
    private var purchaseFreeWeekEnd: Date?
    private var purchaseEmployeeAction: IAPEmployeeAction?
    private var purchaseEmployeeOffer: IAPMonthlyPromotion?
    private var applyingToExistingSubscription = false
    @Published private var employeeRenewal: IAPEmployeeRenewal?
    struct DeviceSubscription: Equatable {
        let originalID: String
        let productID: String
        let expiry: Date
    }
    @Published private var deviceSubscriptions: [DeviceSubscription] = []

    func setDeviceSubscriptions(_ values: [DeviceSubscription], revision: Int) {
        guard revision == entitlementRevision, deviceSubscriptions != values else { return }
        deviceSubscriptions = values
        invalidateCheckoutPreparation()
    }

    private var purchaseDowngradeSource: IAPEntitlements.Source?
    private var purchaseConfirmationStarted: TimeInterval?
    private let api: AppleIAPServing
    private let store: AppleIAPStoring
    private let recoveryURL: URL
    private var recovery: AppleIAPRecoveryStore?
    private var user: LoginUser?
    private var owner: String?
    private var generation = 0
    private var environment: String?
    private var active = true
    // Recovery checkpoints survive an upgrade. Only live payment evidence may disable
    // a new checkout before its StoreKit history and server eligibility check.
    private var liveAppleRequests: [String: UUID] = [:]
    private var unfinishedOwnedTransactions: [String: Date] = [:]
    private var restoreRequiredTransactions = Set<String>()
    private var restoreRequired: Bool { !restoreRequiredTransactions.isEmpty }
    private var restoreConfirmedDelivery = false
    private var manualRestoreEvidence: [IAPTransaction] = []
    private var manualSupportEvidence = Set<String>()
    // Consent to submit a verified, unknown transaction from this explicit restore.
    // This is neither confirmed ownership nor a durable checkpoint. Keep it across
    // paced retries in this account session, never across logout/account changes.
    private var restoreSubmissionConsent = Set<String>()
    private var operation: Task<Void, Never>?
    private var refreshOperation: Task<Void, Never>?
    private var confirmationWait: Task<Void, Never>?
    private let confirmationUIWindow: TimeInterval
    private var listener: Task<Void, Never>?
    @Published private var entitlementRefreshes: [String: AppleIAPRecoveryStore.EntitlementRefresh] = [:]
    private var entitlementRefreshTask: Task<Void, Never>?
    private var entitlementRefreshTaskID: UUID?
    @Published private var entitlementRefreshAttempts = 0
    private let entitlementRetryDelay: (Int) -> TimeInterval
    private let entitlementRetryLimit: Int
    private var entitlementFeedbackID: String?
    private var connectivityObservation: AnyCancellable?
    @Published private var networkAvailable: Bool?
    private var networkRecoveryTask: Task<Void, Never>?
    private var networkRecoveryTaskID: UUID?
    private let networkRecoveryDelay: TimeInterval
    private var inFlight = Set<String>()
    private var retryNotBefore: [String: Date] = [:]
    private var requestNotBefore = Date.distantPast
    private var nextSyncStart = Date.distantPast
    private var lastSyncTransactionID: String?
    // All read endpoints share the server's account-level bucket. Foreground reads
    // get priority; historical results take FIFO turns without holding the UI busy.
    private let readInterval: TimeInterval
    private var nextReadAt: TimeInterval = 0
    private var resultReadQueue: [String] = []
    private var foregroundReadsWaiting = 0
    private var resultReadInFlight = false
    private enum ReadOutcome { case loaded, deferred, failed }
    private var catalogRevision = 0
    private var checkoutVisible = false
    private var checkoutInputRevision = 0
    private var catalogRecheckTask: Task<Void, Never>?
    private var catalogRecheckTaskID: UUID?
    private var catalogRecheckAttempts = 0
    private var presentationRefreshTask: Task<Void, Never>?
    private var presentationRefreshTaskID: UUID?
    private let catalogRecheckDelays: [TimeInterval]
    private let expiryRecheckDelays: [TimeInterval]
    private var expiryRecheckTask: Task<Void, Never>?
    private var expiryRecheckBoundary: Date?
    private var lastRecheckedExpiry = Date.distantPast
    private var membershipStatusTask: Task<Void, Never>?
    private var entitlementLoadRevision = 0
    private var refreshRequested = false
    private var polls: [String: Task<Void, Never>] = [:]
    private var receiptlessPolls = Set<String>()
    private var pollAttempts: [String: Int] = [:]
    private let pollDelay: (Int) -> TimeInterval
    private let pollingWindow: TimeInterval
    private var pollingStarted: [String: TimeInterval] = [:]

    private func trace(_ event: String) { IAPDiagnostics.record(event) }
    private func correlation(_ id: String) -> String {
        // Per-run opaque marker: no account, transaction ID, token, JWS or sync ID in logs.
        if let marker = markers[id] { return marker }
        let marker = String(UUID().uuidString.prefix(8)); markers[id] = marker; return marker
    }
    private func traceHistoryChains(_ history: IAPHistorySnapshot, owner: String) {
        let sources = entitlements?.membership.sources.filter { $0.provider == "apple" } ?? []
        for (index, chain) in history.diagnosticChains.enumerated() {
            let matching = sources.filter { $0.originalTransactionId == chain.originalID }
            let tokenOwner = chain.accountToken.flatMap { recovery?.state.tokenOwners[$0.uuidString] }
            let tokenMatch = tokenOwner.map { $0 == owner ? "current" : "other" } ?? "unknown"
            let expired = chain.expirationDate.map { $0 <= Date() ? "true" : "false" } ?? "unknown"
            let chainRef = correlation("chain:" + chain.originalID)
            trace("preflight_chain index=\(index) chain_ref=\(chainRef) account_source=\(!matching.isEmpty) active_source=\(matching.contains { $0.active }) token_present=\(chain.accountToken != nil) cached_token_owner=\(tokenMatch) expired=\(expired) revoked_or_upgraded=\(chain.revokedOrUpgraded)")
        }
    }
    private var markers: [String: String] = [:]
    private var stageStarted = ProcessInfo.processInfo.systemUptime

    init(api: AppleIAPServing, store: AppleIAPStoring, recovery: AppleIAPRecoveryStore? = nil, pollDelay: @escaping (Int) -> TimeInterval = { Double($0) }, pollingWindow: TimeInterval = 15 * 60, readInterval: TimeInterval = 1, confirmationUIWindow: TimeInterval = 30,
         entitlementRetryDelay: @escaping (Int) -> TimeInterval = { $0 < 20 ? 3 : 15 },
         entitlementRetryLimit: Int = 36, networkRecoveryDelay: TimeInterval = 1,
         catalogRecheckDelays: [TimeInterval] = [5, 10, 20, 30, 60, 120], recoveryURL: URL? = nil,
         expiryRecheckDelays: [TimeInterval] = [0.25, 4, 12]) {
        self.catalogRecheckDelays = catalogRecheckDelays.prefix(6).map { $0.isFinite ? max(0.01, min(120, $0)) : 120 }
        self.expiryRecheckDelays = expiryRecheckDelays.prefix(3).map { $0.isFinite ? max(0.01, min(60, $0)) : 60 }
        self.entitlementRetryDelay = entitlementRetryDelay
        self.entitlementRetryLimit = max(0, min(100, entitlementRetryLimit))
        self.networkRecoveryDelay = max(0.001, min(60, networkRecoveryDelay))
        self.confirmationUIWindow = min(60, max(0.001, confirmationUIWindow))
        self.readInterval = min(60, max(0, readInterval))
        self.pollDelay = pollDelay
        self.pollingWindow = max(0, pollingWindow)
        self.api = api
        self.store = store
        self.recoveryURL = recoveryURL ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("AppleIAP/recovery-v1.json")
        self.recovery = recovery ?? (try? AppleIAPRecoveryStore(url: self.recoveryURL))
    }
    deinit { renewalCheckTask?.cancel(); catalogRecheckTask?.cancel(); entitlementRefreshTask?.cancel(); expiryRecheckTask?.cancel(); membershipStatusTask?.cancel(); networkRecoveryTask?.cancel(); operation?.cancel(); refreshOperation?.cancel(); confirmationWait?.cancel(); listener?.cancel(); polls.values.forEach { $0.cancel() } }

    func configure(user: LoginUser?) {
        let next = user.map { AppleIAPRecoveryStore.owner($0) }
        guard next != owner else { return }
        polls.values.forEach { $0.cancel() }; polls.removeAll(); receiptlessPolls.removeAll(); pollAttempts.removeAll(); pollingStarted.removeAll(); markers.removeAll()
        generation += 1
        refundReview = nil
        checkoutRefundChoice = nil
        updatingRefund = false
        refundError = nil
        updateRenewalCheck(nil)
        stopCatalogRecheck()
        stopPresentationRefresh()
        catalogRecheckAttempts = 0
        stopEntitlementRefresh()
        stopMembershipChecks()
        lastRecheckedExpiry = .distantPast
        membershipStatusStale = false
        stopNetworkRecovery()
        entitlementRefreshAttempts = 0
        entitlementFeedbackID = nil
        entitlementRefreshes = recovery?.state.entitlementRefreshes.filter { $0.value.owner == next } ?? [:]
        operation?.cancel()
        refreshOperation?.cancel()
        confirmationWait?.cancel()
        refreshOperation = nil
        confirmationWait = nil
        refreshing = false
        checkoutReadiness = .notReady
        listener?.cancel()
        operation = nil
        refreshRequested = false
        analyticsPurchase = nil
        manualRestoreEvidence = []
        manualSupportEvidence = []
        restoreSubmissionConsent = []
        purchaseHistorySyncProductID = nil
        self.user = user
        employeeRenewal = nil
        purchaseEmployeeAction = nil
        purchaseEmployeeOffer = nil
        applyingToExistingSubscription = false
        unfinishedOwnedTransactions.removeAll()
        restoreRequiredTransactions = []
        owner = next
        busy = false
        offers = []
        deviceSubscriptions = []
        entitlements = nil
        entitlementError = nil
        environment = nil
        supportReference = nil
        supportReason = nil
        feedback = nil
        purchaseInProgress = false
        checkoutStage = .idle
        restoreInProgress = false
        checkingStatus = false
        purchaseTransactionID = nil
        purchasePlanID = nil
        purchaseProductID = nil
        purchaseOriginalID = nil
        purchaseFreeWeekEnd = nil
        purchaseDowngradeSource = nil
        purchaseConfirmationStarted = nil
        message = nil
        requestNotBefore = .distantPast
        nextSyncStart = .distantPast
        lastSyncTransactionID = nil
        nextReadAt = 0
        resultReadQueue.removeAll()
        foregroundReadsWaiting = 0
        resultReadInFlight = false
        retryNotBefore.removeAll()
        updateUnresolved()
        os_log("IAP account context changed; logged_in=%{public}@", log: AppLog.network, type: .info, user == nil ? "false" : "true")
        if user != nil { startListener(); refresh() }
    }
    func setActive(_ value: Bool) {
        if value && !active {
            pollingStarted.removeAll(); pollAttempts.removeAll()
            entitlementRefreshAttempts = 0
        }
        active = value
        // Do not cancel Apple's purchase sheet on transient resign-active notifications.
        trace("lifecycle active=\(value)")
        if value {
            refresh(); scheduleEntitlementRefresh()
            scheduleExpiryRecheck()
            schedulePresentationRefresh()
            if Date() < requestNotBefore { scheduleNetworkRecovery() }
        }
        else { stopCatalogRecheck(); stopPresentationRefresh(); stopEntitlementRefresh(); stopMembershipChecks(); stopNetworkRecovery(); polls.values.forEach { $0.cancel() }; polls.removeAll(); receiptlessPolls.removeAll(); resultReadQueue.removeAll() }
    }
    private func startListener() {
        listener = Task { [weak self, store] in
            await store.listen { [weak self] transaction in
                guard let self = self, let user = self.user, let owner = self.owner else { return }
                await self.process(transaction, user: user, owner: owner, epoch: self.generation, manual: false)
            }
        }
    }
    private func current(_ epoch: Int, _ owner: String) -> Bool {
        !Task.isCancelled && generation == epoch && self.owner == owner
    }
    private func needsConfirmation(_ id: String, owner: String) -> Bool {
        guard let state = recovery?.state else { return true }
        return state.pending[id] == owner && state.historicalChecks[id] != owner && state.awaitingStoreFinish[id] != owner
    }
    private func blocksPurchase(_ id: String, owner: String) -> Bool {
        (purchaseTransactionID == id || (unfinishedOwnedTransactions[id] ?? .distantPast) > Date()) && needsConfirmation(id, owner: owner)
    }
    private func hasBlockingConfirmation(_ owner: String) -> Bool {
        recovery?.state.pending.keys.contains { blocksPurchase($0, owner: owner) } == true
    }
    private func updateSupportReference() {
        guard let owner = owner, let recovery = recovery else {
            supportReference = nil
            supportReason = nil
            supportBlocksPurchase = false
            return
        }
        // Derive the display from this account's unresolved transactions, never from
        // whichever async response happened to arrive last. Prefer blocking purchases.
        var selected: (id: String, reference: String, blocking: Bool)?
        for (id, supportOwner) in recovery.state.needsSupport {
            guard supportOwner == owner, recovery.state.pending[id] == owner,
                  let value = recovery.state.supportReferences[id]?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !value.isEmpty else { continue }
            let blocking = blocksPurchase(id, owner: owner)
            if let previous = selected,
               (previous.blocking && !blocking || previous.blocking == blocking && previous.id <= id) { continue }
            selected = (id, value, blocking)
        }
        // Avoid redundant ObservableObject publishes during batch recovery.
        if supportReference != selected?.reference {
            supportReference = selected?.reference
            trace("support_display_changed reference_present=\(supportReference != nil)")
        }
        let blocking = selected?.blocking ?? false
        if supportBlocksPurchase != blocking { supportBlocksPurchase = blocking }
        let reason = selected.flatMap { recovery.state.supportReasons[$0.id] }.flatMap(IAPSupportReason.init(rawValue:))
        if supportReason != reason { supportReason = reason }
    }
    private func updateUnresolved() {
        defer { scheduleCatalogRecheck() }
        updateSupportReference()
        guard let owner = owner, let recovery = recovery else { hasUnresolvedPurchase = recovery == nil; return }
        if recovery.state.intents[owner]?.awaitingApple != true { liveAppleRequests.removeValue(forKey: owner) }
        hasUnresolvedPurchase = recovery.state.intents[owner]?.awaitingApple == true
            || recovery.state.pending.keys.contains { needsConfirmation($0, owner: owner) }
        if !purchaseInProgress {
            // Keep the successful purchase presentation stable until its alert is dismissed.
            // A passive refresh must not reveal the subscribed label before that feedback.
            if feedback?.confirmsPurchase == true { checkoutStage = .confirming }
            else if recovery.state.needsSupport.keys.contains(where: { blocksPurchase($0, owner: owner) }) { checkoutStage = .support }
            else if hasBlockingConfirmation(owner) {
                if checkoutStage != .confirming { checkoutStage = .deferred }
            } else if let intent = recovery.state.intents[owner], intent.awaitingApple, intent.key == liveAppleRequests[owner] {
                checkoutStage = intent.approvalPending == true ? .approval : .deferred
            }
            else if purchaseTransactionID == nil { checkoutStage = .idle }
        }
    }
    // Only a verified StoreKit result for this signed-in owner can say Apple succeeded.
    // Pending approval, preflight and unrelated restores must retain their own guidance.
    var syncingPurchasedSubscription: Bool {
        guard !restoreInProgress, checkoutStage == .confirming || checkoutStage == .deferred,
              purchaseMatchesRequest, let owner, let id = purchaseTransactionID,
              recovery?.state.transactionOwners[id] == owner, recovery?.state.needsSupport[id] != owner else { return false }
        return needsConfirmation(id, owner: owner)
    }

    /// Presentation only: distinguish an unresolved Apple request from a server
    /// confirmation. Read the current owner's intent so logout/reentry cannot
    /// retain another account's recovery guidance.
    var checkoutNoticeKey: String? {
        if syncingPurchasedSubscription { return "iap.purchase.sync_notice" }
        switch checkoutStage {
        case .approval: return "iap.pending.apple"
        case .idle:
            guard let owner, recovery?.state.intents[owner]?.awaitingApple == true else { return nil }
            return "iap.restore.previous_request"
        case .deferred:
            guard let owner, let intent = recovery?.state.intents[owner],
                  intent.awaitingApple, intent.approvalPending != true,
                  !hasBlockingConfirmation(owner) else { return nil }
            return "iap.restore.unconfirmed_request"
        default: return nil
        }
    }

    func beginRefundCheckout(session: Int) async {
        guard session == generation else { return }
        checkoutRefundChoice = nil
        await updateRefund(session: session)
    }

    var checkoutRefundSelected: Bool {
        guard let review = refundReview else { return false }
        if let choice = checkoutRefundChoice, choice.revision == review.consentRevision { return choice.selected }
        return review.checkoutConsentSelected
    }

    var pendingRefundConsentRevision: String? {
        guard !updatingRefund, let review = refundReview, !review.allowed, checkoutRefundSelected else { return nil }
        return review.consentRevision
    }

    func setCheckoutRefundConsent(_ selected: Bool, revision: String, session: Int) async {
        guard session == generation, !updatingRefund, !purchaseInProgress,
              let review = refundReview, revision == review.consentRevision, selected != checkoutRefundSelected else { return }
        checkoutRefundChoice = (revision, selected)
        // Only the purchase action can grant consent. Record a first decline or withdraw an existing grant now.
        if !selected && (review.allowed || revision == "0") {
            await updateRefund(.consent(allowed: false, revision: revision), session: session)
        }
    }

    // Loading the review and handling individual credit adjustments never grant consent.
    func updateRefund(_ change: IAPRefundChange? = nil, session: Int) async {
        guard session == generation, let user, let owner, !updatingRefund else { return }
        if case let .consent(allowed, revision, .purchase)? = change {
            guard revision == refundReview?.consentRevision, allowed == checkoutRefundSelected else { return }
            if allowed && revision != pendingRefundConsentRevision { return }
        }
        updatingRefund = true
        refundError = nil
        defer { if session == generation { updatingRefund = false } }
        do {
            let result = try await api.refundReview(change, user: user)
            guard current(session, owner) else { return }
            guard result.policyVersion == 1, (1...50).contains(result.capPercent),
                  let revision = Int64(result.consentRevision), revision >= 0,
                  revision > 0 || !result.allowed else { throw IAPError.invalidResponse }
            if case let .consent(expected, _, _)? = change, revision == 0 || result.allowed != expected {
                throw IAPError.invalidResponse
            }
            // A refresh must reflect an active grant if withdrawal failed. Otherwise keep this visit's decline.
            if result.allowed {
                checkoutRefundChoice = nil
            } else if checkoutRefundChoice?.selected == false {
                checkoutRefundChoice = (result.consentRevision, false)
            }
            refundReview = result
        } catch {
            guard current(session, owner) else { return }
            refundReview = nil
            refundError = L10n.text(change == nil ? "iap.refund.load_error" : "iap.refund.save_error")
        }
    }

    func refresh(userInitiated: Bool = false) {
        if busy { refreshRequested = true; return }
        guard !refreshing, let user = user, let owner = owner, active else { return }
        guard Date() >= requestNotBefore else {
            trace("refresh_deferred reason=server_cooldown")
            if userInitiated { message = L10n.text("iap.error.rate") }
            return
        }
        let epoch = generation
        refreshRequested = false
        stopCatalogRecheck()
        stopPresentationRefresh()
        refreshing = true
        trace("refresh_started cached=\(checkoutReady)")
        refreshOperation = Task { [weak self] in
            guard let self = self else { return }
            let loaded = await self.loadEntitlements(user, owner, epoch)
            await self.loadCatalog(user, owner, epoch)
            let revision = self.accountRefreshRevision
            let scanned = await self.recover(user, owner, epoch, manual: false)
            if self.current(epoch, owner), self.accountRefreshRevision != revision {
                await self.loadEntitlements(user, owner, epoch)
                await self.loadCatalog(user, owner, epoch)
            }
            guard self.current(epoch, owner) else { return }
            self.updateCheckoutReadiness(loaded, scanned)
            self.refreshing = false
            self.refreshOperation = nil
            self.scheduleEntitlementRefresh()
            self.updateUnresolved()
            self.trace("refresh_completed ready=\(self.checkoutReady) unresolved=\(self.hasUnresolvedPurchase)")
            if self.refreshRequested, !self.busy, self.active { self.refresh() }
        }
    }

    // Once the membership is active the trial offer disappears, even before the success alert arrives.
    var trialCheckoutComplete: Bool {
        feedback?.kind == .success || entitlements?.membership.active == true
    }

    var trialOffer: IAPOffer? {
        guard checkoutReady, entitlements?.membership.active == false, entitlementError == nil,
              !membershipStatusStale, !hasUnresolvedPurchase, !supportBlocksPurchase else { return nil }
        return offers.first { $0.offersStandardTrial }
    }

    #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
    // The preview never authorizes a purchase or synthesizes a StoreKit offer.
    @Published private(set) var sandboxTrial: IAPProduct?

    private func updateTrialPreview(_ catalog: IAPCatalog) {
        sandboxTrial = catalog.products.first {
            $0.introTrialEligible == true && $0.introTrialEntry == true && $0.introTrialDays == 7 &&
            $0.introTrialCredits.flatMap(IAPDisplay.nonNegativeDecimal) == 1000 &&
            $0.grantUpgrade == nil && $0.subscriptionChannelConflict == nil &&
            ($0.purchasable || $0.unavailableReason == "product_unavailable")
        }
        if catalog.environment == "sandbox", let item = sandboxTrial,
           let offer = offers.first(where: { $0.id == item.productId }) {
            trace("trial_check server_purchasable=\(item.purchasable) cny_price=\(offer.store.hasCnyPrice) free_week=\(offer.store.freeWeek)")
        }
    }

    func trialPreviewID(for account: LoginUser?) -> String? {
        guard AppConfiguration.environment == .test, environment == "sandbox",
              let account, owner == AppleIAPRecoveryStore.owner(account),
              entitlements?.environment == "sandbox", entitlements?.membership.active == false,
              entitlementError == nil, !membershipStatusStale, !hasUnresolvedPurchase,
              !supportBlocksPurchase, !busy, let id = sandboxTrial?.productId,
              let offer = offers.first(where: { $0.id == id && $0.trialEntry }),
              !offer.purchasable, !offer.grantUpgrade, offer.subscriptionChannelConflict == nil,
              offer.unavailableReason == "product_unavailable" || offer.unavailableReason == "cny_price_unavailable"
        else { return nil }
        return id
    }
    #endif

    func isCurrentPlan(_ id: String) -> Bool {
        guard let membership = entitlements?.membership, membership.active,
              let offer = offerForEvidence(id), let planID = offer.planId else { return false }
        if offer.otherGroupOccupied { return false }
        if offer.employeeRegularProduct != nil,
           let active = membership.sources.first(where: { $0.active && $0.provider == "apple" })?.currentProductId {
            return active == id
        }
        if let active = membership.sources.first(where: { $0.active && $0.provider == "apple" })?.currentProductId,
           !membership.hasMultipleActiveApplePlans, offerForEvidence(active)?.grantUpgrade == true {
            return active == id
        }
        return membership.effectivePlanId == planID
    }

    private func employeeEvidence(_ id: String) -> IAPEmployeeRenewal? {
        guard let renewal = employeeRenewal, renewal.productID == id, renewal.expiration > Date(),
              let source = currentAppleSource(for: id), source.currentProductId == id,
              source.autoRenew == true, source.renewalProductId == id,
              source.originalTransactionId == renewal.originalID else { return nil }
        return renewal
    }

    private func readEmployeeRenewal(_ id: String, owner: String, epoch: Int) async -> IAPEmployeeRenewal? {
        guard let source = currentAppleSource(for: id), source.currentProductId == id,
              source.autoRenew == true, source.renewalProductId == id,
              let original = source.originalTransactionId, !original.isEmpty else { return nil }
        let evidence = try? await store.employeeRenewal(productID: id, originalID: original, nextProductID: id)
        guard current(epoch, owner), source == currentAppleSource(for: id) else { return nil }
        return evidence
    }

    func canApplyEmployeeRenewal(_ id: String) -> Bool {
        guard isCurrentPlan(id), entitlements?.membership.hasMultipleActiveApplePlans == false,
              let offer = offers.first(where: { $0.id == id }), let promotion = offer.employeeOffer, offer.purchasable,
              let source = currentAppleSource(for: id), source.state == "active", source.autoRenew == true,
              let chain = source.originalTransactionId, !chain.isEmpty, source.planId == offer.planId,
              source.currentProductId == id, source.renewalProductId == id else { return false }
        // Re-check with StoreKit at checkout even if the passive read is missing or stale.
        return employeeEvidence(id)?.canApply(promotion, currency: offer.store.currency) ?? true
    }

    func employeeRenewalNeedsManagement(_ id: String) -> Bool {
        guard isCurrentPlan(id), let offer = offers.first(where: { $0.id == id }), offer.employeeOffer != nil,
              offer.purchasable, currentAppleSource(for: id) != nil, scheduledSource(for: id) == nil else { return false }
        return !canApplyEmployeeRenewal(id) && !employeeRenews(id)
    }

    func employeeRenews(_ id: String) -> Bool {
        guard let plan = offerForEvidence(id), let promotion = plan.employeeOffer else { return false }
        return employeeEvidence(id)?.confirms(promotion, currency: plan.store.currency) == true
    }

    func employeePriceEnding(_ id: String) -> Bool {
        guard let plan = offerForEvidence(id), let promotion = plan.employeeOffer,
              let evidence = employeeEvidence(id) else { return false }
        return evidence.currentOfferID == promotion.id && evidence.canApply(promotion, currency: plan.store.currency)
    }

    func employeeTrialPending(_ id: String) -> Bool {
        employeeEvidence(id)?.isTrial == true && canApplyEmployeeRenewal(id)
    }

    func startsTrial(_ offer: IAPOffer) -> Bool {
        offer.introTrialEligible && offer.store.hasCnyPrice && offer.store.freeWeek && (entitlements?.membership.active != true ||
            (offer.grantUpgrade && entitlements?.membership.sources.contains { $0.active && $0.provider == "apple" } == false))
    }

    func confirmEmployeeTrial(_ id: String) {
        dismissFeedback()
        guard purchaseEmployeeAction == .trial, purchaseProductID == id,
              let offer = purchaseEmployeeOffer, offerForEvidence(id)?.employeeOffer == offer,
              let evidence = employeeEvidence(id), evidence.isTrial, evidence.originalID == purchaseOriginalID,
              canApplyEmployeeRenewal(id), canPurchase(id) else {
            feedback = .unverifiedEmployeeRenewal()
            refresh(userInitiated: true)
            return
        }
        buy(id)
    }

    private func selectableForPurchase(_ id: String) -> Bool {
        checkoutStage == .idle && purchaseTransactionID == nil
            && offers.contains(where: { $0.id == id && $0.purchasable })
            && (!isCurrentPlan(id) || canApplyEmployeeRenewal(id)) && !needsAppleManagement(for: id) && scheduledSource(for: id) == nil
            && !isDowngradeAwaitingSchedule(id) && renewalCheck?.productID != id
    }

    func canPurchase(_ id: String) -> Bool {
        checkoutReady && !busy && selectableForPurchase(id)
    }

    func needsCheckoutHistoryCheck(for id: String) -> Bool {
        checkoutReadiness == .historyUnavailable && selectableForPurchase(id)
    }

    func recheckCheckoutHistory(for id: String) {
        guard needsCheckoutHistoryCheck(for: id), !refreshing else { return }
        let inputRevision = checkoutInputRevision
        run(purchasing: false, checkingStatus: true) { _, owner, epoch in
            guard self.current(epoch, owner), self.checkoutInputRevision == inputRevision else { return }
            self.feedback = nil
            do {
                try await self.store.restore()
                guard self.current(epoch, owner) else { return }
                // Reuse the passive scan. Sync alone never consents to claim a transaction or buy a plan.
                self.refreshRequested = true
            } catch {
                guard self.current(epoch, owner), self.checkoutInputRevision == inputRevision,
                      !(error is CancellationError) else { return }
                self.feedback = IAPPurchaseFeedback(kind: .preflightBlocked, message: IAPPreflightIssue.historyNotReady.localizedDescription)
            }
        }
    }

    func checkoutTitleKey(for id: String) -> String {
        if syncingPurchasedSubscription { return "iap.purchase.syncing" }
        if !restoreInProgress, checkoutStage != .idle { return checkoutStage.titleKey }
        if employeeRenews(id) { return "iap.employee.confirmed" }
        if scheduledSource(for: id) != nil { return "iap.change.next_renewal" }
        if isCurrentPlan(id) && !canApplyEmployeeRenewal(id) { return "iap.purchase.subscribed" }
        if renewalCheck?.productID == id { return "iap.change.check_renewal" }
        if isDowngradeAwaitingSchedule(id) { return "iap.change.check_schedule" }
        if needsCheckoutHistoryCheck(for: id) {
            return checkingStatus || refreshing ? "iap.preflight.checking" : "iap.preflight.check_history"
        }
        if purchaseHistorySyncProductID == id { return "iap.preflight.sync_action" }
        if canApplyEmployeeRenewal(id) {
            return employeePriceEnding(id) ? "iap.employee.extend" : "iap.employee.apply"
        }
        guard currentAppleOffer(for: id) != nil else { return "purchase.action.subscribe" }
        return "iap.change.action"
    }

    private func offerForEvidence(_ productID: String) -> IAPOffer? {
        offers.first { $0.id == productID }
    }

    private func currentAppleSource(for id: String) -> IAPEntitlements.Source? {
        guard let membership = entitlements?.membership, membership.active else { return nil }
        let sources = membership.sources.filter { $0.active && $0.provider == "apple" }
        guard membership.hasMultipleActiveApplePlans else {
            // The gift remains the effective membership until Apple charges the first paid period.
            if sources.count == 1, offerForEvidence(id)?.grantUpgrade == true { return sources.first }
            return sources.first { $0.planId == membership.effectivePlanId }
        }
        guard let target = offerForEvidence(id) else { return nil }
        let local = deviceSubscriptions.filter { subscription in
            subscription.expiry > Date() && offerForEvidence(subscription.productID)?.store.subscriptionGroupID == target.store.subscriptionGroupID
        }
        guard local.count == 1, let subscription = local.first,
              let plan = offerForEvidence(subscription.productID)?.planId else { return nil }
        return sources.first { $0.originalTransactionId == subscription.originalID && $0.planId == plan }
    }

    func needsAppleManagement(for id: String) -> Bool {
        if offerForEvidence(id)?.otherGroupOccupied == true { return true }
        if employeeRenewalNeedsManagement(id) { return true }
        guard let membership = entitlements?.membership, membership.hasMultipleActiveApplePlans,
              let plan = offers.first(where: { $0.id == id })?.planId else { return false }
        guard currentAppleSource(for: id) != nil else { return true }
        return membership.sources.contains { $0.active && $0.provider == "apple" && $0.planId == plan }
    }

    func currentAppleOffer(for id: String) -> IAPOffer? {
        guard let source = currentAppleSource(for: id), let plan = source.planId,
              let target = offerForEvidence(id) else { return nil }
        let active: IAPOffer?
        if let productID = source.currentProductId {
            active = offerForEvidence(productID)
        } else {
            active = offers.first { $0.planId == plan }
        }
        guard let active, active.planId == plan,
              active.store.subscriptionGroupID == target.store.subscriptionGroupID else { return nil }
        return active
    }

    func isDowngradeAwaitingSchedule(_ id: String) -> Bool {
        guard let membership = entitlements?.membership, membership.active,
              scheduledSource(for: id) == nil else { return false }
        return entitlementRefreshes.values.contains { record in
            guard record.productID == id, record.environment == entitlements?.environment,
                  let from = record.downgradeFromPlanID, from == currentAppleSource(for: id)?.planId,
                  let originalID = record.originalID else { return false }
            return membership.sources.contains { source in
                source.provider == "apple" && source.active && source.planId == from
                    && source.originalTransactionId == originalID
                    && !hasEnteredLaterPeriod(source, since: record.downgradePeriodEnd)
            }
        }
    }

    private func hasEnteredLaterPeriod(_ source: IAPEntitlements.Source, since previousEnd: String?) -> Bool {
        guard let previous = previousEnd.flatMap(IAPPurchaseContext.date),
              let current = source.currentPeriodEnd.flatMap(IAPPurchaseContext.date) else { return false }
        return current > previous
    }

    var downgradeScheduleNeedsRecheck: Bool {
        networkAvailable == false || entitlementError != nil || entitlementRefreshAttempts >= entitlementRetryLimit
    }

    func scheduledSource(for id: String, originalID: String? = nil) -> IAPEntitlements.Source? {
        guard let membership = entitlements?.membership, membership.active,
              let planID = offerForEvidence(id)?.planId else { return nil }
        var chain = originalID
        if membership.hasMultipleActiveApplePlans {
            if chain == nil {
                guard let local = currentAppleSource(for: id)?.originalTransactionId else { return nil }
                chain = local
            }
        }
        let matches = membership.sources.filter { $0.schedules(productID: id, planID: planID, originalID: chain) }
        guard matches.count == 1, let source = matches.first else { return nil }
        // During renewal the effective plan can advance before a legacy source reports its new SKU.
        if !membership.hasMultipleActiveApplePlans, membership.effectivePlanId == planID,
           (source.currentProductId ?? "").isEmpty { return nil }
        return source
    }

    private func scheduledMessage(_ source: IAPEntitlements.Source, productID: String) -> String {
        let offer = offerForEvidence(productID)
        let target = offer?.title ?? L10n.text("iap.change.selected")
        if let raw = source.renewalDate, let date = IAPDisplay.date(raw) {
            return L10n.text("iap.change.scheduled_date", source.planName, target, date)
        }
        return L10n.text("iap.change.scheduled", source.planName, target)
    }

    private func employeeScheduledMessage(_ id: String, price: String) -> String {
        if let source = currentAppleSource(for: id),
           let raw = source.renewalDate ?? source.currentPeriodEnd, let date = IAPDisplay.date(raw) {
            return L10n.text("iap.employee.scheduled_date", date, price)
        }
        return L10n.text("iap.employee.scheduled", price)
    }

    func upgradePreview(for id: String) -> IAPEntitlements.Upgrade.Preview? {
        guard !membershipStatusStale, entitlements?.environment == environment,
              let current = currentAppleOffer(for: id), current.id != id,
              let target = offers.first(where: { $0.id == id && $0.purchasable }),
              !target.grantUpgrade, !startsTrial(target),
              let upgrade = currentAppleSource(for: id)?.upgrade, upgrade.productId == current.id,
              scheduledSource(for: id) == nil, !needsAppleManagement(for: id) else { return nil }
        if let from = current.store.groupLevel, let to = target.store.groupLevel,
           from > 0, to > 0, to >= from { return nil }
        return upgrade.estimate(for: target)
    }

    func checkoutExplanation(for id: String) -> String {
        if renewalCheck?.productID == id { return L10n.text("iap.change.renewal_syncing") }
        if let source = scheduledSource(for: id) { return scheduledMessage(source, productID: id) }
        if employeeRenews(id), let offer = offerForEvidence(id) {
            return employeeScheduledMessage(id, price: offer.displayPrice)
        }
        if canApplyEmployeeRenewal(id) {
            if let source = currentAppleSource(for: id),
               let raw = source.renewalDate ?? source.currentPeriodEnd, let date = IAPDisplay.date(raw) {
                return L10n.text("iap.employee.switch_date", date)
            }
            return L10n.text("iap.employee.switch")
        }
        if let target = offerForEvidence(id), target.grantUpgrade, target.purchasable {
            return L10n.text("iap.grant.replace")
        }
        // Keep the upcoming change visible when the currently active plan is selected.
        if isCurrentPlan(id), let source = currentAppleSource(for: id),
           let productID = source.renewalProductId, scheduledSource(for: productID) != nil {
            return scheduledMessage(source, productID: productID)
        }
        if isCurrentPlan(id), let message = currentAppleSource(for: id)?.upgrade?.settledMessage {
            return message
        }
        guard let current = currentAppleOffer(for: id), current.id != id,
              let target = offers.first(where: { $0.id == id }) else { return L10n.text("purchase.membership.subtitle") }
        // StoreKit levels are unavailable before iOS 16.4. Older systems can use the server's SKU list.
        let adjustment = currentAppleSource(for: id)?.upgrade
        let eligible = adjustment?.productId == current.id && adjustment?.targets.contains(id) == true
        if let from = current.store.groupLevel, let to = target.store.groupLevel, from > 0, to > 0 {
            if to > from { return L10n.text("iap.change.downgrade_hint", current.title) }
            if to == from { return L10n.text("iap.change.generic_hint") }
        } else if !eligible {
            return L10n.text("iap.change.generic_hint")
        }
        let timing = L10n.text("iap.change.upgrade_hint")
        guard let preview = upgradePreview(for: id) else {
            return adjustment == nil ? timing : timing + "\n" + L10n.text("iap.upgrade.unpriced")
        }
        let estimate: String
        if let ms = adjustment?.estimatedAtMs, ms > 0 {
            let time = Date(timeIntervalSince1970: Double(ms) / 1000)
                .formatted(.dateTime.hour().minute().second().locale(L10n.locale))
            estimate = L10n.text("iap.upgrade.estimate_at", time)
        } else {
            estimate = timing
        }
        return estimate + "\n" + L10n.text(preview.adjustment < 0 ? "iap.upgrade.freeze_rule" : "iap.upgrade.credit_rule")
    }

    // A slow server must not produce an endless spinner, but expiration of this UI
    // window never clears a paid transaction or permits another purchase.
    private func beginConfirmationWait(_ id: String, owner: String, epoch: Int) {
        confirmationWait?.cancel()
        purchaseConfirmationStarted = ProcessInfo.processInfo.systemUptime
        let delay = confirmationUIWindow
        confirmationWait = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
            catch { return }
            guard let self = self, self.current(epoch, owner), self.purchaseTransactionID == id,
                  self.checkoutStage == .confirming else { return }
            self.checkoutStage = .deferred
            self.confirmationWait = nil
            self.trace("purchase_wait_deferred reason=ui_timeout")
        }
    }
    func dismissFeedback() {
        let succeeded = feedback?.confirmsPurchase == true
        if succeeded { trace("purchase_success_acknowledged") }
        feedback = nil
        // Catalog refresh can still be finishing after a verified success. It must not
        // keep the old purchase spinner visible after the user acknowledges the alert.
        if succeeded { checkoutStage = .idle }
        updateUnresolved()
    }
    func recordCheckoutState(agreement: Bool, purchasable: Bool, currentPlan: Bool = false, enabled: Bool = false) {
        let pending = recovery?.state.pending.values.filter { $0 == owner }.count ?? 0
        let historical = recovery?.state.historicalChecks.values.filter { $0 == owner }.count ?? 0
        trace("checkout stage=\(checkoutStage.rawValue) busy=\(busy) refreshing=\(refreshing) ready=\(checkoutReady) restoring=\(restoreInProgress) unresolved=\(hasUnresolvedPurchase) agreement=\(agreement) purchasable=\(purchasable) current_plan=\(currentPlan) enabled=\(enabled) pending=\(pending) historical=\(historical)")
    }
    func storefrontChanged() {
        catalogRevision += 1
        invalidateCheckoutPreparation()
        offers = []
        if busy || refreshing { refreshRequested = true }
        else { refresh() }
    }

    private func loadCatalog(_ user: LoginUser, _ owner: String, _ epoch: Int) async {
        guard await admitForegroundRead(owner, epoch, route: "products") else { return }
        stopCatalogRecheck()
        stopPresentationRefresh()
        catalogRevision += 1
        let revision = catalogRevision
        do {
            let catalog = try await api.catalog(for: user)
            guard current(epoch, owner), catalogRevision == revision else { return }
            guard ["production", "sandbox"].contains(catalog.environment) else { throw IAPError.invalidResponse }
            let products = try await store.products(ids: catalog.storeProductIDs)
            guard current(epoch, owner), catalogRevision == revision else { return }
            environment = catalog.environment
            offers = IAPOffer.intersect(catalog, products)
            #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
            updateTrialPreview(catalog)
            #endif
            if let currentOffer = offers.first(where: { $0.employeeOffer != nil && isCurrentPlan($0.id) }) {
                let snapshot = await readEmployeeRenewal(currentOffer.id, owner: owner, epoch: epoch)
                guard current(epoch, owner), catalogRevision == revision else { return }
                employeeRenewal = snapshot
            } else { employeeRenewal = nil }
            schedulePresentationRefresh()
            let blocked = offers.filter { !$0.purchasable }
            let unavailable = blocked.filter { $0.unavailableReason == "product_unavailable" }.count
            let conflicts = blocked.filter { $0.unavailableReason == "subscription_overlap" }.count
            trace("catalog_availability blocked=\(blocked.count) product_unavailable=\(unavailable) subscription_overlap=\(conflicts) other=\(blocked.count - unavailable - conflicts)")
            trace("catalog_loaded environment=\(["sandbox", "production"].contains(catalog.environment) ? catalog.environment : "unknown") server_products=\(catalog.products.count) store_products=\(products.count) offers=\(offers.count) purchasable=\(offers.filter(\.purchasable).count) presentations=\(offers.filter { $0.presentation != nil }.count)")
            os_log("IAP catalog loaded; server_products=%{public}ld store_products=%{public}ld offers=%{public}ld",
                   log: AppLog.network, type: .info, catalog.products.count, products.count, offers.count)
            // Empty catalogs use the existing inline retry; passive refresh has no toast.
        } catch { if current(epoch, owner), catalogRevision == revision { present(error, notify: false) } }
    }
    /// A page visit owns a bounded retry budget. Background/foreground and other
    /// refreshes may pause it, but do not silently start an unlimited polling loop.
    func setCheckoutVisible(_ visible: Bool) {
        guard checkoutVisible != visible else { return }
        checkoutVisible = visible
        if visible {
            catalogRecheckAttempts = 0
            scheduleCatalogRecheck()
            schedulePresentationRefresh()
            scheduleExpiryRecheck()
        } else {
            invalidateCheckoutPreparation()
            stopCatalogRecheck()
            stopPresentationRefresh()
            stopMembershipChecks()
        }
    }

    private var shouldRecheckCatalog: Bool {
        checkoutVisible && active && networkAvailable != false && checkoutReady
            && !busy && !refreshing && checkoutStage == .idle
            && purchaseTransactionID == nil && !inFlight.contains { $0.hasPrefix("\(generation)|") }
            && offers.contains {
                !$0.purchasable && $0.unavailableReason == "product_unavailable"
                    && (!isCurrentPlan($0.id) || canApplyEmployeeRenewal($0.id)) && scheduledSource(for: $0.id) == nil
            }
    }

    private func stopCatalogRecheck() {
        catalogRecheckTask?.cancel(); catalogRecheckTask = nil; catalogRecheckTaskID = nil
    }

    private func stopPresentationRefresh() {
        presentationRefreshTask?.cancel(); presentationRefreshTask = nil; presentationRefreshTaskID = nil
    }

    private func schedulePresentationRefresh() {
        stopPresentationRefresh()
        guard checkoutVisible, active, networkAvailable != false, !busy, !refreshing,
              checkoutStage == .idle, purchaseTransactionID == nil,
              let user, let owner else { return }
        let boundaries = offers.compactMap { $0.presentation?.nextChangeAtEpochMs }.filter { $0 > 0 }
        guard let earliest = boundaries.min() else { return }
        let target = Date(timeIntervalSince1970: TimeInterval(earliest) / 1000.0)
        let remaining = target.timeIntervalSinceNow
        let baseDelay = remaining <= 0 ? 5.0 : min(86400.0, remaining + 0.025)
        let delay = max(baseDelay, requestNotBefore.timeIntervalSinceNow, nextReadAt - ProcessInfo.processInfo.systemUptime)
        let epoch = generation
        let id = UUID()
        presentationRefreshTaskID = id
        presentationRefreshTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(max(0.025, min(86400.0, delay)) * 1_000_000_000)) }
            catch { return }
            guard let self, self.current(epoch, owner), self.presentationRefreshTaskID == id else { return }
            self.presentationRefreshTask = nil
            self.presentationRefreshTaskID = nil
            guard self.checkoutVisible, self.active, !self.busy, !self.refreshing,
                  self.checkoutStage == .idle, self.purchaseTransactionID == nil else { return }
            self.trace("presentation_boundary_refresh_started boundary_ms=\(earliest)")
            await self.loadCatalog(user, owner, epoch)
        }
    }

    private func scheduleCatalogRecheck() {
        guard shouldRecheckCatalog, let user, let owner else { stopCatalogRecheck(); return }
        guard catalogRecheckTask == nil, catalogRecheckAttempts < catalogRecheckDelays.count else { return }
        let epoch = generation
        let id = UUID()
        let delay = max(catalogRecheckDelays[catalogRecheckAttempts],
                        requestNotBefore.timeIntervalSinceNow, nextReadAt - ProcessInfo.processInfo.systemUptime)
        catalogRecheckTaskID = id
        catalogRecheckTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(min(86400, delay) * 1_000_000_000)) }
            catch { return }
            guard let self, self.current(epoch, owner), self.catalogRecheckTaskID == id else { return }
            defer {
                if self.catalogRecheckTaskID == id {
                    self.catalogRecheckTask = nil; self.catalogRecheckTaskID = nil
                    self.scheduleCatalogRecheck()
                }
            }
            guard self.shouldRecheckCatalog else { return }
            // Yield to foreground/result reads, including a cooldown that arrived
            // while sleeping. Waiting does not consume a retry or publish UI state.
            guard Date() >= self.requestNotBefore,
                  ProcessInfo.processInfo.systemUptime >= self.nextReadAt,
                  self.foregroundReadsWaiting == 0, !self.resultReadInFlight else { return }
            self.nextReadAt = ProcessInfo.processInfo.systemUptime + self.readInterval
            self.catalogRecheckAttempts += 1
            let revision = self.catalogRevision
            let requestRevision = AppConfiguration.requestRevision
            self.trace("catalog_recheck_started attempt=\(self.catalogRecheckAttempts)")
            do {
                let catalog = try await self.api.catalog(for: user)
                guard self.current(epoch, owner), self.catalogRecheckTaskID == id,
                      self.catalogRevision == revision, AppConfiguration.requestRevision == requestRevision,
                      self.shouldRecheckCatalog else { return }
                guard catalog.environment == self.environment else { throw IAPError.invalidResponse }
                self.applyCatalogAvailability(catalog)
            } catch {
                if self.current(epoch, owner), self.catalogRecheckTaskID == id,
                   self.catalogRevision == revision, AppConfiguration.requestRevision == requestRevision {
                    self.present(error, notify: false)
                }
            }
        }
    }

    private func applyCatalogAvailability(_ catalog: IAPCatalog) {
        // Reuse already validated StoreKit products. Do not reload prices, reorder
        // cards, reconcile selection, refresh entitlements, or replay transactions.
        let checked = IAPOffer.intersect(catalog, offers.flatMap(\.storeProducts))
        var changed = false
        let updated = offers.map { offer -> IAPOffer in
            let fresh = checked.first { $0.matchesProduct(offer) }
            var value = offer
            value.grantVersion = fresh?.grantVersion
            value.purchaseCredits = fresh?.purchaseCredits
            value.purchasable = fresh?.purchasable ?? false
            value.unavailableReason = fresh?.unavailableReason ?? (fresh == nil ? "product_unavailable" : nil)
            value.subscriptionChannelConflict = fresh?.subscriptionChannelConflict
            if value.purchasable != offer.purchasable || value.unavailableReason != offer.unavailableReason
                || value.subscriptionChannelConflict != offer.subscriptionChannelConflict
                || value.grantVersion != offer.grantVersion || value.purchaseCredits != offer.purchaseCredits { changed = true }
            return value
        }
        if changed { offers = updated }
        #if DEBUG && LOBSTER_REQUIRE_ACCOUNT_LOGIN
        updateTrialPreview(catalog)
        #endif
        trace("catalog_recheck_completed attempt=\(catalogRecheckAttempts) changed=\(changed)")
    }

    func buy(_ id: String, trial: Bool = false, refundConsentRevision: String? = nil) {
        buy(id, synchronizeHistory: false, trial: trial, refundConsentRevision: refundConsentRevision)
    }

    func invalidateCheckoutPreparation() {
        checkoutInputRevision += 1
        if purchaseHistorySyncProductID != nil { purchaseHistorySyncProductID = nil }
    }

    func synchronizeHistoryAndBuy(_ id: String, trial: Bool = false) {
        guard purchaseHistorySyncProductID == id else { return }
        buy(id, synchronizeHistory: true, trial: trial, refundConsentRevision: nil)
    }

    private func buy(_ id: String, synchronizeHistory: Bool, trial: Bool, refundConsentRevision: String?) {
        guard canPurchase(id),
              let offer = offers.first(where: { $0.id == id }), offer.purchasable,
              !trial || (offer.offersStandardTrial && startsTrial(offer)),
              let environment = environment else { return }
        // StoreKit otherwise applies an eligible introductory week even on the paid plans page.
        let introTrial: Bool? = offer.store.freeWeek ? trial : nil
        let declineIntroTrial = introTrial == false && offer.introTrialEligible && !offer.grantUpgrade
        let inputRevision = checkoutInputRevision
        let shownPreview = upgradePreview(for: id)
        let switching = canApplyEmployeeRenewal(id) ? currentAppleSource(for: id) : nil
        let action: IAPEmployeeAction? = offer.employeeOffer != nil ? (trial ? .trial : .redeem) : nil
        run(purchasing: true) { [self] user, owner, epoch in
            defer { if self.current(epoch, owner) { self.purchaseInProgress = false } }
            guard self.current(epoch, owner), self.checkoutInputRevision == inputRevision else { return }
            // Only an explicit "Agree and …" action submits the displayed revision. Never block StoreKit.
            if let revision = refundConsentRevision, revision == self.pendingRefundConsentRevision {
                Task { [weak self] in
                    await self?.updateRefund(.consent(allowed: true, revision: revision), session: epoch)
                }
            }
            self.feedback = nil
            self.entitlementFeedbackID = nil
            var analyticsFields: [RLogField: String] = [.operation: "buy", .productID: id, .storeEnvironment: environment]
            if let planID = offer.planId { analyticsFields[.planID] = planID }
            self.analyticsPurchase = AppAnalytics.begin(.purchase, analyticsFields)
            self.trace("purchase_started")
            self.purchaseEmployeeAction = action
            self.purchaseEmployeeOffer = offer.employeeOffer
            self.applyingToExistingSubscription = switching != nil
            self.purchasePlanID = offer.planId
            self.purchaseProductID = id
            self.purchaseOriginalID = nil
            self.purchaseDowngradeSource = nil
            self.purchaseTransactionID = nil
            self.purchaseConfirmationStarted = nil
            var submittedToApple = false
            do {
                guard let recovery = self.recovery else { throw IAPError.storage }
                let previousIntent = recovery.state.intents[owner]
                let requestRevision = AppConfiguration.requestRevision
                @MainActor func preparationIsCurrent() -> Bool {
                    self.current(epoch, owner) && requestRevision == AppConfiguration.requestRevision
                        && self.checkoutInputRevision == inputRevision
                }
                if synchronizeHistory {
                    // This path runs only after tapping the explicit sync action.
                    // Sync refreshes StoreKit evidence without submitting a restore claim.
                    do {
                        try await self.store.restore()
                    } catch {
                        guard preparationIsCurrent(),
                              self.purchaseHistorySyncProductID == id else { return }
                        if error is CancellationError { throw error }
                        // StoreKit logs the underlying error. Checkout has not started a payment.
                        throw IAPPreflightIssue.historyNotReady
                    }
                    guard preparationIsCurrent(),
                          self.purchaseHistorySyncProductID == id else { return }
                } else if self.purchaseHistorySyncProductID != id {
                    self.purchaseHistorySyncProductID = nil
                }

                let groupID = offer.store.subscriptionGroupID
                let history: IAPHistorySnapshot
                do {
                    history = try await self.store.purchaseHistory(groupID: groupID)
                } catch IAPPreflightIssue.changed {
                    guard preparationIsCurrent() else { return }
                    self.trace("preflight_history_retry reason=changed")
                    history = try await self.store.purchaseHistory(groupID: groupID)
                }
                guard preparationIsCurrent(),
                      !synchronizeHistory || self.purchaseHistorySyncProductID == id else { return }
                guard history.history.complete, history.generation == self.store.historyGeneration else {
                    throw history.history.complete ? IAPPreflightIssue.changed : IAPPreflightIssue.historyNotReady
                }
                self.trace("preflight_history complete=true entries=\(history.history.signedTransactions.count) server_only=\(history.containsOnlyServerEvidence)")
                self.traceHistoryChains(history, owner: owner)
                if self.entitlements?.membership.hasMultipleActiveApplePlans == true {
                    // A sandbox or App Store account can change while checkout is open.
                    let activeChains = history.diagnosticChains.filter { !$0.revokedOrUpgraded && ($0.expirationDate ?? .distantPast) > Date() }
                    guard activeChains.count == 1, let chain = activeChains.first,
                          chain.originalID == self.currentAppleSource(for: id)?.originalTransactionId,
                          chain.productID == self.currentAppleOffer(for: id)?.id else {
                        self.setDeviceSubscriptions([], revision: self.entitlementRevision)
                        return
                    }
                }

                if (history.history.signedTransactions.isEmpty || history.containsOnlyServerEvidence) && !synchronizeHistory {
                    self.purchaseHistorySyncProductID = id
                    self.trace(history.containsOnlyServerEvidence ? "preflight_server_evidence_requires_apple_sync" : "preflight_empty_history_requires_apple_sync")
                    return
                }
                // Usage on another device may have reduced the quote since checkout opened.
                // Do this before creating an intent or starting the preflight validity window.
                if let shownPreview {
                    let catalog = try await self.api.catalog(for: user)
                    guard preparationIsCurrent() else { return }
                    guard catalog.environment == environment else {
                        self.refreshRequested = true
                        throw IAPPreflightIssue.changed
                    }
                    let products = try await self.store.products(ids: catalog.storeProductIDs)
                    guard preparationIsCurrent() else { return }
                    let refreshed = IAPOffer.intersect(catalog, products)
                    guard refreshed.contains(where: { $0.purchasable && $0.matchesCheckout(offer) }) else {
                        self.refreshRequested = true
                        self.message = L10n.text("iap.upgrade.updated")
                        return
                    }
                    let loaded = await self.loadEntitlements(user, owner, epoch)
                    guard preparationIsCurrent() else { return }
                    guard loaded == .loaded else {
                        self.message = self.entitlementError ?? L10n.text("iap.error.network")
                        return
                    }
                    guard let latest = self.upgradePreview(for: id),
                          latest.transactionId == shownPreview.transactionId,
                          latest.available >= shownPreview.available,
                          self.offers.contains(where: { $0.matchesCheckout(offer) }) else {
                        self.message = L10n.text("iap.upgrade.updated")
                        return
                    }
                    guard history.generation == self.store.historyGeneration else { throw IAPPreflightIssue.changed }
                }
                guard recovery.state.intents[owner]?.key == previousIntent?.key,
                      recovery.state.intents[owner]?.awaitingApple == previousIntent?.awaitingApple,
                      !self.hasBlockingConfirmation(owner) else { throw IAPPreflightIssue.changed }

                if offer.employeeOffer != nil {
                    let active = history.diagnosticChains.filter { !$0.revokedOrUpgraded && ($0.expirationDate ?? .distantPast) > Date() }
                    if let switching {
                        guard active.count == 1, let chain = active.first,
                              chain.originalID == switching.originalTransactionId, chain.productID == id else {
                            throw IAPPreflightIssue.employeeAccount
                        }
                    } else if active.contains(where: { $0.productID == id }) || (action == .trial && !active.isEmpty) {
                        self.refreshRequested = true
                        throw IAPPreflightIssue.employeeAccount
                    }
                    if action == .redeem && history.history.signedTransactions.isEmpty {
                        throw IAPPreflightIssue.employeeTrialRequired
                    }
                }
                if shownPreview == nil {
                    let fresh = try await self.store.products(ids: self.offers.flatMap(\.storeProducts).map(\.id))
                    guard preparationIsCurrent() else { return }
                    guard offer.storeProducts.allSatisfy(fresh.contains) else {
                        self.refreshRequested = true
                        throw IAPPreflightIssue.changed
                    }
                }
                if let switching, let original = switching.originalTransactionId {
                    do {
                        let renewal = try await self.store.employeeRenewal(productID: id, originalID: original, nextProductID: id)
                        guard preparationIsCurrent(), self.store.historyGeneration == history.generation else {
                            throw IAPPreflightIssue.changed
                        }
                        self.employeeRenewal = renewal
                        guard renewal.productID == id, renewal.originalID == original, renewal.expiration > Date(),
                              let promotion = offer.employeeOffer, renewal.canApply(promotion, currency: offer.store.currency)
                        else { throw IAPPreflightIssue.renewalChanged }
                    } catch {
                        if preparationIsCurrent() { self.refreshRequested = true }
                        throw error
                    }
                }
                let intent: AppleIAPRecoveryStore.Intent
                if let previousIntent, previousIntent.product == id, previousIntent.employeeOffer == action,
                   previousIntent.grantVersion == offer.grantVersion, previousIntent.introTrial == introTrial,
                   !previousIntent.awaitingApple {
                    intent = previousIntent
                } else {
                    intent = .init(product: id, key: UUID(), awaitingApple: false, employeeOffer: action,
                                   grantVersion: offer.grantVersion, introTrial: introTrial)
                    if previousIntent?.awaitingApple != true {
                        try recovery.change { $0.intents[owner] = intent }
                    }
                }
                let expectedIntent = recovery.state.intents[owner]
                let context: IAPPurchaseContext
                let eligibilityDeadline: TimeInterval
                let promotion: IAPSignedPromotion?
                do {
                    let preflightStarted = ProcessInfo.processInfo.systemUptime
                    let result = try await self.api.preflight(product: id, key: intent.key, history: history.history,
                                                              user: user, employeeOffer: action, grantUpgrade: offer.grantVersion,
                                                              introTrial: introTrial, declineIntroTrial: declineIntroTrial)
                    guard self.checkoutInputRevision == inputRevision else { throw CancellationError() }
                    guard self.current(epoch, owner), requestRevision == AppConfiguration.requestRevision,
                          !synchronizeHistory || self.purchaseHistorySyncProductID == id else { return }
                    self.trace("preflight_decision allowed=\(result.eligibility.allowed) reason=\(DiagnosticLog.artifactField(result.eligibility.reason)) next_action=\(DiagnosticLog.artifactField(result.eligibility.nextAction))")
                    guard self.environment == environment,
                          self.offers.contains(where: { $0.purchasable && $0.matchesCheckout(offer) }),
                          (switching != nil) == self.isCurrentPlan(id),
                          switching == nil || (self.canApplyEmployeeRenewal(id) && switching == self.currentAppleSource(for: id)),
                          !self.needsAppleManagement(for: id), self.scheduledSource(for: id) == nil, !self.isDowngradeAwaitingSchedule(id),
                          self.renewalCheck?.productID != id,
                          recovery.state.intents[owner]?.key == expectedIntent?.key,
                          recovery.state.intents[owner]?.awaitingApple == expectedIntent?.awaitingApple,
                          self.store.historyGeneration == history.generation,
                          !self.hasBlockingConfirmation(owner) else { throw IAPPreflightIssue.changed }
                    let validated = try result.contextForPurchase(product: id, environment: environment,
                                                                  elapsed: ProcessInfo.processInfo.systemUptime - preflightStarted)
                    context = validated.context
                    try context.validateIntroTrial(introTrial)
                    promotion = try context.signedPromotion(action: action, expectedID: offer.employeeOffer?.id)
                    eligibilityDeadline = preflightStarted + validated.validFor
                } catch {
                    guard self.current(epoch, owner) else { return }
                    if case IAPPreflightIssue.catalogEnvironmentChanged = error {
                        // A new catalog must independently confirm the account's environment before another purchase.
                        self.refreshRequested = true
                    }
                    // A definite preflight rejection ends this unpaid attempt. Retrying must
                    // use a fresh key so a previous eligibility decision cannot be replayed.
                    // Ambiguous transport/server failures retain their key for safe retries.
                    let rejected: Bool
                    switch error {
                    case is IAPPreflightIssue, IAPError.server(_, 42200, _), IAPError.server(_, 42204, _), IAPError.subscriptionConflict:
                        rejected = true
                    default:
                        rejected = self.checkoutInputRevision != inputRevision
                    }
                    guard rejected else { throw error }
                    if offer.isEmployee || offer.store.freeWeek { self.refreshRequested = true }
                    var cleared = false
                    try recovery.change {
                        if $0.intents[owner]?.key == intent.key && $0.intents[owner]?.awaitingApple == false {
                            $0.intents.removeValue(forKey: owner)
                            cleared = true
                        }
                    }
                    self.trace("preflight_intent_reset cleared=\(cleared)")
                    os_log("IAP purchase context rejected; next user purchase requires a new intent",
                           log: AppLog.network, type: .info)
                    throw error
                }
                guard self.current(epoch, owner) else { return }
                // The authenticated preflight supplies this purchase's token. Refresh
                // that cache without changing confirmed owners of earlier transaction IDs.
                // Persist before Apple's sheet so a delayed approval can be recovered.
                try recovery.change {
                    $0.intents[owner] = intent
                    $0.tokenOwners[context.appAccountToken.uuidString] = owner
                    // The server retry key spans attempts. Apple approval and delivery
                    // matching belong to the purchase sheet we are about to open.
                    $0.intents[owner]?.createdAt = Date()
                    $0.intents[owner]?.rejectedTransactionID = nil
                    $0.intents[owner]?.awaitingApple = true
                    $0.intents[owner]?.requestFailed = nil
                }
                self.purchaseHistorySyncProductID = nil
                if let current = self.currentAppleOffer(for: id),
                   let fromLevel = current.store.groupLevel, let toLevel = offer.store.groupLevel,
                   fromLevel > 0, toLevel > fromLevel {
                    self.purchaseDowngradeSource = self.currentAppleSource(for: id)
                }
                self.liveAppleRequests[owner] = intent.key
                self.updateUnresolved()
                self.checkoutStage = .apple
                submittedToApple = true
                let result: IAPStorePurchase
                do {
                    result = try await self.store.purchase(quote: offer.store, token: context.appAccountToken,
                                                           historyGeneration: history.generation, eligibilityDeadline: eligibilityDeadline,
                                                           promotion: promotion, introEligibilityJws: context.introEligibilityJws)
                } catch let failure as IAPStoreRequestFailure {
                    guard self.current(epoch, owner) else { return }
                    try recovery.change {
                        guard $0.intents[owner]?.key == intent.key, $0.intents[owner]?.approvalPending != true else { return }
                        // purchase() threw without returning a transaction. Retain the retry
                        // key and token. Pending approvals and actual deliveries have their own state.
                        $0.intents[owner]?.requestFailed = true
                        $0.intents[owner]?.awaitingApple = false
                    }
                    self.trace("apple_request_failed purchase_result_received=false")
                    throw failure.underlying
                } catch let issue as IAPPreflightIssue {
                    // The quote changed before submission, or Apple explicitly rejected the offer.
                    if self.current(epoch, owner), offer.isEmployee { self.refreshRequested = true }
                    if recovery.state.intents[owner]?.key == intent.key {
                        try recovery.change { $0.intents.removeValue(forKey: owner) }
                    }
                    throw issue
                } catch IAPError.paymentsUnavailable {
                    guard self.current(epoch, owner) else { return }
                    // A preflight failure or explicit Apple product/permission rejection cannot have charged.
                    try recovery.change { $0.intents.removeValue(forKey: owner) }
                    throw IAPError.paymentsUnavailable
                }
                guard self.current(epoch, owner) else { return }
                switch result {
                case .success(let transaction):
                    guard transaction.accountToken == context.appAccountToken,
                          !recovery.conflictsWithRecoveryOwner(transaction, owner: owner) else {
                        // StoreKit has returned a result, not Ask to Buy. A verified
                        // different token is an account conflict, not an endless wait.
                        // A missing token remains ambiguous until explicit recovery.
                        try recovery.change {
                            guard $0.intents[owner]?.key == intent.key else { return }
                            $0.intents[owner]?.rejectedTransactionID = transaction.id
                            if transaction.accountToken != nil {
                                $0.intents[owner]?.awaitingApple = false
                            }
                        }
                        self.trace("purchase_token_mismatch ref=\(self.correlation(transaction.id)) token_present=\(transaction.accountToken != nil) ownership_changed=false")
                        self.updateUnresolved()
                        throw IAPError.ownership
                    }
                    // Transaction.updates may finish this transaction before purchase()
                    // returns. The existing worker owns pending until it exits; reopening
                    // it here after cleanup would leave a paid transaction stuck forever.
                    let joining = self.inFlight.contains("\(epoch)|\(transaction.id)")
                    try recovery.change {
                        $0.transactionOwners[transaction.id] = owner
                        if !joining || $0.pending[transaction.id] == owner {
                            $0.pending[transaction.id] = owner
                            $0.historicalChecks.removeValue(forKey: transaction.id)
                        }
                        $0.intents.removeValue(forKey: owner)
                    }
                    if joining {
                        self.trace("purchase_callback_joined ref=\(self.correlation(transaction.id)) pending=\(recovery.state.pending[transaction.id] == owner)")
                    }
                    guard self.current(epoch, owner) else { return }
                    self.analyticsPurchase?.record(stage: "store_result", outcome: "success")
                    self.checkoutStage = .confirming
                    let chainRef = transaction.originalID.map { self.correlation("chain:" + $0) } ?? "unknown"
                    self.trace("apple_success ref=\(self.correlation(transaction.id)) chain_ref=\(chainRef) requested_plan_present=\(offer.planId != nil) returned_product_matches=\(transaction.productID == id)")
                    self.purchaseOriginalID = transaction.originalID
                    self.purchaseMatchesRequest = transaction.productID == id && !transaction.revokedOrUpgraded
                    // StoreKit eligibility disappears on refresh. Keep the verified result for this purchase only.
                    self.purchaseFreeWeekEnd = offer.introTrialEligible && offer.store.freeWeek && !offer.grantUpgrade && transaction.isFreeTrial
                        && self.purchaseMatchesRequest ? transaction.expirationDate : nil
                    self.purchaseTransactionID = transaction.id
                    self.beginConfirmationWait(transaction.id, owner: owner, epoch: epoch)
                    await self.process(transaction, user: user, owner: owner, epoch: epoch, manual: false, context: context.contextId)
                case .pending:
                    try recovery.change {
                        if $0.intents[owner]?.key == intent.key { $0.intents[owner]?.approvalPending = true }
                    }
                    if self.current(epoch, owner) {
                        self.checkoutStage = .approval
                        self.analyticsPurchase?.record(stage: "store_result", outcome: "pending")
                        self.trace("apple_pending")
                        self.message = L10n.text("iap.pending.apple")
                        os_log("IAP purchase pending Apple approval", log: AppLog.network, type: .info)
                    }
                case .cancelled:
                    self.analyticsPurchase?.record(stage: "store_result", outcome: "cancelled")
                    self.analyticsPurchase = nil
                    try recovery.change { $0.intents.removeValue(forKey: owner) }
                    if self.current(epoch, owner) {
                        self.message = nil
                        if switching != nil {
                            // Cancelling the offer sheet does not cancel Apple's existing auto-renewal.
                            self.feedback = .init(kind: .unconfirmed, message: L10n.text("iap.employee.cancelled"),
                                                  canManageApple: true)
                            self.refreshRequested = true
                        }
                        self.trace("purchase_cancelled")
                        os_log("IAP purchase cancelled by user", log: AppLog.network, type: .info)
                    }
                }
            } catch {
                if self.current(epoch, owner), !(error is CancellationError),
                   submittedToApple || self.checkoutInputRevision == inputRevision {
                    self.present(error)
                    let unresolved = self.recovery?.state.intents[owner].map { $0.awaitingApple && $0.key == self.liveAppleRequests[owner] } == true
                        || self.hasBlockingConfirmation(owner)
                    // Preflight failures happen before Apple's purchase sheet. A
                    // concurrent old transaction must not make this unpaid attempt
                    // look like a new payment awaiting confirmation.
                    if let issue = error as? IAPPreflightIssue {
                        self.trace("preflight_blocked reason=\(issue) apple_started=false pending_confirmation=\(unresolved)")
                        if issue == .otherGroup {
                            self.refreshRequested = true
                            self.feedback = IAPPurchaseFeedback(kind: .subscriptionConflict, message: issue.localizedDescription,
                                                                canManageApple: true)
                        } else {
                            self.feedback = IAPPurchaseFeedback(kind: issue == .reviewRequired ? .ownershipReviewRequired : .preflightBlocked,
                                                                message: issue.localizedDescription)
                        }
                    } else if !unresolved, case IAPError.ownership = error {
                        self.feedback = IAPPurchaseFeedback(kind: .preflightBlocked, message: error.localizedDescription)
                    } else if !unresolved, case let IAPError.subscriptionConflict(conflict, _) = error {
                        self.blockOffer(id, conflict: conflict)
                        self.feedback = IAPPurchaseFeedback(kind: .subscriptionConflict,
                            message: error.localizedDescription, canManageApple: conflict?.canManageApple == true)
                    } else if !unresolved, case IAPError.server(_, 42205, _) = error {
                        self.blockOffer(id, conflict: nil)
                        self.feedback = IAPPurchaseFeedback(kind: .subscriptionConflict, message: error.localizedDescription)
                    } else {
                        self.feedback = IAPPurchaseFeedback(kind: unresolved ? .unconfirmed : .failure,
                            message: unresolved ? L10n.text("iap.purchase.unconfirmed") : error.localizedDescription)
                    }
                }
            }
            if self.current(epoch, owner) { self.updateUnresolved() }
        }
    }
    private func blockOffer(_ id: String, conflict: IAPSubscriptionConflict?) {
        guard let index = offers.firstIndex(where: { $0.id == id }) else { return }
        offers[index].purchasable = false
        offers[index].unavailableReason = "subscription_overlap"
        offers[index].subscriptionChannelConflict = conflict
    }
    /// UI restore entry points share this policy. A failed Apple request has no
    /// transaction checkpoint to query, so it needs Apple synchronization first.
    /// Processing confirmations keep their lightweight recheck behavior. Unknown
    /// ownership needs fresh Apple evidence, including after a sandbox history reset.
    func restoreFromUserAction(onResult: ((IAPPurchaseFeedback) -> Void)? = nil) {
        guard !busy else { return }
        let failedRequest = owner.flatMap { recovery?.state.intents[$0] }.map {
            $0.awaitingApple && $0.requestFailed == true && $0.approvalPending != true
        } ?? false
        let needsSupport = owner.map { recovery?.state.needsSupport.values.contains($0) == true } ?? false
        let awaitingApple = owner.flatMap { recovery?.state.intents[$0] }?.awaitingApple == true
        let synchronize = !hasUnresolvedPurchase || restoreRequired || needsSupport || awaitingApple || failedRequest
        trace("user_restore apple_sync=\(synchronize) failed_request=\(failedRequest)")
        restore(synchronizeWithApple: synchronize, onResult: onResult)
        if !restoreInProgress, let onResult {
            // run() can decline the request before it starts, e.g. after logout or throttling.
            let key = user == nil || owner == nil ? "iap.error.login" : "iap.error.rate"
            finishRestore(IAPPurchaseFeedback(kind: .restoreFailure, message: L10n.text(key)), onResult: onResult)
        }
    }

    var canCheckStatus: Bool {
        guard let owner = owner, let state = recovery?.state else { return false }
        return state.pending.keys.contains { state.canQueryStatus(for: $0, owner: owner) }
    }

    /// Explicitly query existing cases; no Apple authentication, transaction scan or JWS POST.
    func checkStatusFromUserAction() {
        guard canCheckStatus else { return }
        run(purchasing: false, checkingStatus: true) { user, owner, epoch in
            self.feedback = nil
            self.trace("status_check_started")
            let ids = self.recovery?.state.pending.filter { $0.value == owner }.map(\.key).sorted() ?? []
            for id in ids {
                guard self.current(epoch, owner), self.active else { return }
                guard self.recovery?.state.canQueryStatus(for: id, owner: owner) == true else { continue }
                await self.process(ConfirmationWork(id: id, transaction: nil, checkpointOnly: true),
                                   user: user, owner: owner, epoch: epoch, manual: true, refreshReadModels: false)
            }
            let loaded = await self.loadEntitlements(user, owner, epoch)
            await self.loadCatalog(user, owner, epoch)
            guard self.current(epoch, owner) else { return }
            self.updateUnresolved()
            if loaded == .loaded {
                self.accountRefreshRevision += 1
                if self.message == nil {
                    self.message = L10n.text(self.hasUnresolvedPurchase ? "iap.status.pending" : "iap.status.updated")
                }
            }
            self.trace("status_check_completed unresolved=\(self.hasUnresolvedPurchase)")
        }
    }

    // Billing presents its own result. Do not leave it queued for the next checkout.
    private func finishRestore(_ result: IAPPurchaseFeedback?, onResult: ((IAPPurchaseFeedback) -> Void)?) {
        if let onResult {
            message = nil
            onResult(result ?? IAPPurchaseFeedback(kind: .restoreResult, message: L10n.text("iap.restore.pending")))
        } else {
            message = result == nil ? L10n.text("iap.restore.pending") : nil
            feedback = result
        }
    }

    func restore(synchronizeWithApple: Bool = true, onResult: ((IAPPurchaseFeedback) -> Void)? = nil) {
        run(purchasing: false) { user, owner, epoch in
            if onResult == nil { self.feedback = nil }
            let analytics = AppAnalytics.begin(.purchase, [.operation: "restore"])
            self.trace("restore_started apple_sync=\(synchronizeWithApple) unresolved=\(self.hasUnresolvedPurchase)")
            defer { if self.current(epoch, owner) { self.restoreInProgress = false } }
            os_log("IAP restore started", log: AppLog.network, type: .info)
            self.restoreConfirmedDelivery = false
            self.manualRestoreEvidence = []
            self.manualSupportEvidence = []
            defer {
                if self.current(epoch, owner) {
                    self.manualRestoreEvidence = []
                    self.manualSupportEvidence = []
                }
            }
            do {
                if synchronizeWithApple { try await self.store.restore() }
                guard self.current(epoch, owner) else { return }
                let recovered = await self.recover(user, owner, epoch, manual: true)
                let accountRevision = self.accountRefreshRevision
                var loaded = await self.loadEntitlements(user, owner, epoch)
                guard self.current(epoch, owner) else { return }
                if synchronizeWithApple, recovered.complete, !recovered.accountConflict, loaded == .loaded {
                    try await self.archiveResetSandboxSupport(owner: owner, epoch: epoch)
                    guard self.current(epoch, owner) else { return }
                    try self.reconcileRestoredIntent(owner: owner)
                    try self.reconcileFailedRequest(owner: owner, scan: recovered)
                    try await self.reconcileEmptySandboxIntent(owner: owner, epoch: epoch)
                    guard self.current(epoch, owner) else { return }
                }
                // StoreKit updates can finish an outstanding transaction during the catalog read.
                // Build the restore feedback from the state that will actually be displayed.
                await self.loadCatalog(user, owner, epoch)
                guard self.current(epoch, owner) else { return }
                if loaded == .loaded, recovered.complete, !recovered.accountConflict,
                   self.accountRefreshRevision != accountRevision {
                    // A delivery may have changed membership after our first entitlement read.
                    let latestRevision = self.accountRefreshRevision
                    loaded = await self.loadEntitlements(user, owner, epoch)
                    guard self.current(epoch, owner) else { return }
                    if loaded == .loaded, self.accountRefreshRevision != latestRevision { loaded = .deferred }
                }
                self.updateUnresolved()
                let result: String
                let completion: IAPPurchaseFeedback?
                if recovered.accountConflict {
                    completion = IAPPurchaseFeedback(kind: .restoreAccountConflict, message: L10n.text("iap.restore.account_conflict"))
                    result = "account_conflict"
                } else if !recovered.complete || loaded == .failed {
                    completion = IAPPurchaseFeedback(kind: .restoreFailure, message: L10n.text("iap.restore.failed"))
                    result = "failed"
                } else if loaded == .deferred {
                    completion = nil
                    result = "deferred"
                } else if self.restoreRequired || self.hasUnresolvedPurchase || self.recovery?.state.pending.contains(where: { $0.value == owner && self.recovery?.state.awaitingStoreFinish[$0.key] != owner }) == true || self.supportReference != nil {
                    if synchronizeWithApple && self.confirmedMembershipWithOlderCases(owner: owner) {
                        completion = IAPPurchaseFeedback(kind: .restoreResult, message: L10n.text("iap.restore.active_with_history"))
                        result = "active_with_history"
                    } else {
                        completion = nil
                        result = "unconfirmed"
                    }
                } else {
                    let active = self.entitlements?.membership.active == true
                    let matchedAppleChain = self.entitlements?.membership.sources.contains {
                        $0.provider == "apple" && $0.active && $0.originalTransactionId.map(recovered.activeChains.contains) == true
                    } == true
                    var details: String
                    if active && !matchedAppleChain && !self.restoreConfirmedDelivery {
                        details = L10n.text("iap.restore.account_active")
                    } else {
                        details = L10n.text(active ? "iap.restore.success" : "iap.restore.empty")
                    }
                    if let productID = self.offers.first(where: { self.scheduledSource(for: $0.id) != nil })?.id,
                       let source = self.scheduledSource(for: productID) {
                        details += "\n" + self.scheduledMessage(source, productID: productID)
                    }
                    completion = IAPPurchaseFeedback(kind: .restoreResult, message: details)
                    result = active ? "active" : "empty"
                }
                if loaded == .loaded {
                    self.accountRefreshRevision += 1
                }
                self.updateCheckoutReadiness(loaded, recovered)
                self.finishRestore(completion, onResult: onResult)
                analytics.record(stage: "end", outcome: result)
                self.trace("restore_completed result=\(result) pending=\(self.recovery?.state.pending.values.filter { $0 == owner }.count ?? 0)")
                os_log("IAP restore completed; result=%{public}@", log: AppLog.network, type: .info, result)
            } catch {
                if self.current(epoch, owner), !(error is CancellationError) {
                    self.present(error, notify: false)
                    analytics.record(stage: "end", outcome: "failed", fields: [.reasonCode: AppAnalytics.reason(error)])
                    self.finishRestore(IAPPurchaseFeedback(kind: .restoreFailure, message: L10n.text("iap.restore.failed")),
                                       onResult: onResult)
                }
            }
        }
    }
    private func confirmedMembershipWithOlderCases(owner: String) -> Bool {
        guard let recovery, let entitlements, entitlements.environment == environment,
              entitlements.membership.active, !restoreRequired, !hasBlockingConfirmation(owner),
              recovery.state.intents[owner]?.awaitingApple != true,
              recovery.state.needsSupport.values.contains(owner),
              recovery.state.pending.allSatisfy({ id, pendingOwner in
                  pendingOwner != owner || recovery.state.needsSupport[id] == owner || recovery.state.awaitingStoreFinish[id] == owner
              }) else { return false }
        return manualRestoreEvidence.contains { transaction in
            guard let originalID = transaction.originalID, !originalID.isEmpty,
                  recovery.owner(of: transaction) == owner else { return false }
            return entitlements.membership.sources.contains {
                $0.provider == "apple" && $0.active && $0.originalTransactionId == originalID
            }
        }
    }

    /// A sandbox reset is not a fulfillment or an ownership decision. Retain the
    /// support evidence for investigation, but stop using absent, unowned sandbox
    /// history as a permanent local checkout lock. Every new purchase still preflights.
    private func archiveResetSandboxSupport(owner: String, epoch: Int) async throws {
        guard let recovery = recovery, current(epoch, owner), active,
              environment == "sandbox", entitlements?.environment == "sandbox",
              recovery.state.intents[owner] == nil, purchaseTransactionID == nil else { return }
        func candidates() -> [String: AppleIAPRecoveryStore.ArchivedSandboxSupport] {
            var result: [String: AppleIAPRecoveryStore.ArchivedSandboxSupport] = [:]
            for (id, pendingOwner) in recovery.state.pending {
                guard pendingOwner == owner, recovery.state.needsSupport[id] == owner,
                      manualSupportEvidence.contains(id),
                      recovery.state.supportReasons[id] == IAPSupportReason.unverified.rawValue,
                      recovery.state.transactionOwners[id] == nil,
                      recovery.state.historicalChecks[id] == nil,
                      !inFlight.contains("\(epoch)|\(id)"),
                      let confirmation = recovery.state.confirmations[id], confirmation.environment == "sandbox" else { continue }
                result[id] = .init(owner: owner, confirmation: confirmation,
                    supportReference: recovery.state.supportReferences[id],
                    supportReason: IAPSupportReason.unverified.rawValue, archivedAt: .distantPast)
            }
            return result
        }
        let before = candidates()
        guard !before.isEmpty else { return }
        let entitlementRevision = entitlementLoadRevision
        guard let historyGeneration = try await store.emptySandboxHistoryGeneration(),
              current(epoch, owner), active, historyGeneration == store.historyGeneration,
              entitlementRevision == entitlementLoadRevision,
              recovery.state.intents[owner] == nil, purchaseTransactionID == nil,
              candidates() == before else { return }
        try recovery.change { state in
            for (id, record) in before {
                state.archivedSandboxSupport[id] = .init(owner: owner, confirmation: record.confirmation,
                    supportReference: record.supportReference, supportReason: record.supportReason, archivedAt: Date())
                state.pending.removeValue(forKey: id)
                state.needsSupport.removeValue(forKey: id)
                state.confirmations.removeValue(forKey: id)
                state.supportReferences.removeValue(forKey: id)
                state.supportReasons.removeValue(forKey: id)
            }
        }
        for id in before.keys {
            polls.removeValue(forKey: id)?.cancel()
            receiptlessPolls.remove(id)
            pollAttempts.removeValue(forKey: id)
            pollingStarted.removeValue(forKey: id)
            retryNotBefore.removeValue(forKey: id)
            resultReadQueue.removeAll { $0 == id }
        }
        trace("sandbox_support_archived count=\(before.count) apple_history_empty=true ownership_changed=false")
    }

    /// A thrown purchase call is not Ask to Buy. After explicit Apple sync and
    /// successful transaction/server recovery, release only its UI lock. Keep its
    /// idempotency key and all ownership metadata for retries and late deliveries.
    /// Missing legacy outcome markers and genuine pending approvals are untouched.
    private func reconcileFailedRequest(owner: String, scan: RecoveryScanResult) throws {
        guard let recovery = recovery, let intent = recovery.state.intents[owner],
              intent.awaitingApple, intent.requestFailed == true, intent.approvalPending != true,
              !restoreRequired, !hasBlockingConfirmation(owner), purchaseTransactionID == nil,
              let entitlements, entitlements.environment == environment,
              scan.generation == store.historyGeneration else { return }
        let state = recovery.state
        let pending = state.pending.filter { $0.value == owner }.keys
        let support = state.needsSupport.filter { $0.value == owner }.keys
        // A support case from an earlier purchase may remain open indefinitely.
        // Only disregard it for this failed request if a full Apple scan did not
        // return its transaction. Keep every case, receipt and ownership record.
        guard Set(pending).union(support).allSatisfy({ id in
            scan.missingIDs.contains(id) && state.pending[id] == owner && state.needsSupport[id] == owner
                && state.confirmations[id]?.environment == entitlements.environment
                && state.supportReasons[id] == IAPSupportReason.accountConflict.rawValue
        }) else { return }
        try recovery.change {
            guard $0.intents[owner]?.key == intent.key else { return }
            $0.intents[owner]?.awaitingApple = false
        }
        trace("failed_request_reconciled retry_key_preserved=true")
    }

    /// Recover old builds' unclassified attempts after an explicit, complete
    /// sandbox reset/restore. Release the UI wait, not the retry key or late-
    /// transaction ownership checks. Production and known approvals stay protected.
    private func reconcileEmptySandboxIntent(owner: String, epoch: Int) async throws {
        guard let recovery = recovery, current(epoch, owner), active,
              environment == "sandbox", entitlements?.environment == "sandbox",
              entitlements?.membership.active == false,
              let intent = recovery.state.intents[owner], intent.awaitingApple,
              intent.approvalPending != true, intent.requestFailed != true,
              purchaseTransactionID == nil, !restoreRequired,
              !recovery.state.pending.values.contains(owner),
              !recovery.state.needsSupport.values.contains(owner),
              !hasBlockingConfirmation(owner) else { return }
        let revision = entitlementLoadRevision
        guard let historyGeneration = try await store.emptySandboxHistoryGeneration(),
              current(epoch, owner), active, historyGeneration == store.historyGeneration,
              revision == entitlementLoadRevision,
              environment == "sandbox", entitlements?.environment == "sandbox",
              entitlements?.membership.active == false,
              let latest = recovery.state.intents[owner], latest.key == intent.key,
              latest.awaitingApple, latest.approvalPending != true, latest.requestFailed != true,
              purchaseTransactionID == nil, !restoreRequired,
              !recovery.state.pending.values.contains(owner),
              !recovery.state.needsSupport.values.contains(owner),
              !hasBlockingConfirmation(owner) else { return }
        try recovery.change { $0.intents[owner]?.awaitingApple = false }
        trace("sandbox_intent_reconciled apple_history_empty=true retry_key_preserved=true ownership_changed=false")
    }

    /// Resolve an orphaned attempt only from a user-requested Apple sync, a
    /// server-completed transaction, and fresh matching Apple entitlement evidence.
    private func reconcileRestoredIntent(owner: String) throws {
        guard let recovery = recovery, let intent = recovery.state.intents[owner],
              intent.awaitingApple, intent.approvalPending != true,
              !recovery.state.pending.values.contains(owner),
              !recovery.state.needsSupport.values.contains(owner),
              let entitlements = entitlements, entitlements.environment == environment,
              entitlements.membership.active,
              let offer = offerForEvidence(intent.product),
              let planID = offer.planId else { return }
        let matched = manualRestoreEvidence.contains { transaction in
            guard let originalID = transaction.originalID, !originalID.isEmpty,
                  recovery.owner(of: transaction) == owner else { return false }
            return entitlements.membership.sources.contains { source in
                guard source.provider == "apple", source.active,
                      source.originalTransactionId == originalID else { return false }
                let activePurchase = transaction.productID == intent.product && source.planId == planID
                    && (source.currentProductId == intent.product || (!offer.isEmployee && source.currentProductId == nil))
                return activePurchase || source.schedules(productID: intent.product, planID: planID, originalID: originalID)
            }
        }
        guard matched else {
            trace("restore_intent_resolution matched=false evidence=\(manualRestoreEvidence.count)")
            return
        }
        try recovery.change {
            guard $0.intents[owner]?.key == intent.key, $0.intents[owner]?.approvalPending != true else { return }
            $0.intents.removeValue(forKey: owner)
        }
        trace("restore_intent_resolution matched=true")
    }

    private func run(purchasing: Bool, checkingStatus: Bool = false, _ body: @escaping (LoginUser, String, Int) async -> Void) {
        guard !busy, let user = user, let owner = owner else { return }
        guard Date() >= requestNotBefore else { message = L10n.text("iap.error.rate"); return }
        let epoch = generation
        stopCatalogRecheck()
        busy = true
        purchaseInProgress = purchasing
        restoreInProgress = !purchasing && !checkingStatus
        self.checkingStatus = checkingStatus
        if purchasing { checkoutStage = .preparing }
        trace("action_started purchase=\(purchasing) refreshing=\(refreshing)")
        message = nil
        operation = Task { [weak self] in
            await body(user, owner, epoch)
            guard let self = self, self.current(epoch, owner) else { return }
            self.busy = false
            self.checkingStatus = false
            self.scheduleEntitlementRefresh()
            self.updateUnresolved()
            self.trace("action_completed purchase=\(purchasing) stage=\(self.checkoutStage.rawValue)")
            self.operation = nil
            if self.refreshRequested, self.active {
                self.refreshRequested = false
                os_log("IAP coalesced refresh started after operation", log: AppLog.network, type: .info)
                self.refresh()
            }
        }
    }
    private struct RecoveryScanResult {
        var complete = false
        var generation: Int?
        var missingIDs = Set<String>()
        var activeChains = Set<String>()
        var accountConflict = false
        var historyReadFailed = false
        var canUseIndependentPreflight = false
    }

    private func updateCheckoutReadiness(_ loaded: ReadOutcome, _ scan: RecoveryScanResult) {
        // An already initialized checkout still performs a fresh verified preflight for every purchase.
        guard !checkoutReady else { return }
        guard loaded == .loaded, environment != nil, !offers.isEmpty else {
            checkoutReadiness = .notReady
            return
        }
        if scan.complete || scan.canUseIndependentPreflight { checkoutReadiness = .ready }
        else { checkoutReadiness = scan.historyReadFailed ? .historyUnavailable : .notReady }
    }
    @discardableResult private func recover(_ user: LoginUser, _ owner: String, _ epoch: Int, manual: Bool) async -> RecoveryScanResult {
        var result = RecoveryScanResult()
        guard current(epoch, owner), active else { return result }
        if recovery == nil {
            do {
                let reopened = try AppleIAPRecoveryStore(url: recoveryURL)
                recovery = reopened
                entitlementRefreshes = reopened.state.entitlementRefreshes.filter { $0.value.owner == owner }
            } catch {
                present(IAPError.storage, notify: manual)
                return result
            }
        }
        guard let recovery else { return result }
        restoreRequiredTransactions = []
        let previouslyUnfinished = Set(unfinishedOwnedTransactions.keys)
        let storeGeneration = store.historyGeneration
        let pending = Set(recovery.state.pending.filter { $0.value == owner }.map(\.key))
        var historyIDs = pending
        if manual, let intent = recovery.state.intents[owner], intent.awaitingApple,
           let id = intent.rejectedTransactionID {
            // An old receipt returned by purchase() may now exist only in Transaction.all.
            historyIDs.insert(id)
        }
        var seen = Set<String>()
        var scanned = true
        do {
            try await store.recover(pendingIDs: historyIDs) { transaction in
                guard self.current(epoch, owner), self.active else { return }
                seen.insert(transaction.id)
                if manual, !transaction.revokedOrUpgraded,
                   let expiry = transaction.expirationDate, expiry > Date(), let chain = transaction.originalID {
                    result.activeChains.insert(chain)
                }
                // Keep this outcome local to this scan/account. Skipped foreign
                // transactions must not become a successful or empty restore.
                if manual, recovery.conflictsWithRecoveryOwner(transaction, owner: owner) {
                    result.accountConflict = true
                }
                await self.process(transaction, user: user, owner: owner, epoch: epoch, manual: manual, refreshReadModels: false)
            }
        } catch {
            scanned = false
            result.historyReadFailed = !(error is IAPStoreReadTimeout)
            // An isolated invalid item is never a delivery or cleanup proof. A fresh
            // purchase can still be checked using the complete history by the server.
            if case IAPError.verification = error, recovery.state.intents[owner]?.awaitingApple != true {
                result.canUseIndependentPreflight = true
            }
            if current(epoch, owner) { present(error, notify: manual) }
        }
        guard current(epoch, owner), active else { return result }
        // A durable syncId is independently queryable even when StoreKit no longer returns
        // the transaction (or its scan failed). Never manufacture a receipt for this path.
        let missing = pending.subtracting(seen).sorted()
        trace("recovery_resume pending=\(pending.count) observed=\(pending.intersection(seen).count) missing=\(missing.count) scan_ok=\(scanned)")
        if scanned, store.historyGeneration == storeGeneration {
            if manual {
                result.generation = storeGeneration
                result.missingIDs = Set(missing)
            }
            for id in previouslyUnfinished.subtracting(seen) {
                unfinishedOwnedTransactions.removeValue(forKey: id)
            }
            // Old installs can have a pending ID without a receipt or a server case.
            // Keep confirmed ownership and all queryable cases for late delivery.
            let orphaned = missing.filter {
                recovery.state.pending[$0] == owner && recovery.state.confirmations[$0] == nil
                    && recovery.state.needsSupport[$0] == nil && recovery.state.awaitingStoreFinish[$0] == nil
                    && recovery.state.transactionOwners[$0] == nil && purchaseTransactionID != $0
                    && !inFlight.contains("\(epoch)|\($0)") && polls[$0] == nil
            }
            if !orphaned.isEmpty {
                do {
                    try recovery.change { state in
                        for id in orphaned {
                            state.pending.removeValue(forKey: id)
                            state.historicalChecks.removeValue(forKey: id)
                        }
                    }
                } catch { present(error, notify: manual) }
            }
        }
        for id in missing where recovery.state.pending[id] == owner && recovery.state.confirmations[id] != nil {
            guard current(epoch, owner), active else { return result }
            // Keep the explicit restore's status query eligible if the read budget defers it.
            // An automatic retry would otherwise skip a support case at the head of the queue.
            await process(ConfirmationWork(id: id, transaction: nil, checkpointOnly: manual), user: user, owner: owner,
                          epoch: epoch, manual: manual, refreshReadModels: false)
        }
        result.complete = scanned && current(epoch, owner)
        return result
    }
    private struct ConfirmationWork {
        let id: String
        let transaction: IAPTransaction?
        var checkpointOnly = false
    }
    private func process(_ transaction: IAPTransaction, user: LoginUser, owner: String, epoch: Int,
                         manual: Bool, context: String? = nil, refreshReadModels: Bool = true) async {
        guard current(epoch, owner), active else { return }
        // Upgrade a checkpoint-only retry as soon as verified StoreKit evidence is available.
        if receiptlessPolls.remove(transaction.id) != nil {
            polls.removeValue(forKey: transaction.id)?.cancel()
        }
        await process(ConfirmationWork(id: transaction.id, transaction: transaction), user: user, owner: owner,
                      epoch: epoch, manual: manual, context: context, refreshReadModels: refreshReadModels)
    }
    private func process(_ work: ConfirmationWork, user: LoginUser, owner: String, epoch: Int,
                         manual: Bool, context: String? = nil, refreshReadModels: Bool = true) async {
        let flightKey = "\(epoch)|\(work.id)"
        guard current(epoch, owner), active, !inFlight.contains(flightKey) else { return }
        guard let recovery = recovery else { present(IAPError.storage); return }
        let knownOwner: String?
        if let transaction = work.transaction {
            guard !recovery.conflictsWithRecoveryOwner(transaction, owner: owner) else { return }
            // A manual restore may have a server checkpoint before ownership is confirmed.
            // Resume that account's query without granting ownership or overriding a known owner.
            let checkpointOwner = recovery.state.confirmations[work.id] != nil ? recovery.state.pending[work.id] : nil
            knownOwner = recovery.owner(of: transaction) ?? checkpointOwner
        } else {
            guard recovery.state.pending[work.id] == owner else { return }
            if let recordedOwner = recovery.state.transactionOwners[work.id], recordedOwner != owner { return }
            knownOwner = owner
        }
        if manual, knownOwner == nil, work.transaction != nil {
            restoreSubmissionConsent.insert(work.id)
        }
        let maySubmitRestoredTransaction = knownOwner == nil && work.transaction != nil
            && restoreSubmissionConsent.contains(work.id)
        guard knownOwner == owner || maySubmitRestoredTransaction else {
            restoreRequiredTransactions.insert(work.id)
            return
        }
        // A restore checkpoint authorizes querying this case. Only verified unfinished
        // StoreKit evidence with a matching owner can hold up another payment.
        if let transaction = work.transaction {
            if transaction.needsFinish, !transaction.revokedOrUpgraded, recovery.owner(of: transaction) == owner {
                unfinishedOwnedTransactions[work.id] = transaction.expirationDate ?? .distantFuture
            } else {
                unfinishedOwnedTransactions.removeValue(forKey: work.id)
            }
        }
        restoreRequiredTransactions.remove(work.id)
        if manual {
            receiptlessPolls.remove(work.id)
            polls.removeValue(forKey: work.id)?.cancel()
            pollingStarted.removeValue(forKey: work.id)
            // Preserve backoff across repeated taps; only a new foreground session resets it.
        }
        if !manual, polls[work.id] != nil { return }
        if Date() < requestNotBefore || (!manual && Date() < (retryNotBefore[work.id] ?? .distantPast)) {
            schedulePoll(work, user: user, owner: owner, epoch: epoch, delay: max(1, Int(ceil(max(requestNotBefore.timeIntervalSinceNow, (retryNotBefore[work.id] ?? .distantPast).timeIntervalSinceNow)))))
            return
        }
        if !manual && !work.checkpointOnly && recovery.state.needsSupport[work.id] == owner {
            message = L10n.text("iap.support.retry")
            return
        }
        inFlight.insert(flightKey)
        stopCatalogRecheck()
        manualSupportEvidence.remove(work.id)
        var ownsResultReadSlot = false
        defer {
            if generation == epoch, ownsResultReadSlot { resultReadInFlight = false }
            inFlight.remove(flightKey)
            if current(epoch, owner) {
                updateUnresolved()
                if recovery.state.pending[work.id] == nil { markers.removeValue(forKey: work.id) }
            }
        }
        do {
            if let transaction = work.transaction {
                let historical = !transaction.needsFinish && recovery.state.transactionOwners[work.id] == owner
                    && purchaseTransactionID != work.id
                if recovery.state.pending[work.id] != owner || (recovery.state.historicalChecks[work.id] == owner) != historical
                    || recovery.state.awaitingStoreFinish[work.id] != nil {
                    try recovery.change {
                        $0.pending[work.id] = owner
                        // Reappearing Apple evidence must pass a fresh server check, even
                        // if this transaction previously had a terminal server result.
                        $0.awaitingStoreFinish.removeValue(forKey: work.id)
                        if historical { $0.historicalChecks[work.id] = owner }
                        else { $0.historicalChecks.removeValue(forKey: work.id) }
                    }
                    trace("confirmation_kind ref=\(correlation(work.id)) historical=\(historical)")
                }
            }
            updateUnresolved()
            let marker = correlation(work.id)
            let checkpoint = manual && work.transaction != nil && recovery.state.needsSupport[work.id] == owner ? nil : recovery.state.confirmations[work.id]
            if work.checkpointOnly && checkpoint == nil { throw IAPError.unavailable }
            if checkpoint != nil {
                if !resultReadQueue.contains(work.id) { resultReadQueue.append(work.id) }
                let remaining = nextReadAt - ProcessInfo.processInfo.systemUptime
                guard !resultReadInFlight, foregroundReadsWaiting == 0, resultReadQueue.first == work.id, remaining <= 0 else {
                    trace("result_read_deferred ref=\(marker) reason=shared_read_budget queued=\(resultReadQueue.count)")
                    let position = resultReadQueue.firstIndex(of: work.id) ?? 0
                    let wait = max(0, remaining) + Double(position) * readInterval
                    schedulePoll(work, user: user, owner: owner, epoch: epoch, delay: max(1, Int(ceil(min(86400, wait)))))
                    return
                }
                resultReadInFlight = true
                ownsResultReadSlot = true
                resultReadQueue.removeFirst()
                nextReadAt = ProcessInfo.processInfo.systemUptime + readInterval
            }
            trace("confirmation_started ref=\(marker) mode=\(manual ? "manual" : "automatic")")
            // Sandbox renewals may leave many unfinished transactions. Space new sync POSTs
            // without sleeping inside the foreground operation. GETs use the shared read budget above.
            if checkpoint == nil {
                let remaining = nextSyncStart.timeIntervalSinceNow
                if lastSyncTransactionID != work.id, remaining > 0 {
                    trace("sync_deferred ref=\(marker) reason=local_rate_budget")
                    schedulePoll(work, user: user, owner: owner, epoch: epoch, delay: max(1, Int(ceil(remaining))))
                    return
                }
                lastSyncTransactionID = work.id
                nextSyncStart = Date().addingTimeInterval(3)
            }
            let result = try await IAPDiagnosticContext.$reference.withValue(marker) {
                if let checkpoint = checkpoint {
                    do { return try await api.result(id: checkpoint.syncID, user: user) }
                    catch IAPError.server(404, _, _) {
                        guard current(epoch, owner) else { throw CancellationError() }
                        // Without signed evidence, keep the checkpoint for a later StoreKit recovery.
                        if work.transaction != nil { try recovery.change { $0.confirmations.removeValue(forKey: work.id) } }
                        throw IAPError.unavailable
                    }
                } else {
                    guard let transaction = work.transaction else { throw IAPError.unavailable }
                    do { return try await api.sync(jws: transaction.jws, context: context, user: user) }
                    catch IAPError.server(_, 42206, _) where context != nil {
                        guard current(epoch, owner) else { throw CancellationError() }
                        return try await api.sync(jws: transaction.jws, context: nil, user: user)
                    }
                }
            }
            guard current(epoch, owner) else { return }
            guard result.transactionId == work.id, !result.syncId.isEmpty,
                  checkpoint == nil || (checkpoint?.syncID == result.syncId && checkpoint?.environment == result.environment),
                  ["production", "sandbox"].contains(result.environment),
                  environment == nil || environment == result.environment else { throw IAPError.invalidResponse }
            trace("sync_result ref=\(marker) state=\(result.status == "processing" ? "processing" : result.status == "completed" ? "completed" : result.status == "needs_support" ? "needs_support" : "unknown") finish=\(result.finishAllowed) fulfillment=\(["granted", "already_granted", "expired", "revoked"].contains(result.fulfillment ?? "") ? result.fulfillment! : "none") attempt=\(pollAttempts[work.id] ?? 0)")
            if result.permitsFinish(transactionID: work.id) {
                if purchaseTransactionID == work.id, ["granted", "already_granted"].contains(result.fulfillment ?? "") {
                    rememberEntitlementRefresh(transactionID: work.id, owner: owner, environment: result.environment)
                }
                // Keep confirmed ownership even after finish for later renewal/restoration.
                if recovery.state.transactionOwners[work.id] != owner {
                    try recovery.change { $0.transactionOwners[work.id] = owner }
                }
                restoreSubmissionConsent.remove(work.id)
                if let transaction = work.transaction {
                    if transaction.needsFinish {
                        let started = ProcessInfo.processInfo.systemUptime
                        await transaction.finish()
                        trace("apple_finish_completed ref=\(marker) elapsed_ms=\(IAPDiagnostics.elapsed(since: started))")
                    }
                } else if recovery.state.historicalChecks[work.id] != owner {
                    // Delivery is complete, but we cannot manufacture a StoreKit finish.
                    // Refresh the account before removing the delivery block. Preserve the
                    // checkpoint for a fresh server check when Apple supplies the transaction.
                    let loaded = await loadEntitlements(user, owner, epoch)
                    guard current(epoch, owner), active, loaded == .loaded,
                          entitlements?.environment == result.environment else { return }
                    try recovery.change {
                        $0.awaitingStoreFinish[work.id] = owner
                        $0.needsSupport.removeValue(forKey: work.id)
                        $0.supportReferences.removeValue(forKey: work.id)
                        $0.supportReasons.removeValue(forKey: work.id)
                    }
                    polls.removeValue(forKey: work.id)?.cancel()
                    receiptlessPolls.remove(work.id)
                    retryNotBefore.removeValue(forKey: work.id)
                    pollAttempts.removeValue(forKey: work.id)
                    pollingStarted.removeValue(forKey: work.id)
                    accountRefreshRevision += 1
                    updateUnresolved()
                    trace("delivery_confirmed_awaiting_store_finish ref=\(marker)")
                    await completePurchaseFeedback(result, transactionID: work.id,
                                                   user: user, owner: owner, epoch: epoch, loaded: loaded)
                    if refreshReadModels { await loadCatalog(user, owner, epoch) }
                    return
                }
                let hadSupportReference = recovery.state.supportReferences[work.id] != nil
                try recovery.change {
                    $0.confirmations.removeValue(forKey: work.id)
                    $0.pending.removeValue(forKey: work.id)
                    $0.historicalChecks.removeValue(forKey: work.id)
                    $0.awaitingStoreFinish.removeValue(forKey: work.id)
                    $0.needsSupport.removeValue(forKey: work.id)
                    $0.supportReferences.removeValue(forKey: work.id)
                    $0.supportReasons.removeValue(forKey: work.id)
                    if !purchaseInProgress, let transaction = work.transaction, let intent = $0.intents[owner], intent.awaitingApple {
                        let matchesAttempt = intent.rejectedTransactionID.map { $0 == transaction.id }
                            ?? (intent.product == transaction.productID && transaction.purchaseDate >= intent.createdAt)
                        if matchesAttempt { $0.intents.removeValue(forKey: owner) }
                    }
                }
                guard current(epoch, owner) else { return }
                if restoreInProgress, let transaction = work.transaction, !transaction.revokedOrUpgraded,
                   transaction.expirationDate.map({ $0 > Date() }) != false,
                   ["granted", "already_granted"].contains(result.fulfillment ?? "") {
                    restoreConfirmedDelivery = true
                }
                if manual, restoreInProgress, let transaction = work.transaction,
                   ["granted", "already_granted"].contains(result.fulfillment ?? "") {
                    manualRestoreEvidence.append(transaction)
                }
                if let transaction = work.transaction, let intent = recovery.state.intents[owner] {
                    trace("restore_intent_match product_matches=\(intent.product == transaction.productID) purchase_after_intent=\(transaction.purchaseDate >= intent.createdAt) approval_pending=\(intent.approvalPending == true)")
                    let requested = offerForEvidence(intent.product)
                    let returned = offerForEvidence(transaction.productID)
                    let sources = entitlements?.membership.sources ?? []
                    trace("restore_product_comparison requested_level=\(requested?.store.groupLevel ?? -1) returned_level=\(returned?.store.groupLevel ?? -1) same_group=\(requested != nil && returned != nil && requested?.store.subscriptionGroupID == returned?.store.subscriptionGroupID) purchase_delta_s=\(Int(transaction.purchaseDate.timeIntervalSince(intent.createdAt))) active_requested=\(sources.contains { $0.provider == "apple" && $0.active && $0.planId != nil && $0.planId == requested?.planId }) renewal_requested=\(sources.contains { $0.provider == "apple" && $0.active && $0.renewalProductId == intent.product }) chain_matched=\(sources.contains { $0.provider == "apple" && $0.originalTransactionId != nil && $0.originalTransactionId == transaction.originalID })")

                }
                unfinishedOwnedTransactions.removeValue(forKey: work.id)
                if hadSupportReference { trace("support_reference_cleared ref=\(marker)") }
                updateSupportReference()
                retryNotBefore.removeValue(forKey: work.id)
                polls.removeValue(forKey: work.id)?.cancel()
                receiptlessPolls.remove(work.id)
                pollAttempts.removeValue(forKey: work.id)
                pollingStarted.removeValue(forKey: work.id)
                if purchaseTransactionID == work.id { checkoutStage = .confirming }
                else { updateUnresolved() }
                accountRefreshRevision += 1
                trace("transaction_finished ref=\(marker)")
                // Successful reconciliation is silent. Direct purchases/restores have their own feedback.
                os_log("IAP transaction finished after server confirmation", log: AppLog.network, type: .info)
                // Batch recovery refreshes once after scanning all transactions.
                if refreshReadModels || purchaseTransactionID == work.id {
                    let loaded = await loadEntitlements(user, owner, epoch)
                    // Show the second confirmation only after trial eligibility and the ordinary
                    // product are refreshed, so a fast tap cannot re-open the trial sheet.
                    let reloadFirst = purchaseTransactionID == work.id && purchaseEmployeeAction == .trial
                    if reloadFirst { await loadCatalog(user, owner, epoch) }
                    await completePurchaseFeedback(result, transactionID: work.id,
                                                   user: user, owner: owner, epoch: epoch, loaded: loaded)
                    if !reloadFirst { await loadCatalog(user, owner, epoch) }
                    // purchase() can also return while the listener is refreshing the
                    // catalog, after its first opportunity to deliver purchase feedback.
                    // Reuse this verified result, without a second sync or finish.
                    if current(epoch, owner), purchaseTransactionID == work.id {
                        trace("purchase_callback_completed_late ref=\(marker)")
                        let latest = await loadEntitlements(user, owner, epoch)
                        await completePurchaseFeedback(result, transactionID: work.id,
                                                       user: user, owner: owner, epoch: epoch, loaded: latest)
                    }
                }
                return
            }
            if result.status == "needs_support" {
                let confirmation = AppleIAPRecoveryStore.Confirmation(syncID: result.syncId, environment: result.environment)
                let reference = result.supportReference?.trimmingCharacters(in: .whitespacesAndNewlines)
                let sameCase = recovery.state.needsSupport[work.id] == owner && recovery.state.confirmations[work.id] == confirmation
                let receivedReference = reference?.isEmpty == false
                try recovery.change {
                    // A missing field on the same case must not erase a known reference.
                    // A different owner or case must never inherit the old reference.
                    if !sameCase {
                        $0.supportReferences.removeValue(forKey: work.id)
                        $0.supportReasons.removeValue(forKey: work.id)
                    }
                    $0.supportReasons[work.id] = result.supportReason.flatMap(IAPSupportReason.init(rawValue:))?.rawValue
                    $0.awaitingStoreFinish.removeValue(forKey: work.id)
                    $0.needsSupport[work.id] = owner
                    $0.confirmations[work.id] = confirmation
                    if let reference = reference, !reference.isEmpty {
                        $0.supportReferences[work.id] = String(reference.prefix(64))
                    }
                }
                if manual { manualSupportEvidence.insert(work.id) }
                restoreSubmissionConsent.remove(work.id)
                trace("support_reference_saved ref=\(marker) received=\(receivedReference) retained=\(!receivedReference && recovery.state.supportReferences[work.id] != nil) same_case=\(sameCase)")
                updateUnresolved()
                message = nil
                // Support details stay visible inline in checkout, without a modal.
                feedback = nil
                return
            }
            guard result.status == "processing", let delay = result.retryAfterSeconds,
                  (1...86400).contains(delay) else { throw IAPError.invalidResponse }
            let confirmation = AppleIAPRecoveryStore.Confirmation(syncID: result.syncId, environment: result.environment)
            if recovery.state.confirmations[work.id] != confirmation || recovery.state.needsSupport[work.id] != nil
                || recovery.state.supportReferences[work.id] != nil || recovery.state.supportReasons[work.id] != nil
                || recovery.state.awaitingStoreFinish[work.id] != nil {
                try recovery.change {
                    $0.confirmations[work.id] = confirmation
                    // A case can resume processing with the SAME syncId after server recovery.
                    $0.needsSupport.removeValue(forKey: work.id)
                    $0.supportReferences.removeValue(forKey: work.id)
                    $0.supportReasons.removeValue(forKey: work.id)
                    $0.awaitingStoreFinish.removeValue(forKey: work.id)
                }
            }
            let attempts = min(10, (pollAttempts[work.id] ?? 0) + 1)
            restoreSubmissionConsent.remove(work.id)
            pollAttempts[work.id] = attempts
            if purchaseTransactionID == work.id {
                // Keep the purchase presentation stable until completion or the bounded UI timer.
                if confirmationWait == nil { checkoutStage = .deferred }
            } else { updateUnresolved() }
            // During the short user-visible confirmation window, follow the server interval
            // without adding historical-recovery backoff. Shared budget and 429 cooling still apply.
            let interactive = purchaseTransactionID == work.id && confirmationWait != nil && checkoutStage == .confirming
            let wait = interactive ? delay : max(delay, min(30, attempts * 3))
            trace("confirmation_poll ref=\(marker) interactive=\(interactive) server_delay_s=\(delay) delay_s=\(wait)")
            schedulePoll(work, user: user, owner: owner, epoch: epoch, delay: wait)
        } catch {
            if current(epoch, owner) {
                present(error, notify: purchaseTransactionID == work.id || manual)
                if !(error is CancellationError) {
                    deferConfirmation(work.id, owner: owner)
                    trace("confirmation_retry ref=\(correlation(work.id))")
                    schedulePoll(work, user: user, owner: owner, epoch: epoch, delay: 30)
                }
            }
        }
    }
    private func deferConfirmation(_ id: String, owner: String) {
        if purchaseTransactionID == id || (!purchaseInProgress && blocksPurchase(id, owner: owner)) {
            checkoutStage = .deferred
            if purchaseTransactionID == id { confirmationWait?.cancel(); confirmationWait = nil }
        } else { updateUnresolved() }
    }
    private func schedulePoll(_ work: ConfirmationWork, user: LoginUser, owner: String, epoch: Int, delay: Int) {
        guard current(epoch, owner), active, polls[work.id] == nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let started = pollingStarted[work.id] ?? now
        pollingStarted[work.id] = started
        guard now - started < pollingWindow else {
            resultReadQueue.removeAll { $0 == work.id }
            deferConfirmation(work.id, owner: owner)
            trace("poll_paused ref=\(correlation(work.id)) reason=foreground_budget_exhausted")
            return
        }
        let wait = max(Double(delay), requestNotBefore.timeIntervalSinceNow)
        retryNotBefore[work.id] = Date().addingTimeInterval(wait)
        trace("poll_scheduled ref=\(correlation(work.id)) delay_s=\(Int(wait))")
        if work.transaction == nil { receiptlessPolls.insert(work.id) }
        polls[work.id] = Task { [weak self] in
            guard let delay = self?.pollDelay(max(1, Int(ceil(wait)))) else { return }
            do { try await Task.sleep(nanoseconds: UInt64(max(0.001, min(delay, 86400)) * 1_000_000_000)) }
            catch { return }
            guard let self = self, self.current(epoch, owner), self.active else { return }
            self.polls.removeValue(forKey: work.id)
            self.receiptlessPolls.remove(work.id)
            if let started = self.pollingStarted[work.id],
               ProcessInfo.processInfo.systemUptime - started >= self.pollingWindow {
                self.resultReadQueue.removeAll { $0 == work.id }
                self.deferConfirmation(work.id, owner: owner)
                self.trace("poll_paused ref=\(self.correlation(work.id)) reason=foreground_budget_exhausted")
                return
            }
            self.retryNotBefore.removeValue(forKey: work.id)
            await self.process(work, user: user, owner: owner, epoch: epoch, manual: false)
        }
    }

    private func admitForegroundRead(_ owner: String, _ epoch: Int, route: String) async -> Bool {
        guard current(epoch, owner) else { return false }
        foregroundReadsWaiting += 1
        defer { if generation == epoch { foregroundReadsWaiting -= 1 } }
        while current(epoch, owner) {
            guard Date() >= requestNotBefore else {
                trace("read_deferred route=\(route) reason=server_cooldown")
                return false
            }
            let remaining = nextReadAt - ProcessInfo.processInfo.systemUptime
            if remaining <= 0 {
                nextReadAt = ProcessInfo.processInfo.systemUptime + readInterval
                return true
            }
            do { try await Task.sleep(nanoseconds: UInt64(min(remaining, 60) * 1_000_000_000)) }
            catch { return false }
        }
        return false
    }

    @discardableResult private func loadEntitlements(_ user: LoginUser, _ owner: String, _ epoch: Int) async -> ReadOutcome {
        guard await admitForegroundRead(owner, epoch, route: "entitlements") else { return .deferred }
        entitlementLoadRevision += 1
        let revision = entitlementLoadRevision
        do {
            let value = try await api.entitlements(for: user)
            guard current(epoch, owner), entitlementLoadRevision == revision else { return .deferred }
            trace("entitlements_loaded active=\(value.membership.active) plan_present=\(value.membership.effectivePlanId != nil) sources=\(value.membership.sources.count) revision=\(entitlementRevision + 1)")
            trace("renewal_state active_apple=\(value.membership.sources.filter { $0.provider == "apple" && $0.active }.count) preferences=\(value.membership.sources.filter { $0.provider == "apple" && $0.active && $0.autoRenew == true && $0.renewalProductId != nil }.count)")
            entitlements = value
            updateRenewalCheck(value.membership.renewalCheck(at: Date()))
            entitlementError = nil
            entitlementRevision += 1
            reconcileEntitlementRefreshes(owner: owner)
            if !membershipExpiryDates.contains(where: { $0 <= Date() }) { membershipStatusStale = false }
            scheduleExpiryRecheck()
            os_log("IAP entitlements loaded; active=%{public}@ sources=%{public}ld",
                   log: AppLog.network, type: .info, value.membership.active ? "true" : "false", value.membership.sources.count)
            return .loaded
        } catch {
            if current(epoch, owner), entitlementLoadRevision == revision {
                present(error, notify: false)
                entitlementError = (error as? IAPError)?.localizedDescription ?? L10n.text("iap.error.network")
            }
        }
        return Date() < requestNotBefore ? .deferred : .failed
    }

    private func updateRenewalCheck(_ next: IAPEntitlements.Membership.RenewalCheck?) {
        guard next != renewalCheck else { return }
        renewalCheckTask?.cancel()
        renewalCheckTask = nil
        renewalCheck = next
        guard let next else { return }
        renewalCheckTask = Task { [weak self] in
            while !Task.isCancelled {
                let remaining = next.deadline.timeIntervalSinceNow
                if remaining > 0 {
                    do { try await Task.sleep(nanoseconds: UInt64(min(5, remaining) * 1_000_000_000)) }
                    catch { return }
                }
                guard let self, self.renewalCheck == next else { return }
                let expired = next.deadline <= Date()
                if expired { self.updateRenewalCheck(nil) }
                if self.active && self.checkoutVisible && self.networkAvailable != false && Date() >= self.requestNotBefore {
                    self.recheckMembershipStatus()
                }
                if expired { return }
            }
        }
    }

    private var membershipExpiryDates: Set<Date> {
        guard let membership = entitlements?.membership, membership.active else { return [] }
        return Set(membership.sources.compactMap { source in
            guard source.active, let raw = source.entitlementExpiresAt else { return nil }
            return IAPPurchaseContext.date(raw)
        })
    }

    private func stopMembershipChecks() {
        expiryRecheckTask?.cancel(); expiryRecheckTask = nil; expiryRecheckBoundary = nil
        membershipStatusTask?.cancel(); membershipStatusTask = nil
        checkingMembershipStatus = false
    }

    private func scheduleExpiryRecheck() {
        guard checkoutVisible, active, !expiryRecheckDelays.isEmpty,
              let user, let owner else { return }
        // An in-progress check owns its boundary until it finishes. A fresh server
        // response can move a future timer when a subscription renews elsewhere.
        if let boundary = expiryRecheckBoundary, boundary <= Date() { return }
        let nextExpiry = membershipExpiryDates.filter { $0 > lastRecheckedExpiry }.min()
        guard nextExpiry != expiryRecheckBoundary else { return }
        expiryRecheckTask?.cancel()
        expiryRecheckTask = nil
        expiryRecheckBoundary = nextExpiry
        guard let boundary = nextExpiry else { return }
        let epoch = generation
        expiryRecheckTask = Task { [weak self] in
            do {
                while boundary > Date() {
                    let remaining = max(0, boundary.timeIntervalSinceNow)
                    try await Task.sleep(nanoseconds: UInt64(min(86400, remaining) * 1_000_000_000))
                }
                for delay in self?.expiryRecheckDelays ?? [] {
                    try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    guard let self, self.current(epoch, owner), self.active, self.checkoutVisible else { return }
                    if !self.membershipExpiryDates.contains(boundary) { break }
                    if self.networkAvailable == false { break }
                    // Yield to a purchase, restore, or manual/foreground refresh.
                    if self.busy || self.refreshing || self.checkingMembershipStatus || self.purchaseTransactionID != nil { continue }
                    _ = await self.refreshMembershipStatus(user, owner, epoch)
                    guard self.current(epoch, owner), self.active, self.checkoutVisible else { return }
                    if !self.membershipExpiryDates.contains(boundary) { break }
                }
            } catch { return }
            guard let self, self.current(epoch, owner), self.active, self.checkoutVisible else { return }
            self.lastRecheckedExpiry = boundary
            self.expiryRecheckBoundary = nil
            self.expiryRecheckTask = nil
            self.membershipStatusStale = self.membershipExpiryDates.contains(boundary)
            self.scheduleExpiryRecheck()
        }
    }

    func recheckMembershipStatus() {
        guard active, checkoutVisible, !busy, !refreshing, membershipStatusTask == nil,
              let user, let owner else { return }
        guard networkAvailable != false, Date() >= requestNotBefore else {
            message = L10n.text(networkAvailable == false ? "iap.error.network" : "iap.error.rate")
            return
        }
        let epoch = generation
        checkingMembershipStatus = true
        membershipStatusTask = Task { [weak self] in
            guard let self else { return }
            let outcome = await self.refreshMembershipStatus(user, owner, epoch)
            guard self.current(epoch, owner), self.active, self.checkoutVisible else { return }
            self.membershipStatusTask = nil
            self.checkingMembershipStatus = false
            if outcome == .failed { self.message = L10n.text("iap.error.network") }
        }
    }

    private func refreshMembershipStatus(_ user: LoginUser, _ owner: String, _ epoch: Int) async -> ReadOutcome {
        let previous = entitlements?.membership
        let outcome = await loadEntitlements(user, owner, epoch)
        guard outcome == .loaded, current(epoch, owner), let membership = entitlements?.membership,
              previous?.active != membership.active || previous?.effectivePlanId != membership.effectivePlanId
                || previous?.sources.map({ $0.currentProductId }) != membership.sources.map({ $0.currentProductId }) else { return outcome }
        accountRefreshRevision += 1
        // Purchasability can change along with the active plan. Use the catalog read
        // so a checkout opened before expiry can also offer resubscription afterward.
        if !busy && !refreshing { await loadCatalog(user, owner, epoch) }
        return outcome
    }
    private func readEmployeeRenewalForChange(_ source: IAPEntitlements.Source, productID: String) async -> IAPEmployeeRenewal? {
        guard let currentID = source.currentProductId, let original = source.originalTransactionId,
              original == purchaseOriginalID, source.renewalProductId == productID else { return nil }
        return try? await store.employeeRenewal(productID: currentID, originalID: original, nextProductID: productID)
    }

    private func employeeFeedback(for productID: String, offer: IAPMonthlyPromotion,
                                  status: IAPEmployeeRenewal?, details: String) -> IAPPurchaseFeedback {
        guard let source = currentAppleSource(for: productID),
              source.originalTransactionId == purchaseOriginalID,
              let status, status.originalID == source.originalTransactionId,
              status.productID == productID, status.expiration > Date(),
              let plan = offerForEvidence(productID), plan.employeeOffer == offer else {
            return .unverifiedEmployeeRenewal()
        }
        if !applyingToExistingSubscription && purchaseEmployeeAction == .redeem {
            // A lapsed subscriber pays now. A future discount alone cannot prove this payment.
            guard status.applied(offer, currency: plan.store.currency) else {
                return .init(kind: .unconfirmed, message: L10n.text("iap.employee.charge_unverified"), canManageApple: true)
            }
            let next = status.confirms(offer, currency: plan.store.currency)
                ? L10n.text("iap.employee.active", offer.displayPrice, plan.store.displayPrice)
                : L10n.text("iap.employee.unverified")
            return .init(kind: .success, message: details + "\n" + next)
        }
        if status.confirms(offer, currency: plan.store.currency) {
            return .init(kind: .employeeRenewal, message: employeeScheduledMessage(productID, price: offer.displayPrice))
        }
        if purchaseEmployeeAction == .trial, status.isTrial, status.canApply(offer, currency: plan.store.currency) {
            return .init(kind: .employeeTrial,
                         message: L10n.text("iap.employee.trial_confirm", offer.displayPrice, plan.store.displayPrice),
                         trialProductID: productID)
        }
        // A successful sheet may return the old transaction while the signed renewal is propagating.
        return .unverifiedEmployeeRenewal()
    }

    private func completePurchaseFeedback(_ result: IAPSyncResult, transactionID: String,
                                          user: LoginUser, owner: String, epoch: Int,
                                          loaded: ReadOutcome) async {
        guard current(epoch, owner), purchaseTransactionID == transactionID else { return }
        // A short trial can expire while Apple is unavailable. Only fresh, same-chain
        // renewal evidence can confirm the current plan. Never claim the old trial credits.
        let renewed = result.fulfillment == "expired" && loaded == .loaded && purchaseEmployeeOffer == nil
            ? entitlements?.renewalAfterTrial(environment: result.environment, originalID: purchaseOriginalID,
                planID: purchasePlanID, productID: purchaseProductID, trialEnd: purchaseFreeWeekEnd)
            : nil
        if renewed != nil || ["granted", "already_granted"].contains(result.fulfillment ?? "") {
            let confirmed: PurchaseResolution
            if let renewed { confirmed = .active(renewed) }
            else { confirmed = await confirmPurchasedPlan(user, owner, epoch, initiallyLoaded: loaded) }
            guard current(epoch, owner), purchaseTransactionID == transactionID else { return }
            if case .active(let source) = confirmed, let membership = entitlements?.membership {
                var details = source?.planName ?? membership.effectivePlanName ?? L10n.text("iap.membership.active")
                let sandbox = result.environment == "sandbox"
                var trialID: String?
                if let raw = source?.entitlementExpiresAt, let date = IAPDisplay.date(raw, includeSeconds: sandbox) {
                    if renewed == nil, let trialEnd = purchaseFreeWeekEnd, trialEnd > Date(), let end = IAPPurchaseContext.date(raw),
                       abs(end.timeIntervalSince(trialEnd)) < 1, purchaseEmployeeOffer == nil {
                        trialID = purchaseProductID
                        details += " · " + L10n.text("trial.hero.credits")
                        details += "\n" + L10n.text(sandbox ? "trial.success.sandbox_until" : "trial.success.until", date)
                    } else {
                        details += "\n" + L10n.text(sandbox ? "iap.membership.sandbox_until" : "iap.membership.valid_until", date)
                    }
                }
                if let settled = membership.sources.first(where: {
                    $0.active && $0.provider == "apple" && $0.upgrade?.transactionId == transactionID
                })?.upgrade?.settledMessage {
                    details += "\n" + settled
                }
                if let offer = purchaseEmployeeOffer, let productID = purchaseProductID {
                    let snapshot = await readEmployeeRenewal(productID, owner: owner, epoch: epoch)
                    guard current(epoch, owner), purchaseTransactionID == transactionID else { return }
                    employeeRenewal = snapshot
                    feedback = employeeFeedback(for: productID, offer: offer, status: snapshot, details: details)
                } else {
                    feedback = IAPPurchaseFeedback(kind: .success, message: details, trialProductID: trialID)
                }
                if feedback?.confirmsPurchase == true {
                    if let started = purchaseConfirmationStarted {
                        trace("purchase_success_ready wait_ms=\(IAPDiagnostics.elapsed(since: started))")
                    }
                    os_log("IAP purchase success confirmed by fresh entitlements", log: AppLog.network, type: .info)
                } else {
                    trace("purchase_change_unconfirmed reason=renewal_offer_not_matched")
                }
            } else if case .scheduled(let source) = confirmed, let productID = purchaseProductID {
                if let offer = purchaseEmployeeOffer {
                    let snapshot = await readEmployeeRenewalForChange(source, productID: productID)
                    guard current(epoch, owner), purchaseTransactionID == transactionID else { return }
                    if let plan = offerForEvidence(productID), plan.employeeOffer == offer,
                       snapshot?.confirms(offer, currency: plan.store.currency) == true {
                        feedback = .init(kind: .scheduledChange, message: scheduledMessage(source, productID: productID))
                    } else {
                        feedback = .unverifiedEmployeeRenewal()
                    }
                } else {
                    feedback = IAPPurchaseFeedback(kind: .scheduledChange, message: scheduledMessage(source, productID: productID))
                }
                if feedback?.confirmsPurchase == true {
                    trace("purchase_change_ready outcome=next_renewal wait_ms=\(purchaseConfirmationStarted.map { IAPDiagnostics.elapsed(since: $0) } ?? 0)")
                }
            } else {
                trace("purchase_change_unconfirmed reason=entitlements_not_matched")
                rememberEntitlementRefresh(transactionID: transactionID, owner: owner, environment: result.environment)
                if let id = purchaseProductID, isDowngradeAwaitingSchedule(id) {
                    analyticsPurchase?.record(stage: "confirmation", outcome: "unconfirmed")
                    analyticsPurchase = nil
                } else {
                    entitlementFeedbackID = transactionID
                    feedback = purchaseEmployeeOffer != nil ? .unverifiedEmployeeRenewal() :
                        IAPPurchaseFeedback(kind: .unconfirmed, message: L10n.text("iap.purchase.unconfirmed"))
                }
            }
        }
        if current(epoch, owner), purchaseTransactionID == transactionID {
            purchaseTransactionID = nil
            purchaseFreeWeekEnd = nil
            purchaseConfirmationStarted = nil
            confirmationWait?.cancel()
            confirmationWait = nil
            updateUnresolved()
            scheduleEntitlementRefresh()
        }
    }

    private enum PurchaseResolution {
        case active(IAPEntitlements.Source?), scheduled(IAPEntitlements.Source), unconfirmed
        var confirmed: Bool {
            if case .unconfirmed = self { return false }
            return true
        }
    }

    private func entitlementResolution(planID: String, productID: String, originalID: String?) -> PurchaseResolution {
        guard let membership = entitlements?.membership, membership.active else { return .unconfirmed }
        let employee = offerForEvidence(productID)?.isEmployee == true || (purchaseProductID == productID && purchaseEmployeeAction != nil)
        if (membership.hasMultipleActiveApplePlans || employee) && (originalID ?? "").isEmpty { return .unconfirmed }
        if let source = scheduledSource(for: productID, originalID: originalID) { return .scheduled(source) }
        let sources = membership.sources.filter { $0.provider == "apple" && $0.active && $0.planId == planID }
        // Old clients can fall back to the plan when no signed promotion is involved.
        let legacy = !employee && sources.allSatisfy { $0.currentProductId == nil }
        let activeSource = sources.first {
            (legacy || $0.currentProductId == productID)
                && (originalID == nil || $0.originalTransactionId == originalID || (legacy && $0.originalTransactionId == nil && !membership.hasMultipleActiveApplePlans))
        }
        if activeSource != nil || (legacy && originalID == nil && membership.effectivePlanId == planID) {
            return .active(activeSource)
        }
        return .unconfirmed
    }

    private func rememberEntitlementRefresh(transactionID: String, owner: String, environment: String) {
        guard let planID = purchasePlanID, let productID = purchaseProductID else { return }
        let source = purchaseOriginalID != nil && purchaseDowngradeSource?.originalTransactionId == purchaseOriginalID
            ? purchaseDowngradeSource : nil
        let record = AppleIAPRecoveryStore.EntitlementRefresh(owner: owner, planID: planID,
            productID: productID, originalID: purchaseOriginalID, environment: environment,
            downgradeFromPlanID: source?.planId, downgradePeriodEnd: source?.currentPeriodEnd)
        guard entitlementRefreshes[transactionID] != record else { return }
        entitlementRefreshes[transactionID] = record
        entitlementRefreshAttempts = 0
        do { try recovery?.change { $0.entitlementRefreshes[transactionID] = record } }
        catch { present(error, notify: false) } // Retry in memory if disk is temporarily unavailable.
    }

    private func reconcileEntitlementRefreshes(owner: String) {
        let resolved = entitlementRefreshes.filter { _, record in
            record.owner == owner && record.environment == entitlements?.environment
                && entitlementResolution(planID: record.planID, productID: record.productID, originalID: record.originalID).confirmed
        }
        guard !resolved.isEmpty else { return }
        do { try recovery?.change { state in resolved.keys.forEach { state.entitlementRefreshes.removeValue(forKey: $0) } } }
        catch { present(error, notify: false); return }
        for id in resolved.keys { entitlementRefreshes.removeValue(forKey: id) }
        // Do not replace a later purchase's feedback or reopen a dismissed dialog.
        if let id = entitlementFeedbackID, resolved[id] != nil {
            entitlementFeedbackID = nil
            if feedback?.kind == .unconfirmed && purchaseTransactionID == nil {
                feedback = nil
                message = L10n.text("iap.status.updated")
            }
        }
        trace("entitlement_converged count=\(resolved.count)")
        if entitlementRefreshes.isEmpty { entitlementRefreshAttempts = 0 }
    }

    private func stopEntitlementRefresh() {
        entitlementRefreshTask?.cancel(); entitlementRefreshTask = nil; entitlementRefreshTaskID = nil
    }

    private func scheduleEntitlementRefresh() {
        guard active, user != nil, let owner = owner, networkAvailable != false,
              entitlementRefreshTask == nil, !entitlementRefreshes.isEmpty,
              entitlementRefreshAttempts < entitlementRetryLimit else { return }
        let epoch = generation
        let id = UUID()
        entitlementRefreshTaskID = id
        let delay = max(0.001, min(86400, max(entitlementRetryDelay(entitlementRefreshAttempts), requestNotBefore.timeIntervalSinceNow)))
        entitlementRefreshTask = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000)) }
            catch { return }
            guard let self = self, self.current(epoch, owner), self.active,
                  self.entitlementRefreshTaskID == id else { return }
            defer {
                if self.current(epoch, owner), self.entitlementRefreshTaskID == id {
                    self.entitlementRefreshTask = nil; self.entitlementRefreshTaskID = nil
                    self.scheduleEntitlementRefresh()
                }
            }
            guard !self.entitlementRefreshes.isEmpty, !self.busy, !self.refreshing, self.inFlight.isEmpty, self.purchaseTransactionID == nil,
                  Date() >= self.requestNotBefore, let user = self.user else { return }
            self.entitlementRefreshAttempts += 1
            self.trace("entitlement_retry attempt=\(self.entitlementRefreshAttempts)")
            // Only the account read model: no StoreKit sync, verification POST, finish or purchase.
            await self.loadEntitlements(user, owner, epoch)
        }
    }

    func observeConnectivity(_ publisher: AnyPublisher<Bool, Never>) {
        connectivityObservation = publisher.removeDuplicates().receive(on: DispatchQueue.main).sink { [weak self] available in
            self?.connectivityChanged(available)
        }
    }

    private func stopNetworkRecovery() {
        networkRecoveryTask?.cancel(); networkRecoveryTask = nil; networkRecoveryTaskID = nil
    }

    func connectivityChanged(_ available: Bool) {
        let previous = networkAvailable
        networkAvailable = available
        if !available { stopCatalogRecheck(); stopPresentationRefresh(); stopNetworkRecovery(); stopEntitlementRefresh(); return }
        guard previous == false else { return }
        scheduleNetworkRecovery()
    }

    private func scheduleNetworkRecovery() {
        guard active, networkAvailable != false, let owner = owner, user != nil else { return }
        stopNetworkRecovery()
        let epoch = generation
        let id = UUID()
        networkRecoveryTaskID = id
        networkRecoveryTask = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: UInt64((self?.networkRecoveryDelay ?? 1) * 1_000_000_000))
                // A new 429 may extend the cooldown while this task is waiting.
                while let remaining = self?.requestNotBefore.timeIntervalSinceNow, remaining > 0 {
                    try await Task.sleep(nanoseconds: UInt64(min(86400, remaining) * 1_000_000_000))
                }
            } catch { return }
            guard let self = self, self.current(epoch, owner), self.active, self.networkAvailable != false,
                  self.networkRecoveryTaskID == id else { return }
            self.networkRecoveryTask = nil; self.networkRecoveryTaskID = nil
            self.polls.values.forEach { $0.cancel() }; self.polls.removeAll(); self.receiptlessPolls.removeAll()
            self.pollingStarted.removeAll(); self.pollAttempts.removeAll(); self.retryNotBefore.removeAll()
            self.entitlementRefreshAttempts = 0
            self.scheduleEntitlementRefresh()
            self.trace("network_recovery_refresh")
            if self.busy || self.refreshing { self.refreshRequested = true }
            else { self.refresh() }
        }
    }

    private func confirmPurchasedPlan(_ user: LoginUser, _ owner: String, _ epoch: Int, initiallyLoaded: ReadOutcome) async -> PurchaseResolution {
        guard initiallyLoaded == .loaded, let planID = purchasePlanID, let productID = purchaseProductID else { return .unconfirmed }
        func resolution() -> PurchaseResolution {
            entitlementResolution(planID: planID, productID: productID, originalID: purchaseOriginalID)
        }
        let first = resolution()
        if first.confirmed { return first }
        // A short bounded window only for propagation. A confirmed future change ends
        // immediately: it must never wait for next-cycle entitlements to become active.
        for attempt in 1...3 {
            guard current(epoch, owner), active else { return .unconfirmed }
            trace("purchase_change_read_retry attempt=\(attempt) requested_plan_present=\(!planID.isEmpty) chain_known=\(purchaseOriginalID != nil)")
            do { try await Task.sleep(nanoseconds: UInt64(attempt) * 1_000_000_000) }
            catch { return .unconfirmed }
            guard current(epoch, owner), active, await loadEntitlements(user, owner, epoch) == .loaded else { return .unconfirmed }
            let result = resolution()
            if result.confirmed { return result }
        }
        return .unconfirmed
    }
    private func present(_ error: Error, notify: Bool = true) {
        guard !(error is CancellationError) else { return }
        if case let IAPError.server(_, _, retry?) = error {
            requestNotBefore = max(requestNotBefore, Date().addingTimeInterval(Double(min(86400, max(1, retry)))))
        }
        if notify { message = (error as? IAPError)?.localizedDescription ?? L10n.text("iap.error.network") }
        if case let IAPError.server(status, code, retry) = error {
            trace("error category=server http=\(status) code=\(code) retry_s=\(retry ?? 0)")
        } else if let transport = error as? URLError {
            trace("error category=transport code=\(transport.code.rawValue)")
        } else {
            trace("error category=validation_or_local")
        }
        os_log("IAP operation deferred or failed; transaction retained", log: AppLog.network, type: .error)
    }
}
