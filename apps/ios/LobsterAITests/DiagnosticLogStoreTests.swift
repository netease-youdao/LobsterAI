import Foundation
import XCTest

final class DiagnosticLogStoreTests: XCTestCase {
    private var root: URL!
    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("diagnostic-tests-\(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try FileManager.default.removeItem(at: root) }

    func testArtifactDiagnosticFieldsExcludePathsAndUnboundedValues() {
        XCTAssertEqual(DiagnosticLog.artifactField(nil), "none")
        XCTAssertEqual(DiagnosticLog.artifactField(""), "none")
        XCTAssertEqual(DiagnosticLog.artifactField("desktop_only"), "desktop_only")
        XCTAssertEqual(DiagnosticLog.artifactField("FILE_SOURCE_CHANGED"), "FILE_SOURCE_CHANGED")
        XCTAssertEqual(DiagnosticLog.artifactField("a12-b34"), "a12-b34")
        for value in ["/private/customer.pdf", "private.pdf", "reason\nforged=true", "Bearer secret", String(repeating: "x", count: 65)] {
            XCTAssertEqual(DiagnosticLog.artifactField(value), "invalid")
        }
    }

    func testArtifactStatusSurvivesPersistedLogPrivacyFiltering() throws {
        let log = store()
        let line = "artifact_block session=1234abcd msg_ref=5678abcd artifact=9012abcd availability=ready reason=none has_version=true"
        log.record(line, category: .remote)
        let archive = try export(log)
        let data = try XCTUnwrap(try entries(archive)["remote-list-current.log"])
        let persisted = try XCTUnwrap(String(data: data, encoding: .utf8))
        XCTAssertTrue(persisted.contains(line))
        XCTAssertFalse(persisted.contains("[REDACTED]"))
        XCTAssertTrue(DiagnosticPrivacy.event("message=private user text availability=ready").contains("[REDACTED]"))
        try archive.remove()
    }

    private func store(policy: DiagnosticLogStore.Policy = .init()) -> DiagnosticLogStore {
        DiagnosticLogStore(directory: root.appendingPathComponent("logs"), policy: policy)
    }

    func testBadgeCountsClearResultsAndPermissionStateSurviveLogExport() throws {
        let log = store()
        let lines = [
            "session_badge settings auth_status=2 badge_setting=2",
            "session_badge write_started id=badge-write-1 operation=set count=6 app_state=2",
            "session_badge write_finished id=badge-write-2 operation=clear count=0 result=success clear_result=success error_code=0 confirmation=system_callback"
        ]
        lines.forEach { log.record($0, category: .remote) }
        let archive = try export(log)
        defer { try? archive.remove() }
        let data = try XCTUnwrap(try entries(archive)["remote-list-current.log"])
        let persisted = try XCTUnwrap(String(data: data, encoding: .utf8))
        for line in lines { XCTAssertTrue(persisted.contains(line)) }
        // Preserve credential redaction; only the safe permission-state field was renamed.
        XCTAssertFalse(DiagnosticPrivacy.event("authorization=Bearer private-value").contains("private-value"))
    }
    private func export(_ store: DiagnosticLogStore) throws -> DiagnosticArchive {
        let done = expectation(description: "export completes")
        var result: Result<DiagnosticArchive, Error>?
        store.export(metadata: ["build": "test"], temporaryRoot: root) {
            result = $0
            XCTAssertFalse(Thread.isMainThread)
            done.fulfill()
        }
        wait(for: [done], timeout: 10)
        return try XCTUnwrap(result).get()
    }

    // Read STORE entries to assert captured contents. The regression script also verifies
    // the complete archive/central-directory/CRC using Python's independent ZIP reader.
    private func entries(_ archive: DiagnosticArchive) throws -> [String: Data] {
        let bytes = [UInt8](try Data(contentsOf: archive.url))
        func value(_ offset: Int, _ count: Int) -> Int {
            (0..<count).reduce(0) { $0 | Int(bytes[offset + $1]) << ($1 * 8) }
        }
        var offset = 0
        var result: [String: Data] = [:]
        while offset + 30 <= bytes.count, value(offset, 4) == 0x04034b50 {
            let size = value(offset + 18, 4)
            let nameLength = value(offset + 26, 2)
            let extra = value(offset + 28, 2)
            let start = offset + 30 + nameLength + extra
            guard start + size <= bytes.count else { throw DiagnosticExportError.invalidArchive }
            let name = String(decoding: bytes[(offset + 30)..<(offset + 30 + nameLength)], as: UTF8.self)
            result[name] = Data(bytes[start..<(start + size)])
            offset = start + size
        }
        return result
    }

    func testExportDrainsQueuedWritesAndIncludesCoverageManifest() throws {
        let store = store()
        store.record("before_export marker=1", category: .app)
        store.record("before_export marker=2", category: .remote)
        let archive = try export(store)
        let files = try entries(archive)
        XCTAssertTrue(String(decoding: try XCTUnwrap(files["app-current.log"]), as: UTF8.self).contains("marker=1"))
        XCTAssertTrue(String(decoding: try XCTUnwrap(files["remote-list-current.log"]), as: UTF8.self).contains("marker=2"))
        let manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(files["manifest.json"])) as? [String: Any])
        XCTAssertEqual(manifest["writeFailuresThisRun"] as? Int, 0)
        XCTAssertEqual((manifest["files"] as? [[String: Any]])?.count, 2)
        XCTAssertNotEqual((manifest["files"] as? [[String: Any]])?.first?["firstEventTime"] as? String, "unknown")
        try archive.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: archive.url.path))
    }

    func testRotationBoundsDiskAndKeepsLatestEvent() throws {
        var policy = DiagnosticLogStore.Policy()
        policy.fileBytes = 512
        policy.filesPerCategory = 3
        let store = store(policy: policy)
        for index in 0..<60 { store.record("marker=\(index) " + String(repeating: "a", count: 120), category: .remote, synchronous: true) }
        let files = try entries(export(store))
        let logs = files.filter { $0.key.hasSuffix(".log") }
        XCTAssertEqual(logs.count, 3)
        XCTAssertTrue(logs.values.allSatisfy { $0.count <= 512 })
        XCTAssertTrue(String(decoding: try XCTUnwrap(logs["remote-list-current.log"]), as: UTF8.self).contains("marker=59"))
    }

    func testExpiredFilesArePrunedAndUnrelatedFilesExcluded() throws {
        let store = store()
        store.record("old", category: .remote, synchronous: true)
        let logs = root.appendingPathComponent("logs")
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -8 * 86400)],
                                             ofItemAtPath: logs.appendingPathComponent("remote-list-current.log").path)
        try Data("secret database".utf8).write(to: logs.appendingPathComponent("account.sqlite"))
        store.record("fresh", category: .app, synchronous: true)
        let files = try entries(export(store))
        XCTAssertNil(files["remote-list-current.log"])
        XCTAssertNil(files["account.sqlite"])
        XCTAssertNotNil(files["app-current.log"])
    }

    func testSnapshotIsImmutableAfterMoreWrites() throws {
        let store = store()
        store.record("marker=before", category: .app)
        let archive = try export(store)
        let before = try Data(contentsOf: archive.url)
        store.record("marker=after", category: .app, synchronous: true)
        XCTAssertEqual(try Data(contentsOf: archive.url), before)
        XCTAssertFalse(String(decoding: try XCTUnwrap(entries(archive)["app-current.log"]), as: UTF8.self).contains("marker=after"))
    }

    func testConcurrentWritersKeepCompleteUniqueLinesAndExportsAreIndependent() throws {
        let store = store()
        DispatchQueue.concurrentPerform(iterations: 100) { index in
            store.record("concurrent=\(index)", category: .app, synchronous: true)
        }
        let files = try entries(export(store))
        let lines = String(decoding: try XCTUnwrap(files["app-current.log"]), as: UTF8.self).split(separator: "\n")
        XCTAssertEqual(lines.count, 100)
        XCTAssertTrue(lines.allSatisfy { $0.hasPrefix("time=") && $0.contains("concurrent=") })
        let sequences = lines.compactMap { line in line.split(separator: " ").first { $0.hasPrefix("seq=") } }
        XCTAssertEqual(Set(sequences).count, 100)
        let first = try export(store)
        let second = try export(store)
        XCTAssertNotEqual(first.url, second.url)
        try first.remove()
        XCTAssertTrue(FileManager.default.fileExists(atPath: second.url.path))
    }

    func testExportCanSnapshotWhileWritesContinue() throws {
        let store = store()
        store.record("seed", category: .app, synchronous: true)
        let writer = expectation(description: "writer completes")
        DispatchQueue.global().async {
            for index in 0..<200 { store.record("concurrent=\(index)", category: .app, synchronous: true) }
            writer.fulfill()
        }
        let archive = try export(store)
        let snapshot = try Data(contentsOf: archive.url)
        wait(for: [writer], timeout: 10)
        XCTAssertEqual(try Data(contentsOf: archive.url), snapshot)
        let latest = try entries(export(store))
        XCTAssertTrue(String(decoding: try XCTUnwrap(latest["app-current.log"]), as: UTF8.self).contains("concurrent=199"))
    }

    func testAsyncOverloadIsAccountedForInsteadOfGrowingWithoutLimit() throws {
        var policy = DiagnosticLogStore.Policy()
        policy.pendingWrites = 1
        let store = store(policy: policy)
        for index in 0..<1000 { store.record("burst=\(index)", category: .app) }
        store.record("barrier", category: .app, synchronous: true)
        let files = try entries(export(store))
        let manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(files["manifest.json"])) as? [String: Any])
        let dropped = try XCTUnwrap(manifest["droppedEventsThisRun"] as? Int)
        let lines = String(decoding: try XCTUnwrap(files["app-current.log"]), as: UTF8.self).split(separator: "\n")
        XCTAssertGreaterThan(dropped, 0)
        XCTAssertEqual(lines.count + dropped, 1001)
    }

    func testAbandonedExportsAreRemovedWithoutDeletingFreshExports() throws {
        let store = store()
        store.record("seed", category: .app, synchronous: true)
        let old = try export(store)
        let fresh = try export(store)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -25 * 3600)],
                                             ofItemAtPath: old.url.deletingLastPathComponent().path)
        _ = try export(store)
        XCTAssertFalse(FileManager.default.fileExists(atPath: old.url.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: fresh.url.path))
    }

    func testMissingAndUnavailableLogsFailWithoutLeavingArchives() throws {
        XCTAssertThrowsError(try export(store()))
        XCTAssertThrowsError(try export(DiagnosticLogStore(directory: nil)))
        let invalid = root.appendingPathComponent("not-a-directory")
        try Data([1]).write(to: invalid)
        let store = DiagnosticLogStore(directory: invalid)
        store.record("ignored failure", category: .app, synchronous: true)
        XCTAssertThrowsError(try export(store))
        let exports = root.appendingPathComponent("LobsterDiagnosticExports")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: exports.path).count, 0)
    }

    func testSymlinkAndOversizeFilesAreReportedWithoutReadingTheirContents() throws {
        let store = store()
        store.record("safe", category: .app, synchronous: true)
        let privateFile = root.appendingPathComponent("private.txt")
        try Data("sensitive-sentinel".utf8).write(to: privateFile)
        let logs = root.appendingPathComponent("logs")
        try FileManager.default.createSymbolicLink(at: logs.appendingPathComponent("remote-list-current.log"), withDestinationURL: privateFile)
        try Data(repeating: 1, count: 512 * 1024 + 1).write(to: logs.appendingPathComponent("apple-iap-current.log"))
        let archive = try export(store)
        let files = try entries(archive)
        XCTAssertNil(files["remote-list-current.log"])
        XCTAssertNil(files["apple-iap-current.log"])
        let manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(files["manifest.json"])) as? [String: Any])
        XCTAssertEqual((manifest["unavailableFiles"] as? [String])?.count, 2)
        XCTAssertFalse(String(decoding: try Data(contentsOf: archive.url), as: UTF8.self).contains("sensitive-sentinel"))
    }

    func testNewlinesAreFlattenedAndHotPathEventsAreAggregated() throws {
        let store = store()
        store.record("first\nforged\rline", category: .app, synchronous: true)
        for _ in 0..<100 { store.sampled("received", key: .socketFrame) }
        let files = try entries(export(store))
        XCTAssertEqual(String(decoding: try XCTUnwrap(files["app-current.log"]), as: UTF8.self).split(separator: "\n").count, 1)
        XCTAssertEqual(String(decoding: try XCTUnwrap(files["remote-list-current.log"]), as: UTF8.self).split(separator: "\n").count, 1)
        let manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(files["manifest.json"])) as? [String: Any])
        XCTAssertEqual((manifest["sampledEventTotalsThisRun"] as? [String: Int])?["socketFrame"], 100)
    }

    func testErrorSummaryDoesNotIncludeDescriptionsOrUserInfo() {
        let error = NSError(domain: "sensitive-domain", code: 1, userInfo: [NSLocalizedDescriptionKey: "secret-token"])
        let result: Result<Void, Error> = .failure(error)
        XCTAssertEqual(DiagnosticLog.outcome(result), "failure_NSError")
    }

    func testZipRejectsPathsAndExcessiveInputs() {
        let destination = root.appendingPathComponent("bad.zip")
        XCTAssertThrowsError(try DiagnosticZIP.write(entries: [("../secret", Data())], to: destination))
        XCTAssertThrowsError(try DiagnosticZIP.write(entries: [("log", Data(repeating: 0, count: 512 * 1024 + 1))], to: destination))
        XCTAssertFalse(FileManager.default.fileExists(atPath: destination.path))
    }

    func testAccountBoundaryRemovesEveryCategoryAndNeverExportsOwnerMarker() throws {
        let store = DiagnosticLogStore(directory: root.appendingPathComponent("logs"), requiresAccountScope: true)
        store.configureAccount("private-account-A")
        for category in DiagnosticCategory.allCases {
            store.record("old_account_event", category: category, synchronous: true)
        }
        store.configureAccount("private-account-B")
        store.record("new_account_event status=200", category: .app, synchronous: true)
        let archive = try export(store)
        let files = try entries(archive)
        let text = String(decoding: try Data(contentsOf: archive.url), as: UTF8.self)
        XCTAssertTrue(text.contains("new_account_event"))
        XCTAssertFalse(text.contains("old_account_event"))
        XCTAssertFalse(text.contains("private-account"))
        XCTAssertNil(files["scope.json"])
        XCTAssertNil(files["apple-iap-current.log"])
        XCTAssertNil(files["remote-list-current.log"])
        let marker = try String(contentsOf: root.appendingPathComponent("logs/scope.json"), encoding: .utf8)
        XCTAssertFalse(marker.contains("private-account"))
    }

    func testSameAccountSurvivesRelaunchButLogoutAndReturnDoNotRestoreOldLogs() throws {
        let directory = root.appendingPathComponent("logs")
        let first = DiagnosticLogStore(directory: directory, requiresAccountScope: true)
        first.configureAccount("account-A")
        first.record("retained_event", category: .app, synchronous: true)
        let next = DiagnosticLogStore(directory: directory, requiresAccountScope: true)
        next.configureAccount("account-A")
        next.record("next_launch", category: .app, synchronous: true)
        let text = String(decoding: try XCTUnwrap(entries(export(next))["app-current.log"]), as: UTF8.self)
        XCTAssertTrue(text.contains("retained_event"))
        next.configureAccount(nil)
        next.record("signed_out_event", category: .app, synchronous: true)
        next.configureAccount("account-A")
        next.record("signed_in_again", category: .app, synchronous: true)
        let final = String(decoding: try XCTUnwrap(entries(export(next))["app-current.log"]), as: UTF8.self)
        XCTAssertTrue(final.contains("signed_in_again"))
        XCTAssertFalse(final.contains("retained_event"))
        XCTAssertFalse(final.contains("signed_out_event"))
    }

    func testQueuedOldAccountWritesCannotRepopulateFilesAfterBoundary() throws {
        let store = DiagnosticLogStore(directory: root.appendingPathComponent("logs"), requiresAccountScope: true)
        store.configureAccount("account-A")
        for index in 0..<200 { store.record("old_account_pending index=\(index)", category: .remote) }
        store.configureAccount("account-B")
        store.record("new_account_only", category: .remote, synchronous: true)
        let text = String(decoding: try XCTUnwrap(entries(export(store))["remote-list-current.log"]), as: UTF8.self)
        XCTAssertTrue(text.contains("new_account_only"))
        XCTAssertFalse(text.contains("old_account_pending"))
    }

    func testLegacyAndCorruptScopeFilesAreDiscardedBeforeFirstAccountExport() throws {
        let legacy = store()
        legacy.record("unowned_legacy_event", category: .app, synchronous: true)
        let directory = root.appendingPathComponent("logs")
        try Data("corrupt marker".utf8).write(to: directory.appendingPathComponent("scope.json"))
        let scoped = DiagnosticLogStore(directory: directory, requiresAccountScope: true)
        XCTAssertThrowsError(try export(scoped))
        scoped.record("before_account_known", category: .app, synchronous: true)
        scoped.configureAccount("account-A")
        scoped.record("safe_event", category: .app, synchronous: true)
        let text = String(decoding: try XCTUnwrap(entries(export(scoped))["app-current.log"]), as: UTF8.self)
        XCTAssertFalse(text.contains("unowned_legacy_event"))
        XCTAssertFalse(text.contains("before_account_known"))
        XCTAssertTrue(text.contains("safe_event"))
    }

    func testFailedAccountPreparationCannotExportOrAppendToOldFiles() throws {
        let legacy = store()
        legacy.record("legacy", category: .app, synchronous: true)
        let directory = root.appendingPathComponent("logs")
        // An invalid marker target makes atomic marker persistence fail.
        try FileManager.default.createDirectory(at: directory.appendingPathComponent("scope.json"), withIntermediateDirectories: false)
        let scoped = DiagnosticLogStore(directory: directory, requiresAccountScope: true)
        scoped.configureAccount("account-A")
        scoped.record("must_not_write", category: .app, synchronous: true)
        XCTAssertThrowsError(try export(scoped))
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("app-current.log").path))
    }

    func testSensitiveValuesAreRemovedAtWriteAndExportWhileDiagnosticsSurvive() throws {
        let store = store()
        let request = UUID().uuidString
        store.record("http_response request=\(request) path=/api/remote/v1/devices/:id status=200 duration_ms=42", category: .app, synchronous: true)
        let inputs = [
            "event access_token=TOKEN_SENTINEL status=200",
            "event Authorization: Bearer HEADER_SENTINEL",
            "event body=\nPRIVATE_MULTILINE_CONTENT",
            #"event {"refreshToken":"JSON_SENTINEL"}"#,
            "event receipt=RECEIPT_SENTINEL",
            "event effectivePlanName=\"PRIVATE_PLAN_NAME\"",
            "event ownerKey=ACCOUNT_SENTINEL",
            "event link=https://example.test/private?token=URL_SENTINEL",
            "event location=/Users/private-user/private-file",
            "event contact=user@example.test phone=13812345678",
            "event jwt=eyJhbGciOiJub25lIn0.eyJzdWIiOiJzZWNyZXQifQ.signature"
        ]
        for input in inputs { store.record(input, category: .app, synchronous: true) }
        let raw = try String(contentsOf: root.appendingPathComponent("logs/app-current.log"), encoding: .utf8)
        for secret in ["TOKEN_SENTINEL", "HEADER_SENTINEL", "PRIVATE_MULTILINE_CONTENT", "JSON_SENTINEL", "RECEIPT_SENTINEL", "PRIVATE_PLAN_NAME", "ACCOUNT_SENTINEL", "URL_SENTINEL", "private-user", "user@example.test", "13812345678", "eyJhbGci"] {
            XCTAssertFalse(raw.contains(secret), secret)
        }
        XCTAssertTrue(raw.contains("request=\(request)"))
        XCTAssertTrue(raw.contains("status=200 duration_ms=42"))
        // Simulate a retained file written by an older build that lacked the sink guard.
        try Data("time=1 legacy password=OLD_SECRET\n".utf8).write(to: root.appendingPathComponent("logs/remote-list-current.log"))
        let archive = try export(store)
        XCTAssertFalse(String(decoding: try Data(contentsOf: archive.url), as: UTF8.self).contains("OLD_SECRET"))
    }

    func testExportMetadataRejectsUnapprovedFieldsAndSensitiveValues() throws {
        let filtered = DiagnosticPrivacy.metadata(["build": "6", "platform": "ios", "deviceModel": "iPhone14,8", "owner": "private-account", "token": "secret", "environment": "https://private.test", "osVersion": "user@example.test"])
        XCTAssertEqual(filtered, ["build": "6", "platform": "ios", "deviceModel": "iPhone14,8"])
    }

    func testRedactionExpansionKeepsArchiveBoundedAndCompleteRecentLines() throws {
        var policy = DiagnosticLogStore.Policy(); policy.fileBytes = 256
        let store = store(policy: policy)
        store.record("seed", category: .app, synchronous: true)
        let legacy = String(repeating: "time=1 token=x\n", count: 16) + "time=2 latest\n"
        XCTAssertLessThan(legacy.utf8.count, 256)
        try Data(legacy.utf8).write(to: root.appendingPathComponent("logs/app-current.log"))
        let data = try XCTUnwrap(entries(export(store))["app-current.log"])
        XCTAssertLessThanOrEqual(data.count, 256)
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertTrue(text.hasPrefix("time=")); XCTAssertTrue(text.hasSuffix("time=2 latest\n"))
        XCTAssertFalse(text.contains("token=x"))
    }
}
