import SwiftUI

struct ModelPricingView: View {
    @StateObject private var store = ModelPricingStore()
    @State private var category = 0
    @Environment(\.scenePhase) private var scenePhase

    private var models: [PricingModel] {
        guard let catalog = store.catalog else { return [] }
        return category == 0 ? catalog.textModels : category == 1 ? catalog.imageModels : catalog.videoModels
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12, pinnedViews: [.sectionHeaders]) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L10n.text("pricing.headline")).lobsterFont(.sectionTitle)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                        Text(L10n.text("pricing.subtitle")).lobsterFont(.secondaryBody).lineSpacing(3)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.top, 12)

                    Section(header: categoryPicker) {
                        VStack(alignment: .leading, spacing: 12) {
                            if let rate = store.catalog?.creditsPerYuan {
                                Text(L10n.text("pricing.conversion", PricingFormat.number(rate)))
                                    .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            }
                            if store.loading {
                                LobsterActivityIndicator().frame(maxWidth: .infinity).padding(30)
                            } else if let error = store.error {
                                Text(error).lobsterFont(.secondaryBody)
                                Button(L10n.text("common.reload"), action: {
                                    AppAnalytics.record(.pricing, [.operation: "retry"])
                                    store.reload()
                                }).frame(minHeight: 44)
                            } else if models.isEmpty {
                                Text(L10n.text("pricing.empty")).lobsterFont(.secondaryBody).padding(.vertical, 30)
                            } else {
                                ForEach(models) { model in
                                    ModelPricingCard(model: model, isText: category == 0)
                                }
                            }
                        }.padding(.horizontal, 20).padding(.bottom, 20)
                    }.id("pricing-categories")
                }.frame(maxWidth: 760).frame(maxWidth: .infinity)
            }
            // A shorter category must start with a fresh scroll offset and pinned-header layout.
            // Keep loading lifecycle on the stable container, outside this identity change.
            .id(category)
        }
        .background(LobsterTheme.Colors.groupedCanvas)
        .onAppear(perform: store.reload)
        .onDisappear(perform: store.invalidate)
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in store.invalidate() }
        .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in store.reload() }
        .onChange(of: scenePhase) { phase in if phase == .active { store.reload() } }
    }

    private var categoryPicker: some View {
        HStack(spacing: 4) {
            ForEach(0..<3) { index in
                Button {
                    if category != index { AppAnalytics.record(.pricing, [.operation: "change_category", .category: ["text", "image", "video"][index]]) }
                    category = index
                } label: {
                    Text(L10n.text(["pricing.text", "pricing.image", "pricing.video"][index]))
                        .lobsterFont(category == index ? .emphasis : .secondaryBody)
                        .foregroundColor(category == index ? LobsterTheme.Colors.catalogFilterSelectedText : LobsterTheme.Colors.catalogSecondaryText)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(category == index ? LobsterTheme.Colors.pricingTabSelected : Color.clear)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8)
                            .stroke(category == index ? LobsterTheme.Colors.subtleBorder : Color.clear, lineWidth: 0.5))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityAddTraits(category == index ? .isSelected : [])
                    .accessibilityIdentifier("pricing-category-" + String(index))
            }
        }
        .padding(.horizontal, 4)
        .background(LobsterTheme.Colors.pricingTabTrack)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 20)
        .padding(.bottom, 8)
        .background(LobsterTheme.Colors.groupedCanvas)
    }
}

