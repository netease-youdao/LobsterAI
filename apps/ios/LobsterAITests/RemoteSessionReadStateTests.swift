import XCTest
import SQLite3

final class RemoteUnreadBadgeWriterTests: XCTestCase {
    func testReadOrLogoutDuringWriteFinishesAtZero() {
        var counts: [Int] = []
        var completions: [(Bool) -> Void] = []
        let writer = RemoteUnreadBadgeWriter(write: { count, completion in
            counts.append(count)
            completions.append(completion)
        })
        writer.update(count: 6)
        writer.update(count: 3)
        writer.update(count: 0)
        XCTAssertEqual(counts, [6])
        completions.removeFirst()(true)
        XCTAssertEqual(counts, [6, 0])
        completions.removeFirst()(true)
        XCTAssertTrue(completions.isEmpty)
    }

    func testFailedClearRetriesAndForegroundCanRetryAfterLimit() {
        var counts: [Int] = []
        var retries: [() -> Void] = []
        let writer = RemoteUnreadBadgeWriter(write: { count, completion in
            counts.append(count)
            completion(false)
        }, retry: { retries.append($0) })
        writer.update(count: 0)
        retries.removeFirst()()
        retries.removeFirst()()
        XCTAssertEqual(counts, [0, 0, 0])
        XCTAssertTrue(retries.isEmpty)
        writer.update(count: 0)
        XCTAssertEqual(counts, [0, 0, 0, 0])
    }

    func testDelayedRetryCannotRestorePreviousAccountCount() {
        var counts: [Int] = []
        var retries: [() -> Void] = []
        let writer = RemoteUnreadBadgeWriter(write: { count, completion in
            counts.append(count)
            completion(count == 0)
        }, retry: { retries.append($0) })
        writer.update(count: 6)
        writer.update(count: 0)
        retries.removeFirst()()
        XCTAssertEqual(counts, [6, 0])
    }

    func testNewCompletionDuringClearUsesLatestCount() {
        var counts: [Int] = []
        var completions: [(Bool) -> Void] = []
        let writer = RemoteUnreadBadgeWriter(write: { count, completion in
            counts.append(count)
            completions.append(completion)
        })
        writer.update(count: 0)
        writer.update(count: 2)
        completions.removeFirst()(false)
        XCTAssertEqual(counts, [0, 2])
        completions.removeFirst()(true)
    }
}

final class RemoteBackgroundSyncLeaseTests: XCTestCase {
    private final class Harness {
        var expirations: [() -> Void] = []
        var flushes: [() -> Void] = []
        var ended: [Int] = []
        var pauses = 0
        var denied = false
        lazy var lease = RemoteBackgroundSyncLease(begin: { [unowned self] expire in
            expirations.append(expire)
            return denied ? nil : expirations.count
        }, end: { [unowned self] in ended.append($0) },
        pause: { [unowned self] in pauses += 1 },
        flushBadge: { [unowned self] in flushes.append($0) })
    }

    func testNoWorkPausesWithoutRequestingBudget() {
        let h = Harness()
        h.lease.enterBackground(hasWork: false)
        XCTAssertEqual(h.pauses, 1)
        XCTAssertTrue(h.expirations.isEmpty)
    }

    func testRunningTaskKeepsConnectionAndCompletionWaitsForBadge() {
        let h = Harness()
        h.lease.enterBackground(hasWork: true)
        XCTAssertTrue(h.lease.keepingConnection)
        XCTAssertEqual(h.pauses, 0)
        h.lease.update(hasWork: true)
        XCTAssertEqual(h.pauses, 0)
        h.lease.update(hasWork: false)
        XCTAssertEqual(h.pauses, 1)
        XCTAssertTrue(h.ended.isEmpty)
        h.flushes.removeFirst()()
        XCTAssertEqual(h.ended, [1])
        h.expirations[0]()
        XCTAssertEqual(h.pauses, 1)
    }

    func testExpirationStopsEvenWithRunningTasksAndCannotRenewInBackground() {
        let h = Harness()
        h.lease.enterBackground(hasWork: true)
        h.expirations[0]()
        h.lease.update(hasWork: true)
        h.lease.enterBackground(hasWork: true)
        XCTAssertEqual(h.ended, [1])
        XCTAssertEqual(h.pauses, 1)
        XCTAssertEqual(h.expirations.count, 1)
        XCTAssertFalse(h.lease.keepingConnection)
    }

    func testDeniedBudgetImmediatelyPauses() {
        let h = Harness()
        h.denied = true
        h.lease.enterBackground(hasWork: true)
        XCTAssertEqual(h.pauses, 1)
        XCTAssertFalse(h.lease.keepingConnection)
        XCTAssertTrue(h.ended.isEmpty)
    }

    func testForegroundAndNewLeaseIgnoreOldExpirationAndBadgeCallbacks() {
        let h = Harness()
        h.lease.enterBackground(hasWork: true)
        h.lease.update(hasWork: false)
        h.lease.enterForeground()
        h.lease.enterBackground(hasWork: true)
        h.expirations[0]()
        h.flushes[0]()
        XCTAssertEqual(h.ended, [1])
        XCTAssertEqual(h.pauses, 1)
        XCTAssertTrue(h.lease.keepingConnection)
        h.lease.enterForeground()
        XCTAssertEqual(h.ended, [1, 2])
    }

    func testExpirationCanReleaseWhileBadgeCallbackIsDelayed() {
        let h = Harness()
        h.lease.enterBackground(hasWork: true)
        h.lease.update(hasWork: false)
        h.expirations[0]()
        h.flushes[0]()
        XCTAssertEqual(h.ended, [1])
        XCTAssertFalse(h.lease.keepingConnection)
    }

    func testAccountResetCancelsLeaseAndOldCallbacks() {
        let h = Harness()
        h.lease.enterBackground(hasWork: true)
        h.lease.cancel()
        h.expirations[0]()
        XCTAssertEqual(h.ended, [1])
        XCTAssertEqual(h.pauses, 1)
        XCTAssertFalse(h.lease.keepingConnection)
    }

    func testBadgeDrainWaitsForNewestWriteAndRetries() {
        var completions: [(Bool) -> Void] = []
        var retries: [() -> Void] = []
        var finished = false
        let writer = RemoteUnreadBadgeWriter(write: { _, completion in completions.append(completion) },
                                             retry: { retries.append($0) })
        writer.update(count: 1)
        writer.whenIdle { finished = true }
        writer.update(count: 0)
        completions.removeFirst()(true)
        XCTAssertFalse(finished)
        completions.removeFirst()(false)
        XCTAssertFalse(finished)
        retries.removeFirst()()
        completions.removeFirst()(true)
        XCTAssertTrue(finished)
    }
}

final class RemoteSessionReadStateTests: XCTestCase {
    private let baseline = RemoteResponseActivityDateParser.date(from: "2026-10-27T00:00:00Z")!
    private let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")

