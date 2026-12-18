import Foundation
import Combine

struct ModelPricingCatalog: Decodable {
    let creditsPerYuan: Decimal?
    let textModels: [PricingModel]
    let imageModels: [PricingModel]
    let videoModels: [PricingModel]

    func pickerMetadata(modelID: String?, isSubscription: Bool, now: Date = Date()) -> ModelPickerPricing? {
        guard isSubscription, let modelID, !modelID.isEmpty else { return nil }
        let matches = textModels.filter { $0.modelId == modelID }
        guard matches.count == 1, let model = matches.first else { return nil }
        let preset = ["yd-fast", "yd-ultra"].contains(modelID)
        let expired = model.limitedFreeEndAt.flatMap(ModelPickerPricing.date).map { $0 <= now } ?? false
        let notStarted = model.limitedFreeStartAt.flatMap(ModelPickerPricing.date).map { $0 > now } ?? false
        let free = model.limitedFreeActive == true && !expired && !notStarted
        // A formerly-free snapshot may still contain zero pricing. Wait for fresh rates.
        let staleFree = model.limitedFreeActive == true && !free
        let rate = free ? Decimal.zero : (staleFree ? nil : model.costMultiplier)
        let visibleRate = rate.flatMap { value -> Decimal? in
            guard !value.isNaN, value >= 0, value > 0 || preset || free else { return nil }
            return value
        }
        return ModelPickerPricing(limitedFree: free && !preset,
                                  subscriptionPriority: model.subscriptionPriority == true,
                                  customTag: preset ? nil : model.customTag,
                                  multiplier: visibleRate)
    }
}

/// Admin-configured promotional tag shown beside a server model's name (e.g. "限时5折" / "50% off").
/// Parsing mirrors desktop `parseModelCustomTag`: malformed values are dropped cleanly.
struct ModelCustomTag: Equatable {
    static let defaultColorHex: UInt = 0xF97316

    let text: String
    let textEn: String?
    let iconURL: URL?
    let colorHex: UInt?

    var resolvedColorHex: UInt { colorHex ?? Self.defaultColorHex }

    /// Matches desktop `resolveModelCustomTagLabel`: English prefers `textEn`,
    /// falls back to icon-only when `iconURL` is present, or `text` when text-only.
    func resolvedLabel(isEnglish: Bool) -> String? {
        if !isEnglish { return text }
        if let textEn, !textEn.isEmpty { return textEn }
        return iconURL != nil ? nil : text
    }

    /// Matches desktop `resolveModelCustomTagHint`: always readable text for accessibility/tooltips.
    func accessibilityText(isEnglish: Bool) -> String {
        if isEnglish, let textEn, !textEn.isEmpty { return textEn }
        return text
    }

    static func parseHexColor(_ raw: String) -> UInt? {
        guard raw.count == 7, raw.first == "#" else { return nil }
        let hex = raw.dropFirst()
        guard hex.unicodeScalars.allSatisfy({
            (48...57).contains($0.value) || (65...70).contains($0.value) || (97...102).contains($0.value)
        }) else { return nil }
        return UInt(hex, radix: 16)
    }
}

private struct LossyModelCustomTag: Decodable {
    let value: ModelCustomTag?

    init(from decoder: Decoder) {
        guard let container = try? decoder.container(keyedBy: CodingKeys.self),
              let rawText = try? container.decodeIfPresent(String.self, forKey: .text) else {
            value = nil
            return
        }
        let text = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            value = nil
            return
        }
        let trimmedEn = (try? container.decodeIfPresent(String.self, forKey: .textEn))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let textEn = (trimmedEn?.isEmpty == false) ? trimmedEn : nil

        let trimmedIcon = (try? container.decodeIfPresent(String.self, forKey: .iconUrl))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let iconURL: URL? = {
            guard let trimmedIcon, !trimmedIcon.isEmpty,
                  let url = URL(string: trimmedIcon),
                  let scheme = url.scheme?.lowercased(),
                  scheme == "http" || scheme == "https" else { return nil }
            return url
        }()

        let trimmedColor = (try? container.decodeIfPresent(String.self, forKey: .color))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let colorHex = trimmedColor.flatMap(ModelCustomTag.parseHexColor)

        value = ModelCustomTag(text: text, textEn: textEn, iconURL: iconURL, colorHex: colorHex)
    }

    private enum CodingKeys: String, CodingKey {
        case text, textEn, iconUrl, color
    }
}

struct ModelPickerPricing: Equatable {
    let limitedFree: Bool
    let subscriptionPriority: Bool
    let customTag: ModelCustomTag?
    let multiplier: Decimal?

