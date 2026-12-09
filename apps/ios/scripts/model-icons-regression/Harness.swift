import Foundation

func check(_ value: @autoclosure () -> Bool, _ message: String) {
    precondition(value(), message); print("PASS: " + message)
}
let json = #"{"data":{"value":{"yd-fast":{"displayName":"快速","iconKey":"BalancedModel"},"yd-ultra":{"displayName":"旗舰","iconKey":"UltimateModel"},"claude-opus-4-7":{"displayName":"Claude Opus 4.7","iconKey":"Anthropic"},"glm-5.1":{"displayName":"GLM 5.1","requiresProviderKey":true,"providers":{"zhipu":{"displayName":"GLM 5.1","iconKey":"Zhipu"},"qianfan":{"displayName":"GLM 5.1","iconKey":"Qianfan"}}},"custom-key":{"displayName":"Remote Model","iconKey":"Qwen"}}}}"#
let catalog = try! JSONDecoder().decode(ModelIconCatalog.self, from: Data(json.utf8))
check(catalog.iconKey(for: .init(name: "renamed", modelID: "yd-fast")) == "BalancedModel", "Fast uses its stable ID after rename")
check(catalog.iconKey(for: .init(name: "旗舰", provider: "openai", modelID: "yd-ultra")) == "UltimateModel", "exact preset icon precedes provider")
check(catalog.iconKey(for: .init(name: "Qwen", provider: "openai", modelID: "claude-opus-4-7")) == "Anthropic", "exact model ID precedes misleading name and provider")
check(catalog.iconKey(for: .init(name: "renamed", modelID: "custom-key")) == "Qwen", "explicit model ID resolves configured brand")
check(catalog.iconKey(for: .init(name: "GLM 5.1", provider: "qianfan", modelID: "glm-5.1")) == "Qianfan", "provider-specific configuration uses explicit provider")
check(catalog.iconKey(for: .init(name: "GLM 5.1", modelID: "glm-5.1")) == nil, "ambiguous provider uses generic icon")
check(catalog.iconKey(for: .init(name: "GLM 5.1", provider: "unknown", modelID: "glm-5.1")) == nil, "unknown provider cannot borrow another provider icon")
for id: String? in [nil, "", "YD-FAST", "yd-fast-channel", " yd-fast", "unknown", "model_opaque_ref"] {
    check(catalog.iconKey(for: .init(name: "Unrecognized", modelID: id)) == nil, "unrecognized identity remains generic: \(id ?? "nil")")
}
// Public configuration snapshot captured on 2026-11-05; real display labels from the regression report.
let online = try! JSONDecoder().decode(ModelIconCatalog.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
for (name, expected) in [("kimi-k3.1-pro", "Moonshot"), ("Kimi-K2.8-Preview", "Moonshot"),
                         ("Kimi-K2.6", "Moonshot"), ("Kimi-K2.5", "Moonshot"),
                         ("MiniMax-M3.1-Flash", "MiniMax"), ("MiniMax-M3", "MiniMax"),
                         ("MiniMax-M2.7", "MiniMax"), ("Doubao-Seed-2.1-pro", "Doubao")] {
    check(online.iconKey(for: .init(name: name, provider: "LobsterAI")) == expected, "legacy directory retains icon: \(name)")
    check(online.iconKey(for: .init(name: name, provider: "LobsterAI", modelID: "unlisted-new-model")) == expected, "unlisted public ID retains icon-only compatibility: \(name)")
    check(ModelIconCatalog.desktopFallback(for: .init(name: name)) == expected, "offline startup retains icon: \(name)")
}
check(online.iconKey(for: .init(name: "MiniMax-M2.5", modelID: "minimax-m2.5")) == "Qianfan", "exact lowercase ID overrides legacy brand and case-colliding ID")
check(online.iconKey(for: .init(name: "MiniMax-M2.5", modelID: "MiniMax-M2.5")) == "MiniMax", "exact uppercase ID retains its own configured provider")
check(online.iconKey(for: .init(name: "Doubao-Seed-2.1-pro", modelID: "doubao-seed-2-0-pro-260215")) == "Volcengine", "exact configured icon overrides display-name fallback")
check(online.iconKey(for: .init(name: "Kimi-K2.5", modelID: "kimi-k2.5")) == nil, "known ambiguous ID does not guess provider")
check(AppEnvironment.test.modelIconCatalogURL.path.contains("/test/"), "test mapping URL")
check(AppEnvironment.production.modelIconCatalogURL.path.contains("/prod/"), "production mapping URL")

final class StubProtocol: URLProtocol {
    static let lock = NSLock()
    static var captured: [StubProtocol] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { Self.lock.lock(); Self.captured.append(self); Self.lock.unlock() }
    override func stopLoading() {}
    static var count: Int { lock.lock(); defer { lock.unlock() }; return captured.count }
    static func item(_ index: Int) -> StubProtocol { lock.lock(); defer { lock.unlock() }; return captured[index] }
    func reply(_ text: String, status: Int = 200) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(text.utf8)); client?.urlProtocolDidFinishLoading(self)
    }
}
func wait(_ condition: () -> Bool) {
    let end = Date().addingTimeInterval(4)
    while !condition() && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
    precondition(condition(), "Timed out")
}
let suite = "model-icons-test-" + UUID().uuidString
let defaults = UserDefaults(suiteName: suite)!
let originalEnvironment = AppConfiguration.environment
AppConfiguration.select(.production)
let configuration = URLSessionConfiguration.ephemeral
configuration.protocolClasses = [StubProtocol.self]
let session = URLSession(configuration: configuration)
let store = ModelIconStore(defaults: defaults, session: session)
check(store.iconKey(for: .init(name: "快速", modelID: "yd-fast")) == "BalancedModel", "temporary configuration absence preserves existing preset icon")
store.loadIfNeeded(); store.loadIfNeeded(); wait { StubProtocol.count == 1 }
check(StubProtocol.item(0).request.url!.path.contains("/prod/"), "initial request uses app environment")
check(StubProtocol.item(0).request.value(forHTTPHeaderField: "Authorization") == nil, "public mapping has no auth token")
StubProtocol.item(0).reply(json); wait { store.catalog != nil }
AppConfiguration.select(.test); wait { StubProtocol.count == 2 }
check(store.catalog == nil, "switch clears previous environment mapping before new reply")
let testJSON = json.replacingOccurrences(of: "\"iconKey\":\"Qwen\"", with: "\"iconKey\":\"Gemini\"")
StubProtocol.item(1).reply(testJSON); wait { store.iconKey(for: .init(name: "Remote Model", modelID: "custom-key")) == "Gemini" }
AppConfiguration.select(.production); wait { StubProtocol.count == 3 }
check(store.iconKey(for: .init(name: "Remote Model", modelID: "custom-key")) == "Qwen", "production restores only its own cache")
AppConfiguration.select(.test); wait { StubProtocol.count == 4 }
AppConfiguration.select(.production); wait { StubProtocol.count == 5 }
StubProtocol.item(2).reply(testJSON)
StubProtocol.item(4).reply(json)
wait { store.iconKey(for: .init(name: "Remote Model", modelID: "custom-key")) == "Qwen" }
RunLoop.current.run(until: Date().addingTimeInterval(0.1))
check(store.iconKey(for: .init(name: "Remote Model", modelID: "custom-key")) == "Qwen", "A-B-A rejects cancelled old-environment request")
AppConfiguration.select(.test); wait { StubProtocol.count == 6 }
StubProtocol.item(5).reply("invalid", status: 500)
RunLoop.current.run(until: Date().addingTimeInterval(0.1))
check(store.iconKey(for: .init(name: "Remote Model", modelID: "custom-key")) == "Gemini", "failure preserves only matching environment cache")
check(defaults.data(forKey: "lobster.model-icons.v1.production") != defaults.data(forKey: "lobster.model-icons.v1.test"), "cache keys are environment isolated")
AppConfiguration.select(originalEnvironment)
session.invalidateAndCancel()
defaults.removePersistentDomain(forName: suite)
