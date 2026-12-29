import Combine
import XCTest

final class DesktopScheduleTests: XCTestCase {
    private let binding = DesktopScheduleAccess.Binding(bindingId: UUID().uuidString, bindingVersion: "7", accountEpoch: "42", mode: "manage")
    private let now = ScheduleClock.parse("2027-01-01T00:00:00.000Z")!

    private func json<T: Encodable>(_ value: T) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(value)) as? [String: Any])
    }

    func testSingleExecutionUsesExactInstantAndNoCronFields() throws {
        var draft = DesktopScheduleTiming(now: now, zone: "Asia/Shanghai")
        draft.period = .weekly
        XCTAssertEqual(draft.rule(now: now)?.expr, "0 9 * * 1-5")
        draft.kind = .at
        draft.single = ScheduleClock.parse("2027-05-20T10:23:00.000Z")!
        let rule = try XCTUnwrap(draft.rule(now: now))
        XCTAssertEqual(rule.at, "2027-05-20T02:23:00.000Z")
        XCTAssertEqual(Set(try json(rule).keys), ["kind", "at"])
        let request = DesktopScheduleIntent(create: .init(name: "test", message: "test", enabled: false,
            schedule: rule, agent: .init(agentId: "agent", version: "3", defaultWorkspaceId: "w"), model: .inherit))
        let preview = DesktopSchedulePreview(previewId: UUID().uuidString, validUntil: ScheduleClock.utc(now.addingTimeInterval(90)),
            timeZone: "Asia/Shanghai", enabled: false, schedule: rule, nextRunTimes: [rule.at!],
            agentLabel: nil, modelLabel: nil, workspaceLabel: nil)
        XCTAssertTrue(preview.valid(for: request, now: now))
        XCTAssertFalse(preview.valid(for: request, now: now.addingTimeInterval(91)))
        let before = try json(DesktopScheduleRequest(.preview, binding: binding, now: now, intent: request))
        XCTAssertNil(before["value"])
        XCTAssertEqual((before["intent"] as? [String: Any])?["type"] as? String, "create")
        let after = try json(DesktopScheduleRequest(.create, binding: binding, now: now, intent: request, previewId: preview.previewId))
        XCTAssertEqual(after["type"] as? String, "create")
        XCTAssertEqual(after["bindingVersion"] as? String, "7")
        XCTAssertEqual(after["accountEpoch"] as? String, "42")
        XCTAssertNil(after["intent"])
        XCTAssertEqual((after["value"] as? [String: Any])?["enabled"] as? Bool, false)
        XCTAssertThrowsError(try JSONEncoder().encode(DesktopScheduleRequest(.create, binding: binding, now: now, intent: request)))
    }

    func testWallTimeRejectsGapAndOffersBothFallBackOffsets() {
        var draft = DesktopScheduleTiming(now: now, zone: "America/New_York")
        draft.kind = .at
        draft.single = ScheduleClock.parse("2027-03-14T02:30:00.000Z")!
        XCTAssertNil(draft.rule(now: now))
        draft.single = ScheduleClock.parse("2027-11-07T01:30:00.000Z")!
        XCTAssertEqual(draft.options.count, 2)
        XCTAssertEqual(draft.rule(now: now)?.at, "2027-11-07T05:30:00.000Z")
        draft.later = true
        XCTAssertEqual(draft.rule(now: now)?.at, "2027-11-07T06:30:00.000Z")
    }

    func testFixedIntervalAndWeekdayMapping() throws {
        var draft = DesktopScheduleTiming(now: now, zone: "UTC")
        draft.kind = .every
        draft.interval = "525601"
        XCTAssertNil(draft.rule(now: now))
        draft.interval = "123"
        let rule = try XCTUnwrap(draft.rule(now: now))
        XCTAssertEqual(rule.everyMs, 7_380_000)
        XCTAssertEqual(Set(try json(rule).keys), ["kind", "everyMs", "anchorMs"])
        draft.kind = .cron
        draft.period = .weekly
        draft.weekdays = [6, 7]
        XCTAssertEqual(draft.rule(now: now)?.expr, "0 9 * * 6,0")
    }

    func testReadOnlyDoesNotConferWritesAndReceiptMustBeApplied() throws {
        let view = DesktopScheduleAccess.Binding(bindingId: binding.bindingId, bindingVersion: "7", accountEpoch: "42", mode: "view")
        let access = DesktopScheduleAccess(supported: true, online: true, timeZone: "UTC", reason: nil, serverTime: ScheduleClock.utc(now),
                                           binding: view, actions: ["list", "preview", "create"])
        XCTAssertTrue(access.allows(.list))
        XCTAssertFalse(access.allows(.preview))
        XCTAssertFalse(access.allows(.create))
        let receipt = try JSONDecoder().decode(DesktopScheduleReceipt<DesktopScheduleApplied>.self,
            from: Data(#"{"operationId":"id","status":"accepted","statusVersion":"1"}"#.utf8))
        XCTAssertFalse(receipt.resultStatus(for: .create))
        let list = try json(DesktopScheduleRequest(.list, binding: binding, now: now, filter: .paused))
        XCTAssertEqual(list["stateFilter"] as? String, "paused")
        XCTAssertEqual(list["expiresAt"] as? String, "2027-01-01T00:00:30.000Z")
    }

    func testJournalCannotCrossScopeOrClearAnotherOperation() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let owner = RemoteOwnerScope(userId: "u", scopeKey: "s", mobileDeviceId: "m")
        let record = DesktopScheduleJournal(owner: owner, device: "d1", binding: binding, root: root)
        let other = DesktopScheduleJournal(owner: owner, device: "d2", binding: binding, root: root)
        let item = DesktopScheduleJournal.Entry(operationId: UUID().uuidString, type: .runNow, recordedAt: now)
        try record.record(item)
        try record.clear(UUID().uuidString)
        XCTAssertEqual(try record.read(), item)
        XCTAssertNil(try other.read())
        try record.clear(item.operationId)
        XCTAssertNil(try record.read())
    }
}

