import SwiftUI
import os.log

/// Shared presentation only. Each entry point owns its draft and commit behavior.
private struct ModelPricingUserKey: EnvironmentKey {
    static let defaultValue: LoginUser? = nil
}
extension EnvironmentValues {
    var modelPricingUser: LoginUser? {
        get { self[ModelPricingUserKey.self] }
        set { self[ModelPricingUserKey.self] = newValue }
    }
}

// MARK: - Shared Design System 2.0 Sheet Primitives (Retained for Device Switcher)

/// Framed brand icon container unifying heterogeneous provider SVGs across light and dark surfaces.
struct ModelPickerBrandBadge: View {
    let identity: ModelIconIdentity?
    var fallbackSystemImage: String = "sparkles"
    var boxSize: CGFloat = 34
    var iconSize: CGFloat = 19
    var cornerRadius: CGFloat = 9.5

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(LobsterTheme.Colors.secondarySurface)
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                )
            if let identity {
                ModelBrandIcon(identity: identity, size: iconSize)
            } else {
                Image(systemName: fallbackSystemImage)
                    .font(.system(size: iconSize * 0.8, weight: .medium))
                    .foregroundColor(LobsterTheme.Colors.primaryText)
            }
        }
        .frame(width: boxSize, height: boxSize)
        .accessibilityHidden(true)
    }
}

/// High-contrast monochrome selection check aligned with Design System 2.0.
struct ModelPickerSelectionCheck: View {
    let isSelected: Bool
    var size: CGFloat = 20
    var reservedSize: CGFloat = 24

    var body: some View {
        ZStack {
            if isSelected {
                Circle()
                    .fill(LobsterTheme.Colors.primaryActionSurface)
                    .frame(width: size, height: size)
                Image(systemName: "checkmark")
                    .font(.system(size: size * 0.52, weight: .bold))
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
            }
        }
        .frame(width: max(reservedSize, size), height: max(reservedSize, size))
        .accessibilityHidden(true)
    }
}

/// Elevated grouped card container used by grouped pickers (e.g. device switcher).
struct ModelPickerGroupedCard<Content: View>: View {
    let content: Content

    init(@ViewBuilder content: () -> Content) {
        self.content = content()
    }

    var body: some View {
        VStack(spacing: 0) {
            content
        }
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }
}

/// Hairline separator aligned with text start inside grouped lists.
struct ModelPickerRowSeparator: View {
    var leadingInset: CGFloat = 60

    var body: some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.leading, leadingInset)
            .accessibilityHidden(true)
    }
}

/// Shared sheet surface modifier applying Design System 2.0 grouped canvas consistently.
private struct ModelPickerPresentationSurface: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
                .presentationBackground(LobsterTheme.Colors.groupedCanvas)
        } else {
            content
                .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        }
    }
}

extension View {
    func modelPickerGroupedPresentationSurface() -> some View {
        modifier(ModelPickerPresentationSurface())
    }
}

/// Compact circular action button designed to sit cleanly on groupedCanvas sheet headers.
struct ModelPickerHeaderCircleButton: View {
    let icon: LobsterIconName
    var showsProgress = false
    let accessibilityLabel: String
    var accessibilityIdentifier: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Group {
                if showsProgress {
                    ProgressView().controlSize(.small)
                } else {
                    LobsterIcon(icon, size: 15)
                }
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .frame(width: 34, height: 34)
            .background(
                Circle()
                    .fill(LobsterTheme.Colors.elevatedSurface)
                    .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
            )
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(accessibilityLabel))
        .modifier(OptionalAccessibilityIdentifier(id: accessibilityIdentifier))
    }
}

private struct OptionalAccessibilityIdentifier: ViewModifier {
    let id: String?

    @ViewBuilder func body(content: Content) -> some View {
        if let id {
            content.accessibilityIdentifier(id)
        } else {
            content
        }
    }
}

// MARK: - Model Picker Flat Sheet Primitives

/// Clean single-surface modal sheet canvas for desktop and cloud model pickers.
private struct ModelPickerFlatSheetSurface: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .background(LobsterTheme.Colors.modalSurface.ignoresSafeArea())
                .presentationBackground(LobsterTheme.Colors.modalSurface)
        } else {
            content
                .background(LobsterTheme.Colors.modalSurface.ignoresSafeArea())
        }
    }
}

extension View {
    func modelPickerSheetSurface() -> some View {
        modifier(ModelPickerFlatSheetSurface())
    }
}

/// Floating circular close/action button using native Liquid Glass on iOS 26+ with frosted fallback.
struct ModelPickerGlassCircleButton: View {
    enum Glyph {
        case system(String, size: CGFloat = 15, weight: Font.Weight = .medium)
        case lobster(LobsterIconName, size: CGFloat = 15.5)
    }

    let glyph: Glyph
    var showsProgress = false
    let accessibilityLabel: String
    var accessibilityIdentifier: String? = nil
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    init(
        systemImage: String,
        size: CGFloat = 15,
        weight: Font.Weight = .medium,
        showsProgress: Bool = false,
        accessibilityLabel: String,
        accessibilityIdentifier: String? = nil,
        action: @escaping () -> Void
    ) {
        self.glyph = .system(systemImage, size: size, weight: weight)
        self.showsProgress = showsProgress
        self.accessibilityLabel = accessibilityLabel
        self.accessibilityIdentifier = accessibilityIdentifier
        self.action = action
    }

    init(
        icon: LobsterIconName,
        size: CGFloat = 15.5,
        showsProgress: Bool = false,
        accessibilityLabel: String,
        accessibilityIdentifier: String? = nil,
        action: @escaping () -> Void
    ) {
        self.glyph = .lobster(icon, size: size)
        self.showsProgress = showsProgress
        self.accessibilityLabel = accessibilityLabel
        self.accessibilityIdentifier = accessibilityIdentifier
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Group {
                if showsProgress {
                    ProgressView().controlSize(.small)
                } else {
                    switch glyph {
                    case .system(let name, let size, let weight):
                        Image(systemName: name)
                            .font(.system(size: size, weight: weight))
                    case .lobster(let icon, let size):
                        LobsterIcon(icon, size: size)
                    }
                }
            }
            .foregroundColor(LobsterTheme.Colors.titleText.opacity(isEnabled ? 1 : 0.42))
            .frame(width: 38, height: 38)
            .lobsterGlassControl(in: Circle(), interactive: isEnabled)
            .frame(width: 44, height: 44)
            .contentShape(Circle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(accessibilityLabel))
        .modifier(OptionalAccessibilityIdentifier(id: accessibilityIdentifier))
    }
}

