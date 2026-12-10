import AVFoundation
import CryptoKit
import Foundation

protocol OwnedAttachmentFile: AnyObject { var url: URL { get } }

/// A temporary correctly suffixed URL lets AVFoundation inspect downloaded wrappers.
final class WrappedVideoFile: OwnedAttachmentFile {
    let url: URL
    let mimeType: String

    private static let types = ["mov": "video/quicktime", "mp4": "video/mp4", "m4v": "video/x-m4v",
                                "webm": "video/webm", "3gp": "video/3gpp"]

    static func candidate(_ name: String) -> String? {
        let path = name as NSString
        guard path.lastPathComponent == name, path.pathExtension.lowercased() == "txt" else { return nil }
        var stem = path.deletingPathExtension as NSString
        if stem.pathExtension.lowercased() == "download" { stem = stem.deletingPathExtension as NSString }
        return types[stem.pathExtension.lowercased()] == nil ? nil : stem as String
    }

    static func resolve(_ source: URL, name: String) async -> WrappedVideoFile? {
        guard source.isFileURL, let clean = candidate(name),
              let mime = types[(clean as NSString).pathExtension.lowercased()] else { return nil }
        let fm = FileManager.default
        let directory = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let file = WrappedVideoFile(url: directory.appendingPathComponent(clean), mimeType: mime)
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        do {
            let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
            guard values.isRegularFile == true, (values.fileSize ?? 0) > 0 else { return nil }
            try fm.createDirectory(at: directory, withIntermediateDirectories: false)
            do { try fm.linkItem(at: source, to: file.url) }
            catch { try fm.copyItem(at: source, to: file.url) }
            let tracks = try await AVURLAsset(url: file.url).loadTracks(withMediaType: .video)
            return tracks.isEmpty || Task.isCancelled ? nil : file
        } catch { return nil }
    }

    static func displayName(_ name: String, key: String?) -> String {
        guard let clean = candidate(name), let key, UserDefaults.standard.bool(forKey: key) else { return name }
        return clean
    }

    // Historical messages can retain the download provider's wrapper until first opened.
    // Use its embedded filename for the card only. Opening and exporting still use verified metadata.
    static func messageCardName(_ name: String, key: String?) -> String {
        if name.lowercased().hasSuffix(".download.txt"), let clean = candidate(name) {
            if let key, let verified = UserDefaults.standard.object(forKey: key) as? Bool, !verified { return name }
            return clean
        }
        return displayName(name, key: key)
    }

    static func historyKey(_ components: [String?]) -> String? {
        guard components.allSatisfy({ $0?.isEmpty == false }),
              let data = try? JSONEncoder().encode(components) else { return nil }
        return "verifiedVideo." + SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private init(url: URL, mimeType: String) { self.url = url; self.mimeType = mimeType }
    deinit { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
}