extension DesktopScheduleTests {
    private func makeClient(id: String, plans: Bool, current: @escaping () -> Bool) throws -> RemoteSessionService.DesktopScheduleClient {
        let api = RemoteAPIClient(baseURL: URL(string: "https://remote.test")!, session: RemoteURLProtocolStub.session())
        let service = RemoteSessionService(api: api, auth: RemoteAuthStub())
        let grant = #"{"grantId":"g","status":"active","permissions":["sessions:read"]}"#
        let device = try JSONDecoder().decode(RemoteDesktopDevice.self,
            from: Data(RemoteTestFixture.deviceJSON(id: id, grantJSON: grant).utf8))
        let owner = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "mobile-device", syncTarget: RemoteTestFixture.syncTarget)
        return .init(service: service, user: RemoteTestFixture.user, phone: RemoteTestFixture.localDevice, owner: owner,
                     device: device, supportsPlans: plans, supportsHistory: true, current: current)
    }

    @MainActor func testHistoryOnlyNeverRequestsDevicePlans() throws {
        let client = try makeClient(id: "device-a", plans: false, current: { true })
        let other = try makeClient(id: "device-b", plans: false, current: { true })
        let upgraded = try makeClient(id: "device-a", plans: true, current: { true })
        XCTAssertNotEqual(client.viewIdentity, other.viewIdentity)
        XCTAssertNotEqual(client.viewIdentity, upgraded.viewIdentity)
        let store = DesktopScheduleStore(client: client)
        defer { RemoteURLProtocolStub.reset(); store.suspend() }
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/remote/v1/automation-history")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Data-Space-Id"), "test-space")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Remote-Data-Generation"), "1")
            let fields = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems ?? []
            XCTAssertEqual(fields.first { $0.name == "deviceId" }?.value, "device-a")
            XCTAssertEqual(fields.first { $0.name == "kind" }?.value, "scheduled")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"items":[],"nextCursor":null}}"#.utf8))
        }
        let loaded = expectation(description: "Read-only history")
        let observation = store.$loaded.filter { $0 }.first().sink { _ in loaded.fulfill() }
        store.activate(network: true)
        wait(for: [loaded], timeout: 5)
        observation.cancel()
        XCTAssertTrue(store.results)
        XCTAssertFalse(store.canRead)
        XCTAssertFalse(store.canCreate)
    }

    @MainActor func testChangedScopeDropsDelayedPlanReply() throws {
        var isCurrent = true
        let client = try makeClient(id: "device-a", plans: true, current: { isCurrent })
        let store = DesktopScheduleStore(client: client)
        defer { RemoteURLProtocolStub.reset(); store.suspend() }
        let posted = expectation(description: "Only selected device requested")
        let leaked = expectation(description: "No rendering after account switch")
        leaked.isInverted = true
        let bindingID = binding.bindingId
        RemoteURLProtocolStub.install { request in
            let path = request.url!.path
            if path.hasSuffix("/capabilities") {
                XCTAssertEqual(path, "/api/remote/v1/devices/device-a/desktop-schedules/capabilities")
                let json = """
                {"code":0,"data":{"supported":true,"online":true,"serverTime":"2027-01-01T00:00:00.000Z",
                "binding":{"bindingId":"\(bindingID)","bindingVersion":"7","accountEpoch":"42","mode":"view"},
                "actions":["list","get","runs"],"timeZone":"UTC"}}
                """
                return .init(statusCode: 200, data: Data(json.utf8))
            }
            XCTAssertEqual(path, "/api/remote/v1/devices/device-a/desktop-schedules/operations")
            let json = try JSONSerialization.jsonObject(with: RemoteURLProtocolStub.bodyData(for: request)) as! [String: Any]
            XCTAssertEqual(json["type"] as? String, "list")
            XCTAssertEqual(json["bindingId"] as? String, bindingID)
            let operationID = try XCTUnwrap(json["operationId"] as? String)
            posted.fulfill()
            let reply = """
            {"code":0,"data":{"status":"succeeded","statusVersion":"3","operationId":"\(operationID)",
            "result":{"items":[],"observedAt":"2027-01-01T00:00:02.000Z"}}}
            """
            return .init(statusCode: 200, data: Data(reply.utf8), delay: 0.15)
        }
        let observation = store.$loaded.filter { $0 }.sink { _ in leaked.fulfill() }
        store.activate(network: true)
        wait(for: [posted], timeout: 5)
        isCurrent = false
        wait(for: [leaked], timeout: 0.4)
        observation.cancel()
        XCTAssertFalse(store.loaded)
        XCTAssertFalse(store.canCreate)
    }

    func testHiddenTimeFieldsCannotChangeAnExistingIntervalAnchor() {
        let rule = DesktopScheduleRule(kind: "every", everyMs: 3600000, anchorMs: 1750000000000)
        let original = DesktopScheduleTiming(now: now, zone: "UTC", rule: rule)
        var draft = original
        draft.kind = .at
        draft.single = now.addingTimeInterval(120)
        draft.kind = .every
        XCTAssertTrue(draft.sameSelection(as: original))
        draft.interval = "30"
        XCTAssertFalse(draft.sameSelection(as: original))
    }

    func testSocketHintHasNoSideEffectPayload() throws {
        let json = #"{"type":"desktop-schedule.operation.updated","deviceId":"device-a","operationId":"id","statusVersion":"2"}"#
        XCTAssertEqual(try RemoteFrameCodec.decode(Data(json.utf8), maximumBytes: 1024),
                       .scheduleHint(DesktopScheduleHint(deviceId: "device-a", operationId: "id")))
    }
}

