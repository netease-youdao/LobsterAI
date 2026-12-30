import SwiftUI
import UIKit
import os.log

#if !REMOTE_UNIT_TESTS
struct AgentSettingsContext: Identifiable, Equatable {
    let deviceID: String
    let agentID: String
    let name: String
    let icon: String?
    var sourceSessionID: String? = nil
    var id: String { "\(deviceID)/\(agentID)" }
}

private struct AgentSettingsOwnerKey: EnvironmentKey {
    static let defaultValue = "local"
}

extension EnvironmentValues {
    var agentSettingsOwner: String {
        get { self[AgentSettingsOwnerKey.self] }
        set { self[AgentSettingsOwnerKey.self] = newValue }
    }
}

struct RemoteAgentSettingsContainerView: View {
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let context: AgentSettingsContext
    var handlesRootEdgeSwipeBack = true
    var embeddedInSheet = false
    var onDetailPresentationChanged: ((Bool) -> Void)? = nil
    let close: () -> Void
    @Environment(\.agentSettingsOwner) private var owner

    var body: some View {
        let device = viewModel.devices.first(where: { $0.deviceId == context.deviceID })
        AgentSettingsView(
            context: context,
            owner: owner,
            candidates: viewModel.agentCatalogs[context.deviceID]?.items ?? [],
            models: device.map { viewModel.modelPickerItems(on: $0) } ?? [],
            deviceName: device?.displayName,
            deviceOnline: device.map { $0.connectionStatus == "online" },
            reader: viewModel.settingsReader(deviceID: context.deviceID, agentID: context.agentID),
            refreshModels: {
                if let device = viewModel.devices.first(where: { $0.deviceId == context.deviceID }) {
                    viewModel.refreshInputMetadata(on: device)
                }
            },
            conversation: viewModel.settingsConversation,
            observeConversation: { section in
                viewModel.observeSettingsConversation(
                    deviceID: context.deviceID,
                    agentID: context.agentID,
                    section: section,
                    sourceSessionID: context.sourceSessionID
                )
            },
            handlesRootEdgeSwipeBack: handlesRootEdgeSwipeBack,
            embeddedInSheet: embeddedInSheet,
            onDetailPresentationChanged: onDetailPresentationChanged,
            close: close
        )
        .id([owner, viewModel.settingsScopeKey ?? "", context.id])
        .onAppear { RemoteSyncDiagnostics.record("settings_view appeared") }
        .onDisappear { RemoteSyncDiagnostics.record("settings_view disappeared") }
    }
}

private struct AgentSettingsModelPreview: Equatable {
    let displayName: String?
    let iconIdentity: ModelIconIdentity?
    let thinkingLevel: String?
    let inherited: Bool
    let isUnconfigured: Bool
}

struct AgentSettingsView: View {
    let context: AgentSettingsContext
    let models: [RemoteModelCatalogItem]
    let close: () -> Void
    private let candidates: [RemoteAgentCatalogItem]
    private let deviceName: String?
    private let deviceOnline: Bool?
    private let refreshModels: () -> Void
    private let legacyDraftKey: String?
    private let observeConversation: (RemoteAgentSettingsSection) -> Void
    private let handlesRootEdgeSwipeBack: Bool
    private let embeddedInSheet: Bool
    private let onDetailPresentationChanged: ((Bool) -> Void)?
    @ObservedObject private var conversation: RemoteSettingsConversation
    @StateObject private var store: RemoteAgentSettingsStore
    @State private var section: RemoteAgentSettingsSection?
    @State private var mountedDetailSection: RemoteAgentSettingsSection?
    @State private var showsDetail = false
    @State private var detailPresentationProgress: CGFloat = 0
    @State private var editing = false
    @State private var editingRevision: String?
    @State private var directLaunchSection: RemoteAgentSettingsSection?
    @State private var lastDirectSection: RemoteAgentSettingsSection?
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(context: AgentSettingsContext, owner: String, candidates: [RemoteAgentCatalogItem],
         models: [RemoteModelCatalogItem],
         deviceName: String? = nil,
         deviceOnline: Bool? = nil,
         reader: RemoteAgentSettingsReader? = nil, refreshModels: @escaping () -> Void = {},
         conversation: RemoteSettingsConversation? = nil,
         observeConversation: @escaping (RemoteAgentSettingsSection) -> Void = { _ in },
         handlesRootEdgeSwipeBack: Bool = true,
         embeddedInSheet: Bool = false,
         onDetailPresentationChanged: ((Bool) -> Void)? = nil,
         close: @escaping () -> Void) {
        self.context = context; self.models = models; self.close = close
        self.candidates = candidates
        self.deviceName = deviceName
        self.deviceOnline = deviceOnline
        self.refreshModels = refreshModels
        self.conversation = conversation ?? RemoteSettingsConversation()
        self.observeConversation = observeConversation
        self.handlesRootEdgeSwipeBack = handlesRootEdgeSwipeBack
        self.embeddedInSheet = embeddedInSheet
        self.onDetailPresentationChanged = onDetailPresentationChanged
        // View construction must be side-effect free: defaults writes can invalidate
        // the consent/root container and construct this view again.
        legacyDraftKey = (try? JSONEncoder().encode([owner, context.deviceID, context.agentID]))
            .map { "agentSettings.localDraft.v1." + $0.base64EncodedString() }
        _store = StateObject(wrappedValue: RemoteAgentSettingsStore(deviceID: context.deviceID,
            agentID: context.agentID, reader: reader))
    }

