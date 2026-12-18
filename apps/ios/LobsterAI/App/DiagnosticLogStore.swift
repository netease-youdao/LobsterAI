import Foundation
import os.log
import CryptoKit

enum DiagnosticCategory: String, CaseIterable {
    case app
    case remote = "remote-list"
    case purchase = "apple-iap"
}

enum DiagnosticSample: String { case socketFrame, sessionReceive, sessionApply, sessionDrop }

/// File logging is best effort. Never pass bodies, credentials, filenames or error descriptions.
enum DiagnosticLog {
    static let store = DiagnosticLogStore(directory: defaultDirectory, requiresAccountScope: true)

    private static var defaultDirectory: URL? {
        #if REMOTE_UNIT_TESTS
        return nil
        #else
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
            .first?.appendingPathComponent("Diagnostics", isDirectory: true)
        #endif
    }

    static func record(_ event: String, category: DiagnosticCategory = .app) {
        store.record(event, category: category)
    }

    /// Only bounded protocol tokens belong in persisted artifact diagnostics.
    static func artifactField(_ value: String?) -> String {
        guard let value, !value.isEmpty else { return "none" }
        guard value.utf8.count <= 64, value.unicodeScalars.allSatisfy({
            (48...57).contains($0.value) || (65...90).contains($0.value)
                || (97...122).contains($0.value) || $0.value == 45 || $0.value == 95
        }) else { return "invalid" }
        return value
    }

    static func configureAccount(_ owner: String?) { store.configureAccount(owner) }

    static func sampled(_ event: String, key: DiagnosticSample) {
        store.sampled(event, key: key)
    }

    static func outcome<Value, Failure: Error>(_ result: Result<Value, Failure>) -> String {
        switch result {
        case .success: return "success"
        case .failure(let error):
            if let urlError = error as? URLError { return "transport_\(urlError.code.rawValue)" }
            return "failure_\(String(describing: type(of: error as Any)))"
        }
    }
}

struct DiagnosticArchive {
    let url: URL
    private let release: () -> Void
    fileprivate init(url: URL, release: @escaping () -> Void = {}) { self.url = url; self.release = release }
    /// Call after sharing/uploading, including cancellation. Exports abandoned by a terminated
    /// process are removed on a subsequent export after 24 hours.
    func remove() throws {
        defer { release() }
        try FileManager.default.removeItem(at: url.deletingLastPathComponent())
    }
}

enum DiagnosticExportError: Error {
    case unavailable
    case busy
    case noLogs
    case invalidArchive
}

final class DiagnosticLogStore {
    struct Policy {
        var fileBytes = 512 * 1_024
        var filesPerCategory = 4
        var retention: TimeInterval = 7 * 24 * 60 * 60
        var pendingWrites = 256
    }

    private let systemLog = OSLog(subsystem: Bundle.main.bundleIdentifier ?? "com.example.lobsterai", category: "Renderer")
    private let directory: URL?
    private let policy: Policy
    private let queue = DispatchQueue(label: "com.lobsterai.diagnostics.files", qos: .utility)
    private let exportQueue = DispatchQueue(label: "com.lobsterai.diagnostics.export", qos: .utility)
    private let admission = NSLock()
    private var activeExports = Set<UUID>() // admission lock; retained through upload/share
    private var pending = 0
    private var dropped = 0
    private var samples: [DiagnosticSample: (time: TimeInterval, count: Int)] = [:]
    private var failures = 0 // file queue only
    private var sequence = 0
    private let run = UUID().uuidString
    private var lastPrune = Date.distantPast
    private var directoryPrepared = false
    private let requiresAccountScope: Bool
    private var scopeReady: Bool // file queue only; failed preparation disables writes and exports
    private var scopeGeneration = UUID() // admission lock
    private var configuredOwner: String? // memory only; never written to a log
    private var hasConfiguredOwner = false

    init(directory: URL?, policy: Policy = Policy(), requiresAccountScope: Bool = false) {
        self.directory = directory
        self.requiresAccountScope = requiresAccountScope
        scopeReady = !requiresAccountScope
        var bounded = policy
        bounded.fileBytes = max(256, min(policy.fileBytes, 512 * 1_024))
        bounded.filesPerCategory = max(2, min(policy.filesPerCategory, 4))
        bounded.pendingWrites = max(1, min(policy.pendingWrites, 256))
        bounded.retention = max(1, min(policy.retention, 7 * 24 * 60 * 60))
        self.policy = bounded
    }