private struct ModelPricingCard: View {
    let model: PricingModel
    let isText: Bool
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                Group {
                    if let brand = logoKey {
                        Image("pricing-" + brand).renderingMode(.original).resizable().scaledToFit()
                    } else {
                        Image(systemName: "cpu").resizable().scaledToFit()
                    }
                }.frame(width: 24, height: 24).padding(6)
                    .background(Color.white).clipShape(RoundedRectangle(cornerRadius: 10))
                    .environment(\.colorScheme, .light)
                    .accessibilityHidden(true)
                Text(model.modelName).lobsterFont(.cardTitle)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            if !(badges + capabilityLabels).isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(badges + capabilityLabels, id: \.self) { label in
                            Text(label).lobsterFont(.badge)
                                .fixedSize(horizontal: true, vertical: true)
                                .foregroundColor(tagForeground(label))
                                .padding(.horizontal, 8).padding(.vertical, 5)
                                .background(tagBackground(label)).cornerRadius(6)
                        }
                    }
                }.fixedSize(horizontal: false, vertical: true)

            }
            if let description = displayDescription {
                Text(description).lobsterFont(.secondaryBody).lineSpacing(3)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 8) {
                if isText { textPricing } else { mediaPricing }
            }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
                .background(LobsterTheme.Colors.secondarySurface)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .padding(16)
        .background(LobsterTheme.Colors.elevatedSurface).cornerRadius(16)
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
        .tint(LobsterTheme.Colors.catalogSecondaryText)
    }

    // Same brand matching and SVG assets as the Web pricing catalog.
    private var logoKey: String? {
        let source = "\(model.modelName) \(model.modelId) \(model.providerLabel ?? "")".lowercased()
        let brands: [(String, [String])] = [
            ("deepseek", ["deepseek"]), ("happyhorse", ["happyhorse"]),
            ("minimax", ["minimax", "hailuo"]), ("kimi", ["kimi"]),
            ("zhipu", ["glm", "zhipu"]), ("volcengine", ["doubao", "seedance", "seedream"]),
            ("qwen", ["qwen", "wan"])
        ]
        return brands.first { $0.1.contains(where: source.contains) }?.0
    }

    private var displayDescription: String? {
        [model.description, model.pricingDescription, model.capabilities]
            .compactMap { $0 }.first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            .map { $0.replacingOccurrences(of: "\\r\\n", with: "\n")
                .replacingOccurrences(of: "\\n", with: "\n").replacingOccurrences(of: "\\r", with: "\n") }
    }

    private func tagForeground(_ label: String) -> Color {
        if capabilityLabels.contains(label) { return LobsterTheme.Colors.pickerToolsTagText }
        return label == L10n.text("pricing.priority") ? LobsterTheme.Colors.catalogAccent : LobsterTheme.Colors.catalogWarning
    }

    private func tagBackground(_ label: String) -> Color {
        if capabilityLabels.contains(label) { return LobsterTheme.Colors.pickerToolsTagSurface }
        return label == L10n.text("pricing.priority") ? LobsterTheme.Colors.pickerSelectedSurface : LobsterTheme.Colors.creditGoldSurface
    }

    private var capabilityLabels: [String] {
        var labels: [String] = []
        if model.supportsImage == true { labels.append(L10n.text("pricing.vision")) }
        if model.supportsThinking == true { labels.append(L10n.text("pricing.thinking")) }
        return labels
    }

    private func periodHeading(_ key: String, current: Bool) -> some View {
        Text(current ? L10n.text(key) + " · " + L10n.text("pricing.current") : L10n.text(key))
            .lobsterFont(.caption)
            .foregroundColor(current ? LobsterTheme.Colors.pricingCurrentText : LobsterTheme.Colors.catalogSecondaryText)
            .padding(.horizontal, current ? 6 : 0).padding(.vertical, 3)
            .background(current ? LobsterTheme.Colors.pricingCurrentSurface : Color.clear)
            .cornerRadius(4)
    }

    private var badges: [String] {
        var values: [String] = []
        if model.subscriptionPriority == true { values.append(L10n.text("pricing.priority")) }
        if model.limitedFreeActive == true { values.append(L10n.text("pricing.free")) }
        if model.timeBasedPricing != nil { values.append(L10n.text("pricing.timed")) }
        if isText && (model.pricingTiers?.count ?? 0) > 1 { values.append(L10n.text("pricing.tiered")) }
        return values
    }

    @ViewBuilder private var textPricing: some View {
        Text(L10n.text("pricing.token_unit")).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
        if let time = model.timeBasedPricing {
            if let off = time.offPeak {
                periodHeading("pricing.offpeak", current: time.currentPeriod == "offPeak")
                rates(off.inputCredits, off.outputCredits, off.cacheInputCredits)
            }
            if time.offPeak != nil && time.peak != nil { Divider().padding(.vertical, 4) }
            if let peak = time.peak {
                periodHeading("pricing.peak", current: time.currentPeriod == "peak")
                rates(peak.inputCredits, peak.outputCredits, peak.cacheInputCredits)
            }
        } else if let tiers = model.pricingTiers, !tiers.isEmpty {
            ForEach(Array(tiers.enumerated()), id: \.offset) { index, tier in
                if index > 0 { Divider().padding(.vertical, 4) }
                Text(PricingFormat.range(tier)).lobsterFont(.caption)
                rates(tier.inputCredits ?? model.inputCredits, tier.outputCredits ?? model.outputCredits, tier.cacheInputCredits ?? model.cacheInputCredits)
            }
        } else {
            rates(model.inputCredits, model.outputCredits, model.cacheInputCredits)
        }
    }

    @ViewBuilder private var mediaPricing: some View {
        if let tiers = model.pricingTiers, !tiers.isEmpty {
            ForEach(Array(tiers.enumerated()), id: \.offset) { index, tier in
                if index > 0 { Divider().padding(.vertical, 4) }
                VStack(alignment: .leading, spacing: 6) {
                    Text(PricingFormat.mediaLabel(tier)).lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    Text(PricingFormat.amount(tier.credits ?? model.unitCredits, unit: tier.unitLabel ?? model.unitLabel))
                        .lobsterFont(.cardTitle).monospacedDigit()
                }
            }
        } else {
            Text(PricingFormat.amount(model.unitCredits, unit: model.unitLabel)).lobsterFont(.cardTitle).monospacedDigit()
        }
    }

    private func rates(_ input: Decimal?, _ output: Decimal?, _ cache: Decimal?) -> some View {
        let entries = [("pricing.input", input), ("pricing.output", output), ("pricing.cache", cache)]
        return Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(entries, id: \.0) { entry in Text(L10n.text(entry.0) + ": " + PricingFormat.number(entry.1)).lobsterFont(.secondaryBody) }
                }
            } else {
                HStack(alignment: .top) {
                    ForEach(entries, id: \.0) { entry in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(L10n.text(entry.0)).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            Text(PricingFormat.number(entry.1)).lobsterFont(.cardTitle).monospacedDigit()
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
        }
    }
}

