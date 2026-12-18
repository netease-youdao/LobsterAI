import XCTest

final class AppConfigurationTests: XCTestCase {
    @MainActor func testUpdateChecksOnlyIOSReleaseForSelectedEnvironment() async {
        let original = AppConfiguration.environment
        let session = RemoteURLProtocolStub.session()
        defer {
            AppConfiguration.select(original)
            session.invalidateAndCancel()
            RemoteURLProtocolStub.reset()
        }
        for (environment, path) in [(AppEnvironment.production, "prod"), (.test, "test")] {
            AppConfiguration.select(environment)
            RemoteURLProtocolStub.install { request in
                XCTAssertEqual(request.url?.absoluteString,
                    "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/\(path)/mobile-version")
                XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
                XCTAssertFalse(request.httpShouldHandleCookies)
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"value":{"official":"9.0.0","ios":"1.10.0"}}}"#.utf8))
            }
            for installed in ["1.9.9", "1.10", "1.10.0", "2.0.0", "invalid"] {
                let update = await AppUpdateChecker.availableVersion(installedVersion: installed, session: session)
                XCTAssertEqual(update, installed == "1.9.9" ? "1.10.0" : nil, installed)
            }
        }
    }

    @MainActor func testUpdateIgnoresFailuresAndInvalidVersions() async {
        let session = RemoteURLProtocolStub.session()
        defer { session.invalidateAndCancel(); RemoteURLProtocolStub.reset() }
        for (status, body) in [
            (503, #"{"code":0,"data":{"value":{"ios":"2.0.0"}}}"#),
            (200, #"{"code":1,"data":{"value":{"ios":"2.0.0"}}}"#),
            (200, #"{"code":0,"data":{"value":{"official":"2.0.0"}}}"#),
            (200, #"{"code":0,"data":{"value":{"ios":"2..0"}}}"#),
            (200, #"{"code":0,"data":{"value":{"ios":"2.0.0-beta"}}}"#),
            (200, "bad response")
        ] {
            RemoteURLProtocolStub.install { _ in .init(statusCode: status, data: Data(body.utf8)) }
            let update = await AppUpdateChecker.availableVersion(installedVersion: "1.0.0", session: session)
            XCTAssertNil(update, body)
        }
    }

    @MainActor func testUpdateRejectsResponseAfterSwitchingEnvironmentsAndBack() async {
        let original = AppConfiguration.environment
        let session = RemoteURLProtocolStub.session()
        defer {
            AppConfiguration.select(original)
            session.invalidateAndCancel()
            RemoteURLProtocolStub.reset()
        }
        let started = expectation(description: "version request started")
        RemoteURLProtocolStub.install { _ in
            started.fulfill()
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"value":{"ios":"2.0.0"}}}"#.utf8), delay: 0.2)
        }
        async let update = AppUpdateChecker.availableVersion(installedVersion: "1.0.0", session: session)
        await fulfillment(of: [started], timeout: 2)
        AppConfiguration.select(original == .production ? .test : .production)
        AppConfiguration.select(original)
        let result = await update
        XCTAssertNil(result)
    }

    @MainActor func testPublicModelPricingRequestFollowsProductionTestProductionWithoutCredentials() async throws {
        let original = AppConfiguration.environment
        let session = RemoteURLProtocolStub.session()
        defer {
            AppConfiguration.select(original)
            session.invalidateAndCancel()
            RemoteURLProtocolStub.reset()
        }
        let client = RemoteAPIClient(session: session)
        struct Payload: Decodable { let host: String }
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/models/pricing-catalog")
            XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))
            let host = try XCTUnwrap(request.url?.host)
            return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":{\"host\":\"\(host)\"}}".utf8))
        }
        for environment in [AppEnvironment.production, .test, .production] {
            AppConfiguration.select(environment)
            let host: String = try await withCheckedThrowingContinuation { continuation in
                client.get(path: "/api/models/pricing-catalog", accessToken: nil) { (result: Result<Payload, RemoteAPIError>) in
                    continuation.resume(with: result.map(\.host))
                }
            }
            XCTAssertEqual(host, environment.apiBaseURL.host)
        }
    }

    @MainActor func testPresetPricingRequestFollowsEnvironmentWithAuthenticationAndCapabilities() async throws {
        let original = AppConfiguration.environment
        let session = RemoteURLProtocolStub.session()
        defer {
            AppConfiguration.select(original)
            session.invalidateAndCancel()
            RemoteURLProtocolStub.reset()
        }
        let client = RemoteAPIClient(session: session)
        struct Payload: Decodable { let host: String }
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/models/available")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-token")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-LobsterAI-Client-Capabilities"),
                           "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1")
            let host = try XCTUnwrap(request.url?.host)
            let data = try JSONSerialization.data(withJSONObject: ["code": 0, "data": ["host": host]])
            return .init(statusCode: 200, data: data)
        }
        for environment in [AppEnvironment.production, .test, .production] {
            AppConfiguration.select(environment)
            let host: String = try await withCheckedThrowingContinuation { continuation in
                client.get(path: "/api/models/available", accessToken: "fixture-token",
                           additionalHeaders: ["X-LobsterAI-Client-Capabilities":
                            "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1"]) { (result: Result<Payload, RemoteAPIError>) in
                    continuation.resume(with: result.map(\.host))
                }
            }
            XCTAssertEqual(host, environment.apiBaseURL.host)
        }
    }

    func testBusinessQueryPreservesExistingFieldsAndExcludesOtherTransports() throws {
        let base = AppEnvironment.test.apiBaseURL.absoluteString
        let components = try XCTUnwrap(URLComponents(string: base + "/api/plans?platform=darwin&id=1&id=2&cursor=a%2Bb%26c"))
        let url = try XCTUnwrap(BusinessRequestURL.make(components))
        XCTAssertTrue(url.absoluteString.contains("platform=darwin&id=1&id=2&cursor=a%2Bb%26c&"))
        let items = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
        XCTAssertEqual(items.first { $0.name == "client_platform" }?.value, "ios")
        XCTAssertEqual(items.first { $0.name == "app_channel" }?.value, "appStore")
        XCTAssertFalse((items.first { $0.name == "app_version" }?.value ?? "").isEmpty)
        XCTAssertFalse(items.contains { $0.name == "umoaid" })
        for raw in [base + "/api/auth/exchange", base + "/api/auth/refresh", base + "/api/remote/v1/ws?ticket=x",
                    "https://rlogs.youdao.com/rlog.php", "https://external.invalid/api/plans"] {
            let input = try XCTUnwrap(URLComponents(string: raw))
            XCTAssertEqual(BusinessRequestURL.make(input), input.url)
        }
    }

    func testConfiguredEnvironmentsUseExpectedAPIHosts() {
        XCTAssertEqual(
            AppEnvironment.test.apiBaseURL.absoluteString,
            "https://" + ((Bundle.main.object(forInfoDictionaryKey: "LobsterTestAPIHost") as? String) ?? "example.invalid")
        )
        XCTAssertEqual(
            AppEnvironment.production.apiBaseURL.absoluteString,
            "https://lobsterai-server.youdao.com"
        )
    }

    func testEnvironmentResolutionNormalizesConfiguredValue() {
        XCTAssertEqual(AppConfiguration.resolveEnvironment(from: " TEST "), .test)
        XCTAssertEqual(AppConfiguration.resolveEnvironment(from: "production"), .production)
    }

    func testMissingOrInvalidEnvironmentDefaultsToProductionIncludingDebugBuilds() {
        for value: Any? in [nil, "", "invalid", "$(LOBSTER_API_ENVIRONMENT)", 1] {
            XCTAssertEqual(AppConfiguration.resolveEnvironment(from: value), .production)
        }
    }

    @MainActor func testSelectionPersistsAndNotifiesAroundEnvironmentChange() {
        let suite = "AppConfigurationTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let center = NotificationCenter()
        var observed: [AppEnvironment] = []
        let before = center.addObserver(forName: AppConfiguration.environmentWillChange, object: nil, queue: nil) { _ in
            observed.append(AppConfiguration.environment(defaults: defaults))
        }
        let after = center.addObserver(forName: AppConfiguration.environmentDidChange, object: nil, queue: nil) { _ in
            observed.append(AppConfiguration.environment(defaults: defaults))
        }
        defer { center.removeObserver(before); center.removeObserver(after) }
        XCTAssertEqual(AppConfiguration.environment(defaults: defaults), .production)
        AppConfiguration.select(.test, defaults: defaults, notificationCenter: center)
        XCTAssertEqual(AppConfiguration.environment(defaults: UserDefaults(suiteName: suite)!), .test)
        AppConfiguration.select(.test, defaults: defaults, notificationCenter: center)
        XCTAssertEqual(observed, [.production, .test])
        AppConfiguration.select(.production, defaults: defaults, notificationCenter: center)
        XCTAssertEqual(AppConfiguration.environment(defaults: defaults), .production)
        XCTAssertEqual(observed, [.production, .test, .test, .production])
    }

    func testLogoRequiresTenRapidTapsAndResetsAfterUnlock() {
        var gesture = TestModeUnlockGesture()
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: Double(index) * 0.1)) }
        XCTAssertTrue(gesture.tap(at: 0.9))
        XCTAssertFalse(gesture.tap(at: 1))
    }

    func testTenthTapMustBeInsideFixedThreeSecondWindow() {
        var gesture = TestModeUnlockGesture()
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: Double(index) * 0.3)) }
        XCTAssertEqual(gesture.deadline, 3)
        XCTAssertTrue(gesture.tap(at: 2.99))
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: 10 + Double(index) * 0.3)) }
        XCTAssertFalse(gesture.tap(at: 13))
        XCTAssertEqual(gesture.deadline, 16)
    }

    func testFrequentTapsCannotExtendTotalWindow() {
        var gesture = TestModeUnlockGesture()
        // Every gap is short, but ten taps take more than three seconds.
        for index in 0..<10 { XCTAssertFalse(gesture.tap(at: Double(index) * 0.4)) }
    }

    func testPauseDiscardsPreviousTaps() {
        var gesture = TestModeUnlockGesture()
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: Double(index) * 0.1)) }
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: 100 + Double(index) * 0.1)) }
        XCTAssertTrue(gesture.tap(at: 100.9))
    }

    func testLeavingAboutRequiresTenNewTapsEvenInsideOriginalWindow() {
        var gesture = TestModeUnlockGesture()
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: Double(index) * 0.1)) }
        gesture.reset()
        XCTAssertNil(gesture.deadline)
        for index in 0..<9 { XCTAssertFalse(gesture.tap(at: 1 + Double(index) * 0.1)) }
        XCTAssertTrue(gesture.tap(at: 1.9))
    }

    @MainActor func testExistingClientUsesSelectedHostAndRejectsResponseFromPreviousEnvironment() async throws {
        let defaults = UserDefaults.standard
        let oldValue = defaults.object(forKey: AppConfiguration.environmentPreferenceKey)
        defer {
            defaults.set(oldValue, forKey: AppConfiguration.environmentPreferenceKey)
            RemoteURLProtocolStub.reset()
        }
        AppConfiguration.select(.production)
        let client = RemoteAPIClient(session: RemoteURLProtocolStub.session())
        struct Payload: Decodable { let host: String }
        RemoteURLProtocolStub.install { request in
            let host = request.url!.host!
            return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":{\"host\":\"\(host)\"}}".utf8))
        }
        func read() async throws -> String {
            try await withCheckedThrowingContinuation { continuation in
                client.get(path: "/api/test", accessToken: "stub") { (result: Result<Payload, RemoteAPIError>) in
                    continuation.resume(with: result.map(\.host))
                }
            }
        }
        let production = try await read()
        XCTAssertEqual(production, AppEnvironment.production.apiBaseURL.host)
        AppConfiguration.select(.test)
        let test = try await read()
        XCTAssertEqual(test, AppEnvironment.test.apiBaseURL.host)

        let started = expectation(description: "old request started")
        let finished = expectation(description: "old request rejected")
        RemoteURLProtocolStub.install { _ in
            started.fulfill()
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"host":"stale"}}"#.utf8), delay: 0.2)
        }
        client.get(path: "/api/test", accessToken: "stub") { (result: Result<Payload, RemoteAPIError>) in
            if case .failure(.transport(let error)) = result { XCTAssertEqual(error.code, .cancelled) }
            else { XCTFail("A previous environment's response must not be delivered") }
            finished.fulfill()
        }
        await fulfillment(of: [started], timeout: 2)
        AppConfiguration.select(.production)
        AppConfiguration.select(.test)
        await fulfillment(of: [finished], timeout: 2)
        AppConfiguration.select(.production)
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.host, AppEnvironment.production.apiBaseURL.host)
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"host":"restored"}}"#.utf8))
        }
        let restored = try await read()
        XCTAssertEqual(restored, "restored")
    }
}
