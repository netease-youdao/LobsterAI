import XCTest

final class AppNavigationStateTests: XCTestCase {
    func testScheduleAgentDraftKeepsMessageAndIdentityIndependentOfTheHomeDraft() {
        let identity = UUID()
        let home = "每日 08:00 整理新闻\n只保留前 3 条"
        var tagged = ScheduleAgentDraft(identity: identity, text: home, prefix: "schedule:\n")
        XCTAssertEqual(tagged.request(for: identity), "schedule:\n" + home)
        XCTAssertNil(tagged.request(for: UUID()))
        tagged.text += "，每条附链接"
        XCTAssertEqual(tagged.request(for: identity), "schedule:\n" + home + "，每条附链接")
        XCTAssertEqual(home, "每日 08:00 整理新闻\n只保留前 3 条")
        tagged.text = " \n "
        XCTAssertNil(tagged.request(for: identity))
    }

    func testCloudAgentTimeZoneRequiresScheduleCapabilityAndSurvivesPendingTurnEncoding() throws {
        func capabilities(_ schedule: Bool, _ tools: Bool?) throws -> CloudCapabilities {
            let policy = tools.map { "\"supportsAgentTools\":\($0)" } ?? ""
            let document = """
            {"protocolVersions":[1],"environmentId":"test","admission":{"available":true},
             "features":{"scheduledTasks":\(schedule)},"schedulePolicy":{\(policy)}}
            """
            return try JSONDecoder().decode(CloudCapabilities.self, from: Data(document.utf8))
        }
        let enabled = try capabilities(true, true)
        let shanghai = try XCTUnwrap(TimeZone(identifier: "Asia/Shanghai"))
        let zone = enabled.scheduleTimeZone(shanghai)
        XCTAssertEqual(zone, "Asia/Shanghai")
        XCTAssertEqual(enabled.scheduleTimeZone(ScheduleDraft.gmt), "UTC")
        XCTAssertNil(try capabilities(false, true).scheduleTimeZone(shanghai))
        XCTAssertNil(try capabilities(true, false).scheduleTimeZone(shanghai))
        XCTAssertNil(try capabilities(true, nil).scheduleTimeZone(shanghai))
        let tagged = CloudInput(text: "schedule", assets: [], preferredSkills: nil, scheduleTimeZone: zone)
        let data = try JSONEncoder().encode(tagged)
        XCTAssertEqual(try JSONDecoder().decode(CloudInput.self, from: data).scheduleTimeZone, zone)
        let legacy = try JSONDecoder().decode(CloudInput.self, from: Data(#"{"text":"plain","assets":[]}"#.utf8))
        let oldBody = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(legacy)) as? [String:Any])
        XCTAssertNil(oldBody["scheduleTimeZone"])
    }

    func testScheduleCardStartsOneDetailRouteAndDiscardsItWhenLeaving() {
        var state = AppNavigationState()
        let identity = UUID()
        state.select(.conversation(.drawer))
        state.showScheduleDetail("sch", identity: identity)
        XCTAssertEqual(state.destination, .schedules)
        XCTAssertEqual(state.pendingScheduleDetail, .init(id: "sch", identity: identity))
        XCTAssertNil(state.scheduleReturn)
        state.select(.home)
        state.select(.schedules)
        XCTAssertNil(state.pendingScheduleDetail)
    }

    func testScheduleReturnRestoresSourceAndBlocksConversationDrawer() {
        var state = AppNavigationState()
        state.select(.schedules)
        let origin = AppNavigationState.ScheduleReturn(occurrenceID: "occ", runID: "run", detailID: nil, results: true)
        state.select(.conversation(.schedule(origin)))
        XCTAssertTrue(state.showsSchedules)
        XCTAssertEqual(state.scheduleReturn, origin)
        XCTAssertFalse(state.allowsDrawerOpening)
        state.conversationClosed()
        XCTAssertEqual(state.destination, .schedules)
        XCTAssertTrue(state.allowsDrawerOpening)
    }

    func testSearchKeepsOnlyItsSourceVisibleThroughDetailRoundTrip() {
        for origin: AppNavigationState.Destination in [.home, .devices, .history, .conversation(.drawer)] {
            var state = AppNavigationState()
            state.select(origin)
            state.select(.search)
            XCTAssertTrue(state.isSearchBackdrop(origin))
            state.select(.conversation(.search))
            XCTAssertTrue(state.isSearchBackdrop(origin))
            state.select(.search)
            XCTAssertTrue(state.isSearchBackdrop(origin))
            state.select(origin)
            XCTAssertFalse(state.isSearchBackdrop(origin))
        }
    }