enum PricingFormat {
    static func number(_ value: Decimal?) -> String {
        guard let value else { return "—" }
        let formatter = NumberFormatter()
        formatter.locale = L10n.locale
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 4
        return formatter.string(from: NSDecimalNumber(decimal: value)) ?? "—"
    }
    static func amount(_ value: Decimal?, unit: String?) -> String {
        guard let unit, !unit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return number(value) }
        return L10n.text("pricing.amount", number(value), unit)
    }
    static func multiline(_ value: String) -> String {
        value.replacingOccurrences(of: "\\r\\n", with: "\n")
            .replacingOccurrences(of: "\\n", with: "\n").replacingOccurrences(of: "\\r", with: "\n")
    }
    static func range(_ tier: PricingTier) -> String {
        guard let lower = tier.inputTokensMin else { return "—" }
        if let upper = tier.inputTokensMax, upper > lower {
            if lower == 0 { return L10n.text("pricing.range_first", number(Decimal(upper))) }
            return L10n.text("pricing.range", number(Decimal(lower)), number(Decimal(upper)))
        }
        return L10n.text("pricing.range_open", number(Decimal(lower)))
    }
    // Match Web's mediaTierLabel: structured conditions first, then the API label.
    static func mediaLabel(_ tier: PricingTier) -> String {
        var parts = [tier.mode, tier.resolution].compactMap { $0 }.filter { !$0.isEmpty }
        if let duration = tier.duration, duration != 0 { parts.append("\(duration)s") }
        if let audio = tier.audio { parts.append(L10n.text(audio ? "pricing.audio" : "pricing.no_audio")) }
        if tier.reference == true { parts.append(L10n.text("pricing.reference")) }
        if let video = tier.hasVideoInput { parts.append(L10n.text(video ? "pricing.video_input" : "pricing.no_video_input")) }
        if !parts.isEmpty { return parts.joined(separator: " / ") }
        if let label = tier.label, !label.isEmpty { return multiline(label) }
        return L10n.text("pricing.default_tier")
    }
}
