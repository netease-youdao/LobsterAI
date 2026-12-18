import SwiftUI

private let fixtureURL = "https://ydhardwarecommon.nosdn.127.net/8525b055a1e60bf11a73722ade9fb764.webp"
private let fixtureKey = ExpertAvatarReference.key(for: fixtureURL)
private let secondURL = "https://shared.ydstatic.com/second.webp"

final class FixtureContext: ObservableObject {
    var environment = AppEnvironment.test
    let center = NotificationCenter()
    let images = NSCache<NSString, UIImage>()
    lazy var store = ExpertAvatarStore(cacheDirectory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString), configuration: {
        let value = URLSessionConfiguration.ephemeral
        value.protocolClasses = [FixtureProtocol.self]
        return value
    }, environment: { self.environment }, center: center, images: images)
    func switchEnvironment() {
        environment = environment == .test ? .production : .test
        center.post(name: AppConfiguration.environmentDidChange, object: nil)
    }
}

final class FixtureProtocol: URLProtocol {
    private static let lock = NSLock()
    private static var requests = 0
    static var imageRequests: Int { lock.lock(); defer { lock.unlock() }; return requests }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let path = request.url!.path
        let production = path.contains("/prod/") || path == "/prod.json"
        let catalog = try! JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "version": production ? "prod" : "test", "experts": production ? [] : [["id": "writer", "icon": fixtureURL], ["id": "second", "icon": secondURL]]], options: [.sortedKeys])
        let data: Data
        if path.hasSuffix("expert-store") {
            data = try! JSONSerialization.data(withJSONObject: ["data": ["value": ["schemaVersion": 1, "version": production ? "prod" : "test", "sha256": ExpertAvatarReference.digest(catalog), "catalogUrl": "https://shared.ydstatic.com/\(production ? "prod" : "test").json"]]])
        } else if path.hasSuffix(".json") {
            data = catalog
        } else {
            Self.lock.lock(); Self.requests += 1; Self.lock.unlock()
            data = try! Data(contentsOf: Bundle.main.url(forResource: "ContentWriter", withExtension: "webp")!)
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
}

struct Review: View {
    @ObservedObject var store: ExpertAvatarStore
    let context: FixtureContext
    @State private var icon = fixtureKey
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Text("Agent 头像").font(.title.bold())
                HStack(spacing: 16) {
                    ExpertAvatarView(icon: icon, size: 36, store: store)
                    Text("内容创作").font(.headline)
                }.accessibilityElement(children: .combine).accessibilityIdentifier("expert.row")
                Text(store.image(for: icon) != nil ? "loaded" : "fallback").accessibilityIdentifier("image.state")
                HStack(spacing: 16) {
                    ExpertAvatarView(icon: icon, size: 28, store: store)
                    ExpertAvatarView(icon: icon, size: 40, store: store)
                    ExpertAvatarView(icon: icon, size: 52, store: store)
                    Text("28 / 40 / 52")
                }
                HStack(spacing: 16) {
                    AgentAvatarIcon(icon: "expert_default_v1", size: 36)
                    Text("默认专家")
                }
                HStack(spacing: 16) {
                    AgentAvatarIcon(icon: "agent-avatar-svg:lobster", size: 36)
                    Text("自建 Agent")
                }
                HStack(spacing: 16) {
                    AgentAvatarIcon(icon: "agent-avatar-svg:code", size: 36)
                    AgentAvatarIcon(icon: "agent-avatar-svg_creation", size: 36)
                    AgentAvatarIcon(icon: "🤖", size: 36)
                    Text("内置图标 / Emoji")
                }
                HStack(spacing: 16) {
                    AgentAvatarIcon(icon: nil, size: 36, isMainAgent: true)
                    Text("主 Agent")
                }
                Button("更换头像") { icon = icon == fixtureKey ? ExpertAvatarReference.key(for: "missing") : fixtureKey }
                    .buttonStyle(.bordered).accessibilityIdentifier("replace")
                Button("切换环境") { context.switchEnvironment() }
                    .buttonStyle(.bordered).accessibilityIdentifier("environment")
                Button("淘汰内存缓存") {
                    context.images.removeAllObjects()
                    store.load(ExpertAvatarReference.key(for: secondURL))
                }.buttonStyle(.bordered).accessibilityIdentifier("evict")
                Text("\(FixtureProtocol.imageRequests)").accessibilityIdentifier("image.requests")
            }.padding(24).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

@main struct AvatarReviewApp: App {
    @StateObject private var context = FixtureContext()
    var body: some Scene {
        WindowGroup {
            Review(store: context.store, context: context)
                .preferredColorScheme(CommandLine.arguments.contains("dark") ? .dark : .light)
                .environment(\.dynamicTypeSize, CommandLine.arguments.contains("large") ? .accessibility2 : .large)
        }
    }
}