    func testUnavailableSearchSourceFallsBackToHome() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        state.select(.search)
        state.searchSourceUnavailable()
        XCTAssertTrue(state.isSearchBackdrop(.home))
        XCTAssertFalse(state.isSearchBackdrop(.conversation(.drawer)))
    }

    func testRetainedDetailStaysHiddenWhenHistoryIsPushedAgain() {
        var state = AppNavigationState()
        state.select(.history)
        XCTAssertFalse(state.hasOpenedHistoryDetail)
        state.select(.conversation(.history))
        XCTAssertTrue(state.hasOpenedHistoryDetail)
        state.select(.history)
        XCTAssertTrue(state.hasOpenedHistoryDetail)
        state.closeHistory()
        state.select(.history)
        XCTAssertFalse(state.hasOpenedHistoryDetail)
    }

    func testHistoryPopsToProfileUnderlyingRouteAfterDetailReturns() {
        var state = AppNavigationState()
        state.select(.devices)
        state.select(.history)
        state.select(.conversation(.history))
        state.closeHistory()
        XCTAssertEqual(state.destination, .conversation(.history))
        state.conversationClosed()
        XCTAssertEqual(state.destination, .history)
        state.closeHistory()
        XCTAssertEqual(state.destination, .devices)
        XCTAssertTrue(state.hasVisitedHistory)
        state.select(.history)
        XCTAssertEqual(state.historyReturnDestination, .devices)
    }

    func testHistoryDoesNotRestoreAReplacedConversation() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        state.select(.history)
        state.closeHistory()
        XCTAssertEqual(state.destination, .home)
    }

    func testSearchRetainsOriginAndReturnsFromConversation() {
        var state = AppNavigationState()
        state.select(.devices)
        state.select(.search)
        XCTAssertEqual(state.searchReturnDestination, .devices)
        XCTAssertTrue(state.hasVisitedSearch)
        XCTAssertFalse(state.allowsDrawerOpening)
        state.select(.conversation(.search))
        XCTAssertTrue(state.showsSearch)
        XCTAssertFalse(state.showsHistory)
        XCTAssertFalse(state.conversationUsesDrawer)
        XCTAssertFalse(state.allowsDrawerOpening)
        state.conversationClosed()
        XCTAssertEqual(state.destination, .search)
        state.select(.search)
        XCTAssertEqual(state.searchReturnDestination, .devices)
        state.select(state.searchReturnDestination)
        XCTAssertEqual(state.destination, .devices)
    }

    func testHistoryRestoresAfterReentryWithoutDrawerEdge() {
        var state = AppNavigationState()
        state.select(.history)
        state.select(.devices)
        state.select(.history)
        XCTAssertEqual(state.destination, .history)
        XCTAssertTrue(state.hasVisitedHistory)
        XCTAssertTrue(state.hasVisitedDevices)
        XCTAssertEqual(state.selectedMenuID, "session-history")
        XCTAssertFalse(state.allowsDrawerOpening)
    }

    func testConversationEntryDeterminesMenuAndBackBehavior() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        XCTAssertTrue(state.conversationUsesDrawer)
        XCTAssertTrue(state.allowsDrawerOpening)
        XCTAssertNil(state.selectedMenuID)
        state.conversationClosed()
        XCTAssertEqual(state.destination, .home)
        state.select(.history)
        state.select(.conversation(.history))
        XCTAssertFalse(state.conversationUsesDrawer)
        XCTAssertFalse(state.allowsDrawerOpening)
        XCTAssertEqual(state.selectedMenuID, "session-history")
        state.conversationClosed()
        XCTAssertEqual(state.destination, .history)
    }

    func testHistoryRemainsVisibleBehindItsDetailButNotPeerDestinations() {
        var state = AppNavigationState()
        XCTAssertFalse(state.showsHistory)
        state.select(.history)
        XCTAssertTrue(state.showsHistory)
        state.select(.conversation(.history))
        XCTAssertTrue(state.showsHistory)
        XCTAssertFalse(state.conversationUsesDrawer)
        state.select(.history)
        XCTAssertTrue(state.showsHistory)
        state.select(.conversation(.drawer))
        XCTAssertFalse(state.showsHistory)
        state.select(.devices)
        XCTAssertFalse(state.showsHistory)
    }

    func testBackgroundSessionClosureDoesNotNavigateAwayFromDevices() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        state.select(.devices)
        state.conversationClosed()
        XCTAssertEqual(state.destination, .devices)
    }

    func testClosingCloudDetailAfterDrawerSelectionKeepsDesktopConversation() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        state.sessionRouteChanged(hasSession: true)
        state.cloudDetailClosed(hasDesktopSession: true)
        XCTAssertEqual(state.destination, .conversation(.drawer))
    }

    func testClosingCloudDetailWithoutReplacementReturnsToItsSource() {
        var state = AppNavigationState()
        state.select(.conversation(.drawer))
        state.cloudDetailClosed(hasDesktopSession: false)
        XCTAssertEqual(state.destination, .home)

        state.select(.conversation(.drawer))
        state.select(.search)
        state.select(.conversation(.search))
        state.cloudDetailClosed(hasDesktopSession: true)
        XCTAssertEqual(state.destination, .search)
    }

    func testSessionIDResolutionDoesNotStealNavigationFromPeers() {
        var state = AppNavigationState()
        state.sessionRouteChanged(hasSession: true)
        XCTAssertEqual(state.destination, .conversation(.drawer))
        state.select(.devices)
        state.sessionRouteChanged(hasSession: true)
        XCTAssertEqual(state.destination, .devices)
        state.select(.history)
        state.sessionRouteChanged(hasSession: true)
        XCTAssertEqual(state.destination, .history)
        state.select(.conversation(.history))
        state.sessionRouteChanged(hasSession: true)
        XCTAssertEqual(state.destination, .conversation(.history))
        state.sessionRouteChanged(hasSession: false)
        XCTAssertEqual(state.destination, .history)
    }

    func testRetainedCatalogResumesPaginationOnlyNearItsTail() {
        let items = (1...10).map(String.init)
        XCTAssertFalse(RemoteCatalogPaginationPolicy.shouldResume(
            visibleSessionIDs: ["1", "2"], orderedSessionIDs: items, isLoadingRowVisible: false))
        XCTAssertTrue(RemoteCatalogPaginationPolicy.shouldResume(
            visibleSessionIDs: ["7", "8"], orderedSessionIDs: items, isLoadingRowVisible: false))
        XCTAssertTrue(RemoteCatalogPaginationPolicy.shouldResume(
            visibleSessionIDs: [], orderedSessionIDs: items, isLoadingRowVisible: true))
        XCTAssertFalse(RemoteCatalogPaginationPolicy.shouldResume(
            visibleSessionIDs: ["deleted"], orderedSessionIDs: items, isLoadingRowVisible: false))
    }

    func testAccountResetDropsVisitedDestinations() {
        var state = AppNavigationState()
        state.select(.history)
        state.select(.devices)
        state = AppNavigationState()
        XCTAssertEqual(state.destination, .home)
        XCTAssertFalse(state.hasVisitedHistory)
        XCTAssertFalse(state.hasVisitedDevices)
    }

    func testDrawerRejectsVerticalScrollAndWrongDirection() {
        XCTAssertFalse(AppDrawerGesturePolicy.isHorizontalDrag(x: 10, y: 40, opening: true))
        XCTAssertFalse(AppDrawerGesturePolicy.isHorizontalDrag(x: -40, y: 0, opening: true))
        XCTAssertFalse(AppDrawerGesturePolicy.isHorizontalDrag(x: 40, y: 0, opening: false))
        XCTAssertTrue(AppDrawerGesturePolicy.isHorizontalDrag(x: 40, y: 10, opening: true))
        XCTAssertTrue(AppDrawerGesturePolicy.isHorizontalDrag(x: -40, y: 10, opening: false))
    }

    func testDrawerRevealClampsAndPreservesPageWidth() {
        XCTAssertEqual(AppDrawerGesturePolicy.reveal(width: 320, isPresented: false, translation: 120), 120)
        XCTAssertEqual(AppDrawerGesturePolicy.reveal(width: 320, isPresented: true, translation: -120), 200)
        XCTAssertEqual(AppDrawerGesturePolicy.reveal(width: 320, isPresented: false, translation: -20), 0)
        XCTAssertEqual(AppDrawerGesturePolicy.reveal(width: 320, isPresented: true, translation: 20), 320)
        XCTAssertEqual(AppDrawerGesturePolicy.reveal(width: 0, isPresented: true, translation: 20), 0)
    }

    func testDrawerSettlesByPositionAndRespectsFinalFlickDirection() {
        XCTAssertTrue(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: false, translation: 180, velocity: 0))
        XCTAssertFalse(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: false, translation: 40, velocity: 0))
        XCTAssertTrue(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: true, translation: -40, velocity: 0))
        XCTAssertFalse(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: true, translation: -180, velocity: 0))
        XCTAssertTrue(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: false, translation: 40, velocity: 600))
        XCTAssertFalse(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: false, translation: 240, velocity: -600))
        XCTAssertTrue(AppDrawerGesturePolicy.targetIsPresented(width: 320, isPresented: true, translation: -240, velocity: 600))
    }


    func testVisibleCatalogPublishesWhileConversationIsRetained() {
        XCTAssertFalse(RemoteSessionCatalogPublicationPolicy.shouldDefer(
            activeSessionId: "retained", navigationSessionId: "retained", isCatalogVisible: true))
        XCTAssertTrue(RemoteSessionCatalogPublicationPolicy.shouldDefer(
            activeSessionId: "retained", navigationSessionId: "retained", isCatalogVisible: false))
    }
    func testAttachmentScopeKeepsOnlyCurrentConversationAndClearsOnClose() {
        let attachments = Dictionary(uniqueKeysWithValues: (0..<2000).map { ("session-\($0)", ["payload-\($0)"]) })
        let current = AppConversationAttachmentScope.retainingCurrent(attachments, sessionID: "session-3")
        XCTAssertEqual(current, ["session-3": ["payload-3"]])
        XCTAssertTrue(AppConversationAttachmentScope.retainingCurrent(current, sessionID: nil).isEmpty)
        XCTAssertTrue(AppConversationAttachmentScope.retainingCurrent(current, sessionID: "other").isEmpty)
    }

    func testDrawerAccountPresentationResolvesNameAndAvatarURL() {
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedDisplayName(profileDisplayName: "  fisher wong ", fallbackDisplayName: "138****5678"),
            "fisher wong"
        )
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedDisplayName(profileDisplayName: "   ", fallbackDisplayName: "138****5678"),
            "138****5678"
        )
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedDisplayName(profileDisplayName: "13812345678", fallbackDisplayName: "fallback"),
            "138****5678"
        )

        let profileURL = URL(string: "https://cdn.example.com/profile.png")!
        let fallbackURL = URL(string: "https://cdn.example.com/fallback.png")!
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedAvatarURL(profileAvatarURL: profileURL, fallbackAvatarURL: fallbackURL),
            profileURL
        )
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedAvatarURL(profileAvatarURL: nil, fallbackAvatarURL: fallbackURL),
            fallbackURL
        )
        XCTAssertEqual(
            DrawerAccountPresentation.validatedAvatarURL(from: "  https://cdn.example.com/avatar.webp  "),
            URL(string: "https://cdn.example.com/avatar.webp")
        )
        XCTAssertNil(DrawerAccountPresentation.validatedAvatarURL(from: "   "))
        XCTAssertNil(DrawerAccountPresentation.validatedAvatarURL(from: "javascript:alert(1)"))
        XCTAssertNil(DrawerAccountPresentation.validatedAvatarURL(from: "file:///tmp/avatar.png"))
        XCTAssertNil(DrawerAccountPresentation.validatedAvatarURL(from: "https://"))
        XCTAssertEqual(
            DrawerAccountPresentation.resolvedAvatarURL(
                profileAvatarURL: URL(string: "file:///tmp/bad.png"),
                fallbackAvatarURL: fallbackURL
            ),
            fallbackURL
        )
    }

    func testAgentSpaceNavigationLifecycleAndConversationReturn() {
        var state = AppNavigationState()
        state.select(.agentSpace("marketer"))
        XCTAssertEqual(state.activeAgentSpaceID, "marketer")
        XCTAssertTrue(state.showsAgentSpace)
        XCTAssertTrue(state.isOnAgentSpaceRoot)
        XCTAssertTrue(state.allowsDrawerOpening)
        XCTAssertNil(state.selectedMenuID)
        XCTAssertFalse(state.hasOpenedAgentSpaceDetail)

        // Creating a task from Agent Space routes into an agent-space-scoped conversation.
        state.sessionRouteChanged(hasSession: true)
        XCTAssertEqual(state.destination, .conversation(.agentSpace("marketer")))
        XCTAssertEqual(state.activeAgentSpaceID, "marketer")
        XCTAssertTrue(state.showsAgentSpace)
        XCTAssertFalse(state.isOnAgentSpaceRoot)
        XCTAssertFalse(state.allowsDrawerOpening)
        XCTAssertFalse(state.conversationUsesDrawer)
        XCTAssertTrue(state.hasOpenedAgentSpaceDetail)

        // Closing the conversation returns to the originating Agent Space.
        state.conversationClosed()
        XCTAssertEqual(state.destination, .agentSpace("marketer"))
        XCTAssertTrue(state.hasOpenedAgentSpaceDetail)

        // Switching to a different Agent Space resets detail transition memory.
        state.select(.agentSpace("coder"))
        XCTAssertEqual(state.activeAgentSpaceID, "coder")
        XCTAssertFalse(state.hasOpenedAgentSpaceDetail)

        // Search and history preserve Agent Space as their return destination.
        state.select(.search)
        XCTAssertEqual(state.searchReturnDestination, .agentSpace("coder"))
        XCTAssertTrue(state.isSearchBackdrop(.agentSpace("coder")))
        state.select(.agentSpace("coder"))
        state.select(.history)
        XCTAssertEqual(state.historyReturnDestination, .agentSpace("coder"))
        state.closeHistory()
        XCTAssertEqual(state.destination, .agentSpace("coder"))
    }

    func testDrawerAgentPinStorePersistsPerOwnerAndDeviceInOrder() {
        let suiteName = "DrawerAgentPinStoreTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = DrawerAgentPinStore(defaults: defaults, keyPrefix: "test.pins")
        XCTAssertEqual(store.pinnedIDs(ownerKey: "u1", deviceId: "d1"), [])

        XCTAssertTrue(store.togglePin("coder", ownerKey: "u1", deviceId: "d1"))
        XCTAssertTrue(store.togglePin("marketer", ownerKey: "u1", deviceId: "d1"))
        XCTAssertEqual(store.pinnedIDs(ownerKey: "u1", deviceId: "d1"), ["coder", "marketer"])
        XCTAssertTrue(store.isPinned("coder", ownerKey: "u1", deviceId: "d1"))
        XCTAssertEqual(store.pinnedIDs(ownerKey: "u1", deviceId: "d2"), [])
        XCTAssertEqual(store.pinnedIDs(ownerKey: "u2", deviceId: "d1"), [])
        XCTAssertEqual(store.revision, 2)

        // Re-reading from a fresh store instance confirms persistence.
        let reloaded = DrawerAgentPinStore(defaults: defaults, keyPrefix: "test.pins")
        XCTAssertEqual(reloaded.pinnedIDs(ownerKey: "u1", deviceId: "d1"), ["coder", "marketer"])

        XCTAssertFalse(store.togglePin("coder", ownerKey: "u1", deviceId: "d1"))
        XCTAssertEqual(store.pinnedIDs(ownerKey: "u1", deviceId: "d1"), ["marketer"])
        XCTAssertEqual(store.revision, 3)
    }

    func testDrawerAgentOrderPolicyPrioritizesPinsMainActivityAndRecency() {
        let now = Date(timeIntervalSince1970: 1_760_000_000)
        let items: [DrawerAgentOrderItem] = [
            .init(id: "main", isMain: true, hasActiveRun: false, hasUnread: false, latestActivityDate: now.addingTimeInterval(-3600), catalogIndex: 0),
            .init(id: "idle-empty", isMain: false, hasActiveRun: false, hasUnread: false, latestActivityDate: nil, catalogIndex: 1),
            .init(id: "older-chat", isMain: false, hasActiveRun: false, hasUnread: false, latestActivityDate: now.addingTimeInterval(-7200), catalogIndex: 2),
            .init(id: "newer-chat", isMain: false, hasActiveRun: false, hasUnread: false, latestActivityDate: now.addingTimeInterval(-600), catalogIndex: 3),
            .init(id: "unread-agent", isMain: false, hasActiveRun: false, hasUnread: true, latestActivityDate: now.addingTimeInterval(-10800), catalogIndex: 4),
            .init(id: "running-agent", isMain: false, hasActiveRun: true, hasUnread: false, latestActivityDate: now.addingTimeInterval(-14400), catalogIndex: 5),
            .init(id: "waiting-agent", isMain: false, hasNeedsAttention: true, hasActiveRun: false, hasUnread: false, latestActivityDate: now.addingTimeInterval(-18000), catalogIndex: 6),
            .init(id: "failed-agent", isMain: false, hasFailed: true, hasNeedsAttention: false, hasActiveRun: false, hasUnread: false, latestActivityDate: now.addingTimeInterval(-21600), catalogIndex: 7),
            .init(id: "pinned-b", isMain: false, hasActiveRun: false, hasUnread: false, latestActivityDate: nil, catalogIndex: 8),
            .init(id: "pinned-a", isMain: false, hasActiveRun: false, hasUnread: false, latestActivityDate: nil, catalogIndex: 9)
        ]

        let ordered = DrawerAgentOrderPolicy.orderedIDs(items: items, pinnedIDs: ["pinned-a", "pinned-b"])
        XCTAssertEqual(ordered, [
            "pinned-a",
            "pinned-b",
            "main",
            "failed-agent",
            "waiting-agent",
            "unread-agent",
            "running-agent",
            "newer-chat",
            "older-chat",
            "idle-empty"
        ])

        XCTAssertEqual(DrawerAgentOrderPolicy.visibleCount(totalCount: 8, pinnedCount: 2), 5)
        XCTAssertEqual(DrawerAgentOrderPolicy.visibleCount(totalCount: 8, pinnedCount: 6), 6)
        XCTAssertEqual(DrawerAgentOrderPolicy.visibleCount(totalCount: 3, pinnedCount: 0), 3)
        XCTAssertEqual(DrawerAgentOrderPolicy.visibleCount(totalCount: 0, pinnedCount: 0), 0)

        XCTAssertEqual(DrawerAgentsPresentationMode.resolve(agentCount: -1), .hidden)
        XCTAssertEqual(DrawerAgentsPresentationMode.resolve(agentCount: 0), .hidden)
        XCTAssertEqual(DrawerAgentsPresentationMode.resolve(agentCount: 1), .hidden)
        XCTAssertEqual(DrawerAgentsPresentationMode.resolve(agentCount: 2), .multiDock)
        XCTAssertEqual(DrawerAgentsPresentationMode.resolve(agentCount: 6), .multiDock)

        XCTAssertTrue(DrawerRecentListLoadingPolicy.showsInitialSkeleton(isLoading: false, hasLoaded: false, isAwaitingInitialSync: true))
        XCTAssertTrue(DrawerRecentListLoadingPolicy.showsInitialSkeleton(isLoading: true, hasLoaded: false, isAwaitingInitialSync: false))
        XCTAssertFalse(DrawerRecentListLoadingPolicy.showsInitialSkeleton(isLoading: true, hasLoaded: true, isAwaitingInitialSync: false))
        XCTAssertFalse(DrawerRecentListLoadingPolicy.showsInitialSkeleton(isLoading: false, hasLoaded: true, isAwaitingInitialSync: true))
        XCTAssertFalse(DrawerRecentListLoadingPolicy.showsInitialSkeleton(isLoading: false, hasLoaded: false, isAwaitingInitialSync: false))

        XCTAssertFalse(DrawerAgentOrderPolicy.showsDirectoryHeaderAction(totalCount: 1, visibleCount: 1, hasRowActions: true))
        XCTAssertTrue(DrawerAgentOrderPolicy.showsDirectoryHeaderAction(totalCount: 2, visibleCount: 2, hasRowActions: true))
        XCTAssertTrue(DrawerAgentOrderPolicy.showsDirectoryHeaderAction(totalCount: 4, visibleCount: 4, hasRowActions: true))
        XCTAssertFalse(DrawerAgentOrderPolicy.showsDirectoryHeaderAction(totalCount: 4, visibleCount: 4, hasRowActions: false))
        XCTAssertTrue(DrawerAgentOrderPolicy.showsDirectoryHeaderAction(totalCount: 10, visibleCount: 8, hasRowActions: false))

        XCTAssertFalse(DrawerAgentOrderPolicy.showsDirectorySearch(totalCount: 0))
        XCTAssertFalse(DrawerAgentOrderPolicy.showsDirectorySearch(totalCount: 5))
        XCTAssertTrue(DrawerAgentOrderPolicy.showsDirectorySearch(totalCount: 6))
        XCTAssertTrue(DrawerAgentOrderPolicy.showsDirectorySearch(totalCount: 12))
    }

    func testDrawerTimelineBucketAndRelativeTimeToken() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let now = calendar.date(from: DateComponents(year: 2026, month: 11, day: 29, hour: 12, minute: 0))!

        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: nil, isActive: true, now: now, calendar: calendar), .today)
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: nil, isActive: false, now: now, calendar: calendar), .earlier)
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: now.addingTimeInterval(-120), isActive: true, now: now, calendar: calendar), .today)
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: calendar.date(byAdding: .day, value: -1, to: now), isActive: true, now: now, calendar: calendar), .yesterday)
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: calendar.date(byAdding: .day, value: -4, to: now), now: now, calendar: calendar), .twoToSevenDaysAgo)
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: calendar.date(byAdding: .day, value: -12, to: now), now: now, calendar: calendar), .earlier)

        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: now.addingTimeInterval(-30), now: now, calendar: calendar), .justNow)
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: now.addingTimeInterval(-5 * 60), now: now, calendar: calendar), .minutes(5))
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: now.addingTimeInterval(-3 * 3600), now: now, calendar: calendar), .hours(3))
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: calendar.date(byAdding: .day, value: -1, to: now)!, now: now, calendar: calendar), .yesterday)
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: calendar.date(byAdding: .day, value: -4, to: now)!, now: now, calendar: calendar), .days(4))
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: calendar.date(byAdding: .day, value: -15, to: now)!, now: now, calendar: calendar), .monthDay("11/14"))
        XCTAssertEqual(DrawerRelativeTimeToken.resolve(from: calendar.date(byAdding: .year, value: -1, to: now)!, now: now, calendar: calendar), .yearMonthDay("25/11/29"))
    }

    func testDrawerTimelineUsesLocalCalendarDaysAcrossDSTAndMidnight() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 3, day: 10, hour: 0, minute: 5)))
        let boundaries: [(Int, DrawerTimelineBucket)] = [(0, .today), (1, .yesterday), (2, .twoToSevenDaysAgo),
                                                        (7, .twoToSevenDaysAgo), (8, .earlier)]
        for (daysAgo, bucket) in boundaries {
            let day = try XCTUnwrap(calendar.date(byAdding: .day, value: -daysAgo, to: now))
            let interval = try XCTUnwrap(calendar.dateInterval(of: .day, for: day))
            for date in [interval.start, interval.end.addingTimeInterval(-1)] {
                XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: date, now: now, calendar: calendar), bucket)
            }
        }
        let tomorrow = try XCTUnwrap(calendar.date(byAdding: .day, value: 1, to: now))
        XCTAssertEqual(DrawerTimelineBucket.classify(updatedAt: tomorrow, now: now, calendar: calendar), .today)
    }

    func testColdLaunchAdDefaultProviderEntersHomeImmediately() {
        let gate = ColdLaunchAdGate()
        let coordinator = ColdLaunchAdCoordinator(
            provider: NoopColdLaunchAdProvider(),
            gate: gate,
            isColdLaunchEligible: true,
            startsCountdownTimer: false
        )

        XCTAssertFalse(coordinator.isPresenting)
        XCTAssertNil(coordinator.activeAd)
        XCTAssertEqual(coordinator.remainingSeconds, 0)
    }

    func testColdLaunchAdPresentsOnlyOncePerProcessAndAutoDismissesOnCountdown() {
        final class StubProvider: ColdLaunchAdProviding {
            var ad: ColdLaunchAd?
            var presented: [String] = []
            var tapped: [String] = []
            var dismissed: [(String, ColdLaunchAdDismissReason)] = []
            var prefetchCount = 0

            func readyColdLaunchAd() -> ColdLaunchAd? { ad }
            func prefetchNextColdLaunchAd() { prefetchCount += 1 }
            func didPresentColdLaunchAd(_ ad: ColdLaunchAd) { presented.append(ad.id) }
            func didTapColdLaunchAd(_ ad: ColdLaunchAd) { tapped.append(ad.id) }
            func didDismissColdLaunchAd(_ ad: ColdLaunchAd, reason: ColdLaunchAdDismissReason) {
                dismissed.append((ad.id, reason))
            }
        }

        let provider = StubProvider()
        provider.ad = ColdLaunchAd(
            id: "launch-001",
            creative: .imageData(Data([0x01, 0x02])),
            displayDuration: 3
        )
        let gate = ColdLaunchAdGate()

        let first = ColdLaunchAdCoordinator(
            provider: provider,
            gate: gate,
            isColdLaunchEligible: true,
            startsCountdownTimer: false
        )
        XCTAssertTrue(first.isPresenting)
        XCTAssertEqual(first.activeAd?.id, "launch-001")
        XCTAssertEqual(first.remainingSeconds, 3)

        // A second mount in the same process (e.g. warm resume or view recreation) must not re-show.
        let second = ColdLaunchAdCoordinator(
            provider: provider,
            gate: gate,
            isColdLaunchEligible: true,
            startsCountdownTimer: false
        )
        XCTAssertFalse(second.isPresenting)
        XCTAssertNil(second.activeAd)

        first.markPresentedIfNeeded()
        first.markPresentedIfNeeded()
        XCTAssertEqual(provider.presented, ["launch-001"])

        first.tick()
        XCTAssertEqual(first.remainingSeconds, 2)
        XCTAssertTrue(first.isPresenting)

        first.tick()
        XCTAssertEqual(first.remainingSeconds, 1)
        XCTAssertTrue(first.isPresenting)

        first.tick()
        XCTAssertFalse(first.isPresenting)
        XCTAssertNil(first.activeAd)
        XCTAssertEqual(first.remainingSeconds, 0)
        XCTAssertEqual(provider.dismissed.count, 1)
        XCTAssertEqual(provider.dismissed.first?.0, "launch-001")
        XCTAssertEqual(provider.dismissed.first?.1, .completed)
        XCTAssertEqual(provider.prefetchCount, 1)

        // Duplicate dismiss / prefetch calls remain idempotent.
        first.dismiss(reason: .skipped)
        first.prefetchNextIfNeeded()
        XCTAssertEqual(provider.dismissed.count, 1)
        XCTAssertEqual(provider.prefetchCount, 1)
    }

    func testColdLaunchAdSkipsUnconsentedLaunchAndRejectsUnreadableCreative() {
        final class StubProvider: ColdLaunchAdProviding {
            var readyCallCount = 0
            var prefetchCount = 0
            var dismissedReasons: [ColdLaunchAdDismissReason] = []
            var ad: ColdLaunchAd?

            func readyColdLaunchAd() -> ColdLaunchAd? {
                readyCallCount += 1
                return ad
            }
            func prefetchNextColdLaunchAd() { prefetchCount += 1 }
            func didDismissColdLaunchAd(_ ad: ColdLaunchAd, reason: ColdLaunchAdDismissReason) {
                dismissedReasons.append(reason)
            }
        }

        // First-install launch without prior consent must not show an ad, yet still warms next launch.
        let unconsentedProvider = StubProvider()
        unconsentedProvider.ad = ColdLaunchAd(id: "first-run", creative: .imageData(Data([1])))
        let firstRunGate = ColdLaunchAdGate()
        let unconsented = ColdLaunchAdCoordinator(
            provider: unconsentedProvider,
            gate: firstRunGate,
            isColdLaunchEligible: false,
            startsCountdownTimer: false
        )
        XCTAssertFalse(unconsented.isPresenting)
        XCTAssertEqual(unconsentedProvider.readyCallCount, 0)
        // Cold launch gate was consumed so later view rebuilds in this process stay cold-launch-free.
        XCTAssertFalse(firstRunGate.claimColdLaunchSlot())
        unconsented.prefetchNextIfNeeded()
        XCTAssertEqual(unconsentedProvider.prefetchCount, 1)

        // Unreadable cached creative fails open before frame 0 and reports renderFailed.
        let brokenProvider = StubProvider()
        brokenProvider.ad = ColdLaunchAd(id: "corrupt", creative: .imageData(Data()))
        let broken = ColdLaunchAdCoordinator(
            provider: brokenProvider,
            gate: ColdLaunchAdGate(),
            isColdLaunchEligible: true,
            validateCreative: { _ in false },
            startsCountdownTimer: false
        )
        XCTAssertFalse(broken.isPresenting)
        XCTAssertEqual(brokenProvider.dismissedReasons, [.renderFailed])
    }

    func testColdLaunchAdSkipTapAndRegistryPolicies() {
        final class StubProvider: ColdLaunchAdProviding {
            var ad: ColdLaunchAd?
            var tapped: [String] = []
            var dismissed: [ColdLaunchAdDismissReason] = []

            func readyColdLaunchAd() -> ColdLaunchAd? { ad }
            func didTapColdLaunchAd(_ ad: ColdLaunchAd) { tapped.append(ad.id) }
            func didDismissColdLaunchAd(_ ad: ColdLaunchAd, reason: ColdLaunchAdDismissReason) {
                dismissed.append(reason)
            }
        }

        // Non-skippable ad ignores skip() until tapped or completed.
        let lockedProvider = StubProvider()
        let targetURL = URL(string: "https://example.com/promo")!
        lockedProvider.ad = ColdLaunchAd(
            id: "clickable",
            creative: .imageData(Data([1])),
            displayDuration: 20, // clamped to 10
            tapAction: .openURL(targetURL),
            allowsSkip: false
        )
        let clickable = ColdLaunchAdCoordinator(
            provider: lockedProvider,
            gate: ColdLaunchAdGate(),
            isColdLaunchEligible: true,
            startsCountdownTimer: false
        )
        XCTAssertEqual(clickable.remainingSeconds, 10)
        clickable.skip()
        XCTAssertTrue(clickable.isPresenting)
        XCTAssertEqual(clickable.handleTap(), targetURL)
        XCTAssertFalse(clickable.isPresenting)
        XCTAssertEqual(lockedProvider.tapped, ["clickable"])
        XCTAssertEqual(lockedProvider.dismissed, [.clicked])

        // Non-clickable skippable ad ignores handleTap() and dismisses via skip().
        let posterProvider = StubProvider()
        posterProvider.ad = ColdLaunchAd(
            id: "poster",
            creative: .imageData(Data([1])),
            displayDuration: 0.2, // clamped to 1
            tapAction: nil,
            allowsSkip: true
        )
        let poster = ColdLaunchAdCoordinator(
            provider: posterProvider,
            gate: ColdLaunchAdGate(),
            isColdLaunchEligible: true,
            startsCountdownTimer: false
        )
        XCTAssertEqual(poster.remainingSeconds, 1)
        XCTAssertNil(poster.handleTap())
        XCTAssertTrue(poster.isPresenting)
        poster.skip()
        XCTAssertFalse(poster.isPresenting)
        XCTAssertEqual(posterProvider.dismissed, [.skipped])

        // Registry supports registering a custom provider and resetting back to no-op.
        let registry = ColdLaunchAdRegistry()
        XCTAssertNil(registry.provider.readyColdLaunchAd())
        registry.register(posterProvider)
        XCTAssertEqual(registry.provider.readyColdLaunchAd()?.id, "poster")
        registry.reset()
        XCTAssertNil(registry.provider.readyColdLaunchAd())
    }

    func testAgentSheetSettingsNavigationStateTracksPushDetailBackAndRapidReentry() {
        struct StubContext: Identifiable, Equatable {
            let id: String
        }

        var state = AgentSheetSettingsNavigationState<StubContext>()
        XCTAssertNil(state.activeContext)
        XCTAssertFalse(state.isPresented)
        XCTAssertFalse(state.locksSheetPresentation)
        XCTAssertFalse(state.allowsRootEdgeSwipeBack)

        let alpha = StubContext(id: "dev-1/alpha")
        let beta = StubContext(id: "dev-1/beta")

        // Pushing Agent Settings inside the management sheet locks sheet chrome and enables root swipe-back.
        state.present(alpha)
        XCTAssertEqual(state.activeContext, alpha)
        XCTAssertTrue(state.isPresented)
        XCTAssertTrue(state.locksSheetPresentation)
        XCTAssertTrue(state.allowsRootEdgeSwipeBack)

        // Entering a detail section hands edge-swipe back to the inner detail push.
        state.setDetailPresented(true)
        XCTAssertTrue(state.isDetailPresented)
        XCTAssertFalse(state.allowsRootEdgeSwipeBack)

        state.setDetailPresented(false)
        XCTAssertFalse(state.isDetailPresented)
        XCTAssertTrue(state.allowsRootEdgeSwipeBack)

        // Tapping back starts dismissal while keeping sheet chrome stable until completion.
        state.dismiss()
        XCTAssertFalse(state.isPresented)
        XCTAssertEqual(state.activeContext, alpha)
        XCTAssertTrue(state.locksSheetPresentation)
        XCTAssertFalse(state.allowsRootEdgeSwipeBack)

        // Late detail updates while dismissing are ignored.
        state.setDetailPresented(true)
        XCTAssertFalse(state.isDetailPresented)

        // Completing dismissal returns cleanly to the agent management sheet.
        state.finishDismissal()
        XCTAssertNil(state.activeContext)
        XCTAssertFalse(state.locksSheetPresentation)

        // Re-opening another agent mid-dismissal is not cleared by a stale finishDismissal callback.
        state.present(alpha)
        state.setDetailPresented(true)
        state.dismiss()
        state.present(beta)
        XCTAssertEqual(state.activeContext, beta)
        XCTAssertTrue(state.isPresented)
        XCTAssertFalse(state.isDetailPresented)
        state.finishDismissal()
        XCTAssertEqual(state.activeContext, beta)
        XCTAssertTrue(state.isPresented)

        state.reset()
        XCTAssertNil(state.activeContext)
        XCTAssertFalse(state.isPresented)
        XCTAssertFalse(state.locksSheetPresentation)
    }

    func testHomeRemoteAgentPickerSearchBarThreshold() {
        XCTAssertEqual(AgentPickerSearchPolicy.minimumAgentCount, 5)
        XCTAssertFalse(AgentPickerSearchPolicy.showsSearch(totalCount: 0))
        XCTAssertFalse(AgentPickerSearchPolicy.showsSearch(totalCount: 1))
        XCTAssertFalse(AgentPickerSearchPolicy.showsSearch(totalCount: 4))
        XCTAssertTrue(AgentPickerSearchPolicy.showsSearch(totalCount: 5))
        XCTAssertTrue(AgentPickerSearchPolicy.showsSearch(totalCount: 7))
    }

    private func makeTestDevice(
        id: String,
        name: String = "MacBook-Pro.local",
        status: String = "online",
        remoteEnabled: Bool = true,
        blockReason: String? = nil,
        capabilities: [String] = ["session.read", "session.create", "session.continue"],
        permissions: [String] = ["sessions:read", "sessions:control"]
    ) -> RemoteDesktopDevice {
        RemoteDesktopDevice(
            deviceId: id,
            name: name,
            hostName: name,
            instanceLabel: "default",
            platform: "darwin",
            appVersion: "1.0.0",
            metadataVersion: "1",
            protocolVersion: 1,
            connectionStatus: status,
            connectionBlockReason: blockReason,
            lastSeenAt: nil,
            remoteEnabled: remoteEnabled,
            syncStatus: "synced",
            capabilities: capabilities,
            grant: RemoteDeviceGrant(grantId: "g-\(id)", status: "active", permissions: permissions)
        )
    }

    private func makeTestDesktopSession(id: String, deviceId: String, updatedAt: String) -> RemoteSessionSummary {
        RemoteSessionSummary(
            sessionId: id,
            deviceId: deviceId,
            deviceName: "Mac-\(deviceId)",
            deviceHostName: "Mac-\(deviceId).local",
            deviceInstanceLabel: "default",
            devicePlatform: "darwin",
            deviceAppVersion: "1.0.0",
            deviceMetadataVersion: "1",
            title: "Session \(id)",
            origin: "desktop",
            workspaceId: nil,
            preview: "",
            createdAt: updatedAt,
            updatedAt: updatedAt,
            localStatus: "completed",
            controlVersion: "1",
            inputVersion: nil,
            inputModel: nil,
            latestSeq: "1",
            syncStatus: "synced",
            syncedAt: updatedAt,
            run: nil,
            summaryTruncated: false,
            agent: nil,
            deletionGuard: nil
        )
    }

    private func makeTestCloudTask(id: String, updatedAt: String?) -> CloudTaskSummary {
        let updatedAtJSON = updatedAt.map { "\"\($0)\"" } ?? "null"
        let json = """
        {
          "id": "\(id)",
          "title": "Cloud \(id)",
          "version": "1",
          "canContinue": true,
          "recoveryState": "ready",
          "updatedAt": \(updatedAtJSON)
        }
        """
        return try! JSONDecoder().decode(CloudTaskSummary.self, from: Data(json.utf8))
    }

    func testDrawerDeviceNameFormatterStripsLocalSuffix() {
        XCTAssertEqual(DrawerDeviceNameFormatter.compactDisplayName("wangningdeMacBook-Pro-3.local"), "wangningdeMacBook-Pro-3")
        XCTAssertEqual(DrawerDeviceNameFormatter.compactDisplayName("Studio.LOCAL "), "Studio")
        XCTAssertEqual(DrawerDeviceNameFormatter.compactDisplayName(".local"), ".local")
        XCTAssertEqual(DrawerDeviceNameFormatter.compactDisplayName("Work Mac"), "Work Mac")
    }

    func testDrawerComputerNavStatusAggregatesDevices() {
        XCTAssertEqual(DrawerComputerNavStatus.resolve(devices: []), .unconnected)
        XCTAssertEqual(DrawerComputerNavStatus.resolve(devices: [makeTestDevice(id: "d1", status: "online")]), .singleOnline)
        XCTAssertEqual(DrawerComputerNavStatus.resolve(devices: [makeTestDevice(id: "d1", status: "offline")]), .singleOffline)
        XCTAssertEqual(DrawerComputerNavStatus.resolve(devices: [makeTestDevice(id: "d1", status: "online", remoteEnabled: false)]), .singleDisabled)
        XCTAssertEqual(
            DrawerComputerNavStatus.resolve(devices: [makeTestDevice(id: "d1", status: "online", capabilities: ["session.read"])]),
            .singleSyncOnly
        )
        XCTAssertEqual(
            DrawerComputerNavStatus.resolve(devices: [
                makeTestDevice(id: "d1", status: "online"),
                makeTestDevice(id: "d2", status: "offline")
            ]),
            .multiOnline(onlineCount: 1, totalCount: 2)
        )
        XCTAssertEqual(
            DrawerComputerNavStatus.resolve(devices: [
                makeTestDevice(id: "d1", status: "offline"),
                makeTestDevice(id: "d2", status: "offline")
            ]),
            .multiOffline(totalCount: 2)
        )
    }

    func testDrawerTaskFilterPolicyAndAgentVisibility() {
        let d1 = makeTestDevice(id: "d1", status: "online")
        let d2 = makeTestDevice(id: "d2", status: "offline")

        // Filter bar visibility
        XCTAssertFalse(DrawerTaskFilterPolicy.showsFilterBar(hasCloud: true, readableDeviceCount: 0))
        XCTAssertFalse(DrawerTaskFilterPolicy.showsFilterBar(hasCloud: false, readableDeviceCount: 1))
        XCTAssertTrue(DrawerTaskFilterPolicy.showsFilterBar(hasCloud: true, readableDeviceCount: 1))
        XCTAssertTrue(DrawerTaskFilterPolicy.showsFilterBar(hasCloud: false, readableDeviceCount: 2))

        // Cloud hides Agent dock; All and Desktop show Agent dock
        XCTAssertFalse(DrawerTaskFilter.all.isFiltered)
        XCTAssertTrue(DrawerTaskFilter.cloud.isFiltered)
        XCTAssertTrue(DrawerTaskFilter.desktop("d1").isFiltered)
        XCTAssertTrue(DrawerTaskFilter.agent(deviceId: "d1", agentId: "translator").isFiltered)
        XCTAssertFalse(DrawerTaskFilter.cloud.showsAgentsSection)
        XCTAssertTrue(DrawerTaskFilter.all.showsAgentsSection)
        XCTAssertTrue(DrawerTaskFilter.desktop("d1").showsAgentsSection)
        XCTAssertTrue(DrawerTaskFilter.agent(deviceId: "d1", agentId: "translator").showsAgentsSection)

        // Agent device resolution respects explicit filter device, then preferred, then online fallback
        XCTAssertNil(DrawerTaskFilterPolicy.agentDevice(for: .cloud, preferredDeviceId: "d1", readableDevices: [d1, d2]))
        XCTAssertEqual(DrawerTaskFilterPolicy.agentDevice(for: .desktop("d2"), preferredDeviceId: "d1", readableDevices: [d1, d2])?.deviceId, "d2")
        XCTAssertEqual(DrawerTaskFilterPolicy.agentDevice(for: .all, preferredDeviceId: "d2", readableDevices: [d1, d2])?.deviceId, "d2")
        XCTAssertEqual(DrawerTaskFilterPolicy.agentDevice(for: .all, preferredDeviceId: "missing", readableDevices: [d2, d1])?.deviceId, "d1")

        // Resolution falls back to .all when filtered source disappears
        XCTAssertEqual(DrawerTaskFilterPolicy.resolved(.desktop("removed"), hasCloud: true, readableDevices: [d1]), .all)
        XCTAssertEqual(DrawerTaskFilterPolicy.resolved(.cloud, hasCloud: false, readableDevices: [d1]), .all)
        XCTAssertEqual(DrawerTaskFilterPolicy.resolved(.agent(deviceId: "removed", agentId: "main"), hasCloud: true, readableDevices: [d1]), .all)
    }

    func testDrawerUnifiedTimelineMergerAndPagination() {
        let t1 = Date(timeIntervalSince1970: 1_700_000_100)
        let t2 = Date(timeIntervalSince1970: 1_700_000_200)
        let t3 = Date(timeIntervalSince1970: 1_700_000_300)

        let cloudA = makeTestCloudTask(id: "c1", updatedAt: "2026-01-01T00:03:00Z")
        let desktopA = makeTestDesktopSession(id: "s1", deviceId: "d1", updatedAt: "2026-01-01T00:02:00Z")
        let cloudB = makeTestCloudTask(id: "c2", updatedAt: "2026-01-01T00:01:00Z")

        let merged = DrawerUnifiedTimelineMerger.merge(
            cloudTasks: [cloudB, cloudA, cloudA],
            desktopSessions: [desktopA, desktopA],
            cloudDate: { $0.id == "c1" ? t3 : t1 },
            desktopDate: { _ in t2 }
        )
        XCTAssertEqual(merged.map(\.id), ["cloud/c1", "desktop/s1", "cloud/c2"])

        // Pagination advances lagging watermark first, or both when within 24h
        let farCloudOldest = Date(timeIntervalSince1970: 1_700_200_000)
        let farDesktopOldest = Date(timeIntervalSince1970: 1_700_000_000)
        let advanceCloud = DrawerUnifiedPaginationPolicy.sourcesToLoadMore(
            cloudHasMore: true, cloudOldestDate: farCloudOldest,
            desktopHasMore: true, desktopOldestDate: farDesktopOldest
        )
        XCTAssertTrue(advanceCloud.loadCloud)
        XCTAssertFalse(advanceCloud.loadDesktop)

        let closeDecision = DrawerUnifiedPaginationPolicy.sourcesToLoadMore(
            cloudHasMore: true, cloudOldestDate: t2,
            desktopHasMore: true, desktopOldestDate: t1
        )
        XCTAssertTrue(closeDecision.loadCloud)
        XCTAssertTrue(closeDecision.loadDesktop)
    }

    func testUnifiedSearchMergerRespectsScopeAndOrder() {
        let t1 = Date(timeIntervalSince1970: 1_700_000_100)
        let t2 = Date(timeIntervalSince1970: 1_700_000_200)
        let cloudTask = makeTestCloudTask(id: "c1", updatedAt: nil)
        let desktopSession = makeTestDesktopSession(id: "s1", deviceId: "d1", updatedAt: "2026-01-01T00:00:00Z")

        let all = UnifiedSearchMerger.merge(
            cloudTasks: [cloudTask], desktopSessions: [desktopSession], scope: .all,
            cloudDate: { _ in t2 }, desktopDate: { _ in t1 }
        )
        XCTAssertEqual(all.map(\.id), ["cloud/c1", "desktop/s1"])

        let cloudOnly = UnifiedSearchMerger.merge(
            cloudTasks: [cloudTask], desktopSessions: [desktopSession], scope: .cloud,
            cloudDate: { _ in t2 }, desktopDate: { _ in t1 }
        )
        XCTAssertEqual(cloudOnly.map(\.id), ["cloud/c1"])

        let desktopOnly = UnifiedSearchMerger.merge(
            cloudTasks: [cloudTask], desktopSessions: [desktopSession], scope: .desktop,
            cloudDate: { _ in t2 }, desktopDate: { _ in t1 }
        )
        XCTAssertEqual(desktopOnly.map(\.id), ["desktop/s1"])
    }

    func testVisibleSessionsAcrossDevicesFiltersReadableAndDeduplicates() {
        let s1 = makeTestDesktopSession(id: "s1", deviceId: "d1", updatedAt: "2026-01-01T00:03:00Z")
        let s2 = makeTestDesktopSession(id: "s2", deviceId: "d2", updatedAt: "2026-01-01T00:02:00Z")
        let s3 = makeTestDesktopSession(id: "s3", deviceId: "d3", updatedAt: "2026-01-01T00:01:00Z")

        let visible = RemoteRecentSessionPolicy.visibleSessionsAcrossDevices(
            [s1, s1, s2, s3],
            readableDeviceIds: ["d1", "d2"],
            limit: 10
        )
        XCTAssertEqual(visible.map(\.sessionId), ["s1", "s2"])
    }

    func testDrawerRecentQueryDeviceIdDecouplesAgentAndNormalizesSingleDevice() {
        let d1 = makeTestDevice(id: "d1", status: "online")
        let d2 = makeTestDevice(id: "d2", status: "online")

        // Single readable computer always normalizes to .allReadable (nil) across all filters.
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .all, readableDevices: [d1]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .desktop("d1"), readableDevices: [d1]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .allDesktops, readableDevices: [d1]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .agent(deviceId: "d1", agentId: "main"), readableDevices: [d1]))

        // Multiple readable computers only narrow scope for an explicit readable .desktop funnel filter,
        // never for .agent or .all/.allDesktops.
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .all, readableDevices: [d1, d2]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .allDesktops, readableDevices: [d1, d2]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .cloud, readableDevices: [d1, d2]))
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .agent(deviceId: "d1", agentId: "main"), readableDevices: [d1, d2]))
        XCTAssertEqual(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .desktop("d2"), readableDevices: [d1, d2]), "d2")
        XCTAssertNil(DrawerTaskFilterPolicy.recentQueryDeviceId(for: .desktop("removed"), readableDevices: [d1, d2]))
    }

}