/// Floating capsule confirmation button ("Done" / "保存") matching the sheet's glass chrome.
struct ModelPickerGlassCapsuleButton: View {
    let title: String
    var enabled = true
    var accessibilityIdentifier: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .lobsterFont(size: 15.5, weight: .semibold)
                .foregroundColor(
                    enabled
                        ? LobsterTheme.Colors.titleText
                        : LobsterTheme.Colors.tertiaryText
                )
                .lineLimit(1)
                .padding(.horizontal, 16)
                .frame(minWidth: 66, minHeight: 38)
                .lobsterGlassControl(in: Capsule(), interactive: enabled)
                .opacity(enabled ? 1 : 0.65)
                .frame(minHeight: 44)
                .contentShape(Capsule())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(!enabled)
        .modifier(OptionalAccessibilityIdentifier(id: accessibilityIdentifier))
    }
}

/// Full-width capsule search bar anchored beneath the Model sheet header.
struct ModelPickerSearchField: View {
    let placeholder: String
    @Binding var query: String
    var accessibilityIdentifier: String = "modelPicker.search"
    @Environment(\.colorScheme) private var colorScheme

    private var hasText: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var fillColor: Color {
        Color(dynamicLight: 0xFFFFFF, dark: 0x222634)
    }

    var body: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .accessibilityHidden(true)

            TextField(placeholder, text: $query)
                .lobsterFont(size: 16)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .disableAutocorrection(true)
                .autocapitalization(.none)
                .accessibilityIdentifier(accessibilityIdentifier)

            if hasText {
                Button(action: { query = "" }) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16, weight: .regular))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .accessibilityLabel(Text(L10n.text("modelPicker.search.clear")))
            }
        }
        .padding(.leading, 15)
        .padding(.trailing, hasText ? 6 : 15)
        .frame(minHeight: 44)
        .background(
            Capsule()
                .fill(fillColor)
                .shadow(
                    color: colorScheme == .dark ? .clear : Color.black.opacity(0.045),
                    radius: 6,
                    y: 2
                )
        )
        .overlay(
            Capsule()
                .strokeBorder(LobsterTheme.Colors.navigationControlBorder, lineWidth: 0.75)
                .allowsHitTesting(false)
        )
    }
}

/// Quiet section heading ("Active" / "More") positioned directly on the flat sheet canvas.
struct ModelPickerSectionHeader: View {
    let title: String

    var body: some View {
        Text(title)
            .lobsterFont(size: 13.5, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 20)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Inset hairline divider spanning across flat model rows.
struct ModelPickerFlatDivider: View {
    var horizontalInset: CGFloat = 20

    var body: some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.horizontal, horizontalInset)
            .accessibilityHidden(true)
    }
}

/// Clean standalone monochrome checkmark for the active model row.
struct ModelPickerFlatCheckmark: View {
    var body: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 15, weight: .semibold))
            .foregroundColor(LobsterTheme.Colors.titleText)
            .frame(width: 24, height: 24)
            .accessibilityHidden(true)
    }
}

/// Subtle row highlight style for flat list buttons.
struct ModelPickerFlatRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                configuration.isPressed
                    ? LobsterTheme.Colors.secondarySurface.opacity(0.75)
                    : Color.clear
            )
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: - RemoteModelPickerView (Flat Active/More Sheet + Compact Parameter Modal)

private struct ModelParameterDraft: Identifiable, Equatable {
    let model: RemoteModelCatalogItem
    let initialLevel: String
    let canReset: Bool

    var id: String { model.id }
}

private struct ModelParameterResult {
    let level: String
    let didReset: Bool
}

