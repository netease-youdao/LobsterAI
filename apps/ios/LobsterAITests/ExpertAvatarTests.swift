import XCTest
import UIKit

final class ExpertAvatarTests: XCTestCase {
    private let url = "https://ydhardwarecommon.nosdn.127.net/8525b055a1e60bf11a73722ade9fb764.webp"
    private let key = "expert_url_v1_87ea40fb669b450ce50c83581d03246fb94e2e8d9528e2b33d6921ff3757163b"

    func testDesktopHashAndStrictURLRules() {
        XCTAssertEqual(ExpertAvatarReference.key(for: url), key)
        XCTAssertTrue(ExpertAvatarReference.isImage(key))
        XCTAssertTrue(ExpertAvatarReference.isExpert("expert_default_v1"))
        for value in [nil, "", "agent-avatar-svg:code", "🤖", url, key.uppercased(), key + "0", "expert_url_v1_bad"] {
            XCTAssertFalse(ExpertAvatarReference.isExpert(value), value ?? "nil")
        }
        for value in [url, "https://shared.ydstatic.com/path/avatar.PNG", "https://shared.ydstatic.com/a%20b.webp"] {
            XCTAssertNotNil(ExpertAvatarReference.imageURL(value), value)
        }
        for value in ["http://shared.ydstatic.com/a.png", "https://evil.example/a.png",
                      "https://shared.ydstatic.com.evil.example/a.png", "https://user@shared.ydstatic.com/a.png",
                      "https://shared.ydstatic.com:443/a.png", "https://shared.ydstatic.com/a.png?q=1",
                      "https://shared.ydstatic.com/a.png#x", "https://shared.ydstatic.com/a.svg",
                      "https://shared.ydstatic.com/a/../b.png", "https://shared.ydstatic.com/%2e%2e/b.png",
                      "https://shared.ydstatic.com/a%2fb.png", "https://shared.ydstatic.com/a%252fb.png",
                      "https://shared.ydstatic.com/a//b.png", "https://shared.ydstatic.com/a%00b.png",
                      "https://shared.ydstatic.com/a\\b.png", "https://shared.ydstatic.com/a b.png"] {
            XCTAssertNil(ExpertAvatarReference.imageURL(value), value)
        }
    }

    func testManifestFormatsIntegrityAndCacheValidation() throws {
        let fixture = try makeFixture()
        for stringValue in [false, true] {
            let manifest = try ExpertAvatarManifest.parse(manifestResponse(fixture.manifest, stringValue: stringValue))
            let parsed = try ExpertAvatarCatalog.parse(fixture.data, manifest: manifest)
            XCTAssertEqual(parsed.images, [key: url])
            XCTAssertNotNil(ExpertAvatarCatalog.restore(try JSONEncoder().encode(parsed)))
        }
        XCTAssertThrowsError(try ExpertAvatarCatalog.parse(fixture.data + Data(" ".utf8), manifest: fixture.manifest))
        let wrongVersion = ExpertAvatarManifest(schemaVersion: 1, version: "different", catalogUrl: fixture.manifest.catalogUrl, sha256: fixture.manifest.sha256)
        XCTAssertThrowsError(try ExpertAvatarCatalog.parse(fixture.data, manifest: wrongVersion))
        let wrongSchema = ExpertAvatarManifest(schemaVersion: 2, version: "v1", catalogUrl: fixture.manifest.catalogUrl, sha256: fixture.manifest.sha256)
        XCTAssertThrowsError(try ExpertAvatarManifest.parse(manifestResponse(wrongSchema)))
        let badCache = ExpertAvatarCatalog(version: "v1", sha256: fixture.manifest.sha256, images: [key: "https://shared.ydstatic.com/other.png"])
        XCTAssertNil(ExpertAvatarCatalog.restore(try JSONEncoder().encode(badCache)))
        XCTAssertNil(ExpertAvatarCatalog.restore(Data("broken".utf8)))
    }