    init(
        limitedFree: Bool,
        subscriptionPriority: Bool,
        customTag: ModelCustomTag? = nil,
        multiplier: Decimal?
    ) {
        self.limitedFree = limitedFree
        self.subscriptionPriority = subscriptionPriority
        self.customTag = customTag
        self.multiplier = multiplier
    }

    var hasPromotions: Bool {
        limitedFree || subscriptionPriority || customTag != nil
    }

    var multiplierLabel: String? {
        guard let multiplier else { return nil }
        let format = NumberFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.numberStyle = .decimal
        format.usesGroupingSeparator = false
        format.minimumFractionDigits = 2
        format.maximumFractionDigits = 2
        format.roundingMode = .halfUp
        return format.string(from: NSDecimalNumber(decimal: multiplier)).map { "x" + $0 }
    }

    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

struct PricingModel: Decodable, Identifiable {
    let modelId: String
    let providerLabel: String?
    let modelName: String
    let description: String?
    let capabilities: String?
    let supportsImage: Bool?
    let supportsThinking: Bool?
    let moreModel: Bool?
    let limitedFreeActive: Bool?
    let limitedFreeStartAt: String?
    let limitedFreeEndAt: String?
    let subscriptionPriority: Bool?
    private let rawCustomTag: LossyModelCustomTag?
    let contextWindow: Int64?
    let costMultiplier: Decimal?
    let inputCredits: Decimal?
    let outputCredits: Decimal?
    let cacheInputCredits: Decimal?
    let unitLabel: String?
    let unitCredits: Decimal?
    let pricingDescription: String?
    let pricingTiers: [PricingTier]?
    let timeBasedPricing: PricingSchedule?
    var id: String { modelId }
    var customTag: ModelCustomTag? { rawCustomTag?.value }

    private enum CodingKeys: String, CodingKey {
        case modelId, providerLabel, modelName, description, capabilities
        case supportsImage, supportsThinking, moreModel
        case limitedFreeActive, limitedFreeStartAt, limitedFreeEndAt
        case subscriptionPriority
        case rawCustomTag = "customTag"
        case contextWindow, costMultiplier, inputCredits, outputCredits, cacheInputCredits
        case unitLabel, unitCredits, pricingDescription, pricingTiers, timeBasedPricing
    }
}

struct PricingTier: Decodable {
    let label: String?
    let resolution: String?
    let mode: String?
    let duration: Int?
    let audio: Bool?
    let reference: Bool?
    let hasVideoInput: Bool?
    let outputPixelsMin: Int64?
    let outputPixelsMax: Int64?
    let inputTokensMin: Int64?
    let inputTokensMax: Int64?
    let inputCredits: Decimal?
    let outputCredits: Decimal?
    let cacheInputCredits: Decimal?
    let cacheCreationInputCredits: Decimal?
    let credits: Decimal?
    let unitLabel: String?
}

struct PricingRates: Decodable {
    let inputCredits: Decimal?
    let outputCredits: Decimal?
    let cacheInputCredits: Decimal?
}

struct PricingSchedule: Decodable {
    struct Period: Decodable { let start: String; let end: String }
    let timezone: String?
    let peakDays: [String]?
    let holidays: [String]?
    let peakPeriods: [Period]?
    let currentPeriod: String?
    let offPeak: PricingRates?
    let peak: PricingRates?
}

// Same display catalog and capability negotiation as the desktop preset client.
struct ModelPresetPricing: Decodable {
    let modelId: String
    let presetId: String?
    let costMultiplier: Decimal?

    var metadata: ModelPickerPricing? {
        guard (modelId == "yd-fast" && presetId == "balanced") ||
              (modelId == "yd-ultra" && presetId == "ultimate"),
              let rate = costMultiplier, !rate.isNaN, rate >= 0 else { return nil }
        return ModelPickerPricing(limitedFree: false, subscriptionPriority: false, multiplier: rate)
    }
}

@MainActor final class ModelPricingStore: ObservableObject {
    @Published var catalog: ModelPricingCatalog?
    @Published private(set) var presets: [ModelPresetPricing] = []
    private var presetRequest: URLSessionDataTask?
    private var pricingUser: LoginUser?
    @Published var loading = false
    @Published var error: String?
    private var request: URLSessionDataTask?
    private var generation = UUID()
    private var campaignRefresh: DispatchWorkItem?

    func reload() { reload(automaticallyRefresh: false) }

