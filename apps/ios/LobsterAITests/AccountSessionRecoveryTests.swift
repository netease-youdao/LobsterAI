import XCTest

@MainActor final class AccountSessionRecoveryTests: XCTestCase {
    private let user = LoginUser(userID: "urs-a", ydUserID: "yid-a", phone: nil, nickname: nil, avatarURL: nil)
    private var session: URLSession!
    override func tearDown() {
        session?.invalidateAndCancel()
        RemoteURLProtocolStub.reset()
        super.tearDown()
    }
    private func service(_ store: RecoveryCredentials = RecoveryCredentials(), refresh: RecoveryRefresher? = nil) -> RemoteAuthService {
        session = RemoteURLProtocolStub.session()
        return RemoteAuthService(api: RemoteAPIClient(baseURL: URL(string: "https://example.test")!, session: session),
                                 credentials: store, accountRefresh: refresh)
    }
    private func exchange() -> RemoteURLProtocolStub.Stub {
        .init(statusCode: 200, data: Data(#"{"code":0,"data":{"accessToken":"new-access","refreshToken":"new-refresh","user":{"userId":"1","yid":"yid-a"}}}"#.utf8))
    }
    private func loginFlow(_ store: RecoveryCredentials) -> TeamLogin {
        session = RemoteURLProtocolStub.session()
        return TeamLogin(api: RemoteAPIClient(baseURL: URL(string: "https://example.test")!, session: session),
                         credentials: store)
    }

    func testDailyCheckInFollowsSelectedWorkspaceForBothLoginMethods() {
        for browser in [false, true] {
            var account = user
            account.usesBrowserSession = browser
            XCTAssertTrue(account.supportsDailyCheckIn)
            account.enterpriseID = 42
            XCTAssertFalse(account.supportsDailyCheckIn)
            account.enterpriseID = nil
            XCTAssertTrue(account.supportsDailyCheckIn)
        }
    }

    func testPersonalOnlySkipsSheetAndTeamSelectionUsesFinalCode() async {
        for team in [nil, Int64(21)] {
            let store = RecoveryCredentials()
            let flow = loginFlow(store)
            let done = expectation(description: "identity committed")
            var selections = 0
            var enteringLists: [[Int64]] = []
            RemoteURLProtocolStub.install { request in
                let payload: String
                let mode = team == nil ? "personal" : "enterprise"
                let id = team.map(String.init) ?? "null"
                switch request.url?.path {
                case "/api/auth/callback":
                    payload = #"{"authCode":"first"}"#
                case "/api/enterprise/identities":
                    XCTAssertEqual(request.url?.query, "authCode=first")
                    let list = team == nil ? "[]" : #"[{"enterpriseId":11,"role":"member"},{"enterpriseId":21,"role":"super_admin"}]"#
                    payload = #"{"personal":{"userId":7},"enterprises":\#(list)}"#
                case "/api/enterprise/identity/select":
                    selections += 1
                    let body = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: Any]
                    XCTAssertEqual(body?["accountMode"] as? String, mode)
                    XCTAssertEqual(body?["enterpriseId"] as? Int64, team)
                    XCTAssertEqual(body?["authCode"] as? String, "first")
                    payload = #"{"authCode":"final","accountMode":"\#(mode)","enterpriseId":\#(id)}"#
                case "/api/auth/exchange":
                    let body = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String]
                    XCTAssertEqual(body?["authCode"], "final")
                    payload = #"{"user":{"userId":"7","accountMode":"\#(mode)","enterpriseId":\#(id)},"accessToken":"a","refreshToken":"r"}"#
                default: throw URLError(.badURL)
                }
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":\#(payload)}"#.utf8))
            }
            flow.update = { [weak flow] stage in
                if case .entering(let teams) = stage {
                    enteringLists.append(teams.map(\.id))
                    XCTAssertNil(store.value)
                }
                if case .choosing(let teams) = stage {
                    XCTAssertNotNil(team)
                    XCTAssertEqual(teams.map(\.id), [11, 21])
                    XCTAssertNil(store.value)
                    flow?.choose(99)
                    flow?.choose(team)
                    flow?.choose(nil)
                }
                if case .failed = stage { XCTFail("Unexpected identity failure"); done.fulfill() }
            }
            flow.completed = { selected in
                XCTAssertEqual(selected.enterpriseID, team)
                XCTAssertEqual(store.value?.restoredUser(self.user)?.enterpriseID, team)
                XCTAssertEqual(store.value?.ownerKey, team == nil ? "yid-a" : "yid-a:enterprise:21")
                done.fulfill()
            }
            flow.start(user)
            await fulfillment(of: [done], timeout: 3)
            XCTAssertEqual(selections, 1)
            XCTAssertEqual(enteringLists, team == nil ? [] : [[11, 21]])
            session.invalidateAndCancel()
        }
    }

