import XCTest
import SQLite3

final class RemoteStoreTests: XCTestCase {
    private var directoryURL: URL!

    override func setUp() {
        super.setUp()
        directoryURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("lobsterai-remote-store-tests-\(UUID().uuidString)", isDirectory: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: directoryURL)
        super.tearDown()
    }

    func testCreatesVersionElevenSchemaWithLocalReadState() {
        let inspected = expectation(description: "schema inspected")
        let store = makeStore()
        let expected: Set<String> = [
            "remote_owners", "remote_devices", "remote_grants", "remote_sessions",
            "remote_messages", "remote_tools", "remote_approvals",
            "remote_session_waterlines", "remote_pending_commands", "remote_drafts",
            "remote_tombstones", "remote_session_cursors", "remote_agent_catalogs",
            "remote_agent_selections", "remote_projection_state", "remote_input_recoveries",
            "remote_questions", "remote_session_deletions",
            "remote_mobile_connection_operations", "remote_device_connection_operations",
            "remote_read_baselines", "remote_read_entries"
        ]

        store.inspectSchema { result in
            guard case .success(let (version, tables)) = result else {
                XCTFail("Expected schema")
                inspected.fulfill()
                return
            }
            XCTAssertEqual(version, 11)
            XCTAssertEqual(tables, expected)
            inspected.fulfill()
        }

        wait(for: [inspected], timeout: 1)
    }

