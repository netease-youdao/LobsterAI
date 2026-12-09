import XCTest

final class AccountClosureTests: XCTestCase {
    func testLobsterReasonsAndUnknownStatus() throws {
        XCTAssertNil(try LobsterClosureEligibility(credits: 0, status: "free").reasonKey)
        XCTAssertEqual(try LobsterClosureEligibility(credits: 1, status: "free").reasonKey, "closure.lobster_credits_reason")
        XCTAssertEqual(try LobsterClosureEligibility(credits: 0, status: "active").reasonKey, "closure.lobster_subscription_reason")
        XCTAssertEqual(try LobsterClosureEligibility(credits: 1, status: "active").reasonKey, "closure.lobster_both_reason")
        XCTAssertThrowsError(try LobsterClosureEligibility(credits: 0, status: "unknown"))
        XCTAssertThrowsError(try LobsterClosureEligibility(credits: -1, status: "free"))
    }

    func testLobsterRestrictionDoesNotInventOtherProductReasons() {
        let provider = ClosureLoginStub()
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, done in
            done(.success(try! LobsterClosureEligibility(credits: 1, status: "active")))
        })
        model.load(); model.accepted = true; model.submit()
        XCTAssertEqual(model.phase, .blocked)
        XCTAssertFalse(model.sharedAccountBlocked)
        XCTAssertEqual(provider.closeCalls, 0)
        XCTAssertEqual(provider.logoutCalls, 0)
    }

    func testFinalRecheckBlocksNewCreditsAndFailures() {
        for fails in [false, true] {
            let provider = ClosureLoginStub()
            let client = LoginClient(provider: provider)
            var calls = 0
            let model = AccountClosureModel(client: client, fetchEligibility: { _, done in
                calls += 1
                if calls == 2 && fails { done(.failure(AccountClosureError.unavailable)) }
                else { done(.success(try! LobsterClosureEligibility(credits: calls == 1 ? 0 : 1, status: "free"))) }
            })
            model.load(); model.accepted = true; model.submit()
            XCTAssertEqual(calls, 2)
            XCTAssertEqual(provider.closeCalls, 0)
            XCTAssertEqual(model.phase, fails ? .ready : .blocked)
        }
    }

    func testPendingFinalCheckPreventsDuplicatesAndAccountSwitch() {
        let provider = ClosureLoginStub()
        let client = LoginClient(provider: provider)
        var calls = 0
        var pending: ((Result<LobsterClosureEligibility, Error>) -> Void)?
        let model = AccountClosureModel(client: client, fetchEligibility: { _, done in
            calls += 1
            if calls == 1 { done(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) }
            else { pending = done }
        })
        model.load(); model.accepted = true; model.submit(); model.submit()
        XCTAssertEqual(calls, 2)
        XCTAssertEqual(provider.closeCalls, 0)
        provider.currentUser = LoginUser(userID: "other", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
        client.refreshLoginState()
        pending?(.success(try! LobsterClosureEligibility(credits: 0, status: "free")))
        XCTAssertEqual(provider.closeCalls, 0)
        XCTAssertEqual(model.phase, .failed)
    }

    func testRiskListUsesServerNamesAndTips() throws {
        let risks = try AccountClosureRisk.decodeList(Data(#"{"code":0,"data":[{"name":"词典","tips":["会员权益"],"icon":"https://example.com/icon.png"},{"name":"耳机","tips":[]}]}"#.utf8))
        XCTAssertEqual(risks.first?.name, "词典")
        XCTAssertEqual(risks.first?.tips, ["会员权益"])
        XCTAssertEqual(risks.first?.iconURL?.absoluteString, "https://example.com/icon.png")
        XCTAssertNil(risks.last?.iconURL)
    }

    func testMalformedOptionalIconPreservesRiskText() throws {
        let data = Data(#"{"code":0,"data":[{"name":"词典","tips":["会员权益"],"icon":{}}]}"#.utf8)
        let risk = try XCTUnwrap(AccountClosureRisk.decodeList(data).first)
        XCTAssertNil(risk.iconURL)
        XCTAssertEqual(risk.tips, ["会员权益"])
    }

    func testFailedOrEmptyRiskResponsePreventsSubmission() {
        for body in [#"{"code":0,"data":[]}"#, #"{"code":10001,"data":[{"name":"词典","tips":[]}]}"#,
                     #"{"code":0,"data":{"balance":0}}"#, #"{"data":[]}"#] {
            let provider = ClosureLoginStub()
            provider.check = Data(body.utf8)
            let model = AccountClosureModel(client: LoginClient(provider: provider), fetchEligibility: { _, _ in
                XCTFail("Failed risk check should stop preflight")
            })
            model.load()
            model.accepted = true
            model.submit()
            XCTAssertEqual(model.phase, .failed)
            XCTAssertEqual(provider.closeCalls, 0)
        }
    }

    func testClosureRequiresExplicitSuccessCode() throws {
        XCTAssertNoThrow(try AccountClosureError.validate(Data("{\"code\":0}".utf8)))
        for body in ["{}", "{\"code\":2035}", "{\"code\":3007}", "{\"code\":2059}"] {
            XCTAssertThrowsError(try AccountClosureError.validate(Data(body.utf8)))
        }
        XCTAssertThrowsError(try AccountClosureError.validate(Data("{\"code\":2005}".utf8))) { error in
            guard case AccountClosureError.hasBalance = error else { return XCTFail("Expected balance restriction") }
        }
    }

    func testNoCloseRequestWithoutAgreement() {
        let provider = ClosureLoginStub()
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, completion in completion(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) })
        model.load()
        model.submit()
        XCTAssertEqual(provider.closeCalls, 0)
        XCTAssertEqual(model.message, L10n.text("closure.accept_error"))
    }

    func testSuccessfulClosureClearsLoginAndShowsSuccess() {
        let provider = ClosureLoginStub()
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, completion in completion(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) })
        model.load()
        model.accepted = true
        model.submit()
        XCTAssertEqual(provider.closeCalls, 1)
        XCTAssertEqual(provider.logoutCalls, 1)
        XCTAssertNil(client.currentUser)
        XCTAssertEqual(model.phase, .success)
    }

    func testDuplicateSubmissionDoesNotSendAnotherRequest() {
        let provider = ClosureLoginStub()
        provider.deferClose = true
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, completion in completion(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) })
        model.load()
        model.accepted = true
        model.submit()
        model.submit()
        XCTAssertEqual(provider.closeCalls, 1)
        XCTAssertEqual(model.phase, .submitting)
        provider.pendingClose?(.success(provider.response))
        XCTAssertEqual(model.phase, .success)
    }

    func testStaleClosureResponseDoesNotLogOutAnotherAccount() {
        let provider = ClosureLoginStub()
        provider.deferClose = true
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, completion in completion(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) })
        model.load()
        model.accepted = true
        model.submit()
        provider.currentUser = LoginUser(userID: "another-user", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
        client.refreshLoginState()
        provider.pendingClose?(.success(provider.response))
        XCTAssertEqual(provider.logoutCalls, 0)
        XCTAssertEqual(client.currentUser?.userID, "another-user")
        XCTAssertNotEqual(model.phase, .success)
    }

    func testRejectedClosurePreservesLogin() {
        let provider = ClosureLoginStub()
        provider.response = Data("{\"code\":2005}".utf8)
        let client = LoginClient(provider: provider)
        let model = AccountClosureModel(client: client, fetchEligibility: { _, completion in completion(.success(try! LobsterClosureEligibility(credits: 0, status: "free"))) })
        model.load()
        model.accepted = true
        model.submit()
        XCTAssertEqual(provider.logoutCalls, 0)
        XCTAssertNotNil(client.currentUser)
        XCTAssertEqual(model.phase, .blocked)
    }
}

private final class ClosureLoginStub: LoginProviding {
    let isAvailable = true
    var currentUser: LoginUser? = LoginUser(userID: "closure-test", ydUserID: nil, phone: nil, nickname: nil, avatarURL: nil)
    let stateChangeNotifications: [Notification.Name] = []
    var check = Data(#"{"code":0,"data":[{"name":"词典","tips":["会员权益"]}]}"#.utf8)
    var response = Data("{\"code\":0}".utf8)
    var deferClose = false
    var pendingClose: ((Result<Data, Error>) -> Void)?
    var closeCalls = 0
    var logoutCalls = 0
    func login(completion: @escaping (Bool) -> Void) { completion(true) }
    func logout(completion: @escaping (Bool) -> Void) { logoutCalls += 1; currentUser = nil; completion(true) }
    func checkAccountClosure(completion: @escaping (Result<Data, Error>) -> Void) { completion(.success(check)) }
    func closeAccount(completion: @escaping (Result<Data, Error>) -> Void) {
        closeCalls += 1
        if deferClose { pendingClose = completion } else { completion(.success(response)) }
    }
}
