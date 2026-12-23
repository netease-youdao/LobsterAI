import XCTest

final class UsageModelsTests: XCTestCase {
    func testTrialShowsOnlySpendableCampaignCredits() throws {
        let balance = try JSONDecoder().decode(UsageBalance.self, from: Data("""
        {"totalCreditsRemaining":1000,"creditItems":[
            {"type":"subscription","label":"标准","creditsRemaining":0.00,"expiresAt":"2026-12-30T11:07:00"},
            {"type":"campaign","label":"新订阅用户活动","creditsRemaining":1000,"expiresAt":"2026-12-30T11:07:00"}
        ]}
        """.utf8))
        XCTAssertEqual(balance.totalCreditsRemaining, 1000)
        XCTAssertEqual(balance.creditItems.count, 2)
        XCTAssertEqual(balance.availableCreditItems.map(\.type), ["campaign"])
        XCTAssertEqual(balance.availableCreditItems.first?.creditsRemaining, 1000)
        XCTAssertEqual(balance.availableCreditItems.first?.expiresAt, "2026-12-30T11:07:00")
    }

    func testAvailableCreditsKeepPaidItemsInOrderAndHandleExhaustion() throws {
        let balance = try JSONDecoder().decode(UsageBalance.self, from: Data("""
        {"totalCreditsRemaining":7700.01,"creditItems":[
            {"type":"campaign","label":"新订阅用户活动","creditsRemaining":0},
            {"type":"bonus","label":"限时赠送","creditsRemaining":700},
            {"type":"subscription","label":"标准","creditsRemaining":7000},
            {"type":"boost","label":"加油包","creditsRemaining":0.01}
        ]}
        """.utf8))
        XCTAssertEqual(balance.availableCreditItems.map(\.type), ["bonus", "subscription", "boost"])
        let empty = UsageBalance(totalCreditsRemaining: 0, creditItems: [balance.creditItems[0]])
        XCTAssertTrue(empty.availableCreditItems.isEmpty)
    }

    func testUsageSourcesDecodeWithoutChangingLedgerIdentityOrCredits() throws {
        for source in ["scheduled", "im"] {
            let data = Data("""
            {"sessionId":"opaque-ledger-id","sessionTitle":"Task","sessionSource":"\(source)",
             "imPlatform":"feishu","userMessage":null,"requestCount":2,"turnCount":1,"displayCreditsUsed":1.09}
            """.utf8)
            let group = try JSONDecoder().decode(UsageGroup.self, from: data)
            XCTAssertEqual(group.sourceLabel, source == "scheduled" ? L10n.text("usage.source.scheduled")
                           : L10n.text("usage.source.im_platform", L10n.text("usage.platform.feishu")))
            XCTAssertEqual(group.sessionId, "opaque-ledger-id")
            XCTAssertEqual(group.id, "opaque-ledger-id:")
            XCTAssertEqual(group.title, "Task")
            XCTAssertEqual(group.turnTitle, L10n.text("usage.model_call"))
            XCTAssertEqual(group.displayCreditsUsed, Decimal(string: "1.09"))
        }
    }

    func testUnknownOrAbsentUsageSourceDoesNotInferSourceFromSessionID() throws {
        for source: Any in [NSNull(), "unknown"] {
            let data = try JSONSerialization.data(withJSONObject: [
                "sessionId": "cron:opaque-id", "sessionSource": source, "imPlatform": "feishu",
                "requestCount": 1, "turnCount": 1, "displayCreditsUsed": 1
            ])
            let group = try JSONDecoder().decode(UsageGroup.self, from: data)
            XCTAssertNil(group.sourceLabel)
        }
    }

    func testIMSourceWithUnknownOrMissingPlatformKeepsGenericLabel() throws {
        for platform: Any in [NSNull(), "", "unknown-private-platform"] {
            let data = try JSONSerialization.data(withJSONObject: [
                "sessionId": "s", "sessionSource": "im", "imPlatform": platform,
                "requestCount": 1, "turnCount": 1, "displayCreditsUsed": 1
            ])
            let group = try JSONDecoder().decode(UsageGroup.self, from: data)
            XCTAssertEqual(group.sourceLabel, L10n.text("usage.source.im"))
        }
    }