struct RemoteModelPickerView: View {
    @Environment(\.modelPricingUser) private var pricingUser
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.presentationMode) private var presentationMode
    @Environment(\.openPurchasePage) private var openPurchasePage
    @StateObject private var pricingStore = ModelPricingStore()
    @State private var restrictedModel: RemoteModelCatalogItem?
    @State private var searchQuery = ""
    @State private var configuringDraft: ModelParameterDraft?

    enum Context: String {
        case create
        case session
        case agentSettings
    }

    enum DefaultChoice {
        case unavailable(message: String)
    }

    let context: Context
    let models: [RemoteModelCatalogItem]
    @Binding var selectedSource: RemoteModelSource
    let defaultChoice: DefaultChoice?
    let isSelected: (String) -> Bool
    let selectModel: (String) -> Void
    let thinkingEnabledBinding: (RemoteModelCatalogItem) -> Binding<Bool>
    let effectiveThinkingLevel: (RemoteModelCatalogItem) -> String?
    let selectThinking: (String, RemoteModelCatalogItem) -> Void
    let done: () -> Void
    var showsThinkingControls = true
    var doneTitle = L10n.source("完成")
    var canConfirm = true
    var cancel: (() -> Void)? = nil
    var resetThinking: (() -> Void)? = nil

    /// Create and session contexts commit immediately on row tap (1-tap selection);
    /// agentSettings requires explicit confirmation since it writes remote desktop config.
    private var commitsOnRowTap: Bool {
        context != .agentSettings && cancel == nil
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            pickerSheetContainer
                .accessibilityHidden(configuringDraft != nil)

            if let draft = configuringDraft {
                Color.black.opacity(0.45)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture {
                        dismissParameters()
                    }
                    .transition(.opacity)
                    .zIndex(1)

                ModelParametersSheet(
                    model: draft.model,
                    initialLevel: draft.initialLevel,
                    canReset: draft.canReset,
                    onCancel: dismissParameters,
                    onApply: { result in
                        applyParameterResult(result, for: draft.model)
                    }
                )
                .id(draft.id)
                .transition(.move(edge: .bottom))
                .zIndex(2)
            }
        }
        .modelPickerSheetSurface()
        .accentColor(LobsterTheme.Colors.catalogAccent)
        .interactiveDismissDisabled(configuringDraft != nil)
            .lobsterAlert(item: $restrictedModel) { model in
                let subscriptionOnly = pricingStore.pickerMetadata(
                    modelID: model.modelId, isSubscription: true
                )?.subscriptionPriority == true
                return LobsterAlert(
                    title: Text(L10n.text(subscriptionOnly ? "remote.model.subscription_required" : "remote.model.access_required")),
                    message: Text(subscriptionOnly ? L10n.text("remote.model.subscription_message")
                        : L10n.text("remote.model.access_message", model.displayName))
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText),
                    primaryButton: .default(Text(L10n.text("remote.model.view_subscription"))) {
                        // Leaving for purchase must never call done(), which commits the draft.
                        presentationMode.wrappedValue.dismiss()
                        openPurchasePage()
                    },
                    secondaryButton: .cancel(Text(L10n.text("remote.model.choose_another")))
                )
            }
            .onAppear {
                logPricingMatches(pricingStore.catalog, trigger: "appear")
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
                os_log("Model picker appeared; context=%{public}@ source=%{public}@ models=%{public}ld custom=%{public}@",
                       log: AppLog.renderer, type: .info, context.rawValue, selectedSource.rawValue,
                       models.count, hasCustomModels ? "true" : "false")
            }
            .onReceive(pricingStore.$catalog) { catalog in
                logPricingMatches(catalog, trigger: "price_update")
            }
            .onChange(of: models) { _ in
                if let draft = configuringDraft, !models.contains(where: { $0.id == draft.id && $0.available }) {
                    dismissParameters()
                }
                logPricingMatches(pricingStore.catalog, trigger: "models_update")
            }
            .onChange(of: pricingUser.map { RemoteAuthService.ownerKey(for: $0) }) { _ in
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
            }
            .onReceive(pricingStore.$presets) { presets in
                DiagnosticLog.record("model_picker_presets_view count=\(presets.count) rates=\(presets.filter { $0.metadata != nil }.count)", category: .remote)
            }
            .onDisappear {
                pricingStore.invalidate()
                os_log("Model picker disappeared; context=%{public}@",
                       log: AppLog.renderer, type: .debug, context.rawValue)
            }
            .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentWillChange)) { _ in
                pricingStore.invalidate()
            }
            .onReceive(NotificationCenter.default.publisher(for: AppConfiguration.environmentDidChange)) { _ in
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
            }
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
            }
    }

    @ViewBuilder private var pickerSheetContainer: some View {
        if #available(iOS 16.0, *) {
            sheetContent
                .presentationDragIndicator(.visible)
        } else {
            sheetContent
        }
    }

    private var sheetContent: some View {
        GeometryReader { geometry in
            let isCompactHeight = verticalSizeClass == .compact || geometry.size.height < 500
            levelOneListView(compact: isCompactHeight)
                .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .lobsterDuoLayoutScope()
    }

    // MARK: - Data Derivation

    private var visibleModels: [RemoteModelCatalogItem] {
        models.filter(\.isVisibleInPicker)
    }

    private var hasCustomModels: Bool {
        visibleModels.contains { $0.source == .custom }
    }

    private var activeSource: RemoteModelSource {
        hasCustomModels ? selectedSource : .subscription
    }

    private var sourceModels: [RemoteModelCatalogItem] {
        visibleModels.filter { $0.source == activeSource }
    }

    private var trimmedQuery: String {
        searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isSearching: Bool { !trimmedQuery.isEmpty }

    private var showsSearchBar: Bool {
        visibleModels.count >= 4 || isSearching
    }

    private var filteredSourceModels: [RemoteModelCatalogItem] {
        guard isSearching else { return sourceModels }
        let tokens = trimmedQuery.split(whereSeparator: \.isWhitespace).map(String.init)
        return sourceModels.filter { model in
            let fields = [
                model.displayName,
                model.providerLabel ?? "",
                model.modelId ?? ""
            ]
            return tokens.allSatisfy { token in
                fields.contains { $0.localizedCaseInsensitiveContains(token) }
            }
        }
    }

    private var activeModel: RemoteModelCatalogItem? {
        guard !isSearching else { return nil }
        return sourceModels.first { isSelected($0.id) && $0.available }
    }

    private var moreModels: [RemoteModelCatalogItem] {
        guard let active = activeModel else { return sourceModels }
        return sourceModels.filter { $0.id != active.id }
    }

    private var moreSectionTitle: String {
        if activeModel != nil {
            return L10n.text("modelPicker.section.more")
        }
        return activeSource == .custom
            ? L10n.text("modelPicker.section.customModels")
            : L10n.text("modelPicker.section.allModels")
    }

    private var isSearchEmpty: Bool {
        isSearching && filteredSourceModels.isEmpty
    }

    private func hasConfigurableParameters(_ model: RemoteModelCatalogItem) -> Bool {
        showsThinkingControls && model.available && !model.thinking.enabledOptions.isEmpty
    }

    /// VoiceOver value for the trailing `•••` configuration trigger.
    private func thinkingAccessibilitySummary(for model: RemoteModelCatalogItem) -> String? {
        guard showsThinkingControls, !model.thinking.enabledOptions.isEmpty else { return nil }
        guard let level = effectiveThinkingLevel(model), level != "off" else { return nil }
        return remoteThinkingLevelLabel(level)
    }

    // MARK: - Level 1: Flat Active / More List

    private func levelOneListView(compact: Bool) -> some View {
        let scrollsTopControls = compact || sizeCategory.isAccessibilityCategory
        return VStack(spacing: 0) {
            levelOneHeader(compact: compact)
            if !scrollsTopControls && (showsSearchBar || hasCustomModels) {
                topControls
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if scrollsTopControls && (showsSearchBar || hasCustomModels) {
                        topControlsContent
                            .padding(.horizontal, 16)
                            .padding(.top, 4)
                            .padding(.bottom, 12)
                    }

                    if !isSearching, activeSource == .subscription, case .unavailable(let message) = defaultChoice {
                        unavailableDefaultBanner(message)
                            .padding(.horizontal, 20)
                            .padding(.top, 4)
                            .padding(.bottom, 12)
                    }

                    if isSearching {
                        if isSearchEmpty {
                            emptySearchState
                                .padding(.horizontal, 20)
                        } else {
                            ModelPickerSectionHeader(title: L10n.text("modelPicker.section.searchResults"))
                                .padding(.top, 8)
                                .padding(.bottom, 6)
                            flatModelList(filteredSourceModels)
                        }
                    } else {
                        if let active = activeModel {
                            ModelPickerSectionHeader(title: L10n.text("modelPicker.section.active"))
                                .padding(.top, 8)
                                .padding(.bottom, 4)
                            modelRow(active)
                            if !moreModels.isEmpty {
                                Spacer().frame(height: 18)
                            }
                        }
                        if !moreModels.isEmpty {
                            ModelPickerSectionHeader(title: moreSectionTitle)
                                .padding(.top, activeModel == nil ? 8 : 2)
                                .padding(.bottom, 4)
                            flatModelList(moreModels)
                        }
                    }
                }
                .padding(.bottom, 28)
            }
            .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { _ in
                dismissKeyboard()
            })
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func levelOneHeader(compact: Bool) -> some View {
        ZStack {
            Text(L10n.source("模型"))
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .padding(.horizontal, commitsOnRowTap ? 64 : 92)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 12) {
                ModelPickerGlassCircleButton(
                    systemImage: "xmark",
                    accessibilityLabel: commitsOnRowTap ? L10n.source("关闭") : L10n.source("取消"),
                    accessibilityIdentifier: "modelPicker.close",
                    action: dismissWithoutCommit
                )
                Spacer(minLength: 8)
                if !commitsOnRowTap {
                    ModelPickerGlassCapsuleButton(
                        title: doneTitle,
                        enabled: canConfirm,
                        accessibilityIdentifier: "modelPicker.confirm",
                        action: commitSelection
                    )
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, compact ? 8 : 16)
        .padding(.bottom, compact ? 4 : 8)
    }

    private var topControlsContent: some View {
        VStack(spacing: 10) {
            if showsSearchBar {
                ModelPickerSearchField(
                    placeholder: L10n.text("modelPicker.search.placeholder"),
                    query: $searchQuery,
                    accessibilityIdentifier: "modelPicker.search"
                )
            }
            if hasCustomModels {
                sourceTabs
            }
        }
    }

    private var topControls: some View {
        topControlsContent
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 10)
    }

    private var sourceTabs: some View {
        HStack(spacing: 4) {
            sourceTab(title: L10n.source("套餐模型"), source: .subscription)
            sourceTab(title: L10n.source("自定义模型"), source: .custom)
        }
        .padding(3)
        .background(LobsterTheme.Colors.pricingTabTrack)
        .clipShape(Capsule())
    }

    private func sourceTab(title: String, source: RemoteModelSource) -> some View {
        let active = selectedSource == source
        return Button(action: {
            guard selectedSource != source else { return }
            LobsterHaptics.play(.selectionChanged)
            os_log("Model picker source changed; context=%{public}@ source=%{public}@",
                   log: AppLog.renderer, type: .debug, context.rawValue, source.rawValue)
            selectedSource = source
        }) {
            Text(title)
                .lobsterFont(active ? .emphasis : .secondaryBody)
                .lineLimit(1)
                .minimumScaleFactor(0.75)
                .foregroundColor(active ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 32)
                .background(active ? LobsterTheme.Colors.pricingTabSelected : Color.clear)
                .clipShape(Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(active ? LobsterTheme.Colors.subtleBorder : Color.clear, lineWidth: 0.5)
                )
                .shadow(color: active ? LobsterTheme.Colors.surfaceShadow.opacity(0.6) : .clear, radius: 2, y: 1)
                .frame(minHeight: 36)
                .contentShape(Capsule())
        }
        .buttonStyle(PlainButtonStyle())
        .accessibilityLabel(Text(title))
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func unavailableDefaultBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            LobsterIcon(.infoCircle, size: 16)
                .foregroundColor(LobsterTheme.Colors.catalogWarning)
                .padding(.top, 2)
            Text(message)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.secondarySurface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
        )
    }

    private func flatModelList(_ items: [RemoteModelCatalogItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, model in
                modelRow(model)
                if index < items.count - 1 {
                    ModelPickerFlatDivider()
                }
            }
        }
    }

    // MARK: - Model Row

    private func modelRow(_ model: RemoteModelCatalogItem) -> some View {
        let locked = model.isSubscriptionLocked
        let selected = isSelected(model.id) && model.available
        let metadata = pricingStore.pickerMetadata(modelID: model.modelId, isSubscription: model.source == .subscription)
        let configurable = hasConfigurableParameters(model)
        let hasPromotions = metadata?.hasPromotions == true

        return HStack(spacing: 0) {
            Button(action: { tapModelRow(model) }) {
                HStack(alignment: .center, spacing: 11) {
                    if !sizeCategory.isAccessibilityCategory {
                        ModelBrandIcon(
                            identity: ModelIconIdentity(
                                name: model.displayName,
                                provider: model.providerLabel,
                                modelID: model.modelId
                            ),
                            size: 20
                        )
                    }

                    VStack(alignment: .leading, spacing: 3) {
                        if sizeCategory.isAccessibilityCategory {
                            HStack(spacing: 9) {
                                ModelBrandIcon(
                                    identity: ModelIconIdentity(
                                        name: model.displayName,
                                        provider: model.providerLabel,
                                        modelID: model.modelId
                                    ),
                                    size: 24
                                )
                                Text(model.displayName)
                                    .lobsterFont(.cardTitle)
                                    .foregroundColor(locked ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.titleText)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let metadata {
                                RemoteModelPricingLabel(metadata: metadata, showsPromotions: true, showsMultiplier: true)
                            }
                        } else if hasPromotions, let metadata {
                            rowHeaderWithPromotions(
                                model: model,
                                locked: locked,
                                metadata: metadata
                            )
                        } else {
                            Text(model.displayName)
                                .lobsterFont(size: 16, weight: .regular)
                                .foregroundColor(locked ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.titleText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if !sizeCategory.isAccessibilityCategory, let metadata, metadata.multiplierLabel != nil {
                        RemoteModelPricingLabel(metadata: metadata, showsPromotions: false, showsMultiplier: true)
                    }

                    if !configurable {
                        trailingStatusIndicator(locked: locked, selected: selected)
                    }
                }
                .padding(.leading, 20)
                .padding(.trailing, configurable ? 4 : 18)
                .padding(.vertical, 14)
                .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(ModelPickerFlatRowButtonStyle())
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityValue(locked ? L10n.text("remote.model.locked") : "")
            .accessibilityHint(locked ? L10n.text("remote.model.subscription_hint") : "")
            .accessibilityIdentifier("modelPicker.choice.\(model.id)")

            if configurable {
                HStack(spacing: 2) {
                    Button(action: { openParameters(for: model) }) {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(LobsterScalePressStyle())
                    .accessibilityLabel(Text(L10n.text("modelPicker.params.accessibility", model.displayName)))
                    .accessibilityValue(Text(thinkingAccessibilitySummary(for: model) ?? ""))
                    .accessibilityIdentifier("modelPicker.config.\(model.id)")

                    if selected {
                        ModelPickerFlatCheckmark()
                    }
                }
                .padding(.trailing, selected ? 18 : 8)
            }
        }
        .opacity(locked ? 0.62 : 1)
    }

    @ViewBuilder private func trailingStatusIndicator(locked: Bool, selected: Bool) -> some View {
        if locked {
            LobsterIcon(.modelLock, size: 15)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
        } else if selected {
            ModelPickerFlatCheckmark()
        }
    }

    @ViewBuilder private func rowHeaderWithPromotions(
        model: RemoteModelCatalogItem,
        locked: Bool,
        metadata: ModelPickerPricing
    ) -> some View {
        let titleColor = locked ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.titleText
        let stacked = VStack(alignment: .leading, spacing: 4) {
            Text(model.displayName)
                .lobsterFont(size: 16, weight: .regular)
                .foregroundColor(titleColor)
                .lineLimit(1)
                .truncationMode(.tail)
            RemoteModelPricingLabel(metadata: metadata, showsPromotions: true, showsMultiplier: false)
        }

        if #available(iOS 16.0, *) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 7) {
                    Text(model.displayName)
                        .lobsterFont(size: 16, weight: .regular)
                        .foregroundColor(titleColor)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                    RemoteModelPricingLabel(metadata: metadata, showsPromotions: true, showsMultiplier: false)
                }
                stacked
            }
        } else {
            stacked
        }
    }

    private var emptySearchState: some View {
        VStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 24, weight: .regular))
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
            Text(L10n.text("modelPicker.search.emptyTitle"))
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            Text(L10n.text("modelPicker.search.emptyHint"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
            Button(action: { searchQuery = "" }) {
                Text(L10n.text("modelPicker.search.clear"))
                    .lobsterFont(size: 13.5, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 36)
                    .lobsterGlassControl(in: Capsule())
                    .frame(minHeight: 44)
            }
            .buttonStyle(LobsterScalePressStyle())
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
    }

    // MARK: - Actions & Diagnostics

    private func tapModelRow(_ model: RemoteModelCatalogItem) {
        if !model.available {
            if model.isSubscriptionLocked {
                LobsterHaptics.play(.warning)
                restrictedModel = model
            }
            return
        }
        dismissKeyboard()
        if !isSelected(model.id) {
            LobsterHaptics.play(.selectionChanged)
        }
        os_log("Model picker choice tapped; context=%{public}@ default=false",
               log: AppLog.renderer, type: .debug, context.rawValue)
        selectModel(model.id)
        if commitsOnRowTap {
            commitSelection()
        }
    }

    private var parameterSheetAnimation: Animation {
        reduceMotion ? .easeInOut(duration: 0.18) : .spring(response: 0.28, dampingFraction: 1.0)
    }

    private func openParameters(for model: RemoteModelCatalogItem) {
        guard model.available else { return }
        dismissKeyboard()
        LobsterHaptics.play(.selectionChanged)
        let initial = effectiveThinkingLevel(model)
            ?? (model.thinking.supportsToggle ? "off" : (model.thinking.enabledOptions.first ?? "off"))
        withAnimation(parameterSheetAnimation) {
            configuringDraft = ModelParameterDraft(
                model: model,
                initialLevel: initial,
                canReset: resetThinking != nil && isSelected(model.id)
            )
        }
    }

    private func dismissParameters() {
        withAnimation(parameterSheetAnimation) {
            configuringDraft = nil
        }
    }

    private func applyParameterResult(_ result: ModelParameterResult, for model: RemoteModelCatalogItem) {
        selectModel(model.id)
        if result.didReset, let resetThinking {
            os_log("Model picker thinking reset requested; context=%{public}@",
                   log: AppLog.renderer, type: .debug, context.rawValue)
            resetThinking()
        } else if result.level == "off" {
            os_log("Model picker thinking toggle requested; context=%{public}@ enabled=false",
                   log: AppLog.renderer, type: .debug, context.rawValue)
            thinkingEnabledBinding(model).wrappedValue = false
        } else {
            os_log("Model picker thinking level applied; context=%{public}@",
                   log: AppLog.renderer, type: .debug, context.rawValue)
            selectThinking(result.level, model)
        }
        if commitsOnRowTap {
            configuringDraft = nil
            commitSelection()
        } else {
            dismissParameters()
        }
    }

    private func commitSelection() {
        os_log("Model picker commit requested; context=%{public}@ source=%{public}@",
               log: AppLog.renderer, type: .info, context.rawValue, selectedSource.rawValue)
        done()
    }

    private func dismissWithoutCommit() {
        if let cancel {
            cancel()
        } else {
            presentationMode.wrappedValue.dismiss()
        }
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    // Log counts and row indexes only: no custom model names, credentials, or response bodies.
    private func logPricingMatches(_ catalog: ModelPricingCatalog?, trigger: String) {
        DiagnosticLog.record("model_picker_view revision=20261130.3 context=\(context.rawValue) trigger=\(trigger) environment=\(AppConfiguration.environment.rawValue) rows=\(models.count) price_loaded=\(catalog != nil)", category: .remote)
        for (index, model) in models.enumerated() {
            let hasID = !(model.modelId ?? "").isEmpty
            let matches = catalog?.textModels.filter { $0.modelId == model.modelId }.count ?? 0
            let metadata = catalog?.pickerMetadata(modelID: model.modelId, isSubscription: model.source == .subscription)
            DiagnosticLog.record("model_picker_match row=\(index) source=\(model.source.rawValue) has_id=\(hasID) matches=\(matches) rate=\(metadata?.multiplierLabel != nil) free=\(metadata?.limitedFree == true) priority=\(metadata?.subscriptionPriority == true)", category: .remote)
        }
    }
}

// MARK: - Level 2: Compact Per-Model Parameter Modal Sheet

private struct ModelParametersSheetShape: Shape {
    let radius: CGFloat

    func path(in rect: CGRect) -> Path {
        let path = UIBezierPath(
            roundedRect: rect,
            byRoundingCorners: [.topLeft, .topRight],
            cornerRadii: CGSize(width: radius, height: radius)
        )
        return Path(path.cgPath)
    }
}

private struct EffortPickerAnchor: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil

    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

private enum EffortSelectionCenter: AlignmentID {
    static func defaultValue(in dimensions: ViewDimensions) -> CGFloat {
        dimensions[VerticalAlignment.center]
    }
}

private extension VerticalAlignment {
    static let effortSelection = VerticalAlignment(EffortSelectionCenter.self)
}

private struct ModelParametersSheet: View {
    let model: RemoteModelCatalogItem
    let canReset: Bool
    let onCancel: () -> Void
    let onApply: (ModelParameterResult) -> Void

    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var draftLevel: String
    @State private var lastEnabledLevel: String
    @State private var didResetToDefault = false
    @State private var showsEffortOptions = false
    @State private var dragOffset: CGFloat = 0

    init(
        model: RemoteModelCatalogItem,
        initialLevel: String,
        canReset: Bool,
        onCancel: @escaping () -> Void,
        onApply: @escaping (ModelParameterResult) -> Void
    ) {
        self.model = model
        self.canReset = canReset
        self.onCancel = onCancel
        self.onApply = onApply
        _draftLevel = State(initialValue: initialLevel)
        let fallbackEnabled = model.thinking.preferredEnabledLevel
            ?? model.thinking.enabledOptions.first
            ?? "high"
        _lastEnabledLevel = State(initialValue: initialLevel != "off" ? initialLevel : fallbackEnabled)
    }

    private var showsToggle: Bool {
        model.thinking.supportsToggle
    }

    private var showsEffortPicker: Bool {
        !model.thinking.enabledOptions.isEmpty && (model.thinking.enabledOptions.count > 1 || !showsToggle)
    }

    private var isThinkingOn: Bool {
        draftLevel != "off"
    }

    private var thinkingToggleBinding: Binding<Bool> {
        Binding(
            get: { isThinkingOn },
            set: { enabled in
                didResetToDefault = false
                if enabled {
                    let restored = model.thinking.enabledOptions.contains(lastEnabledLevel)
                        ? lastEnabledLevel
                        : (model.thinking.preferredEnabledLevel ?? model.thinking.enabledOptions.first ?? "high")
                    draftLevel = restored
                    lastEnabledLevel = restored
                } else {
                    if draftLevel != "off" {
                        lastEnabledLevel = draftLevel
                    }
                    draftLevel = "off"
                }
            }
        )
    }

    private var effortDisplayValue: String {
        if isThinkingOn {
            return remoteThinkingLevelLabel(draftLevel)
        }
        return L10n.source("关闭")
    }

    private var rowCount: Int {
        (showsToggle ? 1 : 0) + (showsEffortPicker ? 1 : 0) + (canReset ? 1 : 0)
    }

    private var compactSheetHeight: CGFloat {
        76 + CGFloat(max(rowCount, 1)) * 58 + 72
    }

    private var resolvedSheetHeight: CGFloat {
        let preferred = sizeCategory.isAccessibilityCategory ? max(compactSheetHeight, 360) : compactSheetHeight
        let maxHeight: CGFloat = verticalSizeClass == .compact ? 260 : 480
        return min(preferred, maxHeight)
    }

    private var dismissDragGesture: some Gesture {
        DragGesture(minimumDistance: 8, coordinateSpace: .local)
            .onChanged { value in
                guard value.translation.height > 0,
                      value.translation.height > abs(value.translation.width) else {
                    return
                }
                dragOffset = value.translation.height
            }
            .onEnded { value in
                let isVerticalDismiss = value.translation.height > abs(value.translation.width)
                    && (value.translation.height > 72 || value.predictedEndTranslation.height > 140)
                if isVerticalDismiss {
                    onCancel()
                } else {
                    withAnimation(.spring(response: 0.25, dampingFraction: 1.0)) {
                        dragOffset = 0
                    }
                }
            }
    }

    var body: some View {
        sheetBody
            .frame(maxWidth: .infinity)
            .frame(height: resolvedSheetHeight, alignment: .top)
            .background(
                ModelParametersSheetShape(radius: 32)
                    .fill(LobsterTheme.Colors.modalSurface)
                    .shadow(color: Color.black.opacity(0.28), radius: 20, x: 0, y: -4)
                    .ignoresSafeArea(edges: .bottom)
            )
            .offset(y: max(0, dragOffset))
            .gesture(dismissDragGesture)
            .accessibilityHidden(showsEffortOptions)
            .frame(maxHeight: .infinity, alignment: .bottom)
            .overlayPreferenceValue(EffortPickerAnchor.self) { anchor in
                // A system Menu can temporarily hide the presenting model sheet on iPhone.
                if showsEffortOptions, let anchor {
                    effortOptionsOverlay(anchor: anchor)
                }
            }
            .accessibilityAddTraits(.isModal)
    }

    private var sheetBody: some View {
        VStack(spacing: 0) {
            ZStack {
                Text(model.displayName)
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                    .padding(.horizontal, 92)
                    .accessibilityAddTraits(.isHeader)

                HStack(spacing: 12) {
                    ModelPickerGlassCircleButton(
                        systemImage: "xmark",
                        accessibilityLabel: L10n.source("关闭"),
                        accessibilityIdentifier: "modelPicker.params.close",
                        action: onCancel
                    )
                    Spacer(minLength: 8)
                    ModelPickerGlassCapsuleButton(
                        title: L10n.source("完成"),
                        enabled: true,
                        accessibilityIdentifier: "modelPicker.params.done",
                        action: {
                            LobsterHaptics.play(.selectionChanged)
                            onApply(ModelParameterResult(level: draftLevel, didReset: didResetToDefault))
                        }
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 10)

            ScrollView {
                VStack(spacing: 0) {
                    if showsToggle {
                        thinkingToggleRow
                        if showsEffortPicker || canReset {
                            ModelPickerFlatDivider()
                        }
                    }

                    if showsEffortPicker {
                        effortPickerRow
                        if canReset {
                            ModelPickerFlatDivider()
                        }
                    }

                    if canReset {
                        resetRow
                    }
                }
                .padding(.top, 4)
                .padding(.bottom, 24)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    private var thinkingToggleRow: some View {
        HStack(spacing: 12) {
            Text(L10n.text("modelPicker.params.thinkingToggle"))
                .lobsterFont(size: 16, weight: .regular)
                .foregroundColor(LobsterTheme.Colors.titleText)
            Spacer(minLength: 12)
            Toggle(L10n.text("modelPicker.params.thinkingToggle"), isOn: thinkingToggleBinding)
                .labelsHidden()
                .lobsterSwitch()
                .accessibilityIdentifier("modelPicker.params.thinkingToggle")
        }
        .padding(.horizontal, 20)
        .frame(minHeight: 56)
    }

    private var effortPickerRow: some View {
        Button {
            showsEffortOptions = true
        } label: {
            HStack(spacing: 12) {
                Text(L10n.text("modelPicker.params.effort"))
                    .lobsterFont(size: 16, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .anchorPreference(key: EffortPickerAnchor.self, value: .bounds) { $0 }
                Spacer(minLength: 12)
                HStack(spacing: 5) {
                    Text(effortDisplayValue)
                        .lobsterFont(size: 16, weight: .regular)
                        .foregroundColor(
                            isThinkingOn
                                ? LobsterTheme.Colors.secondaryText
                                : LobsterTheme.Colors.tertiaryText
                        )
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 20)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(PlainButtonStyle())
        .accessibilityLabel(Text(L10n.text("modelPicker.params.effort")))
        .accessibilityValue(Text(effortDisplayValue))
        .accessibilityIdentifier("modelPicker.params.effort")
    }

    private func effortOptionsOverlay(anchor: Anchor<CGRect>) -> some View {
        GeometryReader { geometry in
            let shape = RoundedRectangle(cornerRadius: 22, style: .continuous)
            let label = geometry[anchor]
            let height = geometry.size.height
            Color.clear
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { showsEffortOptions = false }
                .accessibilityHidden(true)
            Color.clear.overlay(alignment: .topTrailing) {
                Group {
                    if #available(iOS 16.0, *) {
                        ViewThatFits(in: .vertical) {
                            effortOptions
                            ScrollView { effortOptions }
                        }
                    } else {
                        ScrollView { effortOptions }
                    }
                }
                .frame(maxWidth: 320)
                .clipShape(shape)
                .lobsterGlassControl(in: shape, interactive: false)
                .padding(.leading, label.maxX + 12)
                .padding(.trailing, 16)
                .padding(.vertical, 12)
                .alignmentGuide(.top) { dimensions in
                    // Align the checked row with the picker, shifting only to keep the menu on screen.
                    let top = label.midY - dimensions[.effortSelection]
                    return -max(0, min(top, height - dimensions.height))
                }
                .accessibilityAction(.escape) { showsEffortOptions = false }
            }
        }
    }

    private var effortOptions: some View {
        VStack(spacing: 0) {
            ForEach(model.thinking.enabledOptions, id: \.self) { level in
                let selected = draftLevel == level
                let title = model.thinking.default == level
                    ? L10n.text("modelPicker.params.defaultOption", remoteThinkingLevelLabel(level))
                    : remoteThinkingLevelLabel(level)
                let description = Self.thinkingLevelDescription(level)
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    didResetToDefault = false
                    draftLevel = level
                    lastEnabledLevel = level
                    showsEffortOptions = false
                } label: {
                    HStack(spacing: 8) {
                        if selected {
                            ModelPickerFlatCheckmark()
                                .alignmentGuide(.effortSelection) { $0[VerticalAlignment.center] }
                        } else {
                            ModelPickerFlatCheckmark().hidden()
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(title)
                                .lobsterFont(size: 16, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                            if let description {
                                Text(description)
                                    .lobsterFont(.caption)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(ModelPickerFlatRowButtonStyle())
                .accessibilityLabel(Text(title))
                .accessibilityHint(Text(description ?? ""))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.vertical, 6)
    }

    private var resetRow: some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            didResetToDefault = true
            let defaultLevel = model.thinking.default
                ?? (model.thinking.supportsToggle ? "off" : (model.thinking.enabledOptions.first ?? "off"))
            draftLevel = defaultLevel
            if defaultLevel != "off" {
                lastEnabledLevel = defaultLevel
            }
        } label: {
            HStack {
                Text(L10n.source("恢复默认"))
                    .lobsterFont(size: 16, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.switchOn)
                Spacer()
            }
            .padding(.horizontal, 20)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(ModelPickerFlatRowButtonStyle())
        .accessibilityIdentifier("modelPicker.params.reset")
    }

    private static func thinkingLevelDescription(_ level: String) -> String? {
        switch level {
        case "off": return L10n.text("modelPicker.thinking.desc.off")
        case "minimal": return L10n.text("modelPicker.thinking.desc.minimal")
        case "low": return L10n.text("modelPicker.thinking.desc.low")
        case "medium": return L10n.text("modelPicker.thinking.desc.medium")
        case "high": return L10n.text("modelPicker.thinking.desc.high")
        case "xhigh": return L10n.text("modelPicker.thinking.desc.xhigh")
        case "max": return L10n.text("modelPicker.thinking.desc.max")
        default: return nil
        }
    }
}

func remoteThinkingLevelLabel(_ level: String) -> String {
    switch level {
    case "off": return L10n.source("关闭")
    case "minimal": return L10n.source("极低")
    case "low": return L10n.source("低")
    case "medium": return L10n.source("中")
    case "high": return L10n.source("高")
    case "xhigh": return L10n.source("超高")
    case "max": return L10n.source("最大")
    default: return level
    }
}

/// Desktop-style promotional pills (free, priority, admin customTag) and a separate, tabular cost column.
/// These are presentation metadata, never input-selection or purchase authority.
struct RemoteModelPricingLabel: View {
    let metadata: ModelPickerPricing
    var showsPromotions = true
    var showsMultiplier = true
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .caption2) private var multiplierColumnWidth: CGFloat = 42

    var body: some View {
        HStack(alignment: .center, spacing: 6) {
            if showsPromotions && metadata.hasPromotions {
                HStack(spacing: 4) {
                    if metadata.limitedFree { badge(free: true) }
                    if metadata.subscriptionPriority { badge(free: false) }
                    if let customTag = metadata.customTag { customTagBadge(customTag) }
                }
            }
            if showsMultiplier, let label = metadata.multiplierLabel {
                Text(label)
                    .lobsterFont(size: 12, weight: metadata.limitedFree ? .medium : .regular)
                    .monospacedDigit()
                    .frame(minWidth: sizeCategory.isAccessibilityCategory ? 0 : multiplierColumnWidth, alignment: .trailing)
                    .foregroundColor(metadata.limitedFree ? LobsterTheme.Colors.modelFreeTagText : LobsterTheme.Colors.tertiaryText)
                    .accessibilityLabel(L10n.text("pricing.multiplier_accessibility", label))
            }
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private func badge(free: Bool) -> some View {
        HStack(spacing: 2.5) {
            LobsterIcon(free ? .gift : .modelSubscriptionPriority, size: free ? 10.5 : 12)
            Text(L10n.text(free ? "pricing.free" : "pricing.priority"))
                .lobsterFont(size: 10, weight: .medium)
        }
        .foregroundColor(free ? LobsterTheme.Colors.modelFreeTagText : LobsterTheme.Colors.modelPriorityTagText)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(free ? LobsterTheme.Colors.modelFreeTagSurface : LobsterTheme.Colors.modelPriorityTagSurface)
        .clipShape(Capsule())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func customTagBadge(_ tag: ModelCustomTag) -> some View {
        let isEnglish = L10n.locale.languageCode?.lowercased() == "en"
        let label = tag.resolvedLabel(isEnglish: isEnglish)
        let hex = tag.resolvedColorHex
        let foreground = Color(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
        let pill = HStack(spacing: 3) {
            if let iconURL = tag.iconURL {
                AsyncImage(url: iconURL) { phase in
                    if case .success(let image) = phase {
                        image
                            .resizable()
                            .scaledToFit()
                            .frame(width: 11, height: 11)
                    }
                }
                .accessibilityHidden(true)
            }
            if let label {
                Text(label)
                    .lobsterFont(size: 10, weight: .medium)
            }
        }
        .foregroundColor(foreground)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(foreground.opacity(colorScheme == .dark ? 0.16 : 0.11))
        .clipShape(Capsule())

        if label != nil {
            pill.accessibilityElement(children: .combine)
        } else {
            pill
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(tag.accessibilityText(isEnglish: isEnglish)))
        }
    }
}

/// Reserve the same trailing space for selected and unselected rows.
struct RemotePickerSelectionIndicator: View {
    let isSelected: Bool

    var body: some View {
        ZStack {
            if isSelected {
                ZStack {
                    Circle().fill(LobsterTheme.Colors.catalogAccent)
                    LobsterIcon(.check, size: 12)
                        .foregroundColor(LobsterTheme.Colors.pickerOnAccent)
                }
                .frame(width: 20, height: 20)
            }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }
}

/// Keep Agent and model picker actions visually consistent without shrinking their hit targets.
struct RemotePickerDoneButton: View {
    var title: String = L10n.source("完成")
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .lobsterFont(.buttonLabel)
                .fixedSize(horizontal: false, vertical: true)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(LobsterTheme.Colors.elevatedSurface.opacity(0.7))
                .clipShape(Capsule())
                .overlay(Capsule().stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 1))
                .opacity(isEnabled ? 1 : 0.45)
                .frame(minWidth: 64, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }
}

/// Hide the system toolbar's additional glass background when drawing our own capsule.
struct RemotePickerDoneToolbar: ViewModifier {
    var isEnabled = true
    var title = L10n.source("完成")
    var cancel: (() -> Void)? = nil
    let action: () -> Void

    @ViewBuilder func body(content: Content) -> some View {
        let screen = content.toolbar {
            if let cancel = cancel {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.source("取消"), action: cancel)
                }
            }
        }
        if #available(iOS 26.0, *) {
            screen.toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    doneButton
                }
                .sharedBackgroundVisibility(.hidden)
            }
        } else {
            screen.toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    doneButton
                }
            }
        }
    }

    private var doneButton: some View {
        RemotePickerDoneButton(title: title, action: action)
            .disabled(!isEnabled)
    }
}

/// Shared semantic tags for model capabilities and Agent defaults.
enum RemotePickerTagKind {
    case image, thinking, tools, defaultAgent

    var surface: Color {
        switch self {
        case .image: return LobsterTheme.Colors.pickerImageTagSurface
        case .thinking, .tools: return LobsterTheme.Colors.pickerToolsTagSurface
        case .defaultAgent: return LobsterTheme.Colors.pickerDefaultAgentTagSurface
        }
    }

    var foreground: Color {
        switch self {
        case .image: return LobsterTheme.Colors.pickerImageTagText
        case .thinking, .tools: return LobsterTheme.Colors.pickerToolsTagText
        case .defaultAgent: return LobsterTheme.Colors.pickerDefaultAgentTagText
        }
    }
}

struct RemotePickerTag: View {
    let title: String
    let kind: RemotePickerTagKind

    var body: some View {
        Text(title)
            .lobsterFont(.badge)
            .foregroundColor(kind.foreground)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(kind.surface)
            .cornerRadius(5)
    }
}
