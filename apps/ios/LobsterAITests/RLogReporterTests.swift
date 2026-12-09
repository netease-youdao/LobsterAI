import XCTest

final class RLogReporterTests: XCTestCase {
    private final class Token: RLogCancellable { var cancelled = false; func cancel() { cancelled = true } }
    private final class Transport: RLogTransport {
        private let lock = NSLock()
        private var requests: [(URL, (RLogResponse) -> Void, Token)] = []
        func send(_ url: URL, completion: @escaping (RLogResponse) -> Void) -> RLogCancellable {
            let token = Token()
            lock.lock(); requests.append((url, completion, token)); lock.unlock()
            return token
        }
        var count: Int { lock.lock(); defer { lock.unlock() }; return requests.count }
        func url(_ index: Int) -> URL { lock.lock(); defer { lock.unlock() }; return requests[index].0 }
        func cancelled(_ index: Int) -> Bool { lock.lock(); defer { lock.unlock() }; return requests[index].2.cancelled }
        func finish(_ index: Int, _ response: RLogResponse) {
            lock.lock(); let callback = requests[index].1; lock.unlock(); callback(response)
        }
    }
    private final class Clock {
        private let lock = NSLock()
        private var value = Date(timeIntervalSince1970: 1_000)
        var now: Date { lock.lock(); defer { lock.unlock() }; return value }
        func advance(_ seconds: Double) { lock.lock(); value.addTimeInterval(seconds); lock.unlock() }
    }
    private let uuid = "00000000-0000-4000-8000-000000000001"

    func testUsagePreferenceDefaultsOnAndPersistsIndependentlyOfPrivacyConsent() throws {
        let suite = "RLogPreferencesTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertTrue(RLogPreferences.isEnabled(defaults: defaults))
        XCTAssertFalse(RLogPreferences.permitsCollection(buildEnabled: true, defaults: defaults))
        defaults.set(true, forKey: RLogPreferences.privacyConsentKey)
        defaults.set(false, forKey: RLogPreferences.usageEnabledKey)
        let reloaded = try XCTUnwrap(UserDefaults(suiteName: suite))
        XCTAssertFalse(RLogPreferences.isEnabled(defaults: reloaded))
        XCTAssertTrue(reloaded.bool(forKey: RLogPreferences.privacyConsentKey))
        XCTAssertFalse(RLogPreferences.permitsCollection(buildEnabled: true, defaults: reloaded))
        reloaded.set(true, forKey: RLogPreferences.usageEnabledKey)
        XCTAssertTrue(RLogPreferences.isEnabled(defaults: defaults))
        XCTAssertTrue(RLogPreferences.permitsCollection(buildEnabled: true, defaults: defaults))
    }

