import Foundation

/// Only these app-owned caches are eligible. Databases, InputStaging, preferences,
/// credentials and purchase recovery never enter this service.
final class StorageMaintenance {
    static let htmlPreviewDirectory = "html-preview-resources"
    static let htmlStagingDirectory = "html-preview-staging"
    static let shared = StorageMaintenance()
    enum Kind { case files, temporary, caches }
    struct Report {
        var bytes: Int64 = 0
        var skipped = 0
        var failures = 0
    }
    private let support: URL
    private let temporary: URL
    private let fileManager = FileManager.default
    private let lock = NSLock()
    private var protectedPaths = Set<String>()

    init(support: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0],
         temporary: URL = FileManager.default.temporaryDirectory) {
        self.support = support.resolvingSymlinksInPath()
        self.temporary = temporary.resolvingSymlinksInPath()
    }

    /// A downloaded URL may remain in a preview, composer or share sheet. Retain
    /// protection for this process lifetime rather than guessing when it is released.
    func protect(_ directory: URL) {
        lock.lock(); defer { lock.unlock() }
        protectedPaths.insert(directory.resolvingSymlinksInPath().standardizedFileURL.path)
    }

    /// Called off-main. Admission and deletion share the same lock: prepare either
    /// protects the old cache first, or sees the deletion and downloads it again.
    func perform(_ kind: Kind, remove: Bool, now: Date = Date()) -> Report {
        var report = Report()
        if kind != .temporary {
            let remote = support.appendingPathComponent("LobsterAI/Remote", isDirectory: true)
            for name in ["ArtifactCache", "InputAttachmentCache"] {
                visit(remote.appendingPathComponent(name), depth: 0, expectedDepth: name == "ArtifactCache" ? 4 : 5,
                      remove: remove, report: &report)
            }
        }
        if kind != .files {
            do {
                for entry in try fileManager.contentsOfDirectory(at: temporary, includingPropertiesForKeys: nil) {
                    let name = entry.lastPathComponent
                    let prefixes = ["feedback-", "photo-video-", "artifact-export-"]
                    guard let prefix = prefixes.first(where: { name.hasPrefix($0) }),
                          UUID(uuidString: String(name.dropFirst(prefix.count))) != nil else { continue }
                    lock.lock()
                    defer { lock.unlock() }
                    do {
                        guard try safeDirectory(entry) else { continue }
                        let values = try entry.resourceValues(forKeys: [.contentModificationDateKey])
                        guard let modified = values.contentModificationDate,
                              now.timeIntervalSince(modified) > 24 * 60 * 60 else { continue }
                        try process(entry, remove: remove, report: &report)
                    } catch { report.failures += 1 }
                }
            } catch { report.failures += 1 }
        }
        return report
    }

    private func visit(_ directory: URL, depth: Int, expectedDepth: Int, remove: Bool, report: inout Report) {
        do {
            guard fileManager.fileExists(atPath: directory.path) else { return }
            guard try safeDirectory(directory) else { report.skipped += 1; return }
            if depth == expectedDepth {
                lock.lock(); defer { lock.unlock() }
                if protectedPaths.contains(directory.standardizedFileURL.path) { report.skipped += 1; return }
                let metadata = directory.appendingPathComponent("metadata.json")
                guard let values = try? metadata.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
                      values.isRegularFile == true, values.isSymbolicLink != true,
                      (values.fileSize ?? Int.max) < 64 * 1024,
                      let data = try? Data(contentsOf: metadata),
                      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      object["complete"] as? Bool == true else { report.skipped += 1; return }
                let entries = try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
                let isPreview = expectedDepth == 4 && object["mimeType"] as? String == "application/zip"
                    && object["fileName"] as? String == "preview.zip"
                let previewFolders = isPreview ? Set([Self.htmlPreviewDirectory, Self.htmlStagingDirectory]) : []
                guard entries.contains(where: { $0.lastPathComponent == "content" || $0.lastPathComponent.hasPrefix("content.") }),
                      entries.allSatisfy({ previewFolders.contains($0.lastPathComponent) || $0.lastPathComponent == "metadata.json" ||
                          ($0.lastPathComponent != "content.part" && ($0.lastPathComponent == "content" || $0.lastPathComponent.hasPrefix("content."))) })
                else { report.skipped += 1; return }
                try process(directory, remove: remove, report: &report, allowedFolders: previewFolders)
            } else {
                for entry in try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
                    guard entry.lastPathComponent.count == 64,
                          entry.lastPathComponent.allSatisfy({ $0.isHexDigit }) else { report.skipped += 1; continue }
                    visit(entry, depth: depth + 1, expectedDepth: expectedDepth, remove: remove, report: &report)
                }
            }
        } catch { report.failures += 1 }
    }

    private func safeDirectory(_ url: URL) throws -> Bool {
        let value = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        return value.isDirectory == true && value.isSymbolicLink != true &&
            url.resolvingSymlinksInPath().standardizedFileURL.path == url.standardizedFileURL.path
    }

    private func process(_ directory: URL, remove: Bool, report: inout Report, allowedFolders: Set<String> = []) throws {
        guard !protectedPaths.contains(directory.standardizedFileURL.path) else { report.skipped += 1; return }
        // Refuse unknown nested content and symlinks, including in temporary folders.
        let entries = try fileManager.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)
        var bytes: Int64 = 0
        var pending = entries
        while let entry = pending.popLast() {
            if try safeDirectory(entry) {
                let isRootChild = entry.deletingLastPathComponent().standardizedFileURL.path == directory.standardizedFileURL.path
                guard !isRootChild || allowedFolders.contains(entry.lastPathComponent) else { report.skipped += 1; return }
                pending += try fileManager.contentsOfDirectory(at: entry, includingPropertiesForKeys: nil)
                continue
            }
            let values = try entry.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard values.isRegularFile == true, values.isSymbolicLink != true else { report.skipped += 1; return }
            bytes += Int64(values.fileSize ?? 0)
        }
        if remove { try fileManager.removeItem(at: directory) }
        report.bytes += bytes
    }
}