    func pickerMetadata(modelID: String?, isSubscription: Bool) -> ModelPickerPricing? {
        guard isSubscription else { return nil }
        if modelID == "yd-fast" || modelID == "yd-ultra" {
            let matches = presets.filter { $0.modelId == modelID }
            return matches.count == 1 ? matches.first?.metadata : nil
        }
        return catalog?.pickerMetadata(modelID: modelID, isSubscription: true)
    }

    func reload(automaticallyRefresh: Bool, user: LoginUser? = nil) {
        pricingUser = user
        presetRequest?.cancel()
        presetRequest = nil
        presets = []
        campaignRefresh?.cancel()
        campaignRefresh = nil
        request?.cancel()
        let generation = UUID()
        self.generation = generation
        let revision = AppConfiguration.requestRevision
        catalog = nil
        error = nil
        loading = true
        if let user { loadPresets(user: user, generation: generation, revision: revision) }
        DiagnosticLog.record("model_picker_price_start revision=\(revision)", category: .remote)
        request = RemoteAPIClient.shared.get(path: "/api/models/pricing-catalog", accessToken: nil) {
            [weak self] (result: Result<ModelPricingCatalog, RemoteAPIError>) in
            Task { @MainActor in
                guard let self, self.generation == generation,
                      AppConfiguration.requestRevision == revision else {
                    DiagnosticLog.record("model_picker_price_drop reason=stale_request", category: .remote)
                    return
                }
                self.loading = false
                switch result {
                case .success(let catalog):
                    DiagnosticLog.record("model_picker_price_success text=\(catalog.textModels.count) rates=\(catalog.textModels.filter { $0.costMultiplier != nil }.count) free=\(catalog.textModels.filter { $0.limitedFreeActive == true }.count) priority=\(catalog.textModels.filter { $0.subscriptionPriority == true }.count)", category: .remote)
                    self.catalog = catalog
                    if automaticallyRefresh { self.scheduleCampaignRefresh(catalog, generation: generation) }
                case .failure:
                    DiagnosticLog.record("model_picker_price_failure outcome=\(DiagnosticLog.outcome(result))", category: .remote)
                    self.error = L10n.text("pricing.load_failed")
                }
            }
        }
    }

    private func loadPresets(user: LoginUser, generation: UUID, revision: String) {
        RemoteAuthService.shared.accessToken(for: user) { [weak self] result in
            Task { @MainActor in
                guard let self, self.generation == generation,
                      AppConfiguration.requestRevision == revision else { return }
                guard case .success(let token) = result else {
                    DiagnosticLog.record("model_picker_presets_auth_failed", category: .remote)
                    return
                }
                self.presetRequest = RemoteAPIClient.shared.get(
                    path: "/api/models/available", accessToken: token,
                    additionalHeaders: ["X-LobsterAI-Client-Capabilities":
                        "virtual-models-v1,kimi-k3-agentic-v1,thinking-level-control-v1"]
                ) { [weak self] (result: Result<[ModelPresetPricing], RemoteAPIError>) in
                    Task { @MainActor in
                        guard let self, self.generation == generation,
                              AppConfiguration.requestRevision == revision else { return }
                        switch result {
                        case .success(let models):
                            self.presets = models.filter { $0.modelId == "yd-fast" || $0.modelId == "yd-ultra" }
                            DiagnosticLog.record("model_picker_presets_success count=\(self.presets.count) rates=\(self.presets.filter { $0.metadata != nil }.count)", category: .remote)
                        case .failure:
                            DiagnosticLog.record("model_picker_presets_failure outcome=\(DiagnosticLog.outcome(result))", category: .remote)
                        }
                    }
                }
            }
        }
    }

    func invalidate() {
        pricingUser = nil
        presetRequest?.cancel()
        presetRequest = nil
        presets = []
        campaignRefresh?.cancel()
        campaignRefresh = nil
        generation = UUID()
        request?.cancel()
        request = nil
        catalog = nil
        error = nil
        loading = false
    }

    private func scheduleCampaignRefresh(_ catalog: ModelPricingCatalog, generation: UUID) {
        let now = Date()
        let boundaries = catalog.textModels.flatMap { [$0.limitedFreeStartAt, $0.limitedFreeEndAt] }
            .compactMap { $0.flatMap(ModelPickerPricing.date) }.filter { $0 > now }
        guard let next = boundaries.min() else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.generation == generation else { return }
            self.reload(automaticallyRefresh: true, user: self.pricingUser)
        }
        campaignRefresh = work
        DispatchQueue.main.asyncAfter(deadline: .now() + min(next.timeIntervalSince(now) + 0.1, 86_400), execute: work)
    }
}