    func testSessionTitleAndTurnInputAreDisplayedSeparately() throws {
        let group = try JSONDecoder().decode(UsageGroup.self, from: Data("""
        {"sessionId":"abcdefgh1234","sessionTitle":"image-example.png",
         "userMessage":"Describe this image","requestCount":1,"turnCount":1,"displayCreditsUsed":1}
        """.utf8))
        XCTAssertEqual(group.title, "image-example.png")
        XCTAssertEqual(group.turnTitle, "Describe this image")
        let emptyInput = try JSONDecoder().decode(UsageGroup.self, from: Data("""
        {"sessionId":"abcdefgh1234","sessionTitle":"image-example.png",
         "userMessage":"  ","requestCount":1,"turnCount":1,"displayCreditsUsed":1}
        """.utf8))
        XCTAssertEqual(emptyInput.turnTitle, L10n.text("usage.model_call"))
        XCTAssertEqual(emptyInput.title, "image-example.png")
        let untitled = try JSONDecoder().decode(UsageGroup.self, from: Data("""
        {"sessionId":"abcdefgh1234","userMessage":"Describe this image",
         "requestCount":1,"turnCount":1,"displayCreditsUsed":1}
        """.utf8))
        XCTAssertEqual(untitled.title, L10n.text("usage.session_fallback", "abcdefgh"))
        XCTAssertEqual(untitled.turnTitle, "Describe this image")
    }
    func testSevenDaysUsesShanghaiCalendarAcrossYearBoundary() {
        let now = ISO8601DateFormatter().date(from: "2026-12-31T18:00:00Z")!
        let query = UsageDates.recentQuery(now: now)
        XCTAssertEqual(query.first?.value, "2026-12-26")
        XCTAssertEqual(query.last?.value, "2027-01-01")
    }
    func testWindowExcludesExtraServerDayAndFillsMissingDays() {
        let activity = TokenActivity(daily: [.init(date: "2025-10-23", totalTokens: 999),
                                            .init(date: "2025-10-24", totalTokens: 3),
                                            .init(date: "2026-10-22", totalTokens: 5),
                                            .init(date: "2026-10-23", totalTokens: 7)])
        let days = activity.window(ending: UsageDates.parse("2026-10-23")!)
        XCTAssertEqual(days.count, 365)
        XCTAssertEqual(days.first?.date, "2025-10-24")
        let metrics = ActivityMetrics(days: days)
        XCTAssertEqual(metrics.total, 15)
        XCTAssertEqual(metrics.current, 2)
        XCTAssertEqual(metrics.longest, 2)
        XCTAssertEqual(metrics.peak, 7)
        let cells = ActivityCell.make(days: days, mode: .cumulative)
        XCTAssertEqual(cells.last?.value, 15)
        XCTAssertEqual(cells[1].value, 3)
    }
    func testWeeklyGroupsOnMondayAndCurrentStreakRequiresToday() {
        let days: [TokenActivity.Day] = [.init(date: "2026-10-18", totalTokens: 100),
            .init(date: "2026-10-19", totalTokens: 3), .init(date: "2026-10-20", totalTokens: 0)]
        let cells = ActivityCell.make(days: days, mode: .weekly)
        XCTAssertEqual(cells.map(\.value), [100, 3, 3])
        XCTAssertEqual(cells.map(\.colorValue), [100, 3, 0])
        XCTAssertEqual(cells.map(\.row), [6, 0, 1])
        XCTAssertEqual(ActivityMetrics(days: days).current, 0)
    }
    func testActivityModesMatchPortalAcrossYearBoundary() {
        let days: [TokenActivity.Day] = [
            .init(date: "2025-12-31", totalTokens: 10),
            .init(date: "2026-01-01", totalTokens: 0),
            .init(date: "2026-01-02", totalTokens: 20),
            .init(date: "2026-01-03", totalTokens: 0),
            .init(date: "2026-01-04", totalTokens: 30),
            .init(date: "2026-01-05", totalTokens: 40)]
        let daily = ActivityCell.make(days: days, mode: .daily)
        XCTAssertEqual(daily.map(\.value), [10, 0, 20, 0, 30, 40])
        let weekly = ActivityCell.make(days: days, mode: .weekly)
        XCTAssertEqual(weekly.map(\.value), [60, 60, 60, 60, 60, 40])
        XCTAssertEqual(weekly.map(\.colorValue), [60, 0, 60, 0, 60, 40])
        XCTAssertEqual(weekly[0].weekStartDate.map(UsageDates.key), "2025-12-29")
        XCTAssertEqual(weekly[4].weekStartDate.map(UsageDates.key), "2025-12-29")
        XCTAssertEqual(weekly[5].weekStartDate.map(UsageDates.key), "2026-01-05")
        let cumulative = ActivityCell.make(days: days, mode: .cumulative)
        XCTAssertEqual(cumulative.map(\.value), [10, 10, 30, 30, 60, 100])
        XCTAssertEqual(cumulative.map(\.colorValue), cumulative.map(\.value))
    }
    func testEmptyYearAndLeapDay() {
        let days = TokenActivity(daily: []).window(ending: UsageDates.parse("2024-03-01")!)
        XCTAssertEqual(days.count, 365)
        XCTAssertTrue(days.contains { $0.date == "2024-02-29" })
        XCTAssertEqual(ActivityMetrics(days: days).total, 0)
        XCTAssertEqual(ActivityMetrics(days: days).longest, 0)
    }
    func testConversationContractKeepsSnapshotAndDecimalPrecision() throws {
        let data = Data("""
        {"snapshotId":"123:1","startDate":"2026-10-17","endDate":"2026-10-23",
        "sessions":{"total":1,"page":1,"pageSize":10,"items":[{"sessionId":"s","sessionTitle":"Title",
        "userMessage":null,"turnId":null,"lastRequestAt":"2026-10-23T01:00:00","requestCount":2,
        "turnCount":1,"displayCreditsUsed":1.09,"models":["model"]}]},
        "legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}
        """.utf8)
        let response = try JSONDecoder().decode(UsageConversations.self, from: data)
        XCTAssertEqual(response.snapshotId, "123:1")
        XCTAssertEqual(response.sessions.items[0].title, "Title")
        XCTAssertEqual(response.sessions.items[0].displayCreditsUsed, Decimal(string: "1.09"))
        XCTAssertFalse(response.sessions.hasMore)
    }
}

