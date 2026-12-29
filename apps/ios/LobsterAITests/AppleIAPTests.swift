import XCTest
import StoreKit
import Combine

@MainActor final class AppleIAPTests: XCTestCase {
    private let user = LoginUser(userID: "a", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
    private let other = LoginUser(userID: "b", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)

    func testRefundConsentDoesNotAuthorizeOffsetsOrSurviveAnAccountSwitch() async throws {
        let api = IAPAPIStub()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        let session = model.refundSession
        await model.updateRefund(session: session)
        XCTAssertEqual(model.refundReview?.allowed, false)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)
        XCTAssertTrue(api.refundChoices.isEmpty)
        await model.updateRefund(.consent(allowed: true, revision: "0"), session: session)
        XCTAssertEqual(model.refundReview?.allowed, true)
        XCTAssertEqual(api.refundUsers, ["a", "a"])
        model.configure(user: other)
        XCTAssertNil(model.refundReview)
        await model.updateRefund(.consent(allowed: true, revision: "0"), session: session)
        XCTAssertEqual(api.refundUsers, ["a", "a"])
        await model.updateRefund(session: model.refundSession)
        XCTAssertEqual(api.refundUsers.last, "b")
        XCTAssertEqual(model.refundReview?.allowed, false)
    }

    func testCheckoutCanDeclineDefaultAndStillBuyAfterRefresh() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        let initial = try XCTUnwrap(model.pendingRefundConsentRevision)
        XCTAssertTrue(model.checkoutRefundSelected)
        await model.setCheckoutRefundConsent(false, revision: initial, session: session)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
        await model.updateRefund(session: session)
        XCTAssertFalse(model.checkoutRefundSelected)
        XCTAssertNil(model.pendingRefundConsentRevision)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.buy("monthly", refundConsentRevision: initial) // A stale button must not change the choice.
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)

        await model.beginRefundCheckout(session: session)
        XCTAssertTrue(model.checkoutRefundSelected)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
    }

    func testCheckoutWithdrawsGrantAndReselectingNeedsPurchaseConfirmation() async throws {
        let api = IAPAPIStub()
        api.refundChoices[user.userID] = (7, true)
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        await model.setCheckoutRefundConsent(false, revision: "7", session: session)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
        XCTAssertFalse(model.checkoutRefundSelected)
        await model.setCheckoutRefundConsent(true, revision: "7", session: session)
        XCTAssertFalse(model.checkoutRefundSelected)
        await model.setCheckoutRefundConsent(true, revision: "8", session: session)
        XCTAssertTrue(model.checkoutRefundSelected)
        XCTAssertEqual(model.pendingRefundConsentRevision, "8")
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
        model.buy("monthly", refundConsentRevision: model.pendingRefundConsentRevision)
        try await idle(model)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, true)
    }

    func testFailedCheckoutWithdrawalShowsActualGrantOnRetry() async throws {
        let api = IAPAPIStub()
        api.refundChoices[user.userID] = (7, true)
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        api.refundUnavailable = true
        await model.setCheckoutRefundConsent(false, revision: "7", session: session)
        XCTAssertNotNil(model.refundError)
        XCTAssertNil(model.pendingRefundConsentRevision)
        XCTAssertTrue(model.canPurchase("monthly"))
        api.refundUnavailable = false
        await model.updateRefund(session: session)
        XCTAssertTrue(model.checkoutRefundSelected)
        XCTAssertEqual(model.refundReview?.allowed, true)
    }

    func testCheckoutCannotOverrideSettingsWithoutAnExplicitSelection() async throws {
        let api = IAPAPIStub()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        await model.updateRefund(.consent(allowed: false, revision: "0"), session: session)
        XCTAssertTrue(api.refundChoices.isEmpty)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)

        await model.updateRefund(.consent(allowed: false, revision: "0", entryPoint: .settings), session: session)
        let requests = api.refundUsers.count
        await model.updateRefund(.consent(allowed: true, revision: "1"), session: session)
        await model.updateRefund(.consent(allowed: true, revision: "0"), session: session)
        XCTAssertEqual(api.refundUsers.count, requests)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)

        await model.updateRefund(.consent(allowed: true, revision: "1", entryPoint: .settings), session: session)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)
    }

    func testLegacyCheckoutDeclineIsProposedOnEveryVisitUntilAnExplicitChoice() async throws {
        let api = IAPAPIStub()
        api.refundChoices[user.userID] = (9, false)
        api.legacyCheckoutDecline = true
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        for _ in 0..<2 {
            await model.updateRefund(session: model.refundSession)
            XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)
            XCTAssertEqual(model.pendingRefundConsentRevision, "9")
            XCTAssertEqual(model.refundReview?.allowed, false)
        }
        model.buy("monthly") // A retry without the explicit consent action.
        try await idle(model)
        XCTAssertEqual(api.refundChoices[user.userID]?.revision, 9)
        model.buy("monthly", refundConsentRevision: model.pendingRefundConsentRevision)
        try await idle(model)
        XCTAssertEqual(api.refundChoices[user.userID]?.revision, 10)
        XCTAssertEqual(model.refundReview?.allowed, true)
        XCTAssertNil(model.pendingRefundConsentRevision)
    }

    func testSettingsCanDisableLegacyCheckoutDefaultWithoutAGrant() async throws {
        let api = IAPAPIStub()
        api.refundChoices[user.userID] = (9, false)
        api.legacyCheckoutDecline = true
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)
        await model.updateRefund(.consent(allowed: false, revision: "9", entryPoint: .settings), session: session)
        await model.updateRefund(session: session)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)
        XCTAssertNil(model.pendingRefundConsentRevision)
        await model.updateRefund(.consent(allowed: true, revision: "9"), session: session)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
        XCTAssertNil(model.refundError)
    }

    func testSettingsOptOutPersistsAcrossRefreshAndPurchase() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        let session = model.refundSession
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, true)
        XCTAssertTrue(api.refundChoices.isEmpty)
        await model.updateRefund(.consent(allowed: false, revision: "0", entryPoint: .settings), session: session)
        await model.updateRefund(session: session)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.refundChoices[user.userID]?.revision, 1)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
    }

    func testDefaultSelectionSavedOnlyOnPurchaseAndWithdrawalIsRespected() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        XCTAssertTrue(api.refundChoices.isEmpty)
        model.buy("monthly", refundConsentRevision: model.pendingRefundConsentRevision)
        try await idle(model)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, true)
        await model.updateRefund(.consent(allowed: false, revision: "1", entryPoint: .settings), session: model.refundSession)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)
        XCTAssertTrue(model.canPurchase("monthly"))
    }

    func testStaleInitialConsentCannotOverwriteOptOutOrBlockStoreKit() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        api.refundChoices[user.userID] = (1, false) // Withdrawn on another device.
        model.buy("monthly", refundConsentRevision: model.pendingRefundConsentRevision)
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertNotNil(model.refundError)
        XCTAssertEqual(api.refundChoices[user.userID]?.allowed, false)
        await model.updateRefund(session: model.refundSession)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)
        XCTAssertNil(model.refundError)
    }

    func testUnavailableConsentDoesNotPreventPurchaseOrGrantConsent() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        api.refundUnavailable = true
        await model.updateRefund(session: model.refundSession)
        XCTAssertNotNil(model.refundError)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertTrue(api.refundChoices.isEmpty)
    }

    func testRefundRequestsOnlySendTheActionAndTheDisplayedRevision() throws {
        let (route, data) = try IAPRefundChange.consent(allowed: false, revision: "15").encoded()
        XCTAssertEqual(route, "refund-review/consent")
        let consent = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(Set(consent.keys), ["allowed", "entryPoint", "policyVersion", "consentRevision"])
        XCTAssertEqual(consent["allowed"] as? Bool, false)
        XCTAssertEqual(consent["consentRevision"] as? String, "15")
        XCTAssertEqual(consent["entryPoint"] as? String, "purchase")
        let (_, settingsData) = try IAPRefundChange.consent(allowed: false, revision: "15", entryPoint: .settings).encoded()
        let settings = try XCTUnwrap(JSONSerialization.jsonObject(with: settingsData) as? [String: Any])
        XCTAssertEqual(settings["entryPoint"] as? String, "settings")
        let item = IAPRefundReview.Item(id: "2", version: "11", appleOrderId: "order", purchaseAt: "date",
            refundedAt: "date", state: "confirmed", reviewState: "none", granted: "11000", used: "6000",
            loss: "500", recovered: "0", pending: "500", refundPercentage: 50000, authorized: false, restrictedUntil: nil)
        XCTAssertTrue(item.canAppeal)
        XCTAssertTrue(item.hasPending)
        let (target, actionData) = try IAPRefundChange.adjust(item: item, action: .authorize).encoded()
        XCTAssertEqual(target, "refund-review/cases/2")
        let action = try XCTUnwrap(JSONSerialization.jsonObject(with: actionData) as? [String: Any])
        XCTAssertEqual(Set(action.keys), ["version", "action", "policyVersion"])
        XCTAssertEqual(action["version"] as? String, "11")
        XCTAssertThrowsError(try IAPRefundChange.adjust(item: item, action: .appeal, reason: " ").encoded())
        XCTAssertThrowsError(try IAPRefundChange.adjust(item: item, action: .appeal, reason: String(repeating: "x", count: 201)).encoded())
    }

    func testSeparateApplePlanRequiresADifferentChainOnTheSameMembership() {
        func source(_ plan: String, _ chain: String, provider: String = "apple", active: Bool = true) -> IAPEntitlements.Source {
            .init(sourceId: chain, provider: provider, planName: plan, state: active ? "active" : "expired",
                  active: active, entitlementExpiresAt: nil, autoRenew: nil, planId: plan, originalTransactionId: chain)
        }
        func membership(_ sources: [IAPEntitlements.Source]) -> IAPEntitlements.Membership {
            .init(active: true, effectivePlanName: "Pro", credits: .init(remaining: "0"), sources: sources, effectivePlanId: "pro")
        }
        let standard = source("standard", "A")
        let pro = source("pro", "B")
        let twoChains = membership([standard, pro])
        XCTAssertTrue(twoChains.hasMultipleActiveApplePlans)
        XCTAssertFalse(membership([pro]).hasMultipleActiveApplePlans)
        XCTAssertFalse(membership([pro, source("standard", "A", active: false)]).hasMultipleActiveApplePlans)
        XCTAssertFalse(membership([pro, source("standard", "B")]).hasMultipleActiveApplePlans)
        XCTAssertTrue(membership([pro, source("pro", "A")]).hasMultipleActiveApplePlans)
        XCTAssertFalse(membership([standard, source("pro", "B", provider: "web")]).hasMultipleActiveApplePlans)
    }

    func testSlowStoreReadsReleaseLoadingAndAllowReadOnlyRetry() async throws {
        var suspended: CheckedContinuation<[Product], Never>?
        var reads = 0
        let store = AppleIAPStore(readTimeoutNanoseconds: 30_000_000, productReader: { _ in
            reads += 1
            if reads == 1 { return await withCheckedContinuation { suspended = $0 } }
            return []
        })
        do {
            _ = try await store.products(ids: ["monthly"])
            XCTFail("Expected the initial catalog read to time out")
        } catch is IAPStoreReadTimeout {}
        let fresh = try await store.products(ids: ["monthly"])
        XCTAssertTrue(fresh.isEmpty)
        suspended?.resume(returning: [])
        XCTAssertEqual(reads, 2)

        let reader = StoreKitRecoveryReader(timeoutNanoseconds: 30_000_000)
        var pending: AsyncStream<VerificationResult<Transaction>>.Continuation?
        let stalled = AsyncStream<VerificationResult<Transaction>> { pending = $0 }
        do {
            try await reader.enumerate(stalled) { _ in XCTFail("Unexpected recovery delivery"); return true }
            XCTFail("Expected a stalled StoreKit iterator to release checkout")
        } catch is IAPStoreReadTimeout {}
        pending?.finish()
        let empty = AsyncStream<VerificationResult<Transaction>> { $0.finish() }
        try await reader.enumerate(empty) { _ in XCTFail("Unexpected recovery delivery"); return true }
    }

    func testFirstLoadScanTimeoutCanRetryWithoutStartingPaymentOrAppleSync() async throws {
        let store = IAPStoreStub()
        store.recoveryError = IAPStoreReadTimeout()
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        let previousKey = UUID()
        try recovery.change { $0.intents[owner] = .init(product: "monthly", key: previousKey, awaitingApple: false) }
        let model = AppleIAPCoordinator(api: IAPAPIStub(), store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        try await idle(model)
        XCTAssertFalse(model.checkoutReady)
        XCTAssertEqual(model.checkoutReadiness, .notReady)
        store.recoveryError = nil
        model.refresh(userInitiated: true)
        try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(recovery.state.intents[owner]?.key, previousKey)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testThirdTierUsesThisDevicesChainForDirectionAndScheduledChange() async throws {
        let api = IAPAPIStub()
        api.currentPlanID = "3"
        var professional = scheduledSource()
        professional.planId = "3"
        professional.originalTransactionId = "B"
        professional.renewalProductId = "advance"
        var standard = scheduledSource()
        standard.planId = "1"
        standard.originalTransactionId = "A"
        standard.renewalProductId = "monthly"
        api.membershipSources = [standard, professional]
        api.additionalProducts = [try availabilityProduct(true, overrides: ["productId": "advance", "planId": "2"]),
                                  try availabilityProduct(true, overrides: ["productId": "pro", "planId": "3"])]
        let store = IAPStoreStub()
        store.storeProducts = [("monthly",3), ("advance",2), ("pro",1)].map {
            IAPStoreProduct(id: $0.0, displayName: $0.0, subscriptionGroupID: "group", groupLevel: $0.1, price: 6, currency: "CNY")
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        try await idle(model)
        defer { model.configure(user: nil) }
        XCTAssertTrue(model.needsAppleManagement(for: "advance"))
        XCTAssertFalse(model.canPurchase("advance"))
        func selectDevice(_ chain: String, _ product: String) {
            model.setDeviceSubscriptions([.init(originalID: chain, productID: product, expiry: Date().addingTimeInterval(600))],
                                         revision: model.entitlementRevision)
        }
        selectDevice("A", "monthly")
        XCTAssertNil(model.scheduledSource(for: "advance"))
        XCTAssertTrue(model.canPurchase("advance"))
        XCTAssertEqual(model.checkoutExplanation(for: "advance"), L10n.text("iap.change.upgrade_hint"))
        XCTAssertTrue(model.needsAppleManagement(for: "pro"))
        api.preflightResult = .init(eligibility: IAPFixture.preflight.eligibility, purchaseContext:
            .init(contextId: "context", appAccountToken: IAPFixture.token, productId: "advance",
                  environment: "sandbox", expiresAt: IAPFixture.context.expiresAt))
        store.outcome = .cancelled
        store.liveChains = [.init(originalID: "A", accountToken: nil, expirationDate: Date().addingTimeInterval(600),
                                  revokedOrUpgraded: false, productID: "monthly")]
        model.buy("advance")
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertNil(model.feedback)
        selectDevice("B", "pro")
        XCTAssertEqual(model.scheduledSource(for: "advance")?.originalTransactionId, "B")
        XCTAssertFalse(model.canPurchase("advance"))
        selectDevice("A", "monthly")
        store.liveChains = [.init(originalID: "B", accountToken: nil, expirationDate: Date().addingTimeInterval(600),
                                  revokedOrUpgraded: false, productID: "pro")]
        model.buy("advance")
        try await idle(model)
        XCTAssertTrue(model.needsAppleManagement(for: "advance"))
        XCTAssertFalse(model.canPurchase("advance"))
        XCTAssertEqual(store.purchases, 1, "A changed Apple account must not start another payment")
    }

    func testCurrentPlanNameFollowsLanguageWithoutReloadingEntitlements() {
        let originalLanguage = L10n.language
        defer { L10n.configure(language: originalLanguage) }
        let membership = IAPEntitlements.Membership(
            active: true, effectivePlanName: "标准", credits: .init(remaining: "0"), sources: []
        )
        L10n.configure(language: .english)
        XCTAssertEqual(membership.localizedPlanName, L10n.text("purchase.plan.standard"))
        XCTAssertEqual(membership.effectivePlanName, "标准")
        L10n.configure(language: .simplifiedChinese)
        XCTAssertEqual(membership.localizedPlanName, L10n.text("purchase.plan.standard"))
    }

    func testCurrentPlanNamePreservesUnknownAndMissingNames() {
        for name: String? in ["Custom Plan", nil] {
            let membership = IAPEntitlements.Membership(
                active: true, effectivePlanName: name, credits: .init(remaining: "0"), sources: []
            )
            XCTAssertEqual(membership.localizedPlanName, name)
        }
    }

    func testPreflightUsesLatestEndpointAndTypedHistoryWithoutFallback() async throws {
        let session = RemoteURLProtocolStub.session()
        defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
        var paths: [String] = []
        let key = UUID()
        RemoteURLProtocolStub.install { request in
            paths.append(request.url!.path)
            XCTAssertEqual(request.url?.path, "/api/iap/apple/v2/purchase-context")
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any])
            XCTAssertEqual(Set(body.keys), ["productId", "idempotencyKey", "history"])
            XCTAssertEqual(body["idempotencyKey"] as? String, key.uuidString)
            let history = try XCTUnwrap(body["history"] as? [String: Any])
            XCTAssertEqual(history["complete"] as? Bool, true)
            XCTAssertEqual(history["signedTransactions"] as? [String], ["expired-chain", "delisted-sku"])
            return .init(statusCode: 404, data: Data(#"{"code":42210}"#.utf8))
        }
        let api = AppleIAPAPI(auth: RemoteAuthStub(), baseURL: URL(string: "https://iap.test")!, session: session)
        do {
            _ = try await api.preflight(product: "monthly", key: key,
                                        history: .init(complete: true, signedTransactions: ["expired-chain", "delisted-sku"]), user: user)
            XCTFail("Missing v2 must not permit purchase")
        } catch {}
        XCTAssertEqual(paths, ["/api/iap/apple/v2/purchase-context"])
    }

    func testServerRejectionOfHistoricalEvidenceNeverLooksLikeAPaidTransaction() async throws {
        let session = RemoteURLProtocolStub.session()
        defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 400, data: Data(#"{"code":42201}"#.utf8))
        }
        let api = AppleIAPAPI(auth: RemoteAuthStub(), baseURL: URL(string: "https://iap.test")!, session: session)
        do {
            _ = try await api.preflight(product: "monthly", key: UUID(),
                history: .init(complete: true, signedTransactions: ["unverified"]), user: user)
            XCTFail("Rejected evidence must not start a purchase")
        } catch IAPPreflightIssue.historyRejected {}
        do {
            _ = try await api.sync(jws: "unverified", context: nil, user: user)
            XCTFail("A paid transaction still requires its original error handling")
        } catch IAPError.server(_, 42201, _) {}
    }

    func testProductionHostAcceptsAccountSandboxRealmWithoutClientEnvironmentOverride() async throws {
        let session = RemoteURLProtocolStub.session()
        defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.host, "lobsterai-server.youdao.com")
            let url = try XCTUnwrap(request.url)
            let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
            XCTAssertEqual(Set(items.map(\.name)).subtracting(["umid"]), ["client_platform", "app_version", "app_channel"])
            XCTAssertEqual(items.first { $0.name == "client_platform" }?.value, "ios")
            let payload: String
            switch request.url?.path {
            case "/api/iap/apple/products":
                payload = #"{"environment":"sandbox","products":[]}"#
            case "/api/iap/apple/v2/purchase-context":
                let body = try XCTUnwrap(JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any])
                XCTAssertEqual(Set(body.keys), ["productId", "idempotencyKey", "history"])
                payload = #"{"eligibility":{"allowed":true,"nextAction":"PURCHASE","checkedAt":"2026-10-30T01:00:00Z","validForSeconds":60},"purchaseContext":{"contextId":"review-context","appAccountToken":"00000000-0000-0000-0000-000000000001","productId":"monthly","environment":"sandbox","expiresAt":"2099-01-01T00:00:00Z"}}"#
            default:
                XCTFail("Unexpected endpoint")
                return .init(statusCode: 404, data: Data())
            }
            return .init(statusCode: 200, data: Data(("{\"code\":0,\"data\":" + payload + "}").utf8))
        }
        let api = AppleIAPAPI(auth: RemoteAuthStub(), baseURL: URL(string: "https://lobsterai-server.youdao.com")!, session: session)
        let catalog = try await api.catalog(for: user)
        XCTAssertEqual(catalog.environment, "sandbox")
        let decision = try await api.preflight(product: "monthly", key: UUID(),
            history: .init(complete: true, signedTransactions: []), user: user)
        XCTAssertNoThrow(try decision.contextForPurchase(product: "monthly", environment: catalog.environment, elapsed: 0))
        XCTAssertThrowsError(try decision.contextForPurchase(product: "monthly", environment: "production", elapsed: 0))
    }

    func testPreflightHistoryKeepsLatestSignedFactPerChainAndRejectsOverflow() throws {
        var history = IAPHistoryAccumulator()
        try history.add(originalID: "expired", signedAt: Date(timeIntervalSince1970: 10), jws: "renewal")
        try history.add(originalID: "expired", signedAt: Date(timeIntervalSince1970: 1), jws: "old")
        try history.add(originalID: "delisted", signedAt: Date(timeIntervalSince1970: 20), jws: "delisted")
        try history.add(originalID: "expired", signedAt: Date(timeIntervalSince1970: 30), jws: "revoked", revokedOrUpgraded: true)
        let snapshot = try history.snapshot(generation: 1)
        XCTAssertEqual(snapshot.history.signedTransactions, ["delisted", "revoked"])
        XCTAssertTrue(snapshot.history.complete)
        XCTAssertEqual(snapshot.diagnosticChains.map(\.originalID), ["delisted", "expired"])
        XCTAssertEqual(snapshot.diagnosticChains.map(\.revokedOrUpgraded), [false, true])
        for index in 0..<6 { try history.add(originalID: "chain-\(index)", signedAt: Date(), jws: "signed") }
        XCTAssertThrowsError(try history.add(originalID: "ninth", signedAt: Date(), jws: "signed"))
        XCTAssertThrowsError(try IAPPreflightRequest(productId: "monthly", idempotencyKey: "key",
            history: .init(complete: false, signedTransactions: [])).encoded())
        XCTAssertThrowsError(try IAPPreflightRequest(productId: "monthly", idempotencyKey: "key",
            history: .init(complete: true, signedTransactions: Array(repeating: "jws", count: 9))).encoded())
        XCTAssertThrowsError(try IAPPreflightRequest(productId: "monthly", idempotencyKey: "key",
            history: .init(complete: true, signedTransactions: [String(repeating: "x", count: 256 * 1024)])).encoded())
        XCTAssertNoThrow(try IAPPreflightRequest(productId: "monthly", idempotencyKey: "key",
            history: .init(complete: true, signedTransactions: [])).encoded())
    }

    func testPreflightAllowedDecisionRequiresFreshMatchingContext() throws {
        XCTAssertNoThrow(try IAPFixture.preflight.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: 59))
        for elapsed in [-1.0, 60, 61] {
            XCTAssertThrowsError(try IAPFixture.preflight.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: elapsed))
        }
        XCTAssertThrowsError(try IAPFixture.preflight.contextForPurchase(product: "other", environment: "sandbox", elapsed: 0))
        XCTAssertThrowsError(try IAPFixture.preflight.contextForPurchase(product: "monthly", environment: "production", elapsed: 0))
        for (action, reason, validity, checkedAt) in [("CONTACT_SUPPORT", nil, 60, "2026-10-28T00:00:00Z"),
            ("PURCHASE", "conflict", 60, "2026-10-28T00:00:00Z"), ("PURCHASE", nil, 61, "2026-10-28T00:00:00Z"),
            ("PURCHASE", nil, 0, "2026-10-28T00:00:00Z"), ("PURCHASE", nil, 60, "invalid")] as [(String, String?, Int, String)] {
            let result = IAPPurchasePreflight(eligibility: .init(allowed: true, reason: reason, nextAction: action,
                checkedAt: checkedAt, validForSeconds: validity), purchaseContext: IAPFixture.context)
            XCTAssertThrowsError(try result.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: 0))
        }
    }

    func testEmptyHistoryRequiresExplicitSyncAndThenAllowsGenuineFirstPurchase() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.history = .init(complete: true, signedTransactions: [])
        store.outcome = .cancelled
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        try await idle(model)

        model.synchronizeHistoryAndBuy("monthly")
        XCTAssertEqual(store.restores, 0)
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.preflight.sync_action")
        XCTAssertTrue(recovery.state.intents.isEmpty)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.restores, 0)

        // Changing refund preferences must preserve the separate Apple history confirmation.
        let revision = try XCTUnwrap(model.refundReview?.consentRevision)
        await model.updateRefund(.consent(allowed: false, revision: revision, entryPoint: .settings), session: model.refundSession)
        XCTAssertEqual(model.refundReview?.checkoutConsentSelected, false)
        XCTAssertEqual(model.purchaseHistorySyncProductID, "monthly")
        model.synchronizeHistoryAndBuy("monthly")
        model.synchronizeHistoryAndBuy("monthly")
        try await idle(model)
        XCTAssertEqual(api.histories, [store.history])
        XCTAssertEqual(store.historyReads, 2)
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertNil(model.purchaseHistorySyncProductID)
    }

    func testFreshDeviceSyncBlocksOldAppleHistoryForDifferentAppAccountBeforePayment() async throws {
        let api = IAPAPIStub()
        api.membershipActive = false
        let store = IAPStoreStub()
        store.history = .init(complete: true, signedTransactions: [])
        store.onRestore = {
            store.historyGeneration += 1
            store.history = .init(complete: true, signedTransactions: ["foreign-signed-chain"])
        }
        defer { store.onRestore = nil }
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: other)
        try await idle(model)

        model.buy("monthly")
        try await idle(model)
        model.synchronizeHistoryAndBuy("monthly")
        try await idle(model)

        XCTAssertEqual(api.histories, [store.history])
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertFalse(model.entitlements?.membership.active ?? true)
    }

    func testCancelledOrFailedAppleHistorySyncLeavesCheckoutRetryableWithoutCharging() async throws {
        for error in [CancellationError() as Error, URLError(.networkConnectionLost), IAPPreflightIssue.historyNotReady,
                      NSError(domain: "SKInternalErrorDomain", code: 21)] {
            let api = IAPAPIStub()
            let store = IAPStoreStub()
            store.history = .init(complete: true, signedTransactions: [])
            store.restoreError = error
            let recovery = try makeStore()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user)
            try await idle(model)
            model.buy("monthly")
            try await idle(model)
            model.synchronizeHistoryAndBuy("monthly")
            try await idle(model)

            XCTAssertTrue(recovery.state.intents.isEmpty)
            XCTAssertTrue(api.histories.isEmpty)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.preflight.sync_action")
            XCTAssertTrue(model.canPurchase("monthly"))
            if error is CancellationError {
                XCTAssertNil(model.feedback)
            } else {
                XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
                XCTAssertEqual(model.feedback?.message, IAPPreflightIssue.historyNotReady.localizedDescription)
            }
            model.dismissFeedback()
            store.restoreError = nil
            store.outcome = .cancelled
            model.synchronizeHistoryAndBuy("monthly")
            try await idle(model)
            XCTAssertEqual(store.restores, 2)
            XCTAssertEqual(api.histories, [store.history])
            XCTAssertEqual(store.purchases, 1)
        }
    }

    func testCheckoutHistoryTimeoutReleasesBuyerAndLateReadCannotAuthorizeRetry() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        var reads = 0
        var oldRead: CheckedContinuation<Void, Never>?
        store.purchaseHistoryStore = AppleIAPStore(historyReader: { _ in
            reads += 1
            let first = reads == 1
            if first { await withCheckedContinuation { oldRead = $0 } }
            var history = IAPHistoryAccumulator()
            try history.add(originalID: "chain", signedAt: Date(), jws: first ? "stale" : "fresh")
            return history
        }, historyTimeoutNanoseconds: 50_000_000)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        defer {
            oldRead?.resume()
            model.configure(user: nil)
        }
        model.configure(user: user)
        try await idle(model)
        model.buy("monthly")
        try await idle(model)
        XCTAssertNotNil(oldRead)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertEqual(store.purchases, 0)

        model.dismissFeedback()
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        model.buy("monthly")
        try await idle(model)
        oldRead?.resume()
        oldRead = nil
        await Task.yield()
        XCTAssertEqual(api.histories.map(\.signedTransactions), [["fresh"]])
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
    }

    func testHistoryCheckIsPassiveAndOnlyAFreshPurchaseTapRunsOwnershipPreflight() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        let reader = IAPRecoveryReaderStub()
        store.recoveryError = IAPPreflightIssue.historyNotReady
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user)
        try await idle(model)
        XCTAssertTrue(model.needsCheckoutHistoryCheck(for: "monthly"))
        model.buy("monthly")
        XCTAssertFalse(model.busy)
        store.restoreError = CancellationError()
        model.recheckCheckoutHistory(for: "monthly")
        try await idle(model)
        XCTAssertTrue(model.needsCheckoutHistoryCheck(for: "monthly"))
        XCTAssertNil(model.feedback)

        store.restoreError = nil
        model.recheckCheckoutHistory(for: "monthly")
        try await idle(model)
        XCTAssertTrue(model.needsCheckoutHistoryCheck(for: "monthly"))
        let foreign = IAPTransaction(id: "foreign", productID: "monthly", purchaseDate: Date(),
            accountToken: nil, jws: "foreign", finish: { XCTFail("Must not finish an unowned purchase") })
        store.recoveryError = nil
        store.recoveryReader = reader
        reader.entries[.unfinished] = [.verified(foreign)]
        model.recheckCheckoutHistory(for: "monthly")
        try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.restores, 3)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(api.histories.count, 1)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertEqual(store.purchases, 0)
    }

    func testPersistentUnverifiedItemRequiresIndependentPreflightForEveryPurchase() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        let reader = IAPRecoveryReaderStub()
        reader.entries[.unfinished] = [.unverified]
        store.recoveryReader = reader
        store.purchaseHistoryStore = AppleIAPStore(historyReader: { _ in
            var accumulator = IAPHistoryAccumulator()
            try accumulator.addForServerVerification("opaque-original")
            try accumulator.add(originalID: "other-chain", signedAt: .distantPast, jws: "verified")
            return accumulator
        })
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user)
        try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        let evidence = ["verified", "opaque-original"]
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 60), purchaseContext: nil)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(api.histories.map(\.signedTransactions), [evidence])
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        model.dismissFeedback()
        api.preflightResult = nil
        store.outcome = .cancelled
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(api.histories.map(\.signedTransactions), [evidence, evidence])
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertTrue(recovery.state.transactionOwners.isEmpty)
    }

    func testOpaqueOnlyHistoryRequiresExplicitAccountSyncAndRetainsOriginalBytes() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        store.purchaseHistoryStore = AppleIAPStore(historyReader: { _ in
            var accumulator = IAPHistoryAccumulator()
            try accumulator.addForServerVerification("opaque-original")
            try accumulator.addForServerVerification("opaque-original")
            return accumulator
        })
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.purchaseHistorySyncProductID, "monthly")
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        model.synchronizeHistoryAndBuy("monthly"); try await idle(model)
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(api.histories.map(\.signedTransactions), [["opaque-original"]])
        XCTAssertEqual(store.purchases, 1)
    }

    func testServerEvidenceCannotSuppressVerifiedHistoryOrExceedRequestBudget() throws {
        var accumulator = IAPHistoryAccumulator()
        try accumulator.addForServerVerification("signed-original")
        try accumulator.add(originalID: "confirmed", signedAt: .distantPast, jws: "signed-original")
        try accumulator.addForServerVerification("signed-original")
        XCTAssertEqual(try accumulator.snapshot(generation: 1).history.signedTransactions, ["signed-original"])
        XCTAssertFalse(try accumulator.snapshot(generation: 1).containsOnlyServerEvidence)
        for index in 1...7 { try accumulator.addForServerVerification("unknown-\(index)") }
        try accumulator.addForServerVerification("ninth")
        XCTAssertThrowsError(try accumulator.snapshot(generation: 1))
        try accumulator.addForServerVerification("tenth")
        XCTAssertThrowsError(try accumulator.missingEnvelopes())
        XCTAssertThrowsError(try accumulator.addForServerVerification(""))
        XCTAssertThrowsError(try accumulator.addForServerVerification(String(repeating: "x", count: 256 * 1024 + 1)))
        XCTAssertTrue(IAPHistoryAccumulator.sameSignedPayload("old.ABC.broken", "new.ABC.valid"))
        XCTAssertFalse(IAPHistoryAccumulator.sameSignedPayload("old.ABC.broken", "new.ABCx.valid"))
        XCTAssertFalse(IAPHistoryAccumulator.sameSignedPayload("old..broken", "new..valid"))
        XCTAssertFalse(IAPHistoryAccumulator.sameSignedPayload("extra.ABC.broken.part", "new.ABC.valid"))
    }

    func testDamagedHistoricalDuplicateCanBeCoveredByVerifiedProofInEitherOrder() throws {
        for order in [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 1, 0], [2, 0, 1]] {
            var accumulator = IAPHistoryAccumulator()
            for index in 1...7 {
                try accumulator.add(originalID: "chain-\(index)", signedAt: .distantPast, jws: "h.other\(index).valid")
            }
            for step in order {
                switch step {
                case 0: try accumulator.addForServerVerification("old.same-payload.bad")
                case 1: try accumulator.add(originalID: "eighth", signedAt: .distantPast, jws: "new.same-payload.authenticated")
                default: try accumulator.add(originalID: "eighth", signedAt: Date(), jws: "new.renewed.authenticated")
                }
            }
            let history = try accumulator.snapshot(generation: 9)
            XCTAssertEqual(history.history.signedTransactions.count, 8)
            XCTAssertTrue(history.history.signedTransactions.contains("new.renewed.authenticated"))
            XCTAssertFalse(history.history.signedTransactions.contains("old.same-payload.bad"))
            try accumulator.addForServerVerification("old.unrelated.bad")
            XCTAssertThrowsError(try accumulator.snapshot(generation: 9))
        }
    }

    func testTemporaryReceiptOverflowKeepsOnlyUnresolvedOriginalEnvelopes() throws {
        var accumulator = IAPHistoryAccumulator()
        for index in 0..<9 { try accumulator.addForServerVerification("old.p\(index).invalid") }
        try accumulator.addForServerVerification("server.only.original")
        XCTAssertThrowsError(try accumulator.missingEnvelopes())
        for index in 0..<9 {
            try accumulator.add(originalID: "single-chain", signedAt: Date(timeIntervalSince1970: Double(index)),
                                jws: "new.p\(index).verified")
        }
        var missing = try accumulator.missingEnvelopes()
        XCTAssertEqual(missing.count, 1)
        accumulator.recoverEnvelope("server.only.different-signature", missing: &missing)
        XCTAssertFalse(missing.isEmpty)
        XCTAssertThrowsError(try accumulator.snapshot(generation: 1))
        accumulator.recoverEnvelope("server.only.original", missing: &missing)
        XCTAssertTrue(missing.isEmpty)
        XCTAssertEqual(try accumulator.snapshot(generation: 1).history.signedTransactions,
                       ["new.p8.verified", "server.only.original"])
    }

    func testAppleHistorySyncTimesOutEvenWhenStoreKitIgnoresCancellation() async throws {
        var calls = 0
        var delayedSync: CheckedContinuation<Void, Never>?
        let store = AppleIAPStore(syncWithApple: {
            calls += 1
            if calls == 1 {
                await withCheckedContinuation { delayedSync = $0 }
            }
        }, syncTimeoutNanoseconds: 50_000_000)
        defer { delayedSync?.resume() }

        do {
            try await store.restore()
            XCTFail("An unanswered StoreKit request must release checkout")
        } catch IAPPreflightIssue.historyNotReady {}
        XCTAssertEqual(calls, 1)
        XCTAssertNotNil(delayedSync)

        try await store.restore()
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(store.historyGeneration, 2)
    }

    func testPendingHistorySyncActionIsDiscardedOnAccountSwitchOrCheckoutExit() async throws {
        for switchAccount in [true, false] {
            let api = IAPAPIStub()
            let store = IAPStoreStub()
            store.history = .init(complete: true, signedTransactions: [])
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user)
            model.setCheckoutVisible(true)
            try await idle(model)
            model.buy("monthly")
            try await idle(model)
            XCTAssertEqual(model.purchaseHistorySyncProductID, "monthly")

            if switchAccount { model.configure(user: other) }
            else { model.setCheckoutVisible(false) }
            model.synchronizeHistoryAndBuy("monthly")
            try await idle(model)
            XCTAssertNil(model.purchaseHistorySyncProductID)
            XCTAssertEqual(store.restores, 0)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertTrue(api.histories.isEmpty)
        }
    }

    func testLeavingCheckoutDiscardsLatePreflightAndAllowsFreshPurchaseOnReturn() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        api.holdPreflight = true
        store.outcome = .cancelled
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        model.buy("monthly")
        try await eventually { api.preflightContinuation != nil }
        let preflight = try XCTUnwrap(api.preflightContinuation)
        api.preflightContinuation = nil
        model.setCheckoutVisible(false)
        model.setCheckoutVisible(true)
        preflight.resume(returning: IAPFixture.preflight)
        try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertNil(model.feedback)
        XCTAssertTrue(recovery.state.intents.isEmpty)
        XCTAssertTrue(model.canPurchase("monthly"))

        api.holdPreflight = false
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.histories.count, 2)
        XCTAssertNotEqual(api.keys.first, api.keys.last)
        XCTAssertTrue(recovery.state.intents.isEmpty)
    }

    func testLeavingCheckoutAfterAppleRequestStillConfirmsThePaidTransactionOnce() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        model.buy("monthly")
        try await eventually { store.purchaseContinuation != nil }
        let purchase = try XCTUnwrap(store.purchaseContinuation)
        store.purchaseContinuation = nil
        model.setCheckoutVisible(false)
        purchase.resume(returning: .success(store.transaction()))
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(recovery.state.pending.isEmpty)
    }

    func testPreflightDenialsNeverPurchaseAndDoNotPermanentlyBlockOffer() async throws {
        for (reason, action) in [("SUBSCRIPTION_ACCOUNT_CONFLICT", "SWITCH_ACCOUNT"),
                                ("OWNERSHIP_REVIEW_REQUIRED", "CONTACT_SUPPORT"),
                                ("HISTORY_NOT_READY", "RETRY_HISTORY"), ("future_reason", "future_action")] {
            let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
            api.preflightResult = .init(eligibility: .init(allowed: false, reason: reason, nextAction: action,
                checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
            store.hasRecovery = true
            store.history = .init(complete: true, signedTransactions: ["old-expired-subscription"])
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(api.histories, [store.history])
            XCTAssertEqual(model.feedback?.kind, reason == "OWNERSHIP_REVIEW_REQUIRED" ? .ownershipReviewRequired : .preflightBlocked)
            XCTAssertTrue(recovery.state.intents.isEmpty, "Denied preflight must end the unpaid intent")
            XCTAssertFalse(model.hasUnresolvedPurchase)
            XCTAssertTrue(model.offers.first?.purchasable == true)
            model.dismissFeedback()
            XCTAssertTrue(model.canPurchase("monthly"))
            api.preflightResult = nil; store.outcome = .cancelled
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.historyReads, 2, "Each attempt must obtain fresh history")
            XCTAssertEqual(api.keys.count, 2)
            XCTAssertNotEqual(api.keys.first, api.keys.last, "Retry must not replay the denied decision")
            XCTAssertEqual(store.purchases, 1)
            XCTAssertEqual(store.restores, 0)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertTrue(recovery.state.intents.isEmpty)
            model.configure(user: nil)
        }
    }

    func testLatePreflightDenialPreservesPaymentRecoveryAndReplacementIntent() async throws {
        for awaitingApple in [true, false] {
            let api = IAPAPIStub(); api.holdPreflight = true
            let store = IAPStoreStub(); let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly")
            for _ in 0..<100 {
                if api.preflightContinuation != nil { break }
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            let continuation = try XCTUnwrap(api.preflightContinuation)
            api.preflightContinuation = nil
            try recovery.change {
                if awaitingApple {
                    $0.intents[owner]?.awaitingApple = true
                } else {
                    $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: false)
                }
                $0.tokenOwners[IAPFixture.token.uuidString] = owner
                $0.transactionOwners["paid"] = owner
                $0.pending["paid"] = owner
                $0.confirmations["paid"] = .init(syncID: "checkpoint", environment: "sandbox")
                $0.needsSupport["historical"] = owner
                $0.supportReferences["historical"] = "support-reference"
                $0.supportReasons["historical"] = "VERIFICATION_REQUIRED"
                $0.historicalChecks["historical"] = owner
            }
            let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
            let before = try encoder.encode(recovery.state)
            continuation.resume(returning: .init(eligibility: .init(allowed: false,
                reason: "OWNERSHIP_REVIEW_REQUIRED", nextAction: "CONTACT_SUPPORT",
                checkedAt: "2026-10-28T00:00:00Z", validForSeconds: 0), purchaseContext: nil))
            try await idle(model)
            XCTAssertEqual(try encoder.encode(recovery.state), before,
                           "Late denial must preserve payment recovery and any replacement intent")
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(store.finishes, 0)
            model.configure(user: nil)
        }
    }

    func testPreflightHistoryFailureNeverCreatesContextOrStartsPayment() async throws {
        for error in [IAPPreflightIssue.historyNotReady, .historyTooLarge, .changed] {
            let api = IAPAPIStub(); let store = IAPStoreStub(); store.historyError = error
            let recovery = try makeStore()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.historyReads, error == .changed ? 2 : 1)
            XCTAssertTrue(recovery.state.intents.isEmpty)
            XCTAssertTrue(api.keys.isEmpty)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(model.feedback?.message, error.localizedDescription)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            model.configure(user: nil)
        }
    }

    func testChangedHistoryRescansOnceAndUsesOnlyTheNewSnapshotForPreflight() async throws {
        for denied in [false, true] {
            let api = IAPAPIStub()
            if denied {
                api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
                    nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-11-20T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
            }
            let store = IAPStoreStub()
            store.holdHistory = true
            store.outcome = .cancelled
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            defer { model.configure(user: nil) }
            model.configure(user: user); try await idle(model)
            model.buy("monthly")
            try await eventually { store.historyContinuation != nil }
            let firstRead = try XCTUnwrap(store.historyContinuation)
            store.historyContinuation = nil
            store.holdHistory = false
            store.historyGeneration += 1
            store.history = .init(complete: true, signedTransactions: ["new-signed-chain"])
            firstRead.resume(throwing: IAPPreflightIssue.changed)
            try await idle(model)
            XCTAssertEqual(store.historyReads, 2)
            XCTAssertEqual(api.histories, [store.history])
            XCTAssertEqual(store.purchases, denied ? 0 : 1)
            XCTAssertEqual(store.restores, 0)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertTrue(model.canPurchase("monthly"))
        }
    }

    func testChangedHistoryFromDepartedAccountDoesNotRetryOrPreflight() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.holdHistory = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        try await eventually { store.historyContinuation != nil }
        let firstRead = try XCTUnwrap(store.historyContinuation)
        store.historyContinuation = nil
        store.holdHistory = false
        model.configure(user: other)
        firstRead.resume(throwing: IAPPreflightIssue.changed)
        try await idle(model)
        XCTAssertEqual(store.historyReads, 1)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertNil(model.feedback)
    }

    func testPreflightDiscardsLateDecisionAfterAccountOrHistoryChange() async throws {
        for switchAccount in [false, true] {
            let api = IAPAPIStub(); api.holdPreflight = true
            let store = IAPStoreStub(); let recovery = try makeStore()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly")
            for _ in 0..<100 {
                if api.preflightContinuation != nil { break }
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.preflight.checking")
            let continuation = try XCTUnwrap(api.preflightContinuation)
            api.preflightContinuation = nil
            if switchAccount { model.configure(user: other) }
            else { store.historyGeneration += 1 }
            continuation.resume(returning: IAPFixture.preflight)
            try await idle(model)
            for _ in 0..<20 { await Task.yield() }
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            XCTAssertTrue(recovery.state.intents.values.allSatisfy { !$0.awaitingApple })
            if switchAccount { XCTAssertNil(model.feedback) }
            else { XCTAssertEqual(model.feedback?.kind, .preflightBlocked) }
            model.configure(user: nil)
        }
    }

    func testLateHistoryAfterLogoutDoesNotPreflightOrOpenAppleSheet() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdHistory = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if store.historyContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let continuation = try XCTUnwrap(store.historyContinuation)
        store.historyContinuation = nil
        model.configure(user: nil)
        continuation.resume(returning: .init(history: store.history, generation: 0))
        for _ in 0..<20 { await Task.yield() }
        XCTAssertTrue(api.keys.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertNil(model.feedback)
        XCTAssertFalse(model.purchaseInProgress)
    }

    func testSupportReasonDecodesPersistsAndRemainsBoundToAccountAndCase() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let json = #"{"syncId":"sync","environment":"sandbox","transactionId":"1","status":"needs_support","finishAllowed":false,"supportReference":"reference","supportReason":"ACCOUNT_OWNERSHIP_CONFLICT","nextAction":"CONTACT_SUPPORT"}"#
        api.syncResult = try JSONDecoder().decode(IAPSyncResult.self, from: Data(json.utf8))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.supportReason, .accountConflict)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(try AppleIAPRecoveryStore(url: url).state.supportReasons["1"], "ACCOUNT_OWNERSHIP_CONFLICT")
        model.configure(user: other); try await idle(model)
        XCTAssertNil(model.supportReason)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.supportReason, .accountConflict)
        store.hasRecovery = true
        api.syncResult.supportReason = "future_reason"
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertNil(model.supportReason, "Unknown reasons fall back to generic support text")
        XCTAssertEqual(model.supportReference, "reference")
        api.syncResult = IAPFixture.result()
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertTrue(recovery.state.supportReasons.isEmpty)
        XCTAssertNil(model.supportReason)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    private func availabilityProduct(_ available: Bool = false, overrides: [String: Any] = [:]) throws -> IAPProduct {
        var fields = IAPFixture.productJSON
        fields["purchasable"] = available
        if !available { fields["unavailableReason"] = "product_unavailable" }
        fields.merge(overrides) { _, new in new }
        return try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
    }

    func testCatalogRecheckEnablesPurchaseWithoutRefreshingEntitlementsOrAppleHistory() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let store = IAPStoreStub(); let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       catalogRecheckDelays: [0.03, 0.03])
        model.configure(user: user); try await idle(model)
        let entitlements = api.entitlementReads, products = store.productReads, scans = store.recoveryReads
        XCTAssertFalse(model.canPurchase("monthly"))
        api.catalogProduct = IAPFixture.product
        model.setCheckoutVisible(true)
        try await eventually { model.canPurchase("monthly") }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.catalogReads, 2, "stop as soon as the product is available")
        XCTAssertEqual(api.entitlementReads, entitlements)
        XCTAssertEqual(store.productReads, products)
        XCTAssertEqual(store.recoveryReads, scans)
        XCTAssertEqual(store.restores + store.purchases + store.finishes + store.historyReads, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(recovery.state.intents.isEmpty)
        XCTAssertNil(model.feedback)
        model.configure(user: nil)
    }

    func testCatalogRecheckUnchangedStateDoesNotPublishAndStopsAtBudget() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02, 0.04, 0.06])
        model.configure(user: user); try await idle(model)
        var publications = 0
        let observation = model.objectWillChange.sink { publications += 1 }
        model.setCheckoutVisible(true)
        try await eventually { api.catalogReads == 4 }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(publications, 0, "unchanged checks must not redraw the page or toggle progress")
        XCTAssertEqual(api.catalogReads, 4)
        XCTAssertGreaterThanOrEqual(api.catalogTimes[2] - api.catalogTimes[1], 0.035)
        XCTAssertGreaterThanOrEqual(api.catalogTimes[3] - api.catalogTimes[2], 0.055)
        observation.cancel()
        // The existing explicit retry remains useful after automatic attempts end.
        api.catalogProduct = IAPFixture.product
        model.refresh(userInitiated: true); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(api.catalogReads, 5)
        model.configure(user: nil)
    }

    func testCatalogRecheckPatchesAvailabilityWithoutChangingCardIdentityOrderOrPresentation() async throws {
        let api = IAPAPIStub()
        api.catalogProduct = try availabilityProduct(overrides: ["presentation": IAPFixture.presentation(order: 1)])
        api.additionalProducts = [try availabilityProduct(overrides: ["productId": "second", "planId": "2",
            "presentation": IAPFixture.presentation(order: 2)])]
        let store = IAPStoreStub()
        store.storeProducts.append(.init(id: "second", displayName: "Second", subscriptionGroupID: "group", price: 9.99, currency: "CNY"))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.03])
        model.configure(user: user); try await idle(model)
        let before = model.offers
        api.catalogProduct = try availabilityProduct(true, overrides: ["mainCreditsPerPeriod": "290", "creditsPerPeriod": "300",
            "presentation": IAPFixture.presentation(order: 9)])
        api.additionalProducts = [try availabilityProduct(true, overrides: ["productId": "second", "planId": "2",
            "presentation": IAPFixture.presentation(order: 0)])]
        var publications = 0
        let observation = model.objectWillChange.sink { publications += 1 }
        model.setCheckoutVisible(true)
        try await eventually { model.canPurchase("second") }
        XCTAssertEqual(publications, 1)
        XCTAssertEqual(model.offers.map(\.id), before.map(\.id))
        XCTAssertEqual(model.offers.map(\.credits), before.map(\.credits))
        XCTAssertEqual(model.offers.map { $0.store.displayPrice }, before.map { $0.store.displayPrice })
        XCTAssertEqual(model.offers.map { $0.presentation?.sortOrder }, before.map { $0.presentation?.sortOrder })
        observation.cancel(); model.configure(user: nil)
    }

    func testCatalogRecheckDoesNotPollAvailableOrConflictOrCurrentPlans() async throws {
        for scenario in ["available", "conflict", "unknown", "current", "scheduled"] {
            let api = IAPAPIStub()
            api.catalogProduct = try availabilityProduct(scenario == "available", overrides:
                scenario == "conflict" ? ["unavailableReason": "subscription_overlap"] :
                scenario == "unknown" ? ["unavailableReason": "unknown_reason"] : [:])
            if scenario == "current" { api.currentPlanID = "1" }
            if scenario == "scheduled" { api.membershipSources = [scheduledSource()] }
            let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                           catalogRecheckDelays: [0.01])
            model.setCheckoutVisible(true); model.configure(user: user); try await idle(model)
            try await Task.sleep(nanoseconds: 60_000_000)
            XCTAssertEqual(api.catalogReads, 1, scenario)
            model.configure(user: nil)
        }
    }

    func testCatalogRecheckStopsWhenReasonBecomesSubscriptionConflict() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.03, 0.03])
        model.configure(user: user); try await idle(model)
        api.catalogProduct = try availabilityProduct(overrides: ["unavailableReason": "subscription_overlap",
            "subscriptionChannelConflict": ["reason": "subscription_active", "channel": "apple"]])
        model.setCheckoutVisible(true)
        try await eventually { model.offers.first?.unavailableReason == "subscription_overlap" }
        XCTAssertTrue(model.offers.first?.subscriptionChannelConflict?.canManageApple == true)
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertEqual(api.catalogReads, 2)
        XCTAssertFalse(model.canPurchase("monthly"))
        model.configure(user: nil)
    }

    func testCatalogRecheckOnlyRunsOnVisiblePageAndStartsNewBudgetOnReentry() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.03])
        model.configure(user: user); try await idle(model)
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, 1)
        model.setCheckoutVisible(true); model.setCheckoutVisible(false)
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, 1)
        model.setCheckoutVisible(true)
        try await eventually { api.catalogReads == 2 }
        model.setCheckoutVisible(true) // duplicate appearances cannot reset the budget
        model.refresh(); try await idle(model)
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, 3, "normal refresh does not reset the automatic budget")
        model.setCheckoutVisible(false); model.setCheckoutVisible(true)
        try await eventually { api.catalogReads == 4 }
        model.configure(user: nil)
    }

    func testCatalogRecheckCancelsOnBackgroundAndOfflineWithoutResettingBudget() async throws {
        for background in [true, false] {
            let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
            let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                           networkRecoveryDelay: 0.01, catalogRecheckDelays: [0.03, 0.12])
            model.configure(user: user); try await idle(model)
            model.setCheckoutVisible(true)
            try await eventually { api.catalogReads == 2 }
            if background { model.setActive(false) } else { model.connectivityChanged(false) }
            try await Task.sleep(nanoseconds: 160_000_000)
            XCTAssertEqual(api.catalogReads, 2)
            if background { model.setActive(true) } else { model.connectivityChanged(true) }
            // Existing foreground/network refresh + the remaining single automatic attempt.
            try await eventually { api.catalogReads == 4 }
            try await Task.sleep(nanoseconds: 160_000_000)
            XCTAssertEqual(api.catalogReads, 4)
            model.configure(user: nil)
        }
    }

    func testCatalogRecheckLateResponseCannotAffectDepartedPageOrDifferentAccount() async throws {
        for scenario in ["leave", "background", "offline", "account"] {
            let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
            let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                           catalogRecheckDelays: [0.02])
            model.configure(user: user); try await idle(model)
            api.holdCatalog = true
            model.setCheckoutVisible(true)
            try await eventually { api.catalogContinuations[self.user.userID] != nil }
            let response = api.catalogContinuations.removeValue(forKey: user.userID)
            api.holdCatalog = false
            switch scenario {
            case "leave": model.setCheckoutVisible(false)
            case "background": model.setActive(false)
            case "offline": model.connectivityChanged(false)
            default: model.configure(user: other); try await idle(model)
            }
            response?.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
            try await Task.sleep(nanoseconds: 60_000_000)
            XCTAssertFalse(model.offers.first?.purchasable == true, scenario)
            model.configure(user: nil)
        }
    }

    func testCatalogRecheckLateResponseCannotOverwriteExplicitRefresh() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02])
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true; model.setCheckoutVisible(true)
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let response = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false
        api.catalogProduct = try availabilityProduct(overrides: ["unavailableReason": "subscription_overlap"])
        model.refresh(userInitiated: true); try await idle(model)
        response?.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(model.offers.first?.unavailableReason, "subscription_overlap")
        XCTAssertFalse(model.canPurchase("monthly"))
        model.configure(user: nil)
    }

    func testCatalogRecheckYieldsToPurchaseAndDoesNotPublishDuringAppleSheet() async throws {
        let api = IAPAPIStub()
        api.additionalProducts = [try availabilityProduct(overrides: ["productId": "second", "planId": "2"])]
        let store = IAPStoreStub(); store.holdPurchase = true
        store.storeProducts.append(.init(id: "second", displayName: "Second", subscriptionGroupID: "group", price: 9.99, currency: "CNY"))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02])
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true; model.setCheckoutVisible(true)
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let response = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false
        model.buy("monthly")
        try await eventually { store.purchaseContinuation != nil }
        response?.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product,
            try availabilityProduct(true, overrides: ["productId": "second", "planId": "2"])]))
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(model.busy)
        XCTAssertEqual(model.checkoutStage, .apple)
        XCTAssertFalse(model.offers.first { $0.id == "second" }!.purchasable)
        store.purchaseContinuation?.resume(returning: .cancelled); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testCatalogRecheckCannotEnableMismatchedEnvironmentOrInvalidProducts() async throws {
        for scenario in ["environment", "plan", "missing", "invalid"] {
            let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
            let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                           catalogRecheckDelays: [0.02])
            model.configure(user: user); try await idle(model)
            api.holdCatalog = true; model.setCheckoutVisible(true)
            try await eventually { api.catalogContinuations[self.user.userID] != nil }
            let response = api.catalogContinuations.removeValue(forKey: user.userID)
            let product = try availabilityProduct(true, overrides: scenario == "plan" ? ["planId": "another"] :
                scenario == "invalid" ? ["subscriptionGroupId": "another"] : [:])
            response?.resume(returning: .init(environment: scenario == "environment" ? "production" : "sandbox",
                                             products: scenario == "missing" ? [] : [product]))
            try await Task.sleep(nanoseconds: 60_000_000)
            XCTAssertFalse(model.canPurchase("monthly"), scenario)
            XCTAssertEqual(model.offers.map(\.id), ["monthly"], scenario)
            XCTAssertNil(model.message)
            model.configure(user: nil)
        }
    }

    func testCatalogRecheckDoesNotWaitForPreviousAccountsSync() async throws {
        let api = IAPAPIStub(); api.holdSync = true
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.03])
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        try await eventually { api.continuation != nil }
        api.catalogProduct = try availabilityProduct(); api.membershipActive = false
        model.configure(user: other); try await idle(model)
        model.setCheckoutVisible(true)
        api.catalogProduct = IAPFixture.product
        try await eventually { model.canPurchase("monthly") }
        api.continuation?.resume(returning: IAPFixture.result()); api.continuation = nil
        try await Task.sleep(nanoseconds: 30_000_000)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertFalse(model.entitlements?.membership.active == true)
        model.configure(user: nil)
    }

    func testCatalogRecheckSurvivesCancelledPreviousAccountRefresh() async throws {
        let api = IAPAPIStub(); api.holdEntitlements = true
        api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.06])
        model.configure(user: user)
        try await eventually { api.entitlementContinuation != nil }
        let previous = api.entitlementContinuation; api.entitlementContinuation = nil
        api.holdEntitlements = false
        model.configure(user: other); try await idle(model)
        model.setCheckoutVisible(true)
        api.catalogProduct = IAPFixture.product
        previous?.resume()
        try await eventually { model.canPurchase("monthly") }
        XCTAssertEqual(api.catalogReads, 2)
        model.configure(user: nil)
    }

    func testCatalogRecheckYieldsToRestoreAndCannotOverrideItsCatalog() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02])
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true; model.setCheckoutVisible(true)
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let response = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false; api.catalogProduct = IAPFixture.product
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.restores, 1)
        XCTAssertTrue(model.canPurchase("monthly"))
        response?.resume(returning: .init(environment: "sandbox", products: [try availabilityProduct()]))
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testCatalogRecheckCanRefreshOffersAlongsideLegacyRecovery() async throws {
        for support in [true, false] {
            let recovery = try makeStore()
            if support { try seedUnverifiedSandboxSupport(recovery) }
            else {
                try recovery.change {
                    $0.intents[AppleIAPRecoveryStore.owner(user)] = .init(product: "monthly", key: UUID(), awaitingApple: true, approvalPending: true)
                }
            }
            let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
            let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                           catalogRecheckDelays: [0.01])
            model.setCheckoutVisible(true); model.configure(user: user); try await idle(model)
            try await eventually { api.catalogReads == 2 }
            XCTAssertEqual(api.resultReads, 0)
            XCTAssertEqual(store.restores + store.purchases, 0)
            XCTAssertTrue(model.hasUnresolvedPurchase)
            XCTAssertEqual(model.checkoutStage, .idle)
            model.configure(user: nil)
        }
    }

    func testCatalogRecheckHonorsSharedReadSpacingAndServerCooldownWithoutToast() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0.06,
                                       catalogRecheckDelays: [0.01, 0.01])
        model.configure(user: user); try await idle(model)
        api.catalogError = IAPError.server(429, 42209, 1)
        model.setCheckoutVisible(true)
        try await eventually { api.catalogReads == 2 }
        api.catalogError = nil; api.catalogProduct = IAPFixture.product
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(api.catalogReads, 2)
        XCTAssertNil(model.message)
        XCTAssertFalse(model.refreshing)
        try await eventually { model.canPurchase("monthly") }
        XCTAssertEqual(api.catalogReads, 3)
        XCTAssertGreaterThanOrEqual(api.catalogTimes[1] - api.catalogTimes[0], 0.055)
        XCTAssertGreaterThanOrEqual(api.catalogTimes[2] - api.catalogTimes[1], 0.99)
        model.configure(user: nil)
    }

    func testCatalogRecheckFailuresAreBoundedAndSilent() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02, 0.02])
        model.configure(user: user); try await idle(model)
        api.catalogError = URLError(.timedOut)
        var publications = 0
        let observation = model.objectWillChange.sink { publications += 1 }
        model.setCheckoutVisible(true)
        try await eventually { api.catalogReads == 3 }
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, 3)
        XCTAssertEqual(publications, 0)
        XCTAssertFalse(model.canPurchase("monthly"))
        observation.cancel(); model.configure(user: nil)
    }

    func testPurchaseAfterAutomaticAvailabilityStillPreflightsConfirmsAndFinishesOnce() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let store = IAPStoreStub(); let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       catalogRecheckDelays: [0.02, 0.02])
        model.configure(user: user); try await idle(model)
        model.setCheckoutVisible(true)
        api.catalogProduct = IAPFixture.product
        try await eventually { model.canPurchase("monthly") }
        XCTAssertEqual(store.purchases, 0, "becoming available must not initiate payment")
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.historyReads, 1)
        XCTAssertEqual(api.histories.count, 1, "automatic availability never bypasses ownership preflight")
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        model.dismissFeedback()
        let reads = api.catalogReads
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, reads)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertFalse(model.canPurchase("monthly"), "current plan still cannot be purchased twice")
        model.configure(user: nil)
    }

    func testRestoreReportsActiveWhenListenerFinishesDuringCatalogRefresh() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub(), recovery = try makeStore()
        api.membershipActive = false
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        store.waitForListener = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        try await eventually { store.listenerContinuation != nil }
        api.holdSync = true
        store.listenerContinuation?.resume()
        try await eventually { api.continuation != nil }

        store.hasRecovery = true
        api.holdCatalog = true
        model.restoreFromUserAction()
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let catalog = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false
        api.holdEntitlements = true
        api.continuation?.resume(returning: IAPFixture.result())
        try await eventually { api.entitlementContinuation != nil }
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        api.membershipActive = true
        api.holdEntitlements = false
        catalog?.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        api.entitlementContinuation?.resume()
        XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.success"))
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        model.configure(user: nil)
    }

    func testRestoreDuringAutomaticCatalogReadStillDeliversOwnedTransactionOnce() async throws {
        let api = IAPAPIStub(); api.catalogProduct = try availabilityProduct()
        let store = IAPStoreStub(); let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       catalogRecheckDelays: [0.02, 0.02])
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true; model.setCheckoutVisible(true)
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let stale = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false; api.catalogProduct = IAPFixture.product
        store.hasRecovery = true
        model.restoreFromUserAction(); try await idle(model)
        stale?.resume(returning: .init(environment: "sandbox", products: [try availabilityProduct()]))
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertTrue(model.offers.first?.purchasable == true)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertEqual(recovery.state.transactionOwners["1"], AppleIAPRecoveryStore.owner(user))
        model.configure(user: nil)
    }

    func testLateAutomaticCatalogRateLimitCannotDelayPaymentOrFollowingRestore() async throws {
        let api = IAPAPIStub()
        api.additionalProducts = [try availabilityProduct(overrides: ["productId": "second", "planId": "2"])]
        let store = IAPStoreStub(); store.holdPurchase = true
        store.storeProducts.append(.init(id: "second", displayName: "Second", subscriptionGroupID: "group", price: 9.99, currency: "CNY"))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                       catalogRecheckDelays: [0.02])
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true; model.setCheckoutVisible(true)
        try await eventually { api.catalogContinuations[self.user.userID] != nil }
        let stale = api.catalogContinuations.removeValue(forKey: user.userID)
        api.holdCatalog = false
        model.buy("monthly")
        try await eventually { store.purchaseContinuation != nil }
        api.heldCatalogError = IAPError.server(429, 42209, 30)
        stale?.resume(returning: .init(environment: "sandbox", products: []))
        try await Task.sleep(nanoseconds: 30_000_000)
        XCTAssertNil(model.message)
        XCTAssertEqual(model.checkoutStage, .apple)
        store.purchaseContinuation?.resume(returning: .success(store.transaction())); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        model.dismissFeedback()
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.restores, 1, "cancelled catalog errors must not introduce a cooldown into restore")
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        model.configure(user: nil)
    }

    private func makeStore() throws -> AppleIAPRecoveryStore {
        try AppleIAPRecoveryStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json"))
    }
    private func idle(_ model: AppleIAPCoordinator) async throws {
        for _ in 0..<200 {
            if !model.busy && !model.refreshing {
                // Mirror the purchase screen's initial, read-only refund review load.
                if model.refundReview == nil && model.refundError == nil {
                    await model.updateRefund(session: model.refundSession)
                }
                return
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("IAP operation did not finish")
    }
    private func scheduledSource() -> IAPEntitlements.Source {
        .init(sourceId: "apple-source", provider: "apple", planName: "Advance", state: "active", active: true,
              entitlementExpiresAt: "2099-01-01T00:00:00Z", autoRenew: true, planId: "2",
              renewalProductId: "monthly", renewalDate: "2099-01-01T00:00:00Z", originalTransactionId: "chain")
    }

    func testVisibleCheckoutRefreshesAtExpiryAndUsesServerMembership() async throws {
        for state in ["expired", "renewed", "grace_period"] {
            let api = IAPAPIStub(); api.currentPlanID = "2"
            let expiry = IAPFixture.dateString(Date().addingTimeInterval(0.35))
            api.membershipSources = [.init(sourceId: "source", provider: "apple", planName: "Advance",
                state: "active", active: true, entitlementExpiresAt: expiry, autoRenew: state != "expired", planId: "2")]
            let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                            expiryRecheckDelays: [0.02, 0.02])
            model.configure(user: user)
            model.setCheckoutVisible(true)
            try await idle(model)
            XCTAssertTrue(model.entitlements?.membership.active == true)
            let initialReads = api.entitlementReads
            api.membershipActive = state != "expired"
            api.membershipSources = [.init(sourceId: "source", provider: "apple", planName: "Advance", state: state,
                active: api.membershipActive, entitlementExpiresAt: api.membershipActive ? "2099-01-01T00:00:00Z" : expiry,
                autoRenew: api.membershipActive, planId: "2")]
            try await eventually { api.entitlementReads > initialReads && model.entitlements?.membership.sources.first?.state == state }
            XCTAssertEqual(model.entitlements?.membership.active, state != "expired")
            XCTAssertFalse(model.membershipStatusStale)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(store.restores, 0)
            XCTAssertTrue(model.canPurchase("monthly"))
            model.setCheckoutVisible(false)
            model.configure(user: nil)
        }
    }

    func testExpiryFailureLeavesCheckoutUsableAndManualCheckRecoversIt() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"
        api.membershipSources = [.init(sourceId: "source", provider: "apple", planName: "Advance", state: "active",
            active: true, entitlementExpiresAt: IAPFixture.dateString(Date().addingTimeInterval(0.35)), autoRenew: false, planId: "2")]
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                        expiryRecheckDelays: [0.02, 0.02])
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        let initialReads = api.entitlementReads
        api.entitlementError = URLError(.notConnectedToInternet)
        try await eventually { model.membershipStatusStale }
        XCTAssertEqual(api.entitlementReads, initialReads + 2)
        XCTAssertTrue(model.entitlements?.membership.active == true)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertFalse(model.busy)

        api.entitlementError = nil
        api.membershipSources = []
        api.membershipActive = false
        model.recheckMembershipStatus()
        try await eventually { !model.checkingMembershipStatus && !model.membershipStatusStale }
        XCTAssertFalse(model.entitlements?.membership.active ?? true)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testClosingCheckoutCancelsTheExpiryRead() async throws {
        let api = IAPAPIStub()
        api.membershipSources = [.init(sourceId: "source", provider: "apple", planName: "Advance", state: "active",
            active: true, entitlementExpiresAt: IAPFixture.dateString(Date().addingTimeInterval(0.2)), autoRenew: false)]
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0,
                                        expiryRecheckDelays: [0.01])
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        let reads = api.entitlementReads
        model.setCheckoutVisible(false)
        try await Task.sleep(nanoseconds: 350_000_000)
        XCTAssertEqual(api.entitlementReads, reads)
        XCTAssertFalse(model.membershipStatusStale)
        model.configure(user: nil)
    }

    func testStandardTrialEntryRequiresServerPlacementAndMatchingStoreKitWeek() {
        var product = IAPFixture.product
        product.introTrialEligible = true
        product.introTrialDays = 7
        product.introTrialCredits = "1000"
        var quote = IAPFixture.storeProduct
        quote.freeWeek = true
        func visible() -> Bool {
            let catalog = IAPCatalog(environment: "sandbox", products: [product])
            return IAPOffer.intersect(catalog, [quote]).first?.offersStandardTrial == true
        }
        XCTAssertFalse(visible())
        product.introTrialEntry = false
        XCTAssertFalse(visible())
        product.introTrialEntry = true
        XCTAssertTrue(visible())
        quote.freeWeek = false
        XCTAssertFalse(visible())
        quote.freeWeek = true
        product.introTrialDays = 3
        XCTAssertFalse(visible())
        product.introTrialDays = 7
        product.introTrialCredits = "500"
        XCTAssertFalse(visible())
        product.introTrialCredits = "1000"
        product.grantUpgrade = "gift"
        XCTAssertFalse(visible())
    }

    func testAccountTrialDenialKeepsPaidOfferAndRequiresSignedExclusion() throws {
        var product = IAPFixture.product
        product.introTrialEligible = false
        product.introTrialEntry = true
        var quote = IAPFixture.storeProduct
        quote.freeWeek = true
        let offer = try XCTUnwrap(IAPOffer.intersect(.init(environment: "sandbox", products: [product]), [quote]).first)
        XCTAssertTrue(offer.purchasable)
        XCTAssertFalse(offer.offersStandardTrial)
        XCTAssertFalse(offer.trialEntry)
        var context = IAPFixture.context
        XCTAssertThrowsError(try context.validateIntroTrial(true))
        context.introTrialEligible = false
        XCTAssertThrowsError(try context.validateIntroTrial(false))
        context.introEligibilityJws = "fixture.signed.value"
        XCTAssertNoThrow(try context.validateIntroTrial(false))
        XCTAssertThrowsError(try context.validateIntroTrial(true))
        context.introTrialEligible = true
        XCTAssertThrowsError(try context.validateIntroTrial(true))
        context.introEligibilityJws = nil
        XCTAssertNoThrow(try context.validateIntroTrial(true))
    }

    private let staffOfferID = "employee_standard_70"

    private func recurringStaffCatalog(_ api: IAPAPIStub, _ store: IAPStoreStub) {
        api.catalogProduct.employeeRegularProductId = "regular"
        api.catalogProduct.employeeRegularGroupId = "regular-group"
        store.storeProducts = [
            .init(id: "monthly", displayName: "Standard", subscriptionGroupID: "group",
                  price: 48, currency: "CNY"),
            .init(id: "regular", displayName: "Standard", subscriptionGroupID: "regular-group",
                  price: 69, currency: "CNY")
        ]
    }

    func testStaffStandardRemainsPaidWhenOnlyStoreKitOffersFreeWeek() throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        recurringStaffCatalog(api, store)
        api.catalogProduct.introTrialEligible = false
        store.storeProducts[0].freeWeek = true
        store.storeProducts[1].freeWeek = true

        let catalog = IAPCatalog(environment: "sandbox", products: [api.catalogProduct])
        let offer = try XCTUnwrap(IAPOffer.intersect(catalog, store.storeProducts).first)
        XCTAssertTrue(offer.purchasable)
        XCTAssertTrue(offer.isEmployee)
        XCTAssertEqual(offer.displayPrice, "¥48")
        XCTAssertEqual(offer.regularPrice, "¥69")
        XCTAssertFalse(offer.offersStandardTrial)
        XCTAssertFalse(offer.trialEntry)
    }

    func testRecurringStaffPriceRequiresTwoMatchingStorefrontProducts() throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        recurringStaffCatalog(api, store)
        func resolve() throws -> IAPOffer {
            let catalog = IAPCatalog(environment: "sandbox", products: [api.catalogProduct])
            XCTAssertEqual(catalog.storeProductIDs, ["monthly", "regular"])
            let offers = IAPOffer.intersect(catalog, store.storeProducts)
            XCTAssertEqual(offers.count, 1)
            return try XCTUnwrap(offers.first)
        }
        let offer = try resolve()
        XCTAssertTrue(offer.isEmployee)
        XCTAssertEqual(offer.displayPrice, "¥48")
        XCTAssertEqual(offer.regularPrice, "¥69")
        XCTAssertNil(offer.employeeOffer)
        XCTAssertTrue(offer.purchasable)
        store.storeProducts[0].price = 49
        XCTAssertFalse(try resolve().purchasable)
        store.storeProducts[0].price = 48
        store.storeProducts[1].currency = "USD"
        XCTAssertFalse(try resolve().purchasable)
        store.storeProducts[1].currency = "CNY"
        api.catalogProduct.employeeRegularGroupId = "group"
        XCTAssertFalse(try resolve().purchasable)
        api.catalogProduct.employeeRegularGroupId = "regular-group"
        store.storeProducts.removeLast()
        XCTAssertFalse(try resolve().purchasable)
    }

    func testPaidStaffCheckoutExcludesFreeWeekEvenWhenTrialIsAvailable() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        recurringStaffCatalog(api, store)
        api.catalogProduct.introTrialEligible = true
        api.catalogProduct.introTrialDays = 7
        api.catalogProduct.introTrialCredits = "1000"
        api.catalogProduct.introTrialEntry = true
        api.membershipActive = false
        store.storeProducts[0].freeWeek = true
        var context = IAPFixture.context
        context.introTrialEligible = false
        context.introEligibilityJws = "fixture.signed.value"
        api.preflightResult = .init(eligibility: IAPFixture.preflight.eligibility, purchaseContext: context)
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.trialOffer?.id, "monthly")
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(api.declinedTrial)
        XCTAssertEqual(store.purchasedIDs, ["monthly"])
        XCTAssertEqual(store.introExclusion, "fixture.signed.value")
        model.configure(user: nil)
    }

    func testStaffCheckoutUsesBasePriceWithoutRedeemingAPromotion() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        recurringStaffCatalog(api, store)
        api.membershipActive = false
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchasedIDs, ["monthly"])
        XCTAssertTrue(api.employeeActions.isEmpty)
        XCTAssertTrue(store.signedOfferIDs.isEmpty)
        model.configure(user: nil)
    }

    func testOrdinaryMembershipDoesNotCountAsTheSameStaffProductOrPermitDoubleBilling() async throws {
        for reason in ["apple_group_renewing", "apple_group_active", "apple_group_pending"] {
            let api = IAPAPIStub(), store = IAPStoreStub()
            recurringStaffCatalog(api, store)
            var item = IAPFixture.productJSON
            item["purchasable"] = false
            item["unavailableReason"] = reason
            item["employeeRegularProductId"] = "regular"
            item["employeeRegularGroupId"] = "regular-group"
            api.catalogProduct = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: item))
            var source = staffSource()
            source.currentProductId = "regular"
            api.currentPlanID = "1"
            api.membershipSources = [source]
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertFalse(model.isCurrentPlan("monthly"))
            XCTAssertFalse(model.canPurchase("monthly"))
            XCTAssertEqual(model.needsAppleManagement(for: "monthly"), reason != "apple_group_pending")
            model.buy("monthly"); try await idle(model)
            XCTAssertTrue(store.purchasedIDs.isEmpty)
            XCTAssertTrue(api.keys.isEmpty)
            model.configure(user: nil)
        }
    }

    private func staffCatalog(_ api: IAPAPIStub, _ store: IAPStoreStub, trial: Bool = false) {
        api.catalogProduct.employeeOfferId = staffOfferID
        api.catalogProduct.introTrialEligible = true
        api.catalogProduct.introTrialDays = 7
        api.catalogProduct.introTrialCredits = "1000"
        api.catalogProduct.introTrialEntry = true
        var context = IAPFixture.context
        context.employeeOfferId = staffOfferID
        context.introTrialEligible = trial ? true : nil
        context.employeeOfferJws = trial ? nil : "signed.offer.fixture"
        api.preflightResult = .init(eligibility: IAPFixture.preflight.eligibility, purchaseContext: context)
        store.storeProducts = [.init(id: "monthly", displayName: "Standard",
            subscriptionGroupID: "group", freeWeek: trial, price: 69, currency: "CNY",
            promotions: [.init(id: staffOfferID, price: 48, months: 12)])]
    }

    private func staffSource() -> IAPEntitlements.Source {
        var source = scheduledSource()
        source.planId = "1"
        source.currentProductId = "monthly"
        return source
    }

    private func signedStatus(current: String? = nil, next: String? = nil, trial: Bool = false) -> IAPEmployeeRenewal {
        .init(productID: "monthly", originalID: "chain", currentOfferID: current, nextOfferID: next,
              isTrial: trial, expiration: .distantFuture)
    }

    func testNewGiftRequiresFreshConsentEvenWhenTheEmployeePriceIsUnchanged() throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store, trial: true)
        func offer(_ version: String?) throws -> IAPOffer {
            var product = api.catalogProduct
            product.grantUpgrade = version
            let catalog = IAPCatalog(environment: "sandbox", products: [product])
            return try XCTUnwrap(IAPOffer.intersect(catalog, store.storeProducts).first)
        }
        let version = UUID().uuidString.lowercased()
        let original = try offer(version)
        XCTAssertTrue(original.grantUpgrade)
        XCTAssertTrue(original.isEmployee)
        XCTAssertTrue(try original.matchesCheckout(offer(version)))
        XCTAssertFalse(try original.matchesCheckout(offer(nil)))
        XCTAssertFalse(try original.matchesCheckout(offer(UUID().uuidString.lowercased())))
        var request = IAPPreflightRequest(productId: original.id, idempotencyKey: UUID().uuidString,
            history: .init(complete: true, signedTransactions: []), employeeOffer: .trial)
        let ordinary = try JSONSerialization.jsonObject(with: request.encoded()) as? [String: Any]
        XCTAssertNil(ordinary?["grantUpgrade"])
        request.grantUpgrade = original.grantVersion
        let gift = try JSONSerialization.jsonObject(with: request.encoded()) as? [String: Any]
        XCTAssertEqual(gift?["grantUpgrade"] as? String, version)
        XCTAssertEqual(gift?["employeeOffer"] as? String, "trial")
    }

    func testEmployeePriceRequiresRealMonthlyOfferAndKeepsTheOriginalProduct() throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store, trial: true)
        func resolve() throws -> IAPOffer {
            let catalog = IAPCatalog(environment: "sandbox", products: [api.catalogProduct])
            XCTAssertEqual(catalog.storeProductIDs, ["monthly"])
            return try XCTUnwrap(IAPOffer.intersect(catalog, store.storeProducts).first)
        }
        let offer = try resolve()
        XCTAssertEqual(offer.displayPrice, "¥48")
        XCTAssertEqual(offer.store.displayPrice, "¥69")
        XCTAssertTrue(offer.store.freeWeek)
        XCTAssertTrue(offer.purchasable)
        for (id, price, duration) in [("other", 48, 12), (staffOfferID, 49, 12), (staffOfferID, 48, 1)] {
            store.storeProducts[0].promotions = [.init(id: id, price: Decimal(price), months: duration)]
            XCTAssertFalse(try resolve().purchasable)
        }
        store.storeProducts[0].promotions = []
        XCTAssertFalse(try resolve().purchasable)
        api.catalogProduct.employeeOfferId = nil
        XCTAssertEqual(try resolve().displayPrice, "¥69")
        XCTAssertTrue(try resolve().purchasable)
        for (base, rate) in [(69,48), (99,69), (199,139), (699,489)] {
            XCTAssertTrue(IAPEmployeePrice.matches(regular: Decimal(base), discounted: Decimal(rate), currency: "CNY"))
        }
        XCTAssertFalse(IAPEmployeePrice.matches(regular: 69, discounted: 48, currency: "USD"))
        XCTAssertFalse(IAPEmployeePrice.matches(regular: 10, discounted: 7, currency: "USD"))
    }

    func testFirstSubscriptionRequiresTrialThenExplicitSignedConfirmationOnTheSameProduct() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store, trial: true)
        api.membershipActive = false
        store.history = .init(complete: true, signedTransactions: [])
        var transaction = store.transaction()
        transaction.originalID = "chain"
        store.outcome = .success(transaction)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.trialOffer?.id, "monthly")
        model.buy("monthly", trial: true); try await idle(model)
        XCTAssertEqual(model.purchaseHistorySyncProductID, "monthly")
        store.onFinish = {
            api.membershipActive = true
            api.currentPlanID = "1"
            api.membershipSources = [self.staffSource()]
            store.storeProducts[0].freeWeek = false
            store.status = self.signedStatus(trial: true)
        }
        model.synchronizeHistoryAndBuy("monthly", trial: true); try await idle(model)
        XCTAssertEqual(store.purchasedIDs, ["monthly"])
        XCTAssertEqual(api.employeeActions, [.trial])
        XCTAssertTrue(store.signedOfferIDs.isEmpty)
        XCTAssertEqual(model.feedback?.kind, .employeeTrial)
        XCTAssertTrue(model.employeeTrialPending("monthly"))
        XCTAssertFalse(model.employeeRenews("monthly"))
        staffCatalog(api, store)
        store.history = .init(complete: true, signedTransactions: ["signed-trial"])
        store.liveChains = [.init(originalID: "chain", accountToken: IAPFixture.token, expirationDate: .distantFuture,
                                  revokedOrUpgraded: false, productID: "monthly")]
        store.onFinish = { store.status = self.signedStatus(next: self.staffOfferID, trial: true) }
        model.confirmEmployeeTrial("monthly"); try await idle(model)
        XCTAssertEqual(api.employeeActions, [.trial, .redeem])
        XCTAssertEqual(store.purchasedIDs, ["monthly", "monthly"])
        XCTAssertEqual(store.signedOfferIDs, [staffOfferID])
        XCTAssertTrue(model.employeeRenews("monthly"))
        XCTAssertEqual(model.feedback?.kind, .employeeRenewal)
        model.configure(user: nil)
    }

    func testRenewalChecksSignedAmountCurrencyAndOfferTogether() {
        let offer = IAPMonthlyPromotion(id: staffOfferID, price: 48, months: 12)
        var status = signedStatus(next: staffOfferID)
        status.nextPrice = 48
        status.nextCurrency = "CNY"
        XCTAssertTrue(status.confirms(offer, currency: "CNY"))
        status.nextPrice = 69
        XCTAssertFalse(status.confirms(offer, currency: "CNY"))
        status.nextPrice = 48
        status.nextCurrency = "USD"
        XCTAssertFalse(status.confirms(offer, currency: "CNY"))
        status = signedStatus(next: "other")
        status.nextPrice = 48
        XCTAssertFalse(status.confirms(offer, currency: "CNY"))
        status = signedStatus()
        status.nextPrice = 49
        XCTAssertTrue(status.canApply(offer, currency: "CNY"))
        status.nextPrice = 35
        XCTAssertFalse(status.canApply(offer, currency: "CNY"), "Do not replace a lower protected renewal price")
    }

    func testFormerSubscriberNeedsTheSignedDiscountOnTheCurrentPaidMonth() async throws {
        for charged in [48, 69] {
            let api = IAPAPIStub(), store = IAPStoreStub()
            staffCatalog(api, store)
            api.membershipActive = false
            store.liveChains = [.init(originalID: "chain", accountToken: IAPFixture.token,
                                      expirationDate: .distantPast, revokedOrUpgraded: false, productID: "monthly")]
            var transaction = store.transaction()
            transaction.originalID = "chain"
            store.outcome = .success(transaction)
            store.onFinish = {
                api.membershipActive = true
                api.currentPlanID = "1"
                api.membershipSources = [self.staffSource()]
                var status = self.signedStatus(current: self.staffOfferID, next: self.staffOfferID)
                status.currentPrice = Decimal(charged)
                status.currentCurrency = "CNY"
                status.nextPrice = 48
                store.status = status
            }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(api.employeeActions, [.redeem])
            XCTAssertEqual(store.signedOfferIDs, [staffOfferID])
            XCTAssertEqual(model.feedback?.kind, charged == 48 ? .success : .unconfirmed)
            model.configure(user: nil)
        }
    }

    func testCancellingSignedSheetLeavesOriginalRenewalInPlaceAndProvidesManagement() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store)
        api.currentPlanID = "1"
        api.membershipSources = [staffSource()]
        store.status = signedStatus(trial: true)
        store.outcome = .cancelled
        store.liveChains = [.init(originalID: "chain", accountToken: IAPFixture.token,
                                  expirationDate: .distantFuture, revokedOrUpgraded: false, productID: "monthly")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.signedOfferIDs, [staffOfferID])
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        XCTAssertEqual(model.feedback?.canManageApple, true)
        XCTAssertFalse(model.employeeRenews("monthly"))
        XCTAssertTrue(model.canApplyEmployeeRenewal("monthly"))
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testNewEmployeeWithoutTrialOrHistoryCannotFallThroughToAnOrdinaryPurchase() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store)
        api.membershipActive = false
        store.history = .init(complete: true, signedTransactions: [])
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        model.synchronizeHistoryAndBuy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testRecurringPromotionChecksAccountAndSignedRenewalRatherThanActivePlan() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        staffCatalog(api, store)
        api.currentPlanID = "1"
        api.membershipSources = [staffSource()]
        store.status = signedStatus()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.employee.apply")
        store.liveChains = [.init(originalID: "other", accountToken: IAPFixture.token,
                                  expirationDate: .distantFuture, revokedOrUpgraded: false, productID: "monthly")]
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(api.histories.isEmpty)
        model.dismissFeedback()
        store.liveChains = [.init(originalID: "chain", accountToken: IAPFixture.token,
                                  expirationDate: .distantFuture, revokedOrUpgraded: false, productID: "monthly")]
        store.status = signedStatus(next: "different-offer")
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        model.dismissFeedback()
        store.status = signedStatus()
        model.refresh(); try await idle(model)
        api.preflightResult = IAPFixture.preflight
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 0, "An unsigned context must never fall back to full price")
        model.dismissFeedback()
        staffCatalog(api, store)
        var original = store.transaction()
        original.originalID = "chain"
        store.outcome = .success(original)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.signedOfferIDs, [staffOfferID])
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        XCTAssertFalse(model.employeeRenews("monthly"))
        model.dismissFeedback()
        store.status = signedStatus(current: staffOfferID, next: staffOfferID)
        model.refresh(); try await idle(model)
        XCTAssertTrue(model.employeeRenews("monthly"))
        XCTAssertFalse(model.canPurchase("monthly"))
        store.status = signedStatus(current: staffOfferID)
        model.refresh(); try await idle(model)
        XCTAssertTrue(model.employeePriceEnding("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.employee.extend")
        XCTAssertTrue(model.canPurchase("monthly"))
        var source = staffSource()
        source.renewalProductId = "another"
        api.membershipSources = [source]
        model.refresh(); try await idle(model)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertTrue(model.employeeRenewalNeedsManagement("monthly"))
        model.configure(user: nil)
    }

    func testRenewalContractDecodesNewAndLegacyResponses() throws {
        let legacy = #"{"sourceId":"source","provider":"apple","planName":"Advance","state":"active","active":true,"planId":"2","autoRenew":true}"#
        let old = try JSONDecoder().decode(IAPEntitlements.Source.self, from: Data(legacy.utf8))
        XCTAssertNil(old.renewalProductId)
        XCTAssertNil(old.renewalDate)
        XCTAssertNil(old.originalTransactionId)
        let full = legacy.dropLast() + #", "renewalProductId":"monthly", "renewalDate":"2099-01-01T00:00:00Z", "originalTransactionId":"chain", "futureField":true}"#
        let source = try JSONDecoder().decode(IAPEntitlements.Source.self, from: Data(full.utf8))
        XCTAssertTrue(source.schedules(productID: "monthly", planID: "1", originalID: "chain"))
        XCTAssertFalse(source.schedules(productID: "monthly", planID: "1", originalID: "other-chain"))
        XCTAssertFalse(source.schedules(productID: "other-product", planID: "1"))
        XCTAssertFalse(source.schedules(productID: "monthly", planID: "2"), "Normal renewal is not a plan change")
        for replacements in [["\"apple\"": "\"web\""], ["\"active\":true": "\"active\":false"], ["\"autoRenew\":true": "\"autoRenew\":false"]] {
            var invalid = String(full)
            for (from, to) in replacements { invalid = invalid.replacingOccurrences(of: from, with: to) }
            let excluded = try JSONDecoder().decode(IAPEntitlements.Source.self, from: Data(invalid.utf8))
            XCTAssertFalse(excluded.schedules(productID: "monthly", planID: "1"))
        }
    }

    func testDowngradeCompletesWithoutWaitingForNextPeriodOrGrantingTargetPlan() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"
        let store = IAPStoreStub(); store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        api.membershipSources = [scheduledSource()]
        let reads = api.entitlementReads
        var transaction = store.transaction(); transaction.originalID = "chain"
        let completion = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        completion.resume(returning: .success(transaction))
        try await idle(model)
        XCTAssertEqual(api.entitlementReads, reads + 1, "Scheduled changes must not poll for immediate activation")
        XCTAssertEqual(model.feedback?.kind, .scheduledChange)
        XCTAssertEqual(model.entitlements?.membership.effectivePlanId, "2")
        XCTAssertFalse(model.isCurrentPlan("monthly"))
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.requesting")
        model.dismissFeedback()
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.change.next_renewal")
        XCTAssertFalse(model.canPurchase("monthly"))
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testVerifiedDowngradePendingOnlyRechecksAndSurvivesRelaunchUntilScheduled() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"
        api.additionalProducts = [try availabilityProduct(true, overrides: ["productId": "advanced", "planId": "2"]),
                                  try availabilityProduct(true, overrides: ["productId": "elite", "planId": "3"])]
        var current = scheduledSource()
        current.renewalProductId = "advanced"
        api.membershipSources = [current]
        let store = IAPStoreStub()
        store.storeProducts = [
            .init(id: "monthly", displayName: "Standard", subscriptionGroupID: "group", groupLevel: 3, price: 6, currency: "CNY"),
            .init(id: "advanced", displayName: "Advanced", subscriptionGroupID: "group", groupLevel: 2, price: 9, currency: "CNY"),
            .init(id: "elite", displayName: "Elite", subscriptionGroupID: "group", groupLevel: 1, price: 12, currency: "CNY"),
        ]
        var transaction = store.transaction()
        transaction.originalID = "chain"
        store.outcome = .success(transaction)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0, entitlementRetryLimit: 0)
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        model.buy("monthly")
        try await eventually({ !model.busy && !model.purchaseInProgress }, timeout: 10)
        XCTAssertTrue(model.isDowngradeAwaitingSchedule("monthly"))
        XCTAssertNil(model.feedback)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.change.check_schedule")
        XCTAssertTrue(model.downgradeScheduleNeedsRecheck)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertTrue(model.canPurchase("elite"))
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)

        let reopened = try AppleIAPRecoveryStore(url: url)
        let relaunched = AppleIAPCoordinator(api: api, store: store, recovery: reopened, readInterval: 0, entitlementRetryLimit: 0)
        relaunched.configure(user: other)
        relaunched.setCheckoutVisible(true)
        try await idle(relaunched)
        XCTAssertFalse(relaunched.isDowngradeAwaitingSchedule("monthly"))
        relaunched.configure(user: user)
        try await idle(relaunched)
        XCTAssertTrue(relaunched.isDowngradeAwaitingSchedule("monthly"))
        api.membershipSources = [scheduledSource()]
        relaunched.recheckMembershipStatus()
        try await eventually { !relaunched.checkingMembershipStatus && relaunched.scheduledSource(for: "monthly") != nil }
        XCTAssertEqual(relaunched.entitlements?.membership.effectivePlanId, "2")
        XCTAssertFalse(relaunched.isDowngradeAwaitingSchedule("monthly"))
        XCTAssertTrue(reopened.state.entitlementRefreshes.isEmpty)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.purchases, 1)
        relaunched.configure(user: nil)
    }

    func testScheduledChangeRefreshRestorationAndNextRenewalActivation() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"; api.membershipSources = [scheduledSource()]
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.change.next_renewal")
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertNotNil(model.scheduledSource(for: "monthly"))
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.dismissFeedback()
        api.currentPlanID = "1"
        api.membershipSources = [.init(sourceId: "apple-source", provider: "apple", planName: "Standard", state: "active", active: true,
                                      entitlementExpiresAt: nil, autoRenew: true, planId: "1", renewalProductId: "monthly", originalTransactionId: "chain")]
        model.refresh(); try await idle(model)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertNil(model.scheduledSource(for: "monthly"))
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        model.configure(user: nil)
    }

    func testRenewingSourceDuringInactiveSummaryChecksStatusWithoutBuying() async throws {
        let api = IAPAPIStub()
        var source = scheduledSource()
        source.currentPeriodStart = IAPFixture.dateString(Date())
        api.membershipActive = false
        api.membershipSources = [source]
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        model.setCheckoutVisible(true)
        try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.change.check_renewal")
        XCTAssertFalse(model.isCurrentPlan("monthly"))
        XCTAssertFalse(model.canPurchase("monthly"))
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        api.membershipActive = true
        api.currentPlanID = "1"
        model.recheckMembershipStatus()
        try await eventually { model.isCurrentPlan("monthly") && !model.checkingMembershipStatus }
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        XCTAssertNil(model.renewalCheck)
        api.membershipActive = false
        api.currentPlanID = nil
        model.refresh()
        try await idle(model)
        XCTAssertNotNil(model.renewalCheck)
        api.membershipSources = []
        model.configure(user: other)
        try await idle(model)
        XCTAssertNil(model.renewalCheck)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.configure(user: nil)
    }

    func testRenewalCheckEndsAtFixedBoundaryAndIgnoresOldOrAmbiguousSources() {
        let now = Date(timeIntervalSince1970: 1800000000)
        var source = scheduledSource()
        source.currentPeriodEnd = IAPFixture.dateString(now)
        func membership(_ sources: [IAPEntitlements.Source]) -> IAPEntitlements.Membership {
            .init(active: false, effectivePlanName: nil, credits: .init(remaining: "0"), sources: sources)
        }
        let initial = membership([source]).renewalCheck(at: now)
        XCTAssertEqual(initial?.productID, "monthly")
        XCTAssertEqual(initial, membership([source]).renewalCheck(at: now.addingTimeInterval(40)))
        XCTAssertNil(membership([source]).renewalCheck(at: now.addingTimeInterval(46)))
        XCTAssertNil(membership([source, source]).renewalCheck(at: now))
        source.originalTransactionId = nil
        XCTAssertNil(membership([source]).renewalCheck(at: now))
        for state in ["revoked", "expired", "billing_retry", "active"] {
            let inactive = IAPEntitlements.Source(sourceId: "apple", provider: "apple", planName: "Standard",
                state: state, active: true, entitlementExpiresAt: nil, autoRenew: state != "active",
                planId: "1", renewalProductId: "monthly", originalTransactionId: "chain",
                currentPeriodStart: IAPFixture.dateString(now))
            XCTAssertNil(membership([inactive]).renewalCheck(at: now))
        }
    }

    func testCancelledRenewalDoesNotBlockNewPlanAndAmbiguousChainsAreNotScheduled() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"
        let source = scheduledSource()
        api.membershipSources = [source, source]
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertNil(model.scheduledSource(for: "monthly"))
        XCTAssertTrue(model.canPurchase("monthly"))
        api.membershipSources = [.init(sourceId: "apple-source", provider: "apple", planName: "Advance", state: "active", active: true,
                                      entitlementExpiresAt: nil, autoRenew: false, planId: "2", renewalProductId: "monthly")]
        model.refresh(); try await idle(model)
        XCTAssertNil(model.scheduledSource(for: "monthly"))
        XCTAssertTrue(model.canPurchase("monthly"))
        model.configure(user: nil)
    }

    func testUpgradeRequiresActiveAppleSourceFromPurchasedChain() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        var transaction = store.transaction(); transaction.originalID = "chain"
        store.outcome = .success(transaction)
        api.membershipSources = [.init(sourceId: "apple-source", provider: "apple", planName: "Pro", state: "active", active: true,
                                      entitlementExpiresAt: nil, autoRenew: true, planId: "1", originalTransactionId: "chain")]
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(store.finishes, 1)
        model.dismissFeedback()
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        model.configure(user: nil)
    }

    func testFreeWeekSeparatesFirstPaidCreditsFromRecurringCredits() throws {
        let store = IAPStoreProduct(id: "standard", displayName: "Standard", subscriptionGroupID: "group",
                                    freeWeek: true, price: 69, currency: "CNY")
        var offer = IAPOffer(store: store, credits: "7700", mainCredits: "7000", bonusCredits: "700",
                             entitlementLevel: 1, purchasable: true, purchaseCredits: "8400.000000")
        let regular = IAPDisplay.credits("7700")
        XCTAssertEqual(offer.trialRenewalCredits, L10n.text("trial.credits.first_paid", IAPDisplay.credits("8400"), regular))
        offer.store.price = 48
        offer.employeeRegularProduct = store
        XCTAssertEqual(offer.trialRenewalCredits, L10n.text("trial.credits.first_paid", IAPDisplay.credits("8400"), regular))
        for first in ["7700.000000", "bad", nil] {
            offer.purchaseCredits = first
            XCTAssertEqual(offer.trialRenewalCredits, L10n.text("trial.credits.recurring", regular))
        }
    }

    func testUpgradePreviewDecodesServerTimeAndSeparatesEstimateFromSettlement() throws {
        let json = #"{"transactionId":"11","productId":"standard","targets":["advance"],"adjustmentCredits":"0","estimatedAtMs":1798010034000,"differenceMilliunits":"48330","currency":"CNY"}"#
        let upgrade = try JSONDecoder().decode(IAPEntitlements.Upgrade.self, from: Data(json.utf8))
        let store = IAPStoreProduct(id: "advance", displayName: "Advance", subscriptionGroupID: "group",
                                    price: 99, currency: "CNY")
        let offer = IAPOffer(store: store, credits: "11000", mainCredits: "10000", bonusCredits: "1000",
                             entitlementLevel: 2, purchasable: true, purchaseCredits: "12000")
        XCTAssertEqual(upgrade.estimatedAtMs, 1798010034000)
        XCTAssertEqual(upgrade.estimate(for: offer)?.adjustment, 5858)
        XCTAssertEqual(upgrade.estimate(for: offer)?.available, 17858)
        XCTAssertNil(upgrade.settledMessage)
    }

    func testUpgradePreviewUsesActualFirstPeriodTotalAndDisplaysSettledGrant() throws {
        var item = IAPFixture.productJSON
        item["mainCreditsPerPeriod"] = "20000"
        item["bonusCreditsPerPeriod"] = "2000"
        item["creditsPerPeriod"] = "22000"
        item["purchaseCredits"] = "24000.000000"
        let product = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: item))
        let store = IAPStoreProduct(id: "monthly", displayName: "Pro",
                                    subscriptionGroupID: "group", price: 199, currency: "CNY")
        let catalog = IAPCatalog(environment: "sandbox", products: [product])
        var offer = try XCTUnwrap(IAPOffer.intersect(catalog, [store]).first)
        func preview(_ delta: String, currency: String = "CNY") -> IAPEntitlements.Upgrade.Preview? {
            IAPEntitlements.Upgrade(transactionId: "11", productId: "advance", adjustmentCredits: "0",
                                    targets: ["monthly"], differenceMilliunits: delta, currency: currency).estimate(for: offer)
        }
        for (delta, adjustment, available) in [
            ("49500", 5970, 29970), ("22500", 2714, 26714), ("0", 0, 24000),
            ("-4500", -543, 23457), ("-22500", -2714, 21286), ("-49500", -5970, 18030),
            ("-95700.000000000000", -11542, 12458), ("9", 1, 24001), ("-200000", -24000, 0)
        ] {
            let quote = try XCTUnwrap(preview(delta))
            XCTAssertEqual(quote.planCredits, 24000)
            XCTAssertEqual(quote.adjustment, Decimal(adjustment))
            XCTAssertEqual(quote.available, Decimal(available))
            // The standalone test runner has no app localization bundle. Check the
            // selected localized template as well as the numeric values above.
            let total = IAPDisplay.credits(String(available))
            let amount = IAPDisplay.credits(String(abs(adjustment)))
            if adjustment < 0 {
                XCTAssertEqual(quote.summary, L10n.text("iap.upgrade.preview_freeze", amount, total))
            } else if adjustment > 0 {
                XCTAssertEqual(quote.summary, L10n.text("iap.upgrade.preview_bonus", amount, total))
            } else {
                XCTAssertEqual(quote.summary, L10n.text("iap.upgrade.even", total))
            }
        }
        XCTAssertNil(preview("10", currency: "USD"))
        XCTAssertNil(preview("invalid"))
        let ordinary = offer
        offer.employeeOffer = .init(id: "employee", price: Decimal(1393) / 10, months: 12)
        XCTAssertEqual(preview("-13930")?.available, Decimal(21600))
        XCTAssertFalse(ordinary.matchesCheckout(offer))
        offer = ordinary
        offer.purchaseCredits = nil
        XCTAssertNil(preview("49500"))
        XCTAssertFalse(ordinary.matchesCheckout(offer))
        let json = #"{"transactionId":"12","productId":"monthly","targets":[],"adjustmentCredits":"-11542.000000","settledTotalCredits":"12458.000000"}"#
        let upgrade = try JSONDecoder().decode(IAPEntitlements.Upgrade.self, from: Data(json.utf8))
        XCTAssertEqual(upgrade.settledMessage, L10n.text("iap.upgrade.freeze", IAPDisplay.credits("11542"), IAPDisplay.credits("12458")))
    }

    func testUpgradeRefreshStopsBeforeAppleWhenAnotherDeviceSpentCredits() async throws {
        let api = IAPAPIStub()
        api.currentPlanID = "2"
        api.catalogProduct.purchaseCredits = "24000"
        api.additionalProducts = [.init(productId: "advance", productType: "auto_renewable_subscription", displayName: "Advance",
                                        subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "11000", planId: "2",
                                        mainCreditsPerPeriod: "10000", bonusCreditsPerPeriod: "1000", entitlementLevel: 1,
                                        purchasable: true, unavailableReason: nil)]
        func source(_ delta: String) -> IAPEntitlements.Source {
            .init(sourceId: "apple", provider: "apple", planName: "Advance", state: "active", active: true,
                  entitlementExpiresAt: nil, autoRenew: true, planId: "2", originalTransactionId: "chain",
                  upgrade: .init(transactionId: "tx", productId: "advance", adjustmentCredits: "0",
                                 targets: ["monthly"], differenceMilliunits: delta, currency: "CNY"))
        }
        api.membershipSources = [source("22500")]
        let store = IAPStoreStub()
        store.storeProducts = [
            .init(id: "advance", displayName: "Advance", subscriptionGroupID: "group", groupLevel: 3, price: 99, currency: "CNY"),
            .init(id: "monthly", displayName: "Pro", subscriptionGroupID: "group", groupLevel: 2,
                  price: 199, currency: "CNY")]
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.upgradePreview(for: "monthly")?.available, 26714)
        api.membershipSources = [source("-49500")]
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertTrue(api.keys.isEmpty)
        XCTAssertEqual(model.message, L10n.text("iap.upgrade.updated"))
        XCTAssertEqual(model.upgradePreview(for: "monthly")?.available, 18030)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testChangeHintsUseAppleLevelsAndAnotherPlanCanReplaceScheduledChange() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"; api.membershipSources = [scheduledSource()]
        api.additionalProducts = [
            .init(productId: "advance", productType: "auto_renewable_subscription", displayName: "Advance", subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "100", planId: "2", mainCreditsPerPeriod: "100", bonusCreditsPerPeriod: "0", entitlementLevel: 99, purchasable: true, unavailableReason: nil),
            .init(productId: "higher", productType: "auto_renewable_subscription", displayName: "Higher", subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "100", planId: "3", mainCreditsPerPeriod: "100", bonusCreditsPerPeriod: "0", entitlementLevel: 1, purchasable: true, unavailableReason: nil)]
        let store = IAPStoreStub()
        store.storeProducts = [
            .init(id: "monthly", displayName: "Standard", subscriptionGroupID: "group", groupLevel: 4, price: 99, currency: "CNY"),
            .init(id: "advance", displayName: "Advance", subscriptionGroupID: "group", groupLevel: 3, price: 49, currency: "CNY"),
            .init(id: "higher", displayName: "Higher", subscriptionGroupID: "group", groupLevel: 2, price: 1, currency: "CNY")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertTrue(model.canPurchase("higher"), "A scheduled downgrade must not lock the entire subscription group")
        XCTAssertEqual(model.checkoutTitleKey(for: "higher"), "iap.change.action")
        XCTAssertEqual(model.checkoutExplanation(for: "higher"), L10n.text("iap.change.upgrade_hint"))
        XCTAssertEqual(model.checkoutExplanation(for: "advance"), model.checkoutExplanation(for: "monthly"))
        api.membershipSources = [.init(sourceId: "apple-source", provider: "apple", planName: "Advance", state: "active", active: true,
                                      entitlementExpiresAt: nil, autoRenew: true, planId: "2", renewalProductId: "advance")]
        model.refresh(); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutExplanation(for: "monthly"), L10n.text("iap.change.downgrade_hint", "Advance"))
        store.storeProducts = store.storeProducts.map { .init(id: $0.id, displayName: $0.displayName, subscriptionGroupID: $0.subscriptionGroupID, price: $0.price, currency: $0.currency) }
        model.refresh(); try await idle(model)
        XCTAssertEqual(model.checkoutExplanation(for: "monthly"), L10n.text("iap.change.generic_hint"))
        model.configure(user: nil)
    }

    func testAnotherSubscriptionChainDoesNotConfirmRequestedChange() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "2"
        let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        api.membershipSources = [scheduledSource()]
        var transaction = store.transaction(); transaction.originalID = "other-chain"
        let completion = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        completion.resume(returning: .success(transaction))
        for _ in 0..<800 {
            if !model.busy { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(model.busy)
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        XCTAssertEqual(store.finishes, 1, "Server-completed transaction still finishes independently of plan display")
        model.configure(user: nil)
    }

    func testFirstLoadHasStableActionAndCannotPurchaseUntilReady() async throws {
        let api = IAPAPIStub(); api.holdCatalog = true
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        XCTAssertTrue(model.refreshing)
        XCTAssertFalse(model.busy)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "purchase.action.subscribe")
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 0)
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let response = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        api.holdCatalog = false
        response.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        XCTAssertTrue(model.checkoutReady)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.configure(user: nil)
    }

    func testCancelDuringPassiveRefreshImmediatelyReleasesPurchaseUI() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true
        model.refresh()
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(model.canPurchase("monthly"), "valid cached checkout remains usable during a passive refresh")
        model.buy("monthly")
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.preflight.checking")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let purchase = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        purchase.resume(returning: .cancelled)
        for _ in 0..<100 {
            if !model.busy { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(model.busy)
        XCTAssertTrue(model.refreshing)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "purchase.action.subscribe")
        XCTAssertNil(model.message)
        XCTAssertNil(model.feedback)
        let response = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        api.holdCatalog = false
        response.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        model.configure(user: nil)
    }

    func testPassiveNetworkFailurePreservesUsableCatalogWithoutToast() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.catalogError = URLError(.notConnectedToInternet)
        api.entitlementError = URLError(.notConnectedToInternet)
        model.setActive(false); model.setActive(true); try await idle(model)
        XCTAssertTrue(model.checkoutReady)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.offers.count, 1)
        XCTAssertNotNil(model.entitlements)
        XCTAssertNil(model.message)
        model.configure(user: nil)
    }

    func testInitialFailureCanRecoverWithoutAnotherPayment() async throws {
        let api = IAPAPIStub(); api.catalogError = URLError(.timedOut)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertFalse(model.refreshing)
        api.catalogError = nil
        model.refresh(userInitiated: true); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testFreshDeviceUsesServerMembershipAndCanResubscribeAfterExpiryWithoutRestore() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "1"
        let store = IAPStoreStub()
        var existing = store.transaction(id: "from-device-A")
        existing.originalID = "original-chain"
        existing.needsFinish = false
        store.recoveryTransactions = [existing]
        store.history = .init(complete: true, signedTransactions: ["signed-chain"])
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        XCTAssertFalse(model.canPurchase("monthly"))
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 0)
        api.membershipActive = false
        model.refresh(); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "purchase.action.subscribe")
        store.onFinish = { api.membershipActive = true }
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(api.histories, [store.history])
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testFreshDeviceWithEmptyAppleHistoryStillShowsExistingServerMembership() async throws {
        let api = IAPAPIStub(); api.currentPlanID = "1"
        let store = IAPStoreStub()
        store.history = .init(complete: true, signedTransactions: [])
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        try await idle(model)

        XCTAssertTrue(model.entitlements?.membership.active == true)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        XCTAssertFalse(model.canPurchase("monthly"))
        model.buy("monthly")
        try await idle(model)

        XCTAssertTrue(recovery.state.intents.isEmpty)
        XCTAssertTrue(api.histories.isEmpty)
        XCTAssertNil(model.purchaseHistorySyncProductID)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.purchases, 0)
    }

    func testFreshDeviceCanResubscribeAfterSyncRevealsItsExpiredAppleHistory() async throws {
        let api = IAPAPIStub(); api.membershipActive = false
        let store = IAPStoreStub()
        store.history = .init(complete: true, signedTransactions: [])
        store.onRestore = {
            store.historyGeneration += 1
            store.history = .init(complete: true, signedTransactions: ["owned-expired-signed-chain"])
        }
        defer { store.onRestore = nil }
        store.onFinish = { api.membershipActive = true }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        try await idle(model)
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(model.purchaseHistorySyncProductID, "monthly")
        XCTAssertEqual(store.purchases, 0)

        model.synchronizeHistoryAndBuy("monthly")
        try await idle(model)

        XCTAssertEqual(api.histories, [store.history])
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .success)
    }

    func testConfirmationSpinnerIsBoundedWithoutDiscardingPayment() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3600, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0, confirmationUIWindow: 0.08)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.syncing")
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(model.checkoutStage, .deferred)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.syncing")
        XCTAssertEqual(model.checkoutNoticeKey, "iap.purchase.sync_notice")
        XCTAssertFalse(model.checkoutStage.showsProgress)
        XCTAssertFalse(model.busy, "restore must remain accessible while awaiting confirmation")
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertNotNil(recovery.state.confirmations["1"])
        XCTAssertNotNil(recovery.state.pending["1"])
        XCTAssertEqual(store.finishes, 0)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
        XCTAssertFalse(model.syncingPurchasedSubscription)
        XCTAssertNil(model.checkoutNoticeKey)
    }

    func testCancellingRestoreIsSilentAndReleasesControls() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        store.restoreError = CancellationError()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restore()
        XCTAssertTrue(model.restoreInProgress)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "purchase.action.subscribe")
        try await idle(model)
        XCTAssertFalse(model.restoreInProgress)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertNil(model.feedback)
        XCTAssertNil(model.message)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testRefreshAfterCancellationIsSilentAndCoalesced() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let purchase = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        model.refresh(); model.refresh(); model.refresh()
        api.holdCatalog = true
        purchase.resume(returning: .cancelled)
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertFalse(model.busy)
        XCTAssertTrue(model.refreshing)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "purchase.action.subscribe")
        XCTAssertEqual(api.catalogReads, 2)
        let response = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        api.holdCatalog = false
        response.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        XCTAssertEqual(api.catalogReads, 2)
        model.configure(user: nil)
    }

    func testExpiredTrialRequiresFreshActiveRenewalOnSameChain() async throws {
        for scenario in ["renewed", "otherChain", "stalePeriod", "revoked"] {
            let api = IAPAPIStub()
            let store = IAPStoreStub()
            api.catalogProduct.introTrialEligible = true
            api.catalogProduct.introTrialDays = 7
            api.catalogProduct.introTrialCredits = "1000"
            api.catalogProduct.introTrialEntry = true
            api.membershipActive = false
            api.preflightResult = .init(eligibility: IAPFixture.preflight.eligibility,
                purchaseContext: .init(contextId: "context", appAccountToken: IAPFixture.token, productId: "monthly",
                                       environment: "sandbox", expiresAt: "2099-01-01T00:00:00Z", introTrialEligible: true))
            api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "completed",
                                   finishAllowed: true, fulfillment: scenario == "revoked" ? "revoked" : "expired",
                                   retryAfterSeconds: nil, supportReference: nil)
            store.storeProducts[0].freeWeek = true
            let boundary = Date().addingTimeInterval(-60)
            store.transactionDate = boundary.addingTimeInterval(-180)
            var transaction = store.transaction()
            transaction.originalID = "chain"
            transaction.expirationDate = boundary
            transaction.isFreeTrial = true
            store.outcome = .success(transaction)
            store.onFinish = {
                api.membershipActive = true
                api.membershipSources = [.init(sourceId: "apple", provider: "apple", planName: "Standard",
                    state: "active", active: true, entitlementExpiresAt: IAPFixture.dateString(boundary.addingTimeInterval(300)),
                    autoRenew: false, planId: "1", currentProductId: "monthly",
                    originalTransactionId: scenario == "otherChain" ? "other" : "chain",
                    currentPeriodStart: IAPFixture.dateString(scenario == "stalePeriod" ? boundary.addingTimeInterval(-180) : boundary))]
            }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly", trial: true); try await idle(model)
            XCTAssertEqual(store.finishes, 1, scenario)
            XCTAssertEqual(model.feedback?.kind == .success, scenario == "renewed", scenario)
            XCTAssertNil(model.feedback?.trialProductID, scenario)
            XCTAssertFalse(model.hasUnresolvedPurchase, scenario)
            model.configure(user: nil)
        }
    }

    func testTrialSuccessUsesVerifiedPeriodAfterOfferDisappears() async throws {
        for (environment, free) in [("sandbox", true), ("production", true), ("sandbox", false)] {
            let api = IAPAPIStub()
            let store = IAPStoreStub()
            api.catalogEnvironment = environment
            api.entitlementEnvironment = environment
            api.catalogProduct.introTrialEligible = true
            api.catalogProduct.introTrialDays = 7
            api.catalogProduct.introTrialCredits = "1000"
            api.catalogProduct.introTrialEntry = true
            api.membershipActive = false
            api.preflightResult = .init(eligibility: IAPFixture.preflight.eligibility,
                purchaseContext: .init(contextId: "context", appAccountToken: IAPFixture.token, productId: "monthly",
                                       environment: environment, expiresAt: "2099-01-01T00:00:00Z", introTrialEligible: true))
            api.syncResult = .init(syncId: "sync", environment: environment, transactionId: "1", status: "completed",
                                   finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
            store.storeProducts[0].freeWeek = true
            let sandbox = environment == "sandbox"
            let end = Date().addingTimeInterval(sandbox ? 180 : 7 * 86400)
            let raw = IAPFixture.dateString(end)
            var transaction = store.transaction()
            transaction.originalID = "current"
            transaction.expirationDate = end
            transaction.isFreeTrial = free
            store.outcome = .success(transaction)
            store.onFinish = { [weak store] in
                store?.storeProducts[0].freeWeek = false
                api.membershipActive = true
                api.membershipSources = ["other", "current"].map { chain in
                    .init(sourceId: chain, provider: "apple", planName: chain, state: "active", active: true,
                          entitlementExpiresAt: chain == "current" ? raw : "2099-01-01T00:00:00Z", autoRenew: true,
                          planId: "1", currentProductId: "monthly", originalTransactionId: chain)
                }
            }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user)
            try await idle(model)
            XCTAssertFalse(model.trialCheckoutComplete)
            XCTAssertEqual(model.trialOffer?.id, "monthly")
            model.buy("monthly", trial: true)
            try await idle(model)
            XCTAssertNil(model.trialOffer)
            XCTAssertTrue(model.trialCheckoutComplete)
            let feedback = try XCTUnwrap(model.feedback)
            XCTAssertEqual(feedback.kind, .success)
            XCTAssertEqual(feedback.trialProductID, free ? "monthly" : nil)
            let date = try XCTUnwrap(IAPDisplay.date(raw, includeSeconds: sandbox))
            let key = free ? (sandbox ? "trial.success.sandbox_until" : "trial.success.until") : "iap.membership.sandbox_until"
            let plan = free ? "current · " + L10n.text("trial.hero.credits") : "current"
            XCTAssertEqual(feedback.message, plan + "\n" + L10n.text(key, date))
            model.dismissFeedback()
            XCTAssertTrue(model.trialCheckoutComplete)
            model.configure(user: nil)
        }
    }

    func testSuccessAlertPrecedesSubscribedLabelEvenDuringRefresh() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.requesting")
        XCTAssertTrue(model.checkoutStage.showsProgress)
        XCTAssertFalse(model.canPurchase("monthly"))
        model.refresh(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.requesting")
        model.dismissFeedback()
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        XCTAssertFalse(model.checkoutStage.showsProgress)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testInteractiveConfirmationUsesServerIntervalThenReturnsToBackoff() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        var delays: [Int] = []
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(),
            pollDelay: { delays.append($0); return 0.04 }, readInterval: 0, confirmationUIWindow: 0.2)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        for _ in 0..<100 {
            if delays.count >= 3 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(Array(delays.prefix(3)), [3, 3, 3])
        try await Task.sleep(nanoseconds: 250_000_000)
        XCTAssertEqual(model.checkoutStage, .deferred)
        XCTAssertTrue(delays.contains(where: { $0 > 3 }), "long waits must return to bounded historical backoff")
        XCTAssertNil(model.feedback)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testSuccessAcknowledgementDoesNotWaitForCatalogRefresh() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.holdCatalog = true
        model.buy("monthly")
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let response = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertTrue(model.busy)
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.requesting")
        model.dismissFeedback()
        XCTAssertEqual(model.checkoutTitleKey(for: "monthly"), "iap.purchase.subscribed")
        XCTAssertFalse(model.checkoutStage.showsProgress)
        api.holdCatalog = false
        response.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testInteractiveConfirmationNeverShortensServerRetryAfter() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 60, supportReference: nil)
        var delays: [Int] = []
        let pollScheduled = expectation(description: "Background confirmation poll receives server delay")
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(),
            pollDelay: { delays.append($0); pollScheduled.fulfill(); return 100 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        // Foreground purchase idle does not imply the separately scheduled poll Task ran.
        await fulfillment(of: [pollScheduled], timeout: 2)
        XCTAssertEqual(delays, [60])
        XCTAssertEqual(api.resultReads, 0)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testOnlyIntersectionOfMonthlyProductsAndMatchingGroupsIsDisplayed() {
        let catalog = IAPCatalog(environment: "sandbox", products: [IAPFixture.product, IAPFixture.product])
        XCTAssertEqual(IAPOffer.intersect(catalog, [IAPFixture.storeProduct]).count, 1)
        XCTAssertTrue(IAPOffer.intersect(catalog, []).isEmpty)
        let wrongGroup = IAPStoreProduct(id: "monthly", displayName: "x", subscriptionGroupID: "other", price: 1, currency: "CNY")
        XCTAssertTrue(IAPOffer.intersect(catalog, [wrongGroup]).isEmpty)
    }
    func testCnyDisplayUsesYuanAndFen() {
        XCTAssertEqual(IAPDisplay.cny(69), "¥69")
        XCTAssertEqual(IAPDisplay.cny(0.01), "¥0.01")
        XCTAssertEqual(IAPDisplay.cny(3.49), "¥3.49")
    }

    func testOnlyCnyQuotesEnableSubscriptionsAndTrialsInBothEnvironments() throws {
        var fields = IAPFixture.productJSON
        fields["referenceMonthlyPriceCny"] = "69.00"
        fields["introTrialEligible"] = true
        fields["introTrialDays"] = 7
        fields["introTrialCredits"] = "1000"
        fields["introTrialEntry"] = true
        let product = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
        for environment in ["sandbox", "production"] {
            let catalog = IAPCatalog(environment: environment, products: [product])
            var quote = IAPFixture.storeProduct
            quote.freeWeek = true
            quote.price = Decimal(string: "6.99")!
            for currency in ["USD", "JPY", "EUR", ""] {
                quote.currency = currency
                let offer = try XCTUnwrap(IAPOffer.intersect(catalog, [quote]).first)
                XCTAssertFalse(offer.purchasable)
                XCTAssertFalse(offer.offersStandardTrial)
                XCTAssertEqual(offer.unavailableReason, "cny_price_unavailable")
                XCTAssertEqual(offer.displayPrice, "¥69")
                XCTAssertEqual(offer.store, quote)
            }
            quote.currency = "CNY"
            quote.price = Decimal(string: "69.99")!
            let live = try XCTUnwrap(IAPOffer.intersect(catalog, [quote]).first)
            XCTAssertTrue(live.purchasable)
            XCTAssertTrue(live.offersStandardTrial)
            XCTAssertEqual(live.displayPrice, "¥69.99")
        }
    }

    func testMissingOrMalformedReferenceCannotRelabelAForeignPrice() throws {
        var quote = IAPFixture.storeProduct
        quote.currency = "USD"
        for raw in [nil, "0", "-69", "USD 6.99", "not a price"] as [String?] {
            var fields = IAPFixture.productJSON
            fields["referenceMonthlyPriceCny"] = raw
            let product = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
            let catalog = IAPCatalog(environment: "sandbox", products: [product])
            let offer = try XCTUnwrap(IAPOffer.intersect(catalog, [quote]).first)
            XCTAssertEqual(offer.displayPrice, "—")
            XCTAssertFalse(offer.purchasable)
        }
    }

    func testCurrencyChangeBeforeOrdinaryCheckoutStopsBeforePreflightAndRefreshes() async throws {
        let api = IAPAPIStub(), store = IAPStoreStub()
        api.membershipActive = false
        api.catalogProduct.referenceMonthlyPriceCny = 69
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        store.storeProducts[0].currency = "USD"
        model.buy("monthly")
        try await idle(model)
        XCTAssertTrue(api.keys.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertEqual(model.offers.first?.displayPrice, "¥69")
        store.storeProducts[0].currency = "CNY"
        store.storeProducts[0].price = 68
        model.storefrontChanged()
        XCTAssertFalse(model.canPurchase("monthly"))
        try await idle(model)
        XCTAssertEqual(model.offers.first?.displayPrice, "¥68")
        XCTAssertTrue(model.canPurchase("monthly"))
    }
    func testFourRealProductsUseServerCreditsAndPresentationOrderWithZeroLevels() throws {
        let ids = ["excellent", "professional", "advance", "standard"].map { "lobsterai.ios.\($0).monthly" }
        let products = try ids.enumerated().map { index, id -> IAPProduct in
            let data = try JSONSerialization.data(withJSONObject: [
                "productId": id, "productType": "auto_renewable_subscription", "displayName": "Server name",
                "subscriptionGroupId": "22456585", "period": "P1M", "planId": String(index + 1),
                "creditsPerPeriod": "5500.000000", "mainCreditsPerPeriod": "5000.000000",
                "bonusCreditsPerPeriod": "500.000000", "entitlementLevel": 0, "purchasable": true,
                "presentation": IAPFixture.presentation(order: 3 - index)
            ])
            return try JSONDecoder().decode(IAPProduct.self, from: data)
        }
        let store = ids.map { IAPStoreProduct(id: $0, displayName: "Apple name", subscriptionGroupID: "22456585", price: 9.99, currency: "CNY") }
        let catalog = IAPCatalog(environment: "sandbox", products: products)
        let offers = IAPOffer.intersect(catalog, store)
        XCTAssertEqual(offers.map(\.id), Array(ids.reversed()))
        XCTAssertEqual(offers.count, 4)
        XCTAssertEqual(offers.first?.store.displayName, "Apple name")
        XCTAssertEqual(offers.first?.store.displayPrice, "¥9.99")
        XCTAssertEqual(offers.first?.mainCredits, "5000.000000")
        XCTAssertEqual(offers.first?.bonusCredits, "500.000000")
        XCTAssertEqual(IAPDisplay.credits("5500.000000", locale: Locale(identifier: "en_US")), "5,500")
        XCTAssertEqual(IAPOffer.intersect(catalog, Array(store.prefix(2))).count, 2)
    }

    func testServerPresentationPreservesUnknownBenefitsAndStableOrder() throws {
        let products = try [("z", 2), ("b", 1), ("a", 1)].map { id, order -> IAPProduct in
            var fields = IAPFixture.productJSON
            fields["productId"] = id
            fields["presentation"] = IAPFixture.presentation(order: order)
            return try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        let store = products.map { IAPStoreProduct(id: $0.productId, displayName: "Apple title", subscriptionGroupID: "group", price: 3.49, currency: "CNY") }
        let offers = IAPOffer.intersect(.init(environment: "sandbox", products: products), store)
        XCTAssertEqual(offers.map(\.id), ["b", "a", "z"])
        XCTAssertEqual(offers.first?.title, "Server localized title")
        XCTAssertEqual(offers.first?.store.displayPrice, "¥3.49")
        let presentation = try XCTUnwrap(offers.first?.presentation)
        XCTAssertTrue(presentation.recommended)
        XCTAssertEqual(presentation.credits.mainText, "Server credit text")
        XCTAssertEqual(presentation.benefits.map(\.code), ["future_benefit", "voice_input"])
        XCTAssertEqual(presentation.benefits.first?.text, "New server benefit")
        XCTAssertEqual(presentation.benefits.first?.tooltip, "Concurrent resources; closing releases a slot")
        XCTAssertEqual(presentation.benefits.last?.text, "12 minutes per day")
    }

    func testMissingNullMalformedAndUnknownPresentationDoNotGrantOrBlockPurchase() throws {
        for raw in [nil, NSNull(), ["title": 42], IAPFixture.presentation(order: 0, version: 99)] as [Any?] {
            for allowed in [true, false] {
                var fields = IAPFixture.productJSON
                fields["presentation"] = raw
                fields["purchasable"] = allowed
                let product = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
                let offer = try XCTUnwrap(IAPOffer.intersect(.init(environment: "sandbox", products: [product]), [IAPFixture.storeProduct]).first)
                XCTAssertNil(offer.presentation)
                XCTAssertEqual(offer.title, IAPFixture.storeProduct.displayName)
                XCTAssertEqual(offer.purchasable, allowed)
            }
        }
        XCTAssertTrue(IAPOffer.intersect(.init(environment: "sandbox", products: []), [IAPFixture.storeProduct]).isEmpty)
    }

    func testPresentationBoundaryRefreshesCatalogWhenCheckoutRemainsVisible() async throws {
        let boundaryMs = Int64((Date().timeIntervalSince1970 + 0.15) * 1000.0)
        var initialPresentation = IAPFixture.presentation(order: 1)
        initialPresentation["bonusBadgeText"] = "新年首月加赠25%"
        initialPresentation["nextChangeAtEpochMs"] = boundaryMs
        var nextPresentation = IAPFixture.presentation(order: 1)
        nextPresentation["bonusBadgeText"] = "加赠10%"
        nextPresentation["nextChangeAtEpochMs"] = NSNull()

        let api = IAPAPIStub()
        api.catalogProduct = try availabilityProduct(true, overrides: ["presentation": initialPresentation])
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.offers.first?.presentation?.bonusBadgeText, "新年首月加赠25%")
        XCTAssertEqual(model.offers.first?.presentation?.nextChangeAtEpochMs, boundaryMs)

        api.catalogProduct = try availabilityProduct(true, overrides: ["presentation": nextPresentation])
        model.setCheckoutVisible(true)
        try await Task.sleep(nanoseconds: 450_000_000)
        try await idle(model)

        XCTAssertEqual(model.offers.first?.presentation?.bonusBadgeText, "加赠10%")
        XCTAssertNil(model.offers.first?.presentation?.nextChangeAtEpochMs)
        model.setCheckoutVisible(false)
        model.configure(user: nil)
    }

    func testPresentationFormatsCompactValidityAndCheckInMatchingPortal() throws {
        var zhPresentation = IAPFixture.presentation(order: 1)
        zhPresentation["locale"] = "zh-CN"
        zhPresentation["credits"] = [
            "mainText": "7,000积分每月",
            "bonusText": "加赠700积分",
            "validityText": "当前订阅周期内有效"
        ]
        zhPresentation["benefits"] = [
            ["code": "member_model_discount", "text": "模型折扣", "tooltip": NSNull()],
            ["code": "daily_check_in", "text": "每日在客户端签到可领 100 积分，签到 30 天共 3,000 积分", "tooltip": NSNull()]
        ]
        let zhDecoded = try JSONDecoder().decode(IAPProductPresentation.self, from: JSONSerialization.data(withJSONObject: zhPresentation))
        XCTAssertEqual(zhDecoded.displayValidityText, "有效期1个月")
        XCTAssertEqual(zhDecoded.displayCheckInText, "签到得3,000积分每月")
        XCTAssertEqual(zhDecoded.displayBenefits.map(\.code), ["member_model_discount"])

        var enPresentation = IAPFixture.presentation(order: 1)
        enPresentation["locale"] = "en"
        enPresentation["credits"] = [
            "mainText": "7,000 credits per month",
            "bonusText": "700 bonus credits",
            "validityText": "Valid for the current subscription period"
        ]
        enPresentation["benefits"] = [
            ["code": "daily_check_in", "text": "Check in daily in the app to claim 100 credits, or 3,000 credits for 30 check-ins", "tooltip": NSNull()]
        ]
        let enDecoded = try JSONDecoder().decode(IAPProductPresentation.self, from: JSONSerialization.data(withJSONObject: enPresentation))
        XCTAssertEqual(enDecoded.displayValidityText, "Valid for 1 month")
        XCTAssertEqual(enDecoded.displayCheckInText, "Check in for 3,000 credits per month")
        XCTAssertTrue(enDecoded.displayBenefits.isEmpty)
    }

    /// Real HTTP decoding + coordinator + StoreKit spy: a stale purchasable catalog cannot bypass prepare.
    func testWebSubscriptionBlocksCatalogAndPurchaseContextWithoutApplePayment() async throws {
        for (catalogAllowed, currency) in [(false, "CNY"), (true, "CNY"), (false, "USD"), (true, "USD")] {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [RemoteURLProtocolStub.self]
            let session = URLSession(configuration: config)
            defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
            var contextCalls = 0
            RemoteURLProtocolStub.install { request in
                XCTAssertFalse(request.httpShouldHandleCookies)
                XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
                var body: [String: Any]
                switch request.url?.path {
                case "/api/iap/apple/products":
                    XCTAssertEqual(request.value(forHTTPHeaderField: "Accept-Language"), L10n.language.rawValue)
                    var product = IAPFixture.productJSON
                    product["referenceMonthlyPriceCny"] = "69.00"
                    product["purchasable"] = catalogAllowed
                    product["unavailableReason"] = catalogAllowed ? NSNull() as Any : "subscription_overlap" as Any
                    product["subscriptionChannelConflict"] = ["reason": "subscription_active", "channel": "web"]
                    body = ["code": 0, "data": ["environment": "sandbox", "products": [product]]]
                case "/api/iap/apple/entitlements":
                    body = ["code": 0, "data": ["environment": "sandbox", "membership": [
                        "active": true, "effectivePlanName": "Web plan", "credits": ["remaining": "0"], "sources": []]]]
                case "/api/iap/apple/refund-review", "/api/iap/apple/refund-review/consent":
                    body = IAPFixture.refundReviewResponse
                case "/api/iap/apple/v2/purchase-context":
                    contextCalls += 1
                    XCTAssertEqual(request.httpMethod, "POST")
                    let payload = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any]
                    XCTAssertEqual(payload?["productId"] as? String, "monthly")
                    body = ["code": 42205, "message": "已有重叠订阅", "data": ["retryable": false,
                        "subscriptionChannelConflict": ["reason": "subscription_active", "channel": "web"]]]
                default:
                    XCTFail("Unexpected IAP request")
                    body = ["code": 500]
                }
                return .init(statusCode: 200, data: try JSONSerialization.data(withJSONObject: body))
            }
            let api = AppleIAPAPI(auth: RemoteAuthStub(), baseURL: URL(string: "https://example.test")!, session: session)
            let store = IAPStoreStub()
            store.storeProducts[0].currency = currency
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user); try await idle(model)
            let canPrepare = catalogAllowed && currency == "CNY"
            XCTAssertEqual(model.offers.first?.purchasable, canPrepare)
            XCTAssertEqual(model.offers.first?.displayPrice, currency == "CNY" ? "¥0.99" : "¥69")
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(contextCalls, canPrepare ? 1 : 0)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(store.finishes, 0)
            if canPrepare {
                XCTAssertEqual(model.message, L10n.text("iap.error.overlap"))
                XCTAssertEqual(model.feedback?.message, L10n.text("iap.error.overlap"))
            } else if catalogAllowed {
                XCTAssertEqual(model.offers.first?.unavailableReason, "cny_price_unavailable")
            } else {
                XCTAssertEqual(model.offers.first?.unavailableMessage, L10n.text("iap.error.overlap"))
            }
            model.configure(user: nil)
        }
    }


    func testChannelConflictDetailsBlockPaymentAndPermitExplicitRecheck() async throws {
        let cases: [(Any, String, Bool)] = [
            (["reason": "purchase_in_progress", "channel": "web", "retryAfterSeconds": 120], L10n.text("iap.conflict.in_progress"), false),
            (["reason": "payment_conflict", "channel": NSNull()], L10n.text("iap.conflict.payment"), false),
            (["reason": "subscription_active", "channel": "apple"], L10n.text("iap.conflict.apple_active"), true),
            (["reason": "future_reason", "channel": "future", "message": "Safe future explanation"], "Safe future explanation", false),
            (["reason": "subscription_active", "channel": "future", "message": "Future channel explanation"], "Future channel explanation", false),
            (["reason": "purchase_in_progress", "channel": "web", "retryAfterSeconds": "malformed"], L10n.text("iap.conflict.in_progress"), false),
            (NSNull(), "Original conflict message", false),
            (["reason": 99], "Original conflict message", false)
        ]
        for (detail, expected, manageApple) in cases {
            for catalogAllowed in [true, false] {
                var contexts = 0
                RemoteURLProtocolStub.install { request in
                    let body: [String: Any]
                    switch request.url?.path {
                    case "/api/iap/apple/products":
                        var product = IAPFixture.productJSON
                        product["purchasable"] = catalogAllowed
                        product["unavailableReason"] = catalogAllowed ? NSNull() as Any : "subscription_overlap" as Any
                        product["subscriptionChannelConflict"] = detail
                        body = ["code": 0, "data": ["environment": "sandbox", "products": [product]]]
                    case "/api/iap/apple/entitlements":
                        body = ["code": 0, "data": ["environment": "sandbox", "membership": [
                            "active": false, "effectivePlanName": NSNull(), "credits": ["remaining": "0"], "sources": []]]]
                    case "/api/iap/apple/refund-review", "/api/iap/apple/refund-review/consent":
                        body = IAPFixture.refundReviewResponse
                    case "/api/iap/apple/v2/purchase-context":
                        contexts += 1
                        body = ["code": 42205, "message": "Original conflict message", "data": ["retryable": false, "subscriptionChannelConflict": detail]]
                    default: throw URLError(.badURL)
                    }
                    return .init(statusCode: 200, data: try JSONSerialization.data(withJSONObject: body))
                }
                let session = RemoteURLProtocolStub.session()
                let api = AppleIAPAPI(auth: RemoteAuthStub(), baseURL: URL(string: "https://iap.test")!, session: session)
                let store = IAPStoreStub()
                let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
                model.configure(user: user); try await idle(model)
                model.buy("monthly"); try await idle(model)
                XCTAssertEqual(contexts, catalogAllowed ? 1 : 0)
                XCTAssertEqual(store.purchases, 0)
                XCTAssertEqual(store.finishes, 0)
                XCTAssertFalse(model.hasUnresolvedPurchase)
                XCTAssertEqual(model.offers.first?.purchasable, false)
                if catalogAllowed {
                    XCTAssertEqual(model.feedback?.kind, .subscriptionConflict)
                    XCTAssertEqual(model.feedback?.message, expected)
                    XCTAssertEqual(model.feedback?.canManageApple, manageApple)
                    model.buy("monthly"); try await idle(model)
                    XCTAssertEqual(contexts, 1, "No payment retry until explicit eligibility recheck")
                    model.refresh(); try await idle(model)
                    XCTAssertEqual(model.offers.first?.purchasable, true)
                    XCTAssertEqual(contexts, 1, "Rechecking must only read, never prepare or purchase")
                } else {
                    XCTAssertNotNil(model.offers.first?.unavailableMessage)
                    XCTAssertEqual(model.offers.first?.subscriptionChannelConflict?.canManageApple == true, manageApple)
                }
                model.configure(user: nil)
                session.invalidateAndCancel()
                RemoteURLProtocolStub.reset()
            }
        }
    }

    func testUnknownAndMissingConflictDetailsKeepOldCatalogUsable() throws {
        for raw: Any in [NSNull(), ["reason": 12], "malformed", ["reason": "future_reason", "channel": NSNull()]] {
            var fields = IAPFixture.productJSON
            fields["subscriptionChannelConflict"] = raw
            let product = try JSONDecoder().decode(IAPProduct.self, from: JSONSerialization.data(withJSONObject: fields))
            XCTAssertEqual(IAPOffer.intersect(.init(environment: "sandbox", products: [product]), [IAPFixture.storeProduct]).count, 1)
        }
        let unknown = IAPSubscriptionConflict(reason: "subscription_active", channel: "future")
        XCTAssertFalse(unknown.canManageApple)
        XCTAssertFalse(IAPSubscriptionConflict(reason: "payment_conflict", channel: "apple").canManageApple)
    }

    func testEntitlementFailureIsVisibleAndSuccessfulRetryClearsIt() async throws {
        let api = IAPAPIStub(); api.entitlementError = IAPError.unavailable
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertNotNil(model.entitlementError)
        XCTAssertNil(model.entitlements)
        api.entitlementError = nil
        model.refresh(); try await idle(model)
        XCTAssertNil(model.entitlementError)
        XCTAssertNotNil(model.entitlements)
        model.configure(user: nil)
        XCTAssertNil(model.entitlementError)
    }

    func testInvalidCreditsAreNotOfferedForPurchase() {
        for (main, bonus, total) in [("-1", "10", "9"), ("90", "10", "110"), ("NaN", "10", "100"), ("90x", "10", "100")] {
            let product = IAPProduct(productId: "monthly", productType: "auto_renewable_subscription", displayName: "Monthly",
                subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: total, planId: "1",
                mainCreditsPerPeriod: main, bonusCreditsPerPeriod: bonus, entitlementLevel: 1, purchasable: true, unavailableReason: nil)
            XCTAssertTrue(IAPOffer.intersect(IAPCatalog(environment: "sandbox", products: [product]), [IAPFixture.storeProduct]).isEmpty)
        }
    }

    func testMembershipUsesConfirmedActivityAndGraceExpiry() throws {
        let data = Data(#"{"environment":"sandbox","membership":{"active":true,"effectivePlanName":"Standard","credits":{"remaining":"5487.75"},"sources":[{"sourceId":"apple1","provider":"apple","planName":"Standard","state":"grace_period","active":true,"entitlementExpiresAt":"2026-10-13T08:00:00.000Z","autoRenew":false}]}}"#.utf8)
        let membership = try JSONDecoder().decode(IAPEntitlements.self, from: data).membership
        XCTAssertTrue(membership.active)
        let source = try XCTUnwrap(membership.sources.first)
        XCTAssertEqual(source.statusText, L10n.text("iap.membership.grace"))
        XCTAssertEqual(source.renewalText, L10n.text("iap.membership.renewal_off"))
        XCTAssertEqual(IAPDisplay.date("2026-10-13T08:00:00Z", locale: Locale(identifier: "en_US"), timeZone: TimeZone(secondsFromGMT: 0)!),
                       IAPDisplay.date(try XCTUnwrap(source.entitlementExpiresAt), locale: Locale(identifier: "en_US"), timeZone: TimeZone(secondsFromGMT: 0)!))
        XCTAssertNil(IAPDisplay.date("invalid"))
        let unknown = IAPEntitlements.Source(sourceId: "unknown", provider: "apple", planName: "Standard", state: "new_state", active: false, entitlementExpiresAt: nil, autoRenew: nil)
        XCTAssertEqual(unknown.statusText, L10n.text("iap.membership.inactive"))
        XCTAssertNil(unknown.renewalText)
    }

    func testUnavailableReasonsAndNewErrorCodesAreActionable() {
        let offer = IAPOffer(store: IAPFixture.storeProduct, credits: "100", mainCredits: "90", bonusCredits: "10", entitlementLevel: 1,
                             purchasable: false, unavailableReason: "subscription_overlap")
        XCTAssertEqual(offer.unavailableMessage, L10n.text("iap.error.overlap"))
        XCTAssertEqual(IAPError.server(200, 42200, nil).localizedDescription, L10n.text("iap.error.product_unavailable"))
        XCTAssertEqual(IAPError.server(200, 42202, nil).localizedDescription, L10n.text("iap.error.environment"))
        XCTAssertEqual(IAPError.server(200, 42203, nil).localizedDescription, L10n.text("iap.error.ownership"))
        XCTAssertEqual(IAPError.server(200, 42213, nil).localizedDescription, L10n.text("iap.error.disabled"))
    }

    func testPreflightUsesServerTimeAndHonorsOriginalContextExpiryOnReplay() throws {
        let eligibility = IAPPurchasePreflight.Eligibility(allowed: true, reason: nil, nextAction: "PURCHASE",
            checkedAt: "2020-01-01T00:00:00Z", validForSeconds: 60)
        func decision(expiresAt: String) -> IAPPurchasePreflight {
            let context = IAPPurchaseContext(contextId: "context", appAccountToken: IAPFixture.token,
                productId: "monthly", environment: "sandbox", expiresAt: expiresAt)
            return .init(eligibility: eligibility, purchaseContext: context)
        }
        let fresh = decision(expiresAt: "2020-01-01T00:15:00Z")
        XCTAssertEqual(try fresh.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: 59).validFor, 60)
        let replay = decision(expiresAt: "2020-01-01T00:00:03.500Z")
        XCTAssertEqual(try replay.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: 3).validFor, 3.5)
        for (response, elapsed) in [(replay, 3.5), (decision(expiresAt: "2019-12-31T23:59:59Z"), 0)] {
            XCTAssertThrowsError(try response.contextForPurchase(product: "monthly", environment: "sandbox", elapsed: elapsed)) {
                guard case IAPPreflightIssue.expired = $0 else { return XCTFail("Expected an expired preflight") }
            }
        }
        XCTAssertThrowsError(try decision(expiresAt: "invalid").contextForPurchase(product: "monthly", environment: "sandbox", elapsed: 0)) {
            guard case IAPError.invalidResponse = $0 else { return XCTFail("Expected a malformed response") }
        }
    }
    func testFinishRequiresMatchingTransactionTerminalStatusAndExplicitPermission() {
        for state in ["processing", "needs_support", "unknown"] {
            XCTAssertFalse(IAPFixture.result(state: state, allow: true).permitsFinish(transactionID: "1"))
        }
        XCTAssertFalse(IAPFixture.result(allow: false).permitsFinish(transactionID: "1"))
        XCTAssertFalse(IAPFixture.result().permitsFinish(transactionID: "2"))
        for fulfillment in ["granted", "already_granted", "expired", "revoked"] {
            XCTAssertTrue(IAPFixture.result(fulfillment: fulfillment).permitsFinish(transactionID: "1"))
        }
        XCTAssertFalse(IAPFixture.result(fulfillment: "future").permitsFinish(transactionID: "1"))
    }
    func testMissingServerContextNeverStartsApplePurchaseAndRetryReusesIntent() async throws {
        let api = IAPAPIStub(); api.contextError = IAPError.unavailable
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(api.keys.count, 2)
        XCTAssertEqual(api.keys.first, api.keys.last)
        model.configure(user: nil)
    }
    func testPreflightEnvironmentChangeRequiresFreshCatalogAndAnotherTap() async throws {
        let api = IAPAPIStub()
        api.catalogEnvironment = "production"
        api.entitlementEnvironment = "production"
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        try await idle(model)
        let initialReads = api.catalogReads

        // Preflight returns sandbox. If the catalog still says production, retry must also stop.
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(api.catalogReads, initialReads + 1)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)

        api.catalogEnvironment = "sandbox"
        api.entitlementEnvironment = "sandbox"
        model.dismissFeedback()
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(api.catalogReads, initialReads + 2)

        model.dismissFeedback()
        model.buy("monthly")
        try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.keys.count, 3)
        XCTAssertEqual(Set(api.keys).count, 3)
        model.configure(user: nil)
    }

    func testRejectedContextStartsNextUserAttemptWithNewKey() async throws {
        for code in [42200, 42204] {
            let api = IAPAPIStub(); api.contextError = IAPError.server(200, code, nil)
            let store = IAPStoreStub(); let recovery = try makeStore()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            XCTAssertNil(recovery.state.intents[AppleIAPRecoveryStore.owner(user)])
            api.contextError = nil
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(api.keys.count, 2)
            XCTAssertNotEqual(api.keys.first, api.keys.last)
            XCTAssertEqual(store.purchases, 1)
            XCTAssertEqual(store.finishes, 1)
            model.configure(user: nil)
        }
    }

    func testUnknownFutureProductRemainsAvailableAndIgnoresLevel() {
        let product = IAPProduct(productId: "future.monthly", productType: "auto_renewable_subscription", displayName: "Future",
            subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "100", planId: "2",
            mainCreditsPerPeriod: "90", bonusCreditsPerPeriod: "10", entitlementLevel: 0, purchasable: true, unavailableReason: nil)
        let store = IAPStoreProduct(id: "future.monthly", displayName: "Future", subscriptionGroupID: "group", price: 1, currency: "CNY")
        XCTAssertEqual(IAPOffer.intersect(IAPCatalog(environment: "sandbox", products: [product]), [store]).first?.purchasable, true)
    }
    func testUnpurchasableProductNeverCreatesContextOrStartsApplePurchase() async throws {
        let api = IAPAPIStub()
        api.catalogProduct = IAPProduct(productId: "monthly", productType: "auto_renewable_subscription", displayName: "Monthly",
            subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "100", planId: "1",
            mainCreditsPerPeriod: "90", bonusCreditsPerPeriod: "10", entitlementLevel: 1,
            purchasable: false, unavailableReason: "subscription_overlap")
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.offers.first?.unavailableMessage, L10n.text("iap.error.overlap"))
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(api.keys.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }
    func testServerConfirmationFinishesAndRefreshesEntitlements() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(api.syncedUsers, ["a"])
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertGreaterThan(api.entitlementReads, 1)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertFalse(model.purchaseInProgress)
        model.configure(user: nil)
    }
    func testSuccessRequiresFreshMatchingEntitlements() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.entitlementError = IAPError.unavailable
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        XCTAssertFalse(model.purchaseInProgress)
        model.configure(user: nil)
        XCTAssertNil(model.feedback)
    }

    func testStorePreflightFailureIsRetryableWithoutAnUnresolvedPayment() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.purchaseError = IAPError.paymentsUnavailable
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .failure)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        store.purchaseError = nil
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        model.configure(user: nil)
    }

    func testPreflightChangeDuringOldTransactionSyncDoesNotClaimNewPurchaseIsUnconfirmed() async throws {
        let api = IAPAPIStub(); api.holdPreflight = true; api.holdSync = true
        api.membershipActive = false
        let store = IAPStoreStub(); store.waitForListener = true
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = owner }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if api.preflightContinuation != nil, store.listenerContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let preflight = try XCTUnwrap(api.preflightContinuation)
        let listener = try XCTUnwrap(store.listenerContinuation)
        store.listenerContinuation = nil
        store.historyGeneration += 1
        listener.resume()
        for _ in 0..<100 {
            if api.continuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let oldTransactionSync = try XCTUnwrap(api.continuation)
        api.preflightContinuation = nil
        preflight.resume(returning: IAPFixture.preflight)
        try await idle(model)
        XCTAssertEqual(store.purchases, 0, "History changed before Apple's purchase sheet")
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertEqual(model.feedback?.message, IAPPreflightIssue.changed.localizedDescription)
        XCTAssertTrue(model.hasUnresolvedPurchase, "The old transaction must still be protected")
        XCTAssertFalse(model.canPurchase("monthly"))
        XCTAssertEqual(recovery.state.pending["1"], owner)
        XCTAssertNil(recovery.state.intents[owner])

        api.continuation = nil; api.holdSync = false
        oldTransactionSync.resume(returning: IAPFixture.result(fulfillment: "expired"))
        for _ in 0..<100 {
            if store.listenerCompleted { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(store.listenerCompleted)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.dismissFeedback()
        XCTAssertTrue(model.canPurchase("monthly"), "Completed old history needs no forced restore")

        api.holdPreflight = false; store.outcome = .cancelled
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1, "An explicit retry can open Apple's sheet")
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(model.canPurchase("monthly"))
    }

    func testAmbiguousAppleFailureKeepsRecoveryInsteadOfAllowingAnotherPayment() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.purchaseError = IAPError.verification
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testAppStoreRequestShowsProgressAndBlocksDuplicatePurchase() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let continuation = try XCTUnwrap(store.purchaseContinuation)
        XCTAssertTrue(model.purchaseInProgress)
        XCTAssertTrue(model.busy)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        continuation.resume(returning: .cancelled); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertFalse(model.purchaseInProgress)
        XCTAssertNil(model.feedback)
        model.configure(user: nil)
    }

    func testHistoricalRecoveryDoesNotShowNewSubscriptionSuccess() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restore(); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.success"))
        XCTAssertFalse(model.restoreInProgress)
        model.configure(user: nil)
    }

    func testAutomaticRecoverySuccessRemainsSilentAcrossPageRefreshes() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertNil(model.message)
        XCTAssertNil(model.feedback)
        model.refresh(); try await idle(model)
        XCTAssertNil(model.message)
        XCTAssertNil(model.feedback)
        model.configure(user: nil)
    }

    func testPassiveRefreshRequestsCoalesceWithoutRepeatingReads() async throws {
        let api = IAPAPIStub(); api.holdCatalog = true
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let response = try XCTUnwrap(api.catalogContinuations[user.userID])
        model.refresh(); model.refresh(); model.refresh()
        XCTAssertEqual(api.catalogReads, 1)
        api.holdCatalog = false
        response.resume(returning: IAPCatalog(environment: "sandbox", products: [api.catalogProduct]))
        try await idle(model)
        XCTAssertEqual(api.catalogReads, 1)
        XCTAssertEqual(api.entitlementReads, 1)
        model.configure(user: nil)
    }

    func testCompletedPurchaseRetriesStaleEntitlementsWithoutRepurchasing() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.inactiveReadsRemaining = 1
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(api.entitlementReads, 3)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testEmptyAppleRestorePreservesActiveAccountWithoutClaimingRestoration() async throws {
        let api = IAPAPIStub()
        api.membershipActive = true
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        try await idle(model)
        model.restoreFromUserAction()
        try await idle(model)
        XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.account_active"))
        XCTAssertTrue(model.entitlements?.membership.active == true)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testBillingRestoreRetryReportsLocallyWithoutQueuingCheckoutFeedback() async throws {
        let api = IAPAPIStub(); api.membershipActive = false
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        var results: [IAPPurchaseFeedback] = []
        store.restoreError = IAPError.unavailable
        model.restoreFromUserAction { results.append($0) }
        XCTAssertTrue(model.restoreInProgress)
        model.restoreFromUserAction { results.append($0) }
        try await idle(model)
        XCTAssertEqual(results.map(\.kind), [.restoreFailure])
        XCTAssertNil(model.feedback)
        XCTAssertNil(model.message)

        store.restoreError = nil
        model.restoreFromUserAction { results.append($0) }
        try await idle(model)
        XCTAssertEqual(results.map(\.kind), [.restoreFailure, .restoreResult])
        XCTAssertEqual(results.last?.message, L10n.text("iap.restore.empty"))
        XCTAssertEqual(store.restores, 2)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertFalse(model.restoreInProgress)
        XCTAssertNil(model.feedback)
        XCTAssertNil(model.message)
        model.configure(user: nil)
    }

    func testThrottledBillingRestoreDoesNotLeakMessageToCheckout() async throws {
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: IAPAPIStub(), store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        store.restoreError = IAPError.server(429, 42209, 30)
        var results: [IAPPurchaseFeedback] = []
        model.restoreFromUserAction { results.append($0) }
        try await idle(model)
        model.restoreFromUserAction { results.append($0) }
        XCTAssertEqual(results.map(\.kind), [.restoreFailure, .restoreFailure])
        XCTAssertEqual(results.last?.message, L10n.text("iap.error.rate"))
        XCTAssertEqual(store.restores, 1)
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.message)
        XCTAssertNil(model.feedback)
        model.configure(user: nil)
    }

    func testRestoreWithoutActiveSubscriptionShowsEmptyResult() async throws {
        let api = IAPAPIStub(); api.membershipActive = false
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restore(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.empty"))
        XCTAssertFalse(model.restoreInProgress)
        model.configure(user: nil)
    }

    func testPurchaseAndListenerRaceKeepsFeedbackAndNeverDuplicatesPayment() async throws {
        let api = IAPAPIStub(); api.holdSync = true
        let store = IAPStoreStub(); store.waitForListener = true; store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<200 {
            if store.purchaseContinuation != nil, store.listenerContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let purchase = try XCTUnwrap(store.purchaseContinuation)
        let listener = try XCTUnwrap(store.listenerContinuation)
        listener.resume(); store.listenerContinuation = nil
        for _ in 0..<200 {
            if api.continuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let sync = try XCTUnwrap(api.continuation)
        purchase.resume(returning: .success(store.transaction())); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertNil(model.feedback)
        XCTAssertEqual(model.checkoutStage, .confirming)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 1)
        sync.resume(returning: IAPFixture.result()); api.continuation = nil
        for _ in 0..<200 {
            if model.feedback?.kind == .success { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testPurchaseCallbackAfterListenerCleanupDoesNotReopenPending() async throws {
        try await verifyLatePurchaseCallback(whileLoadingCatalog: false)
    }

    func testPurchaseCallbackDuringListenerCatalogRefreshStillDeliversSuccess() async throws {
        try await verifyLatePurchaseCallback(whileLoadingCatalog: true)
    }

    func testLatePurchaseCallbackWithEntitlementFailureRetainsHonestFeedbackWithoutOrphanPending() async throws {
        try await verifyLatePurchaseCallback(whileLoadingCatalog: false, entitlementFails: true)
    }

    func testLatePurchaseCallbackPreservesScheduledDowngradeFeedback() async throws {
        try await verifyLatePurchaseCallback(whileLoadingCatalog: true, scheduledChange: true)
    }

    private func verifyLatePurchaseCallback(whileLoadingCatalog: Bool, entitlementFails: Bool = false, scheduledChange: Bool = false) async throws {
        let api = IAPAPIStub()
        if scheduledChange { api.currentPlanID = "2" }
        let store = IAPStoreStub(); store.waitForListener = true; store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<200 {
            if store.purchaseContinuation != nil, store.listenerContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        if scheduledChange { api.membershipSources = [scheduledSource()] }
        api.holdEntitlements = !whileLoadingCatalog
        api.holdCatalog = whileLoadingCatalog
        let listener = try XCTUnwrap(store.listenerContinuation); store.listenerContinuation = nil
        listener.resume()
        for _ in 0..<200 {
            if api.entitlementContinuation != nil || api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertNil(model.feedback)
        let purchase = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        purchase.resume(returning: .success(store.transaction()))
        try await idle(model)
        XCTAssertTrue(recovery.state.pending.isEmpty, "A late purchase callback must not reopen a transaction already finished by the listener")
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .confirming)
        XCTAssertFalse(model.canPurchase("monthly"), "Completion feedback still owns the purchase presentation")
        if entitlementFails { api.entitlementError = IAPError.unavailable }
        api.holdEntitlements = false
        api.holdCatalog = false
        if whileLoadingCatalog {
            let catalog = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
            catalog.resume(returning: .init(environment: "sandbox", products: [IAPFixture.product]))
        } else {
            let entitlements = try XCTUnwrap(api.entitlementContinuation); api.entitlementContinuation = nil
            entitlements.resume()
        }
        for _ in 0..<200 {
            if store.listenerCompleted { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(store.listenerCompleted)
        XCTAssertEqual(model.feedback?.kind, entitlementFails ? .unconfirmed : (scheduledChange ? .scheduledChange : .success))
        XCTAssertEqual(api.syncedUsers.count, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(recovery.state.confirmations.isEmpty)
        XCTAssertTrue(recovery.state.intents.isEmpty)
        model.dismissFeedback()
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testLateAppleCallbackAfterAccountSwitchCannotMutateRecoveryAndOriginalOwnerCanRecover() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<200 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let purchase = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        let originalOwner = AppleIAPRecoveryStore.owner(user)
        let intentKey = try XCTUnwrap(recovery.state.intents[originalOwner]?.key)
        store.transactionDate = Date()
        model.configure(user: other); try await idle(model)
        purchase.resume(returning: .success(store.transaction()))
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(recovery.state.intents[originalOwner]?.key, intentKey)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertNil(model.feedback)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        store.hasRecovery = true
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.intents.isEmpty)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertNil(model.feedback, "Recovery after signing back in is not a new purchase")
        model.configure(user: nil)
    }

    func testLateStoreHistoryChangeCannotEraseReplacementIntentAfterAccountSwitch() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        try await eventually { store.purchaseContinuation != nil }
        let purchase = try XCTUnwrap(store.purchaseContinuation)
        store.purchaseContinuation = nil
        let owner = AppleIAPRecoveryStore.owner(user)
        model.configure(user: other); try await idle(model)
        let replacement = AppleIAPRecoveryStore.Intent(product: "monthly", key: UUID(), awaitingApple: true)
        try recovery.change { $0.intents[owner] = replacement }
        purchase.resume(throwing: IAPPreflightIssue.changed)
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(recovery.state.intents[owner]?.key, replacement.key)
        XCTAssertNil(model.feedback)
        XCTAssertTrue(model.canPurchase("monthly"))
    }

    func testPurchaseCallbackInBackgroundRetainsPendingUntilForegroundRecovery() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<200 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let purchase = try XCTUnwrap(store.purchaseContinuation); store.purchaseContinuation = nil
        model.setActive(false)
        purchase.resume(returning: .success(store.transaction())); try await idle(model)
        XCTAssertEqual(recovery.state.pending.count, 1)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        store.hasRecovery = true
        model.setActive(true); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testRestoreCannotUseStaleEntitlementsAsSuccess() async throws {
        let api = IAPAPIStub()
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.entitlementError = IAPError.unavailable
        model.restore(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreFailure)
        XCTAssertFalse(model.restoreInProgress)
        model.configure(user: other)
        XCTAssertNil(model.feedback)
        try await idle(model)
        model.configure(user: nil)
    }

    func testProcessingAndSupportNeverFinishOrRepurchase() async throws {
        for state in ["processing", "needs_support"] {
            let api = IAPAPIStub(); api.syncResult = IAPFixture.result(state: state, allow: false)
            let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.purchases, 1)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertTrue(model.hasUnresolvedPurchase)
            model.configure(user: nil)
        }
    }
    func testSupportReferenceSurvivesOtherTransactionResults() async throws {
        for secondState in ["needs_support", "completed"] {
            let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            try recovery.change {
                $0.tokenOwners[IAPFixture.token.uuidString] = owner
                for id in ["1", "2"] {
                    $0.pending[id] = owner
                    $0.confirmations[id] = .init(syncID: "sync-" + id, environment: "sandbox")
                }
            }
            let api = IAPAPIStub(); let store = IAPStoreStub()
            store.recoveryTransactions = [store.transaction(id: "1"), store.transaction(id: "2")]
            api.queryResults["sync-1"] = .init(syncId: "sync-1", environment: "sandbox", transactionId: "1",
                status: "needs_support", finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: "reference-1")
            api.queryResults["sync-2"] = .init(syncId: "sync-2", environment: "sandbox", transactionId: "2",
                status: secondState, finishAllowed: secondState == "completed", fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(model.supportReference, "reference-1", secondState)
            XCTAssertEqual(model.checkoutStage, .support)
            XCTAssertTrue(model.hasUnresolvedPurchase)
            XCTAssertEqual(store.finishes, secondState == "completed" ? 1 : 0)
            XCTAssertNil(model.feedback)
            model.configure(user: nil)
        }
    }

    func testSupportReferenceSurvivesRestartAndStaysAccountScoped() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.supportReference, "support")
        model.configure(user: nil)
        XCTAssertNil(model.supportReference)
        let restarted = AppleIAPCoordinator(api: api, store: store,
            recovery: try AppleIAPRecoveryStore(url: url), readInterval: 0)
        restarted.configure(user: other); try await idle(restarted)
        XCTAssertNil(restarted.supportReference)
        restarted.configure(user: user); try await idle(restarted)
        XCTAssertEqual(restarted.supportReference, "support")
        XCTAssertEqual(restarted.checkoutStage, .idle)
        XCTAssertNil(restarted.feedback)
        restarted.configure(user: nil)
    }

    func testBlankSupportRetryRetainsReferenceUntilItsTransactionCompletes() async throws {
        for blank: String? in [nil, "", "  \n "] {
            let recovery = try makeStore()
            let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
            api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.restore(synchronizeWithApple: false); try await idle(model)
            XCTAssertEqual(model.supportReference, "support")
            api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1",
                status: "needs_support", finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: blank)
            model.restore(synchronizeWithApple: false); try await idle(model)
            XCTAssertEqual(model.supportReference, "support")
            XCTAssertNil(model.feedback)
            api.syncResult = IAPFixture.result()
            model.restore(synchronizeWithApple: false); try await idle(model)
            XCTAssertNil(model.supportReference)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            XCTAssertEqual(store.finishes, 1)
            XCTAssertTrue(recovery.state.supportReferences.isEmpty)
            XCTAssertEqual(model.feedback?.kind, .restoreResult)
            model.configure(user: nil)
        }
    }

    func testCompletingOneSupportTransactionKeepsTheOtherReference() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
            for id in ["1", "2"] {
                $0.pending[id] = owner
                $0.needsSupport[id] = owner
                $0.supportReferences[id] = "reference-" + id
            }
        }
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.supportReference, "reference-1")
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(model.supportReference, "reference-2")
        XCTAssertEqual(recovery.state.supportReferences, ["2": "reference-2"])
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertNil(model.feedback)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testNewSupportCaseCannotInheritOldReferenceAndValidReferenceCanRefresh() async throws {
        let recovery = try makeStore()
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(model.supportReference, "support")
        for reference: String? in [nil, "  replacement-reference \n"] {
            api.syncResult = .init(syncId: "new-case", environment: "sandbox", transactionId: "1",
                status: "needs_support", finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: reference)
            model.restore(synchronizeWithApple: false); try await idle(model)
            XCTAssertEqual(model.supportReference, reference == nil ? nil : "replacement-reference")
            XCTAssertEqual(model.checkoutStage, .idle)
            XCTAssertNil(model.feedback)
            XCTAssertEqual(store.finishes, 0)
        }
        model.configure(user: nil)
    }

    func testLateSupportResponseAfterAccountSwitchCannotPublishOrPersistReference() async throws {
        let recovery = try makeStore()
        let api = IAPAPIStub(); api.holdSync = true
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if api.continuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let response = try XCTUnwrap(api.continuation)
        model.configure(user: other)
        response.resume(returning: IAPFixture.result(state: "needs_support", allow: false))
        api.continuation = nil
        try await idle(model)
        XCTAssertNil(model.supportReference)
        XCTAssertTrue(recovery.state.supportReferences.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testCheckoutRetryReopensTemporarilyInaccessibleRecoveryFile() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = directory.appendingPathComponent("recovery-v1.json")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        let api = IAPAPIStub()
        api.membershipActive = false
        let store = IAPStoreStub()
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, readInterval: 0, recoveryURL: url)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.checkoutReady)
        try FileManager.default.removeItem(at: url)
        let saved = try AppleIAPRecoveryStore(url: url)
        let owner = AppleIAPRecoveryStore.owner(other)
        try saved.change { $0.transactionOwners["previous"] = owner }
        model.refresh(userInitiated: true); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.histories.count, 1)
        XCTAssertEqual(try AppleIAPRecoveryStore(url: url).state.transactionOwners["previous"], owner)
    }

    func testUnreadableLegacyFileIsPreservedAndCheckoutRechecksStoreKitAndServer() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("recovery-v1.json")
        let original = Data(#"{"pending":["incompatible"]}"#.utf8)
        try original.write(to: url)
        let recovery = try AppleIAPRecoveryStore(url: url)
        let archived = try FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        XCTAssertEqual(archived.count, 1)
        XCTAssertEqual(try Data(contentsOf: XCTUnwrap(archived.first)), original)
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.hasRecovery = true
        store.outcome = .cancelled
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(api.histories.count, 1)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertNoThrow(try AppleIAPRecoveryStore(url: url))
    }

    func testMalformedDisplayMetadataDoesNotDiscardPaymentRecovery() throws {
        let owner = AppleIAPRecoveryStore.owner(user)
        for metadata: Any in [NSNull(), ["1": 123], "invalid"] {
            let payload: [String: Any] = ["pending": ["1": owner], "needsSupport": ["1": owner],
                "confirmations": ["1": ["syncID": "sync", "environment": "sandbox"]], "supportReferences": metadata]
            let state = try JSONDecoder().decode(AppleIAPRecoveryStore.State.self,
                from: JSONSerialization.data(withJSONObject: payload))
            XCTAssertEqual(state.pending["1"], owner)
            XCTAssertEqual(state.needsSupport["1"], owner)
            XCTAssertEqual(state.confirmations["1"]?.syncID, "sync")
            XCTAssertTrue(state.supportReferences.isEmpty)
        }
    }

    func testFailedRecoveryWriteDoesNotPublishUnpersistedChanges() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = directory.appendingPathComponent("state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        try recovery.change {
            $0.pending["1"] = "owner"
            $0.needsSupport["1"] = "owner"
            $0.supportReferences["1"] = "reference"
        }
        // A directory at the destination forces an atomic-file replacement failure.
        try FileManager.default.removeItem(at: url)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false)
        XCTAssertThrowsError(try recovery.change {
            $0.pending.removeAll()
            $0.supportReferences.removeAll()
        })
        XCTAssertEqual(recovery.state.pending["1"], "owner")
        XCTAssertEqual(recovery.state.supportReferences["1"], "reference")
        try FileManager.default.removeItem(at: directory)
    }

    func testNewRecoveryFileRemainsReadableWithoutSupportMetadataKnowledge() throws {
        struct LegacyReader: Decodable {
            let pending: [String: String]
            let needsSupport: [String: String]
            let confirmations: [String: AppleIAPRecoveryStore.Confirmation]
        }
        var state = AppleIAPRecoveryStore.State()
        state.pending["1"] = "owner"
        state.needsSupport["1"] = "owner"
        state.supportReferences["1"] = "reference"
        state.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        let legacy = try JSONDecoder().decode(LegacyReader.self, from: JSONEncoder().encode(state))
        XCTAssertEqual(legacy.pending, state.pending)
        XCTAssertEqual(legacy.needsSupport, state.needsSupport)
        XCTAssertEqual(legacy.confirmations, state.confirmations)
    }

    func testNewProcessingCaseClearsOnlyItsPreviousSupportReference() async throws {
        let recovery = try makeStore()
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(model.supportReference, "support")
        api.syncResult = .init(syncId: "new-processing-case", environment: "sandbox", transactionId: "1",
            status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 30, supportReference: nil)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertNil(model.supportReference)
        XCTAssertNil(recovery.state.supportReferences["1"])
        XCTAssertEqual(recovery.state.confirmations["1"]?.syncID, "new-processing-case")
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testRestoreConfirmsActiveAppleMembershipSeparatelyFromEarlierSupport() async throws {
        for scenario in ["matched", "unrelatedChain", "noEvidence", "awaitingApproval", "web", "inactive", "processing", "expired"] {
            let api = IAPAPIStub(), store = IAPStoreStub(), recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            api.membershipActive = scenario != "inactive"
            api.membershipSources = [.init(sourceId: "source", provider: scenario == "web" ? "web" : "apple",
                planName: "Standard", state: "active", active: api.membershipActive, entitlementExpiresAt: nil,
                autoRenew: true, planId: "1", originalTransactionId: scenario == "unrelatedChain" ? "another-chain" : "chain")]
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            try recovery.change {
                $0.pending["old"] = owner
                $0.needsSupport["old"] = owner
                $0.confirmations["old"] = .init(syncID: "old-case", environment: "sandbox")
                $0.supportReferences["old"] = "previous"
                if scenario == "processing" {
                    $0.pending["other-payment"] = owner
                    $0.confirmations["other-payment"] = .init(syncID: "processing-case", environment: "sandbox")
                }
                if scenario == "awaitingApproval" {
                    $0.intents[owner] = .init(product: "advanced", key: UUID(), awaitingApple: true, approvalPending: true)
                }
            }
            api.queryResults["old-case"] = .init(syncId: "old-case", environment: "sandbox", transactionId: "old",
                status: "needs_support", finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: "previous")
            api.queryResults["processing-case"] = .init(syncId: "processing-case", environment: "sandbox", transactionId: "other-payment",
                status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 30, supportReference: nil)
            api.syncResult = IAPFixture.result(fulfillment: scenario == "expired" ? "expired" : "already_granted")
            var transaction = store.transaction()
            transaction.originalID = "chain"
            if scenario != "noEvidence" { store.recoveryTransactions = [transaction] }
            model.restoreFromUserAction(); try await idle(model)
            XCTAssertEqual(model.feedback?.message, scenario == "matched" ? L10n.text("iap.restore.active_with_history") : nil, scenario)
            XCTAssertEqual(recovery.state.needsSupport["old"], owner, scenario)
            XCTAssertEqual(model.supportReference, "previous", scenario)
            model.configure(user: nil)
        }
    }

    func testSupportDetailsRemainInlineAfterPurchaseAndRestore() async throws {
        let api = IAPAPIStub(); api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.checkoutStage, .support)
        XCTAssertEqual(model.supportReference, "support")
        XCTAssertNil(model.feedback)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(model.checkoutStage, .support)
        XCTAssertEqual(model.supportReference, "support")
        XCTAssertNil(model.feedback)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testRestoreAfterAnotherAccountsTimeoutUsesSignedTransactionAndWaitsForServer() async throws {
        for hasTokenMapping in [false, true] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/recovery.json")
            let recovery = try AppleIAPRecoveryStore(url: url)
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let first = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            store.hasRecovery = true
            api.syncError = URLError(.timedOut)
            first.configure(user: user); try await idle(first)
            first.restoreFromUserAction(); try await idle(first)
            XCTAssertEqual(recovery.state.pending["1"], AppleIAPRecoveryStore.owner(user))
            XCTAssertNil(recovery.state.confirmations["1"])
            XCTAssertNil(recovery.state.transactionOwners["1"])
            first.configure(user: nil)

            let reloaded = try AppleIAPRecoveryStore(url: url)
            let owner = AppleIAPRecoveryStore.owner(other)
            if hasTokenMapping { try reloaded.change { $0.tokenOwners[IAPFixture.token.uuidString] = owner } }
            let second = AppleIAPCoordinator(api: api, store: store, recovery: reloaded, readInterval: 0)
            defer { second.configure(user: nil) }
            store.hasRecovery = false
            second.configure(user: other); try await idle(second)
            store.hasRecovery = true
            if !hasTokenMapping {
                second.refresh(); try await idle(second)
                XCTAssertEqual(api.syncedUsers, [user.userID], "The new login does not inherit consent")
            }
            api.syncError = nil
            api.holdSync = true
            second.restoreFromUserAction()
            try await eventually({ api.continuation != nil })
            XCTAssertEqual(api.syncedUsers, [user.userID, other.userID])
            XCTAssertNil(reloaded.state.transactionOwners["1"])
            XCTAssertEqual(store.finishes, 0)
            api.continuation?.resume(returning: IAPFixture.result()); api.continuation = nil
            try await idle(second)
            XCTAssertEqual(second.feedback?.kind, .restoreResult)
            XCTAssertEqual(reloaded.state.transactionOwners["1"], owner)
            XCTAssertNil(reloaded.state.pending["1"])
            XCTAssertEqual(store.finishes, 1)
            XCTAssertEqual(store.purchases, 0)
        }
    }

    func testMatchingPurchaseTokenCanRecoverBarePendingEntryButCannotTakeOverServerCase() async throws {
        for hasServerCase in [false, true] {
            let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
            let pendingOwner = AppleIAPRecoveryStore.owner(other)
            try recovery.change {
                $0.pending["1"] = pendingOwner
                if hasServerCase { $0.confirmations["1"] = .init(syncID: "other-case", environment: "sandbox") }
            }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            defer { model.configure(user: nil) }
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            if hasServerCase {
                XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
                store.hasRecovery = true
                model.restoreFromUserAction(); try await idle(model)
                XCTAssertEqual(model.feedback?.kind, .restoreAccountConflict)
                XCTAssertEqual(recovery.state.pending["1"], pendingOwner)
                XCTAssertEqual(recovery.state.confirmations["1"]?.syncID, "other-case")
                XCTAssertNil(recovery.state.transactionOwners["1"])
                XCTAssertTrue(api.syncedUsers.isEmpty)
                XCTAssertTrue(api.resultIDs.isEmpty)
                XCTAssertEqual(store.finishes, 0)
            } else {
                XCTAssertEqual(model.feedback?.kind, .success)
                XCTAssertNil(recovery.state.pending["1"])
                XCTAssertEqual(recovery.state.transactionOwners["1"], AppleIAPRecoveryStore.owner(user))
                XCTAssertEqual(api.syncedUsers, [user.userID])
                XCTAssertEqual(store.finishes, 1)
            }
        }
    }

    func testKnownOldAccountTransactionIsNotReplayedByNewAccountEvenOnRestore() async throws {
        let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: other); try await idle(model)
        model.restore(); try await idle(model)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.syncedUsers, ["a"])
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }
    func testForeignRestoreReportsConflictWithOrWithoutCurrentMembership() async throws {
        for active in [false, true] {
            let recovery = try makeStore()
            try recovery.change { $0.transactionOwners["1"] = AppleIAPRecoveryStore.owner(other) }
            let api = IAPAPIStub(); api.membershipActive = active
            let store = IAPStoreStub(); store.hasRecovery = true
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.restoreFromUserAction(); try await idle(model)
            XCTAssertEqual(model.feedback?.kind, .restoreAccountConflict)
            XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.account_conflict"))
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertEqual(recovery.state.transactionOwners["1"], AppleIAPRecoveryStore.owner(other))
            model.configure(user: nil)
        }
    }

    func testMixedRestoreProcessesOwnTransactionWithoutHidingForeignConflict() async throws {
        let recovery = try makeStore()
        let api = IAPAPIStub(); let store = IAPStoreStub()
        try recovery.change {
            $0.transactionOwners["foreign"] = AppleIAPRecoveryStore.owner(other)
            $0.transactionOwners["1"] = AppleIAPRecoveryStore.owner(user)
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        store.recoveryTransactions = [store.transaction(id: "foreign"), store.transaction()]
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(model.feedback?.kind, .restoreAccountConflict)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertEqual(recovery.state.transactionOwners["foreign"], AppleIAPRecoveryStore.owner(other))
        // A new scan must not inherit the previous scan's conflict.
        model.dismissFeedback(); store.recoveryTransactions = []
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        model.configure(user: nil)
    }

    func testForeignRestoreCannotClearAmbiguousPurchaseIntent() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.transactionOwners["1"] = AppleIAPRecoveryStore.owner(other)
            $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, requestFailed: true)
        }
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreAccountConflict)
        XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, true)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.finishes, 0)
        // Switching to the original owner permits normal restoration.
        model.configure(user: other); try await idle(model)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreResult)
        XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, true)
        model.configure(user: nil)
    }

    func testUnknownTransactionRequiresExplicitRestore() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.restore(); try await idle(model)
        XCTAssertEqual(api.syncedUsers, ["a"])
        XCTAssertEqual(store.restores, 1)
        model.configure(user: nil)
    }
    func testUpgradeFromLegacyJSONCanResubscribeWithoutRestoringOrLosingOtherAccounts() async throws {
        let owner = AppleIAPRecoveryStore.owner(user)
        let otherOwner = AppleIAPRecoveryStore.owner(other)
        let key = UUID()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let legacy: [String: Any] = [
            "intents": [owner: ["product": "monthly", "key": key.uuidString, "awaitingApple": true,
                                "createdAt": 0], otherOwner: ["product": "monthly", "key": UUID().uuidString,
                                "awaitingApple": true, "createdAt": 0]],
            "pending": ["orphan": owner, "other-order": otherOwner],
            "transactionOwners": ["expired": owner, "other-paid": otherOwner],
            "tokenOwners": [IAPFixture.token.uuidString: otherOwner]
        ]
        try JSONSerialization.data(withJSONObject: legacy).write(to: url)
        let recovery = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub()
        api.inactiveReadsRemaining = 1
        let store = IAPStoreStub()
        var expired = store.transaction(id: "expired")
        expired.expirationDate = .distantPast
        store.recoveryTransactions = [expired, store.transaction(id: "unclaimed")]
        store.history = .init(complete: true, signedTransactions: ["signed-expired-chain"])
        api.syncResult = .init(syncId: "old-case", environment: "sandbox", transactionId: "expired",
                               status: "processing", finishAllowed: false, fulfillment: nil,
                               retryAfterSeconds: 60, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertNil(recovery.state.pending["orphan"])
        XCTAssertEqual(recovery.state.confirmations["expired"]?.syncID, "old-case")
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-11-20T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertEqual(recovery.state.intents[owner]?.key, key)
        XCTAssertEqual(store.purchases, 0)
        model.dismissFeedback()
        api.preflightResult = nil
        api.syncResult = IAPFixture.result()
        model.buy("monthly"); try await idle(model)
        try await eventually({ model.feedback?.kind == .success }, timeout: 8)
        XCTAssertEqual(api.histories, [store.history, store.history])
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(store.restores, 0)
        let saved = try AppleIAPRecoveryStore(url: url)
        XCTAssertNil(saved.state.intents[owner])
        XCTAssertNotNil(saved.state.intents[otherOwner])
        XCTAssertEqual(saved.state.pending["other-order"], otherOwner)
        XCTAssertEqual(saved.state.transactionOwners["other-paid"], otherOwner)
        XCTAssertEqual(saved.state.tokenOwners[IAPFixture.token.uuidString], owner)
        XCTAssertNil(saved.state.transactionOwners["unclaimed"])
        XCTAssertEqual(saved.state.confirmations["expired"]?.syncID, "old-case")
    }

    func testLiveAppleApprovalStaysWithInitiatingAccountAcrossAccountSwitch() async throws {
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        store.outcome = .pending
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        model.configure(user: other); try await idle(model)
        XCTAssertTrue(model.canPurchase("monthly"))
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.checkoutStage, .approval)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
    }

    func testLateOwnedTransactionRecoversWhileUnknownHistoryAllowsPreflight() async throws {
        for anotherUnknown in [false, true] {
            let recovery = try makeStore(); let api = IAPAPIStub(); let store = IAPStoreStub()
            api.membershipActive = false
            store.hasRecovery = true; store.waitForListener = true
            if anotherUnknown { store.recoveryTransactions = [store.transaction(id: "2")] }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(model.checkoutStage, .idle)
            try recovery.change { $0.transactionOwners["1"] = AppleIAPRecoveryStore.owner(user) }
            for _ in 0..<100 where store.listenerContinuation == nil {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            let listener = try XCTUnwrap(store.listenerContinuation)
            listener.resume()
            for _ in 0..<100 where !store.listenerCompleted {
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            XCTAssertTrue(store.listenerCompleted)
            XCTAssertEqual(store.finishes, 1)
            XCTAssertTrue(recovery.state.pending.isEmpty)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            XCTAssertEqual(model.checkoutStage, .idle)
            XCTAssertTrue(model.canPurchase("monthly"))
            model.configure(user: nil)
        }
    }

    func testUnknownRestoreBatchRetainsConsentAcrossPacingAndPassiveRefresh() async throws {
        let recovery = try makeStore(); let api = IAPAPIStub(); let store = IAPStoreStub()
        api.membershipActive = false
        store.recoveryTransactions = [store.transaction(), store.transaction(id: "2")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertNotNil(recovery.state.pending["2"])
        XCTAssertNil(recovery.state.confirmations["2"], "second POST has not happened yet")
        XCTAssertNil(recovery.state.transactionOwners["2"], "restore consent is not ownership")
        api.syncResult = .init(syncId: "sync-2", environment: "sandbox", transactionId: "2", status: "completed",
                               finishAllowed: true, fulfillment: "expired", retryAfterSeconds: nil, supportReference: nil)
        store.recoveryTransactions = [store.transaction(id: "2")]
        model.refresh(); try await idle(model)
        for _ in 0..<600 {
            if recovery.state.pending.isEmpty { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(api.syncedUsers, [user.userID, user.userID])
        XCTAssertEqual(store.restores, 1)
        XCTAssertEqual(store.finishes, 2)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.purchases, 0)
    }

    func testDeferredUnknownRestoreConsentIsDiscardedOnAccountChange() async throws {
        let recovery = try makeStore(); let api = IAPAPIStub(); let store = IAPStoreStub()
        store.recoveryTransactions = [store.transaction(), store.transaction(id: "2")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        store.recoveryTransactions = [store.transaction(id: "2")]
        model.configure(user: other); try await idle(model)
        model.configure(user: user); try await idle(model)
        try await Task.sleep(nanoseconds: 3_200_000_000)
        XCTAssertEqual(api.syncedUsers, [user.userID], "neither another account nor a new login inherits consent")
        XCTAssertEqual(store.finishes, 1)
        XCTAssertNotNil(recovery.state.pending["2"])
        XCTAssertNil(recovery.state.transactionOwners["2"])
        XCTAssertTrue(model.hasUnresolvedPurchase)
    }

    func testDeferredUnknownRestoreConsentCannotOverrideConfirmedOwner() async throws {
        let recovery = try makeStore(); let api = IAPAPIStub(); let store = IAPStoreStub()
        store.recoveryTransactions = [store.transaction(), store.transaction(id: "2")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.restoreFromUserAction(); try await idle(model)
        try recovery.change { $0.transactionOwners["2"] = AppleIAPRecoveryStore.owner(other) }
        try await Task.sleep(nanoseconds: 3_200_000_000)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(recovery.state.transactionOwners["2"], AppleIAPRecoveryStore.owner(other))
        XCTAssertNotNil(recovery.state.pending["2"])
        XCTAssertTrue(model.hasUnresolvedPurchase)
    }

    func testUnknownRestoredTransactionContinuesPollingUntilConfirmed() async throws {
        let recovery = try makeStore()
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                               finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        api.queryResult = IAPFixture.result()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery,
                                        pollDelay: { _ in 0.03 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.restore(synchronizeWithApple: false); try await idle(model)
        for _ in 0..<100 {
            if store.finishes == 1 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(api.syncedUsers, ["a"])
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testRestoredCheckpointResumesAfterRestartWithoutConfirmedOwner() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/recovery.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.pending["1"] = owner
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        }
        let reloaded = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: reloaded, readInterval: 0)
        model.configure(user: other); try await idle(model)
        XCTAssertTrue(api.resultIDs.isEmpty)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(reloaded.state.pending.isEmpty)
        model.configure(user: nil)
    }

    func testCheckpointCannotOverrideConfirmedTransactionOrTokenOwner() async throws {
        for tokenOwnership in [false, true] {
            let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            let foreignOwner = AppleIAPRecoveryStore.owner(other)
            try recovery.change {
                $0.pending["1"] = owner
                $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
                if tokenOwnership { $0.tokenOwners[IAPFixture.token.uuidString] = foreignOwner }
                else { $0.transactionOwners["1"] = foreignOwner }
            }
            let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.restore(synchronizeWithApple: false); try await idle(model)
            XCTAssertTrue(api.resultIDs.isEmpty)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertEqual(recovery.state.pending["1"], owner)
            model.configure(user: nil)
        }
    }

    func testPendingWithoutCheckpointStillRequiresManualRestore() async throws {
        let recovery = try makeStore()
        try recovery.change { $0.pending["1"] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertTrue(api.resultIDs.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(api.syncedUsers, ["a"])
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testUnownedCheckpointRejectsInvalidConfirmationAndRetainsPending() async throws {
        for mismatch in ["sync", "environment", "transaction", "finish", "missing"] {
            let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            try recovery.change {
                $0.pending["1"] = owner
                $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
            }
            let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
            api.queryResult = .init(syncId: mismatch == "sync" ? "foreign" : "sync",
                environment: mismatch == "environment" ? "production" : "sandbox",
                transactionId: mismatch == "transaction" ? "other" : "1", status: "completed",
                finishAllowed: mismatch != "finish", fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
            if mismatch == "missing" { api.resultError = IAPError.server(404, 42206, nil) }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(api.resultIDs, ["sync"])
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertEqual(recovery.state.pending["1"], owner)
            XCTAssertTrue(recovery.state.transactionOwners.isEmpty)
            XCTAssertTrue(model.hasUnresolvedPurchase)
            model.configure(user: nil)
        }
    }

    func testBatchRecoveryLoadsReadModelsBeforeAndOnceAfterTheBatch() async throws {
        let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub(); let store = IAPStoreStub()
        store.hasRecovery = true
        store.recoveryRepeats = 3
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.syncedUsers.count, 3)
        XCTAssertEqual(api.catalogReads, 2)
        XCTAssertEqual(api.entitlementReads, 2)
        model.configure(user: nil)
    }

    func testLateCatalogAfterAccountSwitchCannotReplaceCurrentOffers() async throws {
        let api = IAPAPIStub(); api.holdCatalog = true
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: try makeStore(), readInterval: 0)
        model.configure(user: user)
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        model.configure(user: other)
        for _ in 0..<100 {
            if api.catalogContinuations[other.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let old = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        let current = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: other.userID))
        current.resume(returning: IAPCatalog(environment: "sandbox", products: [IAPFixture.product]))
        try await idle(model)
        XCTAssertEqual(model.offers.count, 1)
        old.resume(returning: IAPCatalog(environment: "unexpected", products: []))
        for _ in 0..<10 { await Task.yield() }
        XCTAssertEqual(model.offers.count, 1)
        XCTAssertNil(model.message)
        model.configure(user: nil)
    }
    func testOlderConcurrentCatalogCannotOverwriteTransactionRefresh() async throws {
        let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub(); api.holdCatalog = true
        let store = IAPStoreStub(); store.waitForListener = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user)
        for _ in 0..<100 {
            if api.catalogContinuations[user.userID] != nil && store.listenerContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let old = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        let listener = try XCTUnwrap(store.listenerContinuation)
        listener.resume(); store.listenerContinuation = nil
        for _ in 0..<100 {
            if api.catalogReads == 2 && api.catalogContinuations[user.userID] != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let latest = try XCTUnwrap(api.catalogContinuations.removeValue(forKey: user.userID))
        latest.resume(returning: IAPCatalog(environment: "sandbox", products: [IAPFixture.product]))
        for _ in 0..<100 {
            if !model.offers.isEmpty { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        old.resume(returning: IAPCatalog(environment: "unexpected", products: []))
        try await idle(model)
        XCTAssertEqual(model.offers.count, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertNil(model.message)
        model.configure(user: nil)
    }
    func testLateSyncResponseAfterLogoutCannotFinishOrUpdateNewAccount() async throws {
        let api = IAPAPIStub(); api.holdSync = true
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        for _ in 0..<100 {
            if api.continuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertNotNil(api.continuation)
        model.configure(user: other)
        api.continuation?.resume(returning: IAPFixture.result()); api.continuation = nil
        try await idle(model)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(api.syncedUsers, ["a"])
        model.configure(user: nil)
    }
    func testPendingAndCancellationDoNotFinishTransactions() async throws {
        for pending in [true, false] {
            let api = IAPAPIStub(); let store = IAPStoreStub()
            store.outcome = pending ? .pending : .cancelled
            let recovery = try makeStore()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.buy("monthly"); try await idle(model)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertEqual(model.hasUnresolvedPurchase, pending)
            if pending {
                XCTAssertEqual(recovery.state.intents[AppleIAPRecoveryStore.owner(user)]?.approvalPending, true)
            }
            model.configure(user: nil)
        }
    }
    func testManualRestoreResolvesLegacyIntentOnlyWithMatchingFulfilledAppleEntitlement() async throws {
        for scenario in ["granted", "already_granted", "scheduled", "approval", "wrong_chain", "wrong_plan",
                         "web", "inactive", "expired", "processing", "sync_failure", "scan_failure", "recheck"] {
            let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            api.currentPlanID = "1"
            var source = IAPEntitlements.Source(sourceId: "apple-source", provider: scenario == "web" ? "web" : "apple",
                planName: "Monthly", state: "active", active: scenario != "inactive", entitlementExpiresAt: nil,
                autoRenew: true, planId: scenario == "wrong_plan" || scenario == "scheduled" ? "2" : "1",
                originalTransactionId: scenario == "wrong_chain" ? "other-chain" : "chain")
            if scenario == "scheduled" { source.renewalProductId = "monthly" }
            api.membershipSources = [source]
            api.membershipActive = scenario != "inactive"
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            let intent = AppleIAPRecoveryStore.Intent(product: "monthly", key: UUID(), awaitingApple: true,
                approvalPending: scenario == "approval" ? true : nil)
            try recovery.change {
                $0.intents[owner] = intent
                $0.tokenOwners[IAPFixture.token.uuidString] = owner
            }
            var transaction = store.transaction()
            transaction = IAPTransaction(id: transaction.id,
                productID: scenario == "scheduled" ? "previous-product" : "monthly",
                purchaseDate: .distantPast, accountToken: transaction.accountToken, jws: transaction.jws,
                finish: transaction.finish, originalID: "chain")
            store.recoveryTransactions = [transaction]
            api.syncResult = IAPFixture.result(fulfillment: scenario == "expired" ? "expired" : scenario == "granted" ? "granted" : "already_granted")
            if scenario == "processing" {
                api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                    finishAllowed: false, fulfillment: nil, retryAfterSeconds: 60, supportReference: nil)
            }
            if scenario == "sync_failure" { store.restoreError = IAPError.unavailable }
            if scenario == "scan_failure" { store.recoveryError = IAPError.verification }
            model.restore(synchronizeWithApple: scenario != "recheck"); try await idle(model)
            let resolved = ["granted", "already_granted", "scheduled"].contains(scenario)
            XCTAssertEqual(recovery.state.intents[owner] == nil, resolved, scenario)
            XCTAssertEqual(model.hasUnresolvedPurchase, !resolved, scenario)
            if resolved {
                XCTAssertEqual(model.feedback?.kind, .restoreResult, scenario)
                XCTAssertEqual(recovery.state.transactionOwners["1"], owner)
                XCTAssertEqual(recovery.state.tokenOwners[IAPFixture.token.uuidString], owner)
                XCTAssertEqual(store.finishes, 1)
                XCTAssertTrue(recovery.state.pending.isEmpty)
            }
            if scenario == "processing" {
                XCTAssertEqual(recovery.state.pending["1"], owner)
                XCTAssertNotNil(recovery.state.confirmations["1"])
                XCTAssertEqual(store.finishes, 0)
            }
            model.configure(user: nil)
        }
    }

    func testReturnedForeignTokenEndsAttemptWithoutTransferringOrFinishingTransaction() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        api.membershipActive = false
        let owner = AppleIAPRecoveryStore.owner(user), foreignOwner = AppleIAPRecoveryStore.owner(other)
        let foreignToken = UUID()
        try recovery.change { $0.tokenOwners[foreignToken.uuidString] = foreignOwner }
        store.outcome = .success(IAPTransaction(id: "foreign", productID: "monthly", purchaseDate: Date(),
            accountToken: foreignToken, jws: "foreign-signed", finish: { store.finishes += 1 }))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        let intent = try XCTUnwrap(recovery.state.intents[owner])
        XCTAssertFalse(intent.awaitingApple)
        XCTAssertEqual(intent.rejectedTransactionID, "foreign")
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.feedback?.kind, .preflightBlocked)
        XCTAssertEqual(model.feedback?.message, IAPError.ownership.localizedDescription)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertNil(recovery.state.transactionOwners["foreign"])
        XCTAssertEqual(recovery.state.tokenOwners[foreignToken.uuidString], foreignOwner)
        // Retry must still use server preflight, not bypass the conflict.
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "SUBSCRIPTION_ACCOUNT_CONFLICT",
            nextAction: "SWITCH_ACCOUNT", checkedAt: "2026-11-16T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(api.keys, [intent.key, intent.key])
        XCTAssertFalse(model.hasUnresolvedPurchase)
    }

    func testMissingReturnedTokenRequiresRestoreOfExactReceiptEvenWhenAlreadyExpired() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        api.membershipActive = false
        let transaction = IAPTransaction(id: "missing-token", productID: "monthly", purchaseDate: .distantPast,
            accountToken: nil, jws: "signed", finish: { store.finishes += 1 })
        store.outcome = .success(transaction)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(recovery.state.intents[AppleIAPRecoveryStore.owner(user)]?.rejectedTransactionID, "missing-token")
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: transaction.id,
            status: "completed", finishAllowed: true, fulfillment: "expired", retryAfterSeconds: nil, supportReference: nil)
        store.historicalTransactions = [transaction]
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertTrue(store.recoveredPendingIDs.contains(transaction.id))
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 0, "A historical transaction has already been finished")
        XCTAssertNil(recovery.state.intents[AppleIAPRecoveryStore.owner(user)])
        XCTAssertTrue(model.canPurchase("monthly"))
    }

    func testLegacySandboxIntentRecoversWithoutReinstallAndRetainsLateDelivery() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let seeded = try AppleIAPRecoveryStore(url: url)
        let owner = AppleIAPRecoveryStore.owner(user), key = UUID()
        try seeded.change {
            $0.intents[owner] = .init(product: "monthly", key: key, awaitingApple: true)
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
        }
        let recovery = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); api.membershipActive = false
        let store = IAPStoreStub(); store.emptySandboxProof = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(model.hasUnresolvedPurchase, "passive empty scans must not release the attempt")
        XCTAssertEqual(store.emptySandboxReads, 0)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.restores, 1)
        let persisted = try AppleIAPRecoveryStore(url: url)
        XCTAssertEqual(persisted.state.intents[owner]?.key, key)
        XCTAssertEqual(persisted.state.intents[owner]?.awaitingApple, false)
        XCTAssertEqual(persisted.state.tokenOwners[IAPFixture.token.uuidString], owner)
        XCTAssertEqual(store.finishes, 0)
        // Even after release, a delayed transaction is submitted and finished only
        // after the server confirms it for the original owner.
        store.hasRecovery = true
        model.refresh(); try await idle(model)
        XCTAssertEqual(api.syncedUsers, [user.userID])
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(recovery.state.transactionOwners["1"], owner)
    }

    func testLegacySandboxIntentRecoveryFailsClosedForUnsafeEvidence() async throws {
        for scenario in ["no_proof", "sync_failure", "scan_failure", "entitlement_failure", "proof_failure",
                         "production", "active_membership", "approval", "processing", "foreign", "history_changed",
                         "account_changed", "new_approval", "recheck"] {
            let api = IAPAPIStub(); api.membershipActive = false
            let store = IAPStoreStub(); store.emptySandboxProof = true
            let recovery = try makeStore(), owner = AppleIAPRecoveryStore.owner(user)
            let key = UUID()
            try recovery.change { $0.intents[owner] = .init(product: "monthly", key: key, awaitingApple: true) }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            switch scenario {
            case "no_proof": store.emptySandboxProof = false
            case "sync_failure": store.restoreError = IAPError.unavailable
            case "scan_failure": store.recoveryError = IAPError.verification
            case "entitlement_failure": api.entitlementError = IAPError.unavailable
            case "proof_failure": store.emptySandboxError = IAPError.verification
            case "production": api.entitlementEnvironment = "production"
            case "active_membership": api.membershipActive = true
            case "approval": try recovery.change { $0.intents[owner]?.approvalPending = true }
            case "processing":
                try recovery.change {
                    $0.pending["1"] = owner
                    $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
                }
                api.syncResult = IAPFixture.result(state: "processing", allow: false)
            case "foreign":
                try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(self.other) }
                store.hasRecovery = true
            case "history_changed": store.onEmptySandboxProof = { store.historyGeneration += 1 }
            case "account_changed": store.onEmptySandboxProof = { model.configure(user: self.other) }
            case "new_approval": store.onEmptySandboxProof = { try? recovery.change { $0.intents[owner]?.approvalPending = true } }
            default: break
            }
            if scenario == "recheck" { model.restore(synchronizeWithApple: false) }
            else { model.restoreFromUserAction() }
            try await idle(model)
            XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, true, scenario)
            XCTAssertEqual(recovery.state.intents[owner]?.key, key, scenario)
            XCTAssertEqual(store.finishes, 0, scenario)
            XCTAssertEqual(store.purchases, 0, scenario)
            if scenario != "account_changed" { XCTAssertTrue(model.hasUnresolvedPurchase, scenario) }
            model.configure(user: nil)
        }
    }

    func testLegacyFailedRequestRequiresSuccessfulRestoreThenPreservesRetryAndLateDelivery() async throws {
        for scenario in ["success", "expired", "sync_failure", "scan_failure", "entitlement_failure", "recheck", "approval", "legacy", "verification", "processing"] {
            let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            if scenario == "expired" { api.membershipActive = false }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            store.purchaseError = IAPError.verification
            model.buy("monthly"); try await idle(model)
            if scenario != "legacy" && scenario != "verification" {
                // Older builds persisted a thrown StoreKit call as awaiting Apple.
                try recovery.change { $0.intents[owner]?.requestFailed = true }
            }
            let key = try XCTUnwrap(recovery.state.intents[owner]?.key)
            XCTAssertTrue(model.hasUnresolvedPurchase, scenario)
            XCTAssertEqual(model.checkoutStage, .deferred, scenario)
            XCTAssertEqual(model.checkoutNoticeKey, "iap.restore.unconfirmed_request", scenario)
            model.dismissFeedback()
            XCTAssertEqual(model.checkoutNoticeKey, "iap.restore.unconfirmed_request", "Dismissing feedback must not hide recovery guidance")
            if scenario == "approval" { try recovery.change { $0.intents[owner]?.approvalPending = true } }
            if scenario == "sync_failure" { store.restoreError = IAPError.unavailable }
            if scenario == "scan_failure" { store.recoveryError = IAPError.verification }
            if scenario == "entitlement_failure" { api.entitlementError = IAPError.unavailable }
            if scenario == "processing" {
                store.recoveryTransactions = [IAPTransaction(id: "1", productID: "advanced", purchaseDate: .distantPast,
                    accountToken: IAPFixture.token, jws: "signed", finish: {})]
                api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                    finishAllowed: false, fulfillment: nil, retryAfterSeconds: 60, supportReference: nil)
            }
            if scenario == "recheck" { model.restore(synchronizeWithApple: false) }
            else { model.restoreFromUserAction() }
            try await idle(model)
            XCTAssertEqual(model.hasUnresolvedPurchase, !["success", "expired"].contains(scenario), scenario)
            if ["success", "expired", "processing"].contains(scenario) {
                XCTAssertNil(model.checkoutNoticeKey, scenario)
            } else {
                XCTAssertEqual(model.checkoutNoticeKey, scenario == "approval" ? "iap.pending.apple" : "iap.restore.unconfirmed_request", scenario)
            }
            XCTAssertEqual(recovery.state.intents[owner]?.key, key, scenario)
            XCTAssertEqual(recovery.state.tokenOwners[IAPFixture.token.uuidString], owner, scenario)
            XCTAssertEqual(store.finishes, 0, scenario)
            if ["success", "expired"].contains(scenario) {
                XCTAssertEqual(store.restores, 1)
                XCTAssertTrue(model.canPurchase("monthly"))
                // A delayed paid transaction still follows the ordinary recovery path.
                store.recoveryTransactions = [store.transaction()]
                model.restore(); try await idle(model)
                XCTAssertEqual(store.finishes, 1)
                XCTAssertEqual(recovery.state.transactionOwners["1"], owner)
                XCTAssertTrue(recovery.state.pending.isEmpty)
            }
            model.configure(user: nil)
        }
    }

    func testFailedUpgradeRestorePreservesPaidDifferentPlanAndRetryKey() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        api.currentPlanID = "2"
        api.membershipActive = true
        api.membershipSources = [.init(sourceId: "advanced", provider: "apple", planName: "Advanced",
            state: "active", active: true, entitlementExpiresAt: nil, autoRenew: true,
            planId: "2", originalTransactionId: "chain")]
        let intent = AppleIAPRecoveryStore.Intent(product: "monthly", key: UUID(), awaitingApple: true, requestFailed: true)
        let oldIDs = (1...7).map { "earlier-\($0)" }
        try recovery.change {
            $0.intents[owner] = intent
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
            for id in oldIDs {
                $0.pending[id] = owner
                $0.needsSupport[id] = owner
                $0.confirmations[id] = .init(syncID: id, environment: "sandbox")
                $0.supportReasons[id] = IAPSupportReason.accountConflict.rawValue
                $0.supportReferences[id] = "case-\(id)"
            }
        }
        for id in oldIDs {
            var old = IAPSyncResult(syncId: id, environment: "sandbox", transactionId: id, status: "needs_support",
                                    finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: "case-\(id)")
            old.supportReason = IAPSupportReason.accountConflict.rawValue
            api.queryResults[id] = old
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        store.recoveryTransactions = [IAPTransaction(id: "1", productID: "advanced", purchaseDate: .distantPast,
            accountToken: IAPFixture.token, jws: "signed", finish: {}, needsFinish: false, originalID: "chain")]
        api.syncResult = IAPFixture.result(fulfillment: "already_granted")
        model.restore(); try await idle(model)
        XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, false)
        XCTAssertEqual(model.feedback?.message, L10n.text("iap.restore.active_with_history"))
        XCTAssertEqual(model.entitlements?.membership.sources.first?.planId, "2")
        XCTAssertEqual(model.entitlements?.membership.active, true)
        XCTAssertEqual(recovery.state.transactionOwners["1"], owner)
        XCTAssertEqual(recovery.state.intents[owner]?.key, intent.key)
        XCTAssertEqual(Set(recovery.state.pending.keys), Set(oldIDs))
        XCTAssertEqual(Set(recovery.state.supportReferences.keys), Set(oldIDs))
        XCTAssertTrue(model.canPurchase("monthly"))
        store.purchaseError = IAPStoreRequestFailure(underlying: StoreKitError.unknown)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .failure)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(recovery.state.intents[owner]?.key, intent.key)
        XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, false)
        XCTAssertEqual(Set(recovery.state.needsSupport.keys), Set(oldIDs))
        store.purchaseError = nil
        store.outcome = .cancelled
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(api.keys.last, intent.key)
        XCTAssertEqual(recovery.state.transactionOwners["1"], owner)
        model.configure(user: nil)
    }

    func testUnconfirmedNoticeSurvivesReloadAndAccountRoundTripWithoutLeaking() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        let intent = AppleIAPRecoveryStore.Intent(product: "monthly", key: UUID(), awaitingApple: true, requestFailed: true)
        try recovery.change { $0.intents[owner] = intent }
        let otherUser = LoginUser(userID: "other", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        // Re-create the coordinator as happens after a launch, retaining durable recovery state.
        for _ in 0..<2 {
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(model.checkoutNoticeKey, "iap.restore.previous_request")
            XCTAssertTrue(model.canPurchase("monthly"))
            model.configure(user: nil)
            XCTAssertNil(model.checkoutNoticeKey)
            model.configure(user: otherUser); try await idle(model)
            XCTAssertNil(model.checkoutNoticeKey)
            XCTAssertTrue(model.canPurchase("monthly"))
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(model.checkoutNoticeKey, "iap.restore.previous_request")
            XCTAssertEqual(recovery.state.intents[owner]?.key, intent.key)
            XCTAssertEqual(recovery.state.intents[owner]?.awaitingApple, true)
            model.configure(user: nil)
        }
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
    }

    func testStoreKitErrorDiagnosticsIncludeCodesWithoutSensitiveErrorData() {
        let cause = NSError(domain: "ASDErrorDomain", code: 530,
            userInfo: [NSLocalizedDescriptionKey: "secret receipt account", "url": "https://secret.example"])
        let error = StoreKitError.systemError(NSError(domain: "AMSErrorDomain", code: 100,
            userInfo: [NSUnderlyingErrorKey: cause]))
        let fields = IAPStoreErrorDiagnostics.fields(error)
        XCTAssertTrue(fields.contains("category=system"))
        XCTAssertTrue(fields.contains("error1_domain=AMSErrorDomain error1_code=100"))
        XCTAssertTrue(fields.contains("error2_domain=ASDErrorDomain error2_code=530"))
        XCTAssertFalse(fields.contains("secret"))
        XCTAssertFalse(IAPStoreErrorDiagnostics.fields(NSError(domain: "secret-account-domain", code: 1)).contains("secret"))
        XCTAssertTrue(IAPStoreErrorDiagnostics.fields(NSError(domain: "AMSErrorDomain", code: 301, userInfo: ["AMSStatusCode": 504])).contains("http_status=504"))
        XCTAssertTrue(IAPStoreErrorDiagnostics.fields(StoreKitError.networkError(URLError(.timedOut))).contains("error1_code=-1001"))
    }

    func testLateDeliveryFromFailedAttemptKeepsNewRetryApprovalPending() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        defer { model.configure(user: nil) }
        model.configure(user: user); try await idle(model)
        store.purchaseError = IAPStoreRequestFailure(underlying: StoreKitError.unknown)
        model.buy("monthly"); try await idle(model)
        let key = try XCTUnwrap(recovery.state.intents[owner]?.key)
        try recovery.change { $0.intents[owner]?.createdAt = Date().addingTimeInterval(-120) }
        store.transactionDate = Date().addingTimeInterval(-60)

        model.dismissFeedback()
        store.purchaseError = nil
        store.outcome = .pending
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(recovery.state.intents[owner]?.key, key)
        XCTAssertEqual(model.checkoutStage, .approval)
        store.recoveryTransactions = [store.transaction()]
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(recovery.state.intents[owner]?.approvalPending, true)
        XCTAssertEqual(model.checkoutStage, .approval)
        XCTAssertFalse(model.canPurchase("monthly"))
    }

    func testAnOlderCompletedTransactionDoesNotClearPendingApproval() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
            $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true)
        }
        let api = IAPAPIStub(); let store = IAPStoreStub()
        store.hasRecovery = true; store.transactionDate = .distantPast
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }
    func testProcessingPollsResultThenFinishes() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        api.queryResult = IAPFixture.result()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        try await Task.sleep(nanoseconds: 3_200_000_000)
        try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }
    func testProcessingContinuesBeyondFivePollsWithoutBlockingCheckoutOrRepurchasing() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        api.processingResultsRemaining = 6
        api.queryResult = IAPFixture.result()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), pollDelay: { _ in 0.03 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertFalse(model.purchaseInProgress)
        XCTAssertNil(model.feedback)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        model.buy("monthly")
        for _ in 0..<200 {
            if store.finishes == 1 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertGreaterThan(api.resultReads, 5)
        XCTAssertEqual(api.syncedUsers.count, 1, "poll results instead of re-enqueuing fulfillment")
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertGreaterThan(model.accountRefreshRevision, 0)
        model.configure(user: nil)
    }

    func testPersistedConfirmationResumesWithResultReadAfterRestart() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
            $0.pending["1"] = owner
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        }
        let reloaded = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: reloaded, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(reloaded.state.confirmations.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testConfirmationPausesInBackgroundAndResumesOnForeground() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = false
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        api.queryResult = IAPFixture.result()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), pollDelay: { _ in 0.1 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        model.setActive(false)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(api.resultReads, 0)
        XCTAssertEqual(store.finishes, 0)
        store.hasRecovery = true
        model.setActive(true); try await idle(model)
        for _ in 0..<100 {
            if store.finishes == 1 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testRecheckUsesExistingConfirmationWithoutOpeningAppleAuthentication() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertFalse(model.busy, "the existing restore link must remain available during polling")
        XCTAssertEqual(model.checkoutStage, .confirming)
        store.hasRecovery = true; api.queryResult = IAPFixture.result()
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertEqual(api.syncedUsers.count, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testLegacyRecoveryFileWithoutConfirmationFieldsStillLoads() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("legacy.json")
        try Data("{\"tokenOwners\":{},\"transactionOwners\":{},\"intents\":{},\"pending\":{\"1\":\"owner\"},\"needsSupport\":{}}".utf8).write(to: url)
        let recovered = try AppleIAPRecoveryStore(url: url)
        XCTAssertEqual(recovered.state.pending["1"], "owner")
        XCTAssertTrue(recovered.state.confirmations.isEmpty)
        XCTAssertTrue(recovered.state.historicalChecks.isEmpty)
        XCTAssertTrue(recovered.state.supportReferences.isEmpty)
    }

    func testResultEnvironmentCannotChangeBeforeFinish() async throws {
        let recovery = try makeStore(); let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.tokenOwners[IAPFixture.token.uuidString] = owner; $0.pending["1"] = owner
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        }
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.hasRecovery = true
        api.queryResult = .init(syncId: "sync", environment: "production", transactionId: "1", status: "completed", finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testUnchangedProcessingResultsDoNotRewriteRecoveryFile() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, pollDelay: { _ in 0.06 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        let before = try FileManager.default.attributesOfItem(atPath: url.path)[.systemFileNumber] as? NSNumber
        for _ in 0..<100 {
            if api.resultReads >= 3 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertGreaterThanOrEqual(api.resultReads, 3)
        let after = try FileManager.default.attributesOfItem(atPath: url.path)[.systemFileNumber] as? NSNumber
        XCTAssertNotNil(before)
        XCTAssertEqual(before, after, "unchanged polling must not replace the recovery file")
        XCTAssertEqual(model.checkoutStage, .confirming)
        model.configure(user: nil)
    }

    func testSleepingConfirmationDoesNotRetainCoordinator() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        var model: AppleIAPCoordinator? = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model!.configure(user: user); try await idle(model!)
        model!.buy("monthly"); try await idle(model!)
        weak var released = model
        model = nil
        for _ in 0..<20 {
            if released == nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertNil(released)
        XCTAssertEqual(api.resultReads, 0)
    }

    func testSwitchingAccountCancelsScheduledConfirmation() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), pollDelay: { _ in 0.06 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        model.configure(user: other); try await idle(model)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.resultReads, 0)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testUnboundedServerRetryIntervalCannotOverflowTheScheduler() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: Int.max, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .deferred)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testPersistentProcessingHasForegroundBudgetAndManualRecheckResumes() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), pollDelay: { _ in 0.03 }, pollingWindow: 0.05, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        try await Task.sleep(nanoseconds: 140_000_000)
        let reads = api.resultReads
        XCTAssertGreaterThan(reads, 0)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.resultReads, reads, "a permanently processing server cannot cause infinite polling")
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .deferred)
        store.hasRecovery = true; api.queryResult = IAPFixture.result()
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testSandboxRecoverySpacesDifferentTransactionsInsteadOfBurstingSyncPosts() async throws {
        let recovery = try makeStore()
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub(); let store = IAPStoreStub()
        api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        store.recoveryTransactions = [store.transaction(), store.transaction(id: "2")]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.busy)
        XCTAssertEqual(api.syncedUsers.count, 1, "the second new transaction waits off the foreground path")
        XCTAssertEqual(recovery.state.pending.count, 2)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testTwelveHistoricalTransactionsArePacedAndTerminalResultsClearPending() async throws {
        let recovery = try makeStore(); let owner = AppleIAPRecoveryStore.owner(user)
        let api = IAPAPIStub(); let store = IAPStoreStub(); api.membershipActive = false
        try recovery.change { state in
            state.tokenOwners[IAPFixture.token.uuidString] = owner
            for index in 1...12 {
                let id = String(index)
                state.pending[id] = owner
                state.confirmations[id] = .init(syncID: "sync-" + id, environment: "sandbox")
                api.queryResults["sync-" + id] = .init(syncId: "sync-" + id, environment: "sandbox", transactionId: id,
                    status: "completed", finishAllowed: true, fulfillment: index % 2 == 0 ? "expired" : "revoked",
                    retryAfterSeconds: nil, supportReference: nil)
                store.recoveryTransactions.append(store.transaction(id: id))
            }
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery,
            pollDelay: { _ in 0.01 }, readInterval: 0.03)
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.busy, "historical reads must not hold the foreground operation")
        XCTAssertTrue(model.hasUnresolvedPurchase)
        for _ in 0..<500 {
            if !model.hasUnresolvedPurchase { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(store.finishes, 12)
        XCTAssertEqual(api.resultReads, 12, "every queued transaction gets a turn")
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(recovery.state.confirmations.isEmpty)
        XCTAssertEqual(recovery.state.transactionOwners.count, 12, "keep ownership after clearing pending records")
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertNil(model.feedback, "expired history must not announce a new purchase")
        for (previous, next) in zip(api.readTimes, api.readTimes.dropFirst()) {
            XCTAssertGreaterThanOrEqual(next - previous, 0.025, "catalog, entitlement and result reads share a budget")
        }
        model.configure(user: nil)
    }

    func testDeferredRestoreOfSupportCasesDoesNotBlockANewTransaction() async throws {
        let recovery = try makeStore()
        let owner = AppleIAPRecoveryStore.owner(user)
        let api = IAPAPIStub()
        let store = IAPStoreStub()
        let oldIDs = ["old-1", "old-2", "old-3"]
        try recovery.change { state in
            state.tokenOwners[IAPFixture.token.uuidString] = owner
            for id in oldIDs {
                state.pending[id] = owner
                state.needsSupport[id] = owner
                state.confirmations[id] = .init(syncID: id, environment: "sandbox")
                api.queryResults[id] = .init(syncId: id, environment: "sandbox", transactionId: id,
                    status: "needs_support", finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: nil)
            }
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery,
            pollDelay: { _ in 0.04 }, readInterval: 0.03)
        model.configure(user: user)
        defer { model.configure(user: nil) }
        try await idle(model)
        XCTAssertTrue(api.resultIDs.isEmpty)
        model.restore(synchronizeWithApple: false)
        try await idle(model)
        api.syncResult = .init(syncId: "new", environment: "sandbox", transactionId: "4",
            status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        api.queryResults["new"] = .init(syncId: "new", environment: "sandbox", transactionId: "4",
            status: "completed", finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
        store.recoveryTransactions = [store.transaction(id: "4")]
        model.refresh()
        try await idle(model)
        for _ in 0..<150 where store.finishes == 0 { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(Set(api.resultIDs), Set(oldIDs + ["new"]))
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(Set(recovery.state.pending.keys), Set(oldIDs))
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertEqual(store.purchases, 0)
    }

    func testRepeatedRestoreSharesPollingBudgetAndPreservesUnconfirmedHistory() async throws {
        let recovery = try makeStore(); let owner = AppleIAPRecoveryStore.owner(user)
        let api = IAPAPIStub(); let store = IAPStoreStub(); api.membershipActive = false
        try recovery.change { state in
            state.tokenOwners[IAPFixture.token.uuidString] = owner
            for index in 1...12 {
                let id = String(index)
                state.pending[id] = owner
                state.confirmations[id] = .init(syncID: "sync-" + id, environment: "sandbox")
                api.queryResults["sync-" + id] = .init(syncId: "sync-" + id, environment: "sandbox", transactionId: id,
                    status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
                store.recoveryTransactions.append(store.transaction(id: id))
            }
        }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery,
            pollDelay: { _ in 0.03 }, readInterval: 0.03)
        model.configure(user: user); try await idle(model)
        for _ in 0..<2 { model.restore(synchronizeWithApple: false); try await idle(model) }
        for _ in 0..<300 {
            if Set(api.resultIDs).count == 12 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(Set(api.resultIDs).count, 12, "repeated restore must not starve older queued transactions")
        XCTAssertEqual(recovery.state.pending.count, 12, "never erase unpaid/unconfirmed evidence to enable checkout")
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(api.syncedUsers.count, 0)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertFalse(model.busy)
        XCTAssertNil(model.feedback)
        for (previous, next) in zip(api.readTimes, api.readTimes.dropFirst()) {
            XCTAssertGreaterThanOrEqual(next - previous, 0.025)
        }
        model.configure(user: nil)
    }

    func testRestoreRateLimitDefersWithoutFalseFailureAndCanRecoverLater() async throws {
        let recovery = try makeStore(); let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.tokenOwners[IAPFixture.token.uuidString] = owner
            $0.pending["1"] = owner
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        }
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        let readsBefore = api.entitlementReads
        let resultReadsBefore = api.resultReads
        XCTAssertEqual(resultReadsBefore, 1, "restart independently queries durable checkpoints")
        store.hasRecovery = true; api.resultErrorsRemaining = 1
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(api.resultReads, resultReadsBefore + 1)
        XCTAssertEqual(api.entitlementReads, readsBefore, "respect Retry-After instead of requesting during cooldown")
        XCTAssertNil(model.feedback, "a deferred read is not restore failure or restore success")
        XCTAssertFalse(model.busy)
        XCTAssertFalse(model.restoreInProgress)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(store.finishes, 0)
        model.buy("monthly")
        XCTAssertEqual(store.purchases, 0)
        try await Task.sleep(nanoseconds: 1_100_000_000)
        api.queryResult = IAPFixture.result(fulfillment: "expired")
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertEqual(store.restores, 0)
        model.configure(user: nil)
    }

    func testSwitchAccountCancelsWaitingReadWithoutUsingNewAccountBudget() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0.2)
        model.configure(user: user)
        for _ in 0..<100 {
            if api.entitlementReads == 1 { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        model.configure(user: nil)
        try await Task.sleep(nanoseconds: 250_000_000)
        XCTAssertEqual(api.catalogReads, 0, "cancel the previous account's paced catalog read")
        XCTAssertFalse(model.busy)
        XCTAssertTrue(model.offers.isEmpty)
    }

    private func seedCheckpoint(_ recovery: AppleIAPRecoveryStore, historical: Bool = false) throws {
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.pending["1"] = owner
            $0.transactionOwners["1"] = owner
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
            if historical { $0.historicalChecks["1"] = owner }
        }
    }

    func testLegacyExpiredCheckpointRecoveredFromHistoryWithoutRepostingOrFinishingAgain() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery)
        let api = IAPAPIStub(); api.queryResult = IAPFixture.result(fulfillment: "expired"); api.membershipActive = false
        let store = IAPStoreStub(); store.historicalTransactions = [store.transaction()]
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(store.recoveredPendingIDs, ["1"])
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(recovery.state.confirmations.isEmpty)
        XCTAssertTrue(recovery.state.historicalChecks.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertFalse(try XCTUnwrap(model.entitlements).membership.active)
        model.configure(user: nil)
    }

    func testHistoricalCheckpointSurvivesBackgroundAndRestartWithoutStoreKitEnumeration() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/recovery.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        try seedCheckpoint(recovery)
        let api = IAPAPIStub()
        api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                               finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let store = IAPStoreStub(); store.historicalTransactions = [store.transaction()]
        let first = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        first.configure(user: user); try await idle(first)
        XCTAssertEqual(recovery.state.pending.count, 1)
        XCTAssertFalse(first.hasUnresolvedPurchase, "finished historical rechecks must not block new purchases")
        first.setActive(false)
        store.historicalTransactions = []
        api.queryResult = IAPFixture.result(fulfillment: "expired")
        first.setActive(true); try await idle(first)
        // Cooldown may defer the resumed query, but the checkpoint remains independently scheduled.
        first.configure(user: nil)
        let reloaded = try AppleIAPRecoveryStore(url: url)
        let restarted = AppleIAPCoordinator(api: api, store: store, recovery: reloaded, readInterval: 0)
        restarted.configure(user: user); try await idle(restarted)
        XCTAssertTrue(reloaded.state.pending.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertFalse(restarted.hasUnresolvedPurchase)
        restarted.configure(user: nil)
    }

    func testUnknownLegacyCheckpointIsQueriedButNotErasedWithoutStoreKitEvidence() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertEqual(recovery.state.pending.count, 1)
        XCTAssertFalse(model.hasUnresolvedPurchase, "completed delivery is distinct from deferred StoreKit finish")
        XCTAssertEqual(recovery.state.awaitingStoreFinish["1"], AppleIAPRecoveryStore.owner(user))
        XCTAssertFalse(model.canCheckStatus)
        model.checkStatusFromUserAction(); try await idle(model)
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertEqual(store.finishes, 0)
        store.historicalTransactions = [store.transaction()]
        model.refresh(); try await idle(model)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testReceiptlessCheckpointHonorsRateLimitAndRecoversOnManualRestore() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub(); api.resultErrorsRemaining = 1
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertEqual(recovery.state.pending.count, 1)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertNil(model.feedback)
        try await Task.sleep(nanoseconds: 1_100_000_000)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(api.resultReads, 2)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.configure(user: nil)
    }

    func testReceiptlessCheckpointRetains404AndRejectsMismatchedResult() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub(); api.resultError = IAPError.server(404, 42206, nil)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(recovery.state.confirmations["1"]?.syncID, "sync")
        XCTAssertTrue(api.syncedUsers.isEmpty)
        api.resultError = nil
        api.queryResult = .init(syncId: "foreign", environment: "sandbox", transactionId: "1", status: "completed",
                               finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
        model.restore(synchronizeWithApple: false); try await idle(model)
        XCTAssertEqual(recovery.state.pending.count, 1)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testReceiptlessCheckpointsDoNotCrossAccounts() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: other); try await idle(model)
        XCTAssertTrue(api.resultIDs.isEmpty)
        XCTAssertTrue(store.recoveredPendingIDs.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(recovery.state.pending.count, 1)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertTrue(recovery.state.pending.isEmpty)
        model.configure(user: nil)
    }

    func testStoreKitFailureStillQueriesHistoricalCheckpointWithoutFabricatingReceipt() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.recoveryError = IAPError.verification
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultIDs, ["sync"])
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.configure(user: nil)
    }

    func testHistoricalConfirmationDoesNotReplaceAnOpenApplePaymentState() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub()
        api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                               finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, pollDelay: { _ in 0.08 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        api.queryResult = IAPFixture.result(fulfillment: "expired")
        model.buy("monthly")
        for _ in 0..<100 {
            if store.purchaseContinuation != nil { break }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        XCTAssertEqual(store.purchases, 1)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(model.purchaseInProgress)
        XCTAssertEqual(model.checkoutStage, .apple)
        XCTAssertTrue(model.hasUnresolvedPurchase, "the new purchase intent still protects against duplicate payment")
        store.purchaseContinuation?.resume(returning: .cancelled); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testNewUnfinishedPurchaseStillBlocksDuringHistoricalRecheck() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery, historical: true)
        let api = IAPAPIStub()
        api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
                               finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        api.syncResult = .init(syncId: "new-sync", environment: "sandbox", transactionId: "2", status: "processing",
                              finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
        let store = IAPStoreStub(); store.outcome = .success(store.transaction(id: "2"))
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(recovery.state.pending.count, 2)
        XCTAssertNil(recovery.state.historicalChecks["2"])
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(store.purchases, 1)
        model.configure(user: nil)
    }

    func testReceiptlessCompletedWithoutFinishPermissionRemainsPending() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery)
        let api = IAPAPIStub(); api.queryResult = IAPFixture.result(allow: false)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        XCTAssertEqual(recovery.state.pending.count, 1)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        model.configure(user: nil)
    }

    func testSupportStatusCheckResumesSameCaseProcessingAndAutomaticPolling() async throws {
        let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
        let owner = AppleIAPRecoveryStore.owner(user)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let processing = IAPSyncResult(syncId: "sync", environment: "sandbox", transactionId: "1",
            status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        api.queryResult = processing
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery,
                                        pollDelay: { _ in 0.05 }, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 0, "passive support cases do not poll")
        XCTAssertEqual(model.checkoutStage, .idle)
        model.checkStatusFromUserAction(); try await idle(model)
        XCTAssertNil(recovery.state.needsSupport["1"])
        XCTAssertNil(model.supportReference)
        XCTAssertNil(model.supportReason)
        XCTAssertEqual(recovery.state.pending["1"], owner)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        api.queryResult = IAPFixture.result()
        for _ in 0..<100 {
            if recovery.state.awaitingStoreFinish["1"] == owner { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertGreaterThanOrEqual(api.resultReads, 2)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertEqual(store.restores, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        model.configure(user: nil)
    }

    func testStatusCheckCannotClearSupportOnMissingInvalidOrUnavailableResults() async throws {
        for scenario in ["404", "network", "wrong_transaction", "wrong_environment", "wrong_sync", "still_support", "entitlement_failure"] {
            let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            switch scenario {
            case "404": api.resultError = IAPError.server(404, 404, nil)
            case "network": api.resultError = IAPError.unavailable
            case "wrong_transaction", "wrong_environment", "wrong_sync":
                api.queryResult = .init(syncId: scenario == "wrong_sync" ? "other" : "sync",
                    environment: scenario == "wrong_environment" ? "production" : "sandbox",
                    transactionId: scenario == "wrong_transaction" ? "other" : "1", status: "completed",
                    finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
            case "still_support": api.queryResult = IAPFixture.result(state: "needs_support", allow: false)
            default: api.entitlementError = IAPError.unavailable
            }
            model.checkStatusFromUserAction(); try await idle(model)
            XCTAssertTrue(model.hasUnresolvedPurchase, scenario)
            XCTAssertNotNil(recovery.state.confirmations["1"], scenario)
            XCTAssertNotNil(recovery.state.needsSupport["1"], scenario)
            XCTAssertTrue(recovery.state.awaitingStoreFinish.isEmpty, scenario)
            XCTAssertEqual(store.restores, 0, scenario)
            XCTAssertEqual(store.finishes, 0, scenario)
            XCTAssertTrue(api.syncedUsers.isEmpty, scenario)
            model.configure(user: nil)
        }
    }

    func testServerCompletionRetainsFinishCheckpointAcrossRestartAndRevalidatesLateTransaction() async throws {
        for resumedProcessing in [false, true] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/recovery.json")
            let recovery = try AppleIAPRecoveryStore(url: url); try seedUnverifiedSandboxSupport(recovery)
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let first = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            first.configure(user: user); try await idle(first)
            XCTAssertTrue(first.canCheckStatus)
            first.checkStatusFromUserAction(); try await idle(first)
            XCTAssertFalse(first.canCheckStatus)
            XCTAssertFalse(first.hasUnresolvedPurchase)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertEqual(recovery.state.confirmations["1"]?.syncID, "sync")
            first.configure(user: nil)
            let reloaded = try AppleIAPRecoveryStore(url: url)
            XCTAssertEqual(reloaded.state.awaitingStoreFinish["1"], AppleIAPRecoveryStore.owner(user))
            store.hasRecovery = true
            if resumedProcessing {
                api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1",
                    status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 60, supportReference: nil)
            }
            let reads = api.resultReads
            let second = AppleIAPCoordinator(api: api, store: store, recovery: reloaded, readInterval: 0)
            second.configure(user: user); try await idle(second)
            XCTAssertEqual(api.resultReads, reads + 1, "never finish solely from a cached completed result")
            XCTAssertEqual(store.finishes, resumedProcessing ? 0 : 1)
            XCTAssertEqual(second.hasUnresolvedPurchase, resumedProcessing)
            XCTAssertEqual(second.canCheckStatus, resumedProcessing)
            XCTAssertTrue(reloaded.state.awaitingStoreFinish.isEmpty)
            XCTAssertEqual(reloaded.state.pending.isEmpty, !resumedProcessing)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            second.configure(user: nil)
        }
    }

    func testRecoveryCleansOrphanIDAndPreservesPreviousAppleRequest() async throws {
        for approval in [false, true] {
            let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
            let owner = AppleIAPRecoveryStore.owner(user)
            try recovery.change {
                if approval { $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, approvalPending: true) }
                else { $0.pending["another"] = owner }
            }
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            model.checkStatusFromUserAction(); try await idle(model)
            XCTAssertEqual(model.hasUnresolvedPurchase, approval)
            XCTAssertNil(recovery.state.pending["another"])
            XCTAssertTrue(model.canPurchase("monthly"))
            XCTAssertEqual(recovery.state.awaitingStoreFinish["1"], owner)
            XCTAssertEqual(model.checkoutStage, .idle)
            model.configure(user: nil)
        }
    }

    func testStatusCheckAccountChangeDuringEntitlementsCannotUnlockOldCase() async throws {
        let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        api.holdEntitlements = true
        model.checkStatusFromUserAction()
        for _ in 0..<100 {
            if api.entitlementContinuation != nil { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(model.checkingStatus)
        model.configure(user: nil)
        api.holdEntitlements = false
        api.entitlementContinuation?.resume(); api.entitlementContinuation = nil
        try await Task.sleep(nanoseconds: 30_000_000)
        XCTAssertNotNil(recovery.state.needsSupport["1"])
        XCTAssertTrue(recovery.state.awaitingStoreFinish.isEmpty)
        XCTAssertFalse(model.checkingStatus)
        model.configure(user: other); try await idle(model)
        XCTAssertFalse(model.canCheckStatus)
        let reads = api.resultReads
        model.checkStatusFromUserAction(); try await idle(model)
        XCTAssertEqual(api.resultReads, reads)
        model.configure(user: nil)
    }

    func testPersistedIntentCanPreflightAndExplicitRestoreStillSyncsApple() async throws {
        for flag: Bool? in [nil, false, true] {
            let recovery = try makeStore()
            let owner = AppleIAPRecoveryStore.owner(user)
            try recovery.change { $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, approvalPending: flag) }
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(model.checkoutStage, .idle)
            XCTAssertEqual(model.checkoutNoticeKey, "iap.restore.previous_request")
            XCTAssertTrue(model.hasUnresolvedPurchase)
            model.restoreFromUserAction(); try await idle(model)
            XCTAssertEqual(store.restores, 1, "unknown outcomes still require explicit Apple recovery")
            XCTAssertNotNil(recovery.state.intents[owner], "empty history alone cannot discard an ambiguous payment")
            model.configure(user: nil)
        }
    }

    private func eventually(_ condition: () -> Bool, timeout: TimeInterval = 2) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition(), Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(condition())
    }

    private func seedEntitlementRefresh(_ recovery: AppleIAPRecoveryStore, originalID: String? = nil) throws {
        try recovery.change {
            $0.entitlementRefreshes["done"] = .init(owner: AppleIAPRecoveryStore.owner(user), planID: "1",
                productID: "monthly", originalID: originalID, environment: "sandbox")
        }
    }

    func testConfirmedPurchasePersistsReadModelRecoveryBeforeFinishAndRemovesItAfterFreshRights() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        var savedBeforeFinish = false
        store.onFinish = { savedBeforeFinish = recovery.state.entitlementRefreshes["1"]?.productID == "monthly" }
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.02 })
        model.configure(user: user); try await idle(model)
        model.buy("monthly"); try await idle(model)
        XCTAssertTrue(savedBeforeFinish)
        XCTAssertTrue(recovery.state.entitlementRefreshes.isEmpty)
        let reads = api.entitlementReads
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.entitlementReads, reads)
        XCTAssertEqual(model.feedback?.kind, .success)
        XCTAssertEqual(store.finishes, 1)
        model.configure(user: nil)
    }

    func testEntitlementRecoveryMetadataCannotMakePaymentMetadataUnreadable() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data: [String: Any] = ["pending": ["paid": "owner"], "entitlementRefreshes": ["broken": "invalid"]]
        try JSONSerialization.data(withJSONObject: data).write(to: url)
        let recovery = try AppleIAPRecoveryStore(url: url)
        XCTAssertEqual(recovery.state.pending["paid"], "owner")
        XCTAssertTrue(recovery.state.entitlementRefreshes.isEmpty)
    }

    func testEntitlementRetryHonors429RatherThanUsingItsShortRetryTimer() async throws {
        let recovery = try makeStore(); try seedEntitlementRefresh(recovery)
        let api = IAPAPIStub(); api.entitlementError = IAPError.server(429, 42209, 1)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.01 })
        model.configure(user: user); try await idle(model)
        let reads = api.entitlementReads
        api.entitlementError = nil; api.currentPlanID = "1"
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(api.entitlementReads, reads)
        try await eventually({ recovery.state.entitlementRefreshes.isEmpty }, timeout: 2)
        XCTAssertEqual(api.entitlementReads, reads + 1)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertEqual(store.restores, 0)
        model.configure(user: nil)
    }

    func testNetworkRecoveryDuringPurchaseCoalescesWithoutOpeningAnotherPurchase() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); store.holdPurchase = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                       networkRecoveryDelay: 0.01)
        model.configure(user: user); try await idle(model)
        model.buy("monthly")
        try await eventually { store.purchaseContinuation != nil }
        let reads = api.catalogReads
        for _ in 0..<3 { model.connectivityChanged(false); model.connectivityChanged(true) }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.catalogReads, reads)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertTrue(model.busy)
        store.purchaseContinuation?.resume(returning: .cancelled); store.purchaseContinuation = nil
        try await idle(model)
        XCTAssertEqual(api.catalogReads, reads + 1)
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.restores, 0)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testCompletedPurchaseRefreshFailureRecoversWithoutRepeatingPaymentOrFinish() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.04 })
        model.configure(user: user); try await idle(model)
        api.entitlementError = IAPError.unavailable
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .unconfirmed)
        XCTAssertEqual(recovery.state.entitlementRefreshes.count, 1)
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        api.entitlementError = nil
        try await eventually { recovery.state.entitlementRefreshes.isEmpty }
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        XCTAssertNil(model.feedback, "replace the old unconfirmed notice without opening a new dialog")
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(api.syncedUsers.count, 1)
        XCTAssertEqual(store.restores, 0)
        model.configure(user: nil)
    }

    func testCompletedPurchaseOutlastsShortReadWindowThenConverges() async throws {
        let api = IAPAPIStub(); let store = IAPStoreStub(); let recovery = try makeStore()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.05 })
        model.configure(user: user); try await idle(model)
        api.inactiveReadsRemaining = 4
        model.buy("monthly")
        try await eventually({ !model.busy && !model.refreshing }, timeout: 9)
        try await eventually { recovery.state.entitlementRefreshes.isEmpty && model.isCurrentPlan("monthly") }
        XCTAssertEqual(store.purchases, 1)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertEqual(api.syncedUsers.count, 1)
        model.configure(user: nil)
    }

    func testEntitlementRefreshPersistsAndOnlyResolvesMatchingAccountChainOrScheduledChange() async throws {
        for scenario in ["active", "scheduled", "wrong_chain", "wrong_plan", "wrong_environment", "web"] {
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
            let saved = try AppleIAPRecoveryStore(url: url); try seedEntitlementRefresh(saved, originalID: "chain")
            let recovery = try AppleIAPRecoveryStore(url: url)
            let api = IAPAPIStub(); api.currentPlanID = "2"
            api.entitlementError = IAPError.unavailable
            let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                           entitlementRetryDelay: { _ in 0.025 }, entitlementRetryLimit: 2)
            model.configure(user: user); try await idle(model)
            XCTAssertEqual(recovery.state.entitlementRefreshes.count, 1)
            api.entitlementError = nil
            if scenario == "scheduled" { api.membershipSources = [scheduledSource()] }
            else {
                api.membershipSources = [.init(sourceId: "s", provider: scenario == "web" ? "web" : "apple",
                    planName: "Standard", state: "active", active: true, entitlementExpiresAt: nil, autoRenew: nil,
                    planId: scenario == "wrong_plan" ? "2" : "1",
                    originalTransactionId: scenario == "wrong_chain" ? "foreign" : "chain")]
            }
            if scenario == "wrong_environment" { api.entitlementEnvironment = "production" }
            try await Task.sleep(nanoseconds: 180_000_000)
            XCTAssertEqual(recovery.state.entitlementRefreshes.isEmpty, ["active", "scheduled"].contains(scenario), scenario)
            XCTAssertEqual(store.purchases, 0)
            XCTAssertEqual(store.finishes, 0)
            XCTAssertEqual(store.restores, 0)
            XCTAssertTrue(api.syncedUsers.isEmpty)
            XCTAssertFalse(model.hasUnresolvedPurchase)
            model.configure(user: nil)
        }
    }

    func testEntitlementRefreshStopsAtBudgetAndResumesOnForegroundWithoutBlockingCheckout() async throws {
        let recovery = try makeStore(); try seedEntitlementRefresh(recovery)
        let api = IAPAPIStub(); api.membershipActive = false
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.025 }, entitlementRetryLimit: 2)
        model.configure(user: user); try await idle(model)
        try await eventually { api.entitlementReads == 3 }
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.entitlementReads, 3)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(recovery.state.entitlementRefreshes.count, 1)
        model.setActive(false)
        let reads = api.entitlementReads
        api.membershipActive = true; api.currentPlanID = "1"
        try await Task.sleep(nanoseconds: 80_000_000)
        XCTAssertEqual(api.entitlementReads, reads)
        model.setActive(true); try await idle(model)
        XCTAssertTrue(recovery.state.entitlementRefreshes.isEmpty)
        XCTAssertTrue(model.isCurrentPlan("monthly"))
        model.configure(user: nil)
    }

    func testLateEntitlementRefreshCannotClearOldAccountRecordOrPublishIntoNewAccount() async throws {
        let recovery = try makeStore(); try seedEntitlementRefresh(recovery)
        let api = IAPAPIStub(); api.membershipActive = false
        let model = AppleIAPCoordinator(api: api, store: IAPStoreStub(), recovery: recovery, readInterval: 0,
                                       entitlementRetryDelay: { _ in 0.04 })
        model.configure(user: user); try await idle(model)
        api.holdEntitlements = true
        try await eventually { api.entitlementContinuation != nil }
        model.configure(user: nil)
        api.holdEntitlements = false; api.currentPlanID = "1"; api.membershipActive = true
        api.entitlementContinuation?.resume(); api.entitlementContinuation = nil
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertNil(model.entitlements)
        XCTAssertEqual(recovery.state.entitlementRefreshes.count, 1)
        model.configure(user: other); try await idle(model)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(recovery.state.entitlementRefreshes.count, 1, "new account cannot consume old refresh evidence")
        XCTAssertFalse(model.hasUnresolvedPurchase)
        model.configure(user: nil)
    }

    func testNetworkRecoveryDebouncesAndRestartsExhaustedConfirmationWithoutAppleSync() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery)
        let api = IAPAPIStub()
        api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "processing",
            finishAllowed: false, fulfillment: nil, retryAfterSeconds: 1, supportReference: nil)
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, pollingWindow: 0,
                                       readInterval: 0, networkRecoveryDelay: 0.04)
        let network = PassthroughSubject<Bool, Never>()
        model.observeConnectivity(network.eraseToAnyPublisher())
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        let catalogReads = api.catalogReads
        network.send(true) // initial satisfied is not a recovery edge
        try await Task.sleep(nanoseconds: 60_000_000)
        XCTAssertEqual(api.catalogReads, catalogReads)
        api.queryResult = IAPFixture.result()
        for _ in 0..<4 { network.send(false); network.send(true) }
        try await eventually { !model.hasUnresolvedPurchase }
        try await idle(model)
        XCTAssertEqual(api.resultReads, 2)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.purchases, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        let reads = api.resultReads
        network.send(true); network.send(true)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(api.resultReads, reads)
        model.configure(user: nil)
    }

    func testNetworkRecoveryRespectsServerCooldownAndNeverRetriesSupportCases() async throws {
        let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
        let api = IAPAPIStub(); let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       networkRecoveryDelay: 0.01)
        model.configure(user: user); try await idle(model)
        api.entitlementError = IAPError.server(429, 42209, 1)
        model.refresh(); try await idle(model)
        let reads = api.entitlementReads
        api.entitlementError = nil
        model.connectivityChanged(false); model.connectivityChanged(true)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(api.entitlementReads, reads)
        try await eventually({ api.entitlementReads > reads }, timeout: 2)
        try await idle(model)
        XCTAssertEqual(api.resultReads, 0, "network recovery must not auto-retry ownership support cases")
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertNotNil(recovery.state.needsSupport["1"])
        model.configure(user: nil)
    }

    func testForegroundDuring429CooldownReschedulesPendingRecoveryAfterCooldown() async throws {
        let recovery = try makeStore(); try seedCheckpoint(recovery)
        let api = IAPAPIStub(); api.resultErrorsRemaining = 1
        let store = IAPStoreStub()
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0,
                                       networkRecoveryDelay: 0.01)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(api.resultReads, 1)
        XCTAssertTrue(model.hasUnresolvedPurchase)
        model.connectivityChanged(true)
        model.setActive(false); model.setActive(true)
        try await Task.sleep(nanoseconds: 150_000_000)
        XCTAssertEqual(api.resultReads, 1)
        try await eventually({ !model.hasUnresolvedPurchase }, timeout: 2)
        XCTAssertEqual(api.resultReads, 2)
        XCTAssertEqual(store.restores, 0)
        XCTAssertEqual(store.purchases, 0)
        model.configure(user: nil)
    }

    func testNetworkRecoveryIsCancelledInBackgroundOrOnAccountChange() async throws {
        for scenario in ["background", "logout", "offline"] {
            let api = IAPAPIStub(); let store = IAPStoreStub()
            let model = AppleIAPCoordinator(api: api, store: store, recovery: try makeStore(), readInterval: 0,
                                           networkRecoveryDelay: 0.06)
            model.configure(user: user); try await idle(model)
            let reads = api.catalogReads
            model.connectivityChanged(false); model.connectivityChanged(true)
            if scenario == "background" { model.setActive(false) }
            else if scenario == "logout" { model.configure(user: nil) }
            else { model.connectivityChanged(false) }
            try await Task.sleep(nanoseconds: 150_000_000)
            XCTAssertEqual(api.catalogReads, reads, scenario)
            XCTAssertEqual(store.restores, 0)
            model.configure(user: nil)
        }
    }

    func testRecoveryScannerContinuesAfterInvalidItemsAndSkipsOtherProductTypes() async throws {
        let fixtures = IAPStoreStub(); let reader = IAPRecoveryReaderStub()
        reader.entries[.unfinished] = [.unverified, .unrelated, .verified(fixtures.transaction(id: "valid"))]
        reader.entries[.current] = [.verified(fixtures.transaction(id: "valid")), .verified(fixtures.transaction(id: "current"))]
        reader.entries[.history] = [.unverified, .verified(fixtures.transaction(id: "unrequested")), .verified(fixtures.transaction(id: "old"))]
        let store = AppleIAPStore(recoveryReader: reader)
        var received: [IAPTransaction] = []
        do {
            try await store.recover(pendingIDs: ["old"]) { received.append($0) }
            XCTFail("incomplete evidence cannot report successful recovery")
        } catch { XCTAssertTrue(error is IAPError) }
        XCTAssertEqual(received.map(\.id), ["valid", "current", "old"])
        XCTAssertTrue(received.allSatisfy(\.needsFinish), "an incomplete unfinished scan must not pretend transactions finished")
        XCTAssertEqual(fixtures.finishes, 0)
        XCTAssertEqual(reader.phases, [.unfinished, .current, .history])
    }

    func testRecoveryScannerFinishedEvidenceAndCancellation() async throws {
        let fixtures = IAPStoreStub(); let reader = IAPRecoveryReaderStub()
        reader.entries[.unfinished] = [.unrelated]
        reader.entries[.current] = [.verified(fixtures.transaction(id: "current"))]
        reader.entries[.history] = [.verified(fixtures.transaction(id: "old")), .unverified]
        let store = AppleIAPStore(recoveryReader: reader)
        var received: [IAPTransaction] = []
        try await store.recover(pendingIDs: ["old"]) { received.append($0) }
        XCTAssertEqual(received.map(\.id), ["current", "old"])
        XCTAssertTrue(received.allSatisfy { !$0.needsFinish })
        reader.cancelBeforeFirst = true
        received = []
        do {
            try await store.recover(pendingIDs: ["old"]) { received.append($0) }
            XCTFail("cancelled scan must stop")
        } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertTrue(received.isEmpty)
    }

    func testPartialRecoveryDeliversValidTransactionButCannotArchiveUnknownSandboxHistory() async throws {
        let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
        try recovery.change { $0.tokenOwners[IAPFixture.token.uuidString] = AppleIAPRecoveryStore.owner(user) }
        let api = IAPAPIStub()
        api.queryResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1", status: "needs_support",
            finishAllowed: false, fulfillment: nil, retryAfterSeconds: nil, supportReference: "support", supportReason: "OWNERSHIP_UNVERIFIED")
        api.syncResult = .init(syncId: "new", environment: "sandbox", transactionId: "2", status: "completed",
            finishAllowed: true, fulfillment: "granted", retryAfterSeconds: nil, supportReference: nil)
        let store = IAPStoreStub(); let reader = IAPRecoveryReaderStub()
        reader.entries[.unfinished] = [.unverified, .verified(store.transaction(id: "2"))]
        store.recoveryReader = reader; store.emptySandboxProof = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertEqual(store.finishes, 1)
        XCTAssertTrue(model.checkoutReady, "Purchase preflight remains independent of recovery cleanup")
        reader.entries[.unfinished] = [.unverified]
        model.restore(); try await idle(model)
        XCTAssertEqual(model.feedback?.kind, .restoreFailure)
        XCTAssertNotNil(recovery.state.needsSupport["1"])
        XCTAssertTrue(recovery.state.archivedSandboxSupport.isEmpty)
        XCTAssertEqual(store.emptySandboxReads, 0)
        model.configure(user: nil)
    }

    private func seedUnverifiedSandboxSupport(_ recovery: AppleIAPRecoveryStore) throws {
        let owner = AppleIAPRecoveryStore.owner(user)
        try recovery.change {
            $0.pending["1"] = owner
            $0.needsSupport["1"] = owner
            $0.supportReferences["1"] = "support"
            $0.supportReasons["1"] = "OWNERSHIP_UNVERIFIED"
            $0.confirmations["1"] = .init(syncID: "sync", environment: "sandbox")
        }
    }

    func testExplicitRestoreArchivesAbsentUnverifiedSandboxHistoryAndPreservesAudit() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let recovery = try AppleIAPRecoveryStore(url: url)
        try seedUnverifiedSandboxSupport(recovery)
        let api = IAPAPIStub(); api.membershipActive = false
        let store = IAPStoreStub()
        api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
        api.syncResult.supportReason = "OWNERSHIP_UNVERIFIED"
        store.emptySandboxProof = true
        let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
        model.configure(user: user); try await idle(model)
        XCTAssertTrue(model.hasUnresolvedPurchase, "passive refresh must not clear support records")
        XCTAssertEqual(store.emptySandboxReads, 0)
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.restores, 1)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertTrue(recovery.state.pending.isEmpty)
        XCTAssertTrue(recovery.state.confirmations.isEmpty)
        XCTAssertTrue(recovery.state.transactionOwners.isEmpty)
        XCTAssertEqual(store.finishes, 0)
        XCTAssertTrue(api.syncedUsers.isEmpty)
        let archive = try XCTUnwrap(AppleIAPRecoveryStore(url: url).state.archivedSandboxSupport["1"])
        XCTAssertEqual(archive.owner, AppleIAPRecoveryStore.owner(user))
        XCTAssertEqual(archive.confirmation.syncID, "sync")
        XCTAssertEqual(archive.supportReference, "support")
        XCTAssertEqual(archive.supportReason, "OWNERSHIP_UNVERIFIED")
        // New purchases still use the server's ownership decision.
        api.preflightResult = .init(eligibility: .init(allowed: false, reason: "OWNERSHIP_REVIEW_REQUIRED",
            nextAction: "CONTACT_SUPPORT", checkedAt: "2026-11-16T00:00:00Z", validForSeconds: 0), purchaseContext: nil)
        model.buy("monthly"); try await idle(model)
        XCTAssertEqual(api.histories.count, 1)
        XCTAssertEqual(store.purchases, 0)
        // An archived support record never becomes proof of ownership if Apple delivers it again.
        store.hasRecovery = true
        model.refresh(); try await idle(model)
        XCTAssertFalse(model.hasUnresolvedPurchase)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertNil(recovery.owner(of: store.transaction()))
        model.restoreFromUserAction(); try await idle(model)
        XCTAssertEqual(store.restores, 2)
        XCTAssertEqual(model.checkoutStage, .idle)
        XCTAssertTrue(model.canPurchase("monthly"))
        XCTAssertEqual(store.finishes, 0)
        XCTAssertEqual(recovery.state.pending["1"], AppleIAPRecoveryStore.owner(user))
        model.configure(user: nil)
    }

    func testSandboxSupportCleanupFailsClosedAndDoesNotDiscardRealPurchaseEvidence() async throws {
        for scenario in ["no_proof", "sync_failure", "cancelled", "scan_failure", "entitlement_failure", "proof_failure", "server_failure",
                         "production", "known_owner", "conflict", "intent", "history_changed", "account_changed", "recheck", "processing"] {
            let recovery = try makeStore(); try seedUnverifiedSandboxSupport(recovery)
            let api = IAPAPIStub(); let store = IAPStoreStub()
            api.syncResult = IAPFixture.result(state: "needs_support", allow: false)
            api.syncResult.supportReason = "OWNERSHIP_UNVERIFIED"
            store.emptySandboxProof = true
            let owner = AppleIAPRecoveryStore.owner(user)
            if scenario == "production" {
                try recovery.change { $0.confirmations["1"] = .init(syncID: "sync", environment: "production") }
            }
            if scenario == "known_owner" { try recovery.change { $0.transactionOwners["1"] = owner } }
            if scenario == "conflict" {
                api.syncResult.supportReason = "ACCOUNT_OWNERSHIP_CONFLICT"
                try recovery.change { $0.supportReasons["1"] = "ACCOUNT_OWNERSHIP_CONFLICT" }
            }
            if scenario == "intent" {
                try recovery.change { $0.intents[owner] = .init(product: "monthly", key: UUID(), awaitingApple: true, approvalPending: true) }
            }
            let model = AppleIAPCoordinator(api: api, store: store, recovery: recovery, readInterval: 0)
            model.configure(user: user); try await idle(model)
            switch scenario {
            case "no_proof": store.emptySandboxProof = false
            case "sync_failure": store.restoreError = IAPError.unavailable
            case "cancelled": store.restoreError = CancellationError()
            case "scan_failure": store.recoveryError = IAPError.verification
            case "entitlement_failure": api.entitlementError = IAPError.unavailable
            case "proof_failure": store.emptySandboxError = IAPError.verification
            case "server_failure": api.resultError = IAPError.unavailable
            case "history_changed": store.onEmptySandboxProof = { store.historyGeneration += 1 }
            case "account_changed": store.onEmptySandboxProof = { model.configure(user: self.other) }
            case "processing": api.syncResult = .init(syncId: "sync", environment: "sandbox", transactionId: "1",
                status: "processing", finishAllowed: false, fulfillment: nil, retryAfterSeconds: 3, supportReference: nil)
            default: break
            }
            if scenario == "recheck" { model.restore(synchronizeWithApple: false) }
            else { model.restoreFromUserAction() }
            try await idle(model)
            XCTAssertEqual(recovery.state.pending["1"], owner, scenario)
            XCTAssertNotNil(recovery.state.confirmations["1"], scenario)
            XCTAssertTrue(recovery.state.archivedSandboxSupport.isEmpty, scenario)
            XCTAssertEqual(store.finishes, 0, scenario)
            XCTAssertEqual(store.purchases, 0, scenario)
            if scenario != "account_changed" { XCTAssertTrue(model.hasUnresolvedPurchase, scenario) }
            model.configure(user: nil)
        }
    }

    func testRecoveryMetadataSurvivesRestart() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "/state.json")
        let first = try AppleIAPRecoveryStore(url: url)
        let owner = AppleIAPRecoveryStore.owner(user)
        try first.change { $0.tokenOwners[IAPFixture.token.uuidString] = owner }
        let second = try AppleIAPRecoveryStore(url: url)
        XCTAssertEqual(second.owner(of: IAPStoreStub().transaction()), owner)
        XCTAssertNotEqual(owner, AppleIAPRecoveryStore.owner(other))
    }
    func testTransportRefreshesJWTOnceAndDoesNotUseCookies() async throws {
        let auth = RemoteAuthStub()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [RemoteURLProtocolStub.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
        var requests = 0
        RemoteURLProtocolStub.install { request in
            requests += 1
            XCTAssertFalse(request.httpShouldHandleCookies)
            XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
            if requests == 1 {
                return .init(statusCode: 401, data: Data(#"{"code":40101,"data":{"retryable":false}}"#.utf8))
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"environment":"sandbox","products":[]}}"#.utf8))
        }
        let api = AppleIAPAPI(auth: auth, baseURL: URL(string: "https://example.test")!, session: session)
        let catalog = try await api.catalog(for: user)
        XCTAssertTrue(catalog.products.isEmpty)
        XCTAssertEqual(auth.refreshCallCount, 1)
        XCTAssertEqual(requests, 2)
    }
}

private enum IAPFixture {
    static func dateString(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
    static let productJSON: [String: Any] = [
        "productId": "monthly", "productType": "auto_renewable_subscription", "displayName": "Server name",
        "subscriptionGroupId": "group", "period": "P1M", "planId": "1", "creditsPerPeriod": "100",
        "mainCreditsPerPeriod": "90", "bonusCreditsPerPeriod": "10", "entitlementLevel": 0, "purchasable": true
    ]
    static func presentation(order: Int, version: Int = 1) -> [String: Any] {
        ["version": version, "locale": "en", "title": "Server localized title", "sortOrder": order,
         "recommended": true, "recommendationText": "Recommended", "bonusBadgeText": "Bonus 11.11%",
         "subscriptionText": "Auto-renews", "credits": ["mainText": "Server credit text", "validityText": "Current period"],
         "benefits": [["code": "future_benefit", "text": "New server benefit", "tooltip": "Concurrent resources; closing releases a slot"],
                      ["code": "voice_input", "text": "12 minutes per day", "quota": ["limit": 720, "unit": "second", "countMode": "daily"]]]]
    }
    static let token = UUID()
    static let product = IAPProduct(productId: "monthly", productType: "auto_renewable_subscription", displayName: "Monthly", subscriptionGroupId: "group", period: "P1M", creditsPerPeriod: "100.000000", planId: "1", mainCreditsPerPeriod: "90", bonusCreditsPerPeriod: "10", entitlementLevel: 1, purchasable: true, unavailableReason: nil)
    static let storeProduct = IAPStoreProduct(id: "monthly", displayName: "Monthly", subscriptionGroupID: "group", price: 0.99, currency: "CNY")
    static var refundReviewResponse: [String: Any] {
        ["code": 0, "data": ["policyVersion": 1, "consentRevision": "1", "allowed": true,
                             "capPercent": 50, "offsetsEnabled": true, "cases": []]]
    }
    static var preflight: IAPPurchasePreflight {
        .init(eligibility: .init(allowed: true, reason: nil, nextAction: "PURCHASE", checkedAt: "2026-10-28T10:00:00Z", validForSeconds: 60), purchaseContext: context)
    }
    static var context: IAPPurchaseContext { IAPPurchaseContext(contextId: "context", appAccountToken: token, productId: "monthly", environment: "sandbox", expiresAt: "2099-01-01T00:00:00Z") }
    static func result(state: String = "completed", allow: Bool = true, fulfillment: String = "granted") -> IAPSyncResult {
        IAPSyncResult(syncId: "sync", environment: "sandbox", transactionId: "1", status: state, finishAllowed: allow, fulfillment: fulfillment, retryAfterSeconds: nil, supportReference: "support")
    }
}
@MainActor private final class IAPAPIStub: AppleIAPServing {
    var legacyCheckoutDecline = false
    var refundUnavailable = false
    var refundUsers: [String] = []
    var refundChoices: [String: (revision: Int, allowed: Bool)] = [:]
    func refundReview(_ change: IAPRefundChange?, user: LoginUser) async throws -> IAPRefundReview {
        refundUsers.append(user.userID)
        if refundUnavailable { throw IAPError.invalidResponse }
        var choice = refundChoices[user.userID] ?? (revision: 0, allowed: false)
        if case let .consent(value, revision, entryPoint)? = change {
            guard revision == String(choice.revision) else { throw IAPError.invalidResponse }
            if choice.revision == 0 || choice.allowed != value || legacyCheckoutDecline {
                legacyCheckoutDecline = !value && entryPoint == .purchase
                choice = (choice.revision + 1, value)
                refundChoices[user.userID] = choice
            }
        }
        return IAPRefundReview(policyVersion: 1, consentRevision: String(choice.revision), allowed: choice.allowed,
                               capPercent: 50, offsetsEnabled: true, cases: [],
                               checkoutDefaultSelected: legacyCheckoutDecline ? true : nil)
    }
    var catalogProduct = IAPFixture.product
    var catalogEnvironment = "sandbox"
    var additionalProducts: [IAPProduct] = []
    var catalogReads = 0
    var catalogTimes: [TimeInterval] = []
    var catalogError: Error?
    var holdCatalog = false
    var heldCatalogError: Error?
    var catalogContinuations: [String: CheckedContinuation<IAPCatalog, Never>] = [:]
    var contextError: Error?
    var preflightResult: IAPPurchasePreflight?
    var histories: [IAPPurchaseHistory] = []
    var holdPreflight = false
    var preflightContinuation: CheckedContinuation<IAPPurchasePreflight, Never>?
    var keys: [UUID] = []
    var syncResult = IAPFixture.result()
    var syncError: Error?
    var queryResult: IAPSyncResult?
    var processingResultsRemaining = 0
    var resultReads = 0
    var resultIDs: [String] = []
    var resultErrorsRemaining = 0
    var resultError: Error?
    var queryResults: [String: IAPSyncResult] = [:]
    var readTimes: [TimeInterval] = []
    var syncedUsers: [String] = []
    var entitlementReads = 0
    var entitlementError: Error?
    var entitlementEnvironment = "sandbox"
    var holdEntitlements = false
    var entitlementContinuation: CheckedContinuation<Void, Never>?
    var membershipActive = true
    var currentPlanID: String?
    var membershipSources: [IAPEntitlements.Source] = []
    var inactiveReadsRemaining = 0
    var holdSync = false
    var continuation: CheckedContinuation<IAPSyncResult, Never>?
    func catalog(for user: LoginUser) async throws -> IAPCatalog {
        readTimes.append(ProcessInfo.processInfo.systemUptime)
        catalogTimes.append(ProcessInfo.processInfo.systemUptime)
        catalogReads += 1
        if let error = catalogError { throw error }
        if holdCatalog {
            let response = await withCheckedContinuation { catalogContinuations[user.userID] = $0 }
            if let error = heldCatalogError { throw error }
            return response
        }
        return IAPCatalog(environment: catalogEnvironment, products: [catalogProduct] + additionalProducts)
    }
    var employeeActions: [IAPEmployeeAction] = []
    var declinedTrial = false
    func preflight(product: String, key: UUID, history: IAPPurchaseHistory, user: LoginUser, employeeOffer: IAPEmployeeAction?, grantUpgrade: String?, introTrial: Bool?, declineIntroTrial: Bool) async throws -> IAPPurchasePreflight {
        declinedTrial = declineIntroTrial && introTrial == false
        if let employeeOffer { employeeActions.append(employeeOffer) }
        keys.append(key)
        histories.append(history)
        if let error = contextError { throw error }
        if holdPreflight { return await withCheckedContinuation { preflightContinuation = $0 } }
        return preflightResult ?? IAPFixture.preflight
    }
    func sync(jws: String, context: String?, user: LoginUser) async throws -> IAPSyncResult {
        syncedUsers.append(user.userID)
        if let syncError { throw syncError }
        if holdSync { return await withCheckedContinuation { continuation = $0 } }
        return syncResult
    }
    func result(id: String, user: LoginUser) async throws -> IAPSyncResult {
        readTimes.append(ProcessInfo.processInfo.systemUptime)
        resultIDs.append(id)
        resultReads += 1
        if let resultError = resultError { throw resultError }
        if resultErrorsRemaining > 0 { resultErrorsRemaining -= 1; throw IAPError.server(429, 42209, 1) }
        if let result = queryResults[id] { return result }
        if processingResultsRemaining > 0 { processingResultsRemaining -= 1; return syncResult }
        return queryResult ?? syncResult
    }
    func entitlements(for user: LoginUser) async throws -> IAPEntitlements {
        readTimes.append(ProcessInfo.processInfo.systemUptime)
        entitlementReads += 1
        if holdEntitlements { await withCheckedContinuation { entitlementContinuation = $0 } }
        if let error = entitlementError { throw error }
        let active = membershipActive && inactiveReadsRemaining == 0
        if inactiveReadsRemaining > 0 { inactiveReadsRemaining -= 1 }
        return IAPEntitlements(environment: entitlementEnvironment, membership: .init(active: active, effectivePlanName: "Pro", credits: .init(remaining: "100"), sources: membershipSources, effectivePlanId: currentPlanID ?? (syncedUsers.isEmpty ? nil : "1")))
    }
}
@MainActor private final class IAPStoreStub: AppleIAPStoring {
    var historyGeneration = 0
    var emptySandboxProof = false
    var emptySandboxReads = 0
    var emptySandboxError: Error?
    var onEmptySandboxProof: (() -> Void)?
    func emptySandboxHistoryGeneration() async throws -> Int? {
        emptySandboxReads += 1
        if let error = emptySandboxError { throw error }
        let generation = historyGeneration
        onEmptySandboxProof?()
        return emptySandboxProof && !hasRecovery && recoveryTransactions.isEmpty && historicalTransactions.isEmpty ? generation : nil
    }
    var historyReads = 0
    var liveChains: [IAPHistoryChain] = []
    var historyError: Error?
    var history = IAPPurchaseHistory(complete: true, signedTransactions: ["fixture-signed-history"])
    var holdHistory = false
    var purchaseHistoryStore: AppleIAPStore?
    var historyContinuation: CheckedContinuation<IAPHistorySnapshot, Error>?
    func purchaseHistory(groupID: String) async throws -> IAPHistorySnapshot {
        historyReads += 1
        XCTAssertEqual(groupID, "group")
        if let purchaseHistoryStore { return try await purchaseHistoryStore.purchaseHistory(groupID: groupID) }
        if let error = historyError { throw error }
        if holdHistory { return try await withCheckedThrowingContinuation { historyContinuation = $0 } }
        return .init(history: history, generation: historyGeneration, diagnosticChains: liveChains)
    }
    var status: IAPEmployeeRenewal?
    var signedOfferIDs: [String] = []
    func employeeRenewal(productID: String, originalID: String, nextProductID: String) async throws -> IAPEmployeeRenewal {
        guard let status else { throw IAPPreflightIssue.renewalChanged }
        return status
    }
    var storeProducts = [IAPFixture.storeProduct]
    var productReads = 0
    var recoveryReads = 0
    var purchases = 0; var finishes = 0; var restores = 0
    var purchasedIDs: [String] = []
    var onFinish: (() -> Void)?
    var hasRecovery = false
    var recoveryRepeats = 1
    var recoveryTransactions: [IAPTransaction] = []
    var historicalTransactions: [IAPTransaction] = []
    var recoveredPendingIDs = Set<String>()
    var recoveryError: Error?
    var recoveryReader: IAPRecoveryReading?
    var waitForListener = false
    var listenerCompleted = false
    var listenerContinuation: CheckedContinuation<Void, Never>?
    var outcome: IAPStorePurchase?
    var purchaseError: Error?
    var restoreError: Error?
    var onRestore: (() -> Void)?
    var holdPurchase = false
    var purchaseContinuation: CheckedContinuation<IAPStorePurchase, Error>?
    var transactionDate = Date()
    func products(ids: [String]) async throws -> [IAPStoreProduct] { productReads += 1; return storeProducts }
    var introExclusion: String?
    func purchase(quote: IAPStoreProduct, token: UUID, historyGeneration: Int, eligibilityDeadline: TimeInterval, promotion: IAPSignedPromotion?, introEligibilityJws: String?) async throws -> IAPStorePurchase {
        introExclusion = introEligibilityJws
        guard historyGeneration == self.historyGeneration else { throw IAPPreflightIssue.changed }
        if let promotion { signedOfferIDs.append(promotion.id) }
        purchases += 1
        purchasedIDs.append(quote.id)
        if let error = purchaseError { throw error }
        if holdPurchase { return try await withCheckedThrowingContinuation { purchaseContinuation = $0 } }
        return outcome ?? .success(transaction())
    }
    func transaction(id: String = "1") -> IAPTransaction { IAPTransaction(id: id, productID: "monthly", purchaseDate: transactionDate, accountToken: IAPFixture.token, jws: "signed", finish: { self.onFinish?(); self.finishes += 1 }) }
    func restore() async throws {
        restores += 1
        if let error = restoreError { throw error }
        onRestore?()
    }
    func recover(pendingIDs: Set<String>, _ receive: (IAPTransaction) async -> Void) async throws {
        recoveryReads += 1
        recoveredPendingIDs = pendingIDs
        if let reader = recoveryReader {
            try await AppleIAPStore(recoveryReader: reader).recover(pendingIDs: pendingIDs, receive)
            return
        }
        if let error = recoveryError { throw error }
        for item in recoveryTransactions { await receive(item) }
        if hasRecovery { for _ in 0..<recoveryRepeats { await receive(transaction()) } }
        for var item in historicalTransactions where pendingIDs.contains(item.id) {
            item.needsFinish = false
            await receive(item)
        }
    }
    func listen(_ receive: (IAPTransaction) async -> Void) async {
        if waitForListener {
            await withCheckedContinuation { listenerContinuation = $0 }
            await receive(transaction())
            listenerCompleted = true
        }
    }
}

@MainActor private final class IAPRecoveryReaderStub: IAPRecoveryReading {
    var entries: [IAPRecoveryPhase: [IAPRecoveryEntry]] = [:]
    var phases: [IAPRecoveryPhase] = []
    var cancelBeforeFirst = false
    func read(_ phase: IAPRecoveryPhase, receive: (IAPRecoveryEntry) async throws -> Bool) async throws {
        phases.append(phase)
        if cancelBeforeFirst { throw CancellationError() }
        for entry in entries[phase] ?? [] {
            if try await !receive(entry) { break }
        }
    }
}