    func testWorkspaceChoiceKeepsVerifiedAccountUntilSelection() async {
        let provider = RecoveryLoginProvider(user: nil)
        let store = RecoveryCredentials()
        let flow = loginFlow(store)
        let login = LoginClient(provider: provider, teamLogin: flow)
        RemoteURLProtocolStub.install { request in
            let body = request.url?.path == "/api/auth/callback"
                ? #"{"code":0,"data":{"authCode":"first"}}"#
                : #"{"code":0,"data":{"personal":{"userId":7},"enterprises":[{"enterpriseId":42,"role":"member"}]}}"#
            return .init(statusCode: 200, data: Data(body.utf8))
        }
        let offered = expectation(description: "single team still requires choice")
        let observer = login.$teamStage.sink { if case .choosing = $0 { offered.fulfill() } }
        provider.currentUser = user
        NotificationCenter.default.post(name: provider.stateChangeNotifications[0], object: provider)
        login.refreshLoginState()
        await fulfillment(of: [offered], timeout: 3)
        observer.cancel()
        XCTAssertNil(login.currentUser)
        login.leaveFailedTeamLogin()
        login.retryTeamLogin()
        guard case .choosing = login.teamStage else { return XCTFail("Selection should stay open") }
        XCTAssertEqual(provider.currentUser?.userID, user.userID)
        XCTAssertEqual(provider.invalidations, 0)
        XCTAssertNil(store.value)
        XCTAssertTrue(login.requiresMandatoryLogin)
    }

    func testMismatchedSelectionCannotSwitchToAnotherTeamOrPersonal() {
        let selection = TeamSelection(code: "initial", team: 42)
        XCTAssertFalse(selection.matches(.init(authCode: "new", accountMode: .enterprise, enterpriseId: 41)))
        XCTAssertFalse(selection.matches(.init(authCode: "new", accountMode: .personal, enterpriseId: nil)))
    }