    /// Serialize the boundary before new-account events, without disk IO on the login thread.
    /// Only the current account's files are retained. A salted local marker preserves them
    /// across relaunches without storing an account identifier or exporting its fingerprint.
    func configureAccount(_ owner: String?) {
        guard requiresAccountScope, directory != nil else { return }
        admission.lock()
        defer { admission.unlock() }
        guard !hasConfiguredOwner || configuredOwner != owner else { return }
        hasConfiguredOwner = true
        configuredOwner = owner
        scopeGeneration = UUID()
        samples.removeAll(); dropped = 0
        queue.async { self.prepareScope(owner) }
    }

    private struct ScopeMarker: Codable {
        let version: Int
        let salt: String
        let fingerprint: String
    }

    private func prepareScope(_ owner: String?) {
        scopeReady = false
        guard let directory else { return }
        do {
            try Self.prepareDirectory(directory)
            let markerURL = directory.appendingPathComponent("scope.json")
            let values = try? markerURL.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            let previous: ScopeMarker?
            if values?.isRegularFile == true, values?.isSymbolicLink != true,
               (values?.fileSize ?? Int.max) <= 1024, let data = try? Data(contentsOf: markerURL) {
                previous = try? JSONDecoder().decode(ScopeMarker.self, from: data)
            } else { previous = nil }
            let salt = previous.flatMap { UUID(uuidString: $0.salt) }?.uuidString ?? UUID().uuidString
            let identity = owner.map { "account:\($0)" } ?? "signed-out"
            let fingerprint = SHA256.hash(data: Data((salt + "|" + identity).utf8)).map { String(format: "%02x", $0) }.joined()
            if previous?.version != 1 || previous?.fingerprint != fingerprint {
                // Also removes legacy files whose account cannot be established.
                for category in DiagnosticCategory.allCases {
                    for index in 0..<4 {
                        let file = directory.appendingPathComponent(name(category, index))
                        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
                    }
                }
                try Self.protectedWrite(JSONEncoder().encode(ScopeMarker(version: 1, salt: salt, fingerprint: fingerprint)), to: markerURL)
                failures = 0; sequence = 0; lastPrune = .distantPast
            }
            directoryPrepared = true
            scopeReady = true
        } catch {
            failures += 1 // Fail closed: never append to or export an uncertain account's files.
        }
    }

    private func currentScope() -> UUID {
        admission.lock(); defer { admission.unlock() }
        return scopeGeneration
    }

    /// Aggregate hot-path events, at most one entry per key per five seconds.
    func sampled(_ event: String, key: DiagnosticSample) {
        guard directory != nil else { return }
        let now = ProcessInfo.processInfo.systemUptime
        admission.lock()
        let previous = samples[key]
        let count = (previous?.count ?? 0) + 1
        let shouldWrite = previous == nil || now - previous!.time >= 5
        samples[key] = (shouldWrite ? now : previous!.time, count)
        admission.unlock()
        if shouldWrite { record("sample=\(key.rawValue) total=\(count) \(event)", category: .remote) }
    }

    func record(_ event: String, category: DiagnosticCategory, synchronous: Bool = false) {
        guard directory != nil else { return }
        let stamp = currentScope()
        // Bound both memory and disk usage. Keep each event on one line.
        let flattened = String(event.prefix(4_096)).unicodeScalars.map {
            CharacterSet.controlCharacters.contains($0) ? " " : String($0)
        }.joined()
        let event = String(DiagnosticPrivacy.event(flattened).prefix(1_024))
        let timestamp = Date()
        let uptime = ProcessInfo.processInfo.systemUptime
        let main = Thread.isMainThread
        if synchronous {
            // Preserve the pre-existing crash breadcrumbs' synchronous persistence semantics.
            queue.sync {
                guard stamp == currentScope() else { return }
                write(event, category: category, date: timestamp, uptime: uptime, main: main)
            }
            return
        }
        admission.lock()
        guard pending < policy.pendingWrites else {
            dropped += 1
            admission.unlock()
            return
        }
        pending += 1
        admission.unlock()
        queue.async {
            if stamp == self.currentScope() {
                self.write(event, category: category, date: timestamp, uptime: uptime, main: main)
            }
            self.admission.lock()
            self.pending -= 1
            self.admission.unlock()
        }
    }

