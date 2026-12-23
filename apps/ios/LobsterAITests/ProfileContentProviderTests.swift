import XCTest

final class ProfileContentProviderTests: XCTestCase {
    override func tearDown() {
        RemoteURLProtocolStub.reset()
        super.tearDown()
    }

    func testInternationalNumbersAreMaskedInProfileAndDrawer() {
        for (phone, expected) in [
            ("13800138000", "138****8000"), ("+86 13800138000", "+86 138****8000"),
            ("852-51234567", "852-51****67"), ("+85361234567", "+85361****67"),
            ("65-81234567", "65-81****67"), ("886-912345678", "886-91****78"),
            ("+60 123456789", "+60 12****89"), ("60-1123456789", "60-11****89"),
            ("81234567", "81****67")
        ] {
            let user = LoginUser(userID: "test", ydUserID: nil, phone: phone, nickname: nil, avatarURL: nil)
            XCTAssertEqual(user.maskedDisplayName, expected)
            let content = APIProfileContentProvider.makeContent(
                from: ProfileSummaryResponse(nickname: phone, totalCreditsRemaining: nil), user: user
            )
            XCTAssertEqual(content.identity.displayName, expected)
        }
        XCTAssertEqual(LoginUser.maskPhoneNumber(in: "Tester"), "Tester")
        XCTAssertEqual(LoginUser.maskPhoneNumber(in: "12345678"), "12345678")
    }

    func testProfileKeepsServerNamePrecedenceAndDoesNotTreatNumericIDsAsPhones() {
        let user = LoginUser(userID: "test", ydUserID: nil, phone: "13800138000", nickname: "Cached", avatarURL: nil)
        func displayed(_ nickname: String?) -> String {
            APIProfileContentProvider.makeContent(
                from: ProfileSummaryResponse(nickname: nickname, totalCreditsRemaining: nil), user: user
            ).identity.displayName
        }
        XCTAssertEqual(displayed("13800138000"), "138****8000")
        XCTAssertEqual(displayed("  "), "Cached")
        XCTAssertEqual(displayed("  New  "), "New")
        XCTAssertEqual(displayed("6512345678"), "6512345678")
        XCTAssertEqual(displayed("852123456789"), "852123456789")
    }

    func testInternationalLocalNumberIsMaskedWhenServerOmitsDialingCode() {
        let user = LoginUser(userID: "test", ydUserID: nil, phone: "852-51234567", nickname: nil, avatarURL: nil)
        let content = APIProfileContentProvider.makeContent(
            from: ProfileSummaryResponse(nickname: "51234567", totalCreditsRemaining: nil), user: user
        )
        XCTAssertEqual(content.identity.displayName, "51****67")
    }

    func testProfileLoadErrorDoesNotShowServerMessage() {
        let error = RemoteAPIError.server(
            status: 503,
            code: -1,
            message: "未获取到有道用户信息",
            details: nil
        )

        XCTAssertNotEqual(
            ProfileLoadErrorPresentation.localizedMessage(for: error),
            error.localizedDescription
        )
    }