    func testBrowserTeamSessionIsScopedToItsOwner() throws {
        let payload = Data(#"{"sub":"9","accountMode":"enterprise","enterpriseId":42}"#.utf8).base64EncodedString()
        let session = try RemoteAuthSession.browserSession(id: "9", access: "header.\(payload).signature", refresh: "r")
        XCTAssertNil(session.restoredUser(user))
        let browser = LoginUser(usesBrowserSession: true, userID: "9", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
        XCTAssertEqual(session.restoredUser(browser)?.enterpriseID, 42)
    }

    func testColdStartRestoresOwnerBeforeObserversRequestCredentials() {
        let store = RecoveryCredentials()
        store.value = .init(ownerKey: "yid-a:enterprise:42", accessToken: "cached", refreshToken: "r")
        let provider = RecoveryLoginProvider(user: user)
        let login = LoginClient(provider: provider, teamLogin: loginFlow(store))
        login.refreshLoginState()
        XCTAssertEqual(login.currentUser?.enterpriseID, 42)
        XCTAssertEqual(login.activeOwner, store.value?.ownerKey)
        XCTAssertNil(login.teamStage)
        login.logout { _ in }
        XCTAssertNil(login.activeOwner)
    }

    func testOldRefreshCannotOverwriteNewTeamOrTriggerAnotherExchange() async {
        let store = RecoveryCredentials()
        store.value = .init(ownerKey: "yid-a", accessToken: "old", refreshToken: "refresh")
        let newSession = RemoteAuthSession(ownerKey: "yid-a:enterprise:42", accessToken: "team", refreshToken: "r")
        session = RemoteURLProtocolStub.session()
        let auth = RemoteAuthService(api: RemoteAPIClient(baseURL: URL(string: "https://example.test")!, session: session),
                                     credentials: store, isActiveOwner: { store.value?.ownerKey == $0 })
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/auth/refresh")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"accessToken":"late","refreshToken":"old"}}"#.utf8))
        }
        let cancelled = expectation(description: "old requests discarded")
        cancelled.expectedFulfillmentCount = 2
        let check: (Result<String, Error>) -> Void = { result in
            guard case .failure(let error) = result else { return XCTFail("Expected cancellation") }
            XCTAssertEqual(error as? AccountSessionRefreshError, .cancelled)
            cancelled.fulfill()
        }
        auth.refreshAccessToken(for: user, completion: check)
        store.value = newSession
        auth.accessToken(for: user, completion: check)
        await fulfillment(of: [cancelled], timeout: 3)
        XCTAssertEqual(store.value?.accessToken, "team")
    }

    func testCachedJWTDoesNotTouchAccountOrNetwork() {
        let store = RecoveryCredentials(); store.value = .init(ownerKey: "yid-a", accessToken: "cached", refreshToken: "refresh")
        let refresh = RecoveryRefresher(); let auth = service(store, refresh: refresh)
        auth.accessToken(for: user) { XCTAssertEqual(try? $0.get(), "cached") }
        XCTAssertEqual(refresh.calls, 0)
    }
    func testBrowserIdentityRestoresOnlyItsOwnBusinessSession() {
        let employee = LoginUser(usesBrowserSession: true, userID: "72", ydUserID: user.ydUserID,
                                 phone: nil, nickname: nil, avatarURL: nil)
        let owner = RemoteAuthService.ownerKey(for: employee)
        XCTAssertNotEqual(owner, RemoteAuthService.ownerKey(for: user))
        let store = RecoveryCredentials()
        store.value = .init(ownerKey: owner, accessToken: "employee-access", refreshToken: "employee-refresh")
        let auth = service(store)
        auth.accessToken(for: employee) { XCTAssertEqual(try? $0.get(), "employee-access") }
    }

    func testMissingBrowserTokensReturnToLoginWithoutTryingPhoneCookies() async {
        let employee = LoginUser(usesBrowserSession: true, userID: "72", ydUserID: user.ydUserID,
                                 phone: nil, nickname: nil, avatarURL: nil)
        let provider = RecoveryLoginProvider(user: employee)
        provider.result = .failure(AccountSessionRefreshError.expired)
        let login = LoginClient(provider: provider)
        session = RemoteURLProtocolStub.session()
        let auth = RemoteAuthService(api: RemoteAPIClient(baseURL: URL(string: "https://example.test")!, session: session),
                                     credentials: RecoveryCredentials(), accountRefresh: login)
        RemoteURLProtocolStub.install { _ in
            XCTFail("A browser identity without tokens must return to sign-in")
            return .init(statusCode: 401, data: Data())
        }
        let expired = expectation(description: "session expired")
        auth.accessToken(for: employee) { result in
            if case .failure(let error) = result { XCTAssertEqual(error as? AccountSessionRefreshError, .expired) }
            else { XCTFail("Expected session expiry") }
            expired.fulfill()
        }
        await fulfillment(of: [expired], timeout: 2)
        XCTAssertTrue(login.requiresMandatoryLogin)
        XCTAssertEqual(provider.invalidations, 1)
    }

    func testNormalJWTRefreshDoesNotRefreshAccount() async {
        let store = RecoveryCredentials(); store.value = .init(ownerKey: "yid-a", accessToken: "old", refreshToken: "refresh")
        let refresh = RecoveryRefresher(); let auth = service(store, refresh: refresh)
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/auth/refresh")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"accessToken":"jwt-new","refreshToken":"refresh-new"}}"#.utf8))
        }
        let done = expectation(description: "jwt")
        auth.refreshAccessToken(for: user) { XCTAssertEqual(try? $0.get(), "jwt-new"); done.fulfill() }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(refresh.calls, 0)
        XCTAssertEqual(store.value?.refreshToken, "refresh-new")
    }
    func testRejectedCallbackRefreshesOnceAndJoinsConcurrentInitialRequests() async {
        let store = RecoveryCredentials(); let refresh = RecoveryRefresher(); let auth = service(store, refresh: refresh)
        var callbacks = 0
        RemoteURLProtocolStub.install { request in
            if request.url?.path == "/api/auth/callback" {
                callbacks += 1
                return .init(statusCode: 200, data: Data((callbacks == 1
                    ? #"{"code":-1,"message":"未获取到有道用户信息"}"#
                    : #"{"code":0,"data":{"authCode":"code"}}"#).utf8))
            }
            XCTAssertEqual(request.url?.path, "/api/auth/exchange")
            return self.exchange()
        }
        let first = expectation(description: "first"), second = expectation(description: "second")
        auth.accessToken(for: user) { XCTAssertEqual(try? $0.get(), "new-access"); first.fulfill() }
        auth.accessToken(for: user) { XCTAssertEqual(try? $0.get(), "new-access"); second.fulfill() }
        await fulfillment(of: [first, second], timeout: 2)
        XCTAssertEqual(callbacks, 2)
        XCTAssertEqual(refresh.calls, 1)
        XCTAssertEqual(store.value?.ownerKey, "yid-a")
    }
    func testRejectedJWTFallsBackToCookieThenPersistentTicket() async {
        let store = RecoveryCredentials(); store.value = .init(ownerKey: "yid-a", accessToken: "old", refreshToken: "old-refresh")
        let refresh = RecoveryRefresher(); let auth = service(store, refresh: refresh)
        var paths = [String](), callbacks = 0
        RemoteURLProtocolStub.install { request in
            let path = request.url!.path; paths.append(path)
            if path == "/api/auth/refresh" { return .init(statusCode: 401, data: Data(#"{"code":40101}"#.utf8)) }
            if path == "/api/auth/callback" {
                callbacks += 1
                return .init(statusCode: 200, data: Data((callbacks == 1 ? #"{"code":-1,"message":"未获取到有道用户信息"}"# : #"{"code":0,"data":{"authCode":"c"}}"#).utf8))
            }
            return self.exchange()
        }
        let done = expectation(description: "recovered")
        auth.refreshAccessToken(for: user) { XCTAssertEqual(try? $0.get(), "new-access"); done.fulfill() }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(paths, ["/api/auth/refresh", "/api/auth/callback", "/api/auth/callback", "/api/auth/exchange"])
        XCTAssertEqual(refresh.calls, 1)
    }
    func testSecondCallbackRejectionStopsWithoutLoop() async {
        let refresh = RecoveryRefresher(); let auth = service(refresh: refresh)
        var count = 0
        RemoteURLProtocolStub.install { _ in
            count += 1
            return .init(statusCode: 200, data: Data(#"{"code":-1,"message":"未获取到有道用户信息"}"#.utf8))
        }
        let done = expectation(description: "rejected")
        auth.accessToken(for: user) { if case .success = $0 { XCTFail() }; done.fulfill() }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(count, 2); XCTAssertEqual(refresh.calls, 1)
    }
    func testServerFailureDoesNotRefreshOrClearLogin() async {
        let refresh = RecoveryRefresher(); let auth = service(refresh: refresh)
        RemoteURLProtocolStub.install { _ in .init(statusCode: 503, data: Data(#"{"code":500,"message":"Unavailable"}"#.utf8)) }
        let done = expectation(description: "failed")
        auth.accessToken(for: user) { if case .success = $0 { XCTFail() }; done.fulfill() }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(refresh.calls, 0)
    }

    func testExchange500CompletesConcurrentCallersWithoutAccountRefreshOrLoop() async {
        let store = RecoveryCredentials(), refresh = RecoveryRefresher()
        let auth = service(store, refresh: refresh)
        var paths: [String] = []
        RemoteURLProtocolStub.install { request in
            paths.append(request.url!.path)
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            let body = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as? [String: String]
            switch request.url?.path {
            case "/api/auth/callback":
                XCTAssertEqual(Set(body?.keys.map { $0 } ?? []), ["source", "username"])
                XCTAssertEqual(body?["source"], "electron")
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"authCode":"one-time-code"}}"#.utf8))
            case "/api/auth/exchange":
                XCTAssertEqual(body, ["authCode": "one-time-code"])
                return .init(statusCode: 500, data: Data(#"{"code":500,"message":"Internal server error","data":null}"#.utf8))
            default: XCTFail("Must not request devices before authentication succeeds"); throw URLError(.badURL)
            }
        }
        let first = expectation(description: "first exchange failure")
        let second = expectation(description: "shared exchange failure")
        let check: (Result<String, Error>) -> Void = { result in
            guard case .failure(let error) = result,
                  case let RemoteAPIError.server(status, code, _, _) = error else { return XCTFail("Expected actual HTTP error") }
            XCTAssertEqual(status, 500)
            XCTAssertEqual(code, 500)
        }
        auth.accessToken(for: user) { check($0); first.fulfill() }
        auth.accessToken(for: user) { check($0); second.fulfill() }
        await fulfillment(of: [first, second], timeout: 2)
        XCTAssertEqual(paths, ["/api/auth/callback", "/api/auth/exchange"])
        XCTAssertEqual(refresh.calls, 0)
        XCTAssertNil(store.value)
    }

    func testProfile500PreservesExistingBusinessJWTWithoutReauthentication() async {
        let store = RecoveryCredentials()
        store.value = .init(ownerKey: "yid-a", accessToken: "cached", refreshToken: "existing-refresh")
        let refresh = RecoveryRefresher(), auth = service(store, refresh: refresh)
        let provider = APIProfileContentProvider(api: RemoteAPIClient(baseURL: URL(string: "https://example.test")!, session: session), auth: auth)
        var paths: [String] = []
        RemoteURLProtocolStub.install { request in
            paths.append(request.url!.path)
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer cached")
            return .init(statusCode: 500, data: Data(#"{"code":500,"message":"Internal server error","data":null}"#.utf8))
        }
        let done = expectation(description: "profile server error")
        provider.fetchProfileContent(for: user) { result in
            if case .success = result { XCTFail("Must not fabricate profile success") }
            done.fulfill()
        }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(paths, ["/api/user/profile-summary"])
        XCTAssertEqual(store.value?.accessToken, "cached")
        XCTAssertEqual(store.value?.refreshToken, "existing-refresh")
        XCTAssertEqual(refresh.calls, 0)
    }

    func testLogoutCompletesWaitersAndLateAccountRefreshCannotSaveTokens() async {
        let store = RecoveryCredentials(), refresh = RecoveryRefresher(); refresh.hold = true
        let auth = service(store, refresh: refresh)
        RemoteURLProtocolStub.install { _ in .init(statusCode: 200, data: Data(#"{"code":-1,"message":"未获取到有道用户信息"}"#.utf8)) }
        let waiting = expectation(description: "refresh entered")
        refresh.started = { waiting.fulfill() }
        let done = expectation(description: "cancelled")
        auth.accessToken(for: user) {
            guard case .failure(let error) = $0 else { XCTFail(); return }
            XCTAssertEqual(error as? AccountSessionRefreshError, .cancelled); done.fulfill()
        }
        await fulfillment(of: [waiting], timeout: 2)
        auth.clearLocalSession()
        refresh.pending?(.success(()))
        await fulfillment(of: [done], timeout: 2)
        XCTAssertNil(store.value)
    }
    func testExplicitExpiryClearsLocalLoginAndShowsPrompt() {
        let provider = RecoveryLoginProvider(user: user)
        let login = LoginClient(provider: provider)
        provider.result = .failure(AccountSessionRefreshError.expired)
        login.refreshAccountSession(for: user) { if case .success = $0 { XCTFail() } }
        XCTAssertNil(login.currentUser)
        XCTAssertTrue(login.isSessionExpired)
        XCTAssertEqual(provider.invalidations, 1)
        XCTAssertEqual(provider.logouts, 0)
    }
    func testNetworkFailureRetainsUserAndNeverInvalidatesLocalSession() {
        let provider = RecoveryLoginProvider(user: user); provider.result = .failure(URLError(.timedOut))
        let login = LoginClient(provider: provider)
        login.refreshAccountSession(for: user) { if case .success = $0 { XCTFail() } }
        XCTAssertNotNil(login.currentUser); XCTAssertFalse(login.isSessionExpired)
        XCTAssertEqual(provider.invalidations, 0)
    }
    func testLateExpiryCannotClearNewlySignedInAccount() {
        let provider = RecoveryLoginProvider(user: user); provider.hold = true
        let login = LoginClient(provider: provider)
        login.refreshAccountSession(for: user) { _ in }
        provider.currentUser = LoginUser(userID: "urs-b", ydUserID: "yid-b", phone: nil, nickname: nil, avatarURL: nil)
        login.login { _ in }
        provider.pending?(.failure(AccountSessionRefreshError.expired))
        XCTAssertEqual(login.currentUser?.ydUserID, "yid-b")
        XCTAssertFalse(login.isSessionExpired)
        XCTAssertEqual(provider.invalidations, 0)
    }
    func testJWTRefreshServerFailureKeepsStoredCredentials() async {
        let store = RecoveryCredentials(); store.value = .init(ownerKey: "yid-a", accessToken: "old", refreshToken: "old-refresh")
        let refresh = RecoveryRefresher(); let auth = service(store, refresh: refresh)
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/auth/refresh")
            return .init(statusCode: 503, data: Data(#"{"code":500}"#.utf8))
        }
        let done = expectation(description: "transient")
        auth.refreshAccessToken(for: user) { if case .success = $0 { XCTFail() }; done.fulfill() }
        await fulfillment(of: [done], timeout: 2)
        XCTAssertEqual(store.value?.refreshToken, "old-refresh")
        XCTAssertEqual(refresh.calls, 0)
    }
    func testLateExpiryAfterManualLogoutDoesNotShowExpiredPrompt() {
        let provider = RecoveryLoginProvider(user: user); provider.hold = true
        let login = LoginClient(provider: provider)
        login.refreshAccountSession(for: user) { _ in }
        login.logout { _ in }
        provider.pending?(.failure(AccountSessionRefreshError.expired))
        XCTAssertFalse(login.isSessionExpired)
        XCTAssertEqual(provider.invalidations, 0)
    }
    func testLogoutDetachesImmediatelyAndIgnoresRefreshAndRepeatedTapsDuringCleanup() {
        let provider = RecoveryLoginProvider(user: user)
        provider.holdLogout = true
        let login = LoginClient(provider: provider)
        login.logout { _ in }
        login.refreshLoginState()
        login.logout { _ in }
        XCTAssertTrue(login.requiresMandatoryLogin)
        XCTAssertNil(login.currentUser)
        XCTAssertTrue(login.isLoggingOut)
        XCTAssertEqual(provider.logouts, 1)
        provider.currentUser = nil
        provider.pendingLogout?(true)
        XCTAssertFalse(login.isLoggingOut)
        XCTAssertTrue(login.requiresMandatoryLogin)
    }

    func testLateLogoutCannotClearNewLoginEvenForTheSameOwner() {
        let provider = RecoveryLoginProvider(user: user)
        provider.holdLogout = true
        let login = LoginClient(provider: provider)
        var cancelled = false
        login.logout { if case .failure(.cancelledOrFailed) = $0 { cancelled = true } }
        login.login { _ in }
        provider.pendingLogout?(true)
        XCTAssertEqual(login.currentUser?.ydUserID, user.ydUserID)
        XCTAssertTrue(cancelled)
    }

    func testMandatoryLoginGateTracksAvailabilitySignInAndAccountClosure() {
        let unavailable = UnavailableLoginProvider()
        let publicClient = LoginClient(provider: unavailable)
        XCTAssertFalse(publicClient.requiresMandatoryLogin)

        let provider = RecoveryLoginProvider(user: nil)
        let client = LoginClient(provider: provider)
        XCTAssertTrue(client.requiresMandatoryLogin)

        client.isAccountClosurePresented = true
        XCTAssertFalse(client.requiresMandatoryLogin)
        client.isAccountClosurePresented = false
        XCTAssertTrue(client.requiresMandatoryLogin)

        provider.currentUser = user
        NotificationCenter.default.post(name: provider.stateChangeNotifications[0], object: provider)
        XCTAssertFalse(client.requiresMandatoryLogin)

        provider.result = .failure(AccountSessionRefreshError.expired)
        client.refreshAccountSession(for: user) { _ in }
        XCTAssertTrue(client.requiresMandatoryLogin)
        XCTAssertTrue(client.isSessionExpired)

        provider.currentUser = user
        NotificationCenter.default.post(name: provider.stateChangeNotifications[0], object: provider)
        XCTAssertFalse(client.requiresMandatoryLogin)
        XCTAssertFalse(client.isSessionExpired)
    }
}

private final class RecoveryCredentials: RemoteAuthSessionStoring {
    var value: RemoteAuthSession?
    func restoredUser(_ account: LoginUser) throws -> LoginUser? { value?.restoredUser(account) }
    func authSession(for ownerKey: String) throws -> RemoteAuthSession? { value?.ownerKey == ownerKey ? value : nil }
    func save(authSession: RemoteAuthSession) throws { value = authSession }
    func clearAuthSession() { value = nil }
}
private final class RecoveryRefresher: AccountSessionRefreshing {
    var calls = 0, hold = false
    var started: (() -> Void)?
    var pending: ((Result<Void, Error>) -> Void)?
    func refreshAccountSession(for user: LoginUser, completion: @escaping (Result<Void, Error>) -> Void) {
        calls += 1
        if hold { pending = completion; started?() } else { completion(.success(())) }
    }
}
private final class RecoveryLoginProvider: LoginProviding {
    var isAvailable = true
    var currentUser: LoginUser?
    let stateChangeNotifications = [Notification.Name("RecoveryLoginProvider." + UUID().uuidString)]
    var result: Result<Void, Error> = .success(())
    var hold = false
    var pending: ((Result<Void, Error>) -> Void)?
    var invalidations = 0, logouts = 0
    var holdLogout = false
    var pendingLogout: ((Bool) -> Void)?
    init(user: LoginUser?) { currentUser = user }
    func login(completion: @escaping (Bool) -> Void) { completion(true) }
    func logout(completion: @escaping (Bool) -> Void) {
        logouts += 1
        if holdLogout { pendingLogout = completion }
        else { currentUser = nil; completion(true) }
    }
    func invalidateLocalSession(completion: @escaping (Bool) -> Void) {
        invalidations += 1
        currentUser = nil
        NotificationCenter.default.post(name: stateChangeNotifications[0], object: self)
        completion(true)
    }
    func refreshAccountSession(completion: @escaping (Result<Void, Error>) -> Void) {
        if hold { pending = completion } else { completion(result) }
    }
}
