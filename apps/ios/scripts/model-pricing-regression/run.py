#!/usr/bin/env python3
"""Exercise production catalog decoding and stale environment response rejection."""
from pathlib import Path
import subprocess, tempfile
repo = Path(__file__).resolve().parents[2]
root = Path(tempfile.mkdtemp(prefix='model-pricing-tests-'))
(root/'Models.swift').write_text((repo/'LobsterAI/Profile/ModelPricingModels.swift').read_text())
(root/'Format.swift').write_text('import Foundation\n' + 'enum PricingFormat {' + (repo/'LobsterAI/Profile/ModelPricingView.swift').read_text().split('enum PricingFormat {', 1)[1])
(root/'Harness.swift').write_text('''import Foundation
import Combine

enum DiagnosticCategory { case remote }
enum DiagnosticLog {
    static func record(_ event: String, category: DiagnosticCategory) { print(event) }
    static func outcome<T, E: Error>(_ result: Result<T, E>) -> String { "test_outcome" }
}

struct LoginUser {}
enum RemoteAuthService {
    static let shared = RemoteAuthServiceStub()
}
final class RemoteAuthServiceStub {
    var delayed = false
    var callbacks: [(Result<String, Error>) -> Void] = []
    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        if delayed { callbacks.append(completion) } else { completion(.success("fixture-token")) }
    }
}
enum AppConfiguration { static var requestRevision = "production-1" }
enum L10n {
    static let locale = Locale(identifier: "en_US")
    static func text(_ key: String, _ args: CVarArg...) -> String {
        ([key] + args.map { String(describing: $0) }).joined(separator: "|")
    }
}
enum RemoteAPIError: Error { case failed }
final class RemoteAPIClient {
    static let shared = RemoteAPIClient()
    var replies: [(Data) -> Void] = []
    var failures: [() -> Void] = []
    func get<T: Decodable>(path: String, accessToken: String?, additionalHeaders: [String: String] = [:], completion: @escaping (Result<T, RemoteAPIError>) -> Void) -> URLSessionDataTask? {
        if path == "/api/models/available" {
            precondition(accessToken == "fixture-token")
            precondition(additionalHeaders["X-LobsterAI-Client-Capabilities"] == "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1")
        } else { precondition(path == "/api/models/pricing-catalog" && accessToken == nil) }
        replies.append { completion(.success(try! JSONDecoder().decode(T.self, from: $0))) }
        failures.append { completion(.failure(.failed)) }
        return nil
    }
}
@main struct Check {
    @MainActor static func main() async throws {
        func fixture(_ name: String) -> Data {
            Data("{\\"textModels\\":[{\\"modelId\\":\\"\\(name)\\",\\"modelName\\":\\"Same display name\\",\\"inputCredits\\":0.125}],\\"imageModels\\":[],\\"videoModels\\":[]}".utf8)
        }
        let decoded = try JSONDecoder().decode(ModelPricingCatalog.self, from: fixture("a"))
        precondition(decoded.textModels[0].inputCredits == Decimal(string: "0.125"))
        precondition(decoded.textModels[0].supportsThinking == nil)
        func tier(_ json: String) throws -> PricingTier {
            try JSONDecoder().decode(PricingTier.self, from: Data(json.utf8))
        }
        precondition(PricingFormat.range(try! tier(#"{"inputTokensMin":0,"inputTokensMax":1000000}"#)) == "pricing.range_first|1,000,000")
        precondition(PricingFormat.range(try! tier(#"{"inputTokensMin":512000,"inputTokensMax":1000000}"#)) == "pricing.range|512,000|1,000,000")
        precondition(PricingFormat.range(try! tier(#"{"inputTokensMin":256000,"inputTokensMax":0}"#)) == "pricing.range_open|256,000")
        precondition(PricingFormat.range(try! tier("{}")) == "—")
        precondition(PricingFormat.mediaLabel(try! tier(#"{"label":"768p / 6s","resolution":"768p","duration":6}"#)) == "768p / 6s")
        precondition(PricingFormat.mediaLabel(try! tier(#"{"label":"extra description","resolution":"720p","reference":false}"#)) == "720p")
        precondition(PricingFormat.mediaLabel(try! tier(#"{"label":"pixel tier","outputPixelsMax":2250000}"#)) == "pixel tier")
        precondition(PricingFormat.amount(0, unit: nil) == "0")
        print("PASS: input boundary operators, missing bounds, Web media condition precedence, missing unit, zero price")
        func metadata(_ fields: String, id: String? = "exact-ID", subscription: Bool = true, now: Date = Date()) throws -> ModelPickerPricing? {
            let json = "{\\"textModels\\":[{\\"modelId\\":\\"exact-ID\\",\\"modelName\\":\\"Same name\\",\\(fields)}],\\"imageModels\\":[],\\"videoModels\\":[]}"
            return try JSONDecoder().decode(ModelPricingCatalog.self, from: Data(json.utf8))
                .pickerMetadata(modelID: id, isSubscription: subscription, now: now)
        }
        precondition(try! metadata(#""costMultiplier":0.06"#)?.multiplierLabel == "x0.06")
        precondition(try! metadata(#""costMultiplier":1.085"#)?.multiplierLabel == "x1.09")
        precondition(try! metadata(#""costMultiplier":0"#)?.multiplierLabel == nil)
        precondition(try! metadata(#""costMultiplier":-1"#)?.multiplierLabel == nil)
        precondition(try! metadata(#""costMultiplier":null"#)?.multiplierLabel == nil)
        precondition(try! metadata(#""costMultiplier":1,"subscriptionPriority":true"#)?.subscriptionPriority == true)
        let free = try! metadata(#""costMultiplier":1.35,"limitedFreeActive":true"#)
        precondition(free?.multiplierLabel == "x0.00" && free?.limitedFree == true)
        let expired = try! metadata(#""costMultiplier":0,"limitedFreeActive":true,"limitedFreeEndAt":"2020-01-01T00:00:00Z""#)
        precondition(expired?.limitedFree == false && expired?.multiplierLabel == nil)
        let upcoming = try! metadata(#""costMultiplier":0,"limitedFreeActive":false,"limitedFreeStartAt":"2099-01-01T00:00:00Z""#)
        precondition(upcoming?.limitedFree == false && upcoming?.multiplierLabel == nil)
        for id: String? in [nil, "", "exact-id", "Same name", "exact-ID-channel"] {
            precondition(try! metadata(#""costMultiplier":1,"subscriptionPriority":true"#, id: id) == nil)
        }
        precondition(try! metadata(#""costMultiplier":1,"subscriptionPriority":true"#, subscription: false) == nil)
        let discount = try! metadata(##""costMultiplier":0.5,"customTag":{"text":"限时5折","textEn":"50% off","color":"#F97316","iconUrl":"https://cdn.example/tag.png"}"##)
        precondition(discount?.customTag?.text == "限时5折")
        precondition(discount?.customTag?.resolvedLabel(isEnglish: false) == "限时5折")
        precondition(discount?.customTag?.resolvedLabel(isEnglish: true) == "50% off")
        precondition(discount?.customTag?.resolvedColorHex == 0xF97316)
        precondition(discount?.customTag?.iconURL?.absoluteString == "https://cdn.example/tag.png")
        let iconOnly = try! metadata(#""costMultiplier":0.5,"customTag":{"text":"限时5折","iconUrl":"https://cdn.example/tag.png"}"#)
        precondition(iconOnly?.customTag?.resolvedLabel(isEnglish: true) == nil)
        precondition(iconOnly?.customTag?.accessibilityText(isEnglish: true) == "限时5折")
        let textOnly = try! metadata(#""costMultiplier":0.5,"customTag":{"text":"限时5折","color":"bad","iconUrl":"javascript:alert(1)"}"#)
        precondition(textOnly?.customTag?.resolvedLabel(isEnglish: true) == "限时5折")
        precondition(textOnly?.customTag?.colorHex == nil && textOnly?.customTag?.resolvedColorHex == ModelCustomTag.defaultColorHex)
        precondition(textOnly?.customTag?.iconURL == nil)
        let malformedTag = try! metadata(#""costMultiplier":0.5,"customTag":"not-an-object""#)
        precondition(malformedTag?.customTag == nil && malformedTag?.multiplierLabel == "x0.50")
        let emptyTag = try! metadata(#""costMultiplier":0.5,"customTag":{"text":"   "}"#)
        precondition(emptyTag?.customTag == nil)
        print("PASS: exact ID only, custom-model isolation, two decimals, missing/zero/negative rates, priority, free, customTag and expired activity")
        let store = ModelPricingStore()
        store.reload()
        store.invalidate()
        AppConfiguration.requestRevision = "test-2"
        store.reload()
        RemoteAPIClient.shared.replies[0](fixture("stale-production"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog == nil && store.loading)
        RemoteAPIClient.shared.replies[1](fixture("test"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog?.textModels.first?.modelId == "test")
        store.reload()
        AppConfiguration.requestRevision = "production-3"
        RemoteAPIClient.shared.replies[2](fixture("stale-test"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog == nil)
        store.invalidate()
        print("PASS: decimal decoding, optional metadata, cancelled generation, environment revision guard")
        let startIndex = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: true)
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let end = format.string(from: Date().addingTimeInterval(0.15))
        let campaign = Data("{\\"textModels\\":[{\\"modelId\\":\\"a\\",\\"modelName\\":\\"A\\",\\"limitedFreeActive\\":true,\\"limitedFreeEndAt\\":\\"\\(end)\\",\\"costMultiplier\\":0}],\\"imageModels\\":[],\\"videoModels\\":[]}".utf8)
        RemoteAPIClient.shared.replies[startIndex](campaign)
        try await Task.sleep(nanoseconds: 400_000_000)
        precondition(RemoteAPIClient.shared.replies.count == startIndex + 2)
        precondition(store.catalog == nil, "expired promotion must disappear while refreshing")
        store.invalidate()
        RemoteAPIClient.shared.replies[startIndex + 1](fixture("late-campaign"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog == nil, "dismissed picker must ignore campaign response")
        print("PASS: campaign boundary refresh removes stale offer; invalidation rejects late response")

        let presetData = Data(#"[{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0.18},{"modelId":"yd-ultra","presetId":"ultimate","costMultiplier":2.37},{"modelId":"normal","costMultiplier":99}]"#.utf8)
        let zero = try JSONDecoder().decode(ModelPresetPricing.self, from: Data(#"{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0}"#.utf8))
        precondition(zero.metadata?.multiplierLabel == "x0.00")
        for json in [#"{"modelId":"yd-fast","presetId":"ultimate","costMultiplier":1}"#, #"{"modelId":"yd-ultra","presetId":"ultimate","costMultiplier":-1}"#, #"{"modelId":"yd-fast","presetId":"balanced"}"#] {
            precondition(try! JSONDecoder().decode(ModelPresetPricing.self, from: Data(json.utf8)).metadata == nil)
        }
        let first = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: false, user: LoginUser())
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(RemoteAPIClient.shared.replies.count == first + 2)
        RemoteAPIClient.shared.replies[first + 1](presetData)
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.pickerMetadata(modelID: "yd-fast", isSubscription: true)?.multiplierLabel == "x0.18")
        precondition(store.pickerMetadata(modelID: "yd-ultra", isSubscription: true)?.multiplierLabel == "x2.37")
        precondition(store.pickerMetadata(modelID: "yd-fast", isSubscription: false) == nil)
        precondition(store.presets.count == 2)
        store.invalidate()
        precondition(store.presets.isEmpty)
        RemoteAPIClient.shared.replies[first + 1](presetData)
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.presets.isEmpty)
        let second = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: false, user: LoginUser())
        try await Task.sleep(nanoseconds: 20_000_000)
        AppConfiguration.requestRevision = "test-4"
        RemoteAPIClient.shared.replies[second + 1](presetData)
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.presets.isEmpty)
        store.invalidate()
        print("PASS: authenticated preset capabilities, rates, zero/invalid values, custom isolation, dismissal and stale-environment rejection")

        // A rejected preset request must not block ordinary catalog presentation.
        let failureIndex = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: false, user: LoginUser())
        try await Task.sleep(nanoseconds: 20_000_000)
        RemoteAPIClient.shared.replies[failureIndex](fixture("ordinary-survives"))
        RemoteAPIClient.shared.failures[failureIndex + 1]()
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog?.textModels.first?.modelId == "ordinary-survives")
        precondition(store.presets.isEmpty && store.error == nil && !store.loading)
        // Replacing the account generation rejects the former account's response.
        let oldAccount = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: false, user: LoginUser())
        try await Task.sleep(nanoseconds: 20_000_000)
        store.reload(automaticallyRefresh: false, user: LoginUser())
        try await Task.sleep(nanoseconds: 20_000_000)
        RemoteAPIClient.shared.replies[oldAccount + 1](presetData)
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.presets.isEmpty)
        store.invalidate()
        // Authentication can finish after dismissal/environment changes; no request may escape.
        RemoteAuthService.shared.delayed = true
        store.reload(automaticallyRefresh: false, user: LoginUser())
        let beforeLateAuth = RemoteAPIClient.shared.replies.count
        store.invalidate()
        RemoteAuthService.shared.callbacks.removeFirst()(.success("fixture-token"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(RemoteAPIClient.shared.replies.count == beforeLateAuth)
        store.reload(automaticallyRefresh: false, user: LoginUser())
        let beforeChangedEnvironment = RemoteAPIClient.shared.replies.count
        AppConfiguration.requestRevision = "production-5"
        RemoteAuthService.shared.callbacks.removeFirst()(.success("fixture-token"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(RemoteAPIClient.shared.replies.count == beforeChangedEnvironment)
        store.invalidate()
        // Auth failure must leave the public price path operational.
        let authFailure = RemoteAPIClient.shared.replies.count
        store.reload(automaticallyRefresh: false, user: LoginUser())
        RemoteAuthService.shared.callbacks.removeFirst()(.failure(RemoteAPIError.failed))
        RemoteAPIClient.shared.replies[authFailure](fixture("auth-failure-public"))
        try await Task.sleep(nanoseconds: 20_000_000)
        precondition(store.catalog?.textModels.first?.modelId == "auth-failure-public")
        precondition(store.presets.isEmpty && store.error == nil)
        store.invalidate()
        RemoteAuthService.shared.delayed = false
        print("PASS: preset/auth failures preserve public catalog; old account and late authentication cannot repopulate data or start requests")

        for path in CommandLine.arguments.dropFirst() {
            struct Envelope: Decodable { let data: ModelPricingCatalog }
            let catalog = try JSONDecoder().decode(Envelope.self, from: Data(contentsOf: URL(fileURLWithPath: path))).data
            print("PASS: catalog decoded — text \\(catalog.textModels.count), image \\(catalog.imageModels.count), video \\(catalog.videoModels.count)")
        }
    }
}
''')
subprocess.run(['xcrun','swiftc','-module-cache-path',str(root/'cache'),str(root/'Models.swift'),str(root/'Format.swift'),str(root/'Harness.swift'),'-o',str(root/'check')],check=True)
import sys
subprocess.run([str(root/'check'),*sys.argv[1:]],check=True)
