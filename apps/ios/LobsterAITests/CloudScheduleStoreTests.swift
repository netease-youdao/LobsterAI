import Combine
import XCTest

// Delay one authenticated request without blocking the URL loading queue. Both
// tokens carry the same claims, so the workspace keeps the same owner scope.
private final class ScheduleTestAuth: RemoteAuthenticating {
    var subject = UUID().uuidString
    var holdNext = false
    private(set) var release: (() -> Void)?

    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        let claims = Data(#"{"sub":"\#(subject)","accountMode":"personal"}"#.utf8).base64EncodedString()
        if holdNext {
            holdNext = false
            release = { [weak self] in
                self?.release = nil
                completion(.success("previous." + claims + ".fixture"))
            }
        } else {
            completion(.success("current." + claims + ".fixture"))
        }
    }

    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        accessToken(for: user, completion: completion)
    }
}

private enum ScheduleHTTP {
    typealias Stub = RemoteURLProtocolStub.Stub
    static let plan = #"{"id":"sch","version":"4","status":"active","title":"Report","serverNow":"2026-12-15T01:00:00Z","rule":{"frequency":"daily","localTime":"12:00","timeZone":"Asia/Shanghai"}}"#
    static let list = #"{"serverNow":"2026-12-15T01:00:00Z","items":[\#(plan)]}"#
    static let empty = #"{"serverNow":"2026-12-15T01:00:00Z","items":[]}"#
    static let recent = #"{"items":[{"id":"recent","scheduleId":"sch","kind":"scheduled","timeZone":"UTC","createdAt":"2026-12-15T00:00:00Z","outcome":"skipped"}],"nextCursor":"older"}"#
    static let older = #"{"items":[{"id":"older","scheduleId":"sch","kind":"scheduled","timeZone":"UTC","createdAt":"2026-12-14T00:00:00Z","outcome":"skipped"}]}"#