    private func session(_ id: String = "s", run: String? = "r1", status: String = "running",
                         version: String = "1", seq: String? = nil, finished: String? = nil, control: String? = nil,
                         createdAt: String = "2026-10-26T00:00:00Z",
                         updatedAt: String = "2026-10-27T01:00:00Z") throws -> RemoteSessionSummary {
        var json: [String: Any] = [
            "sessionId": id, "deviceId": "d", "deviceName": "desktop", "devicePlatform": "mac",
            "deviceAppVersion": "1", "deviceMetadataVersion": "1", "title": "Task", "origin": "desktop",
            "preview": "result", "createdAt": createdAt, "updatedAt": updatedAt,
            "localStatus": status == "succeeded" ? "completed" : status, "controlVersion": control ?? version,
            "latestSeq": seq ?? version, "syncStatus": "ready"
        ]
        if let run {
            var value: [String: Any] = ["runId": run, "status": status, "statusVersion": version]
            value["finishedAt"] = finished
            json["run"] = value
        }
        return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testCatalogReadIsRunScopedAndCannotReopenOnReplay() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(try session(), read: false)
        var done = try session(status: "succeeded", version: "2")
        done.lastReadRunId = "r1"
        let decoded = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONEncoder().encode(done))
        XCTAssertEqual(decoded.lastReadRunId, "r1")
        _ = state.observe(decoded, read: false)
        XCTAssertTrue(state.unreadIDs.isEmpty)
        done.lastReadRunId = nil
        _ = state.observe(done, read: false)
        XCTAssertTrue(state.unreadIDs.isEmpty)
        var later = try session(run: "r2", status: "succeeded", version: "3")
        later.lastReadRunId = "r1"
        _ = state.observe(later, read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testSocketReadBeforeCompletionAndPendingRetryIsolation() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        let receipt = RemoteReadReceipt(deviceId: "d", sessionId: "s", runId: "r1")
        let frame = Data(#"{"type":"session.read.changed","deviceId":"d","sessionId":"s","runId":"r1"}"#.utf8)
        XCTAssertEqual(try RemoteFrameCodec.decode(frame, maximumBytes: 256), .sessionRead(receipt))
        tracker.observe([try session()], serverTime: "")
        tracker.receive(receipt, scope: scope)
        tracker.receive(.init(deviceId: "d", sessionId: "s", runId: "older"), scope: scope)
        tracker.observe([try session(status: "succeeded", version: "2")], serverTime: "")
        XCTAssertTrue(store.state.unreadIDs.isEmpty)
        let later = try session(run: "r2", status: "succeeded", version: "3")
        tracker.observe([later], serverTime: "")
        tracker.receive(receipt, scope: scope)
        XCTAssertEqual(store.state.unreadIDs, ["s"])
        var attempts = 0
        tracker.sendRead = { _, value, reply in
            XCTAssertEqual(value.runId, "r2")
            attempts += 1
            reply(attempts > 1)
        }
        tracker.markDisplayed(later)
        XCTAssertTrue(store.state.unreadIDs.isEmpty)
        XCTAssertEqual(store.state.entries["s"]?.pendingRead, true)
        tracker.flushReads()
        XCTAssertEqual(store.state.entries["s"]?.pendingRead, false)
        XCTAssertEqual(attempts, 2)
    }

    func testReconnectQueriesUnreadPagesAndRejectsNewerTurn() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        let done = try (0..<101).map { try session(String($0), status: "succeeded", finished: "2026-10-27T01:00:00Z") }
        tracker.observe(done, serverTime: "")
        var replaced: String?
        let finished = expectation(description: "two pages")
        var pages: [Int] = []
        tracker.queryReads = { _, device, ids, reply in
            pages.append(ids.count)
            if replaced == nil, let id = ids.first {
                replaced = id
                do {
                    tracker.observe([try self.session(id, run: "r2", status: "succeeded", version: "2")], serverTime: "")
                } catch { XCTFail("Invalid fixture: \(error)") }
            }
            reply(ids.map { .init(deviceId: device, sessionId: $0, runId: "r1") })
            if pages.count == 2 { finished.fulfill() }
        }
        tracker.canSync = { _ in false }
        tracker.reconcileReads()
        XCTAssertTrue(pages.isEmpty)
        tracker.canSync = { _ in true }
        tracker.reconcileReads()
        wait(for: [finished], timeout: 2)
        XCTAssertEqual(pages, [100, 1])
        XCTAssertEqual(store.state.unreadIDs, [try XCTUnwrap(replaced)])
    }