    func testTeamBalanceUsesMemberQuotaAndServerPermissions() {
        let completed = expectation(description: "team profile")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/user/profile")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            return .init(statusCode: 200, data: Data("""
            {"code":0,"data":{"nickname":"A","totalCreditsRemaining":999,"enterpriseContext":{
              "enterpriseId":42,"enterpriseName":"Studio","role":"super_admin",
              "permissions":{"manageEnterprise":false},"memberQuota":{"limit":8000,"remaining":125}
            }}}
            """.utf8))
        }
        let provider = APIProfileContentProvider(
            api: RemoteAPIClient(baseURL: URL(string: "https://profile.test")!, session: RemoteURLProtocolStub.session()),
            auth: RemoteAuthStub())
        var user = RemoteTestFixture.user
        user.enterpriseID = 42
        provider.fetchProfileContent(for: user) { result in
            let content = try? result.get()
            XCTAssertEqual(content?.creditsBalance, "125")
            XCTAssertEqual(content?.team?.identity.name, "Studio")
            XCTAssertEqual(content?.team?.canManage, false)
            XCTAssertNil(content?.team?.portalURL(.console))
            completed.fulfill()
        }
        wait(for: [completed], timeout: 2)
    }

    func testFetchesProfileSummaryAndBuildsIdentityPresentation() throws {
        let completed = expectation(description: "profile summary loaded")
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/user/profile-summary")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer access-token")
            return .init(statusCode: 200, data: Data("""
            {
              "code": 0,
              "message": "success",
              "data": {
                "id": 1,
                "nickname": "测试用户",
                "avatarUrl": null,
                "totalCreditsRemaining": 5300.5,
                "creditItems": [
                  {
                    "type": "subscription",
                    "label": "基础版",
                    "labelEn": "Basic",
                    "creditsRemaining": 5000.5,
                    "expiresAt": "2026-10-01T00:00:00"
                  }
                ]
              }
            }
            """.utf8))
        }
        let auth = RemoteAuthStub()
        let provider = APIProfileContentProvider(
            api: RemoteAPIClient(
                baseURL: URL(string: "https://profile.test")!,
                session: RemoteURLProtocolStub.session()
            ),
            auth: auth
        )

        provider.fetchProfileContent(for: RemoteTestFixture.user) { result in
            switch result {
            case .success(let content):
                XCTAssertEqual(content.identity.displayName, "测试用户")
                XCTAssertEqual(content.creditsBalance, "5,300.5")
            case .failure(let error):
                XCTFail("Expected profile content, got \(error)")
            }
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
        XCTAssertEqual(auth.accessTokenCallCount, 1)
        XCTAssertEqual(auth.refreshCallCount, 0)
    }

    func testRefreshesExpiredAccessTokenOnce() {
        let completed = expectation(description: "profile summary retried")
        var requestCount = 0
        RemoteURLProtocolStub.install { request in
            requestCount += 1
            if requestCount == 1 {
                return .init(
                    statusCode: 401,
                    data: Data("{\"code\":40100,\"message\":\"expired\",\"data\":null}".utf8)
                )
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            return .init(statusCode: 200, data: Data("""
            {"code":0,"data":{"nickname":null,"avatarUrl":null,"totalCreditsRemaining":0,"creditItems":[]}}
            """.utf8))
        }
        let auth = RemoteAuthStub()
        let provider = APIProfileContentProvider(
            api: RemoteAPIClient(
                baseURL: URL(string: "https://profile.test")!,
                session: RemoteURLProtocolStub.session()
            ),
            auth: auth
        )

        provider.fetchProfileContent(for: RemoteTestFixture.user) { result in
            XCTAssertEqual(try? result.get().identity.displayName, RemoteTestFixture.user.displayName)
            completed.fulfill()
        }

        wait(for: [completed], timeout: 1)
        XCTAssertEqual(requestCount, 2)
        XCTAssertEqual(auth.refreshCallCount, 1)
    }

    func testProfileSummaryWithoutCreditsKeepsBalanceUnavailable() {
        let user = RemoteTestFixture.user
        let content = APIProfileContentProvider.makeContent(
            from: ProfileSummaryResponse(nickname: nil, totalCreditsRemaining: nil),
            user: user
        )
        XCTAssertNil(content.creditsBalance)
        XCTAssertNil(content.identity.avatarURL)
    }

    func testProfileSummaryResolvesAvatarURLWithUserFallback() {
        let fallbackURL = URL(string: "https://cdn.example.com/login-avatar.png")!
        let userWithAvatar = LoginUser(
            userID: "user-1",
            ydUserID: "yd-1",
            phone: "13800138000",
            nickname: "Tester",
            avatarURL: fallbackURL
        )

        let fromSummary = APIProfileContentProvider.makeContent(
            from: ProfileSummaryResponse(
                nickname: "Tester",
                avatarUrl: " https://cdn.example.com/profile-avatar.png ",
                totalCreditsRemaining: nil
            ),
            user: userWithAvatar
        )
        XCTAssertEqual(fromSummary.identity.avatarURL, URL(string: "https://cdn.example.com/profile-avatar.png"))

        let fromFallback = APIProfileContentProvider.makeContent(
            from: ProfileSummaryResponse(
                nickname: "Tester",
                avatarUrl: "file:///invalid",
                totalCreditsRemaining: nil
            ),
            user: userWithAvatar
        )
        XCTAssertEqual(fromFallback.identity.avatarURL, fallbackURL)
    }
    func testLegacyUnauthorizedAndBusiness401RefreshOnlyOnce() {
        for code in [-1, 401] {
            let done = expectation(description: "legacy rejection is bounded")
            var count = 0
            RemoteURLProtocolStub.install { _ in
                count += 1
                return .init(statusCode: 200, data: Data("{\"code\":\(code),\"message\":\"未登录\",\"data\":null}".utf8))
            }
            let auth = RemoteAuthStub()
            let provider = APIProfileContentProvider(api: RemoteAPIClient(baseURL: URL(string: "https://profile.test")!,
                session: RemoteURLProtocolStub.session()), auth: auth)
            provider.fetchProfileContent(for: RemoteTestFixture.user) { result in
                if case .success = result { XCTFail("Must not fabricate a profile on rejection") }
                done.fulfill()
            }
            wait(for: [done], timeout: 2)
            XCTAssertEqual(count, 2)
            XCTAssertEqual(auth.refreshCallCount, 1)
        }
    }

    func testServerAndUnrelatedBusinessErrorsNeverRefreshAuthentication() {
        for (status, message) in [(503, "未登录"), (200, "service failure")] {
            let done = expectation(description: "server failure")
            RemoteURLProtocolStub.install { _ in
                .init(statusCode: status, data: try JSONSerialization.data(withJSONObject:
                    ["code": -1, "message": message, "data": NSNull()]))
            }
            let auth = RemoteAuthStub()
            let provider = APIProfileContentProvider(api: RemoteAPIClient(baseURL: URL(string: "https://profile.test")!,
                session: RemoteURLProtocolStub.session()), auth: auth)
            provider.fetchProfileContent(for: RemoteTestFixture.user) { result in
                if case .success = result { XCTFail("Must preserve failure") }
                done.fulfill()
            }
            wait(for: [done], timeout: 2)
            XCTAssertEqual(auth.refreshCallCount, 0)
        }
    }

    func testLegacyRejectionRecoversAndParsesNewSummaryFields() {
        let done = expectation(description: "legacy rejection recovers")
        var count = 0
        RemoteURLProtocolStub.install { request in
            count += 1
            if count == 1 { return .init(statusCode: 200, data: Data(#"{"code":-1,"message":"未登录","data":null}"#.utf8)) }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"nickname":"Updated","totalCreditsRemaining":0,"subscriptionProvider":"apple","hasAppleSubscription":true,"appleSubscriptionManagementUrl":"https://apps.apple.com/account/subscriptions","canCancelLegacySubscription":false,"appleRenewalDate":"2026-11-01T00:00:00Z","creditItems":[{"type":"subscription","creditsRemaining":0}]}}"#.utf8))
        }
        let provider = APIProfileContentProvider(api: RemoteAPIClient(baseURL: URL(string: "https://profile.test")!,
            session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
        provider.fetchProfileContent(for: RemoteTestFixture.user) { result in
            XCTAssertEqual(try? result.get().identity.displayName, "Updated")
            XCTAssertEqual(try? result.get().creditsBalance, "0")
            done.fulfill()
        }
        wait(for: [done], timeout: 2)
        XCTAssertEqual(count, 2)
    }

    func testUsageBalanceSupersedesInFlightProfileResponse() {
        let provider = DeferredProfileProvider()
        let model = ProfileViewModel(provider: provider)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        model.updateCreditsBalance(Decimal(string: "15560.12")!, for: RemoteTestFixture.user)
        provider.callbacks[0](.success(ProfileContent(navigationTitle: "My", identity: .init(displayName: "updated", avatarText: ""), creditsBalance: "4,560.12")))
        let completed = expectation(description: "older profile response")
        DispatchQueue.main.async { completed.fulfill() }
        wait(for: [completed], timeout: 2)
        XCTAssertEqual(model.content.creditsBalance, "15,560.12")
        XCTAssertEqual(model.content.identity.displayName, "updated")
        model.reset()
        model.updateCreditsBalance(100, for: RemoteTestFixture.user)
        XCTAssertNil(model.content.creditsBalance)
    }

    func testProfileReentryRefreshesSuccessfullyLoadedBalance() {
        let provider = DeferredProfileProvider()
        let model = ProfileViewModel(provider: provider)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        provider.callbacks[0](.success(.empty))
        let completed = expectation(description: "initial load")
        DispatchQueue.main.async { completed.fulfill() }
        wait(for: [completed], timeout: 2)
        model.refresh(for: RemoteTestFixture.user)
        XCTAssertEqual(provider.callbacks.count, 2)
    }

    func testEntitlementRefreshDuringLoadRunsOneFollowupAndPublishesLatestBalance() {
        let provider = DeferredProfileProvider()
        let model = ProfileViewModel(provider: provider)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        model.refreshAfterEntitlementChange()
        model.refreshAfterEntitlementChange()
        XCTAssertEqual(provider.callbacks.count, 1)
        provider.callbacks[0](.success(.empty))
        let first = expectation(description: "followup starts")
        DispatchQueue.main.async { first.fulfill() }
        wait(for: [first], timeout: 2)
        XCTAssertEqual(provider.callbacks.count, 2)
        let latest = ProfileContent(navigationTitle: "", identity: .init(displayName: "", avatarText: ""), creditsBalance: "5,500")
        provider.callbacks[1](.success(latest))
        let second = expectation(description: "latest balance published")
        DispatchQueue.main.async { second.fulfill() }
        wait(for: [second], timeout: 2)
        XCTAssertEqual(model.content.creditsBalance, "5,500")
        XCTAssertEqual(provider.callbacks.count, 2)
    }

    func testResetCancelsQueuedEntitlementRefreshAndDiscardsOldSummary() {
        let provider = DeferredProfileProvider()
        let model = ProfileViewModel(provider: provider)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        model.refreshAfterEntitlementChange()
        model.reset()
        provider.callbacks[0](.success(ProfileContent(navigationTitle: "", identity: .init(displayName: "old", avatarText: ""), creditsBalance: "100")))
        let completed = expectation(description: "old callback ignored")
        DispatchQueue.main.async { completed.fulfill() }
        wait(for: [completed], timeout: 2)
        XCTAssertEqual(provider.callbacks.count, 1)
        XCTAssertNil(model.content.creditsBalance)
        XCTAssertFalse(model.isLoading)
    }

    func testProfileRetryOnReentryAndDuplicateLoadCoalescing() {
        let provider = DeferredProfileProvider()
        let model = ProfileViewModel(provider: provider)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        model.load()
        XCTAssertEqual(provider.callbacks.count, 1)
        provider.callbacks[0](.failure(URLError(.timedOut)))
        let failed = expectation(description: "failure published")
        DispatchQueue.main.async { failed.fulfill() }
        wait(for: [failed], timeout: 2)
        XCTAssertNotNil(model.errorMessage)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        XCTAssertEqual(provider.callbacks.count, 2)
        provider.callbacks[1](.success(.empty))
        let loaded = expectation(description: "success published")
        DispatchQueue.main.async { loaded.fulfill() }
        wait(for: [loaded], timeout: 2)
        XCTAssertNil(model.errorMessage)
        model.loadIfNeeded(for: RemoteTestFixture.user)
        XCTAssertEqual(provider.callbacks.count, 2)
    }

}

private final class DeferredProfileProvider: ProfileContentProviding {
    var callbacks: [(Result<ProfileContent, Error>) -> Void] = []
    func fetchProfileContent(for user: LoginUser, completion: @escaping (Result<ProfileContent, Error>) -> Void) {
        callbacks.append(completion)
    }
}
