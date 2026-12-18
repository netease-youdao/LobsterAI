import XCTest

private final class TimingDefaults: UserDefaults {
    var writes = 0
    override func set(_ value: Any?, forKey defaultName: String) {
        writes += 1
        super.set(value, forKey: defaultName)
    }
}

final class RemoteActivityTimingTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_792_368_000)
    private var suite: String!
    private var defaults: TimingDefaults!
    private var store: RemoteActivityTimingStore!

    override func setUp() {
        suite = "remote.activity.tests.\(UUID().uuidString)"
        defaults = TimingDefaults(suiteName: suite)!
        store = RemoteActivityTimingStore(defaults: defaults, log: { _ in })
    }

    override func tearDown() {
        defaults.removePersistentDomain(forName: suite)
        store = nil
        defaults = nil
    }

    private func message(_ ordinal: Int, seconds: Int, role: String = "assistant",
                         run: String? = "run1", tool: String? = nil) throws -> RemoteMessageItem {
        var json: [String: Any] = [
            "messageId": "m\(ordinal)", "ordinal": String(ordinal), "revision": "1",
            "role": role, "status": "complete", "contentState": "complete", "preview": "test",
            "createdAt": ISO8601DateFormatter().string(from: base.addingTimeInterval(Double(seconds))),
            "blocks": [["type": "text", "text": "test"]]
        ]
        json["runId"] = run
        if let tool { json["blocks"] = [["type": "tool_input", "toolCallId": tool]] }
        return .message(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json)))
    }

    private func cache(_ messages: [RemoteMessageItem], session: String = "s1",
                       device: String = "d1", tools: [RemoteToolState] = []) throws -> RemoteSessionCache {
        let json: [String: Any] = [
            "sessionId": session, "deviceId": device, "deviceName": "desktop",
            "devicePlatform": "mac", "deviceAppVersion": "1", "deviceMetadataVersion": "1",
            "title": "test", "origin": "desktop", "preview": "", "createdAt": "2026-10-19T00:00:00Z",
            "updatedAt": "2026-10-19T00:00:00Z", "localStatus": "running", "controlVersion": "1",
            "latestSeq": "1", "syncStatus": "ready"
        ]
        return RemoteSessionCache(
            session: try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json)),
            messages: messages, tools: tools, approvals: [], messageTombstones: [:],
            messagesBeforeCursor: "earlier", toolsNextCursor: nil, approvalsNextCursor: nil,
            lastAppliedSeq: "1", cacheGeneration: 1)
    }

    private func observe(_ value: RemoteSessionCache, namespace: String = "account1") {
        store.observe(value, namespace: namespace, now: base.addingTimeInterval(400))
    }

    private func start(_ response: [RemoteMessageItem], _ value: RemoteSessionCache,
                       namespace: String = "account1") -> Date? {
        store.interval(for: response, cache: value, namespace: namespace)?.start
    }

    func testReconnectReplacing63MessagesWithLatest50DoesNotMoveStart() throws {
        let user = try message(1, seconds: 0, role: "user")
        let replies = try (2...63).map { try message($0, seconds: $0 * 3) }
        let full = try cache([user] + replies)
        observe(full)
        // The same authoritative replacement as reconnect: no retained user/history.
        let window = Array(replies.suffix(50))
        let refreshed = try cache(window)
        observe(refreshed)
        XCTAssertEqual(start(window, refreshed), base)
        XCTAssertEqual(base.addingTimeInterval(383).timeIntervalSince(start(window, refreshed)!), 383)
    }

    func testKnownStartSurvivesRelaunchAndMatchesScreenshotScenario() throws {
        let user = try message(1, seconds: 0, role: "user")
        let early = try message(2, seconds: 10)
        let later = try message(51, seconds: 145)
        observe(try cache([user, early, later]))
        store = RemoteActivityTimingStore(defaults: defaults, log: { _ in })
        let window = try cache([later])
        observe(window)
        XCTAssertEqual(start([later], window), base)
        XCTAssertEqual(base.addingTimeInterval(383).timeIntervalSince(start([later], window)!), 383)
    }

    func testContextContinuationWithDifferentFirstMessageKeepsRunAnchor() throws {
        let user = try message(1, seconds: 0, role: "user")
        observe(try cache([user, message(2, seconds: 5)]))
        let continuation = try message(80, seconds: 180, role: "notice")
        let value = try cache([continuation, message(81, seconds: 181)])
        observe(value)
        XCTAssertEqual(start(value.messages, value), base)
    }

    func testNewTurnDoesNotInheritPreviousRunEvenWhenOldUserIsStillVisible() throws {
        let user = try message(1, seconds: 0, role: "user")
        observe(try cache([user, message(2, seconds: 5)]))
        let next = try message(3, seconds: 300, run: "run2")
        let value = try cache([user, next])
        observe(value)
        XCTAssertEqual(start([next], value), base.addingTimeInterval(300))
    }

    func testMissingRunFragmentDoesNotJoinTwoDifferentExecutions() throws {
        let old = try message(1, seconds: 0)
        let unknown = try message(2, seconds: 5, run: nil)
        let next = try message(3, seconds: 300, run: "run2")
        let value = try cache([old, unknown, next])
        XCTAssertEqual(RemoteActivityTimingStore.groups(value.messages).map(\.count), [2, 1])
        observe(value)
        XCTAssertEqual(start([next], value), base.addingTimeInterval(300))
    }

    func testLegacyUserAnchorPromotesOnceWhenRunIDArrives() throws {
        let user = try message(1, seconds: 0, role: "user", run: nil)
        observe(try cache([user, message(2, seconds: 5, run: nil)]))
        let known = try message(3, seconds: 60)
        observe(try cache([user, known]))
        let window = try cache([known])
        XCTAssertEqual(start([known], window), base)
        // No second binding of the same legacy user to a different execution.
        let next = try message(4, seconds: 300, run: "run2")
        let nextWindow = try cache([user, next])
        observe(nextWindow)
        XCTAssertEqual(start([next], nextWindow), base.addingTimeInterval(300))
    }

    func testNewLegacyUserStartsNewTurnAndMissingRunDoesNotResetKnownUser() throws {
        let user = try message(1, seconds: 0, role: "user", run: nil)
        observe(try cache([user, message(2, seconds: 5)]))
        let noRun = try message(3, seconds: 90, run: nil)
        let window = try cache([user, noRun])
        observe(window)
        XCTAssertEqual(start([noRun], window), base)
        let nextUser = try message(4, seconds: 300, role: "user", run: nil)
        let nextReply = try message(5, seconds: 310, run: nil)
        let next = try cache([nextUser, nextReply])
        observe(next)
        XCTAssertEqual(start([nextReply], next), base.addingTimeInterval(300))
    }

    func testAccountDeviceAndSessionIsolation() throws {
        observe(try cache([message(1, seconds: 0, role: "user"), message(2, seconds: 5)]))
        let reply = try message(2, seconds: 145)
        for (account, session, device) in [("account2", "s1", "d1"), ("account1", "s2", "d1"), ("account1", "s1", "d2")] {
            let value = try cache([reply], session: session, device: device)
            observe(value, namespace: account)
            XCTAssertEqual(start([reply], value, namespace: account), base.addingTimeInterval(145))
        }
    }

    func testEarlierEvidenceCanCorrectEstimateButLaterEvidenceCannotRegress() throws {
        let reply = try message(2, seconds: 145)
        let partial = try cache([reply])
        observe(partial)
        XCTAssertEqual(start([reply], partial), base.addingTimeInterval(145))
        observe(try cache([message(1, seconds: 0, role: "user"), reply]))
        observe(partial)
        XCTAssertEqual(start([reply], partial), base)
    }

    func testFinishedDurationUsesStableStartWithoutCountingTimeAfterCompletion() throws {
        observe(try cache([message(1, seconds: 0, role: "user"), message(2, seconds: 5)]))
        let final = try message(90, seconds: 383)
        let value = try cache([final])
        observe(value)
        XCTAssertEqual(store.interval(for: [final], cache: value, namespace: "account1")?.duration, 383)
    }

    func testRelatedToolStartSurvivesToolWindowReplacement() throws {
        let reply = try message(2, seconds: 145, tool: "tool1")
        let tool = RemoteToolState(toolCallId: "tool1", runId: "run1", revision: "1", name: "exec",
            status: "running", summary: "", startedAt: ISO8601DateFormatter().string(from: base),
            finishedAt: nil, error: nil, summaryTruncated: nil)
        observe(try cache([reply], tools: [tool]))
        let value = try cache([reply])
        observe(value)
        XCTAssertEqual(start([reply], value), base)
    }

    func testRepeatedSnapshotsAndReadsDoNotWriteOrLogEveryTick() throws {
        var logs = [String]()
        store = RemoteActivityTimingStore(defaults: defaults, log: { logs.append($0) })
        let value = try cache([message(1, seconds: 0, role: "user"), message(2, seconds: 5)])
        observe(value)
        let writes = defaults.writes, count = logs.count
        for _ in 0..<100 { observe(value); _ = start(value.messages, value) }
        XCTAssertEqual(defaults.writes, writes)
        XCTAssertEqual(logs.count, count)
    }

    func testStorageIsBoundedExpiresAndRecoversFromMalformedData() throws {
        defaults.set(Data("broken".utf8), forKey: RemoteActivityTimingStore.storageKey)
        store = RemoteActivityTimingStore(defaults: defaults, capacity: 4, log: { _ in })
        for i in 0..<10 { observe(try cache([message(i, seconds: i, run: "run\(i)")])) }
        let data = try XCTUnwrap(defaults.data(forKey: RemoteActivityTimingStore.storageKey))
        let saved = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(saved.count, 4)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("account1"))
        store.observe(try cache([]), namespace: "account1", now: base.addingTimeInterval(31 * 86_400))
        let expired = try XCTUnwrap(defaults.data(forKey: RemoteActivityTimingStore.storageKey))
        XCTAssertEqual((try JSONSerialization.jsonObject(with: expired) as? [String: Any])?.count, 0)
    }
}