    func testLegacyServerDoesNotQueueReadsAndLaterRunMetadataPreservesLocalState() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.allowsRemoteReads = false
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        let legacy = try session("legacy", run: nil, status: "succeeded")
        var done = try session(status: "succeeded")
        done.lastReadRunId = "r1"
        tracker.observe([legacy, done], serverTime: "", locallyCreatedIDs: ["legacy", "s"])
        XCTAssertEqual(store.state.unreadIDs, ["legacy", "s"])
        tracker.markDisplayed(done)
        tracker.markDisplayed(legacy)
        tracker.observe([try session("legacy", status: "succeeded")], serverTime: "")
        tracker.allowsRemoteReads = true
        tracker.sendRead = { _, _, _ in XCTFail("Legacy views must not produce an upload backlog") }
        tracker.flushReads()
        XCTAssertEqual(store.state.entries["legacy"]?.runId, "r1")
        XCTAssertTrue(store.state.unreadIDs.isEmpty)
        XCTAssertTrue(store.state.entries.values.allSatisfy { !$0.pendingRead })
    }

    func testOfflineReadSurvivesControlOnlyRefreshAndRestartButNotANewerRun() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        _ = state.observe(done, read: false)
        _ = state.observe(done, read: true)
        XCTAssertNil(state.observe(try session(control: "2"), read: false))
        let entry = try XCTUnwrap(state.entries["s"])
        let data = try JSONEncoder().encode(entry)
        XCTAssertTrue(try JSONDecoder().decode(RemoteSessionReadState.Entry.self, from: data).pendingRead)
        var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        for invalid in [NSNull(), "true", 1] as [Any] {
            fields["pendingRead"] = invalid
            let old = try JSONDecoder().decode(RemoteSessionReadState.Entry.self,
                from: JSONSerialization.data(withJSONObject: fields))
            XCTAssertFalse(old.pendingRead)
        }
        fields["pendingRead"] = true
        fields["unread"] = true
        XCTAssertFalse(try JSONDecoder().decode(RemoteSessionReadState.Entry.self,
            from: JSONSerialization.data(withJSONObject: fields)).pendingRead)
        _ = state.observe(try session(run: "new", status: "succeeded", version: "3"), read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
        XCTAssertEqual(state.entries["s"]?.pendingRead, false)
    }

    func testLateDetailOrCatalogQueriesOnlyNewUnreadRunsAndCoalescesWhileBusy() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        let old = try session("old", status: "succeeded")
        let late = try session("late", status: "succeeded")
        tracker.observe([old], serverTime: "", locallyCreatedIDs: ["old"])
        let version = tracker.reconciliationVersion
        let finished = expectation(description: "late run checked")
        var requests: [[String]] = []
        var first: (([RemoteReadReceipt]?) -> Void)?
        tracker.queryReads = { _, device, ids, reply in
            requests.append(ids)
            if first == nil { first = reply; return }
            reply([.init(deviceId: device, sessionId: "late", runId: "r1")])
            finished.fulfill()
        }
        tracker.reconcileReads()
        XCTAssertNotEqual(version, tracker.reconciliationVersion)
        tracker.observe([old, late], serverTime: "", locallyCreatedIDs: ["late"], checkNewCompletions: true)
        tracker.observe([late], serverTime: "", checkNewCompletions: true)
        first?([])
        wait(for: [finished], timeout: 2)
        XCTAssertEqual(requests, [["old"], ["late"]])
        XCTAssertEqual(store.state.unreadIDs, ["old"])
        XCTAssertEqual(store.state.entries["late"]?.pendingRead, false)
    }

    func testQueryRevalidatesQueuedCompletionsAndRejectsInvalidCacheKeys() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        let done = try (0..<101).map { try session(String($0), status: "succeeded", finished: "2026-10-27T01:00:00Z") }
        let invalid = try session("pending:local", status: "succeeded", finished: "2026-10-27T01:00:00Z")
        var calls = 0
        tracker.queryReads = { _, _, ids, reply in
            calls += 1
            XCTAssertEqual(ids.count, 100)
            XCTAssertFalse(ids.contains(invalid.sessionId))
            if let remaining = done.first(where: { !ids.contains($0.sessionId) }) {
                tracker.forget(sessionID: remaining.sessionId)
            }
            reply([])
        }
        tracker.reconcileReads()
        tracker.observe(done + [invalid], serverTime: "")
        store.loads[0](.success(.init(baseline: baseline)))
        let processed = expectation(description: "next batch checked")
        DispatchQueue.main.async { processed.fulfill() }
        wait(for: [processed], timeout: 2)
        XCTAssertEqual(calls, 1)
    }

    func testNewConnectionRechecksReadsMissedDuringAnOlderQuery() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        tracker.observe([try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")], serverTime: "")
        let second = expectation(description: "new connection checked")
        var first: (([RemoteReadReceipt]?) -> Void)?
        tracker.queryReads = { _, _, _, reply in
            if first == nil { first = reply; return }
            reply([.init(deviceId: "d", sessionId: "s", runId: "r1")])
            second.fulfill()
        }
        tracker.reconcileReads()
        tracker.reconcileReads()
        first?([])
        wait(for: [second], timeout: 2)
        XCTAssertTrue(store.state.unreadIDs.isEmpty)
    }

    func testFailedUploadDoesNotBlockAnotherSessionAndCancelledCallbackIsIgnored() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads[0](.success(.init(baseline: baseline)))
        let done = try ["a", "b"].map { try session($0, status: "succeeded", finished: "2026-10-27T01:00:00Z") }
        tracker.observe(done, serverTime: "")
        var sent: [String] = []
        var pending: ((Bool) -> Void)?
        tracker.sendRead = { _, receipt, reply in
            sent.append(receipt.sessionId)
            if receipt.sessionId == "a" { reply(false) } else { pending = reply }
        }
        done.forEach(tracker.markDisplayed)
        XCTAssertEqual(sent, ["a", "b"])
        tracker.cancelReadUpload()
        pending?(true)
        XCTAssertEqual(store.state.entries["b"]?.pendingRead, true)
    }

    func testBackgroundActivityPreservesOtherPagesAndRejectsStaleRunState() throws {
        var activity = RemoteBackgroundSessionActivity()
        activity.observe([try session("a"), try session("b")])
        activity.observe([try session("a", status: "succeeded", version: "2")])
        XCTAssertTrue(activity.hasWork, "Other catalog pages must remain tracked")
        activity.observe([try session("b", status: "failed", version: "2")])
        XCTAssertFalse(activity.hasWork)
        activity.observe([try session("a"), try session("b", status: "running", version: "2")])
        XCTAssertFalse(activity.hasWork, "Old caches must not revive terminal runs")
        activity.observe([try session("a", run: "r2", version: "3")])
        XCTAssertTrue(activity.hasWork)
        activity.forget(deviceID: "d")
        XCTAssertFalse(activity.hasWork)
    }

    func testDrawerProgressSurvivesRepeatedCatalogsAndIgnoresReplayedEvents() throws {
        var activity = RemoteBackgroundSessionActivity()
        let start = baseline.addingTimeInterval(3600)
        let running = try session()
        activity.observe([running], now: start)
        XCTAssertEqual(activity.lastProgressDate(for: "s"), start)
        activity.observe([running], now: start.addingTimeInterval(700))
        XCTAssertEqual(activity.lastProgressDate(for: "s"), start, "Polling is not execution progress")
        activity.recordProgress(sessionID: "s", seq: "2", now: start.addingTimeInterval(701))
        XCTAssertEqual(activity.lastProgressDate(for: "s"), start.addingTimeInterval(701))
        activity.recordProgress(sessionID: "s", seq: "2", now: start.addingTimeInterval(1400))
        activity.recordProgress(sessionID: "s", seq: "1", now: start.addingTimeInterval(1500))
        XCTAssertEqual(activity.lastProgressDate(for: "s"), start.addingTimeInterval(701))
        activity.observe([running], now: start.addingTimeInterval(1600))
        XCTAssertEqual(activity.lastProgressDate(for: "s"), start.addingTimeInterval(701))
        activity.observe([try session(status: "succeeded", version: "3")], now: start.addingTimeInterval(1700))
        activity.observe([running], now: start.addingTimeInterval(1800))
        XCTAssertEqual(activity.latestSummary(for: "s")?.run?.status, "succeeded")
        XCTAssertFalse(activity.hasWork)
        activity.forget(sessionID: "s")
        XCTAssertNil(activity.lastProgressDate(for: "s"))
        XCTAssertNil(activity.latestSummary(for: "s"))
        activity.recordProgress(sessionID: "s", seq: "4")
        XCTAssertNil(activity.lastProgressDate(for: "s"), "Late callbacks cannot restore deleted sessions")
    }

    func testDrawerActivityIsolatedAcrossSessionsAndClearedByDevice() throws {
        var activity = RemoteBackgroundSessionActivity()
        let start = baseline.addingTimeInterval(3600)
        activity.observe([try session("a"), try session("b")], now: start)
        activity.recordProgress(sessionID: "a", seq: "2", now: start.addingTimeInterval(700))
        XCTAssertEqual(activity.lastProgressDate(for: "b"), start)
        XCTAssertTrue(activity.hasWork, "Display timeout must not stop background execution observation")
        activity.forget(deviceID: "d")
        XCTAssertNil(activity.lastProgressDate(for: "a"))
        XCTAssertNil(activity.lastProgressDate(for: "b"))
        XCTAssertFalse(activity.hasWork)
    }

    func testHistoricalBackfillNeverStampsWallClockTimeOrReordersAgents() throws {
        var activity = RemoteBackgroundSessionActivity()
        let syncNow1 = RemoteCommandDate.date("2026-12-08T17:19:00Z")!
        let syncNow2 = RemoteCommandDate.date("2026-12-08T17:19:30Z")!
        let syncNow3 = RemoteCommandDate.date("2026-12-08T17:20:00Z")!

        let pptUpdatedAt = "2026-12-08T16:00:00Z"
        let testOldUpdatedAt = "2026-12-04T10:00:00Z"
        let testOldUpdatedAt2 = "2026-12-04T10:05:00Z"
        let productOldUpdatedAt = "2026-12-05T09:00:00Z"

        let ppt = try session("ppt-1", run: "r-ppt", status: "succeeded", version: "1", seq: "2",
                              finished: pptUpdatedAt, updatedAt: pptUpdatedAt)
        let testV1 = try session("test-1", run: "r-test", status: "succeeded", version: "1", seq: "1",
                                 finished: testOldUpdatedAt, updatedAt: testOldUpdatedAt)
        let productV1 = try session("prod-1", run: nil, status: "completed", version: "1", seq: "1",
                                    updatedAt: productOldUpdatedAt)

        activity.observe([ppt, testV1, productV1], now: syncNow1)

        // Historical backfill advances seq/version/updatedAt on older completed sessions.
        let testV2 = try session("test-1", run: "r-test", status: "succeeded", version: "2", seq: "10",
                                 finished: testOldUpdatedAt2, updatedAt: testOldUpdatedAt2)
        activity.observe([testV2], now: syncNow2)
        activity.recordProgress(sessionID: "test-1", seq: "11", now: syncNow2)

        XCTAssertEqual(activity.lastProgressDate(for: "test-1"), RemoteCommandDate.date(testOldUpdatedAt2))
        XCTAssertEqual(activity.drawerTaskActivity(for: testV2).displayUpdatedAt, RemoteCommandDate.date(testOldUpdatedAt2))

        // Another agent's historical nil-run session receives backfilled run metadata and seq bump.
        let productV2 = try session("prod-1", run: "r-prod", status: "succeeded", version: "2", seq: "8",
                                    finished: productOldUpdatedAt, updatedAt: productOldUpdatedAt)
        activity.observe([productV2], now: syncNow3)

        XCTAssertEqual(activity.lastProgressDate(for: "prod-1"), RemoteCommandDate.date(productOldUpdatedAt))
        XCTAssertEqual(activity.drawerTaskActivity(for: productV2).displayUpdatedAt, RemoteCommandDate.date(productOldUpdatedAt))

        // Drawer Agent ordering stays strictly ordered by authoritative session updatedAt.
        let ordered = DrawerAgentOrderPolicy.orderedIDs(items: [
            .init(id: "main", isMain: true, hasActiveRun: false, hasUnread: false, latestActivityDate: nil, catalogIndex: 0),
            .init(id: "test", isMain: false, hasActiveRun: false, hasUnread: false,
                  latestActivityDate: activity.drawerTaskActivity(for: testV2).displayUpdatedAt, catalogIndex: 1),
            .init(id: "ppt", isMain: false, hasActiveRun: false, hasUnread: false,
                  latestActivityDate: activity.drawerTaskActivity(for: ppt).displayUpdatedAt, catalogIndex: 2),
            .init(id: "product", isMain: false, hasActiveRun: false, hasUnread: false,
                  latestActivityDate: activity.drawerTaskActivity(for: productV2).displayUpdatedAt, catalogIndex: 3)
        ], pinnedIDs: [])
        XCTAssertEqual(ordered, ["main", "ppt", "product", "test"])
    }

    func testDrawerTaskActivitySeparatesRunningHeartbeatFromDisplayTimestamp() throws {
        var activity = RemoteBackgroundSessionActivity()
        let updatedAt = "2026-12-07T12:00:00Z"
        let start = RemoteCommandDate.date(updatedAt)!
        let heartbeat = start.addingTimeInterval(900)
        let pendingNow = start.addingTimeInterval(1200)

        let runningV1 = try session("run-1", run: "r1", status: "running", version: "1", seq: "1", updatedAt: updatedAt)
        let runningV2 = try session("run-1", run: "r1", status: "running", version: "1", seq: "5", updatedAt: updatedAt)

        activity.observe([runningV1], now: start)
        activity.observe([runningV2], now: heartbeat)

        let live = activity.drawerTaskActivity(for: runningV2)
        XCTAssertEqual(live.lastProgressAt, heartbeat, "In-flight progress extends loading timeout")
        XCTAssertEqual(live.displayUpdatedAt, start, "Display/sort timestamp stays authoritative")
        XCTAssertFalse(live.isPendingExecution)

        let pending = activity.drawerTaskActivity(for: runningV2, pendingUpdatedAt: pendingNow)
        XCTAssertEqual(pending.lastProgressAt, pendingNow)
        XCTAssertEqual(pending.displayUpdatedAt, pendingNow, "Local pending submission advances display timestamp")
        XCTAssertTrue(pending.isPendingExecution)
    }

    func testAppliedLaunchReceiptMustWaitForRunProjection() throws {
        var activity = RemoteBackgroundSessionActivity()
        activity.observe([try session(status: "succeeded", version: "2")])
        let request = RemoteCommandRequest.sendMessage(deviceId: "d", sessionId: "s",
            controlVersion: "2", text: "next", expiresAt: "2026-10-27T03:00:00Z")
        let response = RemoteCommand(commandId: request.commandId, type: .sendMessage,
            deviceId: "d", sessionId: "s", runId: "r2", status: "applied", statusVersion: "1",
            acceptedAt: nil, updatedAt: "2026-10-27T02:00:00Z", expiresAt: request.expiresAt,
            result: nil, error: nil)
        var command = RemotePendingCommand(request: request, requestBody: Data(), bodyHash: "",
            status: .applied, response: response, firstSubmittedAt: nil, nextReconcileAt: nil, updatedAt: Date())
        XCTAssertFalse(activity.hasWork)
        XCTAssertTrue(activity.needsExecutionObservation(command), "Applied does not mean the new run finished")
        command.status = .rejected
        XCTAssertFalse(activity.needsExecutionObservation(command))
        command.status = .applied
        activity.observe([try session(run: "r2", status: "running", version: "3")])
        XCTAssertFalse(activity.needsExecutionObservation(command))
        XCTAssertTrue(activity.hasWork)
        activity.observe([try session(run: "r2", status: "succeeded", version: "4")])
        XCTAssertFalse(activity.hasWork)
        XCTAssertFalse(activity.needsExecutionObservation(command))
        activity.observe([try session(run: "r3", status: "succeeded", version: "5")])
        XCTAssertFalse(activity.needsExecutionObservation(command), "Old receipts must not revive completed runs")
    }

    func testAppliedCreateWithoutRunIDStopsMaskingUnreadCompletion() throws {
        let request = RemoteCommandRequest.createSession(deviceId: "d", text: "task",
            agentId: "main", expiresAt: "2026-10-27T03:00:00Z")
        let response = RemoteCommand(commandId: request.commandId, type: .createSession,
            deviceId: "d", sessionId: "s", runId: nil, status: "applied", statusVersion: "1",
            acceptedAt: nil, updatedAt: "2026-10-27T02:00:00Z", expiresAt: request.expiresAt, result: nil, error: nil)
        let command = RemotePendingCommand(request: request, requestBody: Data(), bodyHash: "",
            status: .applied, response: response, firstSubmittedAt: nil, nextReconcileAt: nil, updatedAt: Date())
        for runID: String? in ["r1", nil] {
            var activity = RemoteBackgroundSessionActivity()
            var readState = RemoteSessionReadState()
            readState.baseline = Date.distantPast
            let syncing = try session(run: nil, status: "syncing", version: "0")
            activity.observe([syncing])
            _ = readState.observe(syncing, read: false)
            XCTAssertTrue(activity.needsExecutionObservation(command))

            if let runID {
                let starting = try session(run: runID, status: "starting", version: "1")
                activity.observe([starting])
                XCTAssertTrue(activity.hasWork || activity.needsExecutionObservation(command),
                              "Keep observing the launch while the run is starting")
            }

            let completed = try session(run: runID, status: "succeeded", version: "2")
            activity.observe([completed])
            _ = readState.observe(completed, read: false)
            XCTAssertFalse(activity.needsExecutionObservation(command))
            XCTAssertTrue(readState.unreadIDs.contains("s"))
        }
    }

    func testReconcilingRunAndMalformedTerminalSummaryCannotPauseConnection() throws {
        var activity = RemoteBackgroundSessionActivity()
        activity.observe([try session(status: "reconciling")])
        XCTAssertTrue(activity.hasWork)
        activity.observe([try session(status: "succeeded", version: "invalid", seq: "2")])
        XCTAssertTrue(activity.hasWork)
        activity.observe([try session(status: "interrupted", version: "2")])
        XCTAssertFalse(activity.hasWork)
    }

    func testDeleteDuringInitialLoadDoesNotReinsertQueuedObservation() throws {
        for device in [false, true] {
            let store = ReadStoreStub()
            let tracker = RemoteSessionReadTracker(store: store)
            tracker.configure(scope: scope)
            tracker.observe([try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")], serverTime: "2026-10-27T02:00:00Z")
            if device { tracker.forget(deviceID: "d") } else { tracker.forget(sessionID: "s") }
            // The database deletion completed while its original load callback was waiting on the UI queue.
            store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
            XCTAssertNil(store.state.entries["s"])
            XCTAssertEqual(store.writes, 0)
        }
    }

    func testFailedLoadCanRetryOnForeground() {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.failure(.unavailable))
        tracker.retryPersistence()
        XCTAssertEqual(store.loads.count, 1)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
    }

    func testRecoveryRequestedDuringFailedLoadIsRetriedForSameOwnerOnly() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var loaded = RemoteSessionReadState(baseline: baseline)
        _ = loaded.observe(try session(status: "succeeded"), read: false, locallyCreated: true)
        var requests = 0
        tracker.queryReads = { _, device, ids, reply in
            requests += 1
            reply([.init(deviceId: device, sessionId: ids[0], runId: "r1")])
        }
        tracker.configure(scope: scope)
        tracker.reconcileReads()
        store.loads.removeFirst()(.failure(.unavailable))
        tracker.retryPersistence()
        store.loads.removeFirst()(.success(loaded))
        XCTAssertEqual(requests, 1)
        tracker.reconcileReads()
        tracker.configure(scope: RemoteOwnerScope(userId: "other", scopeKey: "personal", mobileDeviceId: "phone"))
        store.loads.removeFirst()(.success(loaded))
        XCTAssertEqual(requests, 1)
    }

    func testOldHistoryAndDuplicateRefreshStayRead() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        let old = try session(status: "succeeded", finished: "2026-10-26T23:59:59Z")
        XCTAssertNotNil(state.observe(old, read: false))
        XCTAssertNil(state.observe(old, read: false))
        XCTAssertTrue(state.unreadIDs.isEmpty)
    }

    func testBackgroundCompletionAcknowledgementAndRerun() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(try session(), read: false)
        let done = try session(status: "succeeded", version: "2")
        _ = state.observe(done, read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
        _ = state.observe(done, read: true)
        XCTAssertTrue(state.unreadIDs.isEmpty)
        XCTAssertNil(state.observe(done, read: false))
        _ = state.observe(try session(run: "r2", version: "3"), read: false)
        _ = state.observe(try session(run: "r2", status: "succeeded", version: "4"), read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testRerunningUnreadTaskClearsDotAndFailuresNeverLightIt() throws {
        for terminal in ["failed", "cancelled", "interrupted"] {
            var state = RemoteSessionReadState(baseline: baseline)
            _ = state.observe(try session(status: "succeeded", finished: "2026-10-27T01:00:00Z"), read: false)
            XCTAssertEqual(state.unreadIDs, ["s"])
            _ = state.observe(try session(run: "r2", version: "2"), read: false)
            XCTAssertTrue(state.unreadIDs.isEmpty)
            _ = state.observe(try session(run: "r2", status: terminal, version: "3"), read: false)
            XCTAssertTrue(state.unreadIDs.isEmpty)
        }
    }

    func testNewCompletionDiscoveredWithoutRunningSnapshot() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(try session(status: "succeeded", finished: "2026-10-27T01:00:00Z"), read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
        _ = state.observe(try session("older", status: "succeeded", finished: "2026-10-26T01:00:00Z"), read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testInvalidMetadataDoesNotMaskRepairedReplyOrGrantAccessToStepLinks() throws {
        let old = try session(status: "succeeded", version: "5", finished: "2026-10-27T01:00:00Z")
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(old, read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
        let limits = RemoteReplyContentValidator.Limits(server: nil)
        let hash = RemoteCommandCodec.hash(Data("ready".utf8))
        func reference(_ contentId: String) -> RemoteReplyContentReference {
            RemoteReplyContentReference(contentId: contentId, version: "1", sizeBytes: "5", sha256: hash, format: "text")
        }
        let candidates = ["bad/0", "bad/1", "bad/2", "bad/3", "valid"].map(reference)
        let usable = candidates.filter { RemoteReplyContentValidator.validatesReference($0, limits: limits) }
        XCTAssertEqual(usable, [reference("valid")])
        let source = "[result](file:///private/report.pdf)"
        let restricted = RemoteMarkdownArtifactLinkContext(entries: [
            .init(id: "report", fileName: "report.pdf", availability: .ready, canOpen: false)
        ])
        let links = RemoteMarkdownLinkProcessor.protect(source, context: restricted)
        let display = links.restore(in: links.markdown)
        XCTAssertFalse(display.contains("file:///"))
        XCTAssertFalse(display.contains("data-artifact-id"))
        let block: [String: Any] = ["type": "markdown", "contentRef": try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(try XCTUnwrap(usable.first)))]
        let raw: [String: Any] = ["messageId": "answer", "ordinal": "5", "revision": "2", "runId": "r1",
            "role": "assistant", "status": "complete", "createdAt": "2026-10-27T01:00:00Z",
            "contentState": "complete", "preview": "result", "blocks": [block]]
        let answer = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: raw))
        let cache = RemoteSessionCache(session: old, messages: [.message(answer)], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "5", cacheGeneration: 1)
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true, partial: false))
        XCTAssertTrue(RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true, partial: false,
                                                              contentIsLoaded: { usable.contains($0) }))
        _ = state.observe(old, read: true)
        XCTAssertTrue(state.unreadIDs.isEmpty)
        _ = state.observe(try session(run: "r2", status: "succeeded", version: "6"), read: false)
        XCTAssertNil(state.observe(old, read: true))
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testStaleCacheCannotClearNewRunOrRestoreAnOldDot() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        let old = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        _ = state.observe(old, read: false)
        _ = state.observe(try session(run: "r2", version: "2"), read: false)
        let current = try session(run: "r2", status: "succeeded", version: "3")
        _ = state.observe(current, read: false)
        XCTAssertNil(state.observe(old, read: true))
        XCTAssertEqual(state.unreadIDs, ["s"])
        _ = state.observe(current, read: true)
        XCTAssertNil(state.observe(old, read: false))
        XCTAssertTrue(state.unreadIDs.isEmpty)
    }

    func testFirstLegacyCompletionWithoutFinishTimeUsesCreationEvidence() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        let history = try session("history", run: nil, status: "succeeded")
        let local = try session("local", run: nil, status: "succeeded")
        let new = try session("new", run: nil, status: "succeeded", createdAt: "2026-10-27T00:01:00Z")
        _ = state.observe(history, read: false)
        _ = state.observe(local, read: false, locallyCreated: true)
        _ = state.observe(new, read: false)
        XCTAssertEqual(state.unreadIDs, ["local", "new"])
        _ = state.observe(local, read: true)
        _ = state.observe(local, read: false, locallyCreated: true)
        XCTAssertEqual(state.unreadIDs, ["new"])
    }

    func testLegacySessionUsesObservedCompletionTransition() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(try session(run: nil), read: false)
        let done = try session(run: nil, status: "succeeded", version: "2")
        _ = state.observe(done, read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
        _ = state.observe(done, read: true)
        // A rename/summary update must not create another completion.
        _ = state.observe(try session(run: nil, status: "succeeded", version: "3"), read: false)
        XCTAssertTrue(state.unreadIDs.isEmpty)
        // A legacy rerun has no run ID or status version to distinguish it from the previous turn.
        _ = state.observe(try session(run: nil, version: "4"), read: false)
        _ = state.observe(try session(run: nil, status: "succeeded", version: "5"), read: false)
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testLoadingReplayAndReadBeforeStorageFinishes() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var ids = Set<String>()
        tracker.onChange = { ids = $0 }
        tracker.configure(scope: scope)
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        tracker.markDisplayed(done)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        XCTAssertTrue(ids.isEmpty)
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
        let writes = store.writes
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(store.writes, writes, "Identical refreshes must not write to storage")
    }

    func testAccountSwitchRejectsOldLoadAndLoadFailureDoesNotOverwriteStorage() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var ids = Set<String>()
        tracker.onChange = { ids = $0 }
        tracker.configure(scope: scope)
        tracker.observe([try session()], serverTime: "2026-10-27T02:00:00Z")
        tracker.configure(scope: RemoteOwnerScope(userId: "other", scopeKey: "personal", mobileDeviceId: "phone"))
        var old = RemoteSessionReadState(baseline: baseline)
        _ = old.observe(try session(status: "succeeded", finished: "2026-10-27T01:00:00Z"), read: false)
        store.loads.removeFirst()(.success(old))
        store.loads.removeFirst()(.failure(.unavailable))
        tracker.observe([try session()], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertTrue(ids.isEmpty)
        XCTAssertEqual(store.writes, 0)
    }

    func testWriteFailureRetriesWithoutBlockingReadState() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        store.failWrites = true
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(store.writes, 1)
        store.failWrites = false
        tracker.markDisplayed(done)
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
        XCTAssertEqual(store.writes, 2)
    }

    func testBadgeFailureDoesNotPreventReadPersistenceOrRestoreUnreadOnReload() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var counts: [Int] = []
        var ids = Set<String>()
        let badge = RemoteUnreadBadgeWriter(write: { count, completion in
            counts.append(count)
            completion(false) // Permission denied / system write failure.
        }, retry: { _ in })
        tracker.onChange = { ids = $0; badge.update(count: $0.count) }
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(ids, ["s"])
        tracker.markDisplayed(done)
        XCTAssertTrue(ids.isEmpty)
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
        tracker.reset()
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(store.state))
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertTrue(ids.isEmpty)
        XCTAssertEqual(counts.last, 0)
    }

    func testReadDeletionRevocationAndLogoutClearBadgeAfterInflightCompletion() throws {
        for action in 0..<4 {
            let store = ReadStoreStub()
            let tracker = RemoteSessionReadTracker(store: store)
            tracker.configure(scope: scope)
            store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
            var counts: [Int] = []
            var completions: [(Bool) -> Void] = []
            let badge = RemoteUnreadBadgeWriter(write: { count, completion in
                counts.append(count)
                completions.append(completion)
            })
            tracker.onChange = { badge.update(count: $0.count) }
            let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
            tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
            switch action {
            case 0: tracker.markDisplayed(done)
            case 1: tracker.forget(sessionID: "s")
            case 2: tracker.forget(deviceID: "d")
            default: tracker.reset()
            }
            XCTAssertEqual(counts, [1])
            completions.removeFirst()(true)
            XCTAssertEqual(counts, [1, 0])
            completions.removeFirst()(true)
            XCTAssertTrue(completions.isEmpty)
        }
    }

    func testPartialPagesDoNotPruneOtherUnreadTasks() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var ids = Set<String>()
        tracker.onChange = { ids = $0 }
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        for id in ["recent", "history"] {
            tracker.observe([try session(id, status: "succeeded", finished: "2026-10-27T01:00:00Z")], serverTime: "2026-10-27T02:00:00Z")
        }
        tracker.observe([], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(ids, ["recent", "history"])
    }

    func testStreamingDeltasDoNotWriteReadState() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        XCTAssertNotNil(state.observe(try session(), read: false))
        for seq in 2...100 {
            XCTAssertNil(state.observe(try session(seq: String(seq)), read: false))
        }
        XCTAssertNotNil(state.observe(try session(status: "succeeded", version: "2", seq: "101"), read: false))
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testPartialRetriesBackOffAndResetOnProgress() {
        var policy = RemotePartialReadBackoff()
        XCTAssertEqual((0..<7).map { _ in policy.delay(version: ["s", "10"], retryAfterMs: nil) },
                       [2, 4, 8, 16, 32, 60, 60])
        XCTAssertEqual(policy.delay(version: ["s", "10"], retryAfterMs: 2000, activeInterval: 6), 6)
        XCTAssertEqual(policy.delay(version: ["s", "10"], retryAfterMs: 8000, activeInterval: 6), 8)
        XCTAssertEqual(policy.delay(version: ["s", "11"], retryAfterMs: 3000), 3)
        XCTAssertEqual(policy.delay(version: ["s", "12"], retryAfterMs: 92_000, activeInterval: 6), 92)
    }

    func testOnlyVisibleForegroundCompleteResultCanBeAcknowledged() throws {
        let summary = try session(status: "succeeded", version: "2")
        func message(role: String, run: String?, ordinal: String, content: String = "complete") throws -> RemoteMessageItem {
            let json: [String: Any] = ["messageId": ordinal, "ordinal": ordinal, "revision": "1", "runId": run as Any,
                "role": role, "status": "complete", "createdAt": "2026-10-27T01:00:00Z",
                "contentState": content, "preview": "result", "blocks": [["type": "text", "text": "result"]]]
            return .message(try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json)))
        }
        let user = try message(role: "user", run: "r1", ordinal: "1")
        var cache = RemoteSessionCache(session: summary, messages: [user], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "2", cacheGeneration: 1)
        func ready(visible: Bool = true, foreground: Bool = true, partial: Bool = false) -> Bool {
            RemoteSessionReadState.canMarkDisplayed(cache, visible: visible, foreground: foreground, partial: partial)
        }
        XCTAssertFalse(ready(), "User message alone is not a loaded result")
        cache.messages.append(try message(role: "assistant", run: "r0", ordinal: "2"))
        XCTAssertFalse(ready(), "Previous run's response must not acknowledge this run")
        cache.messages.append(try message(role: "assistant", run: "r1", ordinal: "3"))
        XCTAssertTrue(ready())
        XCTAssertFalse(ready(visible: false))
        XCTAssertFalse(ready(foreground: false))
        XCTAssertFalse(ready(partial: true))
        guard case .message(let reply)? = cache.messages.last else { return XCTFail("Expected final reply") }
        XCTAssertEqual(RemoteSessionReadState.latestReplyOnPage(cache.messages), reply)
        XCTAssertNil(RemoteSessionReadState.latestReplyOnPage(cache.messages + [user]))
        XCTAssertTrue(RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true,
            partial: true, verifiedPartialReply: reply))
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(cache, visible: false, foreground: true,
            partial: true, verifiedPartialReply: reply))
        cache.messages.append(try message(role: "assistant", run: "r1", ordinal: "4"))
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true,
            partial: true, verifiedPartialReply: reply))
        let legacyItem = try message(role: "assistant", run: nil, ordinal: "4")
        guard case .message(let legacyReply) = legacyItem else { return XCTFail("Expected legacy reply") }
        cache.messages = [user, legacyItem]
        func legacyReady() -> Bool {
            RemoteSessionReadState.canMarkDisplayed(cache, visible: true, foreground: true,
                partial: true, verifiedPartialReply: legacyReply)
        }
        XCTAssertTrue(legacyReady(), "Latest user message identifies the successful run")
        cache.messages = [legacyItem]
        XCTAssertFalse(legacyReady(), "Run attribution is missing")
        XCTAssertFalse(ready(), "A full snapshot still needs run attribution")
        XCTAssertTrue(RemoteTerminalDelivery.needsReply(cache))
        cache.session = try session(run: nil, status: "succeeded", version: "2")
        XCTAssertFalse(legacyReady(), "Omitted run is ambiguous")
        cache.session.hasExplicitNullRun = true
        XCTAssertTrue(legacyReady(), "Authoritative completed historical session")
        cache.lastAppliedSeq = "1"
        XCTAssertFalse(ready(), "Incomplete synchronization must not clear the dot")
    }

    func testReadIsQueuedBeforeBackgroundWithoutWaitingForWriteCallback() throws {
        let store = ReadStoreStub()
        store.deferCallbacks = true
        let tracker = RemoteSessionReadTracker(store: store)
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(store.callbacks.count, 1)
        tracker.markDisplayed(done)
        XCTAssertEqual(store.writes, 2, "The read write must be submitted before any main-thread callback")
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
        // Simulate a suspended UI followed by an account/scope change.
        tracker.reset()
        store.callbacks.forEach { $0() }
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
    }

    func testOlderFailedWriteCannotRestoreUnreadAfterReadOrRevocation() throws {
        let store = ReadStoreStub()
        store.deferCallbacks = true
        store.failWrites = true
        let tracker = RemoteSessionReadTracker(store: store)
        var ids = Set<String>()
        tracker.onChange = { ids = $0 }
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))
        let done = try session(status: "succeeded", finished: "2026-10-27T01:00:00Z")
        tracker.observe([done], serverTime: "2026-10-27T02:00:00Z")
        store.failWrites = false
        tracker.markDisplayed(done)
        store.callbacks.removeFirst()()
        store.callbacks.removeFirst()()
        tracker.retryPersistence()
        XCTAssertEqual(store.state.entries["s"]?.unread, false)
        XCTAssertTrue(ids.isEmpty)

        store.failWrites = true
        tracker.observe([try session("revoked", status: "succeeded", finished: "2026-10-27T01:00:00Z")], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(ids, ["revoked"])
        tracker.forget(deviceID: "d")
        let callbacks = store.callbacks; store.callbacks = []
        callbacks.forEach { $0() }
        XCTAssertTrue(ids.isEmpty)
        store.failWrites = false
        tracker.retryPersistence()
        XCTAssertNil(store.state.entries["revoked"], "Failed writes must not recreate revoked records")
    }

    func testMalformedVersionsCannotClearUnread() throws {
        var state = RemoteSessionReadState(baseline: baseline)
        _ = state.observe(try session(status: "succeeded", finished: "2026-10-27T01:00:00Z"), read: false)
        XCTAssertNil(state.observe(try session(status: "succeeded", version: "invalid"), read: true))
        XCTAssertNil(state.observe(try session(status: "succeeded", seq: "invalid"), read: true))
        XCTAssertEqual(state.unreadIDs, ["s"])
    }

    func testUnloadedBodyStreamingAndThinkingCannotBeMarkedRead() throws {
        let summary = try session(status: "succeeded", version: "2")
        let reference: [String: Any] = ["contentId": "body", "version": "1", "sizeBytes": "6", "sha256": String(repeating: "a", count: 64), "format": "markdown"]
        func cache(type: String, status: String = "complete", referenced: Bool = false) throws -> RemoteSessionCache {
            var block: [String: Any] = ["type": type, "text": "result"]
            if referenced { block.removeValue(forKey: "text"); block["contentRef"] = reference }
            let json: [String: Any] = ["messageId": "m", "ordinal": "2", "revision": "1", "runId": "r1",
                "role": "assistant", "status": status, "createdAt": "2026-10-27T01:00:00Z",
                "contentState": "complete", "preview": "result", "blocks": [block]]
            let message = try JSONDecoder().decode(RemoteMessage.self, from: JSONSerialization.data(withJSONObject: json))
            return RemoteSessionCache(session: summary, messages: [.message(message)], tools: [], approvals: [],
                messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
                approvalsNextCursor: nil, lastAppliedSeq: "2", cacheGeneration: 1)
        }
        let referenceCache = try cache(type: "markdown", referenced: true)
        XCTAssertFalse(RemoteTerminalDelivery.needsReply(referenceCache))
        XCTAssertTrue(RemoteTerminalDelivery.needsReply(try cache(type: "thinking")))
        XCTAssertTrue(RemoteTerminalDelivery.needsReply(try cache(type: "text", status: "streaming")))
        XCTAssertFalse(RemoteTerminalDelivery.needsReply(try cache(type: "markdown")))
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(referenceCache, visible: true, foreground: true, partial: false))
        XCTAssertTrue(RemoteSessionReadState.canMarkDisplayed(referenceCache, visible: true, foreground: true, partial: false, contentIsLoaded: { _ in true }))
        for type in ["thinking", "tool_input", "tool_output"] {
            XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(try cache(type: type), visible: true, foreground: true, partial: false))
        }
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(try cache(type: "text", status: "streaming"), visible: true, foreground: true, partial: false))
        var unresolved = try cache(type: "text")
        unresolved.messages.append(.reference(RemoteMessageReference(type: "reference", messageId: "later", ordinal: "3", displayOrdinal: nil, revision: "1", preview: "")))
        XCTAssertFalse(RemoteSessionReadState.canMarkDisplayed(unresolved, visible: true, foreground: true, partial: false))
    }

    func testMigrationFailureRollsBackWithoutTouchingConversation() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("rollback.sqlite")
        var store: RemoteStore? = RemoteStore(databaseURL: url)
        let snapshot = try RemoteSessionModelsTests.snapshot()
        let saved = expectation(description: "saved before failed migration")
        store!.replaceSessionSnapshot(snapshot, scope: scope) { _ in saved.fulfill() }
        wait(for: [saved], timeout: 3)
        store = nil
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        // Force the second CREATE to fail, after the first has executed.
        XCTAssertEqual(sqlite3_exec(db, "DROP TABLE remote_read_baselines; PRAGMA user_version = 10", nil, nil, nil), SQLITE_OK)
        sqlite3_close(db)
        store = RemoteStore(databaseURL: url)
        let failed = expectation(description: "migration failed safely")
        store!.inspectSchema { result in
            if case .success = result { XCTFail("Expected failed migration") }
            failed.fulfill()
        }
        wait(for: [failed], timeout: 3)
        store = nil
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        var statement: OpaquePointer?
        XCTAssertEqual(sqlite3_prepare_v2(db, "SELECT (SELECT user_version FROM pragma_user_version), (SELECT count(*) FROM remote_sessions), (SELECT count(*) FROM sqlite_master WHERE name='remote_read_baselines')", -1, &statement, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_step(statement), SQLITE_ROW)
        XCTAssertEqual(sqlite3_column_int(statement, 0), 10)
        XCTAssertEqual(sqlite3_column_int(statement, 1), 1)
        XCTAssertEqual(sqlite3_column_int(statement, 2), 0, "First CREATE must roll back")
        sqlite3_finalize(statement)
        sqlite3_close(db)
    }

    func testVersionTenUpgradePreservesExistingConversation() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("migration.sqlite")
        var store: RemoteStore? = RemoteStore(databaseURL: url)
        let snapshot = try RemoteSessionModelsTests.snapshot()
        let saved = expectation(description: "existing conversation")
        store!.replaceSessionSnapshot(snapshot, scope: scope) {
            if case .failure(let error) = $0 { XCTFail("\(error)") }
            saved.fulfill()
        }
        wait(for: [saved], timeout: 3)
        store = nil
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(db, "DROP TABLE remote_read_entries; DROP TABLE remote_read_baselines; PRAGMA user_version = 10", nil, nil, nil), SQLITE_OK)
        sqlite3_close(db)
        store = RemoteStore(databaseURL: url)
        let restored = expectation(description: "upgraded conversation")
        store!.loadSessionCache(sessionId: snapshot.session.sessionId, scope: scope) {
            XCTAssertEqual(try? $0.get()?.session, snapshot.session)
            restored.fulfill()
        }
        let baseline = expectation(description: "new read state")
        store!.loadReadState(scope: scope) {
            XCTAssertNil(try? $0.get().baseline)
            XCTAssertEqual(try? $0.get().unreadIDs, [])
            baseline.fulfill()
        }
        wait(for: [restored, baseline], timeout: 3)
    }

    func testSQLitePersistenceOwnerIsolationAndClear() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("read.sqlite")
        var store: RemoteStore? = RemoteStore(databaseURL: url)
        var state = RemoteSessionReadState(baseline: baseline)
        let offline = try session("offline", status: "succeeded", finished: "2026-10-27T01:00:00Z")
        _ = state.observe(offline, read: false)
        _ = state.observe(offline, read: true)
        _ = state.observe(try session(status: "succeeded", finished: "2026-10-27T01:00:00Z"), read: false)
        let saved = expectation(description: "saved")
        store!.saveReadState(baseline: baseline, entries: Array(state.entries.values), scope: scope) {
            if case .failure(let error) = $0 { XCTFail("\(error)") }
            saved.fulfill()
        }
        wait(for: [saved], timeout: 3)
        store = nil
        store = RemoteStore(databaseURL: url)
        let loaded = expectation(description: "reopened")
        store!.loadReadState(scope: scope) {
            XCTAssertEqual(try? $0.get().unreadIDs, ["s"])
            XCTAssertEqual(try? $0.get().entries["offline"]?.pendingRead, true)
            loaded.fulfill()
        }
        let isolated = expectation(description: "isolated")
        store!.loadReadState(scope: RemoteOwnerScope(userId: "other", scopeKey: "personal", mobileDeviceId: "phone")) {
            XCTAssertNil(try? $0.get().baseline)
            XCTAssertEqual(try? $0.get().unreadIDs, [])
            isolated.fulfill()
        }
        wait(for: [loaded, isolated], timeout: 3)
        store!.deleteSession(sessionId: "s", scope: scope)
        let deleted = expectation(description: "deleted task read state")
        store!.loadReadState(scope: scope) {
            XCTAssertEqual(try? $0.get().baseline, self.baseline)
            XCTAssertEqual(try? $0.get().unreadIDs, [])
            deleted.fulfill()
        }
        wait(for: [deleted], timeout: 3)
        store!.clearRemoteData(scope: scope)
        let cleared = expectation(description: "cleared")
        store!.loadReadState(scope: scope) {
            XCTAssertNil(try? $0.get().baseline)
            XCTAssertEqual(try? $0.get().unreadIDs, [])
            cleared.fulfill()
        }
        wait(for: [cleared], timeout: 3)
    }

    func testAbnormalTerminationsTrackFailedUnreadSeparatelyAndClearWhenViewedOrRetried() throws {
        for status in ["failed", "interrupted", "timed_out"] {
            var state = RemoteSessionReadState(baseline: baseline)
            _ = state.observe(try session(status: "running", version: "1"), read: false)
            XCTAssertTrue(state.failedUnreadIDs.isEmpty)

            let abnormal = try session(status: status, version: "2")
            _ = state.observe(abnormal, read: false)
            XCTAssertTrue(state.unreadIDs.isEmpty, "Abnormal termination must not light completed-unread")
            XCTAssertEqual(state.failedUnreadIDs, ["s"], "Expected failedUnread for \(status)")

            // Viewing a failed session without assistant text still clears failedUnread once synced.
            let cache = RemoteSessionCache(session: abnormal, messages: [], tools: [], approvals: [],
                messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
                approvalsNextCursor: nil, lastAppliedSeq: "2", cacheGeneration: 1)
            XCTAssertTrue(RemoteSessionReadState.canMarkFailureDisplayed(cache, visible: true, foreground: true, partial: false))
            XCTAssertFalse(RemoteSessionReadState.canMarkFailureDisplayed(cache, visible: false, foreground: true, partial: false))
            XCTAssertFalse(RemoteSessionReadState.canMarkFailureDisplayed(cache, visible: true, foreground: false, partial: false))
            XCTAssertFalse(RemoteSessionReadState.canMarkFailureDisplayed(cache, visible: true, foreground: true, partial: true))

            let laggingCache = RemoteSessionCache(session: abnormal, messages: [], tools: [], approvals: [],
                messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
                approvalsNextCursor: nil, lastAppliedSeq: "1", cacheGeneration: 1)
            XCTAssertFalse(RemoteSessionReadState.canMarkFailureDisplayed(laggingCache, visible: true, foreground: true, partial: false))

            _ = state.observe(abnormal, read: true)
            XCTAssertTrue(state.failedUnreadIDs.isEmpty)
            XCTAssertNil(state.observe(abnormal, read: false), "Re-observing read failure must stay quiet")

            // Rerunning clears any active failedUnread badge immediately.
            let rerunFail = try session(run: "r2", status: status, version: "3")
            _ = state.observe(rerunFail, read: false)
            XCTAssertEqual(state.failedUnreadIDs, ["s"])
            _ = state.observe(try session(run: "r3", status: "running", version: "4"), read: false)
            XCTAssertTrue(state.failedUnreadIDs.isEmpty)
        }

        // User-initiated cancellation is not an abnormal error alert.
        var cancelledState = RemoteSessionReadState(baseline: baseline)
        _ = cancelledState.observe(try session(status: "running", version: "1"), read: false)
        _ = cancelledState.observe(try session(status: "cancelled", version: "2"), read: false)
        XCTAssertTrue(cancelledState.unreadIDs.isEmpty)
        XCTAssertTrue(cancelledState.failedUnreadIDs.isEmpty)
    }

    func testLegacyReadEntryDecodesWithoutFailureFieldsAndUpgradeDoesNotFalseAlert() throws {
        let legacyJSON = """
        {"sessionId":"s","deviceId":"d","runId":"r1","statusVersion":"2","controlVersion":"2","latestSeq":"2","completed":false,"unread":false}
        """.data(using: .utf8)!
        let decoded = try JSONDecoder().decode(RemoteSessionReadState.Entry.self, from: legacyJSON)
        XCTAssertTrue(decoded.isValid)
        XCTAssertFalse(decoded.failed)
        XCTAssertFalse(decoded.failedUnread)

        // Re-observing the same historical failed snapshot after upgrade must stay quiet.
        var state = RemoteSessionReadState(baseline: baseline, entries: ["s": decoded])
        _ = state.observe(try session(run: "r1", status: "failed", version: "2", finished: "2026-10-26T12:00:00Z"), read: false)
        XCTAssertTrue(state.failedUnreadIDs.isEmpty)

        // A genuinely newer failure after baseline does trigger failedUnread.
        _ = state.observe(try session("fresh", run: "r9", status: "failed", version: "1", finished: "2026-10-27T01:00:00Z"), read: false)
        XCTAssertEqual(state.failedUnreadIDs, ["fresh"])
        _ = state.observe(try session("old", run: "r8", status: "failed", version: "1", finished: "2026-10-26T23:59:59Z"), read: false)
        XCTAssertEqual(state.failedUnreadIDs, ["fresh"])
    }

    func testReadTrackerPublishesAndResetsFailedUnreadIDs() throws {
        let store = ReadStoreStub()
        let tracker = RemoteSessionReadTracker(store: store)
        var completedIDs = Set<String>()
        var failedIDs = Set<String>()
        tracker.onChange = { completedIDs = $0 }
        tracker.onFailedUnreadChange = { failedIDs = $0 }
        tracker.configure(scope: scope)
        store.loads.removeFirst()(.success(RemoteSessionReadState(baseline: baseline)))

        let failed = try session("f1", status: "failed", finished: "2026-10-27T01:00:00Z")
        tracker.observe([failed], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertTrue(completedIDs.isEmpty)
        XCTAssertEqual(failedIDs, ["f1"])

        tracker.markDisplayed(failed)
        XCTAssertTrue(failedIDs.isEmpty)

        tracker.observe([try session("f2", status: "interrupted", finished: "2026-10-27T01:30:00Z")], serverTime: "2026-10-27T02:00:00Z")
        XCTAssertEqual(failedIDs, ["f2"])
        tracker.reset()
        XCTAssertTrue(failedIDs.isEmpty)
    }
}

private final class ReadStoreStub: RemoteSessionReadStoring {
    var loads: [(Result<RemoteSessionReadState, RemoteStoreError>) -> Void] = []
    var state = RemoteSessionReadState()
    var writes = 0
    var failWrites = false
    var deferCallbacks = false
    var callbacks: [() -> Void] = []
    func loadReadState(scope: RemoteOwnerScope, completion: @escaping (Result<RemoteSessionReadState, RemoteStoreError>) -> Void) {
        loads.append(completion)
    }
    func saveReadState(baseline: Date, entries: [RemoteSessionReadState.Entry], scope: RemoteOwnerScope,
                       completion: @escaping (Result<Void, RemoteStoreError>) -> Void) {
        writes += 1
        let result: Result<Void, RemoteStoreError> = failWrites ? .failure(.unavailable) : .success(())
        if !failWrites {
            state.baseline = baseline
            for entry in entries { state.entries[entry.sessionId] = entry }
        }
        if deferCallbacks { callbacks.append { completion(result) } }
        else { completion(result) }
    }
}