final class UsageServiceTests: XCTestCase {
    override func tearDown() { RemoteURLProtocolStub.reset(); super.tearDown() }
    @MainActor func testBalanceRefreshPublishesSuccessAndRetainsBalanceOnFailure() async {
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
        let model = UsageViewModel(service: service)
        var published: [Decimal] = []
        model.onBalanceUpdated = { published.append($0) }
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 200, data: Data(#"{"code":0,"data":{"totalCreditsRemaining":15560.12,"creditItems":[]}}"#.utf8))
        }
        await model.retry("balance")
        XCTAssertEqual(published, [Decimal(string: "15560.12")!])
        XCTAssertEqual(model.balance?.totalCreditsRemaining, published.first)
        RemoteURLProtocolStub.install { _ in throw URLError(.timedOut) }
        await model.retry("balance")
        XCTAssertEqual(published.count, 1)
        XCTAssertEqual(model.balance?.totalCreditsRemaining, published.first)
    }

    private func recordsData(snapshot: String, page: Int, id: String) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["snapshotId": snapshot, "startDate": "2026-10-17", "endDate": "2026-10-23",
            "sessions": ["total": 20, "page": page, "pageSize": 10,
                         "items": [["sessionId": id, "requestCount": 1, "turnCount": 1, "displayCreditsUsed": 1]]],
            "legacy": ["total": 0, "page": 1, "pageSize": 20, "items": []]])
    }
    @MainActor func testPaginationTimeoutKeepsPageAndRetriesSamePage() async throws {
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
        let model = UsageViewModel(service: service)
        let first = try JSONDecoder().decode(UsageConversations.self, from: recordsData(snapshot: "old", page: 1, id: "first"))
        model.conversations = first; model.sessions = first.sessions.items
        RemoteURLProtocolStub.install { request in
            XCTAssertTrue(request.url!.absoluteString.contains("sessionPage=2"))
            throw URLError(.timedOut)
        }
        await model.more(legacy: false)
        XCTAssertEqual(model.conversations?.sessions.page, 1)
        XCTAssertEqual(model.sessions.map(\.sessionId), ["first"])
        XCTAssertFalse(model.paging)
        XCTAssertNotNil(model.errors["sessionsPage"])
        XCTAssertNil(model.errors["records"])
        let next = try recordsData(snapshot: "old", page: 2, id: "second")
        RemoteURLProtocolStub.install { request in
            XCTAssertTrue(request.url!.absoluteString.contains("sessionPage=2"))
            return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":".utf8) + next + Data("}".utf8))
        }
        await model.more(legacy: false)
        XCTAssertEqual(model.sessions.map(\.sessionId), ["first", "second"])
        XCTAssertEqual(model.conversations?.sessions.page, 2)
        XCTAssertNil(model.errors["sessionsPage"])
    }
    @MainActor func testPaginationStopsAtEndAndIgnoresConcurrentRequests() async throws {
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
        let model = UsageViewModel(service: service)
        let first = try JSONDecoder().decode(UsageConversations.self, from: recordsData(snapshot: "old", page: 1, id: "first"))
        model.conversations = first; model.sessions = first.sessions.items
        let next = try recordsData(snapshot: "old", page: 2, id: "second")
        var requests = 0
        RemoteURLProtocolStub.install { request in
            requests += 1
            XCTAssertTrue(request.url!.absoluteString.contains("sessionPage=2"))
            return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":".utf8) + next + Data("}".utf8), delay: 0.05)
        }
        let pending = Task { await model.more(legacy: false) }
        while !model.paging { await Task.yield() }
        await model.more(legacy: false)
        await pending.value
        await model.more(legacy: false)
        await model.more(legacy: true)
        XCTAssertEqual(requests, 1)
        XCTAssertEqual(model.sessions.map(\.sessionId), ["first", "second"])
        XCTAssertFalse(model.conversations!.sessions.hasMore)
        XCTAssertNil(model.pagingLegacy)
    }
    @MainActor func testInvalidPagesPreserveListAndRequireRetry() async throws {
        for kind in ["repeatedPage", "emptyPage", "duplicateItems", "wrongSnapshot"] {
            let service = UsageService(user: RemoteTestFixture.user,
                api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
            let model = UsageViewModel(service: service)
            let first = try JSONDecoder().decode(UsageConversations.self, from: recordsData(snapshot: "old", page: 1, id: "first"))
            model.conversations = first; model.sessions = first.sessions.items
            var response = try JSONSerialization.jsonObject(with: recordsData(
                snapshot: kind == "wrongSnapshot" ? "different" : "old",
                page: kind == "repeatedPage" ? 1 : 2, id: kind == "duplicateItems" ? "first" : "next")) as! [String: Any]
            if kind == "emptyPage" {
                response["sessions"] = ["total": 30, "page": 2, "pageSize": 10, "items": []]
            }
            let data = try JSONSerialization.data(withJSONObject: ["code": 0, "data": response])
            RemoteURLProtocolStub.install { _ in .init(statusCode: 200, data: data) }
            await model.more(legacy: false)
            XCTAssertEqual(model.sessions.map(\.sessionId), ["first"], kind)
            XCTAssertEqual(model.conversations?.sessions.page, 1, kind)
            XCTAssertNotNil(model.errors["sessionsPage"], kind)
            XCTAssertFalse(model.paging, kind)
        }
    }
    @MainActor func testRefreshDiscardsDelayedPageFromPreviousSnapshot() async throws {
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: RemoteAuthStub())
        let model = UsageViewModel(service: service)
        let first = try JSONDecoder().decode(UsageConversations.self, from: recordsData(snapshot: "old", page: 1, id: "first"))
        model.conversations = first; model.sessions = first.sessions.items
        let old = try recordsData(snapshot: "old", page: 2, id: "stale")
        let fresh = try recordsData(snapshot: "new", page: 1, id: "fresh")
        RemoteURLProtocolStub.install { request in
            if request.url?.path == "/api/user/usage-conversations" {
                let isPage = request.url!.absoluteString.contains("sessionPage=2")
                return .init(statusCode: 200, data: Data("{\"code\":0,\"data\":".utf8) + (isPage ? old : fresh) + Data("}".utf8), delay: isPage ? 0.1 : 0)
            }
            return .init(statusCode: 500, data: Data(#"{"code":500,"data":null}"#.utf8))
        }
        let pending = Task { await model.more(legacy: false) }
        while !model.paging { await Task.yield() }
        await model.refresh()
        await pending.value
        XCTAssertEqual(model.conversations?.snapshotId, "new")
        XCTAssertEqual(model.sessions.map(\.sessionId), ["fresh"])
        XCTAssertFalse(model.loading)
        XCTAssertFalse(model.paging)
    }
    @MainActor func testOfflineAndTimeoutRetryOnlyTargetSectionAndPreserveData() async {
        for code in [URLError.Code.notConnectedToInternet, .timedOut] {
            let auth = RemoteAuthStub()
            let service = UsageService(user: RemoteTestFixture.user,
                api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: auth)
            let model = UsageViewModel(service: service)
            model.balance = UsageBalance(totalCreditsRemaining: 123, creditItems: [])
            model.errors["stats"] = "Existing failure"
            RemoteURLProtocolStub.install { request in
                XCTAssertEqual(request.url?.path, "/api/user/profile-summary")
                throw URLError(code)
            }
            await model.retry("balance")
            XCTAssertEqual(model.balance?.totalCreditsRemaining, 123)
            XCTAssertEqual(model.errors["balance"], RemoteAPIError.transport(URLError(code)).localizedDescription)
            XCTAssertEqual(model.errors["stats"], "Existing failure")
            XCTAssertTrue(model.retrying.isEmpty)
            XCTAssertTrue(model.loginRequired.isEmpty)
            XCTAssertEqual(auth.refreshCallCount, 0)
            RemoteURLProtocolStub.install { request in
                XCTAssertEqual(request.url?.path, "/api/user/profile-summary")
                return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"totalCreditsRemaining":456,"creditItems":[]}}"#.utf8))
            }
            await model.retry("balance")
            XCTAssertEqual(model.balance?.totalCreditsRemaining, 456)
            XCTAssertNil(model.errors["balance"])
            XCTAssertEqual(model.errors["stats"], "Existing failure")
        }
    }
    @MainActor func testExpiredAuthenticationOffersLoginThenClearsOnRecovery() async {
        let auth = RemoteAuthStub()
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: auth)
        let model = UsageViewModel(service: service)
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 401, data: Data(#"{"code":401,"data":null}"#.utf8))
        }
        await model.retry("activity")
        XCTAssertTrue(model.loginRequired.contains("activity"))
        XCTAssertEqual(auth.refreshCallCount, 1)
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 200, data: Data(#"{"code":0,"data":{"daily":[]}}"#.utf8))
        }
        await model.retry("activity")
        XCTAssertTrue(model.loginRequired.isEmpty)
        XCTAssertNil(model.errors["activity"])
        XCTAssertEqual(model.days.count, 365)
        XCTAssertTrue(UsageService.requiresLogin(AccountSessionRefreshError.expired))
        XCTAssertFalse(UsageService.requiresLogin(AccountSessionRefreshError.unavailable))
    }
    @MainActor func testFailedRefreshPreservesVisibleRecordsAndSnapshot() async throws {
        RemoteURLProtocolStub.install { _ in
            .init(statusCode: 500, data: Data(#"{"code":500,"message":"Unavailable","data":null}"#.utf8))
        }
        let service = UsageService(user: RemoteTestFixture.user,
            api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()),
            auth: RemoteAuthStub())
        let model = UsageViewModel(service: service)
        let records = try JSONDecoder().decode(UsageConversations.self, from: Data("""
        {"snapshotId":"existing","startDate":"2026-10-17","endDate":"2026-10-23",
         "sessions":{"total":1,"page":1,"pageSize":10,"items":[{"sessionId":"s",
         "requestCount":1,"turnCount":1,"displayCreditsUsed":1.09}]},
         "legacy":{"total":0,"page":1,"pageSize":20,"items":[]}}
        """.utf8))
        model.conversations = records
        model.sessions = records.sessions.items
        await model.refresh()
        XCTAssertEqual(model.sessions.map(\.sessionId), ["s"])
        XCTAssertEqual(model.conversations?.snapshotId, "existing")
        XCTAssertNotNil(model.errors["records"])
        XCTAssertFalse(model.loading)
    }
    func testRefreshesLegacyAuthenticationErrorOnce() async throws {
        let auth = RemoteAuthStub()
        RemoteURLProtocolStub.install { request in
            XCTAssertEqual(request.url?.path, "/api/user/token-activity")
            if request.value(forHTTPHeaderField: "Authorization") == "Bearer access-token" {
                return .init(statusCode: 200, data: Data(#"{"code":-1,"message":"未登录","data":null}"#.utf8))
            }
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer refreshed-token")
            return .init(statusCode: 200, data: Data(#"{"code":0,"data":{"daily":[]}}"#.utf8))
        }
        let service = UsageService(user: RemoteTestFixture.user, api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: auth)
        let result: TokenActivity = try await service.get("/api/user/token-activity")
        XCTAssertTrue(result.daily.isEmpty)
        XCTAssertEqual(auth.refreshCallCount, 1)
    }
    func testDoesNotRetryAuthenticationIndefinitely() async {
        let auth = RemoteAuthStub()
        RemoteURLProtocolStub.install { _ in .init(statusCode: 401, data: Data(#"{"code":401,"message":"Unauthorized","data":null}"#.utf8)) }
        let service = UsageService(user: RemoteTestFixture.user, api: RemoteAPIClient(baseURL: URL(string: "https://usage.test")!, session: RemoteURLProtocolStub.session()), auth: auth)
        do {
            let _: TokenActivity = try await service.get("/api/user/token-activity")
            XCTFail("Expected authorization failure")
        } catch { XCTAssertEqual(auth.refreshCallCount, 1) }
    }
}