    var body: some View {
        GeometryReader { geometry in
            ZStack {
                overview(width: geometry.size.width)
                    .lobsterTopBar { navigation(title: L10n.source("助手设置"), isDetail: false) }
                    .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
                    .offset(x: reduceMotion ? 0 : -geometry.size.width * 0.25 * detailPresentationProgress)
                    .allowsHitTesting(!showsDetail).accessibilityHidden(showsDetail)
                if let detailSection = mountedDetailSection {
                    detail(detailSection)
                        .lobsterTopBar { navigation(title: L10n.source(detailSection.detailTitle), isDetail: true) }
                        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
                        .lobsterRetainedPush(isPresented: showsDetail, isInteractive: showsDetail,
                            width: geometry.size.width, presentationProgress: $detailPresentationProgress,
                            back: goBack, onDismiss: finishDetailDismissal)
                        .allowsHitTesting(showsDetail).accessibilityHidden(!showsDetail).zIndex(1)
                }
            }
            // The moving page includes the status-bar and home-indicator areas.
            // Clipping to the content rect leaves fixed strips above/below it.
            .mask { Rectangle().ignoresSafeArea() }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .lobsterEdgeSwipeBack(isEnabled: handlesRootEdgeSwipeBack && !showsDetail, preserveTranslationOnCommit: true, action: goBack)
        .onAppear {
            if conversation.matches(deviceID: context.deviceID, agentID: context.agentID) { conversation.refresh() }
            // Only migrate an existing draft, outside SwiftUI body evaluation.
            if let key = legacyDraftKey, UserDefaults.standard.object(forKey: key) != nil {
                UserDefaults.standard.removeObject(forKey: key)
            }
            startPrefetch()
        }
        .onDisappear {
            trace("disappeared")
            onDetailPresentationChanged?(false)
            clearVolatileState()
        }
        .onChange(of: showsDetail) { presented in
            onDetailPresentationChanged?(presented)
        }
        .onChange(of: conversation.revisionSignature) { _ in
            guard conversation.matches(deviceID: context.deviceID, agentID: context.agentID) else { return }
            for item in RemoteAgentSettingsSection.allCases {
                if let revision = conversation.revision(for: item),
                   let cachedRevision = store.cachedContents[item]?.revision,
                   revision != cachedRevision {
                    store.invalidateCachedSection(item)
                }
            }
            guard let section, showsDetail,
                  let revision = conversation.revision(for: section), revision != store.content?.revision else { return }
            load(section, bypassCache: true)
        }
        .onChange(of: store.content?.revision) { newRevision in
            if editing && newRevision != editingRevision {
                editing = false
                editingRevision = nil
            }
            if directLaunchSection != nil {
                resolveDirectLaunchIfNeeded()
            }
            if let section, store.content != nil, store.permission?.conversationEditable == true {
                observeConversation(section)
            }
        }
        .onChange(of: store.isLoading) { _ in
            resolveDirectLaunchIfNeeded()
        }
        .onChange(of: store.message) { _ in
            resolveDirectLaunchIfNeeded()
        }
        .onChange(of: store.permission?.directEditable) { allowed in
            if allowed != true {
                editing = false
                editingRevision = nil
            }
        }
        .sheet(isPresented: $editing, onDismiss: handleEditorDismiss) {
            if let section = section, let value = store.content?.value {
                AgentSettingsDirectEditor(section: section, value: value, models: models, candidates: candidates,
                    canSave: store.canSave(section) && !store.isSaving, cancel: { editing = false }) { draft in
                    guard store.canSave(section), !store.isSaving else { return }
                    editing = false
                    store.save(draft)
                }
            }
        }
        // A UIKit-hosted SwiftUI view can report a background scenePhase while the app is active.
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            trace("foreground")
            if showsDetail {
                refresh()
            } else {
                startPrefetch()
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            trace("background")
            clearTransientContent()
        }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("RemoteAccessChanged"))) { _ in invalidate() }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("RemoteDeviceChanged"))) { _ in invalidate() }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("RemoteSyncTargetChanged"))) { _ in clearVolatileState(); close() }
        .onReceive(NotificationCenter.default.publisher(for: Notification.Name("RemoteProtocolBlocked"))) { _ in clearVolatileState(); close() }
    }

    private func navigation(title: String, isDetail: Bool) -> some View {
        HStack(spacing: 8) {
            LobsterNavigationBackButton(action: goBack)
                .accessibilityIdentifier(isDetail ? "agentSettings.detailBack" : "agentSettings.overviewBack")
                .accessibilityHidden(isDetail ? !showsDetail : showsDetail)
            Text(title)
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .frame(maxWidth: .infinity)
                .accessibilityAddTraits(.isHeader)
            Color.clear.frame(width: LobsterTheme.Metrics.iconButton, height: LobsterTheme.Metrics.iconButton)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14)
        .padding(.top, embeddedInSheet && !duo ? 4 : 0)
        .frame(minHeight: 56)
    }

    private var catalogEntry: RemoteAgentCatalogItem? {
        candidates.first { $0.agentId == context.agentID }
    }

    private var isMainAgent: Bool {
        RemoteAgentPresentation.isMainAgent(agentId: context.agentID, kind: catalogEntry?.kind)
    }

    private var displayAgentName: String {
        RemoteAgentPresentation.displayName(
            agentId: context.agentID,
            name: context.name.isEmpty ? catalogEntry?.name : context.name,
            kind: catalogEntry?.kind
        )
    }

    private var resolvedModelPreview: AgentSettingsModelPreview? {
        if let value = store.cachedContents[.model]?.value {
            if value.selectionState == "unconfigured" {
                return AgentSettingsModelPreview(
                    displayName: nil, iconIdentity: nil, thinkingLevel: nil,
                    inherited: value.inherited == true, isUnconfigured: true
                )
            }
            if let matched = models.first(where: { $0.modelRef == value.modelRef && $0.version == value.modelVersion }) {
                return AgentSettingsModelPreview(
                    displayName: matched.displayName,
                    iconIdentity: ModelIconIdentity(name: matched.displayName, provider: matched.providerLabel, modelID: matched.modelId),
                    thinkingLevel: value.thinkingLevel,
                    inherited: value.inherited == true,
                    isUnconfigured: false
                )
            }
        }
        // The catalog can still describe the model from before the confirmed save.
        guard store.unavailableAgentMessage == nil, store.refreshingSavedSection != .model, let entry = catalogEntry else { return nil }
        if let ref = entry.defaultInput?.modelRef, let version = entry.defaultInput?.modelVersion,
           let matched = models.first(where: { $0.modelRef == ref && $0.version == version }) {
            return AgentSettingsModelPreview(
                displayName: matched.displayName,
                iconIdentity: ModelIconIdentity(name: matched.displayName, provider: matched.providerLabel, modelID: matched.modelId),
                thinkingLevel: entry.defaultInput?.thinkingLevel,
                inherited: false,
                isUnconfigured: false
            )
        }
        if let label = entry.defaultModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return AgentSettingsModelPreview(
                displayName: label,
                iconIdentity: nil,
                thinkingLevel: entry.defaultInput?.thinkingLevel,
                inherited: false,
                isUnconfigured: false
            )
        }
        return nil
    }

    private var prefetchedCollaborators: [RemoteAgentSettingsOperation.Value.Agent]? {
        guard let value = store.cachedContents[.collaboration]?.value,
              value.requiresLocalCleanup != true else { return nil }
        return value.selected
    }

    private var prefetchedIdentityExcerpt: String? {
        guard let content = store.cachedContents[.identity],
              content.documentState == "present",
              let raw = content.value?.text else { return nil }
        return AgentSettingsMarkdownParser.plainExcerpt(from: raw)
    }

    private var modelRowSubtitle: String {
        if let preview = resolvedModelPreview {
            if preview.isUnconfigured {
                return L10n.source("尚未配置默认模型")
            }
            if let thinking = preview.thinkingLevel, !thinking.isEmpty, thinking != "off" {
                return L10n.source("思考等级") + " · " + remoteThinkingLevelLabel(thinking)
            }
            if preview.inherited {
                return L10n.source("继承电脑端默认配置")
            }
        }
        return L10n.source("新建对话时默认使用")
    }

    private var overviewStatusVisible: Bool {
        !showsDetail && (store.isSaving || (directLaunchSection != nil && store.isLoading)
            || store.saveMessage != nil || store.unavailableAgentMessage != nil)
    }

    private func overview(width: CGFloat) -> some View {
        let split = LobsterDuoLayout.usesColumns(enabled: duo, width: width, largeText: sizeCategory.isAccessibilityCategory)
        return ScrollView(showsIndicators: false) {
            LobsterAdaptiveColumns(split: split, spacing: split ? 20 : 16) {
                VStack(alignment: .leading, spacing: 12) {
                    identityHeaderCard
                    if overviewStatusVisible {
                        overviewStatusBanner
                    }
                }
                .frame(maxWidth: split ? 360 : .infinity, alignment: .leading)

                VStack(alignment: .leading, spacing: 18) {
                    // 1. Role & Rules spotlight card (aligned with Desktop Figure 2)
                    VStack(alignment: .leading, spacing: 8) {
                        sectionHeader(L10n.source("角色与规则"))
                        settingsCard {
                            settingsRow(
                                section: .identity,
                                icon: .documentText,
                                title: L10n.source("助手身份"),
                                subtitle: prefetchedIdentityExcerpt ?? L10n.source("查看定位、做事方式与输出风格"),
                                isBusy: false
                            ) { EmptyView() }
                        }
                    }

                    // 2. Basic / Runtime settings card (Model + Collaboration, direct-to-sheet)
                    VStack(alignment: .leading, spacing: 8) {
                        sectionHeader(L10n.source("基础配置"))
                        settingsCard {
                            settingsRow(
                                section: .model,
                                icon: .model,
                                title: L10n.source("默认模型"),
                                subtitle: modelRowSubtitle,
                                isBusy: store.isLoading && (directLaunchSection == .model || store.refreshingSavedSection == .model)
                            ) {
                                modelRowTrailing
                            }
                            rowDivider
                            settingsRow(
                                section: .collaboration,
                                icon: .users,
                                title: L10n.source("协作成员"),
                                subtitle: L10n.source("允许参与协作的其他助手"),
                                isBusy: store.isLoading && (directLaunchSection == .collaboration || store.refreshingSavedSection == .collaboration)
                            ) {
                                collaborationRowTrailing
                            }
                        }
                    }

                    // 3. Memory & Profile card (in-memory prefetched context documents)
                    VStack(alignment: .leading, spacing: 8) {
                        sectionHeader(L10n.source("记忆与画像"))
                        settingsCard {
                            settingsRow(
                                section: .memory,
                                icon: .brain,
                                title: L10n.source("助手记忆"),
                                subtitle: L10n.source("助手在长期协作中记住的内容"),
                                isBusy: false
                            ) { EmptyView() }
                            rowDivider
                            settingsRow(
                                section: .userProfile,
                                icon: .userFilled,
                                title: L10n.source("关于你"),
                                subtitle: L10n.source("你的身份背景与偏好设置"),
                                isBusy: false
                            ) { EmptyView() }
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(maxWidth: duo ? LobsterDuoLayout.formContentWidth(enabled: true, split: split) : 680)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity)
        }
        .accessibilityIdentifier("agentSettings.overview")
    }

    private var identityHeaderCard: some View {
        settingsCard {
            Group {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 12) {
                        headerAvatar
                        headerIdentityText
                    }
                } else {
                    HStack(alignment: .center, spacing: 14) {
                        headerAvatar
                        headerIdentityText
                        Spacer(minLength: 0)
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var headerAvatar: some View {
        AgentAvatarIcon(icon: context.icon, size: 52, isMainAgent: isMainAgent)
            .accessibilityHidden(true)
    }

    private var headerIdentityText: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                Text(displayAgentName)
                    .lobsterFont(size: 19, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .fixedSize(horizontal: false, vertical: true)
                if isMainAgent {
                    Text(L10n.source("默认"))
                        .lobsterFont(size: 11.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.pricingCurrentText)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(LobsterTheme.Colors.pricingCurrentSurface, in: Capsule())
                }
            }
            hostStatusPill
        }
    }

    private var hostStatusPill: some View {
        HStack(spacing: 6) {
            if let online = deviceOnline {
                Circle()
                    .fill(online ? LobsterTheme.Colors.statusOnline : LobsterTheme.Colors.tertiaryText)
                    .frame(width: 6, height: 6)
                    .accessibilityHidden(true)
            } else {
                LobsterIcon(.computer, size: 12)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .accessibilityHidden(true)
            }
            Text(hostStatusLabel)
                .lobsterFont(size: 12.5, weight: .regular)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(LobsterTheme.Colors.secondarySurface, in: Capsule())
    }

    private var hostStatusLabel: String {
        let trimmed = deviceName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmed.isEmpty {
            if let online = deviceOnline {
                return trimmed + " · " + L10n.source(online ? "在线" : "离线")
            }
            return trimmed
        }
        if let online = deviceOnline {
            return L10n.source("电脑端助手") + " · " + L10n.source(online ? "在线" : "离线")
        }
        return L10n.source("电脑端助手")
    }

    private var overviewStatusBanner: some View {
        settingsCard {
            VStack(alignment: .leading, spacing: 10) {
                if store.isSaving {
                    HStack(spacing: 10) {
                        LobsterActivityIndicator(size: 16)
                        Text(L10n.source("正在等待电脑确认保存…"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else if directLaunchSection != nil && store.isLoading {
                    HStack(spacing: 10) {
                        LobsterActivityIndicator(size: 16)
                        Text(L10n.source(store.isWaitingForAccess ? "正在连接电脑上的设置…" : "正在读取设置…"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else if let saveMessage = store.saveMessage ?? store.unavailableAgentMessage {
                    HStack(alignment: .center, spacing: 10) {
                        if saveMessage == L10n.source("设置已保存") {
                            LobsterIcon(.checkCircleFilled, size: 16)
                                .foregroundColor(LobsterTheme.Colors.catalogSuccess)
                                .accessibilityHidden(true)
                        } else {
                            LobsterIcon(.alertCircle, size: 16)
                                .foregroundColor(LobsterTheme.Colors.catalogWarning)
                                .accessibilityHidden(true)
                        }
                        Text(saveMessage)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 0)
                    }
                    if store.canRetrySavedRefresh, let message = store.message {
                        Text(message)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if store.canRetrySavedRefresh || store.saveNeedsCheck || store.unavailableAgentMessage != nil {
                        Button(action: store.unavailableAgentMessage == nil ? retryLastDirectSection : startPrefetch) {
                            Text(L10n.source("重新检查"))
                                .lobsterFont(size: 14, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.primaryActionText)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 36)
                                .background(LobsterTheme.Colors.primaryActionSurface, in: Capsule())
                        }
                        .buttonStyle(HomeRecentTaskButtonStyle())
                        .frame(minHeight: 44, alignment: .leading)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var modelRowTrailing: some View {
        if let preview = resolvedModelPreview {
            if preview.isUnconfigured {
                Text(L10n.source("未配置"))
                    .lobsterFont(size: 13, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .lineLimit(1)
            } else if let name = preview.displayName, !name.isEmpty {
                HStack(spacing: 5) {
                    if let identity = preview.iconIdentity {
                        ModelBrandIcon(identity: identity, size: 14)
                            .accessibilityHidden(true)
                    }
                    Text(name)
                        .lobsterFont(size: 13, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineLimit(1)
                }
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(LobsterTheme.Colors.secondarySurface, in: Capsule())
            }
        }
    }

    @ViewBuilder
    private var collaborationRowTrailing: some View {
        if let selected = prefetchedCollaborators {
            if selected.isEmpty {
                Text(L10n.source("未配置"))
                    .lobsterFont(size: 13, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .lineLimit(1)
            } else {
                HStack(spacing: 6) {
                    HStack(spacing: -6) {
                        ForEach(Array(selected.prefix(3).enumerated()), id: \.element.agentId) { _, agent in
                            let entry = candidates.first { $0.agentId == agent.agentId }
                            let isMain = RemoteAgentPresentation.isMainAgent(agentId: agent.agentId, kind: entry?.kind)
                            AgentAvatarIcon(icon: entry?.icon ?? agent.icon, size: 22, isMainAgent: isMain)
                                .overlay(Circle().stroke(LobsterTheme.Colors.elevatedSurface, lineWidth: 1.5))
                                .accessibilityHidden(true)
                        }
                    }
                    Text(L10n.text("agentSettings.collaboratorCount", selected.count))
                        .lobsterFont(size: 13, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .lineLimit(1)
                }
            }
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .lobsterFont(size: 13, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, 6)
    }

    private func settingsCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 0, content: content)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
    }

    private var rowDivider: some View {
        Rectangle()
            .fill(LobsterTheme.Colors.separator)
            .frame(height: 0.5)
            .padding(.leading, 64)
            .padding(.trailing, 16)
    }

    private func settingsRow<Trailing: View>(
        section item: RemoteAgentSettingsSection,
        icon: LobsterIconName,
        title: String,
        subtitle: String,
        isBusy: Bool,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        Button {
            openSection(item)
        } label: {
            Group {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 12) {
                            rowIconBadge(icon)
                            Text(title)
                                .lobsterFont(size: 16, weight: .medium)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            rowAccessory(isBusy: isBusy)
                        }
                        Text(subtitle)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                        trailing()
                    }
                } else {
                    HStack(spacing: 12) {
                        rowIconBadge(icon)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(title)
                                .lobsterFont(size: 15.5, weight: .medium)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .lineLimit(1)
                            Text(subtitle)
                                .lobsterFont(size: 12.5, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: 8)
                        if !isBusy {
                            trailing()
                                .layoutPriority(1)
                        }
                        rowAccessory(isBusy: isBusy)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 13)
            .frame(minHeight: 62)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .disabled(store.isSaving && (item == .model || item == .collaboration))
        .accessibilityIdentifier("agentSettings." + item.rawValue)
    }

    private func rowIconBadge(_ icon: LobsterIconName) -> some View {
        LobsterIcon(icon, size: 18)
            .foregroundColor(LobsterTheme.Colors.primaryText.opacity(0.84))
            .frame(width: 36, height: 36)
            .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private func rowAccessory(isBusy: Bool) -> some View {
        if isBusy {
            LobsterActivityIndicator(size: 16)
        } else {
            Image(systemName: "chevron.right")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .accessibilityHidden(true)
        }
    }

    private func detail(_ section: RemoteAgentSettingsSection) -> some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: sizeCategory.isAccessibilityCategory ? .top : .center, spacing: 12) {
                    AgentAvatarIcon(icon: context.icon, size: 36, isMainAgent: isMainAgent)
                        .padding(.top, sizeCategory.isAccessibilityCategory ? 4 : 0)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(displayAgentName)
                            .lobsterFont(size: 16, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(L10n.source(section.detailSubtitle))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 4)

                if store.content != nil && !store.isLoading && store.message == nil &&
                    store.permission?.conversationEditable == true && section != .model && section != .collaboration {
                    HStack(alignment: .top, spacing: 10) {
                        LobsterIcon(.messages, size: 16)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(L10n.source("如需修改，请在与这个 Agent 的对话中告诉它你的要求。"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("agentSettings.conversationHint")
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(LobsterTheme.Colors.elevatedSurface)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                            .allowsHitTesting(false)
                    )
                }

                settingsCard {
                    VStack(alignment: .leading, spacing: 18) {
                        if let saveMessage = store.saveMessage {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                if saveMessage == L10n.source("设置已保存") {
                                    LobsterIcon(.checkCircleFilled, size: 16)
                                        .foregroundColor(LobsterTheme.Colors.catalogSuccess)
                                        .accessibilityHidden(true)
                                }
                                Text(saveMessage).lobsterFont(.secondaryBody)
                                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if store.saveNeedsCheck {
                                Button(L10n.source("重新检查"), action: refreshFromUser)
                                    .frame(minHeight: 44)
                            }
                        }
                        if store.savingSection == section {
                            HStack(spacing: 12) {
                                LobsterActivityIndicator()
                                Text(L10n.source("正在等待电脑确认保存…")).lobsterFont(.secondaryBody)
                            }
                        }
                        if store.isLoading {
                            HStack(spacing: 12) {
                                LobsterActivityIndicator()
                                Text(L10n.source(store.isWaitingForAccess ? "正在连接电脑上的设置…" : "正在读取设置…")).lobsterFont(size: 16)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 20)
                        } else if store.message != nil || (showsDetail && store.content == nil && !store.isSaving && store.saveMessage == nil) {
                            VStack(alignment: .leading, spacing: 16) {
                                LobsterIcon(.computer, size: 22)
                                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                    .frame(width: 44, height: 44)
                                    .background(LobsterTheme.Colors.secondarySurface)
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                    .accessibilityHidden(true)
                                Text(store.message == nil ? L10n.source("暂时无法读取") : store.statusTitle)
                                    .lobsterFont(size: 19, weight: .semibold)
                                    .foregroundColor(LobsterTheme.Colors.titleText)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .accessibilityAddTraits(.isHeader)
                                Text(store.message ?? L10n.source("暂时无法读取设置，请稍后重试。"))
                                    .lobsterFont(size: 15)
                                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                                    .lineSpacing(4)
                                    .fixedSize(horizontal: false, vertical: true)
                                Button(action: refreshFromUser) {
                                    Text(L10n.source("重新检查")).lobsterFont(size: 15.5, weight: .semibold)
                                        .frame(maxWidth: .infinity, minHeight: 46)
                                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                                        .background(LobsterTheme.Colors.primaryActionSurface)
                                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                                }
                                .buttonStyle(HomeRecentTaskButtonStyle()).padding(.top, 4)
                                .accessibilityIdentifier("agentSettings.retry")
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        } else if let content = store.content, let value = content.value {
                            if let title = section.contentTitle {
                                HStack(alignment: .center, spacing: 16) {
                                    Text(L10n.source(title))
                                        .lobsterFont(.cardTitle)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .accessibilityAddTraits(.isHeader)
                                    Spacer(minLength: 0)
                                    if canDirectlyEdit(section) {
                                        RemotePickerDoneButton(title: L10n.source(section == .model ? "更改模型" : "管理协作")) {
                                            AppAnalytics.record(.agentSettings, [.operation: "open_editor", .section: section.rawValue])
                                            editingRevision = store.content?.revision
                                            editing = true
                                        }
                                        .accessibilityIdentifier("agentSettings.edit")
                                    }
                                }
                            }
                            contentView(value, documentState: content.documentState, section: section)
                                .lobsterFont(.body)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                            if section == .model && store.canSave(section) && !models.contains(where: \.isVisibleInPicker) {
                                Text(L10n.source("模型信息暂不可用")).lobsterFont(.caption)
                                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            }
                        }
                    }
                    .padding(18)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .lobsterFont(.body)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 28)
            .frame(maxWidth: .infinity, alignment: .center)
        }.accessibilityIdentifier("agentSettings.detail")
    }

    @ViewBuilder private func contentView(_ value: RemoteAgentSettingsOperation.Value, documentState: String?, section: RemoteAgentSettingsSection) -> some View {
        switch section {
        case .model:
            VStack(alignment: .leading, spacing: 8) {
                if value.selectionState == "unconfigured" {
                    Text(L10n.source("尚未配置默认模型"))
                } else if value.selectionState == "unavailable" {
                    Text(L10n.source("默认模型暂不可用，请在电脑端查看。"))
                } else if let model = models.first(where: { $0.modelRef == value.modelRef && $0.version == value.modelVersion }) {
                    HStack(spacing: 8) {
                        ModelBrandIcon(identity: ModelIconIdentity(name: model.displayName, provider: model.providerLabel, modelID: model.modelId))
                            .accessibilityHidden(true)
                        Text(model.displayName).lobsterFont(.sectionTitle)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    Text(L10n.source("已配置默认模型，请在电脑端查看详情。"))
                }
                if value.inherited == true && value.selectionState != "unconfigured" {
                    Text(L10n.source("继承电脑端默认配置")).lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
                if let thinking = value.thinkingLevel {
                    Text(L10n.source("思考等级") + " · " + remoteThinkingLevelLabel(thinking)).lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
            }
        case .collaboration:
            if let selected = value.selected, !selected.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(selected, id: \.agentId) { agent in
                        let candidate = value.candidates?.first(where: { $0.agentId == agent.agentId && $0.agentVersion == agent.agentVersion })
                        AgentSettingsCollaboratorLabel(id: agent.agentId, name: candidate?.name, icon: candidate?.icon,
                                                       catalog: candidates)
                            .padding(.vertical, 8)
                        if agent.agentId != selected.last?.agentId {
                            Rectangle()
                                .fill(LobsterTheme.Colors.separator)
                                .frame(height: 0.5)
                                .padding(.leading, 44)
                        }
                    }
                }
            } else if value.requiresLocalCleanup != true {
                Text(L10n.source("尚未配置协作 Agent"))
            }
            if value.requiresLocalCleanup == true {
                collaborationNotice(hasVisibleMembers: value.selected?.isEmpty == false)
            }
        case .identity, .memory, .userProfile:
            if documentState == "missing" { Text(L10n.source("电脑端尚未创建此项内容。")) }
            else if documentState == "empty" { Text(L10n.source("此项内容为空。")) }
            else {
                // Pure-SwiftUI safe Markdown preview: no WKWebView, remote images, scripts, or executable links.
                AgentSettingsMarkdownView(markdown: value.text ?? "")
            }
        }
    }

    private func collaborationNotice(hasVisibleMembers: Bool) -> some View {
        // Cleanup can withhold the entire selection; do not mistake it for an unconfigured list.
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "info.circle")
                    .lobsterFont(size: 18)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .accessibilityHidden(true)
                Text(L10n.source(hasVisibleMembers ? "部分协作成员暂不可见" : "协作成员暂无法显示"))
                    .lobsterFont(.cardTitle)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .accessibilityAddTraits(.isHeader)
            }
            Text(L10n.source("已配置协作，但部分成员暂不可见。请在电脑端查看完整配置。"))
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                .lineSpacing(4)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(LobsterTheme.Colors.secondarySurface)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityIdentifier("agentSettings.collaborationNotice")
    }

    // MARK: - Actions, Prefetch & Direct-to-Sheet Flow

    private func startPrefetch() {
        guard UIApplication.shared.applicationState == .active else { return }
        refreshModels()
        store.prefetch()
    }

    private func openSection(_ item: RemoteAgentSettingsSection) {
        AppAnalytics.record(.navigation, [.page: "agent_settings_detail", .entry: "agent_settings", .section: item.rawValue])
        if item == .model || item == .collaboration {
            guard !store.isSaving else { return }
            directLaunchSection = item
            lastDirectSection = item
            section = item
            load(item)
            resolveDirectLaunchIfNeeded()
        } else {
            directLaunchSection = nil
            section = item
            mountedDetailSection = item
            showsDetail = true
            load(item)
        }
    }

    private func canDirectlyEdit(_ target: RemoteAgentSettingsSection) -> Bool {
        store.canSave(target) && !store.isSaving &&
            (target != .model || models.contains(where: \.isVisibleInPicker))
    }

    private func resolveDirectLaunchIfNeeded() {
        guard let target = directLaunchSection, !store.isLoading, !store.isSaving else { return }
        if store.message != nil {
            directLaunchSection = nil
            section = target
            mountedDetailSection = target
            showsDetail = true
            return
        }
        guard store.content?.value != nil else { return }
        directLaunchSection = nil
        section = target
        if canDirectlyEdit(target) {
            AppAnalytics.record(.agentSettings, [.operation: "open_editor", .section: target.rawValue])
            editingRevision = store.content?.revision
            editing = true
        } else {
            mountedDetailSection = target
            showsDetail = true
        }
    }

    private func handleEditorDismiss() {
        editingRevision = nil
        if !showsDetail && !store.isSaving && directLaunchSection == nil && store.saveMessage == nil {
            store.closeActiveSection()
            section = nil
        }
    }

    private func retryLastDirectSection() {
        guard let target = store.refreshingSavedSection ?? lastDirectSection ?? section else { return }
        AppAnalytics.record(.agentSettings, [.operation: "refresh", .section: target.rawValue])
        if store.canRetrySavedRefresh {
            store.retrySavedRefresh()
            return
        }
        directLaunchSection = target
        section = target
        load(target, bypassCache: true)
        resolveDirectLaunchIfNeeded()
    }

    private func refreshFromUser() {
        if let section { AppAnalytics.record(.agentSettings, [.operation: "refresh", .section: section.rawValue]) }
        conversation.refresh()
        refresh()
    }

    private func refresh() {
        guard let section = section else { return }
        trace("refresh")
        load(section, bypassCache: true)
    }

    private func load(_ section: RemoteAgentSettingsSection, bypassCache: Bool = false) {
        guard UIApplication.shared.applicationState == .active else {
            os_log("agent_settings renderer read_deferred section=%{public}@ reason=app_inactive",
                   log: AppLog.renderer, type: .info, section.rawValue)
            return
        }
        store.load(section, bypassCache: bypassCache)
        if section == .model { refreshModels() }
    }

    private func clearTransientContent() {
        directLaunchSection = nil
        editing = false
        editingRevision = nil
        store.clear()
    }

    private func clearVolatileState() {
        lastDirectSection = nil
        showsDetail = false
        mountedDetailSection = nil
        section = nil
        clearTransientContent()
    }

    private func invalidate() {
        trace("access_changed")
        clearTransientContent()
        if showsDetail {
            refresh()
        } else {
            startPrefetch()
        }
    }

    private func trace(_ event: String) {
        os_log("agent_settings renderer event=%{public}@ section=%{public}@", log: AppLog.renderer,
               type: .info, event, section?.rawValue ?? "overview")
    }

    private func goBack() {
        editing = false
        directLaunchSection = nil
        if showsDetail {
            showsDetail = false
        } else {
            clearVolatileState()
            close()
        }
    }

    private func finishDetailDismissal() {
        guard !showsDetail else { return }
        directLaunchSection = nil
        mountedDetailSection = nil
        store.closeActiveSection()
        section = nil
    }
}

private extension RemoteAgentSettingsSection {
    var detailTitle: String {
        switch self {
        case .model: return "默认模型"
        case .collaboration: return "协作成员"
        case .identity: return "助手身份"
        case .memory: return "助手记忆"
        case .userProfile: return "关于你"
        }
    }

    var detailSubtitle: String {
        switch self {
        case .model: return "新建对话时默认使用"
        case .collaboration: return "允许参与协作的其他助手"
        case .identity: return "查看定位、做事方式与输出风格"
        case .memory: return "助手在长期协作中记住的内容"
        case .userProfile: return "你的身份背景与偏好设置"
        }
    }

    var contentTitle: String? {
        switch self {
        case .model: return "默认模型"
        case .collaboration: return "协作成员"
        default: return nil
        }
    }
}

private struct AgentSettingsCollaboratorLabel: View {
    let id: String
    let name: String?
    let icon: String?
    let catalog: [RemoteAgentCatalogItem]

    var body: some View {
        let entry = catalog.first { $0.agentId == id }
        let isMain = RemoteAgentPresentation.isMainAgent(agentId: id, kind: entry?.kind)
        let rawName = name ?? entry?.name
        let displayName = (rawName != nil || isMain)
            ? RemoteAgentPresentation.displayName(agentId: id, name: rawName, kind: entry?.kind)
            : L10n.source("不可用的 Agent")
        HStack(spacing: 12) {
            AgentAvatarIcon(icon: entry?.icon ?? icon, size: 32, isMainAgent: isMain)
                .accessibilityHidden(true)
            Text(displayName)
                .lobsterFont(.body)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

private struct AgentSettingsDirectEditor: View {
    private typealias Collaborator = RemoteAgentSettingsUpdate.Value.Collaborator
    let section: RemoteAgentSettingsSection
    let value: RemoteAgentSettingsOperation.Value
    let models: [RemoteModelCatalogItem]
    let candidates: [RemoteAgentCatalogItem]
    let canSave: Bool
    let cancel: () -> Void
    let save: (RemoteAgentSettingsUpdate.Value) -> Void
    @State private var modelID: String?
    @State private var confirmedModel = false
    @State private var thinking: String?
    @State private var source: RemoteModelSource
    @State private var selected: Set<Collaborator>

    init(section: RemoteAgentSettingsSection, value: RemoteAgentSettingsOperation.Value,
         models: [RemoteModelCatalogItem], candidates: [RemoteAgentCatalogItem], canSave: Bool,
         cancel: @escaping () -> Void, save: @escaping (RemoteAgentSettingsUpdate.Value) -> Void) {
        self.section = section
        self.value = value
        let availableModels = models.filter(\.available)
        self.models = models.filter(\.isVisibleInPicker)
        self.candidates = candidates
        self.canSave = canSave
        self.cancel = cancel
        self.save = save
        let current = availableModels.first { $0.modelRef == value.modelRef && $0.version == value.modelVersion }
        _modelID = State(initialValue: current?.id)
        _thinking = State(initialValue: value.thinkingLevel.flatMap { current?.thinking.options.contains($0) == true ? $0 : nil })
        _source = State(initialValue: current?.source ?? (models.contains { $0.source == .subscription && $0.isVisibleInPicker } ? .subscription : .custom))
        _selected = State(initialValue: Set((value.selected ?? []).map(Self.reference)))
    }

    private static func reference(_ agent: RemoteAgentSettingsOperation.Value.Agent) -> Collaborator {
        .init(agentId: agent.agentId, agentVersion: agent.agentVersion)
    }

    private var draft: RemoteAgentSettingsUpdate.Value? {
        guard canSave else { return nil }
        if section == .model {
            guard let model = models.first(where: { $0.id == modelID && $0.available }),
                  model.modelRef != value.modelRef || model.version != value.modelVersion ||
                  thinking != value.thinkingLevel || (value.inherited == true && confirmedModel) else { return nil }
            return .model(ref: model.modelRef, version: model.version, thinkingLevel: thinking)
        }
        let original = Set((value.selected ?? []).map(Self.reference))
        guard selected != original, selected.count <= 50 else { return nil }
        return .collaboration(selected.sorted { $0.agentId < $1.agentId })
    }

    private func commit() {
        if let draft = draft { save(draft) }
    }

    var body: some View {
        if section == .model {
            RemoteModelPickerView(
                context: .agentSettings, models: models, selectedSource: $source,
                defaultChoice: nil,
                isSelected: { modelID == $0 },
                selectModel: { id in
                    guard models.contains(where: { $0.id == id && $0.available }) else { return }
                    confirmedModel = true
                    guard id != modelID else { return }
                    modelID = id
                    thinking = nil
                },
                thinkingEnabledBinding: { model in
                    Binding(get: { model.thinking.effectiveLevel(selected: thinking) != "off" },
                            set: { enabled in thinking = enabled ? model.thinking.preferredEnabledLevel : "off" })
                },
                effectiveThinkingLevel: { $0.thinking.effectiveLevel(selected: thinking) },
                selectThinking: { level, _ in thinking = level },
                done: commit, doneTitle: L10n.source("保存"), canConfirm: draft != nil,
                cancel: cancel, resetThinking: thinking == nil ? nil : { thinking = nil }
            )
        } else {
            collaborationPicker
        }
    }

    private var collaborationPicker: some View {
        NavigationView {
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 12) {
                    Text(L10n.source("选择要参与协作的 Agent。"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .padding(.horizontal, 6)
                    if let candidates = value.candidates, !candidates.isEmpty {
                        LazyVStack(spacing: 0) {
                            ForEach(candidates, id: \.agentId) { agent in
                                collaboratorRow(agent)
                                if agent.agentId != candidates.last?.agentId {
                                    Rectangle()
                                        .fill(LobsterTheme.Colors.separator)
                                        .frame(height: 0.5)
                                        .padding(.leading, 60)
                                        .padding(.trailing, 16)
                                }
                            }
                        }
                        .background(LobsterTheme.Colors.elevatedSurface)
                        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                .allowsHitTesting(false)
                        )
                    } else {
                        Text(L10n.source("暂无可选的协作成员"))
                            .lobsterFont(.body)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(16)
                            .background(LobsterTheme.Colors.elevatedSurface)
                            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                    .allowsHitTesting(false)
                            )
                    }
                }
                .padding(16)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }
            .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
            .lobsterNavigationTitle(L10n.source("管理协作"))
            .modifier(RemotePickerDoneToolbar(isEnabled: draft != nil, title: L10n.source("保存"),
                                              cancel: cancel, action: commit))
        }
        .navigationViewStyle(StackNavigationViewStyle())
        .lobsterPresentationSurface()
        .accentColor(LobsterTheme.Colors.catalogAccent)
    }

    private func collaboratorRow(_ agent: RemoteAgentSettingsOperation.Value.Agent) -> some View {
        let ref = Self.reference(agent)
        let checked = selected.contains(ref)
        return Button {
            if checked { selected.remove(ref) } else { selected.insert(ref) }
            LobsterHaptics.play(.selectionChanged)
        } label: {
            HStack(spacing: 8) {
                AgentSettingsCollaboratorLabel(id: agent.agentId, name: agent.name, icon: agent.icon, catalog: candidates)
                Spacer(minLength: 8)
                if checked {
                    RemotePickerSelectionIndicator(isSelected: true)
                } else {
                    Circle().strokeBorder(LobsterTheme.Colors.catalogSecondaryText, lineWidth: 1)
                        .frame(width: 20, height: 20)
                        .frame(width: 24, height: 24)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .frame(minHeight: 54)
            .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .disabled(!checked && selected.count >= 50)
        .accessibilityAddTraits(checked ? .isSelected : [])
        .accessibilityIdentifier("agentSettings.collaborator." + agent.agentId)
    }
}

// MARK: - Safe Native Markdown Preview (Identity / Memory / About You)

#endif

enum AgentSettingsMarkdownBlock: Equatable {
    struct ListItem: Equatable {
        let indent: Int
        let text: String
        let checked: Bool?
    }

    struct OrderedItem: Equatable {
        let indent: Int
        let ordinal: String
        let text: String
    }

    case heading(level: Int, text: String)
    case paragraph(String)
    case unorderedList([ListItem])
    case orderedList([OrderedItem])
    case blockquote([String])
    case codeBlock(language: String?, code: String)
    case table(headers: [String], rows: [[String]])
    case divider
}

enum AgentSettingsMarkdownParser {
    static func parse(_ source: String) -> [AgentSettingsMarkdownBlock] {
        let normalized = source
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        var lines = normalized.components(separatedBy: "\n")
        lines = stripFrontmatterIfPresent(lines)

        var blocks: [AgentSettingsMarkdownBlock] = []
        var index = 0

        while index < lines.count {
            let line = lines[index]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                index += 1
                continue
            }

            // 1. Fenced code block (``` or ~~~)
            if let fence = codeFence(from: trimmed) {
                index += 1
                var codeLines: [String] = []
                while index < lines.count {
                    let candidate = lines[index].trimmingCharacters(in: .whitespaces)
                    if candidate.hasPrefix(fence.marker) &&
                        candidate.dropFirst(fence.marker.count).trimmingCharacters(in: .whitespaces).isEmpty {
                        index += 1
                        break
                    }
                    codeLines.append(lines[index])
                    index += 1
                }
                blocks.append(.codeBlock(language: fence.language, code: codeLines.joined(separator: "\n")))
                continue
            }

            // 2. ATX Heading (# ... ######)
            if let heading = parseHeading(trimmed) {
                blocks.append(.heading(level: heading.level, text: heading.text))
                index += 1
                continue
            }

            // 3. Horizontal rule (---, ***, ___)
            if isHorizontalRule(trimmed) {
                blocks.append(.divider)
                index += 1
                continue
            }

            // 4. GFM Table (header row + separator row)
            if index + 1 < lines.count,
               let headers = parseTableRow(trimmed),
               isTableSeparator(lines[index + 1].trimmingCharacters(in: .whitespaces), expectedColumns: headers.count) {
                index += 2
                var rows: [[String]] = []
                while index < lines.count {
                    let rowTrimmed = lines[index].trimmingCharacters(in: .whitespaces)
                    guard !rowTrimmed.isEmpty, rowTrimmed.contains("|"),
                          let cells = parseTableRow(rowTrimmed) else { break }
                    var padded = Array(cells.prefix(headers.count))
                    while padded.count < headers.count { padded.append("") }
                    rows.append(padded)
                    index += 1
                }
                blocks.append(.table(headers: headers, rows: rows))
                continue
            }

            // 5. Blockquote (> ...)
            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while index < lines.count {
                    let qTrimmed = lines[index].trimmingCharacters(in: .whitespaces)
                    guard qTrimmed.hasPrefix(">") else { break }
                    var body = String(qTrimmed.dropFirst())
                    if body.hasPrefix(" ") { body.removeFirst() }
                    quoteLines.append(body)
                    index += 1
                }
                let cleaned = quoteLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleaned.isEmpty {
                    blocks.append(.blockquote(cleaned.components(separatedBy: "\n")))
                }
                continue
            }

            // 6. Unordered / Task list (-, *, +)
            if let first = parseUnorderedListItem(line) {
                var items = [first]
                index += 1
                while index < lines.count {
                    if let next = parseUnorderedListItem(lines[index]) {
                        items.append(next)
                        index += 1
                    } else {
                        break
                    }
                }
                blocks.append(.unorderedList(items))
                continue
            }

            // 7. Ordered list (1. / 1))
            if let first = parseOrderedListItem(line) {
                var items = [first]
                index += 1
                while index < lines.count {
                    if let next = parseOrderedListItem(lines[index]) {
                        items.append(next)
                        index += 1
                    } else {
                        break
                    }
                }
                blocks.append(.orderedList(items))
                continue
            }

            // 8. Paragraph (collect contiguous plain lines until blank or block starter)
            var paragraphLines = [trimmed]
            index += 1
            while index < lines.count {
                let nextLine = lines[index]
                let nextTrimmed = nextLine.trimmingCharacters(in: .whitespaces)
                if nextTrimmed.isEmpty ||
                    codeFence(from: nextTrimmed) != nil ||
                    parseHeading(nextTrimmed) != nil ||
                    isHorizontalRule(nextTrimmed) ||
                    nextTrimmed.hasPrefix(">") ||
                    parseUnorderedListItem(nextLine) != nil ||
                    parseOrderedListItem(nextLine) != nil {
                    break
                }
                if index + 1 < lines.count,
                   let headers = parseTableRow(nextTrimmed),
                   isTableSeparator(lines[index + 1].trimmingCharacters(in: .whitespaces), expectedColumns: headers.count) {
                    break
                }
                paragraphLines.append(nextTrimmed)
                index += 1
            }
            blocks.append(.paragraph(paragraphLines.joined(separator: "\n")))
        }

        return blocks
    }

    /// Produces a safe, non-interactive AttributedString with bold/italic/strikethrough/inline-code
    /// preserved and all links and remote image tags neutralized.
    static func safeInlineAttributedString(_ raw: String, codeBackground: Color? = nil) -> AttributedString {
        let neutralized = neutralizeImages(in: raw)
        var attributed: AttributedString
        if let parsed = try? AttributedString(
            markdown: neutralized,
            options: AttributedString.MarkdownParsingOptions(
                allowsExtendedAttributes: false,
                interpretedSyntax: .inlineOnlyPreservingWhitespace,
                failurePolicy: .returnPartiallyParsedIfPossible
            )
        ) {
            attributed = parsed
        } else {
            attributed = AttributedString(neutralized)
        }

        for run in attributed.runs {
            if run.link != nil {
                attributed[run.range].link = nil
            }
            if let intent = run.inlinePresentationIntent, intent.contains(.code) {
                attributed[run.range].font = .system(size: 14, weight: .regular, design: .monospaced)
                if let codeBackground {
                    attributed[run.range].backgroundColor = codeBackground
                }
            }
        }
        return attributed
    }

    /// Extracts a clean plain-text preview snippet (stripped of Markdown syntax) for overview cards.
    static func plainExcerpt(from source: String) -> String? {
        let blocks = parse(source)
        var fragments: [String] = []
        for block in blocks {
            switch block {
            case .paragraph(let text):
                fragments.append(stripInlineSyntax(text))
            case .unorderedList(let items):
                fragments.append(contentsOf: items.prefix(3).map { stripInlineSyntax($0.text) })
            case .orderedList(let items):
                fragments.append(contentsOf: items.prefix(3).map { stripInlineSyntax($0.text) })
            case .blockquote(let lines):
                fragments.append(stripInlineSyntax(lines.joined(separator: " ")))
            case .heading(_, let text):
                if fragments.isEmpty { fragments.append(stripInlineSyntax(text)) }
            case .codeBlock, .table, .divider:
                break
            }
            if fragments.joined(separator: " ").count >= 120 { break }
        }
        let compact = fragments
            .map { $0.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
        return compact.isEmpty ? nil : compact
    }

    // MARK: - Parsing Helpers

    private static func stripFrontmatterIfPresent(_ lines: [String]) -> [String] {
        guard lines.count >= 3,
              lines[0].trimmingCharacters(in: .whitespaces) == "---" else { return lines }
        for end in 1..<min(lines.count, 40) {
            let trimmed = lines[end].trimmingCharacters(in: .whitespaces)
            if trimmed == "---" {
                let body = lines[1..<end]
                let looksLikeYAML = !body.isEmpty && body.allSatisfy { line in
                    let t = line.trimmingCharacters(in: .whitespaces)
                    return t.isEmpty || t.contains(":") || t.hasPrefix("-") || t.hasPrefix("#")
                }
                return looksLikeYAML ? Array(lines[(end + 1)...]) : lines
            }
        }
        return lines
    }

    private static func codeFence(from trimmed: String) -> (marker: String, language: String?)? {
        for char in [Character("`"), Character("~")] {
            let count = trimmed.prefix(while: { $0 == char }).count
            if count >= 3 {
                let marker = String(repeating: char, count: count)
                let rest = String(trimmed.dropFirst(count)).trimmingCharacters(in: .whitespaces)
                if char == "`" && rest.contains("`") { return nil }
                return (marker, rest.isEmpty ? nil : rest)
            }
        }
        return nil
    }

    private static func parseHeading(_ trimmed: String) -> (level: Int, text: String)? {
        let hashes = trimmed.prefix(while: { $0 == "#" }).count
        guard (1...6).contains(hashes) else { return nil }
        let after = trimmed.dropFirst(hashes)
        guard after.first == " " || after.first == "\t" else { return nil }
        var title = after.trimmingCharacters(in: .whitespaces)
        while title.hasSuffix("#") { title.removeLast() }
        title = title.trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty else { return nil }
        return (hashes, title)
    }

    private static func isHorizontalRule(_ trimmed: String) -> Bool {
        let compact = trimmed.filter { !$0.isWhitespace }
        guard compact.count >= 3, let first = compact.first,
              first == "-" || first == "*" || first == "_" else { return false }
        return compact.allSatisfy { $0 == first }
    }

    private static func leadingSpaces(of line: String) -> Int {
        var count = 0
        for ch in line {
            if ch == " " { count += 1 }
            else if ch == "\t" { count += 2 }
            else { break }
        }
        return count
    }

    private static func parseUnorderedListItem(_ line: String) -> AgentSettingsMarkdownBlock.ListItem? {
        let spaces = leadingSpaces(of: line)
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.count >= 2,
              let marker = trimmed.first,
              marker == "-" || marker == "*" || marker == "+" else { return nil }
        let secondIndex = trimmed.index(after: trimmed.startIndex)
        guard trimmed[secondIndex] == " " || trimmed[secondIndex] == "\t" else { return nil }
        var body = String(trimmed[trimmed.index(after: secondIndex)...]).trimmingCharacters(in: .whitespaces)
        var checked: Bool? = nil
        if body.hasPrefix("[ ] ") {
            checked = false
            body = String(body.dropFirst(4)).trimmingCharacters(in: .whitespaces)
        } else if body.hasPrefix("[x] ") || body.hasPrefix("[X] ") {
            checked = true
            body = String(body.dropFirst(4)).trimmingCharacters(in: .whitespaces)
        }
        return .init(indent: min(spaces / 2, 3), text: body, checked: checked)
    }

    private static func parseOrderedListItem(_ line: String) -> AgentSettingsMarkdownBlock.OrderedItem? {
        let spaces = leadingSpaces(of: line)
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        let digits = trimmed.prefix(while: { $0.isNumber })
        guard !digits.isEmpty, digits.count <= 4 else { return nil }
        let rest = trimmed.dropFirst(digits.count)
        guard let punctuation = rest.first, punctuation == "." || punctuation == ")" else { return nil }
        let afterPunct = rest.dropFirst()
        guard afterPunct.first == " " || afterPunct.first == "\t" else { return nil }
        let body = afterPunct.trimmingCharacters(in: .whitespaces)
        return .init(indent: min(spaces / 2, 3), ordinal: String(digits) + ".", text: body)
    }

    private static func parseTableRow(_ trimmed: String) -> [String]? {
        guard trimmed.contains("|") else { return nil }
        var row = trimmed
        if row.hasPrefix("|") { row.removeFirst() }
        if row.hasSuffix("|") { row.removeLast() }
        let cells = row.split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        return cells.count >= 2 ? cells : nil
    }

    private static func isTableSeparator(_ trimmed: String, expectedColumns: Int) -> Bool {
        guard let cells = parseTableRow(trimmed), cells.count == expectedColumns else { return false }
        return cells.allSatisfy { cell in
            let stripped = cell.trimmingCharacters(in: CharacterSet(charactersIn: ":"))
            return stripped.count >= 3 && stripped.allSatisfy { $0 == "-" }
        }
    }

    private static func neutralizeImages(in text: String) -> String {
        guard text.contains("![") else { return text }
        guard let regex = try? NSRegularExpression(pattern: #"!\[([^\]]*)\]\([^)]*\)"#) else { return text }
        let ns = text as NSString
        let matches = regex.matches(in: text, range: NSRange(location: 0, length: ns.length))
        guard !matches.isEmpty else { return text }
        var output = text
        for match in matches.reversed() {
            guard let fullRange = Range(match.range, in: output) else { continue }
            let altRange = Range(match.range(at: 1), in: output)
            let alt = altRange.map { String(output[$0]).trimmingCharacters(in: .whitespaces) } ?? ""
            output.replaceSubrange(fullRange, with: alt)
        }
        return output
    }

    private static func stripInlineSyntax(_ text: String) -> String {
        let attributed = safeInlineAttributedString(text)
        return String(attributed.characters)
    }
}

#if !REMOTE_UNIT_TESTS
private struct AgentSettingsMarkdownView: View {
    let markdown: String

    var body: some View {
        let blocks = AgentSettingsMarkdownParser.parse(markdown)
        let firstTextIndex = blocks.firstIndex(where: {
            if case .divider = $0 { return false }
            return true
        })
        VStack(alignment: .leading, spacing: 12) {
            if blocks.isEmpty {
                Text(verbatim: markdown)
                    .lineSpacing(6)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("agentSettings.content")
            } else {
                ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
                    blockView(block, isFirstText: index == firstTextIndex)
                }
                if firstTextIndex == nil {
                    Text(verbatim: "")
                        .frame(width: 0, height: 0)
                        .accessibilityIdentifier("agentSettings.content")
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    @ViewBuilder
    private func blockView(_ block: AgentSettingsMarkdownBlock, isFirstText: Bool) -> some View {
        switch block {
        case .heading(let level, let text):
            inlineText(text)
                .lobsterFont(size: headingSize(for: level), weight: level == 1 ? .bold : .semibold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineSpacing(4)
                .padding(.top, level <= 2 ? 6 : 2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .modifier(FirstContentIdentifier(active: isFirstText))

        case .paragraph(let text):
            inlineText(text)
                .lobsterFont(.body)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineSpacing(6)
                .fixedSize(horizontal: false, vertical: true)
                .modifier(FirstContentIdentifier(active: isFirstText))

        case .unorderedList(let items):
            VStack(alignment: .leading, spacing: 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { itemIndex, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        if let checked = item.checked {
                            Image(systemName: checked ? "checkmark.square.fill" : "square")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundColor(checked ? LobsterTheme.Colors.catalogSuccess : LobsterTheme.Colors.tertiaryText)
                                .accessibilityHidden(true)
                        } else {
                            Circle()
                                .fill(item.indent == 0 ? LobsterTheme.Colors.primaryText.opacity(0.65) : LobsterTheme.Colors.tertiaryText)
                                .frame(width: item.indent == 0 ? 5 : 4, height: item.indent == 0 ? 5 : 4)
                                .offset(y: -2)
                                .accessibilityHidden(true)
                        }
                        inlineText(item.text)
                            .lobsterFont(.body)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .lineSpacing(5)
                            .fixedSize(horizontal: false, vertical: true)
                            .modifier(FirstContentIdentifier(active: isFirstText && itemIndex == 0))
                    }
                    .padding(.leading, CGFloat(item.indent) * 16)
                }
            }

        case .orderedList(let items):
            VStack(alignment: .leading, spacing: 7) {
                ForEach(Array(items.enumerated()), id: \.offset) { itemIndex, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(verbatim: item.ordinal)
                            .lobsterFont(size: 14.5, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                            .frame(minWidth: 20, alignment: .trailing)
                            .accessibilityHidden(true)
                        inlineText(item.text)
                            .lobsterFont(.body)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .lineSpacing(5)
                            .fixedSize(horizontal: false, vertical: true)
                            .modifier(FirstContentIdentifier(active: isFirstText && itemIndex == 0))
                    }
                    .padding(.leading, CGFloat(item.indent) * 16)
                }
            }

        case .blockquote(let lines):
            HStack(alignment: .top, spacing: 12) {
                RoundedRectangle(cornerRadius: 2, style: .continuous)
                    .fill(LobsterTheme.Colors.tertiaryText.opacity(0.45))
                    .frame(width: 3)
                inlineText(lines.joined(separator: "\n"))
                    .lobsterFont(.body)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .lineSpacing(6)
                    .fixedSize(horizontal: false, vertical: true)
                    .modifier(FirstContentIdentifier(active: isFirstText))
            }
            .padding(.vertical, 4)

        case .codeBlock(let language, let code):
            VStack(alignment: .leading, spacing: 6) {
                if let language, !language.isEmpty {
                    Text(verbatim: language)
                        .lobsterFont(size: 11.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    Text(verbatim: code)
                        .font(.system(size: 13.5, weight: .regular, design: .monospaced))
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineSpacing(4)
                        .fixedSize(horizontal: true, vertical: true)
                        .modifier(FirstContentIdentifier(active: isFirstText))
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(LobsterTheme.Colors.toolContentSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )

        case .table(let headers, let rows):
            let columnWidth: CGFloat = headers.count <= 2 ? 152 : 124
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(alignment: .top, spacing: 0) {
                        ForEach(Array(headers.enumerated()), id: \.offset) { colIndex, header in
                            inlineText(header)
                                .lobsterFont(size: 13.5, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .frame(width: columnWidth, alignment: .leading)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .modifier(FirstContentIdentifier(active: isFirstText && colIndex == 0))
                        }
                    }
                    .background(LobsterTheme.Colors.secondarySurface)

                    ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                        Rectangle()
                            .fill(LobsterTheme.Colors.separator)
                            .frame(height: 0.5)
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                inlineText(cell)
                                    .lobsterFont(size: 13.5, weight: .regular)
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                                    .lineSpacing(3)
                                    .frame(width: columnWidth, alignment: .leading)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 8)
                            }
                        }
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                        .allowsHitTesting(false)
                )
            }

        case .divider:
            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
                .padding(.vertical, 4)
        }
    }

    private func inlineText(_ text: String) -> Text {
        Text(AgentSettingsMarkdownParser.safeInlineAttributedString(
            text,
            codeBackground: LobsterTheme.Colors.toolContentSurface
        ))
    }

    private func headingSize(for level: Int) -> CGFloat {
        switch level {
        case 1: return 20
        case 2: return 17.5
        case 3: return 16
        default: return 15
        }
    }
}

private struct FirstContentIdentifier: ViewModifier {
    let active: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if active {
            content.accessibilityIdentifier("agentSettings.content")
        } else {
            content
        }
    }
}
#endif