    static func ok(_ data: String) -> Stub {
        Stub(statusCode: 200, data: Data(#"{"code":0,"data":\#(data)}"#.utf8))
    }

    static func preview(_ first: String = "2026-12-16T01:00:00Z") -> Stub {
        ok(#"{"serverNow":"2026-12-15T01:00:00Z","fireTimes":["\#(first)"],"warnings":[]}"#)
    }

    static func install(canActivate: Bool = true, dispatch: Bool = true, interpret: Bool = false,
                        route: @escaping (String, URLRequest) throws -> Stub? = { _, _ in nil }) {
        RemoteURLProtocolStub.install { request in
            let path = try XCTUnwrap(request.url?.path)
            let method = try XCTUnwrap(request.httpMethod)
            let prefix = "/api/cloud/v1/"
            XCTAssertTrue(path.hasPrefix(prefix))
            let key = method + " " + String(path.dropFirst(prefix.count))
            if let response = try route(key, request) { return response }
            switch key {
            case "GET capabilities":
                return ok(#"{"protocolVersions":[1],"environmentId":"test","features":{"mainAgent":true,"scheduledTasks":true},"admission":{"available":true},"schedulePolicy":{"version":1,"canActivate":\#(canActivate),"dispatchEnabled":\#(dispatch),"supportsResultFeed":true,"supportsDialogInterpretation":\#(interpret)}}"#)
            case "GET main-agent":
                return ok(#"{"catalogVersion":"v2","executionModes":[{"executionMode":"standard","defaultModelRef":"m","models":[{"modelRef":"m","version":"1","displayName":"Quick"}]}]}"#)
            case "GET schedules": return ok(list)
            case "GET schedule-occurrences": return ok(recent)
            case "GET schedules/sch": return ok(plan)
            case "GET schedules/sch/occurrences": return ok(#"{"items":[]}"#)
            default:
                XCTFail("Unexpected schedule request \(key)")
                throw URLError(.badURL)
            }
        }
    }
}

final class CloudScheduleStoreTests: XCTestCase {
    private let auth = ScheduleTestAuth()

    // Check after @Published has committed the change, including mutations that
    // occur together in one response handler.
    @MainActor private func until<T: ObservableObject>(_ object: T, _ description: String,
                                                       _ condition: @escaping () -> Bool) {
        if condition() { return }
        let ready = expectation(description: description)
        let subscription = object.objectWillChange.receive(on: DispatchQueue.main)
            .first(where: { _ in condition() }).sink { _ in ready.fulfill() }
        defer { subscription.cancel() }
        wait(for: [ready], timeout: 5)
    }

    @MainActor private func open(_ store: CloudScheduleStore, canActivate: Bool = true,
                                 dispatch: Bool = true, interpret: Bool = false) -> CloudWorkspace {
        ScheduleHTTP.install(canActivate: canActivate, dispatch: dispatch, interpret: interpret)
        let client = RemoteAPIClient(baseURL: URL(string: "https://remote.test")!, session: RemoteURLProtocolStub.session())
        let cloud = CloudWorkspace(auth: auth, client: client)
        cloud.configure(RemoteTestFixture.user)
        until(cloud, "Discover cloud workspace") { cloud.discovery == .ready }
        store.enter(cloud)
        until(store, "Load initial schedule and first results page") {
            store.canManage && store.plans.count == 1 && store.feed.loaded
        }
        return cloud
    }

    @MainActor func testChatTimeReplyCreatesOnceAndPausesTheReturnedCard() {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let chat = ScheduleChat(store: store)
        chat.submit("每天帮我整理新闻", cloud: cloud)
        XCTAssertTrue(chat.suggestsTimes)
        XCTAssertTrue(chat.acceptsReply("08:30"))
        XCTAssertFalse(chat.acceptsReply("今天天气怎么样？"))
        XCTAssertTrue(store.pending.isEmpty)

        let created = expectation(description: "Exactly one creation")
        created.assertForOverFulfill = true
        ScheduleHTTP.install { key, request in
            switch key {
            case "POST schedules/preview": return ScheduleHTTP.preview()
            case "POST schedules":
                created.fulfill()
                let command = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
                XCTAssertEqual(command.rule?.localTime, "08:30")
                XCTAssertEqual(command.prompt, "帮我整理新闻")
                XCTAssertEqual(command.confirmedNextFireAt, "2026-12-16T01:00:00Z")
                let id = try XCTUnwrap(command.requestId)
                return ScheduleHTTP.ok(#"{"scheduleId":"new","requestId":"\#(id)","version":"1","status":"active","nextFireAt":"2026-12-16T01:00:00Z"}"#)
            case "GET schedules/new":
                return ScheduleHTTP.ok(#"{"id":"new","version":"1","status":"active","title":"News","prompt":"帮我整理新闻","model":{"modelRef":"m","version":"1","displayName":"Quick"},"rule":{"frequency":"daily","localTime":"08:30","timeZone":"UTC"}}"#)
            case "POST schedules/new/pause":
                let command = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
                XCTAssertEqual(command.expectedVersion, "1")
                let id = try XCTUnwrap(command.commandId)
                return ScheduleHTTP.ok(#"{"scheduleId":"new","commandId":"\#(id)","version":"2","status":"paused"}"#)
            default: return nil
            }
        }
        chat.submit("08:30", cloud: cloud)
        chat.submit("08:30", cloud: cloud)
        wait(for: [created], timeout: 5)
        until(chat, "Show the matching creation receipt") { !chat.busy }
        XCTAssertEqual(chat.cards.map(\.id), ["new"])
        XCTAssertEqual(chat.cards.first?.next, "2026-12-16T01:00:00Z")
        XCTAssertTrue(chat.acceptsReply("暂停"))
        XCTAssertTrue(chat.acceptsReply("把时间改到早上9点"))
        XCTAssertFalse(chat.acceptsReply("改成表格"))
        XCTAssertFalse(chat.acceptsReply("Change it to English"))
        until(store, "Reload after create") { !store.loading }
        chat.submit("暂停", cloud: cloud)
        until(chat, "Update the same card") { !chat.busy }
        XCTAssertEqual(chat.cards.map(\.id), ["new"])
        XCTAssertEqual(chat.cards.first?.status, .paused)
        XCTAssertEqual(chat.cards.first?.version, "2")
        XCTAssertNil(chat.cards.first?.next)
        until(store, "Reload after pause") { !store.loading }
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testChatChangesTheListedPlanUsingFullInstructionsAndCurrentVersion() {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let chat = ScheduleChat(store: store)
        chat.submit("查看我的定时任务", cloud: cloud)
        XCTAssertEqual(chat.cards.first?.title, "Report")
        ScheduleHTTP.install { key, request in
            switch key {
            case "GET schedules/sch":
                return ScheduleHTTP.ok(#"{"id":"sch","version":"4","status":"active","title":"Report","prompt":"Full report with sources","model":{"modelRef":"m","version":"1","displayName":"Quick"},"rule":{"frequency":"daily","localTime":"12:00","timeZone":"Asia/Shanghai"}}"#)
            case "POST schedules/preview": return ScheduleHTTP.preview()
            case "POST schedules/sch/update":
                let command = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
                XCTAssertEqual(command.expectedVersion, "4")
                XCTAssertEqual(command.rule?.weekdays, [1, 2, 3, 4, 5])
                XCTAssertEqual(command.rule?.localTime, "09:00")
                XCTAssertEqual(command.prompt, "Full report with sources")
                XCTAssertEqual(command.model?.modelRef, "m")
                let id = try XCTUnwrap(command.commandId)
                return ScheduleHTTP.ok(#"{"scheduleId":"sch","commandId":"\#(id)","version":"5","status":"active","nextFireAt":"2026-12-16T01:00:00Z"}"#)
            default: return nil
            }
        }
        chat.submit("改成工作日早上9点吧", cloud: cloud)
        until(chat, "Update the listed plan") { !chat.busy }
        XCTAssertEqual(chat.cards.first?.version, "5")
        XCTAssertEqual(chat.cards.first?.rule.frequency, .weekly)
        until(store, "Reload after update") { !store.loading }
    }

    @MainActor func testChatLostReceiptOnlyResolvesOriginalRequestInPlace() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let chat = ScheduleChat(store: store)
        let create = expectation(description: "One creation despite losing the receipt")
        create.assertForOverFulfill = true
        ScheduleHTTP.install { key, _ in
            if key == "POST schedules/preview" { return ScheduleHTTP.preview() }
            if key == "POST schedules" { create.fulfill(); throw URLError(.networkConnectionLost) }
            return nil
        }
        let input = "每天 08:30 整理新闻"
        chat.submit(input, cloud: cloud)
        wait(for: [create], timeout: 5)
        until(chat, "No success card until receipt verified") { !chat.busy }
        until(store, "Finish reloading list") { !store.loading }
        XCTAssertTrue(chat.cards.isEmpty)
        let pending = try XCTUnwrap(store.pending.first)
        chat.submit(input, cloud: cloud)
        XCTAssertFalse(chat.busy)
        XCTAssertEqual(store.pending.map(\.id), [pending.id])
        ScheduleHTTP.install { key, _ in
            guard key == "POST schedule-requests/" + pending.id + "/resolve" else { return nil }
            return ScheduleHTTP.ok(#"{"resolution":"applied","receipt":{"requestId":"\#(pending.id)","scheduleId":"sch","status":"active","version":"4"}}"#)
        }
        store.check(pending, resolved: chat.checked)
        until(chat, "Recover only the applied plan") { chat.cards.first?.id == "sch" }
        until(store, "Finish updating list") { !store.loading }
        XCTAssertTrue(store.pending.isEmpty)
        XCTAssertNil(store.detailID)
    }

    @MainActor func testChatSensitiveAndDuplicateRequestsRequireCurrentPreview() {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let chat = ScheduleChat(store: store)
        let zone = ScheduleDraft(now: Date()).timeZone
        ScheduleHTTP.install { key, _ in
            if key == "GET schedules" {
                return ScheduleHTTP.ok(ScheduleHTTP.list.replacingOccurrences(of: "Asia/Shanghai", with: zone))
            }
            return key == "POST schedules/preview" ? ScheduleHTTP.preview() : nil
        }
        store.refresh()
        until(store, "Match the device time zone") { !store.loading }
        chat.submit("每天 12:00 Report", cloud: cloud)
        until(chat, "Review the matching task") { !chat.busy }
        XCTAssertEqual(chat.review?.reason, L10n.text("cloud.schedule.chat.duplicate"))
        chat.cancelReview()
        chat.submit("每天 08:30 发送邮件给团队", cloud: cloud)
        until(chat, "Review the external action") { !chat.busy }
        XCTAssertEqual(chat.review?.first, "2026-12-16T01:00:00Z")
        ScheduleHTTP.install { key, _ in
            key == "POST schedules/preview" ? ScheduleHTTP.preview("2026-12-17T01:00:00Z") : nil
        }
        chat.confirm()
        until(chat, "Do not submit a changed first execution without approval") { !chat.busy }
        XCTAssertEqual(chat.review?.first, "2026-12-17T01:00:00Z")
        XCTAssertNil(store.receipt)
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testChatContextRewriteRequiresReviewAndInterpretationThrottleDoesNotBlockSchedules() {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store, interpret: true)
        let chat = ScheduleChat(store: store)
        let text = "以后每天 09:00 按这个格式整理"
        let context = "user: Report\nassistant: Summary and sources"
        ScheduleHTTP.install { key, request in
            if key == "POST schedules/preview" { return ScheduleHTTP.preview() }
            guard key == "POST schedules/interpret" else { return nil }
            let data = try RemoteURLProtocolStub.bodyData(for: request)
            let body = try JSONDecoder().decode([String: String].self, from: data)
            XCTAssertEqual(body["context"], context)
            let zone = try XCTUnwrap(body["timeZone"])
            return ScheduleHTTP.ok(#"{"action":"create","title":"News","prompt":"Summarize with sources","rule":{"frequency":"daily","localTime":"09:00","timeZone":"\#(zone)"}}"#)
        }
        chat.submit(text, cloud: cloud, context: context)
        until(chat, "Review model output") { !chat.busy }
        XCTAssertEqual(chat.review?.draft.prompt, "Summarize with sources")
        XCTAssertNil(store.receipt)
        chat.cancelReview()
        ScheduleHTTP.install { key, _ in
            guard key == "POST schedules/interpret" else { return nil }
            return .init(statusCode: 429, data: Data(#"{"code":48019,"data":{"retryAfterMs":60000}}"#.utf8))
        }
        chat.submit(text, cloud: cloud, context: context)
        until(chat, "Recover after a model rate limit") { !chat.busy }
        XCTAssertNotNil(chat.fallback)
        XCTAssertTrue(store.canManage)
        chat.submit("查看我的定时任务", cloud: cloud)
        XCTAssertEqual(chat.cards.map(\.id), ["sch"])
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testChatLeavingBeforePreviewReturnsCannotCreate() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let chat = ScheduleChat(store: store)
        let preview = expectation(description: "Deliver a valid preview after leaving")
        let create = expectation(description: "Never submit an abandoned command")
        create.isInverted = true
        ScheduleHTTP.install { key, _ in
            if key == "POST schedules" { create.fulfill() }
            guard key == "POST schedules/preview" else { return nil }
            preview.fulfill()
            return ScheduleHTTP.preview()
        }
        auth.holdNext = true
        chat.submit("每天 08:30 整理行业新闻", cloud: cloud)
        let release = try XCTUnwrap(auth.release)
        XCTAssertTrue(chat.busy)
        chat.leave()
        release()
        wait(for: [preview], timeout: 5)
        wait(for: [create], timeout: 0.25)
        XCTAssertFalse(chat.active)
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testTabChangesReuseFirstPageAndCoalesceRefreshWithACursor() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let first = store.feed.generation
        XCTAssertEqual(store.feed.items.map(\.id), ["recent"])
        XCTAssertEqual(store.feed.cursor, "older")
        store.selectTab(results: true)
        store.selectTab(results: false)
        XCTAssertEqual(store.feed.generation, first)
        XCTAssertFalse(store.loading)

        store.refresh()
        until(store, "Refresh just the visible task list") { !store.loading }
        XCTAssertEqual(store.feed.generation, first)
        auth.holdNext = true
        store.selectTab(results: true)
        let release = try XCTUnwrap(auth.release)
        let refresh = store.feed.generation
        XCTAssertNotEqual(refresh, first)
        XCTAssertTrue(store.feed.loading)
        store.selectTab(results: false)
        store.selectTab(results: true)
        store.loadPage(history: false)
        XCTAssertEqual(store.feed.generation, refresh)
        XCTAssertFalse(store.loading)
        release()
        until(store, "Read the refreshed first page once") { !store.feed.loading }
        XCTAssertNil(store.feed.failure)
    }

    @MainActor func testForegroundReentryKeepsSnapshotButBackgroundRequiresListAccess() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        store.suspend(privacy: false)
        XCTAssertFalse(store.canManage)
        auth.holdNext = true
        store.enter(cloud)
        let release = try XCTUnwrap(auth.release)
        XCTAssertTrue(store.canShowList)
        XCTAssertTrue(store.loading)
        XCTAssertEqual(store.plans.map(\.id), ["sch"])
        XCTAssertEqual(store.feed.items.map(\.id), ["recent"])
        release()
        until(store, "Revalidate in the foreground") { !store.loading }

        store.suspend(privacy: true)
        XCTAssertFalse(store.canShowList)
        XCTAssertTrue(store.feed.items.isEmpty)
        ScheduleHTTP.install { key, _ in
            if key == "GET schedule-occurrences" { XCTFail("Never prefetch without access to the list") }
            guard key == "GET schedules" else { return nil }
            return .init(statusCode: 403, data: Data(#"{"code":48011,"data":{"reason":"OWNER_UNAVAILABLE"}}"#.utf8))
        }
        store.enter(cloud)
        store.selectTab(results: true)
        store.selectTab(results: false)
        XCTAssertFalse(store.canShowList)
        until(store, "Drop the unauthorized snapshot") { !store.loading && store.failure != nil }
        XCTAssertTrue(store.plans.isEmpty)
        XCTAssertTrue(store.feed.items.isEmpty)
        XCTAssertFalse(store.canShowList)
    }

    @MainActor func testLateFeedCannotRestoreResultsForARemovedSchedule() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        auth.holdNext = true
        store.loadPage(history: false)
        let release = try XCTUnwrap(auth.release)
        ScheduleHTTP.install { key, _ in
            key == "GET schedules" ? ScheduleHTTP.ok(ScheduleHTTP.empty) : nil
        }
        store.refresh()
        until(store, "Task removed before feed response") { store.plans.isEmpty && !store.loading }
        XCTAssertTrue(store.feed.items.isEmpty)
        release()
        until(store, "Late results filtered against current access") { !store.feed.loading }
        XCTAssertTrue(store.feed.items.isEmpty)
        XCTAssertTrue(store.feed.buffered.isEmpty)
    }

    @MainActor func testListUpdateDuringFeedReadRefreshesVisibleResultsOnce() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        store.selectTab(results: true)
        auth.holdNext = true
        store.loadPage(history: false)
        let first = store.feed.generation
        let release = try XCTUnwrap(auth.release)
        store.refresh()
        until(store, "List updated while feed still loading") { !store.loading }
        XCTAssertEqual(store.feed.generation, first)
        release()
        until(store, "Read latest results after the in-flight page") { !store.feed.loading }
        XCTAssertNotEqual(store.feed.generation, first)
        XCTAssertNil(store.feed.failure)
    }

    @MainActor func testDeletedConversationClearsRetainedPreviewWhileOffScreen() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store)
        let data = Data(#"{"id":"occ","scheduleId":"sch","kind":"manual","timeZone":"UTC","createdAt":"2026-12-15T00:30:00Z","outcome":"accepted","taskId":"task","runId":"run","runStatus":"succeeded","resultPreview":"Private report"}"#.utf8)
        let item = try JSONDecoder().decode(ScheduleOccurrence.self, from: data)
        store.feed.items = [item]
        store.feed.buffered = [item]
        store.suspend(privacy: false)
        ScheduleHTTP.install { key, _ in key == "GET tasks" ? ScheduleHTTP.ok(ScheduleHTTP.empty) : nil }
        cloud.retireTask("task")
        XCTAssertTrue(store.feed.items.isEmpty)
        XCTAssertTrue(store.feed.buffered.isEmpty)
        XCTAssertTrue(store.canShowList)
        until(cloud, "Finish updating the drawer") { !cloud.listLoading }
    }

    @MainActor func testExpiredResultCursorRestartsFromFirstPage() {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        ScheduleHTTP.install { key, request in
            guard key == "GET schedule-occurrences" else { return nil }
            if request.url?.query?.contains("cursor=") == true {
                return .init(statusCode: 410, data: Data(#"{"code":48017,"data":{"reason":"CURSOR_EXPIRED"}}"#.utf8))
            }
            return ScheduleHTTP.ok(ScheduleHTTP.older)
        }
        store.loadPage(history: false, more: true)
        until(store, "Reload first page after expired cursor") { !store.feed.loading }
        XCTAssertNil(store.feed.failure)
        XCTAssertNil(store.feed.cursor)
        XCTAssertEqual(store.feed.items.map(\.id), ["older"])
    }

    @MainActor func testResultFeedRetryAppendsTheFailedPage() {
        checkPageRetry(history: false, more: true)
    }

    @MainActor func testHistoryRetryAppendsTheFailedPage() {
        checkPageRetry(history: true, more: true)
    }

    @MainActor func testRefreshRetryIgnoresRetainedCursor() {
        checkPageRetry(history: false, more: false)
    }

    @MainActor private func checkPageRetry(history: Bool, more: Bool) {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let endpoint = history ? "GET schedules/sch/occurrences" : "GET schedule-occurrences"
        func page() -> SchedulePageState { history ? store.history : store.feed }
        func respond(cursor: String?, data: String?) {
            ScheduleHTTP.install { key, request in
                guard key == endpoint else { return nil }
                let url = try XCTUnwrap(request.url)
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems
                XCTAssertEqual(query?.first(where: { $0.name == "cursor" })?.value, cursor)
                guard let data else { throw URLError(.notConnectedToInternet) }
                return ScheduleHTTP.ok(data)
            }
        }

        respond(cursor: nil, data: ScheduleHTTP.recent)
        if history { store.showDetail("sch") } else { store.loadPage(history: false) }
        until(store, "First page loaded") { page().loaded && !page().loading }
        let cursor = more ? "older" : nil
        respond(cursor: cursor, data: nil)
        store.loadPage(history: history, more: more)
        until(store, "Failed read retains the current page") { page().failure != nil }
        XCTAssertEqual(page().items.map(\.id), ["recent"])
        XCTAssertEqual(page().cursor, "older")

        respond(cursor: cursor, data: more ? ScheduleHTTP.older : ScheduleHTTP.recent)
        store.retryPage(history: history)
        until(store, "Retry succeeds") { !page().loading && page().failure == nil }
        XCTAssertEqual(page().items.map(\.id), more ? ["recent", "older"] : ["recent"])
        XCTAssertEqual(page().cursor, more ? nil : "older")
    }

    @MainActor func testHistoryForbiddenRedactsDataAndRetryRestoresManagement() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        ScheduleHTTP.install { key, _ in
            guard key == "GET schedules/sch/occurrences" else { return nil }
            return .init(statusCode: 403, data: Data(#"{"code":48011,"data":{"reason":"OWNER_UNAVAILABLE"}}"#.utf8))
        }
        store.showDetail("sch")
        until(store, "Redact inaccessible history") { store.redacting && !store.loaded }
        XCTAssertNil(store.detail)
        XCTAssertTrue(store.plans.isEmpty)
        XCTAssertTrue(store.history.items.isEmpty)
        XCTAssertFalse(store.canManage)

        ScheduleHTTP.install()
        store.retry()
        until(store, "Restore management after a successful retry") {
            store.canManage && (store.detailID == nil || store.history.loaded)
        }
        XCTAssertEqual(store.plans.map(\.id), ["sch"])
        XCTAssertFalse(store.redacting)
        XCTAssertNil(store.failure)
        XCTAssertNil(store.history.failure)
        XCTAssertTrue(store.allowsActivation)
    }

    @MainActor func testDetailUnauthorizedAfterTokenRefreshClearsPreviouslyVisibleResults() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        ScheduleHTTP.install { key, _ in
            guard key == "GET schedules/sch/occurrences" else { return nil }
            return ScheduleHTTP.ok(#"{"items":[{"id":"occ","scheduleId":"sch","kind":"manual","timeZone":"Asia/Shanghai","createdAt":"2026-12-15T00:30:00Z","outcome":"accepted","taskId":"task","runId":"run","runStatus":"succeeded","resultPreview":"Private report"}]}"#)
        }
        store.showDetail("sch", focus: "occ")
        until(store, "Show original result") { store.history.loaded }
        let occurrence = try XCTUnwrap(store.history.items.first)
        XCTAssertEqual(occurrence.visibleText, "Private report")
        XCTAssertEqual(store.detail?.id, "sch")
        store.completed = occurrence
        store.feed.items = [occurrence]
        store.feed.buffered = [occurrence]

        let denied = expectation(description: "Reject both original and refreshed credentials")
        denied.expectedFulfillmentCount = 2
        ScheduleHTTP.install { key, _ in
            guard key == "GET schedules/sch" else { return nil }
            denied.fulfill()
            return .init(statusCode: 401, data: Data(#"{"code":48011}"#.utf8))
        }
        store.refresh(force: true)
        wait(for: [denied], timeout: 5)
        until(store, "Revoke access after refresh fails") { store.redacting && !store.loaded }
        XCTAssertNil(store.detailID)
        XCTAssertNil(store.detail)
        XCTAssertNil(store.focusedOccurrence)
        XCTAssertNil(store.completed)
        XCTAssertTrue(store.history.items.isEmpty)
        XCTAssertTrue(store.feed.items.isEmpty)
        XCTAssertTrue(store.feed.buffered.isEmpty)
        XCTAssertTrue(store.plans.isEmpty)
        XCTAssertFalse(store.canManage)
    }

    @MainActor func testDelayedListCannotRestoreDeletedScheduleWhenNextReadFails() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let intent = ScheduleIntent(operation: .delete, target: try XCTUnwrap(store.plans.first), command: ScheduleCommand())
        let stale = expectation(description: "Release pre-deletion list")
        ScheduleHTTP.install { key, request in
            switch key {
            case "GET schedules":
                if request.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer previous.") == true {
                    stale.fulfill()
                    return ScheduleHTTP.ok(ScheduleHTTP.list)
                }
                throw URLError(.notConnectedToInternet)
            case "POST schedules/sch/delete":
                return ScheduleHTTP.ok(#"{"scheduleId":"sch","commandId":"\#(intent.id)","resourceState":"deleted"}"#)
            default: return nil
            }
        }
        auth.holdNext = true
        store.refresh(force: true)
        let release = try XCTUnwrap(auth.release)
        XCTAssertTrue(store.loading)
        store.send(intent) { result in
            guard case .success = result else { XCTFail("Expected a delete receipt"); return }
            XCTAssertTrue(store.plans.isEmpty)
            release()
        }
        wait(for: [stale], timeout: 5)
        until(store, "Post-delete refresh failed") { !store.loading && store.failure != nil }
        XCTAssertEqual(store.receipt?.resourceState, "deleted")
        XCTAssertTrue(store.pending.isEmpty)
        XCTAssertTrue(store.plans.isEmpty)
    }

    @MainActor private func preview(_ store: CloudScheduleStore, response: ScheduleHTTP.Stub) throws
        -> Result<SchedulePreview, RemoteAPIError> {
        let rule = try XCTUnwrap(store.plans.first?.rule)
        ScheduleHTTP.install { key, request in
            guard key == "POST schedules/preview" else { return nil }
            let data = try RemoteURLProtocolStub.bodyData(for: request)
            XCTAssertEqual(try JSONDecoder().decode([String: ScheduleRule].self, from: data), ["rule": rule])
            return response
        }
        let done = expectation(description: "Preview response")
        var result: Result<SchedulePreview, RemoteAPIError>?
        store.preview(rule) { result = $0; done.fulfill() }
        wait(for: [done], timeout: 5)
        return try XCTUnwrap(result)
    }

    @MainActor func testInvalidAndEmptyPreviewsCanBeRetriedWithoutSubmitting() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let invalid = ScheduleHTTP.Stub(statusCode: 400, data: Data(#"{"code":48013,"data":{"field":"rule"}}"#.utf8))
        guard case .failure(let error) = try preview(store, response: invalid) else {
            return XCTFail("Invalid schedule must fail preview")
        }
        XCTAssertEqual(error.scheduleMessage, L10n.text("cloud.schedule.invalidTime"))
        let empty = ScheduleHTTP.ok(#"{"serverNow":"2026-12-15T01:00:00Z","fireTimes":[],"warnings":[]}"#)
        guard case .failure(.invalidResponse) = try preview(store, response: empty) else {
            return XCTFail("A preview needs a first fire time")
        }
        let valid = ScheduleHTTP.ok(#"{"serverNow":"2026-12-15T01:00:00Z","fireTimes":["2026-12-15T04:00:00Z"],"warnings":[]}"#)
        let value = try preview(store, response: valid).get()
        XCTAssertEqual(value.fireTimes, ["2026-12-15T04:00:00Z"])
        XCTAssertTrue(store.pending.isEmpty)
        XCTAssertNil(store.receipt)
    }

    @MainActor func testMalformedPreviewTimesAreRejectedAndValidRetryRecovers() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let now = "2026-12-15T01:00:00Z"
        let first = "2026-12-15T04:00:00Z"
        let second = "2026-12-16T04:00:00.000Z"
        let cases: [(String, String, [String])] = [
            ("invalid clock", "unknown", [first]),
            ("empty list", now, []),
            ("invalid first time", now, ["unknown", second]),
            ("invalid later time", now, [first, "unknown"]),
            ("equal to server clock", now, [now]),
            ("past time", now, ["2026-12-15T00:59:59Z"]),
            ("duplicate", now, [first, first]),
            ("same instant in another zone", now, [first, "2026-12-15T12:00:00+08:00"]),
            ("descending", now, [second, first])
        ]
        for (name, clock, times) in cases {
            let encoded = String(decoding: try JSONEncoder().encode(times), as: UTF8.self)
            let response = ScheduleHTTP.ok(#"{"serverNow":"\#(clock)","fireTimes":\#(encoded),"warnings":[]}"#)
            guard case .failure(.invalidResponse) = try preview(store, response: response) else {
                XCTFail("Preview must reject \(name)")
                continue
            }
        }
        let retry = ScheduleHTTP.ok(#"{"serverNow":"\#(now)","fireTimes":["\#(first)","\#(second)"],"warnings":[]}"#)
        let result = try preview(store, response: retry).get()
        XCTAssertEqual(result.fireTimes, [first, second])
        XCTAssertTrue(store.allowsActivation)
        XCTAssertTrue(store.pending.isEmpty)
        XCTAssertNil(store.receipt)
    }

    @MainActor func testRetryAfterSuppressesFurtherPreviewsAndCommands() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let limited = ScheduleHTTP.Stub(statusCode: 429, data: Data(#"{"code":48019,"data":{"retryAfterMs":60000}}"#.utf8))
        guard case .failure(let error) = try preview(store, response: limited) else {
            return XCTFail("Expected rate limit")
        }
        XCTAssertEqual(error.retryAfterMs, 60_000)
        XCTAssertFalse(store.canManage)
        XCTAssertEqual(store.activationMessage, L10n.text("cloud.schedule.rateLimit"))
        ScheduleHTTP.install()
        let item = try XCTUnwrap(store.plans.first)
        var rejected = 0
        store.preview(item.rule) { if case .failure = $0 { rejected += 1 } }
        store.send(ScheduleIntent(operation: .pause, target: item, command: ScheduleCommand())) {
            if case .failure = $0 { rejected += 1 }
        }
        XCTAssertEqual(rejected, 2)
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testNetworkLossKeepsCachedListReadOnlyUntilRetry() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        ScheduleHTTP.install { key, _ in
            if key == "GET schedules" { throw URLError(.notConnectedToInternet) }
            return nil
        }
        store.refresh(force: true)
        until(store, "Offline read failed") { store.failure != nil }
        XCTAssertEqual(store.failure, L10n.text("cloud.schedule.offline"))
        XCTAssertEqual(store.plans.map(\.id), ["sch"])
        XCTAssertFalse(store.canManage)
        ScheduleHTTP.install()
        store.retry()
        until(store, "Reload after reconnect") { store.canManage }
        XCTAssertNil(store.failure)
        XCTAssertTrue(store.allowsActivation)
    }

    @MainActor func testToggleReceiptsUpdateListAndDetailBeforeRefreshAndSurviveStaleReads() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let next = "2026-12-15T04:00:00Z"
        let original = ScheduleHTTP.plan.replacingOccurrences(of: #""status":"active""#,
            with: #""status":"active","nextFireAt":"\#(next)""#)
        ScheduleHTTP.install { key, _ in key == "GET schedules/sch" ? ScheduleHTTP.ok(original) : nil }
        store.showDetail("sch")
        until(store, "Load active detail") { store.history.loaded }
        XCTAssertEqual(store.plans.first?.nextFireAt, next)

        for operation in [ScheduleOperation.pause, .resume] {
            let version = operation == .pause ? "5" : "6"
            let status: ScheduleStatus = operation == .pause ? .paused : .active
            let time: String? = operation == .pause ? nil : next
            let intent = ScheduleIntent(operation: operation, target: try XCTUnwrap(store.detail),
                                        command: ScheduleCommand(confirmedNextFireAt: time))
            ScheduleHTTP.install { key, _ in
                guard key == "POST " + intent.path else { return nil }
                let fire = time.map { #""\#($0)""# } ?? "null"
                return ScheduleHTTP.ok(#"{"scheduleId":"sch","commandId":"\#(intent.id)","status":"\#(status.rawValue)","version":"\#(version)","nextFireAt":\#(fire)}"#)
            }
            func assertApplied() {
                for item in [store.plans.first, store.detail] {
                    XCTAssertEqual(item?.status, status)
                    XCTAssertEqual(item?.version, version)
                    XCTAssertEqual(item?.nextFireAt, time)
                }
                XCTAssertFalse(store.locked("sch"))
            }
            let previous = store.history.generation
            let sent = expectation(description: operation.rawValue)
            store.send(intent) { result in
                if case .failure = result { XCTFail("Expected a toggle receipt") }
                assertApplied()
                sent.fulfill()
            }
            wait(for: [sent], timeout: 5)
            // The default detail stub still serves version 4. Its history request follows the merge.
            until(store, "Finish stale detail refresh") { store.history.generation != previous && !store.history.loading }
            assertApplied()
        }
        store.closeDetail()
        until(store, "Finish stale list refresh") { !store.loading }
        XCTAssertEqual(store.plans.first?.version, "6")
        XCTAssertEqual(store.plans.first?.nextFireAt, next)
    }

    @MainActor func testLostPauseReceiptKeepsOriginalStateAndPendingLock() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store)
        let intent = ScheduleIntent(operation: .pause, target: try XCTUnwrap(store.plans.first), command: ScheduleCommand())
        ScheduleHTTP.install { key, _ in
            if key == "POST schedules/sch/pause" { throw URLError(.timedOut) }
            return nil
        }
        store.send(intent) { if case .success = $0 { XCTFail("A timeout cannot confirm a pause") } }
        until(store, "Finish pause request and refresh") { store.submitting.isEmpty && !store.loading }
        XCTAssertTrue(store.locked("sch"))
        XCTAssertEqual(store.pending.map(\.id), [intent.id])
        XCTAssertEqual(store.plans.first?.status, .active)
        XCTAssertEqual(store.plans.first?.version, "4")
    }

    @MainActor func testActivationDisabledBlocksRunNowButStillAllowsPause() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        _ = open(store, canActivate: false)
        let item = try XCTUnwrap(store.plans.first)
        XCTAssertFalse(store.allowsActivation)
        XCTAssertTrue(store.canManage)
        var rejected = false
        store.send(ScheduleIntent(operation: .runNow, target: item, command: ScheduleCommand())) {
            if case .failure = $0 { rejected = true }
        }
        XCTAssertTrue(rejected)
        XCTAssertTrue(store.pending.isEmpty)
        let pause = ScheduleIntent(operation: .pause, target: item, command: ScheduleCommand())
        ScheduleHTTP.install(canActivate: false) { key, request in
            switch key {
            case "POST schedules/sch/pause":
                let body = try JSONDecoder().decode(ScheduleCommand.self, from: RemoteURLProtocolStub.bodyData(for: request))
                XCTAssertEqual(body.expectedVersion, "4")
                XCTAssertEqual(body.commandId, pause.id)
                return ScheduleHTTP.ok(#"{"scheduleId":"sch","commandId":"\#(pause.id)","status":"paused","version":"5"}"#)
            case "GET schedules":
                return ScheduleHTTP.ok(ScheduleHTTP.list.replacingOccurrences(of: "active", with: "paused")
                    .replacingOccurrences(of: #""version":"4""#, with: #""version":"5""#))
            default: return nil
            }
        }
        store.send(pause) { if case .failure = $0 { XCTFail("Pause must still be permitted") } }
        until(store, "Reload paused schedule") { store.plans.first?.status == .paused }
        XCTAssertEqual(store.plans.first?.version, "5")
        XCTAssertTrue(store.pending.isEmpty)
    }

    @MainActor func testChangingOwnerDropsHeldDetailAndPreviousPolicy() throws {
        let store = CloudScheduleStore()
        defer { store.reset(); RemoteURLProtocolStub.reset() }
        let cloud = open(store, dispatch: false)
        XCTAssertTrue(store.canManage)
        XCTAssertFalse(store.allowsActivation)
        XCTAssertEqual(store.activationMessage, L10n.text("cloud.schedule.dispatchOff"))
        let oldKey = try XCTUnwrap(cloud.preferenceKey)
        auth.holdNext = true
        store.showDetail("sch")
        let release = try XCTUnwrap(auth.release)
        ScheduleHTTP.install { key, _ in
            if key == "GET schedules" { return ScheduleHTTP.ok(ScheduleHTTP.empty) }
            if key == "GET schedules/sch" { XCTFail("Previous identity must not issue a request") }
            return nil
        }
        auth.subject = UUID().uuidString
        cloud.configure(RemoteTestFixture.user)
        XCTAssertFalse(store.supported)
        XCTAssertFalse(store.canShowList)
        until(cloud, "Discover another account") { cloud.discovery == .ready }
        XCTAssertNotEqual(cloud.preferenceKey, oldKey)
        store.enter(cloud)
        release()
        until(store, "Load new account") { store.allowsActivation }
        XCTAssertTrue(store.plans.isEmpty)
        XCTAssertNil(store.detailID)
        XCTAssertNil(store.detail)
        XCTAssertNil(store.activationMessage)
    }
}