extension DesktopScheduleTests {
    @MainActor func testOnlyUncertainSubmissionsNeedReconciliation() {
        XCTAssertTrue(DesktopScheduleStore.needsReconciliation(RemoteAPIError.transport(URLError(.timedOut))))
        XCTAssertTrue(DesktopScheduleStore.needsReconciliation(RemoteAPIError.server(status: 409, code: 47006, message: "", details: nil)))
        XCTAssertFalse(DesktopScheduleStore.needsReconciliation(RemoteAPIError.server(status: 403, code: 47305, message: "", details: nil)))
    }

    func testScheduleActionsBindTheIntendedRunAndConfiguration() throws {
        let id = UUID().uuidString.lowercased()
        let body = """
        {"scheduleId":"\(id)","name":"example","enabled":false,"scheduleState":"paused",
         "schedule":{"kind":"every","everyMs":3600000,"anchorMs":1700000000000},
         "revision":"r5","activityRevision":"a6","runningRunId":"run-3",
         "allowedActions":["stopRun","get","runs","delete","update","runNow"]}
        """
        let plan = try JSONDecoder().decode(DesktopPlan.self, from: Data(body.utf8))
        XCTAssertTrue(plan.allows(.stopRun))
        XCTAssertFalse(plan.allows(.delete))
        XCTAssertFalse(plan.allows(.update))
        XCTAssertFalse(plan.allows(.runNow))
        let stop = DesktopScheduleRequest(.stopRun, binding: binding, now: now, intent: .init(.stopRun, plan: plan))
        let payload = try json(stop)
        XCTAssertEqual(payload["expectedRevision"] as? String, "r5")
        XCTAssertEqual(payload["expectedRunId"] as? String, "run-3")
        XCTAssertEqual(payload["scheduleId"] as? String, id)
        XCTAssertNil(payload["enabled"])
        XCTAssertNil(payload["previewId"])
        let edit = DesktopScheduleIntent(.update, plan: plan, patch: .init(name: "new"))
        let fields = try XCTUnwrap(json(edit)["patch"] as? [String: String])
        XCTAssertEqual(fields, ["name": "new"])
    }
}