    /// Completion runs off-main. The barrier includes all writes admitted before export.
    /// Metadata must be an explicit allowlist of non-sensitive environment fields.
    func export(metadata: [String: String], temporaryRoot: URL = FileManager.default.temporaryDirectory,
                completion: @escaping (Result<DiagnosticArchive, Error>) -> Void) {
        let stamp = currentScope()
        let exportID = UUID()
        admission.lock(); activeExports.insert(exportID); admission.unlock()
        let release = { [self] in
            admission.lock(); activeExports.remove(exportID); admission.unlock()
        }
        exportQueue.async {
            var staging: URL?
            do {
                let root = temporaryRoot.appendingPathComponent("LobsterDiagnosticExports", isDirectory: true)
                try Self.prepareDirectory(root)
                self.removeAbandonedExports(in: root)
                let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try Self.prepareDirectory(folder)
                staging = folder
                let entries = try self.queue.sync {
                    guard stamp == self.currentScope() else { throw DiagnosticExportError.unavailable }
                    return try self.snapshot(metadata: DiagnosticPrivacy.metadata(metadata))
                }
                let url = folder.appendingPathComponent("diagnostics.zip")
                try DiagnosticZIP.write(entries: entries, to: url)
                guard stamp == self.currentScope() else { throw DiagnosticExportError.unavailable }
                completion(.success(DiagnosticArchive(url: url, release: release)))
            } catch {
                release()
                if let staging { try? FileManager.default.removeItem(at: staging) }
                completion(.failure(error))
            }
        }
    }

    /// Statistics/deletion use the writer queue; scope marker and system logs are untouched.
    /// Exports hold a lease until the consumer finishes sharing or uploading.
    func maintain(remove: Bool, completion: @escaping (Result<Int64, Error>) -> Void) {
        let stamp = currentScope()
        queue.async {
            completion(Result {
                guard let directory = self.directory, self.scopeReady,
                      stamp == self.currentScope() else { throw DiagnosticExportError.unavailable }
                self.admission.lock()
                defer { self.admission.unlock() }
                if remove && !self.activeExports.isEmpty { throw DiagnosticExportError.busy }
                var bytes: Int64 = 0
                for category in DiagnosticCategory.allCases {
                    for index in 0..<self.policy.filesPerCategory {
                        let url = directory.appendingPathComponent(self.name(category, index))
                        guard FileManager.default.fileExists(atPath: url.path) else { continue }
                        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                        guard values.isRegularFile == true, values.isSymbolicLink != true else {
                            throw DiagnosticExportError.unavailable
                        }
                        if remove { try FileManager.default.removeItem(at: url) }
                        bytes += Int64(values.fileSize ?? 0)
                    }
                }
                return bytes
            })
        }
    }

    private func name(_ category: DiagnosticCategory, _ index: Int) -> String {
        let suffix = index == 0 ? "current" : index == 1 ? "previous" : String(index)
        return "\(category.rawValue)-\(suffix).log"
    }

    private func write(_ event: String, category: DiagnosticCategory, date: Date, uptime: TimeInterval, main: Bool) {
        guard let directory, scopeReady else { return }
        sequence += 1
        let prefix = "time=\(date.timeIntervalSince1970) uptime=\(uptime) run=\(run) seq=\(sequence) main=\(main) "
        os_log("%{public}@", log: systemLog, type: .default, prefix + event)
        do {
            if !directoryPrepared {
                try Self.prepareDirectory(directory)
                directoryPrepared = true
            }
            if date.timeIntervalSince(lastPrune) >= 60 * 60 {
                try prune(at: date)
                lastPrune = date
            }
            var data = Data((prefix + event + "\n").utf8)
            if data.count > policy.fileBytes {
                data = Data((prefix + "event_omitted reason=size_limit\n").utf8)
            }
            let current = directory.appendingPathComponent(name(category, 0))
            let values = try? current.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
            if let values, values.isSymbolicLink == true || values.isRegularFile != true {
                throw DiagnosticExportError.unavailable
            }
            if (values?.fileSize ?? 0) + data.count > policy.fileBytes {
                for index in stride(from: policy.filesPerCategory - 1, through: 1, by: -1) {
                    let destination = directory.appendingPathComponent(name(category, index))
                    if FileManager.default.fileExists(atPath: destination.path) {
                        try FileManager.default.removeItem(at: destination)
                    }
                    let source = directory.appendingPathComponent(name(category, index - 1))
                    if FileManager.default.fileExists(atPath: source.path) {
                        try FileManager.default.moveItem(at: source, to: destination)
                    }
                }
            }
            if !FileManager.default.fileExists(atPath: current.path) {
                try Self.protectedWrite(data, to: current)
            } else {
                let handle = try FileHandle(forWritingTo: current)
                defer { try? handle.close() }
                try handle.seekToEnd()
                try handle.write(contentsOf: data)
            }
        } catch {
            failures += 1
            directoryPrepared = false
            if failures == 1 { os_log("Diagnostic file unavailable", log: systemLog, type: .error) }
        }
    }

