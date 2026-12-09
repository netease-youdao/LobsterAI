import CryptoKit
import Foundation
import WebKit
import ZIPFoundation

enum RemoteHTMLPreview {
    static let byteLimit: Int64 = 100 * 1024 * 1024
    fileprivate static let resourceTypes = [
        "css": "text/css", "js": "text/javascript", "mjs": "text/javascript", "json": "application/json",
        "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
        "svg": "image/svg+xml", "bmp": "image/bmp", "avif": "image/avif",
        "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf"
    ]

    static func validEntryName(_ name: String) -> Bool {
        !name.contains("/") && validPath(name) && ["html", "htm"].contains((name as NSString).pathExtension.lowercased())
    }

    static func isBundleEntry(_ url: URL) -> Bool {
        url.isFileURL && url.deletingLastPathComponent().lastPathComponent == StorageMaintenance.htmlPreviewDirectory
    }

    fileprivate static func validPath(_ path: String) -> Bool {
        !path.contains("\\") && !path.contains(":") && path.rangeOfCharacter(from: .controlCharacters) == nil &&
        path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    // Called on the artifact file queue. Publish a complete directory in a single rename.
    static func unpack(_ zip: URL, entryName: String, size: Int64, sha256: String) throws -> URL {
        let fm = FileManager.default
        let invalid = RemoteArtifactFileError.invalidResponse
        guard validEntryName(entryName), (1...byteLimit).contains(size),
              let archiveBytes = try zip.resourceValues(forKeys: [.fileSizeKey]).fileSize,
              (1...byteLimit).contains(Int64(archiveBytes)) else { throw invalid }
        let parent = zip.deletingLastPathComponent()
        let directory = parent.appendingPathComponent(StorageMaintenance.htmlPreviewDirectory, isDirectory: true)
        let entryURL = directory.appendingPathComponent(entryName)
        let archive = try Archive(url: zip, accessMode: .read, pathEncoding: .utf8)
        let replacingCache = fm.fileExists(atPath: directory.path)
        if replacingCache, cacheIsComplete(directory, archive: archive, entry: entryURL, size: size, sha256: sha256) {
            return entryURL
        }
        let staging = parent.appendingPathComponent(StorageMaintenance.htmlStagingDirectory, isDirectory: true)
        if fm.fileExists(atPath: staging.path) { try fm.removeItem(at: staging) }
        let protected: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
        try fm.createDirectory(at: staging, withIntermediateDirectories: false, attributes: protected)
        defer { try? fm.removeItem(at: staging) }
        var paths = Set<String>()
        var spelling = [String: String]()
        var total: UInt64 = 0
        var files = 0
        var foundEntry = false
        for entry in archive {
            let raw = entry.path(using: .utf8)
            let path = entry.type == .directory && raw.hasSuffix("/") ? String(raw.dropLast()) : raw
            guard validPath(path), paths.count < 500, paths.insert(path.lowercased()).inserted,
                  entry.uncompressedSize <= UInt64(byteLimit) - total else { throw invalid }
            var prefix = ""
            for component in path.split(separator: "/") {
                prefix += prefix.isEmpty ? String(component) : "/" + component
                let key = prefix.lowercased()
                if let previous = spelling[key], previous != prefix { throw invalid }
                spelling[key] = prefix
            }
            let url = staging.appendingPathComponent(path)
            if entry.type == .directory {
                guard entry.uncompressedSize == 0 else { throw invalid }
                try fm.createDirectory(at: url, withIntermediateDirectories: true, attributes: protected)
                continue
            }
            let isEntry = path == entryName
            guard entry.type == .file, isEntry || resourceTypes[url.pathExtension.lowercased()] != nil,
                  !fm.fileExists(atPath: url.path) else { throw invalid }
            if isEntry, entry.uncompressedSize != UInt64(size) { throw invalid }
            try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: protected)
            guard fm.createFile(atPath: url.path, contents: nil, attributes: protected) else { throw invalid }
            let handle = try FileHandle(forWritingTo: url)
            defer { try? handle.close() }
            var digest = SHA256()
            var written: UInt64 = 0
            let crc = try archive.extract(entry) { chunk in
                guard UInt64(chunk.count) <= entry.uncompressedSize - written else { throw invalid }
                try handle.write(contentsOf: chunk)
                written += UInt64(chunk.count)
                if isEntry { digest.update(data: chunk) }
            }
            guard written == entry.uncompressedSize, crc == entry.checksum else { throw invalid }
            if isEntry {
                let actual = digest.finalize().map { String(format: "%02x", $0) }.joined()
                guard actual == sha256.lowercased() else { throw RemoteArtifactFileError.checksumMismatch }
                foundEntry = true
            }
            total += written
            files += 1
        }
        guard foundEntry, files >= 2 else { throw invalid }
        if replacingCache {
            _ = try fm.replaceItemAt(directory, withItemAt: staging)
        } else {
            try fm.moveItem(at: staging, to: directory)
        }
        return entryURL
    }

    private static func cacheIsComplete(_ directory: URL, archive: Archive, entry: URL, size: Int64, sha256: String) -> Bool {
        var fileCount = 0
        for member in archive {
            if member.type == .directory { continue }
            let path = member.path(using: .utf8)
            guard member.type == .file, validPath(path), fileCount < 500 else { return false }
            let url = directory.appendingPathComponent(path)
            guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey]),
                  values.isRegularFile == true, values.isSymbolicLink == false,
                  let bytes = values.fileSize, UInt64(bytes) == member.uncompressedSize else { return false }
            fileCount += 1
        }
        guard fileCount >= 2, (try? entry.resourceValues(forKeys: [.fileSizeKey]).fileSize) == Int(size) else { return false }
        // The preview's share action exports these exact HTML bytes.
        return (try? RemoteArtifactFileStore.hash(entry)) == sha256.lowercased()
    }
}

// WebKit receives only the extracted files through a per-view local origin. The
// CSP also applies to scripts and their subrequests, independently of navigation.
final class RemoteHTMLPreviewOrigin: NSObject, WKURLSchemeHandler {
    private static let scheme = "lobster-preview"
    private let root: URL
    let entryURL: URL

    init(entry: URL) {
        root = entry.deletingLastPathComponent()
        entryURL = URL(string: "lobster-preview://artifact/")!.appendingPathComponent(entry.lastPathComponent)
    }

    func register(in configuration: WKWebViewConfiguration) {
        configuration.setURLSchemeHandler(self, forURLScheme: Self.scheme)
    }

    func permitsNavigation(to url: URL?) -> Bool {
        url?.scheme == Self.scheme && url?.host == entryURL.host && url?.path == entryURL.path
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.scheme == Self.scheme, url.host == entryURL.host,
              url.path.hasPrefix("/") else { task.didFailWithError(URLError(.badURL)); return }
        let path = String(url.path.dropFirst())
        guard RemoteHTMLPreview.validPath(path) else { task.didFailWithError(URLError(.badURL)); return }
        let file = root.appendingPathComponent(path)
        let contentType = path == entryURL.lastPathComponent ? "text/html" : RemoteHTMLPreview.resourceTypes[file.pathExtension.lowercased()]
        guard let type = contentType,
              let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let policy = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'"
        let headers = ["Content-Type": type, "Content-Security-Policy": policy, "X-Content-Type-Options": "nosniff"]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: headers) else {
            task.didFailWithError(URLError(.badServerResponse)); return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
