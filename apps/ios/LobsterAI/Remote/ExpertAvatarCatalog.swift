import Foundation
import CryptoKit

/// Matches desktop RemoteExpertAvatar and remoteAvatarKeys; hashes the original URL text.
enum ExpertAvatarReference {
    static let defaultKey = "expert_default_v1"
    static let imagePrefix = "expert_url_v1_"

    static func isImage(_ value: String) -> Bool {
        value.hasPrefix(imagePrefix) && isDigest(String(value.dropFirst(imagePrefix.count)))
    }

    static func isExpert(_ value: String?) -> Bool {
        guard let value = value else { return false }
        return value == defaultKey || isImage(value)
    }

    static func isDigest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func key(for url: String) -> String { imagePrefix + digest(Data(url.utf8)) }

    static func assetURL(_ value: String) -> URL? {
        guard value.utf16.count <= 2048, let parts = URLComponents(string: value),
              parts.scheme?.lowercased() == "https",
              ["shared.ydstatic.com", "ydhardwarecommon.nosdn.127.net"].contains(parts.host?.lowercased() ?? ""),
              parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
              !value.contains("\\"), !value.unicodeScalars.contains(where: CharacterSet.whitespacesAndNewlines.contains),
              let url = parts.url else { return nil }
        return url
    }

    static func imageURL(_ value: String) -> URL? {
        guard let url = assetURL(value), let parts = URLComponents(string: value), parts.query == nil,
              ["webp", "png", "jpg", "jpeg"].contains(url.pathExtension.lowercased()),
              value.range(of: "^https://[a-z0-9.-]+/.+$", options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        // Reject parser-normalized paths, matching the desktop's original-path checks.
        let path = parts.percentEncodedPath.dropFirst()
        for encoded in path.split(separator: "/", omittingEmptySubsequences: false) {
            guard let segment = String(encoded).removingPercentEncoding, !segment.isEmpty,
                  segment != ".", segment != "..",
                  !segment.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) || "%/\\?#".unicodeScalars.contains($0) }) else { return nil }
        }
        return url
    }
}

struct ExpertAvatarManifest: Codable {
    let schemaVersion: Int
    let version: String
    let catalogUrl: String
    let sha256: String

    static func parse(_ data: Data) throws -> Self {
        guard data.count <= 32 * 1024,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let payload = root["data"] as? [String: Any], let value = payload["value"] else { throw ExpertAvatarError.invalidData }
        let body: Data
        if let text = value as? String { body = Data(text.utf8) }
        else if let object = value as? [String: Any] { body = try JSONSerialization.data(withJSONObject: object) }
        else { throw ExpertAvatarError.invalidData }
        let manifest = try JSONDecoder().decode(Self.self, from: body)
        guard manifest.schemaVersion == 1, !manifest.version.isEmpty, manifest.version.utf16.count <= 100,
              ExpertAvatarReference.assetURL(manifest.catalogUrl) != nil,
              ExpertAvatarReference.isDigest(manifest.sha256) else { throw ExpertAvatarError.invalidData }
        return manifest
    }
}

/// Only public avatar mappings are persisted, not expert prompts or account data.
struct ExpertAvatarCatalog: Codable {
    let version: String
    let sha256: String
    let images: [String: String]

    static func parse(_ data: Data, manifest: ExpertAvatarManifest) throws -> Self {
        guard data.count <= 4 * 1024 * 1024, ExpertAvatarReference.digest(data) == manifest.sha256,
              let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              (root["schemaVersion"] as? Int) == 1, (root["version"] as? String) == manifest.version,
              let experts = root["experts"] as? [[String: Any]], experts.count <= 1000 else { throw ExpertAvatarError.invalidData }
        var images: [String: String] = [:]
        for expert in experts {
            guard let raw = expert["icon"] as? String else { continue }
            let url = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            guard ExpertAvatarReference.imageURL(url) != nil else { continue }
            images[ExpertAvatarReference.key(for: url)] = url
        }
        return Self(version: manifest.version, sha256: manifest.sha256, images: images)
    }

    static func restore(_ data: Data) -> Self? {
        guard data.count <= 3 * 1024 * 1024, let value = try? JSONDecoder().decode(Self.self, from: data),
              !value.version.isEmpty, value.version.utf16.count <= 100,
              ExpertAvatarReference.isDigest(value.sha256), value.images.count <= 1000,
              value.images.allSatisfy({ ExpertAvatarReference.imageURL($0.value) != nil && ExpertAvatarReference.key(for: $0.value) == $0.key }) else { return nil }
        return value
    }
}

enum ExpertAvatarError: Error { case invalidData, invalidResponse, tooLarge }