    func testUsagePreferenceCannotOverrideBuildOrPrivacyGate() throws {
        let suite = "RLogPreferencesTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        for build in [false, true] {
            for consent in [false, true] {
                for preference in [false, true] {
                    defaults.set(consent, forKey: RLogPreferences.privacyConsentKey)
                    defaults.set(preference, forKey: RLogPreferences.usageEnabledKey)
                    XCTAssertEqual(RLogPreferences.permitsCollection(buildEnabled: build, defaults: defaults),
                                   build && consent && preference)
                }
            }
        }
    }

    func testUsageOptOutDropsPendingWorkAndReenableOnlySendsNewEvents() throws {
        let suite = "RLogPreferencesTests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set(true, forKey: RLogPreferences.privacyConsentKey)
        var gate = AnalyticsCollectionGate()
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown",
                                    installation: { .init(id: self.uuid, firstChannel: "unknown") })
        func applyPreference(_ enabled: Bool) {
            defaults.set(enabled, forKey: RLogPreferences.usageEnabledKey)
            gate.update(enabled: RLogPreferences.permitsCollection(buildEnabled: true, defaults: defaults),
                        environmentRevision: "env")
            reporter.configure(enabled: gate.enabled, revision: gate.revision, active: true)
        }
        applyPreference(false)
        reporter.track(event(revision: gate.revision, date: Date()))
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertEqual(transport.count, 0)

        applyPreference(true)
        let old = event(revision: gate.revision, date: Date())
        reporter.track(old)
        reporter.track(event(revision: gate.revision, date: Date()))
        XCTAssertEqual(metrics(reporter).queued, 2)
        XCTAssertEqual(transport.count, 1)

        applyPreference(false)
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertTrue(transport.cancelled(0))
        reporter.track(event(revision: gate.revision, date: Date()))
        applyPreference(true)
        transport.finish(0, .init(status: 503))
        reporter.track(old)
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertEqual(transport.count, 1)
        reporter.track(event(revision: gate.revision, date: Date()))
        _ = metrics(reporter)
        XCTAssertEqual(transport.count, 2)
        transport.finish(1, .init(status: 204))
        XCTAssertEqual(metrics(reporter).sent, 1)
    }

    private func event(revision: String = "a", user: String = "yid-A", date: Date = Date(timeIntervalSince1970: 1_000)) -> RLogEvent {
        RLogEvent(action: .auth, fields: [.operation: "login"], context: RLogContext(revision: revision, fields: ["user_id": user]), date: date)!
    }
    private func metrics(_ reporter: RLogReporter) -> RLogReporter.Metrics {
        let ready = expectation(description: "queue drained")
        var value = RLogReporter.Metrics()
        reporter.inspect { value = $0; ready.fulfill() }
        wait(for: [ready], timeout: 3)
        return value
    }
    private func query(_ url: URL) -> [String: String] {
        Dictionary(uniqueKeysWithValues: URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.map { ($0.name, $0.value ?? "") })
    }
    private func userActionFixture(_ action: RLogAction, operation: String) -> (AnalyticsUserAction, Transport, RLogReporter) {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "internal", installation: {
            .init(id: self.uuid, firstChannel: "internal")
        })
        reporter.configure(enabled: true, revision: "a", active: true)
        let operation = AnalyticsOperation(action: action, fields: [.operation: operation],
            context: .init(revision: "a", fields: ["user_id": "original-user", "is_logged_in": "true"]),
            reporter: reporter)
        operation.record(stage: "start", outcome: "started")
        _ = metrics(reporter)
        return (AnalyticsUserAction(operation: operation), transport, reporter)
    }

    func testNewUserActionsEncodeStartAndValidatedReceiptWithFrozenIdentity() {
        let cases: [(RLogAction, String)] = [(.history, "delete"), (.history, "stop_and_delete"),
            (.history, "confirm_delete"), (.history, "withdraw_delete"), (.device, "disconnect"), (.device, "disconnect_mobile")]
        for (event, name) in cases {
            let (action, transport, reporter) = userActionFixture(event, operation: name)
            action.finish(Result<String, Error>.success("private-target")) { $0 == "private-target" }
            _ = metrics(reporter)
            XCTAssertEqual(transport.count, 1)
            transport.finish(0, .init(status: 204)); _ = metrics(reporter)
            XCTAssertEqual(transport.count, 2)
            let start = query(transport.url(0)), end = query(transport.url(1))
            XCTAssertEqual(start["stage"], "start"); XCTAssertEqual(end["stage"], "end")
            XCTAssertEqual(end["outcome"], "accepted"); XCTAssertEqual(end["operation"], name)
            XCTAssertEqual(end["action"], event.rawValue)
            XCTAssertEqual(start["operation_id"], end["operation_id"])
            XCTAssertNotEqual(start["eventId"], end["eventId"])
            XCTAssertEqual(end["user_id"], "original-user"); XCTAssertEqual(end["is_logged_in"], "true")
            XCTAssertNotNil(end["duration_ms"])
            XCTAssertFalse(end.values.contains("private-target"))
            XCTAssertNil(end["session_id"]); XCTAssertNil(end["device_id"])
            transport.finish(1, .init(status: 204)); XCTAssertEqual(metrics(reporter).sent, 2)
        }
    }

    func testUserActionRejectsMismatchedReceiptWithoutExposingIdentifiers() {
        let (action, transport, reporter) = userActionFixture(.device, operation: "disconnect_mobile")
        action.finish(Result<String, Error>.success("other-target")) { $0 == "expected-target" }
        transport.finish(0, .init(status: 204)); _ = metrics(reporter)
        let end = query(transport.url(1))
        XCTAssertEqual(end["outcome"], "failed"); XCTAssertEqual(end["reason_code"], "receipt_mismatch")
        XCTAssertFalse(end.values.contains("other-target")); XCTAssertFalse(end.values.contains("expected-target"))
    }

    func testUserActionPersistenceFailureAndCancellationUseControlledReasons() {
        for error in [URLError(.cannotWriteToFile), URLError(.cancelled)] {
            let (action, transport, reporter) = userActionFixture(.history, operation: "delete")
            action.fail(error)
            transport.finish(0, .init(status: 204)); _ = metrics(reporter)
            let end = query(transport.url(1))
            XCTAssertEqual(end["outcome"], error.code == .cancelled ? "cancelled" : "failed")
            XCTAssertEqual(end["reason_code"], error.code == .cancelled ? "cancelled" : "network")
        }
    }

    func testUserActionEmitsOnlyOneEndAcrossConcurrentOrLateCallbacks() {
        let (action, transport, reporter) = userActionFixture(.history, operation: "confirm_delete")
        DispatchQueue.concurrentPerform(iterations: 20) { _ in
            action.finish(Result<Void, Error>.success(()))
        }
        action.fail(URLError(.timedOut))
        transport.finish(0, .init(status: 204)); _ = metrics(reporter)
        XCTAssertEqual(transport.count, 2)
        XCTAssertEqual(query(transport.url(1))["outcome"], "accepted")
        transport.finish(1, .init(status: 204))
        XCTAssertEqual(metrics(reporter).sent, 2); XCTAssertEqual(transport.count, 2)
    }

    func testUserActionCannotSendEndAfterCollectionRevisionChanges() {
        let (action, transport, reporter) = userActionFixture(.device, operation: "disconnect")
        reporter.configure(enabled: false, revision: "b", active: true); _ = metrics(reporter)
        reporter.configure(enabled: true, revision: "c", active: true); _ = metrics(reporter)
        action.finish(Result<Void, Error>.success(()))
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertEqual(transport.count, 1); XCTAssertTrue(transport.cancelled(0))
    }

    func testPageInteractionFieldsAreScopedToTheirActions() throws {
        let context = RLogContext(revision: "a", fields: [:])
        let cases: [(RLogAction, [RLogField: String])] = [
            (.search, [.operation: "query", .resultCount: "0"]),
            (.agentSettings, [.operation: "save", .section: "collaboration"]),
            (.navigation, [.page: "agent_settings_detail", .section: "memory"]),
            (.conversation, [.operation: "generate_share_image"]),
            (.conversation, [.operation: "media_confirm", .decision: "allow_turn", .entry: "image"]),
            (.file, [.operation: "preview", .versionMode: "pinned", .entry: "markdown_link"]),
            (.inputSubmit, [.stage: "receipt", .outcome: "unconfirmed", .commandID: uuid]),
            (.checkIn, [.operation: "claim", .entry: "home"]),
            (.storage, [.operation: "clear", .category: "caches"]),
            (.drawer, [.operation: "toggle_group", .outcome: "expanded"]),
            (.help, [.operation: "open_document", .category: "terms"]),
            (.pricing, [.operation: "change_category", .category: "video"]),
            (.usage, [.operation: "retry", .category: "sessionsPage"])
        ]
        for (action, fields) in cases {
            let event = try XCTUnwrap(RLogEvent(action: action, fields: fields, context: context))
            let url = try XCTUnwrap(event.url(installationID: uuid, firstChannel: "internal", currentChannel: "internal"))
            XCTAssertEqual(query(url)["action"], action.rawValue)
            for (key, value) in fields { XCTAssertEqual(query(url)[key.rawValue], value) }
        }
        XCTAssertNil(RLogEvent(action: .search, fields: [.section: "memory"], context: context))
        XCTAssertNil(RLogEvent(action: .agentSettings, fields: [.productID: "private-model"], context: context))
        XCTAssertNil(RLogEvent(action: .search, fields: [.resultCount: "-1"], context: context))
        XCTAssertNil(RLogEvent(action: .storage, fields: [.category: "/private/path"], context: context))
    }

    func testCustomEndKeepsFirstResultAndDoesNotOverrideFrozenIdentity() {
        let (action, transport, reporter) = userActionFixture(.search, operation: "query")
        action.finish(outcome: "success", fields: [.resultCount: "2"])
        action.finish(outcome: "failed", reason: "timeout", fields: [.resultCount: "0"])
        transport.finish(0, .init(status: 204)); _ = metrics(reporter)
        let end = query(transport.url(1))
        XCTAssertEqual(end["result_count"], "2")
        XCTAssertEqual(end["outcome"], "success")
        XCTAssertEqual(end["user_id"], "original-user")
        XCTAssertNil(end["reason_code"])
        transport.finish(1, .init(status: 204))
        XCTAssertEqual(metrics(reporter).sent, 2)
    }

    func testCustomEndIsThreadSafeAndUnconfirmedCannotBecomeAppliedLater() {
        let (action, transport, reporter) = userActionFixture(.agentSettings, operation: "save")
        action.finish(outcome: "unconfirmed", reason: "timeout")
        DispatchQueue.concurrentPerform(iterations: 100) { _ in action.finish(outcome: "applied") }
        transport.finish(0, .init(status: 204)); _ = metrics(reporter)
        XCTAssertEqual(query(transport.url(1))["outcome"], "unconfirmed")
        transport.finish(1, .init(status: 204))
        XCTAssertEqual(metrics(reporter).sent, 2)
    }

    func testCustomEndDropsAfterOptOutAndReenable() {
        let (action, transport, reporter) = userActionFixture(.conversation, operation: "generate_share_image")
        reporter.configure(enabled: false, revision: "off", active: true); _ = metrics(reporter)
        reporter.configure(enabled: true, revision: "new", active: true); _ = metrics(reporter)
        action.finish(outcome: "success")
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertEqual(transport.count, 1)
        XCTAssertTrue(transport.cancelled(0))
    }

    func testURLUsesDesktopContractAndPreservesUnicodeAndMilliseconds() throws {
        let e = RLogEvent(action: .appStarted, fields: [:], context: .init(revision: "a", fields: ["user_id": "用户+&=", "os_platform": "evil"]), id: uuid, date: Date(timeIntervalSince1970: 1.234))!
        let url = try XCTUnwrap(e.url(installationID: uuid, firstChannel: "internal", currentChannel: "app_store"))
        let p = query(url)
        XCTAssertEqual(url.host, "rlogs.youdao.com"); XCTAssertEqual(url.path, "/rlog.php")
        XCTAssertEqual(p["_npid"], "wisdom"); XCTAssertEqual(p["_ncat"], "actions")
        XCTAssertEqual(p["action"], "lobsterai_ios_app_started")
        XCTAssertEqual(p["user_id"], "用户+&="); XCTAssertEqual(p["uts"], "1234")
        XCTAssertTrue(url.absoluteString.contains("%2B"))
        XCTAssertEqual(p["os_platform"], "ios"); XCTAssertEqual(p["eventId"], uuid)
        XCTAssertEqual(p["firstKeyfrom"], "internal"); XCTAssertEqual(p["keyfrom"], "app_store")
        XCTAssertNil(p["revision"])
    }
    func testRejectsWrongEventFieldsFreeTextIDsAndOversizeURL() {
        let c = RLogContext(revision: "a", fields: [:])
        XCTAssertNil(RLogEvent(action: .auth, fields: [.productID: "x"], context: c))
        XCTAssertNil(RLogEvent(action: .auth, fields: [.reasonCode: "https://secret/token"], context: c))
        XCTAssertNil(RLogEvent(action: .command, fields: [.commandID: "not-a-uuid"], context: c))
        XCTAssertNil(RLogEvent(action: .voice, fields: [.recordingMS: "-1"], context: c))
        XCTAssertNil(RLogEvent(action: .voice, fields: [.hasTranscript: "yes"], context: c))
        let e = RLogEvent(action: .auth, fields: [:], context: .init(revision: "a", fields: ["oversize": String(repeating: "中", count: 9_000)]))!
        XCTAssertNil(e.url(installationID: uuid, firstChannel: "unknown", currentChannel: "unknown"))
        XCTAssertNil(event().url(installationID: "bad", firstChannel: "unknown", currentChannel: "unknown"))
    }
    func testDisabledDoesNotReadInstallationOrSend() {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", installation: { XCTFail("No disk read before consent"); throw CocoaError(.fileReadUnknown) })
        reporter.track(event()); XCTAssertEqual(metrics(reporter).queued, 0); XCTAssertEqual(transport.count, 0)
    }
    func testStorageFailureDoesNotGenerateTemporaryIdentityOrRetryDiskPerEvent() {
        var reads = 0
        let reporter = RLogReporter(transport: Transport(), channel: "unknown", installation: { reads += 1; throw CocoaError(.fileReadNoPermission) })
        reporter.configure(enabled: true, revision: "a", active: true)
        for _ in 0..<50 { reporter.track(event()) }
        XCTAssertEqual(metrics(reporter).queued, 0); XCTAssertEqual(reads, 1)
    }
    func testFrozenIdentityEventIDAndTimeSurviveRetry() {
        let transport = Transport(), clock = Clock()
        let reporter = RLogReporter(transport: transport, channel: "unknown", now: { clock.now }, jitter: { 0 }, installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: true)
        reporter.track(event(user: "A")); _ = metrics(reporter)
        transport.finish(0, .init(status: 503)); _ = metrics(reporter)
        reporter.track(event(user: "B")); _ = metrics(reporter)
        clock.advance(3); reporter.configure(enabled: true, revision: "a", active: true); _ = metrics(reporter)
        XCTAssertEqual(transport.count, 2); XCTAssertEqual(transport.url(0), transport.url(1))
        transport.finish(1, .init(status: 200)); _ = metrics(reporter)
        XCTAssertEqual(query(transport.url(2))["user_id"], "B")
        transport.finish(2, .init(status: 200)); XCTAssertEqual(metrics(reporter).sent, 2)
    }
    func testRetryBudgetAndRetryAfter() {
        let transport = Transport(), clock = Clock()
        let reporter = RLogReporter(transport: transport, channel: "unknown", now: { clock.now }, jitter: { 0 }, installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: true); reporter.track(event()); _ = metrics(reporter)
        transport.finish(0, .init(status: 429, retryAfter: 30)); _ = metrics(reporter)
        clock.advance(10); reporter.configure(enabled: true, revision: "a", active: true); _ = metrics(reporter)
        XCTAssertEqual(transport.count, 1)
        clock.advance(21); reporter.configure(enabled: true, revision: "a", active: true); _ = metrics(reporter)
        transport.finish(1, .init(error: .timedOut)); _ = metrics(reporter)
        clock.advance(11); reporter.configure(enabled: true, revision: "a", active: true); _ = metrics(reporter)
        transport.finish(2, .init(status: 503)); XCTAssertEqual(metrics(reporter).failed, 1)
        XCTAssertEqual(transport.count, 3)
    }
    func testPermanentFailureDoesNotRetry() {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: true); reporter.track(event(date: Date())); _ = metrics(reporter)
        transport.finish(0, .init(status: 400)); XCTAssertEqual(metrics(reporter).failed, 1)
        XCTAssertEqual(transport.count, 1)
    }
    func testRevisionCancelsOldRequestAndIgnoresLateCallback() {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: true); reporter.track(event(date: Date())); _ = metrics(reporter)
        reporter.configure(enabled: true, revision: "b", active: true); _ = metrics(reporter)
        XCTAssertTrue(transport.cancelled(0))
        reporter.track(event(revision: "a", date: Date())); reporter.track(event(revision: "b", date: Date())); _ = metrics(reporter)
        transport.finish(0, .init(status: 200)); XCTAssertEqual(metrics(reporter).sent, 0)
        transport.finish(1, .init(status: 200)); XCTAssertEqual(metrics(reporter).sent, 1)
    }
    func testDisablingCancelsClearsAndRejectsNewWork() {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: true); reporter.track(event(date: Date())); _ = metrics(reporter)
        reporter.configure(enabled: false, revision: "a", active: true); reporter.track(event(date: Date()))
        XCTAssertEqual(metrics(reporter).queued, 0); XCTAssertTrue(transport.cancelled(0)); XCTAssertEqual(transport.count, 1)
    }
    func testBackgroundQueueIsBoundedAndOldestWaitingEventIsDropped() {
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", limit: 2, installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: false)
        for user in ["A", "B", "C"] { reporter.track(event(user: user, date: Date())); _ = metrics(reporter) }
        XCTAssertEqual(metrics(reporter).queued, 2); XCTAssertEqual(transport.count, 0)
        reporter.configure(enabled: true, revision: "a", active: true); _ = metrics(reporter)
        XCTAssertEqual(query(transport.url(0))["user_id"], "B")
    }
    func testFloodIsBoundedAndExpiryDropsWithoutNetwork() {
        let clock = Clock(), transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", limit: 20, now: { clock.now }, installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: false)
        for _ in 0..<5_000 { reporter.track(event()) }
        XCTAssertLessThanOrEqual(metrics(reporter).queued, 20)
        clock.advance(86_401); reporter.configure(enabled: true, revision: "a", active: true)
        XCTAssertEqual(metrics(reporter).queued, 0); XCTAssertEqual(transport.count, 0)
    }
    func testInstallationStableAndFirstChannelNotOverwritten() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let first = try AnalyticsInstallationStore(directory: directory).load(channel: "internal")
        let second = try AnalyticsInstallationStore(directory: directory).load(channel: "app_store")
        XCTAssertEqual(first.id, second.id); XCTAssertEqual(second.firstChannel, "internal")
        XCTAssertNotNil(UUID(uuidString: first.id))
    }
    func testCorruptInstallationFailsClosedWithoutReplacingID() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent("installation-v1.json")
        try Data("corrupt".utf8).write(to: file)
        XCTAssertThrowsError(try AnalyticsInstallationStore(directory: directory).load(channel: "unknown"))
        XCTAssertEqual(try String(contentsOf: file), "corrupt")
    }
    func testTransportDisablesCredentialsCookiesCacheAndBoundsRetryAfter() {
        let config = RLogHTTPTransport.configuration()
        XCTAssertNil(config.httpCookieStorage); XCTAssertNil(config.urlCredentialStorage); XCTAssertNil(config.urlCache)
        XCTAssertFalse(config.httpShouldSetCookies); XCTAssertEqual(config.timeoutIntervalForResource, 10)
        XCTAssertEqual(RLogHTTPTransport.retryDelay("999999"), 300)
        XCTAssertEqual(RLogHTTPTransport.retryDelay("-10"), 0)
        XCTAssertNil(RLogHTTPTransport.retryDelay("NaN"))
        XCTAssertFalse(RLogResponse(error: .serverCertificateUntrusted).retryable)
    }
    func testAccountChangeRejectsLateIdentityAndUnknownSubscriptionIsOmitted() {
        var identity = AnalyticsIdentityState()
        identity.select(owner: "A"); let old = identity.generation
        XCTAssertEqual(identity.fields(at: Date())["user_identity_state"], "missing")
        XCTAssertNil(identity.fields(at: Date())["identityType"])
        identity.select(owner: "B")
        identity.confirm(yid: "A", status: "active", enterprise: false, generation: old, at: Date())
        XCTAssertNil(identity.fields(at: Date())["user_id"])
        identity.confirm(yid: "B", status: "unavailable", enterprise: false, generation: identity.generation, at: Date())
        XCTAssertEqual(identity.fields(at: Date())["user_id"], "B")
        XCTAssertNil(identity.fields(at: Date())["identityType"])
    }
    func testSubscriptionTTLAndEnterpriseMatchDesktopWithoutLosingYid() {
        var identity = AnalyticsIdentityState(); identity.select(owner: "A")
        let date = Date()
        identity.confirm(yid: "Y", status: "active", enterprise: false, generation: identity.generation, at: date)
        XCTAssertEqual(identity.fields(at: date)["identityType"], "subscription")
        XCTAssertEqual(identity.fields(at: date)["is_subscriber"], "true")
        XCTAssertNil(identity.fields(at: date.addingTimeInterval(301))["subscriptionStatus"])
        XCTAssertEqual(identity.fields(at: date.addingTimeInterval(301))["user_id"], "Y")
        identity.confirm(yid: "Y", status: "active", enterprise: true, generation: identity.generation, at: date)
        XCTAssertEqual(identity.fields(at: date)["identityType"], "enterprise")
        XCTAssertEqual(identity.fields(at: date)["is_subscriber"], "false")
        identity.invalidateSubscription()
        XCTAssertNil(identity.fields(at: date)["identityType"])
        XCTAssertNil(identity.fields(at: date)["subscriptionStatus"])
        XCTAssertEqual(identity.fields(at: date)["user_id"], "Y")
        identity.select(owner: nil)
        XCTAssertEqual(identity.fields(at: date)["is_logged_in"], "false")
        XCTAssertNil(identity.fields(at: date)["user_id"])
    }
    func testConsentRegrantUsesNewEpochAndRejectsDelayedOperation() {
        var gate = AnalyticsCollectionGate()
        XCTAssertTrue(gate.update(enabled: true, environmentRevision: "env"))
        let old = gate.revision
        XCTAssertFalse(gate.update(enabled: true, environmentRevision: "env"))
        XCTAssertEqual(gate.revision, old)
        let transport = Transport()
        let reporter = RLogReporter(transport: transport, channel: "unknown", installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: old, active: false)
        let operation = AnalyticsOperation(action: .auth, fields: [.operation: "logout"],
                                          context: .init(revision: old, fields: [:]), reporter: reporter)
        XCTAssertTrue(operation.canContinue(in: .init(revision: old, fields: ["user_id": "newly-confirmed"])))
        gate.update(enabled: false, environmentRevision: "env")
        reporter.configure(enabled: false, revision: gate.revision, active: false)
        gate.update(enabled: true, environmentRevision: "env")
        XCTAssertNotEqual(gate.revision, old)
        XCTAssertFalse(operation.canContinue(in: .init(revision: gate.revision, fields: [:])))
        reporter.configure(enabled: true, revision: gate.revision, active: true)
        operation.record(stage: "end", outcome: "success")
        XCTAssertEqual(metrics(reporter).queued, 0)
        XCTAssertEqual(transport.count, 0)
    }

    func testInFlightHeadSurvivesOverflowAndReporterReleaseCancelsIt() {
        let transport = Transport()
        var reporter: RLogReporter? = RLogReporter(transport: transport, channel: "unknown", limit: 1,
                                                  installation: { .init(id: self.uuid, firstChannel: "unknown") })
        weak var weakReporter = reporter
        reporter!.configure(enabled: true, revision: "a", active: true)
        reporter!.track(event(user: "first", date: Date())); _ = metrics(reporter!)
        for _ in 0..<50 { reporter!.track(event(user: "later", date: Date())) }
        XCTAssertEqual(metrics(reporter!).queued, 1)
        XCTAssertEqual(transport.count, 1)
        XCTAssertEqual(query(transport.url(0))["user_id"], "first")
        reporter = nil
        XCTAssertNil(weakReporter)
        XCTAssertTrue(transport.cancelled(0))
    }

    func testDeliveryDiagnosticsAreRateLimitedAndContainOnlyTypedReasons() {
        let clock = Clock()
        var reasons: [RLogDiagnostic] = []
        let reporter = RLogReporter(transport: Transport(), channel: "unknown", limit: 1,
            now: { clock.now }, diagnostic: { reasons.append($0) },
            installation: { .init(id: self.uuid, firstChannel: "unknown") })
        reporter.configure(enabled: true, revision: "a", active: false)
        for _ in 0..<20 { reporter.track(event(user: "never-log-this")); _ = metrics(reporter) }
        XCTAssertEqual(reasons, [.queueFull])
        clock.advance(61)
        reporter.track(event()); _ = metrics(reporter)
        XCTAssertEqual(reasons, [.queueFull, .queueFull])
    }

    func testNewAnalyticsFilePreservesExistingUserDataAndRejectsOversizeIdentity() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let legacy = root.appendingPathComponent("remote.sqlite")
        let legacyData = Data("existing-user-database-do-not-replace".utf8)
        try legacyData.write(to: legacy)
        let directory = root.appendingPathComponent("Analytics")
        let first = try AnalyticsInstallationStore(directory: directory).load(channel: "internal")
        let upgraded = try AnalyticsInstallationStore(directory: directory).load(channel: "app_store")
        XCTAssertEqual(first.id, upgraded.id)
        XCTAssertEqual(try Data(contentsOf: legacy), legacyData)
        XCTAssertEqual(try directory.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
        let file = directory.appendingPathComponent("installation-v1.json")
        let oversized = Data(repeating: 65, count: 4_097)
        try oversized.write(to: file)
        XCTAssertThrowsError(try AnalyticsInstallationStore(directory: directory).load(channel: "unknown"))
        XCTAssertEqual(try Data(contentsOf: file), oversized)
    }

    private func mockConfiguration() -> URLSessionConfiguration {
        let config = RLogHTTPTransport.configuration()
        config.protocolClasses = [AnalyticsStubURLProtocol.self]
        return config
    }

    func testHTTPTransportSendsAnonymousGETAndResolvesOnceFromHeaders() {
        let done = expectation(description: "headers only")
        done.assertForOverFulfill = true
        AnalyticsStubURLProtocol.handler = { stub in
            XCTAssertEqual(stub.request.httpMethod, "GET")
            XCTAssertNil(stub.request.value(forHTTPHeaderField: "Authorization"))
            XCTAssertNil(stub.request.value(forHTTPHeaderField: "Cookie"))
            XCTAssertNil(stub.request.httpBody)
            stub.respond(headers: ["Content-Length": "999999999"])
            stub.client?.urlProtocolDidFinishLoading(stub)
        }
        defer { AnalyticsStubURLProtocol.handler = nil }
        let transport = RLogHTTPTransport(configuration: mockConfiguration())
        let task = transport.send(URL(string: "https://analytics.invalid/headers")!) { response in
            XCTAssertTrue(response.succeeded); done.fulfill()
        }
        wait(for: [done], timeout: 3)
        withExtendedLifetime((transport, task)) {}
    }

    func testIdentityHTTPBoundsDeclaredAndChunkedBodiesAndRejectsPartialFailure() {
        let done = expectation(description: "bounded responses")
        done.expectedFulfillmentCount = 4
        AnalyticsStubURLProtocol.handler = { stub in
            switch stub.request.url!.path {
            case "/declared": stub.respond(headers: ["Content-Length": "999999999"])
            case "/chunked":
                stub.respond()
                stub.client?.urlProtocol(stub, didLoad: Data(repeating: 65, count: 40))
                stub.client?.urlProtocol(stub, didLoad: Data(repeating: 66, count: 40))
            case "/partial":
                stub.respond()
                stub.client?.urlProtocol(stub, didLoad: Data("partial".utf8))
                stub.client?.urlProtocol(stub, didFailWithError: URLError(.networkConnectionLost))
                return
            default:
                stub.respond()
                stub.client?.urlProtocol(stub, didLoad: Data("valid".utf8))
            }
            stub.client?.urlProtocolDidFinishLoading(stub)
        }
        defer { AnalyticsStubURLProtocol.handler = nil }
        let client = AnalyticsHTTPClient(configuration: mockConfiguration())
        for path in ["declared", "chunked", "partial", "valid"] {
            client.send(URLRequest(url: URL(string: "https://analytics.invalid/" + path)!), bodyLimit: 64) { data, response in
                switch path {
                case "declared", "chunked":
                    XCTAssertNil(data); XCTAssertEqual(response.error, .dataLengthExceedsMaximum)
                case "partial":
                    XCTAssertNil(data); XCTAssertEqual(response.error, .networkConnectionLost)
                default:
                    XCTAssertEqual(data, Data("valid".utf8)); XCTAssertTrue(response.succeeded)
                }
                done.fulfill()
            }
        }
        wait(for: [done], timeout: 3)
        withExtendedLifetime(client) {}
    }

    func testHTTPClientDeinitializesAndCancelsPendingTaskWithoutDelegateCycle() {
        let started = expectation(description: "request started")
        let stopped = expectation(description: "request cancelled")
        AnalyticsStubURLProtocol.handler = { _ in started.fulfill() }
        defer { AnalyticsStubURLProtocol.handler = nil }
        var client: AnalyticsHTTPClient? = AnalyticsHTTPClient(configuration: mockConfiguration())
        weak var weakClient = client
        client!.send(URLRequest(url: URL(string: "https://analytics.invalid/hold")!), bodyLimit: 64) { data, response in
            XCTAssertNil(data); XCTAssertEqual(response.error, .cancelled); stopped.fulfill()
        }
        wait(for: [started], timeout: 3)
        client = nil
        XCTAssertNil(weakClient)
        wait(for: [stopped], timeout: 3)
    }

}


/// Every request is intercepted; tests never send analytics to a real endpoint.
private final class AnalyticsStubURLProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var storedHandler: ((AnalyticsStubURLProtocol) -> Void)?
    static var handler: ((AnalyticsStubURLProtocol) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return storedHandler }
        set { lock.lock(); storedHandler = newValue; lock.unlock() }
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL)); return
        }
        handler(self)
    }
    override func stopLoading() {}
    func respond(headers: [String: String] = [:]) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200,
                           httpVersion: "HTTP/1.1", headerFields: headers)!, cacheStoragePolicy: .notAllowed)
    }
}