    func testMalformedManifestValuesAreRejectedWithoutSerializationExceptions() throws {
        for value: Any in [NSNull(), true, 1, 1.5, [], ["invalid"], "null", "1", "[]", "not JSON"] {
            let response = try JSONSerialization.data(withJSONObject: ["data": ["value": value]])
            XCTAssertThrowsError(try ExpertAvatarManifest.parse(response), "\(value)")
        }
    }

    @MainActor func testDeduplicatedCatalogAndImageRequestsPreserveOldIcons() async throws {
        let context = Context()
        defer { context.clean() }
        let store = context.store()
        for icon in ["agent-avatar-svg:code", "agent-avatar-svg_lobster", "🤖", "expert_default_v1", "expert_url_v1_bad"] { store.load(icon) }
        XCTAssertEqual(AvatarProtocol.count, 0)
        for _ in 0..<20 { store.load(key) }
        let manifestRequest = try await request(0)
        XCTAssertEqual(manifestRequest.request.url, AppEnvironment.test.expertAvatarCatalogURL)
        XCTAssertNil(manifestRequest.request.value(forHTTPHeaderField: "Authorization"))
        XCTAssertNil(manifestRequest.request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(AvatarProtocol.count, 1)
        let fixture = try makeFixture()
        manifestRequest.reply(try manifestResponse(fixture.manifest))
        try await request(1).reply(fixture.data)
        try await eventually { store.imageURL(for: self.key) != nil }
        let catalogRevision = store.catalogRevision
        for _ in 0..<20 { store.load(key) }
        let imageRequest = try await request(2)
        XCTAssertEqual(imageRequest.request.url?.absoluteString, url)
        XCTAssertEqual(AvatarProtocol.count, 3)
        imageRequest.reply(png())
        try await eventually { store.image(for: self.key) != nil }
        XCTAssertEqual(store.catalogRevision, catalogRevision, "Image completions must not trigger catalog reloads in every avatar")
        XCTAssertLessThanOrEqual(store.image(for: key)!.size.width, 256)
        store.load(key)
        XCTAssertEqual(AvatarProtocol.count, 3)
        let restored = context.store()
        XCTAssertEqual(restored.imageURL(for: key)?.absoluteString, url)
    }

    @MainActor func testFailedRefreshKeepsDiskMappingAndBacksOff() async throws {
        let context = Context()
        defer { context.clean() }
        let fixture = try makeFixture()
        try context.cache(ExpertAvatarCatalog.parse(fixture.data, manifest: fixture.manifest))
        let store = context.store()
        XCTAssertEqual(store.imageURL(for: key)?.absoluteString, url)
        store.load(key)
        try await eventually { AvatarProtocol.count == 2 }
        for item in AvatarProtocol.all { item.reply(Data(), status: 503) }
        // Wait for both failures without assuming request order.
        try await Task.sleep(nanoseconds: 100_000_000)
        for _ in 0..<20 { store.load(key) }
        XCTAssertEqual(AvatarProtocol.count, 2)
        XCTAssertNotNil(store.imageURL(for: key))
        XCTAssertNotNil(context.store().imageURL(for: key))
        context.date = context.date.addingTimeInterval(31)
        store.load(key)
        try await eventually { AvatarProtocol.count == 4 }
    }

    @MainActor func testEnvironmentSwitchRejectsLateResponsesAndIsolatesCache() async throws {
        let context = Context()
        defer { context.clean() }
        let store = context.store()
        store.load(key)
        let oldManifest = try await request(0)
        let fixture = try makeFixture()
        oldManifest.reply(try manifestResponse(fixture.manifest))
        let oldCatalog = try await request(1)
        context.environment = .production
        context.center.post(name: AppConfiguration.environmentDidChange, object: nil)
        XCTAssertNil(store.imageURL(for: key))
        store.load(key)
        let prodRequest = try await request(2)
        XCTAssertEqual(prodRequest.request.url, AppEnvironment.production.expertAvatarCatalogURL)
        // Return to the same environment: generation, not just environment equality, rejects old work.
        context.environment = .test
        context.center.post(name: AppConfiguration.environmentDidChange, object: nil)
        oldCatalog.reply(fixture.data)
        prodRequest.reply(try manifestResponse(fixture.manifest))
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(store.imageURL(for: key))
        XCTAssertEqual(AvatarProtocol.count, 3)
        XCTAssertNil(context.store().imageURL(for: key))
    }

    @MainActor func testUnknownKeysShareRefreshAndCorruptCatalogDoesNotReplaceCache() async throws {
        let context = Context()
        defer { context.clean() }
        let fixture = try makeFixture()
        try context.cache(ExpertAvatarCatalog.parse(fixture.data, manifest: fixture.manifest))
        let store = context.store()
        for n in 0..<20 { store.load(ExpertAvatarReference.key(for: "unknown\(n)")) }
        let first = try await request(0)
        var changed = try makeFixture(version: "v2")
        changed.data.append(Data("tampered".utf8))
        first.reply(try manifestResponse(changed.manifest))
        try await request(1).reply(changed.data)
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertEqual(store.imageURL(for: key)?.absoluteString, url)
        XCTAssertEqual(context.store().imageURL(for: key)?.absoluteString, url)
        for n in 20..<40 { store.load(ExpertAvatarReference.key(for: "unknown\(n)")) }
        XCTAssertEqual(AvatarProtocol.count, 2)
    }

    @MainActor func testHTTPBodyLimitAndErrorStatus() async throws {
        let context = Context()
        defer { context.clean() }
        let client = ExpertAvatarHTTPClient(cacheDirectory: context.directory, configuration: context.configuration())
        for (status, bytes, advertised) in [(200, 9, false), (200, 0, true), (403, 0, false), (302, 0, false)] {
            let index = AvatarProtocol.count
            let done = expectation(description: "reject response")
            client.load(URL(string: url)!, limit: 8) { result in
                if case .success = result { XCTFail("Unexpected success") }
                done.fulfill()
            }
            let item = try await request(index)
            item.reply(Data(repeating: 0, count: bytes), status: status, headers: advertised ? ["Content-Length": "999"] : [:])
            await fulfillment(of: [done], timeout: 3)
        }
    }

    @MainActor func testWebPDecodeAndOldImageCannotCrossEnvironment() async throws {
        let context = Context()
        defer { context.clean() }
        let fixture = try makeFixture()
        try context.cache(ExpertAvatarCatalog.parse(fixture.data, manifest: fixture.manifest))
        let store = context.store()
        store.load(key)
        try await eventually { AvatarProtocol.count == 2 }
        let imageRequest = try XCTUnwrap(AvatarProtocol.all.first { $0.request.url?.absoluteString == self.url })
        let manifestRequest = try XCTUnwrap(AvatarProtocol.all.first { $0 !== imageRequest })
        manifestRequest.reply(try manifestResponse(fixture.manifest))
        let imageURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "expert-default", withExtension: "webp"))
        imageRequest.reply(try Data(contentsOf: imageURL))
        try await eventually { store.image(for: self.key) != nil }
        context.environment = .production
        context.center.post(name: AppConfiguration.environmentDidChange, object: nil)
        XCTAssertNil(store.image(for: key))
        XCTAssertNil(store.imageURL(for: key))
    }

    @MainActor func testLateImageIsDiscardedAfterSwitchingAwayAndBack() async throws {
        let context = Context()
        defer { context.clean() }
        let fixture = try makeFixture()
        try context.cache(ExpertAvatarCatalog.parse(fixture.data, manifest: fixture.manifest))
        let store = context.store()
        store.load(key)
        try await eventually { AvatarProtocol.count == 2 }
        let oldImage = try XCTUnwrap(AvatarProtocol.all.first { $0.request.url?.absoluteString == self.url })
        context.environment = .production
        context.center.post(name: AppConfiguration.environmentDidChange, object: nil)
        context.environment = .test
        context.center.post(name: AppConfiguration.environmentDidChange, object: nil)
        oldImage.reply(png())
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNil(store.image(for: key))
        XCTAssertNotNil(store.imageURL(for: key))
    }

    @MainActor func testOfflineImageUsesHTTPImageCacheWithoutDownloadingAgain() async throws {
        let context = Context()
        defer { context.clean() }
        let fixture = try makeFixture()
        try context.cache(ExpertAvatarCatalog.parse(fixture.data, manifest: fixture.manifest))
        let configuration = context.configuration()
        let store = ExpertAvatarStore(cacheDirectory: context.directory, configuration: { configuration }, environment: { .test })
        let request = URLRequest(url: URL(string: url)!)
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                       headerFields: ["Cache-Control": "public, max-age=86400", "Content-Type": "image/png"])!
        configuration.urlCache?.storeCachedResponse(CachedURLResponse(response: response, data: png()), for: request)
        store.load(key)
        let manifest = try await self.request(0)
        XCTAssertEqual(manifest.request.url, AppEnvironment.test.expertAvatarCatalogURL)
        manifest.reply(Data(), status: 503)
        try await eventually { store.image(for: self.key) != nil }
        XCTAssertEqual(AvatarProtocol.count, 1)
    }

    private func makeFixture(version: String = "v1") throws -> (data: Data, manifest: ExpertAvatarManifest) {
        let data = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "version": version, "experts": [
            ["id": "content-writer", "icon": url], ["id": "same-image", "icon": " \(url) "],
            ["id": "local", "icon": "agent-avatar-svg:code"], ["id": "unsafe", "icon": "https://evil.example/a.webp"]
        ]])
        return (data, ExpertAvatarManifest(schemaVersion: 1, version: version, catalogUrl: "https://shared.ydstatic.com/experts.json", sha256: ExpertAvatarReference.digest(data)))
    }

    private func manifestResponse(_ manifest: ExpertAvatarManifest, stringValue: Bool = false) throws -> Data {
        let data = try JSONEncoder().encode(manifest)
        let value: Any = stringValue ? String(data: data, encoding: .utf8)! : try JSONSerialization.jsonObject(with: data)
        return try JSONSerialization.data(withJSONObject: ["data": ["value": value]])
    }

    @MainActor private func png() -> Data {
        UIGraphicsImageRenderer(size: CGSize(width: 512, height: 512)).pngData { context in
            UIColor.blue.setFill(); context.fill(CGRect(x: 0, y: 0, width: 512, height: 512))
        }
    }

    @MainActor private func request(_ index: Int) async throws -> AvatarProtocol {
        try await eventually { AvatarProtocol.count > index }
        return AvatarProtocol.all[index]
    }

    @MainActor private func eventually(_ condition: () -> Bool) async throws {
        for _ in 0..<300 {
            if condition() { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("Timed out waiting for avatar state")
        throw ExpertAvatarError.invalidData
    }

    private final class Context {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        var environment = AppEnvironment.test
        var date = Date()
        let center = NotificationCenter()
        init() { AvatarProtocol.reset() }
        func configuration() -> URLSessionConfiguration {
            let value = URLSessionConfiguration.ephemeral
            value.protocolClasses = [AvatarProtocol.self]
            return value
        }
        func store() -> ExpertAvatarStore {
            ExpertAvatarStore(cacheDirectory: directory, configuration: { self.configuration() }, environment: { self.environment }, center: center, now: { self.date })
        }
        func cache(_ catalog: ExpertAvatarCatalog) throws {
            let folder = directory.appendingPathComponent(environment.rawValue)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try JSONEncoder().encode(catalog).write(to: folder.appendingPathComponent("catalog.json"))
        }
        func clean() {
            // URLCache may still own open SQLite handles after URLSession invalidation.
            // Leave its isolated temporary directory to the simulator's temp cleanup.
            for environment in AppEnvironment.allCases {
                try? FileManager.default.removeItem(at: directory.appendingPathComponent(environment.rawValue + "/catalog.json"))
            }
            AvatarProtocol.reset()
        }
    }
}

private final class AvatarProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var requests: [AvatarProtocol] = []
    static var all: [AvatarProtocol] { lock.lock(); defer { lock.unlock() }; return requests }
    static var count: Int { all.count }
    static func reset() { lock.lock(); requests = []; lock.unlock() }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.lock.lock(); Self.requests.append(self); Self.lock.unlock() }
    override func stopLoading() {}
    func reply(_ data: Data, status: Int = 200, headers: [String: String] = [:]) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}