    private func prune(at date: Date) throws {
        guard let directory else { return }
        for category in DiagnosticCategory.allCases {
            for index in 0..<policy.filesPerCategory {
                let url = directory.appendingPathComponent(name(category, index))
                let values = try? url.resourceValues(forKeys: [.creationDateKey, .contentModificationDateKey])
                let oldest = [values?.creationDate, values?.contentModificationDate].compactMap { $0 }.min()
                if let oldest, date.timeIntervalSince(oldest) > policy.retention {
                    try FileManager.default.removeItem(at: url)
                }
            }
        }
    }

    private func snapshot(metadata: [String: String]) throws -> [(String, Data)] {
        guard let directory, scopeReady else { throw DiagnosticExportError.unavailable }
        try prune(at: Date())
        var entries: [(String, Data)] = []
        var unavailable: [String] = []
        var files: [[String: Any]] = []
        for category in DiagnosticCategory.allCases {
            for index in 0..<policy.filesPerCategory {
                let filename = name(category, index)
                let url = directory.appendingPathComponent(filename)
                guard FileManager.default.fileExists(atPath: url.path) else { continue }
                do {
                    let values = try url.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
                    guard values.isRegularFile == true, values.isSymbolicLink != true,
                          let size = values.fileSize, size <= policy.fileBytes else {
                        throw DiagnosticExportError.unavailable
                    }
                    let original = try Data(contentsOf: url)
                    // Defense in depth for files retained from earlier app versions.
                    var data = Data(DiagnosticPrivacy.event(String(decoding: original, as: UTF8.self)).utf8)
                    if data.count > policy.fileBytes {
                        // Replacements can be longer than a short secret. Keep complete recent
                        // lines within the ZIP entry budget rather than fail the entire export.
                        let tail = data.suffix(policy.fileBytes)
                        data = tail.firstIndex(of: 10).map { Data(tail.suffix(from: tail.index(after: $0))) } ?? Data()
                    }
                    guard !data.isEmpty else { continue }
                    entries.append((filename, data))
                    let lines = String(decoding: data, as: UTF8.self).split(separator: "\n")
                    files.append(["name": filename, "bytes": data.count,
                                  "firstEventTime": Self.eventTime(lines.first),
                                  "lastEventTime": Self.eventTime(lines.last)])
                } catch { unavailable.append(filename) }
            }
        }
        guard !entries.isEmpty else { throw DiagnosticExportError.noLogs }
        admission.lock()
        let droppedCount = dropped
        let sampleCounts = Dictionary(uniqueKeysWithValues: samples.map { ($0.key.rawValue, $0.value.count) })
        admission.unlock()
        let manifest: [String: Any] = [
            "schemaVersion": 1, "exportedAt": Date().timeIntervalSince1970,
            "run": run, "environment": metadata, "files": files,
            "unavailableFiles": unavailable, "writeFailuresThisRun": failures,
            "droppedEventsThisRun": droppedCount, "retentionSeconds": policy.retention,
            "sampledEventTotalsThisRun": sampleCounts,
            "coverage": "App diagnostic events only; no system log or crash report. Capacity may shorten retention."
        ]
        entries.append(("manifest.json", try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])))
        return entries
    }

    private static func eventTime(_ line: Substring?) -> String {
        guard let field = line?.split(separator: " ").first, field.hasPrefix("time=") else { return "unknown" }
        return String(field.dropFirst(5))
    }

    private func removeAbandonedExports(in root: URL) {
        let urls = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for url in urls where UUID(uuidString: url.lastPathComponent) != nil {
            if let modified = try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
               Date().timeIntervalSince(modified) > 24 * 60 * 60 {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    private static func prepareDirectory(_ url: URL) throws {
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard values.isDirectory == true, values.isSymbolicLink != true else { throw DiagnosticExportError.unavailable }
        var mutable = url
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        try mutable.setResourceValues(excluded)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }

    fileprivate static func protectedWrite(_ data: Data, to url: URL) throws {
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
    }
}

/// Shared sink/export guard. Call sites must still emit only diagnostic fields;
/// this catches accidental credentials, user content and identifying strings.
enum DiagnosticPrivacy {
    private static let rules: [(NSRegularExpression, String)] = [
        // Once an unsafe field is found, omit the rest of that line, including multiword values.
        (#"(?im)(?:[\"'\\]*\b(?:authorization|proxy-authorization|cookie|set-cookie|(?:access|refresh|id)[_-]?token|token|password|passwd|secret|api[_-]?key|receipt|signedTransaction(?:Info)?|signedRenewalInfo|(?:user|owner|device|session|transaction|originalTransaction)[_-]?(?:id|key)|uid|owner|email|phone|mobile|prompt|content|body|message|filename|file_name|effectivePlanName|requested_plan)[\"'\\]*\s*[:=])[^\r\n]*"#, "private_field=[REDACTED]"),
        (#"(?i)\b(?:bearer|basic)\s+[A-Za-z0-9+/._=\-]+"#, "credential=[REDACTED]"),
        (#"\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}\b"#, "[REDACTED]"),
        (#"(?i)\b(?:https?|wss?|file)://[^\s\"'<>]+"#, "[URL]"),
        (#"(?i)/(?:Users|private|var|home|tmp|Volumes)/[^\s\"'<>]+"#, "[PATH]"),
        (#"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, "[EMAIL]"),
        (#"(?<![A-Za-z0-9.\-])(?:\+?86[ -]?)?1[3-9][0-9]{9}(?![A-Za-z0-9.\-])"#, "[PHONE]"),
        (#"(?i)(/api/[^\s?\"']*)\?[^\s\"']*"#, "$1?[REDACTED]")
    ].map { (try! NSRegularExpression(pattern: $0.0), $0.1) }

    static func event(_ value: String) -> String {
        rules.reduce(value) { text, rule in
            rule.0.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: rule.1)
        }
    }

    static func metadata(_ values: [String: String]) -> [String: String] {
        let allowed: Set<String> = ["appVersion", "build", "osVersion", "deviceModel", "environment", "platform"]
        return values.filter { key, value in
            allowed.contains(key) && value.count <= 64 &&
            value.range(of: #"^[A-Za-z0-9.,_-]+$"#, options: .regularExpression) != nil && event(value) == value
        }
    }
}

/// Small, bounded ZIP using the standard STORE method. No third-party runtime or
/// compression work on UI/writer queues; a full archive is bounded to about 6 MiB.
enum DiagnosticZIP {
    static func write(entries: [(String, Data)], to url: URL) throws {
        guard entries.count <= 32 else { throw DiagnosticExportError.invalidArchive }
        var archive = Data()
        var central = Data()
        for (name, data) in entries {
            let filename = Data(name.utf8)
            guard !name.isEmpty, !name.contains("/"), !name.contains("\\"), name != ".", name != "..",
                  filename.count <= 255, data.count <= 512 * 1_024 else { throw DiagnosticExportError.invalidArchive }
            let offset = UInt32(archive.count)
            let crc = crc32(data)
            archive.le32(0x04034b50)
            archive.le16(20); archive.le16(0x0800); archive.le16(0)
            archive.le16(0); archive.le16(33) // 1980-01-01; event timestamps live in the manifest.
            archive.le32(crc); archive.le32(UInt32(data.count)); archive.le32(UInt32(data.count))
            archive.le16(UInt16(filename.count)); archive.le16(0)
            archive.append(filename); archive.append(data)
            central.le32(0x02014b50)
            central.le16(20); central.le16(20); central.le16(0x0800); central.le16(0)
            central.le16(0); central.le16(33)
            central.le32(crc); central.le32(UInt32(data.count)); central.le32(UInt32(data.count))
            central.le16(UInt16(filename.count)); central.le16(0); central.le16(0)
            central.le16(0); central.le16(0); central.le32(0); central.le32(offset)
            central.append(filename)
        }
        let centralOffset = UInt32(archive.count)
        archive.append(central)
        archive.le32(0x06054b50); archive.le16(0); archive.le16(0)
        archive.le16(UInt16(entries.count)); archive.le16(UInt16(entries.count))
        archive.le32(UInt32(central.count)); archive.le32(centralOffset); archive.le16(0)
        try DiagnosticLogStore.protectedWrite(archive, to: url)
    }

    private static let crcTable: [UInt32] = (0..<256).map { value in
        var crc = UInt32(value)
        for _ in 0..<8 { crc = (crc >> 1) ^ (crc & 1 == 0 ? 0 : 0xedb88320) }
        return crc
    }
    private static func crc32(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xffffffff
        for byte in data { crc = (crc >> 8) ^ crcTable[Int((crc ^ UInt32(byte)) & 0xff)] }
        return crc ^ 0xffffffff
    }
}

private extension Data {
    mutating func le16(_ value: UInt16) {
        append(UInt8(truncatingIfNeeded: value)); append(UInt8(truncatingIfNeeded: value >> 8))
    }
    mutating func le32(_ value: UInt32) {
        le16(UInt16(truncatingIfNeeded: value)); le16(UInt16(truncatingIfNeeded: value >> 16))
    }
}