    func testSnapshotReplacementIsAtomicAndOwnerIsolated() {
        let firstScope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone-1")
        let secondScope = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone-1")
        let thirdScope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone-2")
        let stored = expectation(description: "snapshots stored")
        let inspected = expectation(description: "counts inspected")
        let store = makeStore()

        store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ["a", "b"]), scope: firstScope) { first in
            Self.assertSuccess(first)
            store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ["c"]), scope: secondScope) { second in
                Self.assertSuccess(second)
                store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ["d"]), scope: thirdScope) { third in
                    Self.assertSuccess(third)
                    stored.fulfill()
                }
            }
        }

        wait(for: [stored], timeout: 1)
        store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ["b"]), scope: firstScope) { replacement in
            Self.assertSuccess(replacement)
            store.inspectDeviceCount(scope: firstScope) { firstCount in
                XCTAssertEqual(try? firstCount.get(), 1)
                store.inspectDeviceCount(scope: secondScope) { secondCount in
                    XCTAssertEqual(try? secondCount.get(), 1)
                    store.inspectDeviceCount(scope: thirdScope) { thirdCount in
                        XCTAssertEqual(try? thirdCount.get(), 1)
                        inspected.fulfill()
                    }
                }
            }
        }

        wait(for: [inspected], timeout: 1)
    }

    func testNamespaceCompositionDoesNotCollide() {
        let first = RemoteOwnerScope(userId: "ab", scopeKey: "c", mobileDeviceId: "d")
        let second = RemoteOwnerScope(userId: "a", scopeKey: "bc", mobileDeviceId: "d")
        XCTAssertNotEqual(first.namespaceKey, second.namespaceKey)
    }

    func testNamespaceIsolatesSyncTargets() {
        let first = RemoteOwnerScope(
            userId: "user", scopeKey: "personal", mobileDeviceId: "phone",
            syncTarget: .init(version: 1, dataSpaceId: "space", dataGeneration: "1")
        )
        let nextGeneration = RemoteOwnerScope(
            userId: "user", scopeKey: "personal", mobileDeviceId: "phone",
            syncTarget: .init(version: 1, dataSpaceId: "space", dataGeneration: "2")
        )
        let otherSpace = RemoteOwnerScope(
            userId: "user", scopeKey: "personal", mobileDeviceId: "phone",
            syncTarget: .init(version: 1, dataSpaceId: "other", dataGeneration: "1")
        )
        XCTAssertNotEqual(first.namespaceKey, nextGeneration.namespaceKey)
        XCTAssertNotEqual(first.namespaceKey, otherSpace.namespaceKey)
    }

    func testAgentCatalogCacheIsScopedAndCanBeRevoked() {
        let owner = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone")
        let store = makeStore()
        let catalog = RemoteAgentCatalog(
            deviceId: "desktop", catalogVersion: "2", defaultAgentId: "main",
            syncStatus: "ready", syncedAt: "2026-09-14T00:00:00Z",
            items: [RemoteAgentCatalogItem(
                agentId: "main", name: "主 Agent", icon: nil, kind: "default", version: "1",
                enabled: true, defaultWorkspaceId: "workspace", workspaceAvailable: true,
                unavailableReason: nil, defaultModelLabel: nil, defaultInput: nil
            )]
        )
        store.saveAgentCatalog(catalog, scope: owner)
        store.saveSelectedAgentId("main", deviceId: "desktop", scope: owner)
        let checked = expectation(description: "catalog cache isolation")
        store.loadAgentCatalog(deviceId: "desktop", scope: owner) { result in
            XCTAssertEqual(try? result.get(), catalog)
            store.loadSelectedAgentId(deviceId: "desktop", scope: owner) { selected in
                XCTAssertEqual(try? selected.get(), "main")
            }
            store.loadAgentCatalog(deviceId: "desktop", scope: other) { otherResult in
                XCTAssertNil(try? otherResult.get())
                store.deleteAgentCatalog(deviceId: "desktop", scope: owner)
                store.loadAgentCatalog(deviceId: "desktop", scope: owner) { deleted in
                    XCTAssertNil(try? deleted.get())
                    store.loadSelectedAgentId(deviceId: "desktop", scope: owner) { selected in
                        XCTAssertNil(try? selected.get())
                        checked.fulfill()
                    }
                }
            }
        }
        wait(for: [checked], timeout: 3)
    }

    func testFailedSnapshotReplacementRollsBackPreviousSnapshot() {
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let store = makeStore()
        XCTAssertTrue(storeSnapshot(["existing"], scope: scope, store: store))

        XCTAssertFalse(storeSnapshot(["duplicate", "duplicate"], scope: scope, store: store))
        XCTAssertEqual(deviceCount(scope: scope, store: store), 1)
    }

    func testClearingRestrictedCacheRemovesOnlyCurrentNamespace() {
        let revoked = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone-1")
        let retained = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone-2")
        let store = makeStore()
        XCTAssertTrue(storeSnapshot(["revoked"], scope: revoked, store: store))
        XCTAssertTrue(storeSnapshot(["retained"], scope: retained, store: store))

        store.clearRemoteData(scope: revoked)
        XCTAssertEqual(deviceCount(scope: revoked, store: store), 0)
        XCTAssertEqual(deviceCount(scope: retained, store: store), 1)
    }

    func testVersionTenDatabaseCanBeReopened() {
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var firstStore: RemoteStore? = RemoteStore(databaseURL: url)
        XCTAssertEqual(schemaVersion(store: firstStore!), 11)
        firstStore = nil

        XCTAssertEqual(schemaVersion(store: RemoteStore(databaseURL: url)), 11)
    }

    func testVersionNineDatabaseAddsDesktopConnectionOperationRecovery() throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(
            database,
            "CREATE TABLE remote_owners(namespace TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope_key TEXT NOT NULL, mobile_device_id TEXT NOT NULL, updated_at REAL NOT NULL)",
            nil, nil, nil
        ), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "PRAGMA user_version = 9", nil, nil, nil), SQLITE_OK)
        sqlite3_close(database)

        let inspected = expectation(description: "version nine migrated")
        let store = RemoteStore(databaseURL: url)
        store.inspectSchema { result in
            guard case .success(let (version, tables)) = result else {
                XCTFail("Expected version nine migration")
                inspected.fulfill()
                return
            }
            XCTAssertEqual(version, 11)
            XCTAssertTrue(tables.contains("remote_device_connection_operations"))
            inspected.fulfill()
        }
        wait(for: [inspected], timeout: 1)
    }

    func testVersionSixDatabaseMigratesWithoutLosingSessionCursor() throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_sessions(namespace TEXT NOT NULL, session_id TEXT NOT NULL, PRIMARY KEY(namespace, session_id))", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_session_cursors(namespace TEXT NOT NULL, session_id TEXT NOT NULL, messages_before_cursor TEXT, tools_next_cursor TEXT, approvals_next_cursor TEXT, PRIMARY KEY(namespace, session_id))", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "INSERT INTO remote_sessions VALUES('owner', 'session')", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "INSERT INTO remote_session_cursors VALUES('owner', 'session', 'before', 'tools', 'approvals')", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "PRAGMA user_version = 6", nil, nil, nil), SQLITE_OK)
        sqlite3_close(database)

        let store = RemoteStore(databaseURL: url)
        XCTAssertEqual(schemaVersion(store: store), 11)

        var inspection: OpaquePointer?
        XCTAssertEqual(sqlite3_open_v2(url.path, &inspection, SQLITE_OPEN_READONLY, nil), SQLITE_OK)
        defer { sqlite3_close(inspection) }
        var statement: OpaquePointer?
        XCTAssertEqual(sqlite3_prepare_v2(
            inspection,
            "SELECT messages_before_cursor, tools_next_cursor, approvals_next_cursor, questions_next_cursor FROM remote_session_cursors WHERE namespace='owner' AND session_id='session'",
            -1, &statement, nil
        ), SQLITE_OK)
        defer { sqlite3_finalize(statement) }
        XCTAssertEqual(sqlite3_step(statement), SQLITE_ROW)
        XCTAssertEqual(String(cString: sqlite3_column_text(statement, 0)), "before")
        XCTAssertEqual(String(cString: sqlite3_column_text(statement, 1)), "tools")
        XCTAssertEqual(String(cString: sqlite3_column_text(statement, 2)), "approvals")
        XCTAssertEqual(sqlite3_column_type(statement, 3), SQLITE_NULL)
    }

    func testVersionOneDatabaseMigratesWithoutRecreation() throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        let create = "CREATE TABLE remote_sessions(namespace TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, control_version TEXT, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, session_id))"
        XCTAssertEqual(sqlite3_exec(database, create, nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "PRAGMA user_version = 1", nil, nil, nil), SQLITE_OK)
        sqlite3_close(database)

        let inspected = expectation(description: "version one migrated")
        let store = RemoteStore(databaseURL: url)
        store.inspectSchema { result in
            guard case .success(let (version, tables)) = result else {
                XCTFail("Expected migration success")
                inspected.fulfill()
                return
            }
            XCTAssertEqual(version, 11)
            XCTAssertTrue(tables.contains("remote_session_cursors"))
            inspected.fulfill()
        }
        wait(for: [inspected], timeout: 1)
    }

    func testVersionTwoDatabaseMigratesPendingCommandWithoutLosingRequest() throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let request = RemoteCommandRequest.sendMessage(
            commandId: UUID(uuidString: "33333333-3333-4333-8333-333333333333")!,
            deviceId: "desktop", sessionId: "session", controlVersion: "9",
            text: "迁移后继续查询", expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        let bodyHex = body.map { String(format: "%02x", $0) }.joined()
        let bodyHash = RemoteCommandCodec.hash(body)
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_owners(namespace TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope_key TEXT NOT NULL, mobile_device_id TEXT NOT NULL, updated_at REAL NOT NULL)", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_sessions(namespace TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, control_version TEXT, payload BLOB NOT NULL, updated_at REAL NOT NULL, catalog_rank INTEGER, PRIMARY KEY(namespace, session_id))", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_session_cursors(namespace TEXT NOT NULL, session_id TEXT NOT NULL, messages_before_cursor TEXT, tools_next_cursor TEXT, approvals_next_cursor TEXT, PRIMARY KEY(namespace, session_id))", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "CREATE TABLE remote_pending_commands(namespace TEXT NOT NULL, command_id TEXT NOT NULL, device_id TEXT NOT NULL, session_id TEXT, request_body BLOB NOT NULL, body_hash TEXT NOT NULL, expires_at REAL NOT NULL, status TEXT NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, command_id))", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "INSERT INTO remote_owners VALUES('\(scope.namespaceKey)', 'user', 'personal', 'phone', 1)", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "INSERT INTO remote_pending_commands VALUES('\(scope.namespaceKey)', '\(request.commandId)', 'desktop', 'session', X'\(bodyHex)', '\(bodyHash)', 1, 'accepted', 1)", nil, nil, nil), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "PRAGMA user_version = 2", nil, nil, nil), SQLITE_OK)
        sqlite3_close(database)

        let store = RemoteStore(databaseURL: url)
        XCTAssertEqual(schemaVersion(store: store), 11)
        let loaded = expectation(description: "version two command restored")
        store.loadCommand(commandId: request.commandId, scope: scope) { result in
            guard case .success(let command?) = result else {
                XCTFail("Expected migrated command")
                loaded.fulfill()
                return
            }
            XCTAssertEqual(command.requestBody, body)
            XCTAssertEqual(command.request, request)
            XCTAssertEqual(command.status, .reconciling)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 1)
    }

    func testProjectionChangeClearsProjectedContentButKeepsDeviceAndDraft() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try RemoteSessionModelsTests.snapshot()
        let prepared = expectation(description: "projection one prepared")
        let switched = expectation(description: "projection switched")

        store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ["desktop"]), scope: scope) { result in
            Self.assertSuccess(result)
            store.saveDraft(
                RemoteDraft(deviceId: "desktop", sessionKey: "new", text: "保留草稿", updatedAt: Date()),
                scope: scope
            ) { draftResult in
                Self.assertSuccess(draftResult)
                store.replaceSessionSnapshot(snapshot, scope: scope) { snapshotResult in
                    XCTAssertNotNil(try? snapshotResult.get())
                    store.prepareProjection(.v1, scope: scope) { projectionResult in
                        XCTAssertEqual(try? projectionResult.get(), false)
                        store.loadSessionCache(sessionId: snapshot.session.sessionId, scope: scope) { cacheResult in
                            XCTAssertNotNil(try? cacheResult.get())
                            prepared.fulfill()
                        }
                    }
                }
            }
        }
        wait(for: [prepared], timeout: 2)

        store.prepareProjection(.v2, scope: scope) { projectionResult in
            XCTAssertEqual(try? projectionResult.get(), true)
            store.loadSessionCache(sessionId: snapshot.session.sessionId, scope: scope) { cacheResult in
                XCTAssertNil(try? cacheResult.get())
                store.loadDraft(deviceId: "desktop", sessionKey: "new", scope: scope) { draftResult in
                    XCTAssertEqual(try? draftResult.get()?.text, "保留草稿")
                    store.inspectDeviceCount(scope: scope) { countResult in
                        XCTAssertEqual(try? countResult.get(), 1)
                        switched.fulfill()
                    }
                }
            }
        }
        wait(for: [switched], timeout: 2)
    }

    func testFutureSchemaIsRejectedWithoutModification() throws {
        try FileManager.default.createDirectory(at: directoryURL, withIntermediateDirectories: true)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(database, "PRAGMA user_version = 12", nil, nil, nil), SQLITE_OK)
        sqlite3_close(database)

        let inspected = expectation(description: "future schema rejected")
        let store = RemoteStore(databaseURL: url)
        store.inspectSchema { result in
            guard case .failure(.incompatibleSchema(let version)) = result else {
                XCTFail("Expected incompatible schema")
                inspected.fulfill()
                return
            }
            XCTAssertEqual(version, 12)
            inspected.fulfill()
        }
        wait(for: [inspected], timeout: 1)
    }

    func testSessionSnapshotAndWaterlineAreRestoredTogether() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try RemoteSessionModelsTests.snapshot()
        let stored = expectation(description: "session snapshot stored")
        let loaded = expectation(description: "session cache loaded")

        store.replaceSessionSnapshot(snapshot, scope: scope) { result in
            XCTAssertEqual(try? result.get().lastAppliedSeq, "10")
            stored.fulfill()
        }
        wait(for: [stored], timeout: 1)

        store.loadSessionCache(sessionId: "s1", scope: scope) { result in
            guard case .success(let cache?) = result else {
                XCTFail("Expected persisted session cache")
                loaded.fulfill()
                return
            }
            XCTAssertEqual(cache.session.title, "Test")
            XCTAssertEqual(cache.lastAppliedSeq, "10")
            XCTAssertEqual(cache.cacheGeneration, 1)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 1)
    }

    func testRoutineSnapshotRefreshKeepsLoadedHistoryAndExhaustedCursor() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let initial = try historySnapshot(ids: ["50", "51"], cursor: "recent-page")
        let saved = expectation(description: "initial snapshot")
        var history: RemoteSessionCache!
        store.replaceSessionSnapshot(initial, scope: scope) { result in
            history = try? result.get()
            saved.fulfill()
        }
        wait(for: [saved], timeout: 2)
        history.messages = RemoteSessionMerge.messages(history.messages, incoming: [historyItem("1"), historyItem("49")])
        history.messagesBeforeCursor = nil
        history.messageTombstones = ["deleted": "5"]
        let paged = expectation(description: "history saved")
        store.persistSessionCache(history, scope: scope) { result in
            if case .failure(let error) = result { XCTFail("\(error)") }
            paged.fulfill()
        }
        wait(for: [paged], timeout: 2)

        // 51 is absent from the authoritative recent window; earlier history
        // is outside that window and must survive both publishing and reload.
        let refreshed = try historySnapshot(ids: ["50", "52"], cursor: "new-recent-page")
        let refreshedSaved = expectation(description: "refresh saved")
        store.replaceSessionSnapshot(refreshed, scope: scope, preservingHistoryFrom: history) { result in
            guard let cache = try? result.get() else { XCTFail("Expected refresh"); refreshedSaved.fulfill(); return }
            XCTAssertEqual(cache.messages.map(\.id), ["1", "49", "50", "52"])
            XCTAssertNil(cache.messagesBeforeCursor)
            XCTAssertEqual(cache.messageTombstones["deleted"], "5")
            refreshedSaved.fulfill()
        }
        wait(for: [refreshedSaved], timeout: 2)
        let loaded = expectation(description: "reload history")
        store.loadSessionCache(sessionId: "s1", scope: scope) { result in
            let cache = try? result.get()
            XCTAssertEqual(cache?.messages.map(\.id), ["1", "49", "50", "52"])
            XCTAssertNil(cache?.messagesBeforeCursor)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 2)

        let reset = expectation(description: "explicit reset")
        store.replaceSessionSnapshot(refreshed, scope: scope) { result in
            let cache = try? result.get()
            XCTAssertEqual(cache?.messages.map(\.id), ["50", "52"])
            XCTAssertEqual(cache?.messagesBeforeCursor, "new-recent-page")
            reset.fulfill()
        }
        wait(for: [reset], timeout: 2)
    }

    func testNewlyConfirmedHistoryCanReopenAnOverlappingWindowAndPreserveTiedAnchors() throws {
        let original = try RemoteSessionModelsTests.snapshot().session
        var body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(original)) as? [String: Any])
        body["historyCoverage"] = [
            "state": "verified", "readSeq": original.latestSeq, "inventoryComplete": true,
            "manifestVersion": String(repeating: "a", count: 64), "verifiedThrough": "4",
            "messages": "4", "confirmedMessages": "4", "tools": "0", "confirmedTools": "0",
            "desktopOnlyCount": "0", "gapCount": "0"
        ] as [String: Any]
        let session = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: body))
        let tied: RemoteMessageItem = .reference(RemoteMessageReference(type: "reference", messageId: "1",
            ordinal: "1", displayOrdinal: "50", revision: "1", preview: "older"))
        let previous = RemoteSessionCache(
            session: original, messages: [tied, historyItem("50"), historyItem("52")], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: original.latestSeq, cacheGeneration: 1
        )
        var current = previous
        current.session = session
        current.messages = [historyItem("50"), historyItem("52")]
        current.messagesBeforeCursor = "fresh-anchor"
        current.retainEarlierHistory(from: previous)
        XCTAssertEqual(current.messagesBeforeCursor, "fresh-anchor")
        XCTAssertEqual(current.messages.map(\.id), ["1", "50", "52"])
        let earlier = [historyItem("2"), tied, historyItem("50")]
        current.messages = RemoteSessionMerge.messages(current.messages, incoming: earlier)
        current.messages = RemoteSessionMerge.messages(current.messages, incoming: earlier)
        XCTAssertEqual(current.messages.map(\.id), ["2", "1", "50", "52"])
        XCTAssertFalse(try XCTUnwrap(session.historyCoverage).requiresEarlierRead(appliedSeq: original.latestSeq, loaded: current.messages.count))
    }

    func testLegacyHistoryPositionRequiresCommittedRowsAndMatchingSnapshotAfterRestart() throws {
        let suite = "history-recheck." + UUID().uuidString
        let prefs = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { prefs.removePersistentDomain(forName: suite) }
        let owner = RemoteOwnerScope(userId: "history", scopeKey: "personal", mobileDeviceId: "phone")
        let grant = RemoteDeviceGrant(grantId: "grant", status: "active", permissions: ["sessions:read"])
        let head = try historySnapshot(ids: ["4", "5"], cursor: "opaque-first")
        let changedHead = try historySnapshot(ids: ["4", "6"], cursor: "opaque-first")
        let check = try XCTUnwrap(RemoteHistoryRecheck(scope: owner, grant: grant, snapshot: head, projection: .v4))
        let store = makeStore()
        let complete = expectation(description: "commit and reload legacy cursor")
        store.replaceSessionSnapshot(head, scope: owner) { result in
            guard case .success(var cache) = result else { XCTFail(); complete.fulfill(); return }
            cache.messages.insert(self.historyItem("3"), at: 0)
            cache.messagesBeforeCursor = "opaque-next"
            XCTAssertFalse(check.canResume(cache, defaults: prefs))
            store.persistSessionCache(cache, scope: owner) { result in
                guard case .success = result else { XCTFail(); complete.fulfill(); return }
                check.recordCommittedPage(cache, pageSeq: head.snapshotSeq, defaults: prefs)
                let reopened = self.makeStore()
                reopened.loadSessionCache(sessionId: head.session.sessionId, scope: owner) { result in
                    defer { complete.fulfill(); _ = reopened }
                    guard case .success(let loaded?) = result,
                          let prefs = UserDefaults(suiteName: suite),
                          let resumed = RemoteHistoryRecheck(scope: owner, grant: grant, snapshot: head, projection: .v4) else {
                        return XCTFail()
                    }
                    XCTAssertEqual(loaded.messagesBeforeCursor, "opaque-next")
                    XCTAssertTrue(resumed.canResume(loaded, defaults: prefs))
                    XCTAssertFalse(RemoteHistoryRecheck(scope: owner, grant: grant, snapshot: changedHead, projection: .v4)!.canResume(loaded, defaults: prefs))
                    var missing = loaded
                    missing.messages.removeFirst()
                    XCTAssertFalse(resumed.canResume(missing, defaults: prefs))
                    var stale = loaded
                    stale.lastAppliedSeq = "11"
                    XCTAssertFalse(resumed.canResume(stale, defaults: prefs))
                    let other = RemoteOwnerScope(userId: "history", scopeKey: "personal", mobileDeviceId: "other")
                    let newGrant = RemoteDeviceGrant(grantId: "new", status: "active", permissions: ["sessions:read"])
                    XCTAssertFalse(RemoteHistoryRecheck(scope: other, grant: grant, snapshot: head, projection: .v4)!.canResume(loaded, defaults: prefs))
                    XCTAssertFalse(RemoteHistoryRecheck(scope: owner, grant: newGrant, snapshot: head, projection: .v4)!.canResume(loaded, defaults: prefs))
                    XCTAssertFalse(RemoteHistoryRecheck(scope: owner, grant: grant, snapshot: head, projection: .v5)!.canResume(loaded, defaults: prefs))
                    XCTAssertNil(RemoteHistoryRecheck(scope: owner, grant: nil, snapshot: head, projection: .v4))
                    XCTAssertFalse(String(describing: prefs.persistentDomain(forName: suite)).contains("opaque-next"))
                    resumed.recordCommittedPage(loaded, pageSeq: "11", defaults: prefs)
                    XCTAssertFalse(resumed.canResume(loaded, defaults: prefs))
                }
            }
        }
        wait(for: [complete], timeout: 6)
    }

    func testLegacyHistoryReopensOnSequenceAdvanceOrResumeWithoutLosingExistingRows() throws {
        let session = try RemoteSessionModelsTests.snapshot().session
        let old = RemoteSessionCache(session: session, messages: [historyItem("1"), historyItem("50")],
            tools: [], approvals: [], messageTombstones: ["deleted": "4"], messagesBeforeCursor: nil,
            toolsNextCursor: nil, approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1)
        for (seq, resume, expected) in [("10", false, nil), ("10", true, "fresh"), ("11", false, "fresh")] {
            var latest = old
            latest.lastAppliedSeq = seq
            latest.messagesBeforeCursor = "fresh"
            latest.messages = [historyItem("50")]
            latest.retainEarlierHistory(from: old.historyBaseline(revalidating: resume, freshCursor: "fresh", coverage: nil))
            XCTAssertEqual(latest.messages.map(\.id), ["1", "50"])
            XCTAssertEqual(latest.messagesBeforeCursor, expected)
            XCTAssertEqual(latest.messageTombstones["deleted"], "4")
        }
    }

    func testHistoryRetentionRepairsDisjointWindowAndRespectsCompleteSnapshot() throws {
        let session = try RemoteSessionModelsTests.snapshot().session
        let previous = RemoteSessionCache(
            session: session, messages: [historyItem("1"), historyItem("50")], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: "oldest-page", toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        var incoming = previous
        incoming.messages = [historyItem("50"), historyItem("52")]
        incoming.messagesBeforeCursor = "new-page"
        incoming.retainEarlierHistory(from: previous)
        XCTAssertEqual(incoming.messages.map(\.id), ["1", "50", "52"])
        XCTAssertEqual(incoming.messagesBeforeCursor, "oldest-page")

        incoming.messages = [historyItem("50")]
        incoming.messagesBeforeCursor = nil
        incoming.retainEarlierHistory(from: previous)
        XCTAssertEqual(incoming.messages.map(\.id), ["50"])
        XCTAssertNil(incoming.messagesBeforeCursor)

        incoming.messages = [historyItem("100")]
        incoming.messagesBeforeCursor = "gap-page"
        incoming.retainEarlierHistory(from: previous)
        XCTAssertEqual(incoming.messages.map(\.id), ["1", "50", "100"])
        XCTAssertEqual(incoming.messagesBeforeCursor, "gap-page")
    }

    func testEmptySnapshotWithCursorPreservesHistoryUntilPaginationCompletes() throws {
        let session = try RemoteSessionModelsTests.snapshot().session
        let previous = RemoteSessionCache(session: session, messages: [historyItem("1")], tools: [],
            approvals: [], messageTombstones: ["deleted": "5"], messagesBeforeCursor: nil,
            toolsNextCursor: nil, approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1)
        var sparse = previous
        sparse.messages = []
        sparse.messageTombstones = [:]
        sparse.messagesBeforeCursor = "sparse-page"
        sparse.retainEarlierHistory(from: previous)
        XCTAssertEqual(sparse.messages.map(\.id), ["1"])
        XCTAssertEqual(sparse.messageTombstones["deleted"], "5")
        XCTAssertEqual(sparse.messagesBeforeCursor, "sparse-page")
        sparse.messages = []
        sparse.messagesBeforeCursor = nil
        sparse.retainEarlierHistory(from: previous)
        XCTAssertTrue(sparse.messages.isEmpty)
    }

    func testDisjointSnapshotPreservesHistoryOnDiskAndKeepsGapCursor() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "history", scopeKey: "personal", mobileDeviceId: "phone")
        let initial = try historySnapshot(ids: ["1", "2"], cursor: nil)
        let newer = try historySnapshot(ids: ["100", "101"], cursor: "bridge-gap")
        let saved = expectation(description: "gap snapshot persisted")
        store.replaceSessionSnapshot(initial, scope: scope) { result in
            guard case .success(let old) = result else { XCTFail(); saved.fulfill(); return }
            store.replaceSessionSnapshot(newer, scope: scope, preservingHistoryFrom: old) { result in
                guard case .success(let cache) = result else { XCTFail(); saved.fulfill(); return }
                XCTAssertEqual(cache.messages.map(\.id), ["1", "2", "100", "101"])
                XCTAssertEqual(cache.messagesBeforeCursor, "bridge-gap")
                store.loadSessionCache(sessionId: initial.session.sessionId, scope: scope) { result in
                    let reloaded = try? result.get()
                    XCTAssertEqual(reloaded?.messages.map(\.id), ["1", "2", "100", "101"])
                    XCTAssertEqual(reloaded?.messagesBeforeCursor, "bridge-gap")
                    saved.fulfill()
                }
            }
        }
        wait(for: [saved], timeout: 3)
    }

    func testHistoryRetentionDoesNotCrossSessionIdentityOrRegressSequence() throws {
        let session = try RemoteSessionModelsTests.snapshot().session
        let previous = RemoteSessionCache(session: session, messages: [historyItem("1")], tools: [],
            approvals: [], messageTombstones: [:], messagesBeforeCursor: nil,
            toolsNextCursor: nil, approvalsNextCursor: nil, lastAppliedSeq: "20", cacheGeneration: 1)
        var incoming = previous
        incoming.messages = [historyItem("100")]
        incoming.messagesBeforeCursor = "gap"
        incoming.lastAppliedSeq = "19"
        incoming.retainEarlierHistory(from: previous)
        XCTAssertEqual(incoming.messages.map(\.id), ["100"])
        var different = previous
        let encoded = try JSONEncoder().encode(session)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        object["sessionId"] = "other"
        different.session = try JSONDecoder().decode(RemoteSessionSummary.self,
            from: JSONSerialization.data(withJSONObject: object))
        incoming.lastAppliedSeq = "21"
        incoming.retainEarlierHistory(from: different)
        XCTAssertEqual(incoming.messages.map(\.id), ["100"])
    }

    func testReplaceSessionSnapshotNormalizesOutOfOrderMessages() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "order", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try historySnapshot(ids: ["20", "10", "15"], cursor: nil)
        let saved = expectation(description: "snapshot normalized")
        store.replaceSessionSnapshot(snapshot, scope: scope) { result in
            guard case .success(let cache) = result else { XCTFail(); saved.fulfill(); return }
            XCTAssertEqual(cache.messages.map(\.id), ["10", "15", "20"])
            saved.fulfill()
        }
        wait(for: [saved], timeout: 3)
    }

    func testHistoryRetentionAdoptsSameRevisionDisplayOrdinalRepairWithoutDowngradingFullMessage() throws {
        let session = try RemoteSessionModelsTests.snapshot().session
        func messageItem(id: String, ordinal: String, displayOrdinal: String, role: String, revision: String = "2") throws -> RemoteMessageItem {
            let data = Data("""
            {"messageId":"\(id)","ordinal":"\(ordinal)","displayOrdinal":"\(displayOrdinal)","revision":"\(revision)",
             "runId":"r1","commandId":null,"role":"\(role)","status":"complete","createdAt":"2026-10-16T13:12:00Z",
             "projectionVersion":4,"blocks":[{"blockId":"b1","type":"text","text":"\(id)","toolCallId":null}],
             "contentState":"complete","preview":"\(id)","originalContentBytes":"4"}
            """.utf8)
            return .message(try JSONDecoder().decode(RemoteMessage.self, from: data))
        }
        let staleUser = try messageItem(id: "u1", ordinal: "10", displayOrdinal: "20", role: "user")
        let reply = try messageItem(id: "a1", ordinal: "11", displayOrdinal: "19", role: "assistant")
        let earlier = try messageItem(id: "u0", ordinal: "1", displayOrdinal: "1", role: "user")
        let previous = RemoteSessionCache(
            session: session,
            messages: RemoteSessionMerge.messages([], incoming: [earlier, staleUser, reply]),
            tools: [], approvals: [], messageTombstones: [:], messagesBeforeCursor: "oldest",
            toolsNextCursor: nil, approvalsNextCursor: nil, lastAppliedSeq: "10", cacheGeneration: 1
        )
        XCTAssertEqual(previous.messages.map(\.id), ["u0", "a1", "u1"])

        let repairedUser = try messageItem(id: "u1", ordinal: "10", displayOrdinal: "18", role: "user")
        let refReply = RemoteMessageItem.reference(RemoteMessageReference(
            type: "reference", messageId: "a1", ordinal: "11", displayOrdinal: "19", revision: "2", preview: "a1"
        ))
        var incoming = previous
        incoming.messages = [repairedUser, refReply]
        incoming.messagesBeforeCursor = "page-2"
        incoming.lastAppliedSeq = "11"
        incoming.retainEarlierHistory(from: previous)

        XCTAssertEqual(incoming.messages.map(\.id), ["u0", "u1", "a1"])
        if case .message = incoming.messages.last {
            // Full message must remain full even with preferIncomingOnSameRevision = true.
        } else {
            XCTFail("Expected full assistant message not to be downgraded to reference")
        }
    }

    private func historyItem(_ id: String) -> RemoteMessageItem {
        .reference(RemoteMessageReference(type: "reference", messageId: id,
            ordinal: id, displayOrdinal: nil, revision: "1", preview: "history"))
    }

    private func historySnapshot(ids: [String], cursor: String?, seq: String? = nil) throws -> RemoteSessionSnapshot {
        let base = try RemoteSessionModelsTests.snapshot()
        return RemoteSessionSnapshot(
            session: base.session, snapshotSeq: seq ?? base.snapshotSeq,
            messages: .init(items: ids.map(historyItem), beforeCursor: cursor),
            tools: [], toolsNextCursor: nil, pendingApprovals: [], approvalsNextCursor: nil,
            pendingQuestions: nil, questionsNextCursor: nil, serverTime: base.serverTime
        )
    }

    func testLateSnapshotCannotEraseARecoveredReplyAfterReopen() throws {
        let scope = RemoteOwnerScope(userId: "history", scopeKey: "personal", mobileDeviceId: "phone")
        let old = try historySnapshot(ids: ["1", "2"], cursor: nil, seq: "4")
        let waiting = try historySnapshot(ids: ["1", "2", "3"], cursor: nil, seq: "7")
        let complete = try historySnapshot(ids: ["1", "2", "3", "4"], cursor: "earlier", seq: "8")
        func write(_ snapshot: RemoteSessionSnapshot, preserving previous: RemoteSessionCache? = nil)
            throws -> RemoteSessionCache {
            let store = makeStore()
            let done = expectation(description: "write snapshot")
            var stored: Result<RemoteSessionCache, RemoteStoreError>?
            store.replaceSessionSnapshot(snapshot, scope: scope, preservingHistoryFrom: previous) {
                stored = $0
                done.fulfill()
            }
            withExtendedLifetime(store) { wait(for: [done], timeout: 3) }
            return try XCTUnwrap(stored).get()
        }
        _ = try write(old)
        let partial = try write(waiting)
        _ = try write(complete)
        let current = try write(complete)
        for late in [waiting, old] {
            XCTAssertThrowsError(try write(late, preserving: late.snapshotSeq == "7" ? current : nil)) {
                guard case RemoteStoreError.staleSnapshot = $0 else { return XCTFail("Unexpected error \($0)") }
            }
        }
        let store = makeStore()
        let rejected = expectation(description: "late history page rejected")
        store.persistSessionCache(partial, scope: scope) { result in
            defer { rejected.fulfill() }
            guard case .failure(.staleSnapshot) = result else { return XCTFail("Stale cache replaced current") }
        }
        let loaded = expectation(description: "reply and cursor unchanged")
        store.loadSessionCache(sessionId: complete.session.sessionId, scope: scope) { result in
            XCTAssertEqual(try? result.get(), current)
            loaded.fulfill()
        }
        wait(for: [rejected, loaded], timeout: 3)
        store.deleteSession(sessionId: complete.session.sessionId, scope: scope)
        let reset = expectation(description: "new local baseline")
        store.replaceSessionSnapshot(old, scope: scope) { result in
            XCTAssertEqual(try? result.get().lastAppliedSeq, "4")
            reset.fulfill()
        }
        wait(for: [reset], timeout: 3)
    }

    func testOnlyConfirmedDeletionRejectsLateSnapshotsSummariesAndHistoryAfterRestart() throws {
        let scope = RemoteOwnerScope(userId: "history", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "other", scopeKey: "personal", mobileDeviceId: "phone")
        let value = try historySnapshot(ids: ["1", "2"], cursor: nil, seq: "4")
        let sessionId = value.session.sessionId
        let store = makeStore()
        let ready = expectation(description: "cache populated")
        var saved: RemoteSessionCache?
        store.replaceSessionSnapshot(value, scope: scope) { saved = try? $0.get(); ready.fulfill() }
        wait(for: [ready], timeout: 3)
        let history = try XCTUnwrap(saved)
        let removed = expectation(description: "confirmed deletion")
        store.deleteSession(sessionId: sessionId, scope: scope, confirmed: true)
        store.loadSessionCache(sessionId: sessionId, scope: scope) { result in
            guard case .success(nil) = result else { return XCTFail("Deletion was not atomic") }
            removed.fulfill()
        }
        wait(for: [removed], timeout: 3)

        let reopened = makeStore()
        let callbacks = expectation(description: "blocked stale reads and retained other owner")
        callbacks.expectedFulfillmentCount = 4
        reopened.prepareProjection(.v5, scope: scope) { _ in }
        reopened.replaceSessionCatalog([value.session], scope: scope, replacingFirstPage: true, startingRank: 0)
        reopened.saveSessionSummaries([value.session], scope: scope)
        reopened.persistSessionCache(history, scope: scope) { result in
            defer { callbacks.fulfill() }
            guard case .failure(.staleSnapshot) = result else { return XCTFail("History restored deleted task") }
        }
        reopened.replaceSessionSnapshot(value, scope: scope) { result in
            defer { callbacks.fulfill() }
            guard case .failure(.staleSnapshot) = result else { return XCTFail("Snapshot restored deleted task") }
        }
        reopened.loadSessionSummary(sessionId: sessionId, scope: scope) { result in
            defer { callbacks.fulfill() }
            guard case .success(nil) = result else { return XCTFail("Old catalog restored deleted task") }
        }
        reopened.replaceSessionSnapshot(value, scope: other) { result in
            XCTAssertEqual(try? result.get().session.sessionId, sessionId)
            callbacks.fulfill()
        }
        wait(for: [callbacks], timeout: 3)
    }

    func testSnapshotSequenceWithoutIntegerTruncation() {
        XCTAssertFalse(RemoteSessionCache.acceptsRead("9007199254740992", after: "9007199254740993"))
        XCTAssertFalse(RemoteSessionCache.acceptsRead("unknown", after: "7"))
        XCTAssertTrue(RemoteSessionCache.acceptsRead("100", after: "99"))
        XCTAssertTrue(RemoteSessionCache.acceptsRead("8", after: "8"))
    }

    func testSessionEventPersistsTombstoneAndWaterlineAtomically() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try RemoteSessionModelsTests.snapshot()
        let event = try RemoteSessionModelsTests.event(
            seq: "11", eventType: "message.deleted",
            payload: "{\"messageId\":\"m1\",\"revision\":\"5\"}"
        )
        let initialStored = expectation(description: "initial snapshot")
        var initial: RemoteSessionCache?
        store.replaceSessionSnapshot(snapshot, scope: scope) { result in
            initial = try? result.get()
            initialStored.fulfill()
        }
        wait(for: [initialStored], timeout: 1)
        guard let initial = initial,
              case .applied(let updated) = RemoteSessionEventReducer.reduce(event, into: initial) else {
            return XCTFail("Expected event reduction")
        }

        let eventStored = expectation(description: "event stored")
        store.persistSessionEvent(event, resultingCache: updated, scope: scope) { result in
            if case .failure(let error) = result { XCTFail("Unexpected store error: \(error)") }
            eventStored.fulfill()
        }
        wait(for: [eventStored], timeout: 1)

        let loaded = expectation(description: "event state loaded")
        store.loadSessionCache(sessionId: "s1", scope: scope) { result in
            guard case .success(let cache?) = result else {
                XCTFail("Expected cache")
                loaded.fulfill()
                return
            }
            XCTAssertEqual(cache.lastAppliedSeq, "11")
            XCTAssertEqual(cache.messageTombstones["m1"], "5")
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 1)
    }

    func testDamagedCatalogRowsAreSkippedAcrossSearchPagesAndHealedWithoutCrossingDeviceOrOwner() throws {
        let scope = RemoteOwnerScope(userId: "one", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "two", scopeKey: "personal", mobileDeviceId: "phone")
        let base = try RemoteSessionModelsTests.snapshot().session
        let data = try JSONEncoder().encode(base)
        let items = try (0..<7).map { index -> RemoteSessionSummary in
            var payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            payload["sessionId"] = "catalog-\(index)"
            payload["title"] = "Find \(index)"
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: payload))
        }
        var store: RemoteStore? = makeStore()
        let ready = expectation(description: "seed")
        ready.expectedFulfillmentCount = 2
        for owner in [scope,other] {
            store?.replaceSessionCatalog(items, scope: owner, replacingFirstPage: true, startingRank: 0) {
                Self.assertSuccess($0); ready.fulfill()
            }
        }
        wait(for: [ready], timeout: 3)
        store = nil
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(directoryURL.appendingPathComponent("remote-v1.sqlite").path, &db), SQLITE_OK)
        let damaged = """
        UPDATE remote_sessions SET payload = X'80' WHERE namespace='\(scope.namespaceKey)' AND session_id='catalog-0';
        UPDATE remote_sessions SET payload = CAST('{"title":"Find 1","updatedAt":"z"}' AS BLOB)
            WHERE namespace='\(scope.namespaceKey)' AND session_id='catalog-1';
        UPDATE remote_sessions SET payload = (SELECT payload FROM remote_sessions WHERE session_id='catalog-4' LIMIT 1)
            WHERE namespace='\(scope.namespaceKey)' AND session_id='catalog-2';
        UPDATE remote_sessions SET payload = CAST(json_set(CAST(payload AS TEXT),'$.deviceId','wrong') AS BLOB)
            WHERE namespace='\(scope.namespaceKey)' AND session_id='catalog-3';
        """
        XCTAssertEqual(sqlite3_exec(db, damaged, nil, nil, nil), SQLITE_OK)
        sqlite3_close(db)
        let reopened = makeStore()
        func check(_ owner: RemoteOwnerScope, expected: [RemoteSessionSummary]) {
            let loaded = expectation(description: "read catalog")
            reopened.loadSessionCatalog(scope: owner) {
                XCTAssertEqual(try? $0.get().map(\.sessionId), expected.map(\.sessionId)); loaded.fulfill()
            }
            wait(for: [loaded], timeout: 3)
        }
        check(scope, expected: Array(items.suffix(3)))
        check(other, expected: items)
        for offset in [0, 2] {
            let found = expectation(description: "ranked search")
            reopened.searchLocalSessions(scope: scope, query: "find", limit: 2, offset: offset) {
                XCTAssertEqual(try? $0.get().map(\.sessionId), items.dropFirst(4 + offset).prefix(2).map(\.sessionId))
                found.fulfill()
            }
            wait(for: [found], timeout: 3)
        }
        let isolated = expectation(description: "summary identity")
        reopened.loadSessionSummary(sessionId: "catalog-2", scope: scope) {
            XCTAssertNil(try? $0.get()); isolated.fulfill()
        }
        wait(for: [isolated], timeout: 3)
        let repaired = expectation(description: "fresh response")
        reopened.replaceSessionCatalog(items, scope: scope, replacingFirstPage: true, startingRank: 0) {
            Self.assertSuccess($0); repaired.fulfill()
        }
        wait(for: [repaired], timeout: 3)
        check(scope, expected: items)
    }

    func testRecoverySkipsFullCorruptPageAndPrioritizesSentCommandOverUntouchedDrafts() throws {
        let scope = RemoteOwnerScope(userId: "one", scopeKey: "personal", mobileDeviceId: "phone")
        let store = makeStore()
        let seeded = expectation(description: "damaged page, unsent drafts, then receipt")
        seeded.expectedFulfillmentCount = 201
        var pending: RemotePendingCommand?
        for i in 0...200 {
            let request = RemoteCommandRequest.sendMessage(deviceId: "desktop", sessionId: "s1", controlVersion: "7",
                text: "continue", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
            let body = try RemoteCommandCodec.encode(request)
            let draft = (100..<200).contains(i)
            let value = RemotePendingCommand(request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
                status: draft ? .queuedLocal : .submitting, response: nil, firstSubmittedAt: draft ? nil : Date(),
                nextReconcileAt: nil, updatedAt: Date(timeIntervalSince1970: Double(i)))
            pending = value
            store.persistCommand(value, scope: scope) { _ in seeded.fulfill() }
        }
        wait(for: [seeded], timeout: 10)
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(directoryURL.appendingPathComponent("remote-v1.sqlite").path, &db), SQLITE_OK)
        XCTAssertEqual(sqlite3_exec(db, "UPDATE remote_pending_commands SET request_body=X'00' WHERE updated_at < 100", nil, nil, nil), SQLITE_OK)
        sqlite3_close(db)
        let recovered = expectation(description: "sent first")
        store.loadUnresolvedCommands(scope: scope) {
            let rows = try? $0.get()
            XCTAssertEqual(rows?.count, 100)
            XCTAssertEqual(rows?.first?.commandId, pending?.commandId)
            XCTAssertTrue(rows?.dropFirst().allSatisfy { $0.status == .queuedLocal } == true)
            recovered.fulfill()
        }
        wait(for: [recovered], timeout: 3)
    }

    func testReconcileOnlyCommandCannotAcquireAnExecutionPermitFromAStaleDraft() throws {
        let scope = RemoteOwnerScope(userId: "one", scopeKey: "personal", mobileDeviceId: "phone")
        let store = makeStore()
        let request = RemoteCommandRequest.sendMessage(deviceId: "desktop", sessionId: "s1", controlVersion: "7",
            text: "continue", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
        let body = try RemoteCommandCodec.encode(request)
        var pending = RemotePendingCommand(request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .reconciling, response: nil, firstSubmittedAt: nil, nextReconcileAt: nil, updatedAt: Date())
        let denied = expectation(description: "no resubmit")
        store.persistCommand(pending, scope: scope) { _ in
            pending.status = .submitting
            pending.firstSubmittedAt = Date()
            store.updateCommand(pending, scope: scope) { result in
                if case .failure(.commandConflict) = result {} else { XCTFail("Expected command conflict") }
                denied.fulfill()
            }
        }
        wait(for: [denied], timeout: 3)
    }

    func testDelayedUserProjectionClearsOnlySubmittedDraftAndKeepsNextTurnAfterRestart() throws {
        let scope = RemoteOwnerScope(userId: "one", scopeKey: "personal", mobileDeviceId: "phone")
        let date = Date()
        let request = RemoteCommandRequest.sendMessage(
            deviceId: "desktop", sessionId: "s1", controlVersion: "7", text: "first",
            expiresAt: RemoteCommandDate.string(date.addingTimeInterval(30))
        )
        let body = try RemoteCommandCodec.encode(request)
        let command = RemotePendingCommand(request: request, requestBody: body,
            bodyHash: RemoteCommandCodec.hash(body), status: .applied, response: nil,
            firstSubmittedAt: date, nextReconcileAt: nil, updatedAt: date.addingTimeInterval(10))
        for (text, offset, expected) in [
            (" first ", -2.0, nil), ("new input", -1, "new input"), ("first", 1, "first"), ("next", 2, "next")
        ] {
            let store = makeStore()
            let draft = RemoteDraft(deviceId: "desktop", sessionKey: "s1", text: text, updatedAt: date.addingTimeInterval(offset))
            let loaded = expectation(description: "draft after late projection")
            store.saveDraft(draft, scope: scope) { Self.assertSuccess($0) }
            store.deleteSubmittedDraft(for: command, text: "first", scope: scope)
            store.loadDraft(deviceId: draft.deviceId, sessionKey: draft.sessionKey, scope: scope) {
                if case .failure(let error) = $0 { XCTFail("Draft read failed \(error)") }
                XCTAssertEqual(try? $0.get()?.text, expected)
                loaded.fulfill()
            }
            wait(for: [loaded], timeout: 5)
        }
        let reopened = makeStore()
        let reloaded = expectation(description: "next turn still present")
        reopened.loadDraft(deviceId: "desktop", sessionKey: "s1", scope: scope) {
            XCTAssertEqual(try? $0.get()?.text, "next")
            reloaded.fulfill()
        }
        wait(for: [reloaded], timeout: 5)
    }

    func testCorruptCommandIsIsolatedWithoutErasingItsEvidenceOrBlockingOtherReceipts() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "owner", scopeKey: "personal", mobileDeviceId: "phone")
        var ids: [String] = []
        let persisted = expectation(description: "store independent commands")
        persisted.expectedFulfillmentCount = 2
        for _ in 0..<2 {
            let request = RemoteCommandRequest.sendMessage(deviceId: "desktop", sessionId: "s1", controlVersion: "7",
                text: "continue", expiresAt: RemoteCommandDate.string(Date().addingTimeInterval(30)))
            let body = try RemoteCommandCodec.encode(request)
            ids.append(request.commandId)
            let value = RemotePendingCommand(request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
                status: .submitting, response: nil, firstSubmittedAt: Date(), nextReconcileAt: nil, updatedAt: Date())
            store.persistCommand(value, scope: scope) { _ in persisted.fulfill() }
        }
        wait(for: [persisted], timeout: 3)
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        var db: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &db), SQLITE_OK)
        defer { sqlite3_close(db) }
        XCTAssertEqual(sqlite3_exec(db, "UPDATE remote_pending_commands SET request_body = X'00' WHERE command_id = '\(ids[0])'", nil, nil, nil), SQLITE_OK)
        let recovered = expectation(description: "intact command")
        store.loadUnresolvedCommands(scope: scope) { result in
            XCTAssertEqual(try? result.get().map(\.commandId), [ids[1]])
            recovered.fulfill()
        }
        wait(for: [recovered], timeout: 3)
        var statement: OpaquePointer?
        XCTAssertEqual(sqlite3_prepare_v2(db, "SELECT COUNT(*) FROM remote_pending_commands WHERE status='submitting' AND request_body=X'00'", -1, &statement, nil), SQLITE_OK)
        defer { sqlite3_finalize(statement) }
        XCTAssertEqual(sqlite3_step(statement), SQLITE_ROW)
        XCTAssertEqual(sqlite3_column_int(statement, 0), 1)
    }

    func testCommandAndDraftRoundTripPreserveOriginalRequestBytes() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let request = RemoteCommandRequest.sendMessage(
            commandId: UUID(uuidString: "11111111-1111-4111-8111-111111111111")!,
            deviceId: "desktop", sessionId: "session", controlVersion: "8",
            text: "继续处理", expiresAt: "2026-09-11T00:01:00.000Z"
        )
        let body = try RemoteCommandCodec.encode(request)
        let command = RemotePendingCommand(
            request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
            status: .queuedLocal, response: nil, firstSubmittedAt: nil,
            nextReconcileAt: nil, updatedAt: Date(timeIntervalSince1970: 1)
        )
        let persisted = expectation(description: "command persisted")
        store.persistCommand(command, scope: scope) { result in
            XCTAssertEqual(try? result.get().requestBody, body)
            persisted.fulfill()
        }
        wait(for: [persisted], timeout: 1)

        let loaded = expectation(description: "command loaded")
        store.loadCommand(commandId: request.commandId, scope: scope) { result in
            XCTAssertEqual(try? result.get()?.requestBody, body)
            XCTAssertEqual(try? result.get()?.request, request)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 1)

        let draft = RemoteDraft(
            deviceId: "desktop", sessionKey: "session", text: "不能丢失的草稿",
            updatedAt: Date(timeIntervalSince1970: 2)
        )
        let draftStored = expectation(description: "draft stored")
        store.saveDraft(draft, scope: scope) { result in
            Self.assertSuccess(result)
            draftStored.fulfill()
        }
        wait(for: [draftStored], timeout: 1)
        let draftLoaded = expectation(description: "draft loaded")
        store.loadDraft(deviceId: "desktop", sessionKey: "session", scope: scope) { result in
            XCTAssertEqual(try? result.get()?.text, draft.text)
            draftLoaded.fulfill()
        }
        wait(for: [draftLoaded], timeout: 1)
    }

    func testInputRecoveryRoundTripIsOwnerScopedAndCleanupRemovesStagedFile() throws {
        let store = makeStore()
        let owner = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone")
        let attachment = try RemoteUploadAttachment.stage(
            fileName: "note.txt", mimeType: "text/plain", data: Data("hello".utf8), intent: .file
        )
        let recoveryAttachment = try RemoteInputRecoveryAttachment(
            uploadRequestId: "11111111-1111-4111-8111-111111111111", attachment: attachment
        )
        let request = RemoteInputPreparationRequest(
            preparationId: "22222222-2222-4222-8222-222222222222",
            inputSchemaVersion: 2, purpose: "send_message", draftId: "draft_1",
            sessionId: "session_1", expectedControlVersion: "3", expectedInputVersion: "4",
            input: RemotePreparationInput(
                text: "hello", agent: nil, model: .init(mode: .keepSession),
                options: .init(thinkingLevel: nil), attachments: []
            )
        )
        let record = RemoteInputRecoveryRecord(
            draftId: "draft_1", deviceId: "desktop_1", sessionKey: "session_1",
            request: request, attachments: [recoveryAttachment], preparation: nil,
            command: nil, updatedAt: Date(timeIntervalSince1970: 10)
        )
        let stored = expectation(description: "recovery stored")
        store.saveInputRecovery(record, scope: owner) { result in
            Self.assertSuccess(result)
            stored.fulfill()
        }
        wait(for: [stored], timeout: 1)

        let loaded = expectation(description: "recovery isolated")
        store.loadInputRecoveries(scope: owner) { result in
            XCTAssertEqual(try? result.get(), [record])
            store.loadInputRecoveries(scope: other) { otherResult in
                XCTAssertEqual(try? otherResult.get(), [])
                loaded.fulfill()
            }
        }
        wait(for: [loaded], timeout: 1)

        // A 47004 cannot be replayed. A restarted composer must still be able to
        // restore text and validated staged files without clobbering newer edits.
        var submitting = record
        submitting.command = .preparedSendMessage(
            deviceId: record.deviceId, sessionId: record.sessionKey, controlVersion: "3", inputVersion: "4",
            preparationId: request.preparationId, inputDigest: "hash", expiresAt: RemoteCommandDate.string(Date()))
        let rejected = submitting.rejectedDraft()
        let restored = expectation(description: "rejected draft survives restart")
        store.saveInputRecovery(rejected, scope: owner) { result in
            Self.assertSuccess(result)
            store.loadInputRecoveries(scope: owner) { records in
                defer { restored.fulfill() }
                guard let draft = try? records.get().first else { return XCTFail("Missing rejected input") }
                XCTAssertNil(draft.command)
                XCTAssertNil(draft.preparation)
                XCTAssertTrue(draft.matchesComposer(deviceId: "desktop_1", sessionId: "session_1"))
                XCTAssertFalse(draft.matchesComposer(deviceId: "desktop_2", sessionId: "session_1"))
                XCTAssertFalse(draft.matchesComposer(deviceId: "desktop_1", sessionId: "session_2"))
                XCTAssertFalse(draft.matchesComposer(deviceId: "desktop_1", sessionId: nil))
                XCTAssertFalse(draft.canRestoreDraft(text: "new input", hasAttachments: false))
                XCTAssertFalse(draft.canRestoreDraft(text: "", hasAttachments: true))
                XCTAssertTrue(draft.canRestoreDraft(text: "", hasAttachments: false))
                XCTAssertEqual(draft.request.input.text, "hello")
                XCTAssertEqual(try? draft.attachments.first?.attachment().sha256, attachment.sha256)
            }
        }
        wait(for: [restored], timeout: 2)

        store.deleteInputRecovery(draftId: record.draftId, scope: owner, cleanupFiles: true)
        let deleted = expectation(description: "recovery deleted")
        store.loadInputRecoveries(scope: owner) { result in
            XCTAssertEqual(try? result.get(), [])
            XCTAssertFalse(FileManager.default.fileExists(atPath: recoveryAttachment.stagedFilePath))
            deleted.fulfill()
        }
        wait(for: [deleted], timeout: 1)
    }

    func testSessionDeletionRecoveryRoundTripIsOwnerScopedAndImmutable() {
        let store = makeStore()
        let owner = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone")
        let request = RemoteSessionDeletionRequest(
            requestId: "request-1", deviceId: "desktop-1", expectedControlVersion: "18",
            expectedDeletionGuard: "12", expectedRunId: "run-1", action: "stop_and_delete"
        )
        let pending = RemotePendingSessionDeletion(
            sessionId: "session-1", request: request, operation: nil,
            createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 1)
        )
        let persisted = expectation(description: "deletion request persisted")
        store.persistSessionDeletion(pending, scope: owner) { result in
            XCTAssertEqual(try? result.get(), pending)
            persisted.fulfill()
        }
        wait(for: [persisted], timeout: 1)

        let operation = RemoteSessionDeletionOperation(
            operationId: "operation-1", sessionId: "session-1", deviceId: "desktop-1",
            deletionVersion: "1", stateVersion: "2", state: "processing", reason: nil,
            action: "stop_and_delete", canWithdraw: false, canConfirm: false,
            confirmation: nil, createdAt: "2026-09-21T03:00:00.000Z",
            updatedAt: "2026-09-21T03:00:01.000Z", completedAt: nil, retryAfterMs: 5_000
        )
        var updated = pending
        updated.operation = operation
        updated.updatedAt = Date(timeIntervalSince1970: 2)
        let saved = expectation(description: "deletion operation saved")
        store.updateSessionDeletion(updated, scope: owner) { result in
            Self.assertSuccess(result)
            saved.fulfill()
        }
        wait(for: [saved], timeout: 1)

        let loaded = expectation(description: "deletion recovery isolated")
        store.loadUnresolvedSessionDeletions(scope: owner) { result in
            XCTAssertEqual(try? result.get(), [updated])
            store.loadUnresolvedSessionDeletions(scope: other) { otherResult in
                XCTAssertEqual(try? otherResult.get(), [])
                loaded.fulfill()
            }
        }
        wait(for: [loaded], timeout: 1)

        let conflicting = RemotePendingSessionDeletion(
            sessionId: "session-1",
            request: RemoteSessionDeletionRequest(
                requestId: "request-1", deviceId: "desktop-1", expectedControlVersion: "18",
                expectedDeletionGuard: "13", expectedRunId: "run-2", action: "stop_and_delete"
            ),
            operation: nil, createdAt: pending.createdAt, updatedAt: Date()
        )
        let conflict = expectation(description: "changed deletion request rejected")
        store.persistSessionDeletion(conflicting, scope: owner) { result in
            guard case .failure(.deletionConflict) = result else {
                XCTFail("Expected immutable deletion request conflict")
                conflict.fulfill()
                return
            }
            conflict.fulfill()
        }
        wait(for: [conflict], timeout: 1)
    }

    func testMobileConnectionOperationRoundTripIsOwnerScopedAndImmutable() {
        let store = makeStore()
        let owner = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone")
        let request = RemoteMobileConnectionDisconnectRequest(
            requestId: "operation-1", expectedConnectionToken: "opaque-token"
        )
        let pending = RemotePendingMobileConnectionOperation(
            targetDeviceId: "mobile-2", request: request, operation: nil,
            createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 1)
        )
        let persisted = expectation(description: "mobile operation persisted")
        store.persistMobileConnectionOperation(pending, scope: owner) { result in
            XCTAssertEqual(try? result.get(), pending)
            persisted.fulfill()
        }
        wait(for: [persisted], timeout: 1)

        var updated = pending
        updated.operation = RemoteMobileConnectionOperation(
            requestId: request.requestId, deviceId: pending.targetDeviceId,
            status: "closing", slotReleased: false, pollAfterMs: 5_000,
            targetRetryNotBefore: "2026-09-21T08:00:30Z"
        )
        updated.updatedAt = Date(timeIntervalSince1970: 2)
        let saved = expectation(description: "mobile operation receipt saved")
        store.updateMobileConnectionOperation(updated, scope: owner) { result in
            Self.assertSuccess(result)
            saved.fulfill()
        }
        wait(for: [saved], timeout: 1)

        let loaded = expectation(description: "mobile operation isolated")
        store.loadMobileConnectionOperations(scope: owner) { result in
            XCTAssertEqual(try? result.get(), [updated])
            store.loadMobileConnectionOperations(scope: other) { otherResult in
                XCTAssertEqual(try? otherResult.get(), [])
                loaded.fulfill()
            }
        }
        wait(for: [loaded], timeout: 1)

        let conflict = expectation(description: "mobile operation conflict")
        let changed = RemotePendingMobileConnectionOperation(
            targetDeviceId: pending.targetDeviceId,
            request: .init(requestId: request.requestId, expectedConnectionToken: "changed"),
            operation: nil, createdAt: pending.createdAt, updatedAt: Date()
        )
        store.persistMobileConnectionOperation(changed, scope: owner) { result in
            guard case .failure(.mobileConnectionConflict) = result else {
                XCTFail("Expected immutable mobile operation conflict")
                conflict.fulfill()
                return
            }
            conflict.fulfill()
        }
        wait(for: [conflict], timeout: 1)
    }

    func testDeviceConnectionOperationRoundTripIsOwnerScopedAndImmutable() {
        let store = makeStore()
        let owner = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "user", scopeKey: "company", mobileDeviceId: "phone")
        let request = RemoteDeviceConnectionOperationRequest(
            requestId: "operation-2", expectedConnectionVersion: "3"
        )
        let pending = RemotePendingDeviceConnectionOperation(
            targetDeviceId: "desktop-2", request: request, operation: nil,
            createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 1)
        )
        let persisted = expectation(description: "desktop connection operation persisted")
        store.persistDeviceConnectionOperation(pending, scope: owner) { result in
            XCTAssertEqual(try? result.get(), pending)
            persisted.fulfill()
        }
        wait(for: [persisted], timeout: 1)

        var updated = pending
        updated.operation = RemoteDeviceConnectionOperation(
            requestId: request.requestId, deviceId: pending.targetDeviceId,
            connectionState: "removed", connectionVersion: "4",
            releaseState: "pending", nextAction: "resume_on_target"
        )
        updated.updatedAt = Date(timeIntervalSince1970: 2)
        let saved = expectation(description: "desktop connection receipt saved")
        store.updateDeviceConnectionOperation(updated, scope: owner) { result in
            Self.assertSuccess(result)
            saved.fulfill()
        }
        wait(for: [saved], timeout: 1)

        let loaded = expectation(description: "desktop connection operation isolated")
        store.loadDeviceConnectionOperations(scope: owner) { result in
            XCTAssertEqual(try? result.get(), [updated])
            store.loadDeviceConnectionOperations(scope: other) { otherResult in
                XCTAssertEqual(try? otherResult.get(), [])
                loaded.fulfill()
            }
        }
        wait(for: [loaded], timeout: 1)

        let conflict = expectation(description: "desktop connection operation conflict")
        let changed = RemotePendingDeviceConnectionOperation(
            targetDeviceId: pending.targetDeviceId,
            request: .init(requestId: request.requestId, expectedConnectionVersion: "changed"),
            operation: nil, createdAt: pending.createdAt, updatedAt: Date()
        )
        store.persistDeviceConnectionOperation(changed, scope: owner) { result in
            guard case .failure(.deviceConnectionConflict) = result else {
                XCTFail("Expected immutable desktop connection operation conflict")
                conflict.fulfill()
                return
            }
            conflict.fulfill()
        }
        wait(for: [conflict], timeout: 1)
    }

    func testSameCommandIdRejectsChangedBody() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let id = UUID(uuidString: "22222222-2222-4222-8222-222222222222")!
        func pending(_ text: String) throws -> RemotePendingCommand {
            let request = RemoteCommandRequest.createSession(
                commandId: id, deviceId: "desktop", text: text,
                expiresAt: "2026-09-11T00:01:00.000Z"
            )
            let body = try RemoteCommandCodec.encode(request)
            return RemotePendingCommand(
                request: request, requestBody: body, bodyHash: RemoteCommandCodec.hash(body),
                status: .queuedLocal, response: nil, firstSubmittedAt: nil,
                nextReconcileAt: nil, updatedAt: Date()
            )
        }
        let first = expectation(description: "first command")
        store.persistCommand(try pending("first"), scope: scope) { result in
            XCTAssertNotNil(try? result.get())
            first.fulfill()
        }
        wait(for: [first], timeout: 1)
        let conflict = expectation(description: "idempotency conflict")
        store.persistCommand(try pending("changed"), scope: scope) { result in
            guard case .failure(.commandConflict) = result else {
                XCTFail("Expected immutable body conflict")
                conflict.fulfill()
                return
            }
            conflict.fulfill()
        }
        wait(for: [conflict], timeout: 1)
    }

    func testLocalTitleSearchCoversAllCachedPagesAndIsOwnerIsolated() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "search-user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "another-user", scopeKey: "personal", mobileDeviceId: "phone")
        func session(_ id: String, _ title: String, _ date: String = "2026-11-04T00:00:00Z",
                     device: String = "desktop", agent: String = "main") throws -> RemoteSessionSummary {
            let fields: [String: Any] = ["sessionId": id, "deviceId": device, "deviceName": "Mac",
                          "agent": ["agentId": agent, "name": agent, "kind": "custom", "version": "1", "state": "active"],
                          "devicePlatform": "macos", "deviceAppVersion": "1", "deviceMetadataVersion": "1",
                          "title": title, "origin": "desktop", "preview": "正文北京关键词",
                          "createdAt": date, "updatedAt": date, "controlVersion": "1", "latestSeq": "1", "syncStatus": "synced"]
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        func save(_ items: [RemoteSessionSummary], _ owner: RemoteOwnerScope) {
            let done = expectation(description: "saved")
            store.replaceSessionCatalog(items, scope: owner, replacingFirstPage: true, startingRank: 0) {
                Self.assertSuccess($0); done.fulfill()
            }
            wait(for: [done], timeout: 3)
        }
        func search(_ query: String, limit: Int = 31, offset: Int = 0) throws -> [RemoteSessionSummary] {
            let done = expectation(description: "searched")
            var received: Result<[RemoteSessionSummary], RemoteStoreError>?
            store.searchLocalSessions(scope: scope, query: query, limit: limit, offset: offset) {
                received = $0; done.fulfill()
            }
            wait(for: [done], timeout: 3)
            return try XCTUnwrap(received).get()
        }
        save(try (0..<65).map { try session(String(format: "%03d", $0), "北京任务 \($0)") }, scope)
        // Replacing the visible catalog does not remove older locally synced tasks from search.
        save([try session("new", "Report 100%_done", "2026-11-05T00:00:00Z")], scope)
        save([try session("foreign", "北京任务")], other)
        let first = try search("北京", limit: 30)
        let second = try search("北京", limit: 30, offset: 30)
        let third = try search("北京", limit: 30, offset: 60)
        XCTAssertEqual(first.count, 30)
        XCTAssertEqual(second.count, 30)
        XCTAssertEqual(third.count, 5)
        XCTAssertEqual(Set((first + second + third).map(\.sessionId)).count, 65)
        XCTAssertEqual(try search("REPORT").map(\.sessionId), ["new"])
        XCTAssertEqual(try search("100%_done REPORT").map(\.sessionId), ["new"])
        XCTAssertEqual(try search("北京 12").map(\.sessionId), ["012"])
        XCTAssertTrue(try search("北京 不存在").isEmpty)
        XCTAssertEqual(try search("%_").map(\.sessionId), ["new"])
        XCTAssertTrue(try search("正文北京关键词").isEmpty)
        XCTAssertEqual(try search("", limit: 10).count, 10)
        XCTAssertEqual(try search("", limit: 10).first?.sessionId, "new")
        store.deleteSession(sessionId: "new", scope: scope)
        XCTAssertTrue(try search("REPORT").isEmpty)
        save(try (0..<120).map {
            try session(String(format: "cross-%03d", $0), "跨端任务 \($0)",
                        device: $0 % 2 == 0 ? "computer-a" : "computer-b",
                        agent: $0 % 3 == 0 ? "writer" : "researcher")
        }, scope)
        let crossDevice = try search("跨端", limit: 100)
        XCTAssertEqual(crossDevice.count, 100)
        XCTAssertEqual(Set(crossDevice.map(\.deviceId)), ["computer-a", "computer-b"])
        XCTAssertEqual(Set(crossDevice.compactMap { $0.agent?.agentId }), ["writer", "researcher"])
        XCTAssertEqual(try search("", limit: 100).count, 100)
    }

    func testLoadedSummariesAreSearchableWithoutChangingCatalogOrRequiringDetailCache() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "search-user", scopeKey: "personal", mobileDeviceId: "phone")
        let other = RemoteOwnerScope(userId: "other-user", scopeKey: "personal", mobileDeviceId: "phone")
        let base = try RemoteSessionModelsTests.snapshot().session
        func summary(_ id: String, _ title: String, _ date: String) throws -> RemoteSessionSummary {
            var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(base)) as? [String: Any])
            fields["sessionId"] = id
            fields["title"] = title
            fields["updatedAt"] = date
            return try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        let recent = try summary("recent", "最近任务", "2026-10-21T00:00:00Z")
        let earlier = try summary("earlier", "旧任务第一页", "2026-10-19T00:00:00Z")
        let nextPage = try summary("next-page", "旧任务第二页", "2026-10-18T00:00:00Z")
        let catalog = expectation(description: "global catalog")
        store.replaceSessionCatalog([recent, earlier], scope: scope, replacingFirstPage: true, startingRank: 0) {
            Self.assertSuccess($0.map { _ in () }); catalog.fulfill()
        }
        wait(for: [catalog], timeout: 3)
        let saved = expectation(description: "loaded pages saved")
        saved.expectedFulfillmentCount = 4
        // Reversed input and a repeated page must not reorder or duplicate catalog rows.
        store.saveSessionSummaries([earlier, recent], scope: scope) { Self.assertSuccess($0.map { _ in () }); saved.fulfill() }
        store.saveSessionSummaries([nextPage, earlier], scope: scope) { Self.assertSuccess($0.map { _ in () }); saved.fulfill() }
        store.saveSessionSummaries([], scope: scope) { Self.assertSuccess($0.map { _ in () }); saved.fulfill() }
        store.saveSessionSummaries([try summary("foreign", "旧任务其他账号", "2026-10-22T00:00:00Z")], scope: other) {
            Self.assertSuccess($0.map { _ in () }); saved.fulfill()
        }
        wait(for: [saved], timeout: 3)

        let checked = expectation(description: "search, catalog, summary and cache checked")
        checked.expectedFulfillmentCount = 5
        store.searchLocalSessions(scope: scope, query: "旧任务", limit: 100, offset: 0) {
            XCTAssertEqual(try? $0.get().map(\.sessionId), ["earlier", "next-page"])
            checked.fulfill()
        }
        store.loadSessionCatalog(scope: scope) {
            XCTAssertEqual(try? $0.get().map(\.sessionId), ["recent", "earlier"])
            checked.fulfill()
        }
        store.loadSessionSummary(sessionId: nextPage.sessionId, scope: scope) {
            Self.assertSuccess($0.map { _ in () })
            XCTAssertEqual(try? $0.get()?.title, nextPage.title)
            checked.fulfill()
        }
        store.loadSessionCache(sessionId: nextPage.sessionId, scope: scope) {
            Self.assertSuccess($0.map { _ in () })
            XCTAssertNil(try? $0.get(), "A searchable summary must not masquerade as a detail snapshot")
            checked.fulfill()
        }
        store.loadSessionSummary(sessionId: nextPage.sessionId, scope: other) {
            Self.assertSuccess($0.map { _ in () })
            XCTAssertNil(try? $0.get())
            checked.fulfill()
        }
        wait(for: [checked], timeout: 3)

        store.deleteSession(sessionId: nextPage.sessionId, scope: scope)
        let deleted = expectation(description: "deleted summary cannot open")
        store.loadSessionSummary(sessionId: nextPage.sessionId, scope: scope) {
            Self.assertSuccess($0.map { _ in () })
            XCTAssertNil(try? $0.get())
            deleted.fulfill()
        }
        wait(for: [deleted], timeout: 3)
    }

    func testSavingSummariesPreservesDetailHistoryAndNewerSessionVersion() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "search-user", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try historySnapshot(ids: ["1", "2"], cursor: "older")
        var original: RemoteSessionCache?
        let stored = expectation(description: "detail cached")
        store.replaceSessionSnapshot(snapshot, scope: scope) {
            Self.assertSuccess($0.map { _ in () }); original = try? $0.get(); stored.fulfill()
        }
        wait(for: [stored], timeout: 3)
        let existing = try XCTUnwrap(original)
        var fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(snapshot.session)) as? [String: Any])
        fields["controlVersion"] = "0"
        fields["latestSeq"] = "0"
        fields["title"] = "过期标题"
        let stale = try JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: fields))
        let saved = expectation(description: "stale summary merged")
        store.saveSessionSummaries([stale], scope: scope) { Self.assertSuccess($0.map { _ in () }); saved.fulfill() }
        wait(for: [saved], timeout: 3)
        let checked = expectation(description: "detail preserved")
        store.loadSessionCache(sessionId: snapshot.session.sessionId, scope: scope) {
            Self.assertSuccess($0.map { _ in () })
            let cache = try? $0.get()
            XCTAssertEqual(cache?.session.title, existing.session.title)
            XCTAssertEqual(cache?.session.controlVersion, existing.session.controlVersion)
            XCTAssertEqual(cache?.session.latestSeq, existing.session.latestSeq)
            XCTAssertEqual(cache?.messages.map(\.id), existing.messages.map(\.id))
            XCTAssertEqual(cache?.messagesBeforeCursor, existing.messagesBeforeCursor)
            XCTAssertEqual(cache?.lastAppliedSeq, existing.lastAppliedSeq)
            XCTAssertEqual(cache?.cacheGeneration, existing.cacheGeneration)
            checked.fulfill()
        }
        wait(for: [checked], timeout: 3)
    }

    func testConversationCleanupPreservesDraftsCommandsRecoveryAndCatalog() throws {
        let store = makeStore()
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let snapshot = try historySnapshot(ids: ["1", "2"], cursor: "older")
        let session = snapshot.session
        let request = RemoteCommandRequest.sendMessage(commandId: UUID(), deviceId: session.deviceId,
            sessionId: session.sessionId, controlVersion: "8", text: "pending content",
            expiresAt: "2026-11-05T12:00:00.000Z")
        let body = try RemoteCommandCodec.encode(request)
        let command = RemotePendingCommand(request: request, requestBody: body,
            bodyHash: RemoteCommandCodec.hash(body), status: .queuedLocal, response: nil,
            firstSubmittedAt: nil, nextReconcileAt: nil, updatedAt: Date())
        let draft = RemoteDraft(deviceId: session.deviceId, sessionKey: session.sessionId,
            text: "draft must survive", updatedAt: Date())
        let attachment = try RemoteUploadAttachment.stage(fileName: "pending.txt", mimeType: "text/plain",
            data: Data("pending attachment".utf8), intent: .file)
        let recoveryAttachment = try RemoteInputRecoveryAttachment(uploadRequestId: UUID().uuidString, attachment: attachment)
        let preparation = RemoteInputPreparationRequest(preparationId: UUID().uuidString, inputSchemaVersion: 2,
            purpose: "send_message", draftId: "protected-draft", sessionId: session.sessionId,
            expectedControlVersion: "8", expectedInputVersion: "4",
            input: RemotePreparationInput(text: "recover me", agent: nil, model: .init(mode: .keepSession),
                options: .init(thinkingLevel: nil), attachments: []))
        let recovery = RemoteInputRecoveryRecord(draftId: "protected-draft", deviceId: session.deviceId,
            sessionKey: session.sessionId, request: preparation, attachments: [recoveryAttachment],
            preparation: nil, command: nil, updatedAt: Date())
        defer { recovery.cleanupFiles() }
        let prepared = expectation(description: "content and protected state stored")
        prepared.expectedFulfillmentCount = 5
        var oldCache: RemoteSessionCache?
        store.replaceSessionSnapshot(snapshot, scope: scope) { result in
            oldCache = try? result.get(); prepared.fulfill()
        }
        store.replaceSessionCatalog([session], scope: scope, replacingFirstPage: true, startingRank: 0) {
            Self.assertSuccess($0); prepared.fulfill()
        }
        store.saveDraft(draft, scope: scope) { Self.assertSuccess($0); prepared.fulfill() }
        store.persistCommand(command, scope: scope) { XCTAssertNotNil(try? $0.get()); prepared.fulfill() }
        store.saveInputRecovery(recovery, scope: scope) { Self.assertSuccess($0); prepared.fulfill() }
        wait(for: [prepared], timeout: 3)
        let stale = try XCTUnwrap(oldCache)
        let measured = expectation(description: "measure does not clear")
        store.maintainConversationCache(remove: false) { result in
            XCTAssertGreaterThan((try? result.get().bytes) ?? 0, 0); measured.fulfill()
        }
        wait(for: [measured], timeout: 3)
        XCTAssertEqual(store.conversationCacheEpoch, stale.storageEpoch)
        let overlappingRead = expectation(description: "pre-cleanup read cannot acquire the new epoch")
        store.loadSessionCache(sessionId: session.sessionId, scope: scope) { result in
            switch result {
            case .success(let cache):
                XCTAssertEqual(cache?.storageEpoch, stale.storageEpoch)
            case .failure(.cacheCleared): break
            case .failure(let error): XCTFail("Unexpected read failure: \(error)")
            }
            overlappingRead.fulfill()
        }
        let cleared = expectation(description: "cleared and compacted")
        store.maintainConversationCache(remove: true) { result in
            XCTAssertGreaterThan((try? result.get().bytes) ?? 0, 0)
            XCTAssertEqual(try? result.get().compacted, true)
            cleared.fulfill()
        }
        wait(for: [overlappingRead, cleared], timeout: 3)
        let checked = expectation(description: "protected state unchanged; history absent")
        checked.expectedFulfillmentCount = 7
        store.loadSessionCache(sessionId: session.sessionId, scope: scope) { result in
            XCTAssertNil(try? result.get()); checked.fulfill()
        }
        store.loadDraft(deviceId: session.deviceId, sessionKey: session.sessionId, scope: scope) {
            XCTAssertEqual(try? $0.get()?.text, draft.text); checked.fulfill()
        }
        store.loadCommand(commandId: request.commandId, scope: scope) {
            XCTAssertEqual(try? $0.get()?.requestBody, body); checked.fulfill()
        }
        store.loadInputRecoveries(scope: scope) {
            XCTAssertEqual(try? $0.get(), [recovery]); checked.fulfill()
        }
        store.loadSessionCatalog(scope: scope) {
            XCTAssertEqual(try? $0.get().map(\.sessionId), [session.sessionId]); checked.fulfill()
        }
        store.persistSessionCache(stale, scope: scope) {
            if case .failure(.cacheCleared) = $0 {} else { XCTFail("stale cache was allowed to return") }
            checked.fulfill()
        }
        let staleEvent = try RemoteSessionModelsTests.event(seq: "11", eventType: "message.deleted",
            payload: "{\"messageId\":\"1\",\"revision\":\"2\"}")
        store.persistSessionEvent(staleEvent, resultingCache: stale, scope: scope) {
            if case .failure(.cacheCleared) = $0 {} else { XCTFail("stale event was allowed to return") }
            checked.fulfill()
        }
        wait(for: [checked], timeout: 3)
        let repeatClear = expectation(description: "repeat clear is empty")
        store.maintainConversationCache(remove: true) {
            XCTAssertEqual(try? $0.get().bytes, 0); repeatClear.fulfill()
        }
        wait(for: [repeatClear], timeout: 3)
        let resynced = expectation(description: "fresh synchronization still persists")
        let fresh = try historySnapshot(ids: ["3", "4"], cursor: "older")
        store.replaceSessionSnapshot(fresh, scope: scope, preservingHistoryFrom: stale) { result in
            XCTAssertEqual(try? result.get().storageEpoch, store.conversationCacheEpoch)
            store.loadSessionCache(sessionId: session.sessionId, scope: scope) { loaded in
                XCTAssertEqual(try? loaded.get()?.messages, fresh.messages.items)
                resynced.fulfill()
            }
        }
        wait(for: [resynced], timeout: 3)
        // Recovery retains a readable original file, not just a dangling database entry.
        XCTAssertNoThrow(try recoveryAttachment.attachment())
    }

    func testPendingApprovalWithNullResolutionFieldsSurvivesReopenAndSnapshotRefresh() throws {
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let pending = try RemoteSessionModelsTests.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}",
            status: "pending", version: "1"
        )
        let base = try RemoteSessionModelsTests.snapshot()
        let snapshot = RemoteSessionSnapshot(
            session: base.session, snapshotSeq: base.snapshotSeq, messages: base.messages,
            tools: [], toolsNextCursor: nil, pendingApprovals: [pending], approvalsNextCursor: nil,
            pendingQuestions: [], questionsNextCursor: nil, serverTime: base.serverTime
        )

        var firstStore: RemoteStore? = RemoteStore(databaseURL: url)
        let persisted = expectation(description: "initial pending approval stored")
        firstStore?.replaceSessionSnapshot(snapshot, scope: scope) { result in
            switch result {
            case .success(let cache):
                XCTAssertEqual(cache.approvals, [pending])
            case .failure(let error):
                XCTFail("Expected initial snapshot store to succeed: \(error)")
            }
            persisted.fulfill()
        }
        wait(for: [persisted], timeout: 2)
        firstStore = nil

        let reopenedStore = RemoteStore(databaseURL: url)
        let loaded = expectation(description: "reopened cache loaded")
        reopenedStore.loadSessionCache(sessionId: base.session.sessionId, scope: scope) { result in
            switch result {
            case .success(let cache?):
                XCTAssertEqual(cache.approvals, [pending])
            case .success(nil):
                XCTFail("Expected cached session after reopen")
            case .failure(let error):
                XCTFail("Expected cache load to succeed after reopen: \(error)")
            }
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 2)

        let refreshed = expectation(description: "snapshot refresh after reopen")
        reopenedStore.replaceSessionSnapshot(snapshot, scope: scope) { result in
            switch result {
            case .success(let cache):
                XCTAssertEqual(cache.approvals, [pending])
            case .failure(let error):
                XCTFail("Expected snapshot refresh to succeed after reopen: \(error)")
            }
            refreshed.fulfill()
        }
        wait(for: [refreshed], timeout: 2)
    }

    func testLegacyAndCorruptStoredApprovalsRecoverOnLoadAndSnapshotRefresh() throws {
        let url = directoryURL.appendingPathComponent("remote-v1.sqlite")
        let scope = RemoteOwnerScope(userId: "user", scopeKey: "personal", mobileDeviceId: "phone")
        let base = try RemoteSessionModelsTests.snapshot()
        let pending = try RemoteSessionModelsTests.approval(
            resolution: "{\"phase\":\"idle\",\"source\":null,\"confirmedDecision\":null,\"confirmedAt\":null}",
            status: "pending", version: "1"
        )
        let snapshot = RemoteSessionSnapshot(
            session: base.session, snapshotSeq: base.snapshotSeq, messages: base.messages,
            tools: [], toolsNextCursor: nil, pendingApprovals: [pending], approvalsNextCursor: nil,
            pendingQuestions: [], questionsNextCursor: nil, serverTime: base.serverTime
        )

        var setupStore: RemoteStore? = RemoteStore(databaseURL: url)
        let seeded = expectation(description: "session seeded")
        setupStore?.replaceSessionSnapshot(snapshot, scope: scope) { result in
            if case .failure(let error) = result { XCTFail("Unexpected seed failure: \(error)") }
            seeded.fulfill()
        }
        wait(for: [seeded], timeout: 2)
        setupStore = nil

        // Overwrite remote_approvals with a legacy payload written before explicit nil encoding
        // (missing source/confirmedDecision/confirmedAt keys in resolution).
        let encoded = try JSONEncoder().encode(pending)
        var legacyRecord = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        legacyRecord["resolution"] = ["phase": "idle"]
        let legacyPendingData = try JSONSerialization.data(withJSONObject: legacyRecord)
        var database: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &database), SQLITE_OK)
        let legacyHex = legacyPendingData.map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(sqlite3_exec(
            database,
            "UPDATE remote_approvals SET payload = X'\(legacyHex)' WHERE namespace = '\(scope.namespaceKey)' AND session_id = '\(base.session.sessionId)' AND approval_id = 'approval-1'",
            nil, nil, nil
        ), SQLITE_OK)
        sqlite3_close(database)

        var legacyStore: RemoteStore? = RemoteStore(databaseURL: url)
        let legacyLoaded = expectation(description: "legacy approval cache loaded")
        legacyStore?.loadSessionCache(sessionId: base.session.sessionId, scope: scope) { result in
            switch result {
            case .success(let cache?):
                XCTAssertEqual(cache.approvals.count, 1)
                XCTAssertEqual(cache.approvals.first?.resolution?.phase, .idle)
                XCTAssertNil(cache.approvals.first?.resolution?.source)
            default:
                XCTFail("Expected legacy approval row to load cleanly: \(result)")
            }
            legacyLoaded.fulfill()
        }
        wait(for: [legacyLoaded], timeout: 2)
        legacyStore = nil

        // Also inject a genuinely corrupt approval row and verify snapshot replacement heals the cache.
        var corruptDB: OpaquePointer?
        XCTAssertEqual(sqlite3_open(url.path, &corruptDB), SQLITE_OK)
        let corruptHex = Data("not-json".utf8).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(sqlite3_exec(
            corruptDB,
            "INSERT INTO remote_approvals(namespace, session_id, approval_id, revision, payload) VALUES('\(scope.namespaceKey)', '\(base.session.sessionId)', 'corrupt-approval', '1', X'\(corruptHex)')",
            nil, nil, nil
        ), SQLITE_OK)
        sqlite3_close(corruptDB)

        let healingStore = RemoteStore(databaseURL: url)
        let healed = expectation(description: "corrupt row overwritten by snapshot")
        healingStore.replaceSessionSnapshot(snapshot, scope: scope) { result in
            switch result {
            case .success(let cache):
                XCTAssertEqual(cache.approvals, [pending])
            case .failure(let error):
                XCTFail("Expected snapshot refresh to heal corrupt approval row: \(error)")
            }
            healed.fulfill()
        }
        wait(for: [healed], timeout: 2)

        let reloaded = expectation(description: "healed cache reloads cleanly")
        healingStore.loadSessionCache(sessionId: base.session.sessionId, scope: scope) { result in
            switch result {
            case .success(let cache?):
                XCTAssertEqual(cache.approvals, [pending])
            default:
                XCTFail("Expected healed cache to reload cleanly: \(result)")
            }
            reloaded.fulfill()
        }
        wait(for: [reloaded], timeout: 2)
    }

    private func makeStore() -> RemoteStore {
        RemoteStore(databaseURL: directoryURL.appendingPathComponent("remote-v1.sqlite"))
    }

    private func storeSnapshot(_ ids: [String], scope: RemoteOwnerScope, store: RemoteStore) -> Bool {
        let completed = expectation(description: "snapshot stored")
        var succeeded = false
        store.replaceDeviceSnapshot(RemoteTestFixture.list(items: ids), scope: scope) { result in
            if case .success = result { succeeded = true }
            completed.fulfill()
        }
        wait(for: [completed], timeout: 1)
        return succeeded
    }

    private func deviceCount(scope: RemoteOwnerScope, store: RemoteStore) -> Int? {
        let inspected = expectation(description: "device count inspected")
        var count: Int?
        store.inspectDeviceCount(scope: scope) { result in
            count = try? result.get()
            inspected.fulfill()
        }
        wait(for: [inspected], timeout: 1)
        return count
    }

    private func schemaVersion(store: RemoteStore) -> Int32? {
        let inspected = expectation(description: "schema version inspected")
        var version: Int32?
        store.inspectSchema { result in
            version = try? result.get().0
            inspected.fulfill()
        }
        wait(for: [inspected], timeout: 1)
        return version
    }

    private static func assertSuccess(
        _ result: Result<Void, RemoteStoreError>,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        if case .failure(let error) = result {
            XCTFail("Expected success, received \(error)", file: file, line: line)
        }
    }
}
