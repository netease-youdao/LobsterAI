import SwiftUI
import UIKit
import Combine
import QuickLook
import os.log

enum RemoteSessionPresentation {
    static let transitionDuration: TimeInterval = 0.25
}

struct RemoteSessionsView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let back: () -> Void
    let openSession: (RemoteSessionSummary) -> Void
    let isActive: Bool
    var showsHeader = true
    @State private var isCatalogPresentationReady = false
    @State private var catalogPresentationToken = UUID()
    @State private var visibleSessionIDs: Set<String> = []
    @State private var isLoadingRowVisible = false
    @State private var isRefreshingCatalog = false
    @State private var historyKind: DesktopHistoryKind?
    @State private var runDrafts: [String: RunQuestionDraft] = [:]

    var body: some View {
        catalog
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.surface.edgesIgnoringSafeArea(.all))
        .compositingGroup()
        .accentColor(LobsterTheme.Colors.accent)
        .onAppear {
            let token = UUID()
            catalogPresentationToken = token
            isCatalogPresentationReady = false
            // Mount on the next update, then preserve the same UIKit list while
            // history is pushed above My and popped offscreen between visits.
            DispatchQueue.main.async {
                guard catalogPresentationToken == token else { return }
                isCatalogPresentationReady = true
            }
            logCatalogLifecycle("screen_appeared")
        }
        .sheet(item: $historyKind) { kind in
            if let device = viewModel.desktopHistoryDevice {
                DesktopHistorySheet(model: viewModel, device: device, kind: kind, drafts: $runDrafts) { session in
                    historyKind = nil
                    openSession(session)
                }
            }
        }
        .onChange(of: viewModel.desktopHistoryScope) { _ in historyKind = nil; runDrafts.removeAll() }
        .onChange(of: viewModel.desktopHistoryTarget) { _ in historyKind = nil; runDrafts.removeAll() }
        .onChange(of: viewModel.desktopHistoryDevice?.deviceId) { _ in historyKind = nil }
        .onChange(of: isActive) { active in
            guard active, viewModel.isNetworkAvailable, viewModel.canLoadMore,
                  !viewModel.isLoadingList, viewModel.catalogErrorMessage == nil else { return }
            if RemoteCatalogPaginationPolicy.shouldResume(
                visibleSessionIDs: visibleSessionIDs,
                orderedSessionIDs: viewModel.sessions.map(\.sessionId),
                isLoadingRowVisible: isLoadingRowVisible
            ) { viewModel.loadMore() }
        }
        .onDisappear {
            catalogPresentationToken = UUID()
            isCatalogPresentationReady = false
            logCatalogLifecycle("screen_disappeared")
        }
    }

    private var catalog: some View {
        VStack(spacing: 0) {
            content
                .frame(maxWidth: duo ? 760 : .infinity, maxHeight: .infinity)
                .frame(maxWidth: .infinity)
                .clipped()
        }
        .lobsterTopBar {
            VStack(spacing: 0) {
                if showsHeader { header }
                filterPanel.frame(maxWidth: duo ? 760 : .infinity)
                statusBanner
            }
        }
        .background(LobsterTheme.Colors.surface.edgesIgnoringSafeArea(.all))
    }

    private var filterPanel: some View {
        VStack(alignment: .leading, spacing: 4) {
            deviceFilter
            if viewModel.desktopHistoryDevice != nil {
                HStack(spacing: 8) {
                    ForEach(DesktopHistoryKind.allCases) { kind in
                        catalogFilterButton(title: kind.title, selected: false) { historyKind = kind }
                    }
                }.padding(.leading, 16)
            }
            agentFilter
        }
        .padding(.top, 4)
        .padding(.bottom, 12)
    }

    private var header: some View {
        ZStack {
            Text(L10n.source("远程会话"))
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)

            HStack {
                LobsterNavigationBackButton(action: back)
                Spacer()
            }
        }
        .frame(height: 56)
        .padding(.horizontal, LobsterTheme.Spacing.small)
    }

    @MainActor
    private func refreshCatalog() async {
        guard isActive, viewModel.isNetworkAvailable,
              !viewModel.isLoadingList, !isRefreshingCatalog else { return }
        isRefreshingCatalog = true
        defer { isRefreshingCatalog = false }
        viewModel.refresh()
        // Keep the native refresh indicator active until the catalog request finishes.
        for await isLoading in viewModel.$isLoadingList.values {
            if !isLoading || Task.isCancelled { break }
        }
    }

    @ViewBuilder private var statusBanner: some View {
        // Reading cache while refreshing is normal. Only actual connectivity
        // failures need a warning; the shared cache flag also tracks detail reads.
        if !viewModel.isNetworkAvailable && !viewModel.sessions.isEmpty {
            RemoteConnectivityBanner(message: L10n.source("网络不可用，请检查网络连接。"))
        } else if viewModel.isNetworkAvailable, !viewModel.sessions.isEmpty,
                  let error = viewModel.catalogErrorMessage {
            RemoteConnectivityBanner(message: error)
        }
    }

    private var deviceFilter: some View {
        HStack(spacing: 10) {
            filterLabel(icon: .computer, title: L10n.source("电脑"))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    filterButton(title: L10n.source("全部"), deviceId: nil)
                    ForEach(viewModel.deviceFilters, id: \.0) { item in
                        filterButton(title: item.1, deviceId: item.0)
                    }
                }
                .padding(.trailing, 16)
            }
        }
        .padding(.leading, 16)
    }

    @ViewBuilder private var agentFilter: some View {
        if let deviceId = viewModel.selectedDeviceId,
           let device = viewModel.devices.first(where: { $0.deviceId == deviceId }),
           viewModel.supportsSessionAgent(on: device) {
            HStack(spacing: 10) {
                filterLabel(icon: .brain, title: "Agent")
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        agentFilterButton(title: L10n.source("全部"), agentId: nil)
                        ForEach(viewModel.filterableAgents(on: device)) { agent in
                            agentFilterButton(title: agent.name, agentId: agent.id)
                        }
                    }
                    .padding(.trailing, 16)
                }
            }
            .padding(.leading, 16)
        }
    }

    private func filterLabel(icon: LobsterIconName, title: String) -> some View {
        HStack(spacing: 5) {
            LobsterIcon(icon, size: 14)
                .accessibilityHidden(true)
            Text(title)
                .lobsterFont(.badge)
        }
        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
        .frame(minWidth: 58, alignment: .leading)
        .fixedSize(horizontal: true, vertical: false)
    }

    private func agentFilterButton(title: String, agentId: String?) -> some View {
        catalogFilterButton(title: title, selected: viewModel.selectedAgentFilterId == agentId) {
            viewModel.selectAgentFilter(agentId)
        }
    }

    private func filterButton(title: String, deviceId: String?) -> some View {
        catalogFilterButton(title: title, selected: viewModel.selectedDeviceId == deviceId) {
            viewModel.selectDevice(deviceId)
        }
    }

    private func catalogFilterButton(title: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: {
            if !selected { LobsterHaptics.play(.selectionChanged) }
            action()
        }) {
            Text(title)
                .lobsterFont(.emphasis)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: true)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .foregroundColor(selected ? LobsterTheme.Colors.catalogFilterSelectedText : LobsterTheme.Colors.catalogSecondaryText)
            .background(selected ? LobsterTheme.Colors.catalogFilterSelectedSurface : Color.clear)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(RemoteCatalogButtonStyle())
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }

    @ViewBuilder private var content: some View {
        if !isCatalogPresentationReady {
            catalogLoadingView
        } else if viewModel.sessions.isEmpty && !viewModel.isNetworkAvailable {
            RemoteOfflineStateView(title: L10n.source("暂时无法加载会话"),
                                   message: L10n.source("网络不可用，联网后将自动加载。"))
        } else if viewModel.isInitiallyLoadingList && !isRefreshingCatalog {
            catalogLoadingView
        } else if viewModel.sessions.isEmpty {
            catalogEmptyView
        } else {
            List {
                ForEach(viewModel.sessions) { session in
                    let row = RemoteSessionRow(
                        session: session,
                        isCompletedUnread: viewModel.completedUnreadSessionIDs.contains(session.sessionId),
                        isFailedUnread: viewModel.failedUnreadSessionIDs.contains(session.sessionId),
                        connectionStatus: viewModel.isNetworkAvailable ? viewModel.presentationConnectionStatus(for: session.deviceId) : "unknown"
                    )
                    Button(action: { openSession(session) }) { row }
                    .buttonStyle(RemoteSessionListButtonStyle(target: .computer(session), cornerRadius: 16, preview: AnyView(row)))
                    .remoteSessionListRow()
                    .accessibilityIdentifier("history.session.\(session.sessionId)")
                    .onAppear {
                        visibleSessionIDs.insert(session.sessionId)
                        if isActive { prefetchNextPage(after: session) }
                    }
                    .onDisappear { visibleSessionIDs.remove(session.sessionId) }
                }
                if viewModel.canLoadMore && viewModel.isNetworkAvailable {
                    HistoryPageFooter(showsRetry: viewModel.catalogErrorMessage != nil && !viewModel.isLoadingList) {
                        AppAnalytics.record(.history, [.operation: "load_more", .entry: "history"])
                        viewModel.loadMore()
                    } loadingIndicator: {
                        HistoryPageLoadingLabel()
                            .onAppear {
                                isLoadingRowVisible = true
                                if isActive { viewModel.loadMore() }
                            }
                            .onDisappear { isLoadingRowVisible = false }
                    }
                }
            }
            .listStyle(PlainListStyle())
            .background(RemoteSeparatorlessListBackground())
            .refreshable { await refreshCatalog() }
            .accessibilityAction(named: Text(L10n.source("刷新远程会话"))) {
                Task { await refreshCatalog() }
            }
            .onAppear { logCatalogLifecycle("list_appeared") }
            .onDisappear { logCatalogLifecycle("list_disappeared") }
        }
    }

    private var catalogEmptyView: some View {
        let hasError = viewModel.catalogErrorMessage != nil
        return GeometryReader { geometry in
            List {
                RemoteStateContent(
                    icon: hasError ? .alertCircle : .messages,
                    title: hasError ? L10n.source("暂时无法加载会话") : L10n.source("暂无远程会话"),
                    message: hasError
                        ? (viewModel.catalogErrorMessage ?? L10n.source("请稍后重试"))
                        : L10n.source("电脑端同步的会话会显示在这里"),
                    retry: hasError ? { Task { await refreshCatalog() } } : nil,
                    isRetryDisabled: viewModel.isLoadingList || isRefreshingCatalog
                )
                .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(LobsterTheme.Colors.surface)
            }
            .listStyle(PlainListStyle())
            .refreshable { await refreshCatalog() }
            .accessibilityAction(named: Text(L10n.source("刷新远程会话"))) {
                Task { await refreshCatalog() }
            }
        }
    }

    private var catalogLoadingView: some View {
        VStack {
            Spacer()
            RemoteLoadingView(text: L10n.source("正在同步会话…"))
            Spacer()
        }
    }

    private func logCatalogLifecycle(_ event: String) {
        RemoteListDiagnostics.record("catalog_view \(event) count=\(viewModel.sessions.count) loading=\(viewModel.isLoadingList) has_next=\(viewModel.canLoadMore) routed=\(viewModel.navigationSessionId != nil)")
    }

    private func prefetchNextPage(after session: RemoteSessionSummary) {
        guard viewModel.isNetworkAvailable else { return }
        guard viewModel.canLoadMore, !viewModel.isLoadingList,
              let index = viewModel.sessions.firstIndex(where: { $0.sessionId == session.sessionId }) else { return }
        let prefetchIndex = max(0, viewModel.sessions.count - 3)
        if index >= prefetchIndex {
            logCatalogLifecycle("prefetch_triggered index=\(index)")
            viewModel.loadMore()
        }
    }
}

private struct RemoteSessionCreateComposer: View {
    private enum ConfigurationPicker: Int, Identifiable {
        case model

        var id: Int { rawValue }
    }

    @ObservedObject var viewModel: RemoteSessionsViewModel
    @State private var voiceInput = VoiceInputController()
    @State private var attachments: [HomeAttachment] = []
    @State private var isAttachmentMenuPresented = false
    @State private var activeAttachmentPicker: HomeAttachmentPicker?
    @State private var activeConfigurationPicker: ConfigurationPicker?
    @State private var attachmentErrorTitle = L10n.source("无法添加附件")
    @State private var attachmentErrorMessage: String?
    @State private var isPreparingAttachments = false

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                selectors
            }
            .frame(maxWidth: LobsterTheme.Metrics.contentWidth, alignment: .leading)
            .frame(maxWidth: .infinity)
            TaskComposer(
                draft: $viewModel.newTaskText,
                placeholder: L10n.text("home.input.placeholder"),
                voiceInput: voiceInput,
                attachments: $attachments,
                canSend: viewModel.isNetworkAvailable && activeAttachmentPicker != .file
                    && !viewModel.isSubmittingCommand && !isPreparingAttachments,
                canStartVoiceInput: !viewModel.isSubmittingCommand && !isPreparingAttachments,
                onEditingEnded: persistDraft,
                toggleAttachmentMenu: toggleAttachmentMenu,
                submitRemoteTask: submitTask,
                stopControl: nil
            )
            .padding(.top, 6)
            ComposerGenerationNotice(showsNotice: false)
        }
        .padding(.top, 8)
        .background(LobsterTheme.Colors.surface)
        .overlay(attachmentMenuOverlay, alignment: .bottomLeading)
        .background(
            AttachmentPickerPresenter(
                picker: $activeAttachmentPicker,
                photoSelectionLimit: remainingImageSlots,
                addImages: addImages,
                addFile: { attachments.append($0) },
                reportError: reportAttachmentError,
                modalPresentationStyle: .overFullScreen
            )
            .frame(width: 0, height: 0)
        )
        .lobsterNotice(title: attachmentErrorTitle, message: $attachmentErrorMessage)
        .sheet(item: $activeConfigurationPicker) { _ in
            if let device = viewModel.selectedCreateDevice {
                HomeRemoteModelPicker(
                    viewModel: viewModel,
                    device: device,
                    dismiss: { activeConfigurationPicker = nil }
                )
            }
        }
    }

    @ViewBuilder private var selectors: some View {
        if let device = viewModel.selectedCreateDevice {
            Text(L10n.source("新任务发送到 · %@", device.displayName))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
            HStack(spacing: 8) {
                selectorButton(
                    title: selectedModelTitle(on: device),
                    icon: .waveform,
                    notification: viewModel.createModelPresentation(on: device) == .selectModel
                ) {
                    guard viewModel.supportsInputV2(on: device, purpose: .createSession) else {
                        if device.isSyncOnly {
                            viewModel.refreshDeviceCapabilities(for: device.deviceId, notifyIfStillSyncOnly: false)
                            reportAttachmentError(
                                title: L10n.text("remote.syncOnly.controlNotice.title"),
                                message: viewModel.inputMetadataStatus(on: device, purpose: .createSession)
                                    ?? L10n.source("模型目录正在同步，请稍后重试。")
                            )
                        } else if !viewModel.isLoadingCreateModelMetadata(on: device) {
                            viewModel.refreshAgents(on: device)
                            viewModel.refreshInputMetadata(on: device)
                            reportAttachmentError(
                                title: L10n.source("模型信息暂不可用"),
                                message: viewModel.inputMetadataStatus(on: device, purpose: .createSession)
                                    ?? L10n.source("模型目录正在同步，请稍后重试。")
                            )
                        }
                        return
                    }
                    AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "new_task"])
                    activeConfigurationPicker = .model
                }
            }
            .padding(.horizontal, 16)
        } else {
            Text(L10n.source("请先在上方选择一台电脑"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
        }
        if let status = viewModel.inputPreparationStatus {
            Text(status)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
        }
    }

    private func selectorButton(
        title: String, icon: LobsterIconName, notification: Bool, action: @escaping () -> Void
    ) -> some View {
        let displayedModel = viewModel.selectedCreateDevice
            .flatMap { viewModel.createModelPresentation(on: $0).resolution?.model }
        return Button(action: action) {
            ComposerConfigurationLabel(
                title: title,
                icon: icon,
                fieldTitle: icon == .waveform ? L10n.source("模型") : "Agent",
                showsNotification: notification,
                modelIconIdentity: displayedModel
                    .map { ModelIconIdentity(name: $0.displayName, provider: $0.providerLabel, modelID: $0.modelId) },
                isCustomModel: icon == .waveform && displayedModel?.source == .custom
            )
        }
        .buttonStyle(PlainButtonStyle())
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var attachmentMenuOverlay: some View {
        AttachmentMenuOverlay(
            isPresented: isAttachmentMenuPresented,
            selection: openAttachmentPicker,
            dismiss: dismissAttachmentMenu
        )
        .zIndex(10)
    }

    private var remainingImageSlots: Int {
        let count = attachments.lazy.filter {
            if case .image = $0 { return true }
            return false
        }.count
        return max(0, HomeAttachmentPolicy.maximumImageCount - count)
    }

    private func selectedModelTitle(on device: RemoteDesktopDevice) -> String {
        switch viewModel.createModelPresentation(on: device) {
        case .unavailable:
            return L10n.source("模型信息暂不可用")
        case .loading:
            return L10n.text("cloud.picker.loadingChip")
        case .selectModel:
            return L10n.source("选择模型")
        case .model(let resolution):
            switch resolution.source {
            case .inheritAgent:
                return L10n.source("Agent 默认 · %@", resolution.model.displayName)
            case .fallback:
                return resolution.model.displayName
            case .explicit:
                let thinking = viewModel.selectedCreateThinking[device.deviceId]
                return [resolution.model.displayName, thinking].compactMap { value in
                    guard let value = value, !value.isEmpty else { return nil }
                    return value
                }.joined(separator: " · ")
            }
        }
    }

    private func persistDraft() {
        guard let device = viewModel.selectedCreateDevice else { return }
        viewModel.persistNewTaskDraft(deviceId: device.deviceId)
    }

    private func toggleAttachmentMenu() {
        UIApplication.shared.sendAction(
            #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
        )
        guard let device = viewModel.selectedCreateDevice else {
            reportAttachmentError(
                title: L10n.source("尚未连接电脑"),
                message: L10n.source("请先选择一台可远程控制的电脑。")
            )
            return
        }
        guard viewModel.supportsAttachmentUpload(on: device, purpose: .createSession) else {
            reportAttachmentError(
                title: L10n.source("暂不支持附件"),
                message: L10n.source("当前电脑尚未提供新任务附件能力。")
            )
            return
        }
        isAttachmentMenuPresented.toggle()
    }

    private func dismissAttachmentMenu() { isAttachmentMenuPresented = false }

    private func openAttachmentPicker(_ picker: HomeAttachmentPicker) {
        dismissAttachmentMenu()
        if picker == .camera && remainingImageSlots == 0 {
            reportAttachmentError(
                title: L10n.source("图片数量已达上限"),
                message: L10n.source("最多可添加 %lld 张图片。", HomeAttachmentPolicy.maximumImageCount)
            )
            return
        }
        if picker == .camera && !UIImagePickerController.isSourceTypeAvailable(.camera) {
            reportAttachmentError(
                title: L10n.source("无法打开相机"),
                message: L10n.source("当前设备不支持相机。")
            )
            return
        }
        AppAnalytics.record(.file, [.operation: "pick", .page: "new_task", .resourceSource: picker.logValue])
        DispatchQueue.main.async { activeAttachmentPicker = picker }
    }

    private func addImages(_ images: [UIImage]) {
        attachments.append(contentsOf: images.prefix(remainingImageSlots).map {
            .image(id: UUID(), image: $0)
        })
    }

    private func reportAttachmentError(title: String = L10n.source("无法添加附件"), message: String) {
        attachmentErrorTitle = title
        attachmentErrorMessage = message
    }

    private func submitTask(_ text: String, hasAttachments: Bool, analytics: AnalyticsOperation) -> Bool {
        guard let device = viewModel.selectedCreateDevice else {
            reportAttachmentError(
                title: L10n.source("尚未连接电脑"),
                message: L10n.source("请先选择一台可远程控制的电脑。")
            )
            return false
        }
        let submittedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !submittedText.isEmpty || hasAttachments else { return false }
        guard !isPreparingAttachments else { return false }
        let selectedAttachments = attachments
        let submittedIds = Set(selectedAttachments.map(\.id))
        if let limits = viewModel.inputCapabilitiesByDevice[device.deviceId]?.limits {
            let maximum = min(limits.maxAttachments, limits.attachments?.maxCount ?? Int.max)
            guard selectedAttachments.count <= maximum else {
                reportAttachmentError(
                    title: L10n.source("附件过多"),
                    message: L10n.source("当前电脑最多允许选择 %lld 个附件。", maximum)
                )
                return false
            }
        }
        guard !selectedAttachments.isEmpty else {
            return startTask(analytics: analytics, on: device, text: submittedText, uploads: [], attachmentIds: [])
        }
        isPreparingAttachments = true
        DispatchQueue.global(qos: .userInitiated).async {
            var staged: [RemoteUploadAttachment] = []
            let result: Result<[RemoteUploadAttachment], Error>
            do {
                for attachment in selectedAttachments { staged.append(try attachment.remoteUpload()) }
                result = .success(staged)
            } catch {
                staged.forEach { $0.cleanup() }
                result = .failure(error)
            }
            DispatchQueue.main.async {
                isPreparingAttachments = false
                switch result {
                case .failure(let error):
                    reportAttachmentError(title: L10n.source("无法读取附件"), message: error.localizedDescription)
                case .success(let uploads):
                    guard Set(attachments.map(\.id)).isSuperset(of: submittedIds) else {
                        uploads.forEach { $0.cleanup() }
                        reportAttachmentError(
                            title: L10n.source("附件已变化"),
                            message: L10n.source("请确认当前附件后重新发送。")
                        )
                        return
                    }
                    if !startTask(analytics: analytics, on: device, text: submittedText, uploads: uploads, attachmentIds: submittedIds) {
                        uploads.forEach { $0.cleanup() }
                    }
                }
            }
        }
        return true
    }

    private func startTask(
        analytics: AnalyticsOperation, on device: RemoteDesktopDevice, text: String,
        uploads: [RemoteUploadAttachment], attachmentIds: Set<UUID>
    ) -> Bool {
        let started = viewModel.createSession(
            on: device,
            text: text,
            attachments: uploads, analytics: analytics,
            onAccepted: { _ in
                if viewModel.newTaskText.trimmingCharacters(in: .whitespacesAndNewlines) == text {
                    viewModel.newTaskText = ""
                }
                attachments.removeAll { attachmentIds.contains($0.id) }
            },
            onError: { message in
                reportAttachmentError(title: L10n.source("任务未提交"), message: message)
            }
        )
        if !started && attachmentErrorMessage == nil {
            reportAttachmentError(
                title: L10n.source("任务未提交"),
                message: viewModel.errorMessage ?? L10n.source("请刷新电脑、Agent 和模型状态后重试。")
            )
        }
        return started
    }
}

/// A definitive rejection is only editable as a draft. Restoring it never performs a POST.
struct RemoteRejectedDraftBanner: View {
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let deviceId: String
    let sessionId: String?
    @Binding var text: String
    @Binding var attachments: [HomeAttachment]
    @State private var restoring: RemoteInputRecoveryRecord?
    @State private var failed = false

    var body: some View {
        if let draft = viewModel.rejectedDraft(deviceId: deviceId, sessionId: sessionId) {
            let available = draft.canRestoreDraft(text: text, hasAttachments: !attachments.isEmpty)
            HStack(spacing: 12) {
                Text(failed ? L10n.source("附件安全副本缺失或内容已变化，请重新选择附件。")
                     : L10n.text(available ? "remote.draft.saved" : "remote.draft.occupied"))
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(L10n.text("remote.draft.restore")) { restoring = draft }
                    .disabled(!available)
                Button(L10n.text("remote.draft.discard")) { viewModel.removeRejectedDraft(draft) }
            }
            .lobsterFont(.caption)
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .disabled(restoring != nil || viewModel.isSubmittingCommand)
            .task(id: restoring?.draftId) {
                guard let record = restoring else { return }
                defer { restoring = nil }
                let files = await Task.detached(priority: .userInitiated) {
                    record.attachments.compactMap { item -> HomeAttachment? in
                        guard let attachment = try? item.attachment(), let path = attachment.stagedFilePath,
                              let copy = try? ComposerFileCopy(copying: URL(fileURLWithPath: path)) else { return nil }
                        return .file(id: UUID(), url: copy.url, name: item.fileName,
                                     mimeType: item.mimeType, ownedFile: copy)
                    }
                }.value
                guard !Task.isCancelled, !viewModel.isSubmittingCommand,
                      viewModel.rejectedDraft(deviceId: deviceId, sessionId: sessionId) == record,
                      record.canRestoreDraft(text: text, hasAttachments: !attachments.isEmpty) else { return }
                text = record.request.input.text
                attachments = files
                if sessionId != nil { viewModel.persistDetailDraft() }
                failed = files.count != record.attachments.count
                if !failed { viewModel.removeRejectedDraft(record) }
            }
        }
    }
}

struct RemoteInputRecoveryBanner: View {
    let prompt: RemoteSessionsViewModel.InputRecoveryPrompt
    let continueAction: () -> Void
    let discardAction: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(prompt.title)
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.primaryText)
            Text(prompt.message)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            HStack(spacing: 12) {
                if prompt.canContinue {
                    Button(action: continueAction) { Text(L10n.source("继续")) }
                        .lobsterFont(.caption).buttonStyle(PlainButtonStyle())
                        .foregroundColor(LobsterTheme.Colors.accent)
                }
                Button(action: discardAction) { Text(L10n.source("保留草稿并放弃恢复")) }
                    .lobsterFont(.caption).buttonStyle(PlainButtonStyle())
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Color.orange.opacity(0.1))
    }
}

/// Opacity feedback preserves list geometry and respects Reduce Motion without an animation.
private struct RemoteCatalogButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}

struct HistoryPageLoadingLabel: View {
    var body: some View {
        HStack {
            Spacer()
            LobsterActivityIndicator()
            Text(L10n.source("正在加载更多…"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
            Spacer()
        }
    }
}

struct HistoryPageFooter<Indicator: View>: View {
    let showsRetry: Bool
    let retry: () -> Void
    @ViewBuilder let loadingIndicator: () -> Indicator

    var body: some View {
        Group {
            if showsRetry {
                Button(action: retry) {
                    HStack(spacing: 7) {
                        LobsterIcon(.refresh, size: 14)
                        Text(L10n.source("加载失败，点击重试"))
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.accent)
            } else {
                loadingIndicator()
            }
        }
        .remoteConversationRow(top: 10, bottom: 10)
    }
}

struct TaskHistoryCard<Content: View>: View {
    let title: String
    var isForked = false
    var preview = ""
    var isCompletedUnread = false
    var isFailedUnread = false
    @ViewBuilder let content: () -> Content
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var titleFontSize: CGFloat = LobsterTypography.cardTitle.pointSize

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Text(title.isEmpty ? L10n.source("未命名会话") : title)
                    .lobsterFont(.cardTitle)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .sessionForkIndicator(isForked)
                // Center the accessories in the first title line, including wrapped titles.
                HStack(spacing: 12) {
                    if isFailedUnread { LobsterStatusErrorBadge(size: 13) }
                    else if isCompletedUnread { RemoteCompletedUnreadDot() }
                    LobsterIcon(.chevronRight, size: 16)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .accessibilityHidden(true)
                }
                .frame(height: LobsterTypography.cardTitle.uiFont(at: titleFontSize).lineHeight)
            }

            let text = Self.plainText(preview)
            if !text.isEmpty {
                Text(text)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .lineSpacing(3)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            content()
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
    private static func plainText(_ text: String) -> String {
        text.replacingOccurrences(of: "**", with: "")
            .replacingOccurrences(of: "__", with: "")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
    }

}

private struct RemoteSessionRow: View {
    let session: RemoteSessionSummary
    var isCompletedUnread = false
    var isFailedUnread = false
    let connectionStatus: String?
    @Environment(\.sizeCategory) private var sizeCategory
    var body: some View {
        TaskHistoryCard(title: session.displayTitle, isForked: session.isForked, preview: session.preview, isCompletedUnread: isCompletedUnread, isFailedUnread: isFailedUnread) {
            // Stack source labels at accessibility sizes rather than splitting long names into narrow columns.
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 8) {
                    deviceLabel
                    Text(session.agent?.displayName ?? L10n.source("Agent 未知"))
                }
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            } else {
                HStack(spacing: 6) {
                    deviceLabel
                    Text("·").accessibilityHidden(true)
                    Text(session.agent?.displayName ?? L10n.source("Agent 未知"))
                        .lineLimit(1)
                }
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
            }

            if let progress = session.historyCoverage?.status(offline: connectionStatus == "offline") {
                Text(progress)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            TaskHistoryMetadata(status: session.statusPresentation, time: RemoteSessionLabels.time(session.updatedAt))
        }
    }

    private var deviceLabel: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(connectionStatus == "online" ? LobsterTheme.Colors.statusOnline : LobsterTheme.Colors.catalogSecondaryText)
                .frame(width: 6, height: 6)
                .accessibilityHidden(true)
            Text(session.deviceHostName ?? session.deviceName)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
        }
        .accessibilityElement(children: .combine)
        .accessibilityValue(Text(connectionStatus == "online" ? L10n.source("在线")
            : connectionStatus == "offline" ? L10n.source("离线") : L10n.source("连接状态未知")))
    }

}

struct TaskHistoryMetadata: View {
    let status: RemoteSessionStatusPresentation?
    let time: String?
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        if status != nil || time != nil {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 8) { badge; timestamp }
            } else {
                HStack(spacing: 12) { badge; Spacer(minLength: 0); timestamp }
            }
        }
    }

    @ViewBuilder private var badge: some View {
        if let status { RemoteSessionStatusBadge(status: status) }
    }

    @ViewBuilder private var timestamp: some View {
        if let time {
            Text(time)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

// Catalog summary only; conversation details show actionable feedback in the body.
struct RemoteSessionStatusBadge: View {
    let status: RemoteSessionStatusPresentation

    private var color: Color {
        switch status.tone {
        case .neutral: return LobsterTheme.Colors.catalogSecondaryText
        case .active: return LobsterTheme.Colors.catalogAccent
        case .success: return LobsterTheme.Colors.catalogSuccess
        case .warning: return LobsterTheme.Colors.catalogWarning
        }
    }

    var body: some View {
        Text(L10n.source(status.title))
            .lobsterFont(.badge)
            .foregroundColor(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(color.opacity(0.10))
            .clipShape(Capsule())
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct ConversationActionMenu: View {
    var showArtifacts: (() -> Void)? = nil
    var canShowArtifacts: Bool = true
    let canDelete: Bool
    let dismiss: () -> Void
    let delete: () -> Void

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.opacity(0.001)
                .contentShape(Rectangle())
                .onTapGesture(perform: dismiss)
                .ignoresSafeArea()
                .accessibilityHidden(true)
            VStack(spacing: 0) {
                if let showArtifacts {
                    actionRow(title: L10n.source("全部产物"), icon: .folder,
                              color: LobsterTheme.Colors.primaryText,
                              enabled: canShowArtifacts,
                              accessibilityIdentifier: "conversation.menu.artifacts",
                              action: showArtifacts)
                    Rectangle().fill(LobsterTheme.Colors.subtleBorder).frame(height: 0.75)
                }
                actionRow(title: L10n.source("删除"), icon: .trash, color: LobsterTheme.Colors.notification,
                          enabled: canDelete,
                          accessibilityIdentifier: "conversation.menu.delete",
                          action: delete)
            }
            .frame(width: 200)
            .lobsterModalSurface(cornerRadius: 16)
            .padding(.top, 68)
            .padding(.trailing, 12)
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, dismiss)
        .transition(.opacity)
        .zIndex(31)
    }

    private func actionRow(
        title: String, icon: LobsterIconName, color: Color, enabled: Bool = true,
        accessibilityIdentifier: String,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                LobsterIcon(icon, size: 19)
                    .frame(width: 24)
                Text(title).lobsterFont(.buttonLabel)
                Spacer(minLength: 0)
            }
            .foregroundColor(color)
            .padding(.horizontal, 17)
            .padding(.vertical, 12)
            .frame(minHeight: 56)
            .contentShape(Rectangle())
        }
        .buttonStyle(ConversationActionMenuRowButtonStyle())
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.38)
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

private struct ConversationActionMenuRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? LobsterTheme.Colors.listMenuPressedSurface : Color.clear)
    }
}

private struct RemoteRenameSessionDialog: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Binding var title: String
    let cancel: () -> Void
    let confirm: () -> Void

    private var normalizedTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        GeometryReader { proxy in
            let region = LobsterDuoLayout.focusedRegion(in: proxy, enabled: duo)
            let compact = duo && region.height < 300
            ZStack {
                LobsterTheme.Colors.overlay.edgesIgnoringSafeArea(.all)
                    .onTapGesture(perform: cancel)
                VStack(spacing: compact ? 12 : 24) {
                    ZStack {
                        Text(L10n.source("任务名称"))
                            .lobsterFont(.sectionTitle)
                        HStack {
                            Spacer()
                            Button(action: cancel) {
                                Image(systemName: "xmark")
                                    .lobsterFont(size: 18, weight: .medium)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .frame(width: 36, height: 36)
                            }
                            .buttonStyle(PlainButtonStyle())
                        }
                    }

                    RemoteAutofocusTextField(
                        text: $title,
                        placeholder: L10n.source("请输入任务名称"),
                        commit: confirm
                    )
                    .padding(.horizontal, 16)
                    .frame(maxWidth: .infinity, minHeight: compact ? 44 : 54, maxHeight: compact ? 44 : 54)
                    .background(LobsterTheme.Colors.surface)
                    .cornerRadius(12)
                    .overlay(
                        RoundedRectangle(cornerRadius: 12)
                            .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                    )
                    .clipped()

                    Button(action: confirm) {
                        Text(L10n.source("确定"))
                            .lobsterFont(.buttonLabel)
                            .foregroundColor(normalizedTitle.isEmpty ? LobsterTheme.Colors.primaryActionDisabledText : LobsterTheme.Colors.primaryActionText)
                            .frame(maxWidth: .infinity)
                            .frame(height: compact ? 44 : 54)
                            .background(normalizedTitle.isEmpty ? LobsterTheme.Colors.primaryActionDisabledSurface : LobsterTheme.Colors.primaryActionSurface)
                            .cornerRadius(12)
                    }
                    .buttonStyle(PlainButtonStyle())
                    .disabled(normalizedTitle.isEmpty)
                }
                .padding(compact ? 16 : 24)
                .frame(width: max(0, min(region.width - 48, 368)))
                .lobsterModalSurface(cornerRadius: 24)
                .position(x: region.midX, y: region.midY)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
    }
}

private struct RemoteAutofocusTextField: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    let commit: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(parent: self) }

    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.delegate = context.coordinator
        field.placeholder = placeholder
        field.font = .systemFont(ofSize: 17)
        field.textColor = .label
        field.returnKeyType = .done
        field.clearButtonMode = .whileEditing
        field.autocorrectionType = .default
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        DispatchQueue.main.async {
            field.becomeFirstResponder()
            field.selectAll(nil)
        }
        return field
    }

    func updateUIView(_ field: UITextField, context: Context) {
        if field.text != text { field.text = text }
        context.coordinator.parent = self
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: RemoteAutofocusTextField

        init(parent: RemoteAutofocusTextField) { self.parent = parent }

        @objc func changed(_ field: UITextField) {
            let value = String((field.text ?? "").prefix(128))
            if field.text != value { field.text = value }
            parent.text = value
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            guard !parent.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
            parent.commit()
            return true
        }
    }
}

struct RemoteDeleteSessionDialog: View {
    var cancelTitle = L10n.source("取消")
    var canConfirm = true
    var message = L10n.source("将同步删除手机和电脑上的任务记录，电脑中的文件会保留。")
    let isRunning: Bool
    let isSubmitting: Bool
    let cancel: () -> Void
    let confirm: () -> Void

    var body: some View {
        ZStack {
            LobsterTheme.Colors.overlay.edgesIgnoringSafeArea(.all)
                .onTapGesture { if !isSubmitting { cancel() } }
            VStack(spacing: 24) {
                ZStack {
                    Text(isRunning ? L10n.source("停止并删除任务？") : L10n.source("删除任务？"))
                        .lobsterFont(.sectionTitle)
                    HStack {
                        Spacer()
                        Button(action: cancel) {
                            Image(systemName: "xmark")
                                .lobsterFont(size: 18, weight: .medium)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .frame(width: 36, height: 36)
                        }
                        .buttonStyle(PlainButtonStyle())
                        .disabled(isSubmitting)
                    }
                }

                Text(message)
                    .lobsterFont(.body)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 12) {
                    Button(action: cancel) {
                        Text(cancelTitle)
                            .lobsterFont(.buttonLabel)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .frame(maxWidth: .infinity).frame(height: 52)
                            .background(LobsterTheme.Colors.surface).cornerRadius(12)
                    }
                    .buttonStyle(PlainButtonStyle())
                    .disabled(isSubmitting)

                    Button(action: confirm) {
                        Text(isSubmitting ? L10n.source("提交中…") : (isRunning ? L10n.source("停止并删除") : L10n.source("删除")))
                            .lobsterFont(.buttonLabel)
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity).frame(height: 52)
                            .background(LobsterTheme.Colors.notification).cornerRadius(12)
                    }
                    .buttonStyle(PlainButtonStyle())
                    .disabled(isSubmitting || !canConfirm)
                }
            }
            .padding(24)
            .lobsterModalSurface(cornerRadius: 24)
            .padding(.horizontal, 32)
            .frame(maxWidth: 420)
            .lobsterDuoFocusedPanel(maxWidth: 452)
        }
    }
}

struct RemoteWorkspaceSessionView: View {
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let session: RemoteSessionSummary
    @Binding var attachments: [HomeAttachment]
    let leadingAction: () -> Void
    let swipeBackAction: () -> Void
    let showsDrawerButton: Bool
    let isActive: Bool

    var body: some View {
        RemoteConversationDetail(viewModel: viewModel, session: session,
                                 leadingAction: leadingAction, swipeBackAction: swipeBackAction,
                                 showsDrawerButton: showsDrawerButton,
                                 isActive: isActive, attachments: $attachments)
            .onAppear {
                if viewModel.detail?.session.sessionId != session.sessionId { viewModel.open(session) }
            }
            .onChange(of: isActive) { active in
                if active { viewModel.refreshReturningDetail(sessionId: session.sessionId) }
            }
        // The root owns session closure. Disappearing during a route change must
        // not unsubscribe or erase the detail now displayed by another route.
    }
}

/// Both conversation sources dock the toolbar above the same keyboard and bottom safe area.
struct ConversationKeyboardViewport<Content: View>: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var dockedKeyboardFrame = CGRect.null
    @ViewBuilder let content: () -> Content

    var body: some View {
        GeometryReader { geometry in
            let overlap = keyboardOverlap(in: geometry)
            content()
                .frame(width: geometry.size.width, height: max(0, geometry.size.height - overlap), alignment: .top)
                .environment(\.composerViewportHeight, max(0, geometry.size.height - overlap))
                .environment(\.composerNoticeBottomSafeArea, overlap > 0 ? 0 : geometry.safeAreaInsets.bottom)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            self.updateKeyboardFrame(from: $0)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
            self.updateKeyboardFrame(.null, duration: ComposerKeyboardAnimation.duration(from: notification))
        }
    }

    private func keyboardOverlap(in geometry: GeometryProxy) -> CGFloat {
        guard !dockedKeyboardFrame.isNull else { return 0 }
        let contentFrame = geometry.frame(in: .global)
        return max(0, contentFrame.intersection(dockedKeyboardFrame).height)
    }

    private func updateKeyboardFrame(from notification: Notification) {
        guard let screenFrame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
              let window = UIApplication.shared.connectedScenes
                .compactMap({ $0 as? UIWindowScene })
                .flatMap({ $0.windows })
                .first(where: { $0.isKeyWindow }) else {
            updateKeyboardFrame(.null, duration: 0.2)
            return
        }

        if duo && !window.lobsterContainsFirstResponder {
            updateKeyboardFrame(.null, duration: 0)
            return
        }

        let frame = window.convert(screenFrame, from: nil)
        let duration = ComposerKeyboardAnimation.duration(from: notification)
        let isDocked = frame.width >= window.bounds.width * 0.8
            && frame.minY < window.bounds.maxY
            && frame.maxY >= window.bounds.maxY - 1
        updateKeyboardFrame(isDocked ? frame : .null, duration: duration)
    }

    private func updateKeyboardFrame(_ frame: CGRect, duration: TimeInterval) {
        withAnimation(ComposerKeyboardAnimation.animation(duration: duration)) {
            dockedKeyboardFrame = frame
        }
    }
}

private struct RemoteConversationDetail: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let session: RemoteSessionSummary
    let leadingAction: () -> Void
    let swipeBackAction: () -> Void
    let showsDrawerButton: Bool
    var isActive: Bool = true
    @Binding var attachments: [HomeAttachment]
    @State private var isMounted = false
    @State private var contentPresentationSessionId: String?
    @State private var contentPresentationToken = UUID()
    @State private var isContentPresentationReady = false
    @State private var isTranscriptRevealed = false
    @State private var trackedActivitySignature = ""
    @State private var activityProgressAt = ProcessInfo.processInfo.systemUptime
    @State private var activityNow = ProcessInfo.processInfo.systemUptime
    @State private var loggedActivityInterruption: String?
    private let activityTimer = Timer.publish(every: 5, on: .main, in: .common).autoconnect()
    @State private var copiedMessageId: String?
    @State private var conversationShare: ConversationShareRequest?
    @State private var commandToast: String?
    @State private var commandToastToken = UUID()
    @State private var detailVoiceInput = VoiceInputController()
    @State private var isModelPickerPresented = false
    @State private var permissionTarget: RemoteSessionSummary?
    @State private var localModelChanges = RemoteLocalModelChanges()
    @State private var modelChangeTipID: UUID?
    @State private var isAttachmentMenuPresented = false
    @State private var activeAttachmentPicker: HomeAttachmentPicker?
    @State private var attachmentErrorTitle = L10n.source("无法添加附件")
    @State private var attachmentErrorMessage: String?
    @State private var isPreparingAttachments = false
    @State private var previewImage: UIImage?
    @State private var galleryLoading: UUID?
    @State private var expandedResponses = Set<String>()
    @State private var optimisticContinuation: RemoteOptimisticContinuation?
    @State private var resendRefresh: AnyCancellable?
    @State private var continuationRefreshKey: String?
    @State private var artifactPresentation: ConversationArtifactPreviewItem?
    @State private var previewExport: RemoteArtifactExport?
    @State private var previewExportDirectory: URL?
    @State private var exportingArtifactID: String?
    @State private var isArtifactListPresented = false
    @State private var isSessionMenuPresented = false
    @State private var isRenamePresented = false
    @State private var isDeleteConfirmationPresented = false
    @State private var isQuestionCardCollapsed = false
    @State private var questionFlowState = RemoteQuestionFlowState()
    @State private var isQuestionInputFocused = false
    @State private var isApprovalCardCollapsed = false
    @State private var approvalDeckIndex = 0
    @State private var activeApprovalID: String?
    @State private var prefersApprovalOverQuestion = false
    @State private var renameDraft = ""
    @State private var transcriptLayoutRevision = 0
    @State private var diagnosticsAppearedAt = Date.timeIntervalSinceReferenceDate
    @State private var hasLoggedFirstDiagnosticDetail = false
    @State private var headerCompletionHighlighted = false
    @State private var liveRevealSessionID: String?
    @State private var hasObservedLiveTurn = false
    @State private var baselineAssistantMessageIDs: Set<String> = []
    @State private var liveBaselineMaxOrdinal: String?

    private var shouldHideComposerForQuestionInput: Bool {
        !duo && pendingQuestion != nil && !prefersApprovalOverQuestion && !isQuestionCardCollapsed && isQuestionInputFocused
    }

    private var desktopUnavailableReason: RemoteSessionDesktopUnavailableReason? {
        guard !isOptimisticCreate else { return nil }
        let reason = viewModel.desktopUnavailableReason(
            for: currentSession.deviceId,
            errorCode: viewModel.detailErrorCode
        )
        return reason?.presented(connectionStatus: viewModel.presentationConnectionStatus(for: currentSession.deviceId))
    }

    private var showsDesktopUnavailableState: Bool {
        isContentPresentationReady
            && viewModel.isNetworkAvailable
            && matchingDetail == nil
            && !isOptimisticCreate
            && !showsDetailLoadingCurtain
            && desktopUnavailableReason != nil
    }

    private var hasPendingUnsentDraft: Bool {
        !viewModel.detailDraftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !attachments.isEmpty
    }

    private var shouldHideComposerForUnavailableDesktop: Bool {
        matchingDetail == nil
            && !isOptimisticCreate
            && viewModel.isNetworkAvailable
            && desktopUnavailableReason != nil
            && !hasPendingUnsentDraft
    }

    private var shouldHideComposer: Bool {
        shouldHideComposerForQuestionInput || shouldHideComposerForUnavailableDesktop
    }

    var body: some View {
        ConversationKeyboardViewport {
            VStack(spacing: 0) {
                self.content
                    .frame(maxWidth: .infinity, minHeight: 96, maxHeight: .infinity)
                    // Let List render beneath its top safe-area inset so the material
                    // samples scrolling messages instead of an already-clipped canvas.
                    .lobsterTopBar(obscuresContent: true) {
                        self.header.zIndex(1)
                    }
                if !duo {
                    self.inlineInteractionDock
                        .layoutPriority(1)
                        .zIndex(2)
                }
                if !shouldHideComposer {
                    self.controlComposer
                        .layoutPriority(2)
                }
            }
            .lobsterReadingWidth()
            .lobsterDuoPageInset()
            .background(LobsterTheme.Colors.surface.edgesIgnoringSafeArea(.all))
            .overlay(self.commandToastView)
            .overlay(self.sessionManagementOverlay)
            .overlay(self.attachmentMenuOverlay, alignment: .bottomLeading)
            .overlay(self.imagePreviewOverlay)
            .accessibilityHidden(self.isArtifactListPresented || self.artifactPresentation != nil)
            .overlay(self.artifactListOverlay)
            .accessibilityHidden(self.artifactPresentation != nil)
            .allowsHitTesting(self.artifactPresentation == nil)
            .overlay(self.filePreviewOverlay)
            .overlay(self.blockingInteractionOverlay)
            .background(
                AttachmentPickerPresenter(
                    picker: self.$activeAttachmentPicker,
                    photoSelectionLimit: self.remainingImageSlots,
                    addImages: self.addImages,
                    addFile: self.addFile,
                    reportError: self.reportAttachmentError,
                    modalPresentationStyle: .overFullScreen,
                    analyticsPage: "conversation"
                )
                .frame(width: 0, height: 0)
            )
            .onReceive(self.viewModel.detailCommandErrors.receive(on: RunLoop.main)) { message in
                guard self.isActive else { return }
                self.showCommandToast(message)
            }
            .onReceive(self.viewModel.detailHistoryErrors.receive(on: RunLoop.main)) { message in
                self.showCommandToast(message)
            }
            .lobsterAlert(isPresented: self.attachmentErrorPresented) {
                LobsterAlert(
                    title: Text(self.attachmentErrorTitle),
                    message: Text(self.attachmentErrorMessage ?? L10n.source("请稍后重试。")),
                    dismissButton: .default(Text(L10n.source("知道了"))) {
                        self.attachmentErrorMessage = nil
                    }
                )
            }
            .sheet(isPresented: self.$isModelPickerPresented) {
                if let device = self.viewModel.devices.first(where: { $0.deviceId == self.currentSession.deviceId }) {
                    RemoteSessionModelPicker(
                        viewModel: self.viewModel,
                        device: device,
                        session: self.currentSession,
                        modelChanges: self.localModelChanges,
                        dismiss: { self.isModelPickerPresented = false },
                        didSelect: self.recordModelChange
                    )
                    .id(self.currentSession.sessionId)
                }
            }
            .sheet(item: self.$permissionTarget) { target in
                RemotePermissionPresetPicker(selected: target.permissionPreset) { preset in
                    self.permissionTarget = nil
                    if let preset, self.isActive {
                        self.viewModel.setPermissionPreset(preset, in: target)
                    }
                }
            }
            .fullScreenCover(item: self.$conversationShare) { request in
                ConversationShareView(viewModel: self.viewModel, sessionID: self.session.sessionId,
                                      title: self.currentSession.title, initialMessageID: request.messageID)
            }
            .sheet(item: self.$previewExport, onDismiss: {
                if let directory = self.previewExportDirectory {
                    try? FileManager.default.removeItem(at: directory)
                    self.previewExportDirectory = nil
                }
            }) { item in
                FileShareSheet(item: item.url) { self.previewExport = nil }
            }
        }
        // Apply the parent's page transition to one visual group, including the
        // SwiftUI header/composer and the UIKit-backed conversation list.
        .compositingGroup()
        .lobsterEdgeSwipeBack(
            isEnabled: isActive && !showsDrawerButton && !isArtifactListPresented && artifactPresentation == nil,
            action: swipeBackAction
        )
        .preference(key: AppDrawerOpeningDisabledKey.self,
                    value: isActive && (isArtifactListPresented || artifactPresentation != nil || isRenamePresented || isDeleteConfirmationPresented))
        .onChange(of: isReadContentVisible) { visible in
            viewModel.setReadVisibility(sessionID: session.sessionId, visible: visible)
        }
        .onChange(of: matchingDetail?.session.sessionId) { id in
            if id != session.sessionId {
                galleryLoading = nil
                artifactPresentation = nil
                previewImage = nil
                expandedResponses.removeAll()
            }
        }
        .onChange(of: viewModel.supportsArtifactDownload(for: currentSession)) { allowed in
            if !allowed {
                galleryLoading = nil
                artifactPresentation = nil
                previewImage = nil
            }
        }
        .onChange(of: viewModel.supportsInputAttachmentDownload(for: currentSession)) { allowed in
            if !allowed {
                galleryLoading = nil
                if artifactPresentation?.galleryKey?.first == "attachment" { artifactPresentation = nil }
                previewImage = nil
            }
        }
        .onChange(of: pendingQuestion?.questionId) { _ in
            syncPendingQuestionPresentation(pendingQuestion)
        }
        .onChange(of: pendingApprovalIDs) { _ in
            syncPendingApprovalPresentation(pendingApprovals)
        }
        .onChange(of: isActive) { active in
            if !active {
                cancelPendingResend()
                headerCompletionHighlighted = false
                isQuestionInputFocused = false
                detailVoiceInput.cancel()
                // Retaining the view bypasses the old closeDetail/onDisappear
                // path. Preserve its draft-save guarantee when leaving detail.
                if viewModel.detail?.session.sessionId == session.sessionId {
                    viewModel.persistDetailDraft()
                }
            }
        }
        .onAppear {
            isMounted = true
            prepareContentPresentation()
            syncPendingQuestionPresentation(pendingQuestion)
            syncPendingApprovalPresentation(pendingApprovals)
            viewModel.setReadVisibility(sessionID: session.sessionId, visible: isReadContentVisible)
            diagnosticsAppearedAt = Date.timeIntervalSinceReferenceDate
            RemoteListDiagnostics.record("detail_view appeared messages=\(viewModel.detail?.messages.count ?? 0)")
            let readyCache = viewModel.detail.flatMap {
                $0.session.sessionId == session.sessionId ? $0 : nil
            }
            hasLoggedFirstDiagnosticDetail = readyCache != nil
            os_log(
                "Remote conversation detail appeared; cache_ready=%{public}@",
                log: AppLog.renderer,
                type: .info,
                readyCache == nil ? "false" : "true"
            )
            if let cache = readyCache {
                syncLiveRevealBaseline(for: cache)
                os_log(
                    "Remote conversation first detail ready; elapsed_ms=0 messages=%{public}d tools=%{public}d approvals=%{public}d",
                    log: AppLog.renderer,
                    type: .info,
                    cache.messages.count,
                    cache.tools.count,
                    cache.approvals.count
                )
            }
        }
        .onReceive(Just(session.sessionId)) { sessionId in
            if contentPresentationSessionId != sessionId {
                prepareContentPresentation()
            }
            if liveRevealSessionID != sessionId {
                if let cache = viewModel.detail, cache.session.sessionId == sessionId {
                    syncLiveRevealBaseline(for: cache)
                } else {
                    liveRevealSessionID = nil
                    hasObservedLiveTurn = false
                    baselineAssistantMessageIDs = []
                    liveBaselineMaxOrdinal = nil
                }
            }
        }
        .onReceive(Just(activityProgressSignature)) { _ in
            // Repeated identical snapshots are not proof of new task progress.
            if trackedActivitySignature != activityProgressSignature {
                trackedActivitySignature = activityProgressSignature
                activityProgressAt = ProcessInfo.processInfo.systemUptime
                activityNow = activityProgressAt
            }
        }
        .onReceive(activityTimer) { _ in
            // No background/idle updates, and stop re-rendering once the soft deadline expires.
            guard isActive, UIApplication.shared.applicationState == .active,
                  awaitsActivityUpdate || viewModel.detailSynchronizationState.usesWaitDeadline,
                  activityNow - activityProgressAt < RemoteActivityPresentation.syncWarningDelay else { return }
            activityNow = ProcessInfo.processInfo.systemUptime
        }
        .onReceive(Just(activityInterruptionMessage)) { message in
            guard message != loggedActivityInterruption else { return }
            loggedActivityInterruption = message
            // Export only transitions, asynchronously; never log task content or every render.
            DiagnosticLog.record("renderer_activity changed session=\(currentSession.sessionId.prefix(8)) run=\(currentSession.run?.runId.prefix(8) ?? "none") interrupted=\(message != nil) desktop_offline=\(viewModel.connectionStatus(for: currentSession.deviceId) == "offline") network=\(viewModel.isNetworkAvailable) live_activity=\(allowsLiveActivity)", category: .remote)
            os_log("Remote activity presentation changed; interrupted=%{public}@ network=%{public}@ reason=%{public}@",
                   log: AppLog.renderer, type: .info, message == nil ? "false" : "true",
                   viewModel.isNetworkAvailable ? "true" : "false", message ?? "none")
        }
        .onReceive(viewModel.$detail) { cache in
            guard let cache = cache, cache.session.sessionId == session.sessionId else { return }
            syncLiveRevealBaseline(for: cache)
            guard !hasLoggedFirstDiagnosticDetail else { return }
            hasLoggedFirstDiagnosticDetail = true
            os_log(
                "Remote conversation first detail ready; elapsed_ms=%{public}ld messages=%{public}d tools=%{public}d approvals=%{public}d",
                log: AppLog.renderer,
                type: .info,
                Int((Date.timeIntervalSinceReferenceDate - diagnosticsAppearedAt) * 1_000),
                cache.messages.count,
                cache.tools.count,
                cache.approvals.count
            )
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            cancelPendingResend()
        }
        .onChange(of: viewModel.detailDraftText) { _ in cancelPendingResend() }
        .onChange(of: attachments.map(\.id)) { _ in cancelPendingResend() }
        .onDisappear {
            cancelPendingResend()
            viewModel.setReadVisibility(sessionID: session.sessionId, visible: false)
            localModelChanges = RemoteLocalModelChanges()
            modelChangeTipID = nil
            isMounted = false
            contentPresentationToken = UUID()
            contentPresentationSessionId = nil
            isContentPresentationReady = false
            isTranscriptRevealed = false
            headerCompletionHighlighted = false
            RemoteListDiagnostics.record("detail_view disappeared")
            os_log("Remote conversation detail disappeared", log: AppLog.renderer, type: .info)
        }
    }

    private var isReadContentVisible: Bool {
        isActive && isContentPresentationReady && isTranscriptRevealed && !isArtifactListPresented
            && artifactPresentation == nil && !isRenamePresented && !isDeleteConfirmationPresented
            && permissionTarget == nil && !isModelPickerPresented && previewExport == nil && conversationShare == nil
            && previewImage == nil && activeAttachmentPicker == nil && !isSessionMenuPresented
            && !isAttachmentMenuPresented && attachmentErrorMessage == nil
    }

    private func prepareContentPresentation() {
        let token = UUID()
        contentPresentationToken = token
        contentPresentationSessionId = session.sessionId
        headerCompletionHighlighted = false
        isTranscriptRevealed = isOptimisticCreate
        // Drawer switches install behind the closing drawer without a trailing push
        // transition, so mount immediately to settle WebViews while the drawer closes.
        // Pushed transitions keep a brief shell guard before mounting UIKit's List.
        isContentPresentationReady = isOptimisticCreate || showsDrawerButton
        guard !isContentPresentationReady else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + RemoteSessionPresentation.transitionDuration) {
            guard contentPresentationToken == token else { return }
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                isContentPresentationReady = true
            }
        }
    }

    private var activityProgressSignature: String {
        let cache = matchingDetail
        let state = viewModel.detailSynchronizationState
        let waitReason = state.isWaitingForRead ? String(describing: state) : ""
        return [currentSession.sessionId, waitReason, cache?.lastAppliedSeq ?? "",
                currentSession.controlVersion, currentSession.run?.runId ?? "",
                currentSession.run?.status ?? "", currentSession.run?.statusVersion ?? "",
                matchingOptimisticCreate?.commandId ?? "",
                matchingOptimisticContinuation?.commandId ?? "",
                viewModel.inputPreparationStatus ?? ""].joined(separator: ":")
    }
    private var awaitsActivityUpdate: Bool {
        let messages = matchingDetail?.messages ?? []
        let session = currentSession
        let continuation = matchingOptimisticContinuation
        let hasPendingCommand = viewModel.pendingCommands.values.contains {
            $0.request.sessionId == session.sessionId && $0.request.type == .sendMessage && !$0.status.isTerminal
                && !RemoteActivityPresentation.hasTerminalRun(commandId: $0.commandId, runId: $0.runId,
                    run: session.run, messages: messages)
        }
        let hasContinuation = continuation.map {
            !RemoteActivityPresentation.hasTerminalRun(commandId: $0.commandId, runId: $0.runId,
                run: session.run, messages: messages)
        } ?? false
        let hasCreate = matchingOptimisticCreate.map {
            !RemoteActivityPresentation.hasTerminalRun(commandId: $0.commandId,
                runId: $0.commandId.flatMap { viewModel.pendingCommands[$0]?.runId },
                run: session.run, messages: messages)
        } ?? false
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: messages)
        return RemoteActivityPresentation.awaitsUpdate(
            hasPendingInput: hasCreate || hasContinuation || hasPendingCommand,
            runStatus: session.run?.status,
            hasStreaming: messages.contains(where: {
                guard case .message(let message) = $0 else { return false }
                return RemoteActivityPresentation.showsStreamingIndicator(for: message, run: session.run, latestUser: latestUser, continuation: continuation)
            }))
    }
    private var projectionWaitingMessage: String? {
        viewModel.detailSynchronizationState.waitingMessage(
            noProgressSeconds: max(0, activityNow - activityProgressAt),
            networkAvailable: viewModel.isNetworkAvailable,
            desktopOffline: viewModel.presentationConnectionStatus(for: currentSession.deviceId) == "offline"
        )
    }
    private var activityInterruptionMessage: String? {
        // After the grace period, also cover empty history with no run or pending
        // command. Brief initial imports keep the normal loading presentation.
        if viewModel.isNetworkAvailable,
           let message = projectionWaitingMessage {
            return message
        }
        guard awaitsActivityUpdate else { return nil }
        let status = viewModel.presentationConnectionStatus(for: currentSession.deviceId)
        return RemoteActivityPresentation.interruptionMessage(
            networkAvailable: viewModel.isNetworkAvailable,
            syncInterrupted: viewModel.detailSynchronizationState == .interrupted
                || ["stale", "error"].contains(currentSession.syncStatus),
            runStatus: currentSession.run?.status,
            noProgressSeconds: max(0, activityNow - activityProgressAt),
            isCreatingSession: isOptimisticCreate && currentSession.sessionId.hasPrefix("pending:") && matchingOptimisticCreate?.commandId == nil,
            desktopOffline: status == "offline")
    }
    private var activityPaused: Bool {
        activityInterruptionMessage != nil || viewModel.detailSynchronizationState.pausesLiveActivity
    }
    private var allowsLiveActivity: Bool {
        !activityPaused && currentSession.run?.status != "reconciling"
    }

    private var pendingQuestion: RemoteQuestion? {
        guard let detail = matchingDetail else { return nil }
        return detail.questions.first { $0.isPendingForDisplay(currentRun: detail.session.run) }
    }

    private func syncPendingQuestionPresentation(_ question: RemoteQuestion?) {
        let changed = questionFlowState.questionId != question?.questionId
        questionFlowState.sync(with: question)
        guard changed else { return }
        isQuestionCardCollapsed = false
        isQuestionInputFocused = false
        if question != nil {
            isAttachmentMenuPresented = false
            isModelPickerPresented = false
            isSessionMenuPresented = false
            previewImage = nil
            artifactPresentation = nil
            isArtifactListPresented = false
        }
    }

    private func questionCardTitle(for question: RemoteQuestion) -> String {
        let trimmed = question.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty
            || trimmed.caseInsensitiveCompare("AskUserQuestion") == .orderedSame
            || trimmed.caseInsensitiveCompare("ask_user_question") == .orderedSame {
            return L10n.text("conversation.question.title")
        }
        return trimmed
    }

    @ViewBuilder private func collapsedQuestionBar(
        for question: RemoteQuestion,
        onExpand: (() -> Void)? = nil
    ) -> some View {
        let media = RemoteMediaConfirmationPresentation(question: question)
        Button {
            if let onExpand {
                onExpand()
            } else {
                LobsterHaptics.play(.selectionChanged)
                withAnimation(reduceMotion ? nil : LobsterTheme.Motion.smooth) { isQuestionCardCollapsed = false }
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: media.map { $0.kind == .image ? "photo" : "film" } ?? "questionmark.bubble")
                    .lobsterFont(size: 16, weight: .medium)
                    .foregroundColor(media != nil ? LobsterTheme.Colors.switchOn : LobsterTheme.Colors.secondaryText)
                Text(media?.title ?? questionCardTitle(for: question))
                    .lobsterFont(.cardTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                if question.questions.count > 1 {
                    Text("\(questionFlowState.clampedIndex(in: question) + 1) / \(question.questions.count)")
                        .lobsterFont(.caption)
                        .monospacedDigit()
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                Spacer(minLength: 8)
                Text(media != nil ? L10n.text("conversation.mediaConfirm.expand") : L10n.source("展开回答"))
                    .lobsterFont(.badge)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(LobsterTheme.Colors.modalSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.75)
            )
            .shadow(color: LobsterTheme.Colors.questionCardShadow, radius: 14, y: 4)
            .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 2, y: 1)
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityIdentifier("conversation.question.expand")
    }

    @ViewBuilder private func makeRemoteQuestionCard(for question: RemoteQuestion, availableHeight: CGFloat? = nil) -> some View {
        // Re-evaluate once at the server deadline even if no new snapshot arrives.
        let deadline = viewModel.localDeadline(for: question) ?? .distantPast
        RemoteQuestionDeadline(deadline: deadline) { now in
            let state = viewModel.responseState(for: question, at: now)
            questionCardContent(for: question, availableHeight: availableHeight, state: state)
        }
    }

    @ViewBuilder private func questionCardContent(
        for question: RemoteQuestion, availableHeight: CGFloat?, state: RemoteQuestionResponseState
    ) -> some View {
        let stop: (() -> Void)? = state == .expired && viewModel.canStopRun(for: question)
            ? { viewModel.stopRun(for: question) } : nil
        let displayState: RemoteQuestionResponseState = viewModel.isStoppingCurrentRun ? .stopping : state
        if let media = RemoteMediaConfirmationPresentation(question: question) {
            RemoteMediaConfirmationCard(
                isModal: true,
                availableHeight: availableHeight,
                question: question,
                presentation: media,
                responseState: displayState,
                stopRun: stop,
                onCollapse: {
                    isQuestionInputFocused = false
                    dismissConversationKeyboard()
                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.smooth) {
                        isQuestionCardCollapsed = true
                    }
                },
                submit: { action, answers in
                    isQuestionInputFocused = false
                    dismissConversationKeyboard()
                    os_log(
                        "Remote media confirmation action selected; action=%{public}@",
                        log: AppLog.renderer, type: .info, action.rawValue
                    )
                    viewModel.respond(to: question, action: action, answers: answers)
                }
            )
        } else {
            RemoteQuestionCard(
                isModal: true,
                availableHeight: availableHeight,
                title: questionCardTitle(for: question),
                question: question,
                responseState: displayState,
                stopRun: stop,
                flowState: $questionFlowState,
                isInputFocused: $isQuestionInputFocused,
                onCollapse: {
                    isQuestionInputFocused = false
                    dismissConversationKeyboard()
                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.smooth) {
                        isQuestionCardCollapsed = true
                    }
                },
                submit: { action, answers in
                    isQuestionInputFocused = false
                    dismissConversationKeyboard()
                    os_log(
                        "Remote question action selected; action=%{public}@",
                        log: AppLog.renderer, type: .info, action.rawValue
                    )
                    viewModel.respond(to: question, action: action, answers: answers)
                }
            )
        }
    }

    private var pendingApprovals: [RemoteApproval] {
        guard let detail = matchingDetail else { return [] }
        return detail.approvals.filter { $0.isPendingForDisplay(currentRun: detail.session.run) }
    }

    private var pendingApprovalIDs: [String] {
        pendingApprovals.map(\.approvalId)
    }

    private var clampedApprovalIndex: Int {
        let approvals = pendingApprovals
        guard !approvals.isEmpty else { return 0 }
        return min(max(0, approvalDeckIndex), approvals.count - 1)
    }

    private var activePendingApproval: RemoteApproval? {
        let approvals = pendingApprovals
        guard !approvals.isEmpty else { return nil }
        return approvals[clampedApprovalIndex]
    }

    private func approvalPresentation(for approval: RemoteApproval) -> RemoteApprovalPresentation {
        RemoteApprovalPresentation.build(
            approval: approval,
            messages: matchingDetail?.messages ?? [],
            tools: matchingDetail?.tools ?? []
        )
    }

    private func syncPendingApprovalPresentation(_ approvals: [RemoteApproval]) {
        guard !approvals.isEmpty else {
            activeApprovalID = nil
            approvalDeckIndex = 0
            isApprovalCardCollapsed = false
            prefersApprovalOverQuestion = false
            return
        }
        if let currentID = activeApprovalID,
           let matchedIndex = approvals.firstIndex(where: { $0.approvalId == currentID }) {
            approvalDeckIndex = matchedIndex
            return
        }
        approvalDeckIndex = 0
        activeApprovalID = approvals[0].approvalId
        isApprovalCardCollapsed = false
        isAttachmentMenuPresented = false
        isModelPickerPresented = false
        isSessionMenuPresented = false
        previewImage = nil
        artifactPresentation = nil
        isArtifactListPresented = false
    }

    @ViewBuilder private func collapsedApprovalBar(
        for approval: RemoteApproval,
        presentation: RemoteApprovalPresentation,
        index: Int,
        total: Int,
        onExpand: @escaping () -> Void
    ) -> some View {
        let iconName: String = presentation.dangerLevel == .safe
            ? "checkmark.shield"
            : "exclamationmark.triangle.fill"
        let iconColor: Color = {
            switch presentation.dangerLevel {
            case .destructive: return LobsterTheme.Colors.approvalDestructiveAccent
            case .caution: return LobsterTheme.Colors.approvalCautionAccent
            case .safe: return LobsterTheme.Colors.secondaryText
            }
        }()
        let iconBadgeSurface: Color? = {
            switch presentation.dangerLevel {
            case .destructive: return LobsterTheme.Colors.approvalDestructiveIconSurface
            case .caution: return LobsterTheme.Colors.approvalCautionIconSurface
            case .safe: return nil
            }
        }()

        Button(action: onExpand) {
            HStack(spacing: 10) {
                if let badgeSurface = iconBadgeSurface {
                    ZStack {
                        Circle()
                            .fill(badgeSurface)
                        Image(systemName: iconName)
                            .lobsterFont(size: 12.5, weight: .semibold)
                            .foregroundColor(iconColor)
                    }
                    .frame(width: 24, height: 24)
                } else {
                    Image(systemName: iconName)
                        .lobsterFont(size: 16, weight: .medium)
                        .foregroundColor(iconColor)
                }
                Text(presentation.title)
                    .lobsterFont(.cardTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                if total > 1 {
                    Text("\(index + 1) / \(total)")
                        .lobsterFont(.caption)
                        .monospacedDigit()
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
                Spacer(minLength: 8)
                Text(L10n.text("conversation.approval.expand"))
                    .lobsterFont(.badge)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .background(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(LobsterTheme.Colors.modalSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.75)
            )
            .shadow(color: LobsterTheme.Colors.questionCardShadow, radius: 14, y: 4)
            .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 2, y: 1)
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityIdentifier("conversation.approval.expand")
    }

    private func makeRemoteApprovalCard(
        for approval: RemoteApproval,
        presentation: RemoteApprovalPresentation,
        index: Int,
        total: Int,
        availableHeight: CGFloat? = nil
    ) -> some View {
        RemoteApprovalCard(
            isModal: true,
            availableHeight: availableHeight,
            approval: approval,
            presentation: presentation,
            currentIndex: index,
            totalCount: total,
            hasMoreApprovals: matchingDetail?.approvalsNextCursor != nil,
            canRespond: viewModel.canRespond(to: approval),
            statusText: viewModel.approvalStatusText(for: approval),
            onStep: { target in
                let approvals = pendingApprovals
                guard !approvals.isEmpty else { return }
                let clamped = min(max(0, target), approvals.count - 1)
                approvalDeckIndex = clamped
                activeApprovalID = approvals[clamped].approvalId
            },
            onLoadMore: viewModel.loadRemainingApprovals,
            onCollapse: {
                dismissConversationKeyboard()
                withAnimation(reduceMotion ? nil : LobsterTheme.Motion.smooth) {
                    isApprovalCardCollapsed = true
                }
            },
            onRespond: { decision in
                dismissConversationKeyboard()
                os_log(
                    "Remote approval action selected; decision=%{public}@",
                    log: AppLog.renderer, type: .info, decision.rawValue
                )
                viewModel.respond(to: approval, decision: decision)
            }
        )
    }

    @ViewBuilder private var inlineInteractionDock: some View {
        let question = pendingQuestion
        let approvals = pendingApprovals
        let approval = activePendingApproval
        let showApprovalPrimary = approval != nil && (question == nil || prefersApprovalOverQuestion)
        let dockAnimation = reduceMotion ? nil : LobsterTheme.Motion.smooth

        if showApprovalPrimary, let approval {
            let presentation = approvalPresentation(for: approval)
            VStack(spacing: 8) {
                if let question {
                    collapsedQuestionBar(for: question) {
                        LobsterHaptics.play(.selectionChanged)
                        withAnimation(dockAnimation) {
                            prefersApprovalOverQuestion = false
                            isQuestionCardCollapsed = false
                        }
                    }
                }
                if isApprovalCardCollapsed {
                    collapsedApprovalBar(
                        for: approval,
                        presentation: presentation,
                        index: clampedApprovalIndex,
                        total: approvals.count
                    ) {
                        LobsterHaptics.play(.selectionChanged)
                        withAnimation(dockAnimation) {
                            isApprovalCardCollapsed = false
                        }
                    }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                } else {
                    makeRemoteApprovalCard(
                        for: approval,
                        presentation: presentation,
                        index: clampedApprovalIndex,
                        total: approvals.count
                    )
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .frame(maxWidth: 560)
            .padding(.horizontal, 14)
            .padding(.top, 4)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity)
            .animation(dockAnimation, value: isApprovalCardCollapsed)
        } else if let question {
            VStack(spacing: 8) {
                if let approval {
                    let presentation = approvalPresentation(for: approval)
                    collapsedApprovalBar(
                        for: approval,
                        presentation: presentation,
                        index: clampedApprovalIndex,
                        total: approvals.count
                    ) {
                        LobsterHaptics.play(.selectionChanged)
                        isQuestionInputFocused = false
                        withAnimation(dockAnimation) {
                            prefersApprovalOverQuestion = true
                            isApprovalCardCollapsed = false
                        }
                    }
                }
                if isQuestionCardCollapsed {
                    collapsedQuestionBar(for: question)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                } else {
                    makeRemoteQuestionCard(for: question)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .frame(maxWidth: 560)
            .padding(.horizontal, 14)
            .padding(.top, 4)
            .padding(.bottom, isQuestionInputFocused ? 8 : 4)
            .frame(maxWidth: .infinity)
            .animation(dockAnimation, value: isQuestionCardCollapsed)
        }
    }

    @ViewBuilder private var blockingInteractionOverlay: some View {
        let question = pendingQuestion
        let approvals = pendingApprovals
        let approval = activePendingApproval
        let showApprovalPrimary = approval != nil && (question == nil || prefersApprovalOverQuestion)
        let dockAnimation = reduceMotion ? nil : LobsterTheme.Motion.smooth

        if duo, showApprovalPrimary, let approval {
            let presentation = approvalPresentation(for: approval)
            GeometryReader { viewport in
                VStack(spacing: 8) {
                    Spacer(minLength: 0)
                    if let question {
                        collapsedQuestionBar(for: question) {
                            LobsterHaptics.play(.selectionChanged)
                            withAnimation(dockAnimation) {
                                prefersApprovalOverQuestion = false
                                isQuestionCardCollapsed = false
                            }
                        }
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 16)
                    }
                    if isApprovalCardCollapsed {
                        collapsedApprovalBar(
                            for: approval,
                            presentation: presentation,
                            index: clampedApprovalIndex,
                            total: approvals.count
                        ) {
                            LobsterHaptics.play(.selectionChanged)
                            withAnimation(dockAnimation) {
                                isApprovalCardCollapsed = false
                            }
                        }
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 16)
                        .padding(.bottom, 16)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else {
                        makeRemoteApprovalCard(
                            for: approval,
                            presentation: presentation,
                            index: clampedApprovalIndex,
                            total: approvals.count,
                            availableHeight: LobsterDuoLayout.focusedRegion(in: viewport, enabled: true).height
                        )
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 14)
                        .lobsterDuoFocusedPanel(maxWidth: 592)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .animation(dockAnimation, value: isApprovalCardCollapsed)
                .zIndex(100)
            }
        } else if duo, let question {
            GeometryReader { viewport in
                VStack(spacing: 8) {
                    Spacer(minLength: 0)
                    if let approval {
                        let presentation = approvalPresentation(for: approval)
                        collapsedApprovalBar(
                            for: approval,
                            presentation: presentation,
                            index: clampedApprovalIndex,
                            total: approvals.count
                        ) {
                            LobsterHaptics.play(.selectionChanged)
                            isQuestionInputFocused = false
                            withAnimation(dockAnimation) {
                                prefersApprovalOverQuestion = true
                                isApprovalCardCollapsed = false
                            }
                        }
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 16)
                    }
                    if isQuestionCardCollapsed {
                        collapsedQuestionBar(for: question)
                            .frame(maxWidth: 560)
                            .padding(.horizontal, 16)
                            .padding(.bottom, 16)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                    } else {
                        makeRemoteQuestionCard(
                            for: question,
                            availableHeight: LobsterDuoLayout.focusedRegion(in: viewport, enabled: true).height
                        )
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 14)
                        .lobsterDuoFocusedPanel(maxWidth: 592)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .animation(dockAnimation, value: isQuestionCardCollapsed)
                .zIndex(100)
            }
        }
    }

    @ViewBuilder private var commandToastView: some View {
        if let message = commandToast {
            Text(message)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.toastText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 20)
                .padding(.vertical, 14)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(LobsterTheme.Colors.toastSurface)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.toastBorder, lineWidth: 0.5)
                )
                .shadow(color: LobsterTheme.Colors.toastShadow, radius: 16, y: 6)
                .padding(.horizontal, 40)
                .transition(.opacity.combined(with: .scale(scale: 0.95)))
                .allowsHitTesting(false)
        }
    }

    @ViewBuilder private var imagePreviewOverlay: some View {
        if let image = previewImage {
            ZStack(alignment: .topTrailing) {
                Color.black.edgesIgnoringSafeArea(.all)
                RemoteZoomableImageView(image: image)
                    .edgesIgnoringSafeArea(.all)

                Button(action: { previewImage = nil }) {
                    LobsterIcon(.close, size: 16)
                        .foregroundColor(.white)
                        .frame(width: 44, height: 44)
                        .background(Color.black.opacity(0.55))
                        .clipShape(Circle())
                }
                .buttonStyle(PlainButtonStyle())
                .padding(.top, 12)
                .padding(.trailing, 14)
                .accessibility(label: Text(L10n.source("关闭图片预览")))
            }
            .transition(.opacity)
            .zIndex(20)
        }
    }

    @ViewBuilder private var artifactListOverlay: some View {
        if isArtifactListPresented {
            ConversationArtifactListSheet(
                items: viewModel.artifacts.filter { $0.sessionId == currentSession.sessionId }.map(artifactListItem),
                loading: viewModel.isLoadingArtifacts, loadingDetail: viewModel.isLoadingDetail,
                hasMore: viewModel.canLoadMoreArtifacts, loadMore: viewModel.loadMoreArtifacts,
                close: dismissArtifactList, isPresented: { isArtifactListPresented && viewModel.detail?.session.sessionId == session.sessionId },
                openPreview: { item in
                    withAnimation(.easeInOut(duration: 0.25)) { artifactPresentation = item }
                }
            )
        }
    }

    private func artifactListItem(_ artifact: RemoteArtifact) -> ConversationArtifactListItem {
        ConversationArtifactListItem(id: artifact.artifactId, name: artifact.latest?.fileName ?? artifact.name,
                                    size: artifact.latest?.validatedSize, ready: artifact.availability == "ready",
                                    canOpen: artifact.availability == "ready" && artifact.latest != nil, isPreviewOnly: artifact.latest?.isPreviewOnly == true) { preview, completion in
            viewModel.openArtifact(artifact, purpose: preview ? .preview : .export) { result in
                completion(result.map(ConversationArtifactPreviewItem.init(file:)))
            }
        }
    }

    private func dismissArtifactList() {
        withAnimation(.easeOut(duration: 0.22)) {
            isArtifactListPresented = false
        }
    }

    @ViewBuilder private func galleryControls(_ item: ConversationArtifactPreviewItem) -> some View {
        if item.descriptor.previewMode == .image, let key = item.galleryKey,
           let cache = matchingDetail, cache.session.sessionId == currentSession.sessionId {
            let images = RemoteConversationImage.pages(cache.messages,
                allowsAttachments: viewModel.supportsInputAttachmentDownload(for: cache.session),
                allowsArtifacts: viewModel.supportsArtifactDownload(for: cache.session))
            if images.count > 1, let index = images.firstIndex(where: { $0.id == key }) {
                HStack(spacing: 10) {
                    Button {
                        if index > 0 { openGalleryImage(images[index - 1], replacing: item) }
                    } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                    .disabled(index == 0)
                    if galleryLoading == item.id { ProgressView() }
                    else { Text(verbatim: "\(index + 1) / \(images.count)").monospacedDigit() }
                    Button {
                        if index + 1 < images.count { openGalleryImage(images[index + 1], replacing: item) }
                    } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                    .disabled(index == images.count - 1)
                }
                .disabled(galleryLoading == item.id)
                .background(.regularMaterial, in: Capsule())
                .padding(.bottom, 14)
            }
        }
    }

    private func stepGallery(_ step: Int, from item: ConversationArtifactPreviewItem) {
        guard let key = item.galleryKey, let cache = matchingDetail else { return }
        let pages = RemoteConversationImage.pages(cache.messages,
            allowsAttachments: viewModel.supportsInputAttachmentDownload(for: cache.session),
            allowsArtifacts: viewModel.supportsArtifactDownload(for: cache.session))
        guard let index = pages.firstIndex(where: { $0.id == key }),
              pages.indices.contains(index + step) else { return }
        openGalleryImage(pages[index + step], replacing: item)
    }

    private func openGalleryImage(_ page: RemoteConversationImage, replacing item: ConversationArtifactPreviewItem) {
        guard isActive, galleryLoading != item.id, artifactPresentation?.id == item.id else { return }
        let sessionId = currentSession.sessionId
        galleryLoading = item.id
        let complete: (Result<ConversationArtifactPreviewItem, Error>) -> Void = { result in
            guard galleryLoading == item.id, artifactPresentation?.id == item.id else { return }
            galleryLoading = nil
            guard let current = viewModel.detail, current.session.sessionId == sessionId,
                  RemoteConversationImage.pages(current.messages,
                    allowsAttachments: viewModel.supportsInputAttachmentDownload(for: current.session),
                    allowsArtifacts: viewModel.supportsArtifactDownload(for: current.session)).contains(page)
            else { return }
            switch result {
            case .success(var next):
                guard next.descriptor.previewMode == .image else { return }
                next.galleryKey = page.id
                artifactPresentation = next
            case .failure(let error): showCommandToast(error.localizedDescription)
            }
        }
        if page.block.type == "attachment" {
            viewModel.openInputAttachment(page.block, sessionId: sessionId, messageId: page.messageId) { result in
                complete(result.map { .init(url: $0, name: page.block.name ?? $0.lastPathComponent,
                                            mimeType: page.block.mimeType, sizeBytes: page.block.sizeBytes.flatMap(Int64.init)) })
            }
        } else {
            viewModel.openArtifact(page.block, sessionId: sessionId, purpose: .preview) { result in
                complete(result.map(ConversationArtifactPreviewItem.init(file:)))
            }
        }
    }

    private var filePreviewOverlay: some View {
        ZStack { filePreviewContent }
            .onChange(of: viewModel.recheckingFileAccess) { checking in
                guard checking else { return }
                galleryLoading = nil
                artifactPresentation = nil
                previewImage = nil
                previewExport = nil
                isArtifactListPresented = false
            }
    }

    @ViewBuilder private var filePreviewContent: some View {
        if let item = artifactPresentation {
            ConversationArtifactPreviewPush(item: item, isInteractive: isActive) {
                guard artifactPresentation?.id == item.id else { return }
                artifactPresentation = nil
            }
            .id(item.id)
            .environment(\.conversationGalleryStep, { stepGallery($0, from: item) })
            .overlay(alignment: .bottom) { galleryControls(item) }
            .transition(.asymmetric(insertion: reduceMotion ? .identity : .move(edge: .trailing), removal: .identity))
            .zIndex(80)
        }
    }

    private var attachmentMenuOverlay: some View {
        AttachmentMenuOverlay(
            isPresented: isAttachmentMenuPresented,
            selection: openAttachmentPicker,
            dismiss: dismissAttachmentMenu,
            bottomInset: 22
        )
    }

    private func showCommandToast(_ message: String) {
        let token = UUID()
        commandToastToken = token
        withAnimation(.easeInOut(duration: 0.2)) { commandToast = message }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
            guard commandToastToken == token else { return }
            withAnimation(.easeInOut(duration: 0.2)) { commandToast = nil }
        }
    }


    private var headerAgentIdentity: (name: String, isMain: Bool) {
        let catalog = viewModel.agentCatalogs[currentSession.deviceId]
        let defaultID = catalog?.defaultAgentId ?? "main"
        let agentID = currentSession.agent?.agentId ?? defaultID
        let catalogItem = catalog?.items.first { $0.agentId == agentID }
        let kind = catalogItem?.kind ?? currentSession.agent?.kind
        let name = RemoteAgentPresentation.displayName(
            agentId: agentID,
            name: catalogItem?.name ?? currentSession.agent?.name,
            kind: kind
        )
        let isMain = RemoteAgentPresentation.isMainAgent(agentId: agentID, kind: kind)
            || agentID == defaultID
        return (name: name, isMain: isMain)
    }

    private var header: some View {
        let activity = headerAgentActivity
        let device = viewModel.devices.first { $0.deviceId == currentSession.deviceId }
        let deviceName = (device?.displayName ?? currentSession.deviceName)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let titleText = currentSession.displayTitle
        let agent = headerAgentIdentity
        let idleFallback = deviceName.isEmpty ? agent.name : deviceName
        let headerStatus = activity.phase.headerStatus(completedHighlight: headerCompletionHighlighted)
        let subtitleText = activity.headerSubtitle(
            completedHighlight: headerCompletionHighlighted,
            idleFallback: idleFallback
        )

        return HStack(alignment: .center, spacing: 8) {
            if showsDrawerButton {
                AppDrawerButton(action: leadingAction)
            } else {
                LobsterNavigationBackButton(action: leadingAction)
            }

            Spacer(minLength: 4)

            ConversationHeaderPill(
                title: titleText,
                isForked: currentSession.isForked,
                subtitle: subtitleText,
                status: headerStatus,
                isVisible: isActive
            ) {
                RemoteAgentActivityAvatar(
                    icon: headerAgentIcon,
                    isMainAgent: agent.isMain,
                    snapshot: activity,
                    isVisible: isActive,
                    onCompletionHighlightChange: { headerCompletionHighlighted = $0 }
                )
                .id(currentSession.sessionId)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            .accessibilityLabel(Text(currentSession.isForked ? L10n.source("分叉") + "，" + titleText : titleText))
            .accessibilityValue(Text(activity.detailLabel ?? activity.phase.label))
            .accessibilityIdentifier("conversation.currentAgent")

            Spacer(minLength: 4)

            ConversationMenuButton(disabled: viewModel.deletionPrompt(for: session.sessionId) != nil
                && viewModel.reviewableDeletion(for: session.sessionId) == nil, action: presentSessionMenu)
        }
        .padding(.horizontal, LobsterTheme.Spacing.large)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private var conversationTitleSurface: some View {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(LobsterTheme.Colors.navigationControlSurface)
            .shadow(color: LobsterTheme.Colors.navigationControlShadow, radius: 2.5, y: 2)
    }

    private var optimisticCreateDeliveryLabel: String? {
        guard let create = matchingOptimisticCreate else { return nil }
        let command = create.commandId.flatMap { viewModel.pendingCommands[$0] }
        return RemoteActivityPresentation.createDeliveryLabel(
            commandId: create.commandId, status: command?.status, runId: command?.runId,
            run: currentSession.run, messages: matchingDetail?.messages ?? []
        )
    }

    private var headerAgentActivity: RemoteAgentActivitySnapshot {
        let run = currentSession.run
        let items = matchingDetail?.messages ?? []
        let continuation = matchingOptimisticContinuation
        let create = matchingOptimisticCreate
        var pendingProjection = false
        if let continuation {
            // Match the body when a new run arrives before its send receipt.
            pendingProjection = continuation.awaitsRunProjection(run, messages: items)
        }
        if let create {
            pendingProjection = pendingProjection || RemoteActivityPresentation.createAwaitsRunProjection(
                commandId: create.commandId,
                runId: create.commandId.flatMap { viewModel.pendingCommands[$0]?.runId },
                run: run,
                messages: items
            )
        }
        pendingProjection = pendingProjection || viewModel.pendingCommands.values.contains { command in
            guard command.request.sessionId == currentSession.sessionId,
                  command.request.type == .sendMessage, !command.status.isTerminal else { return false }
            if command.commandId == continuation?.commandId {
                return continuation?.awaitsRunProjection(run, messages: items) == true
            }
            return RemoteActivityPresentation.inputAwaitsRunProjection(commandId: command.commandId,
                runId: command.runId, run: run, messages: items)
        }
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: items)
        let replies = items.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item, message.role == "assistant",
                  !RemoteActivityPresentation.isSuperseded(message, latestUser: latestUser),
                  continuation?.isPreviousResponse(message) != true,
                  message.runId == nil || message.runId == run?.runId else { return nil }
            return message
        }.sorted {
            RemoteDecimalString.compare($0.effectiveDisplayOrdinal, $1.effectiveDisplayOrdinal) == .orderedAscending
        }
        let blocks = replies.flatMap(\.blocks)
        let toolIDs = Set(blocks.compactMap(\.toolCallId))
        let tools = (matchingDetail?.tools ?? []).filter {
            // A stale tool from an earlier turn must never restart the header animation.
            (run != nil && $0.runId == run?.runId) || ($0.runId == nil && toolIDs.contains($0.toolCallId))
        }
        let interrupted = !viewModel.isNetworkAvailable
            || viewModel.presentationConnectionStatus(for: currentSession.deviceId) == "offline"
            || !allowsLiveActivity
            || viewModel.detailSynchronizationState == .interrupted
        let isStopping = viewModel.isStoppingCurrentRun
            && ["starting", "queued", "running"].contains(run?.status ?? "")
        let resolvedStatus = isStopping ? "cancelling" : run?.status ?? (currentSession.localStatus == "error" ? "failed" : nil)
        let phase = RemoteAgentActivityPhase.resolve(
            status: resolvedStatus,
            pendingProjection: pendingProjection, interrupted: interrupted,
            latestBlock: blocks.last(where: { ["thinking", "text", "tool_input", "tool_output"].contains($0.type) })?.type,
            toolStatuses: tools.map(\.status),
            streaming: replies.contains {
                RemoteActivityPresentation.showsStreamingIndicator(for: $0, run: run,
                    latestUser: latestUser, continuation: continuation)
            })
        let detailLabel: String? = {
            if !interrupted, let label = optimisticCreateDeliveryLabel { return label }
            switch phase {
            case .executing:
                return RemoteActivityPresentation.activeToolHeaderLabel(blocks: blocks, tools: tools)
            case .waiting:
                return RemoteActivityPresentation.waitingHeaderLabel(runStatus: resolvedStatus, tools: tools)
            default:
                return nil
            }
        }()
        return RemoteAgentActivitySnapshot(
            runID: pendingProjection ? nil : run?.runId,
            phase: phase,
            detailLabel: detailLabel
        )
    }

    private var headerAgentIcon: String? {
        let catalog = viewModel.agentCatalogs[currentSession.deviceId]
        let agentID = currentSession.agent?.agentId ?? catalog?.defaultAgentId ?? "main"
        let item = catalog?.items.first { $0.agentId == agentID }
        let summaries = [currentSession.agent].compactMap { $0 }
        return RemoteAgentSummary.displayIcon(agentId: agentID, catalog: item, summaries: summaries)
    }

    private func presentSessionMenu() {
        dismissConversationKeyboard()
        if !isOptimisticCreate {
            viewModel.recordDeletionAccess(for: currentSession)
        }
        withAnimation(.easeOut(duration: 0.16)) { isSessionMenuPresented = true }
    }

    @ViewBuilder private var sessionManagementOverlay: some View {
        if isRenamePresented {
            RemoteRenameSessionDialog(
                title: $renameDraft,
                cancel: { isRenamePresented = false },
                confirm: {
                    guard !renameDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
                    isRenamePresented = false
                    viewModel.reportRenameUnavailable()
                }
            )
            .transition(.opacity)
            .zIndex(32)
        } else if isDeleteConfirmationPresented {
            RemoteDeleteSessionDialog(
                isRunning: RemoteSessionDeletionAccess.isRunActive(currentSession.run),
                isSubmitting: viewModel.isDeletingSession,
                cancel: { isDeleteConfirmationPresented = false },
                confirm: {
                    isDeleteConfirmationPresented = false
                    viewModel.requestDeletion(of: currentSession)
                }
            )
            .transition(.opacity)
            .zIndex(32)
        } else if isSessionMenuPresented {
            ConversationActionMenu(
                showArtifacts: {
                    isSessionMenuPresented = false
                    withAnimation(.easeOut(duration: 0.22)) {
                        AppAnalytics.record(.navigation, [.page: "artifacts", .entry: "conversation"])
                        isArtifactListPresented = true
                    }
                },
                canShowArtifacts: !isOptimisticCreate,
                canDelete: !isOptimisticCreate && (viewModel.deletionAccess(for: currentSession) == .available
                    || viewModel.reviewableDeletion(for: currentSession.sessionId) != nil),
                dismiss: { isSessionMenuPresented = false },
                delete: {
                    isSessionMenuPresented = false
                    if let operation = viewModel.reviewableDeletion(for: currentSession.sessionId) {
                        viewModel.reviewDeletion(operation)
                    } else {
                        isDeleteConfirmationPresented = true
                    }
                }
            )
        }
    }

    @ViewBuilder private var content: some View {
        if !isContentPresentationReady {
            detailLoadingView
        } else if !viewModel.isNetworkAvailable && (matchingDetail == nil ||
            (matchingDetail?.messages.isEmpty == true && matchingDetail?.tools.isEmpty == true &&
             matchingDetail?.approvals.isEmpty == true && matchingDetail?.questions.isEmpty == true)) {
            RemoteOfflineStateView(title: L10n.source("暂时无法加载消息"),
                                   message: L10n.source("网络不可用，联网后将自动加载。"))
        } else if let cache = matchingDetail {
            conversationList(cache)
                .id(cache.session.sessionId)
                .onAppear { reconcileOptimisticContinuation(in: cache) }
                .onChange(of: conversationScrollToken(cache)) { _ in reconcileOptimisticContinuation(in: cache) }
                .onChange(of: viewModel.replyContentStates) { _ in transcriptLayoutRevision &+= 1 }
        } else if showsDetailLoadingCurtain {
            detailLoadingView
        } else if let unavailableReason = desktopUnavailableReason {
            RemoteDesktopUnavailableStateView(
                reason: unavailableReason,
                deviceName: currentDevice?.displayName ?? currentSession.deviceName,
                lastSeenAt: currentDevice?.lastSeenAt,
                isChecking: viewModel.isRecheckingDetailDevice,
                recheck: unavailableReason == .retired
                    ? nil
                    : { viewModel.recheckUnavailableDetail(for: currentSession) }
            )
        } else {
            RemoteReadStateView(
                title: L10n.source("暂时无法加载消息"),
                message: viewModel.errorMessage ?? L10n.source("会话暂不可用"),
                retry: viewModel.retryDetail
            )
        }
    }

    private var showsDetailLoadingCurtain: Bool {
        (viewModel.isLoadingDetail || !isMounted)
            && viewModel.errorMessage == nil
            && !viewModel.isRecheckingDetailDevice
    }

    private var detailLoadingView: some View {
        ConversationLoadingCurtain(
            message: projectionWaitingMessage.map { L10n.source($0) }
                ?? (matchingDetail == nil ? L10n.source("正在加载对话…") : nil),
            spinnerGraceDelay: 0
        )
    }

    @ViewBuilder
    private func earlierHistoryNotice(_ cache: RemoteSessionCache) -> some View {
        let online = viewModel.presentationConnectionStatus(for: cache.session.deviceId)
        let current = viewModel.isNetworkAvailable && !viewModel.isShowingCachedData && !viewModel.isShowingPartialData
        let earlier = cache.messagesBeforeCursor?.isEmpty == false
        if let coverage = cache.session.historyCoverage,
           let label = coverage.readingLabel(hasEarlierPage: earlier, loading: viewModel.isLoadingHistory,
                                             offline: online == "offline", currentRead: current,
                                             appliedSeq: cache.lastAppliedSeq, loaded: cache.messages.count) {
            VStack(spacing: 6) {
                Text(label)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
                if let date = coverage.progressDate() {
                    Text(L10n.text("history.progress.lastUpdate", date.formatted(
                        .dateTime.month().day().hour().minute().locale(L10n.locale)
                    )))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
                if !earlier && current && online == "online" && coverage.state == .syncing && !viewModel.isLoadingHistory {
                    Button(L10n.text("history.progress.request"), action: viewModel.requestEarlierHistory)
                        .lobsterFont(.caption)
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("remote.history.prioritize")
                }
            }
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
            .remoteConversationRow(top: 0, bottom: 12)
        }
    }

    private func conversationList(_ cache: RemoteSessionCache) -> some View {
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: cache.messages)
        let supportsCredits = viewModel.supportsTaskCredits(on: cache.session.deviceId)
        let credits = supportsCredits ? RemoteTurnUsagePlacement.byAssistantID(cache.messages) : [:]
        let entries = conversationEntries(cache)
        let foldable = foldableResponses(entries)
        let lastTranscriptEntry = entries.last(where: { $0.firstOrdinal != nil })
        let statusNotice = conversationStatusNotice
        let stoppedMessage = viewModel.isStoppingCurrentRun ? nil : stoppedFooterMessage(statusNotice, entries: entries,
            lastTranscriptEntry: lastTranscriptEntry, latestUser: latestUser)
        let showsContinuationProgress = !activityPaused && shouldShowContinuationLoading(in: cache)
        let waitsForInitialReveal = !isOptimisticCreate && !entries.isEmpty
        return ConversationTranscript(
            snapshotToken: conversationScrollToken(cache), messageCount: cache.messages.count,
            entryCount: entries.count, firstEntryID: entries.first?.id,
            firstAnchor: entries.first(where: { !$0.messageIDs.isEmpty })?.messageIDs.first,
            rowForAnchor: { message in entries.first { $0.messageIDs.contains(message) }?.id },
            canLoadHistory: cache.messagesBeforeCursor?.isEmpty == false && viewModel.isNetworkAvailable
                && !viewModel.isShowingCachedData && !viewModel.isLoadingDetail && !viewModel.isResolvingShortHistory,
            isLoadingHistory: viewModel.isLoadingHistory, loadHistory: viewModel.loadEarlierMessages,
            layoutRevision: transcriptLayoutRevision,
            waitsForInitialReveal: waitsForInitialReveal,
            spinnerGraceDelay: viewModel.wasDetailRestoredFromCache ? 0.16 : 0,
            loadingMessage: projectionWaitingMessage.map { L10n.source($0) },
            onInitialReveal: { isTranscriptRevealed = true }
        ) {
            earlierHistoryNotice(cache)
            if let message = activityInterruptionMessage {
                RemoteConnectivityBanner(message: L10n.source(message),
                    isInformational: projectionWaitingMessage != nil && viewModel.detailSynchronizationState != .verifyingState)
                    .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
            }
            ForEach(entries) { entry in
                if let prompt = foldable[entry.id] {
                    RemoteResponseToggle(prompt: prompt, expanded: expandedResponses.contains(entry.id)) {
                        if !expandedResponses.insert(entry.id).inserted { expandedResponses.remove(entry.id) }
                    }
                    .remoteConversationRow(top: 10, bottom: 10)
                }
                if foldable[entry.id] == nil || expandedResponses.contains(entry.id) {
                    conversationEntry(entry, latestUser: latestUser, credits: credits,
                                      followingNotice: entry.id == lastTranscriptEntry?.id ? statusNotice : nil,
                                      followedByFooter: stoppedMessage != nil && entry.id == lastTranscriptEntry?.id)
                }
            }
            if viewModel.finalReplyPending, !showsContinuationProgress, matchingOptimisticContinuation == nil {
                if viewModel.finalReplyCheckExpired {
                    Button(L10n.text("remote.delivery.retry"), action: viewModel.retryDetail)
                        .remoteConversationRow(top: 8, bottom: 8)
                } else {
                    Text(L10n.text("remote.delivery.pending"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .remoteConversationRow(top: 8, bottom: 8)
                }
            }
            if entries.isEmpty, cache.messages.isEmpty, cache.tools.isEmpty, !viewModel.finalReplyPending,
               pendingQuestion == nil, pendingApprovals.isEmpty,
               matchingOptimisticCreate == nil, matchingOptimisticContinuation == nil,
               displayedPendingCommands(for: cache.session.sessionId).isEmpty,
               !showsContinuationProgress, activityInterruptionMessage == nil, statusNotice == nil,
               viewModel.errorMessage == nil, viewModel.isNetworkAvailable {
                if viewModel.detailSynchronizationState.isWaitingForRead || viewModel.isShowingPartialData
                    || viewModel.isLoadingDetail || viewModel.detailSynchronizationState == .syncing {
                    RemoteLoadingView(text: L10n.source("正在加载对话…"))
                        .remoteConversationRow(top: 10, bottom: 18)
                } else if !awaitsActivityUpdate, viewModel.detailSynchronizationState == .ready, !viewModel.isShowingCachedData,
                          cache.messagesBeforeCursor?.isEmpty != false,
                          cache.session.run.map({ ["succeeded", "failed", "cancelled", "interrupted"].contains($0.status) }) ?? true {
                    Text(L10n.source("暂无消息"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(maxWidth: .infinity)
                        .remoteConversationRow(top: 10, bottom: 18)
                }
            }
            if let optimistic = matchingOptimisticCreate,
               !cacheContainsAssistantMessage(cache), !activityPaused,
               !RemoteActivityPresentation.hasTerminalRun(commandId: optimistic.commandId,
                   runId: optimistic.commandId.flatMap { viewModel.pendingCommands[$0]?.runId },
                   run: cache.session.run, messages: cache.messages) {
                optimisticAssistantLoading
                    .remoteConversationRow(top: 10, bottom: 18)
            }
            if showsContinuationProgress {
                continuationAssistantLoading
                    .remoteConversationRow(top: 10, bottom: 18)
            }
            // Keep control feedback below the current turn, including local
            // placeholders that have not reached the server message list yet.
            taskControlNotice(statusNotice, stoppedMessage: stoppedMessage, latestUser: latestUser,
                usage: supportsCredits ? statusNotice?.stoppedTurnUsage : nil)
                .remoteConversationRow(top: stoppedMessage == nil ? 8 : 0, bottom: 8)
            ForEach(displayedPendingCommands(for: cache.session.sessionId), id: \.commandId) { command in
                pendingCommand(command)
                    .remoteConversationRow(top: 8, bottom: 8)
            }
            if activityInterruptionMessage == nil, viewModel.isNetworkAvailable,
               viewModel.detailSynchronizationState == .interrupted,
               let error = viewModel.errorMessage {
                HStack(spacing: 2) {
                    RemoteProcessNoticeLabel(text: error, icon: .alertCircle)
                        .padding(.vertical, 8)
                    Button(action: viewModel.retryDetail) {
                        LobsterIcon(.refresh, size: 16)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(RemoteNoticeActionStyle())
                    .accessibilityLabel(L10n.source("重新加载"))
                    .disabled(viewModel.isLoadingDetail)
                }
                .padding(.leading, 10)
                .background(LobsterTheme.Colors.secondarySurface, in: RoundedRectangle(cornerRadius: 12))
                .frame(maxWidth: .infinity, alignment: .leading)
                .remoteConversationRow(top: 0, bottom: 8)
            }
        }
        .onAppear { logConversationListSnapshot(cache, phase: "appear") }
    }

    private func logConversationListSnapshot(_ cache: RemoteSessionCache, phase: String) {
        var markdownBlocks = 0
        var inlineCharacters = 0
        var referencedBlocks = 0
        cache.messages.forEach { item in
            guard case .message(let message) = item else { return }
            message.blocks.forEach { block in
                guard block.type == "markdown" else { return }
                markdownBlocks += 1
                inlineCharacters += block.text?.count ?? 0
                if block.contentRef != nil { referencedBlocks += 1 }
            }
        }
        let latestUser = RemoteActivityPresentation.latestUserMessage(in: cache.messages)
        let retiredStreaming = cache.messages.filter { item in
            guard case .message(let message) = item, message.status == "streaming" else { return false }
            return !RemoteActivityPresentation.showsStreamingIndicator(for: message, run: cache.session.run, latestUser: latestUser, continuation: matchingOptimisticContinuation)
        }.count
        if retiredStreaming > 0 {
            os_log("Remote stale activity suppressed; session=%{public}@ run_status=%{public}@ messages=%{public}d",
                   log: AppLog.renderer, type: .info, String(cache.session.sessionId.prefix(8)),
                   cache.session.run?.status ?? "none", retiredStreaming)
        }
        os_log(
            "Remote conversation list snapshot; phase=%{public}@ messages=%{public}d entries=%{public}d markdown_blocks=%{public}d inline_characters=%{public}d referenced_blocks=%{public}d",
            log: AppLog.renderer,
            type: .info,
            phase,
            cache.messages.count,
            conversationEntries(cache).count,
            markdownBlocks,
            inlineCharacters,
            referencedBlocks
        )
    }

    @ViewBuilder private func conversationEntry(
        _ entry: RemoteConversationEntry, latestUser: RemoteMessage?, credits: [String: RemoteTurnUsage],
        followingNotice: RemoteConversationStatusNotice?, followedByFooter: Bool
    ) -> some View {
        switch entry {
        case .modelChange(let notice):
            RemoteModelChangeNotice(previousName: notice.previous.name, nextName: notice.next.name,
                                    showsExplanation: modelChangeTipID == notice.id,
                                    dismiss: { modelChangeTipID = nil })
                .remoteConversationRow(top: 10, bottom: 14)
        case .message(let item, let artifacts):
            message(item, artifacts: artifacts, latestUser: latestUser, usage: credits[item.id]).remoteConversationRow(
                top: messageTopSpacing(item),
                bottom: followedByFooter ? MessageFooterLayout.contentSpacing : messageBottomSpacing(item)
            )
        case .response(let items, let artifacts):
            groupedResponse(items, artifacts: artifacts, latestUser: latestUser, credits: credits,
                            hasTerminalNotice: followingNotice?.concludes(items, latestUser: latestUser) == true).remoteConversationRow(
                top: items.first.map(messageTopSpacing) ?? 12,
                bottom: followedByFooter ? MessageFooterLayout.contentSpacing : (items.last.map(messageBottomSpacing) ?? 24)
            )
        case .optimisticCreate(let optimistic):
            optimisticUserMessage(optimistic)
                .remoteConversationRow(top: 18, bottom: 14)
        case .optimisticContinuation(let continuation):
            optimisticContinuationUserMessage(continuation)
                .remoteConversationRow(top: 18, bottom: 14)
        }
    }

    @ViewBuilder private func message(
        _ item: RemoteMessageItem,
        artifacts: [RemoteContentBlock],
        latestUser: RemoteMessage?,
        showsFooter: Bool = true,
        responseHasTerminalContent: Bool = false,
        responseBlocks: [RemoteResponseBlock] = [],
        responseMessageIDs: Set<String> = [],
        suppressedBlockIds: Set<String> = [],
        suppressStreamingIndicator: Bool = false,
        usage: RemoteTurnUsage? = nil
    ) -> some View {
        switch item {
        case .reference(let reference):
            VStack(alignment: .leading, spacing: 8) {
                RemoteReadableText(source: reference.preview, markdown: false)
                Button(action: { viewModel.loadMessageReference(reference) }) {
                    Text(L10n.source("加载完整内容"))
                }
                    .lobsterFont(.secondaryBody)
            }
            .padding(.vertical, 6)
        case .message(let value):
            let showsStreamingIndicator = allowsLiveActivity && RemoteActivityPresentation.showsStreamingIndicator(
                for: value, run: currentSession.run, latestUser: latestUser, continuation: matchingOptimisticContinuation
            )
            if isToolOnly(value) {
                EmptyView()
            } else if value.role == "user" {
                let text = visibleText(value).trimmingCharacters(in: .whitespacesAndNewlines)
                ConversationUserBubble(onCopy: text.isEmpty ? nil : { copyUserMessageText(text) }) {
                    if value.blocks.contains(where: { $0.isDesktopQuote }) {
                        ForEach(value.blocks.filter { $0.type == "text" || $0.type == "markdown" }) { block in
                            if let value = visibleBlockText(block), !value.isEmpty {
                                if block.isDesktopQuote { ConversationDesktopQuote(source: value) }
                                else { ConversationUserMessageText(source: value) }
                            }
                        }
                    } else if !text.isEmpty {
                        ConversationUserMessageText(source: text)
                    }
                    ConversationAttachmentRows(groups: value.userAttachmentGroups) { attachment in
                        userAttachmentRow(attachment, messageId: value.messageId)
                    }
                    if showsStreamingIndicator && !suppressStreamingIndicator { streamingLabel }
                }
            } else {
                ConversationMessageStack(alignment: .leading) {
                    VStack(alignment: .leading, spacing: 10) {
                        if value.contentState == "desktop_only" {
                            RemoteReadableText(source: value.preview, markdown: false)
                            RemoteIconText(L10n.source("完整内容请在电脑查看"), icon: .computer)
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                        } else if value.blocks.isEmpty {
                            if !showsStreamingIndicator {
                                RemoteReadableText(
                                    source: value.preview.isEmpty ? L10n.source("暂无可显示内容") : value.preview,
                                    markdown: false
                                )
                                if let reason = value.contentUnavailableReason {
                                    RemoteIconText(
                                        reason == "CONTENT_LIMIT_EXCEEDED"
                                            ? L10n.source("回复内容超过同步限制，请在电脑查看")
                                            : L10n.source("完整回复暂不可用，请在电脑查看"),
                                        icon: .computer
                                    )
                                        .lobsterFont(.secondaryBody)
                                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                                }
                            }
                        } else {
                            let displayBlocks = renderableBlocks(value).filter {
                                !suppressedBlockIds.contains($0.id)
                            }
                            let relatedBlocks = responseBlocks.isEmpty
                                ? renderableBlocks(value).map {
                                    RemoteResponseBlock(block: $0, messageId: value.messageId)
                                }
                                : responseBlocks
                            let isHistoricalTurn = RemoteActivityPresentation.isSuperseded(value, latestUser: latestUser)
                                || (matchingOptimisticContinuation?.isPreviousResponse(value) == true)
                            let smoothReveal = allowsLiveActivity && !isHistoricalTurn && shouldSmoothRevealMessage(value)
                            ForEach(displayBlocks) { item in
                                renderBlock(
                                    item,
                                    messageId: value.messageId,
                                    responseBlocks: relatedBlocks,
                                    isThinkingActive: allowsLiveActivity && isResponseActive([.message(value)], latestUser: latestUser) && !responseHasTerminalContent
                                        && !hasTerminalResponseContent(value),
                                    isHistoricalTurn: isHistoricalTurn,
                                    prefersSmoothReveal: smoothReveal
                                )
                            }
                        }
                        if !artifacts.isEmpty {
                            let trailingText = assistantCopyText(value)
                            let artifactMessageIDs = responseMessageIDs
                                .union(responseBlocks.map(\.messageId))
                                .union([value.messageId])
                            artifactCards(
                                artifacts,
                                messageIDs: artifactMessageIDs,
                                trailingReplyTexts: trailingText.isEmpty ? [] : [trailingText]
                            )
                        }
                        if showsStreamingIndicator && !suppressStreamingIndicator { streamingLabel }
                    }
                    if showsFooter && hasAssistantFooter(value) {
                        assistantMessageFooter(value, usage: usage)
                    }
                }
                .padding(.vertical, 6)
            }
        }
    }

    private func groupedResponse(
        _ items: [RemoteMessageItem], artifacts: [RemoteContentBlock], latestUser: RemoteMessage?,
        credits: [String: RemoteTurnUsage], hasTerminalNotice: Bool
    ) -> some View {
        let responseHasTerminalContent = items.contains { item in
            guard case .message(let message) = item else { return false }
            return hasTerminalResponseContent(message)
        }
        let responseBlocks = items.flatMap { item -> [RemoteResponseBlock] in
            guard case .message(let message) = item else { return [] }
            return renderableBlocks(message).map {
                RemoteResponseBlock(block: $0, messageId: message.messageId)
            }
        }
        let sections = RemoteResponseLayout.sections(items)
        let responseInProgress = !hasTerminalNotice && isResponseActive(items, latestUser: latestUser, respectsConnection: false)
        let responseIsActive = responseInProgress && allowsLiveActivity
        let hasActivity = sections.contains(where: \.isActivity)
        let tools = matchingDetail?.tools ?? []
        let processDuration = (viewModel.activityInterval(for: items)
            ?? matchingDetail.flatMap {
                RemoteActivityPresentation.turnInterval(response: items, messages: $0.messages, tools: $0.tools)
            })?.duration
        let presentation = RemoteResponseLayout.processPresentation(
            in: sections, isInProgress: responseInProgress, tools: tools, hasTerminalNotice: hasTerminalNotice
        )
        let lastMessageSectionID = presentation.trailingAnswerID
        let turnMessageIDs = Set(items.map(\.id))
        return VStack(alignment: .leading, spacing: 2) {
            RemoteResponseProcessView(presentation: presentation,
                                      title: RemoteActivityPresentation.completedProcessTitle(
                                          duration: processDuration, includesProcessLabel: hasTerminalNotice
                                      )) { displayed, expandedProcess in
                responseSections(displayed, responseBlocks: responseBlocks,
                                 responseMessageIDs: turnMessageIDs,
                                 latestUser: latestUser, isActive: responseIsActive && !expandedProcess,
                                 responseHasTerminalContent: responseHasTerminalContent,
                                 lastMessageSectionID: expandedProcess ? nil : lastMessageSectionID,
                                 showsFooter: !responseInProgress,
                                 suppressStreamingIndicator: hasActivity || hasTerminalNotice,
                                 artifacts: expandedProcess ? [] : artifacts,
                                 usage: items.compactMap { credits[$0.id] }.last)
            }
            let awaitingUserAction = pendingQuestion != nil
                || ["waiting_local", "waiting_approval", "waiting_user"].contains(currentSession.run?.status ?? "")
            if responseIsActive && hasActivity && !awaitingUserAction {
                let liveLabel = RemoteActivityPresentation.liveStatusLabel(
                    sections: sections,
                    tools: tools,
                    allBlocks: responseBlocks.map(\.block)
                )
                let isSilentGap = liveLabel == L10n.text("remote.activity.status.processing")
                let textLength = responseBlocks.reduce(0) { $0 + ($1.block.text?.count ?? 0) }
                let fingerprint = "\(activityProgressSignature):\(responseBlocks.count):\(textLength)"
                RemoteActiveProcessIndicator(
                    liveStatusLabel: isSilentGap ? nil : liveLabel,
                    hasContent: true,
                    animating: allowsLiveActivity,
                    rotatesThinkingPhases: false,
                    enablesLongWaitHint: isSilentGap,
                    progressFingerprint: fingerprint
                )
            }
            if lastMessageSectionID == nil && !artifacts.isEmpty {
                artifactCards(artifacts, messageIDs: turnMessageIDs, trailingReplyTexts: [])
            }
        }
    }

    private func responseSections(
        _ sections: [RemoteResponseSection], responseBlocks: [RemoteResponseBlock],
        responseMessageIDs: Set<String> = [],
        latestUser: RemoteMessage?, isActive: Bool,
        responseHasTerminalContent: Bool, lastMessageSectionID: String?,
        showsFooter: Bool,
        suppressStreamingIndicator: Bool = false, artifacts: [RemoteContentBlock] = [],
        usage: RemoteTurnUsage? = nil
    ) -> some View {
        ForEach(sections) { section in
            if let item = section.message {
                let visible = Set(section.blocks.map { $0.block.id })
                let suppressed = Set(responseBlocks.filter {
                    $0.messageId == item.id && !visible.contains($0.block.id)
                }.map { $0.block.id })
                message(item, artifacts: section.id == lastMessageSectionID ? artifacts : [], latestUser: latestUser,
                        showsFooter: showsFooter && section.id == lastMessageSectionID,
                        responseHasTerminalContent: responseHasTerminalContent,
                        responseBlocks: responseBlocks, responseMessageIDs: responseMessageIDs,
                        suppressedBlockIds: suppressed,
                        suppressStreamingIndicator: suppressStreamingIndicator,
                        usage: section.id == lastMessageSectionID ? usage : nil)
            } else {
                let live = isActive && section.id == sections.last?.id
                RemoteActivityWindowView(
                    blocks: section.blocks, tools: matchingDetail?.tools ?? [], isLive: live, blockForEntry: \.block
                ) { row, expansionChanged in
                    renderBlock(row.block, messageId: row.messageId, responseBlocks: responseBlocks,
                                isThinkingActive: live && row.id == section.blocks.last?.id,
                                isNestedThinking: true,
                                allowsToolActivityOverride: live,
                                onExpansionChanged: expansionChanged)
                        .modifier(LobsterLiveRowEntrance(enabled: live))
                }
            }
        }
    }

    private func isResponseActive(_ items: [RemoteMessageItem], latestUser: RemoteMessage?, respectsConnection: Bool = true) -> Bool {
        let messages = items.compactMap { item -> RemoteMessage? in
            guard case .message(let message) = item else { return nil }
            return message
        }
        return (!respectsConnection || allowsLiveActivity) && RemoteActivityPresentation.isActive(messages: messages, run: currentSession.run, latestUser: latestUser, continuation: matchingOptimisticContinuation)
    }

    private func renderableBlocks(_ message: RemoteMessage) -> [RemoteContentBlock] {
        message.blocks.filter { !isLegacyUpgradePlaceholder($0) }
    }

    private func hasTerminalResponseContent(_ message: RemoteMessage) -> Bool {
        if message.status == "error" { return true }
        return renderableBlocks(message).contains { block in
            if block.type == "error" { return true }
            guard block.type == "text" || block.type == "markdown" else { return false }
            if block.contentRef != nil { return true }
            return block.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        }
    }

    private func isLegacyUpgradePlaceholder(_ block: RemoteContentBlock) -> Bool {
        (block.type == "text" || block.type == "markdown")
            && block.text?.trimmingCharacters(in: .whitespacesAndNewlines) == "请升级 App 查看完整内容"
    }

    @ViewBuilder private func userAttachmentRow(
        _ attachment: RemoteContentBlock, messageId: String
    ) -> some View {
        let name = attachment.name.map { WrappedVideoFile.messageCardName($0, key: videoHistoryKey(attachment, messageId)) }
        if attachment.mimeType?.hasPrefix("image/") == true,
           let image = viewModel.attachmentImage(for: attachment, messageId: messageId) {
            Button(action: {
                if attachment.version != nil && viewModel.supportsInputAttachmentDownload(for: currentSession) {
                    presentInputAttachment(attachment, messageId: messageId)
                } else { previewImage = image }
            }) {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: 240, maxHeight: 260)
                    .overlay(alignment: .bottomLeading) {
                        if attachment.mimeType?.lowercased() == "image/gif" { ConversationGIFBadge() }
                    }
                    .cornerRadius(10)
            }
            .buttonStyle(PlainButtonStyle())
            .accessibility(label: Text(L10n.source("查看图片")))
        } else {
            let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
            let label = VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    if let iconStyle = attachment.userAttachmentIconStyle {
                        ArtifactFoldedSheetIcon(style: iconStyle, size: 18)
                    } else {
                        LobsterIcon(.folderFilled, size: 16)
                            .foregroundColor(Color(dynamicLight: 0xE5A93B, dark: 0xF2B94B))
                    }
                    Text(name ?? (attachment.isDirectoryAttachment
                        ? L10n.source("文件夹")
                        : attachment.mimeType?.hasPrefix("image/") == true
                            ? L10n.source("图片")
                            : L10n.source("文件")))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineLimit(attachment.availability == "desktop_only" && !sizeCategory.isAccessibilityCategory ? 1 : 2)
                        .layoutPriority(1)
                    if attachment.availability == "desktop_only" && !sizeCategory.isAccessibilityCategory {
                        Text(L10n.source("电脑查看"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(1)
                            .fixedSize(horizontal: true, vertical: false)
                            .layoutPriority(2)
                    }
                }
                if attachment.availability == "desktop_only" && sizeCategory.isAccessibilityCategory {
                    Text(L10n.source("电脑查看"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                        .padding(.leading, 22)
                }
            }
            .padding(10)
            .frame(minHeight: 44)
            .background(shape.fill(Color(dynamicLight: 0xFFFFFF, dark: 0x383C49)))
            .overlay(shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
            .contentShape(shape)
            Group {
                if attachment.type == "attachment",
                   attachment.mimeType?.hasPrefix("image/") != true,
                   attachment.availability == "ready",
                   viewModel.supportsInputAttachmentDownload(for: currentSession) {
                    Button(action: {
                        presentInputAttachment(attachment, messageId: messageId)
                    }) {
                        label
                    }
                    .buttonStyle(PlainButtonStyle())
                    .accessibility(label: Text(name ?? L10n.source("文件")))
                } else {
                    label
                }
            }
            .task(id: viewModel.recheckingFileAccess ? nil : attachment) {
                viewModel.loadAttachmentImage(
                    attachment,
                    sessionId: currentSession.sessionId,
                    messageId: messageId
                )
            }
        }
    }

    @ViewBuilder private func renderBlock(
        _ value: RemoteContentBlock,
        messageId: String,
        responseBlocks: [RemoteResponseBlock],
        isThinkingActive: Bool,
        isNestedThinking: Bool = false,
        isHistoricalTurn: Bool = false,
        allowsToolActivityOverride: Bool? = nil,
        prefersSmoothReveal: Bool = false,
        onExpansionChanged: ((Bool) -> Void)? = nil
    ) -> some View {
        let pairedInputExists = value.type == "tool_output"
            && value.toolCallId != nil
            && responseBlocks.contains {
                $0.block.type == "tool_input" && $0.block.toolCallId == value.toolCallId
            }
        if pairedInputExists {
            EmptyView()
        } else {
            let pairedOutput = value.type == "tool_input"
                ? responseBlocks.first {
                    $0.block.type == "tool_output" && $0.block.toolCallId == value.toolCallId
                }
                : nil
            let toolState = value.toolCallId.flatMap { toolCallId in
                matchingDetail?.tools.first { $0.toolCallId == toolCallId }
            }
            let allowsToolActivity = allowsToolActivityOverride ?? (
                matchingDetail?.messages.first(where: { $0.id == messageId }).map {
                    isResponseActive([$0], latestUser: RemoteActivityPresentation.latestUserMessage(in: matchingDetail?.messages ?? []))
                } ?? false
            )
            let blockArtifacts = responseBlocks.map { $0.block }.filter { $0.type == "artifact" }
            let responseMessageIDs = Set(responseBlocks.map(\.messageId)).union([messageId])
            RemoteReplyBlockView(
                viewModel: viewModel,
                block: value,
                responseArtifacts: blockArtifacts,
                responseMessageIDs: responseMessageIDs,
                pairedToolOutput: pairedOutput,
                toolState: toolState,
                allowsToolActivity: allowsToolActivity,
                sessionId: currentSession.sessionId,
                messageId: messageId,
                isThinkingActive: isThinkingActive,
                isNestedThinking: isNestedThinking,
                isHistoricalTurn: isHistoricalTurn,
                prefersSmoothReveal: prefersSmoothReveal,
                onExpansionChanged: onExpansionChanged,
                onOpenArtifactLink: { artifactId in
                    openArtifactFromMarkdownLink(
                        artifactId,
                        responseArtifacts: blockArtifacts,
                        messageIDs: responseMessageIDs
                    )
                }
            )
        }
    }

    private func resolvedManifest(for artifact: RemoteContentBlock) -> RemoteArtifact? {
        RemoteArtifact.matchingManifest(
            for: artifact,
            sessionId: currentSession.sessionId,
            in: viewModel.artifacts
        )
    }

    private func promotedReadyManifest(for artifact: RemoteContentBlock, messageIDs: Set<String>) -> RemoteArtifact? {
        guard let manifest = resolvedManifest(for: artifact),
              manifest.canPromotePlaceholder(artifact, inMessageIDs: messageIDs) else {
            return nil
        }
        return manifest
    }

    private func remoteDeliverableItem(
        for artifact: RemoteContentBlock,
        messageIDs: Set<String> = []
    ) -> ConversationDeliverableItem {
        let manifest = resolvedManifest(for: artifact)
        let promoted = manifest.flatMap { $0.canPromotePlaceholder(artifact, inMessageIDs: messageIDs) ? $0 : nil }
        let nonReadyManifestAvailability = manifest?.availability == "ready" ? nil : manifest?.availability
        let effectiveAvailability = promoted != nil
            ? "ready"
            : (artifact.availability == "ready" ? "ready" : (nonReadyManifestAvailability ?? artifact.availability))
        let effectiveReason = promoted != nil
            ? nil
            : (artifact.availability == "ready" ? artifact.reason : (manifest?.reason ?? artifact.reason))
        let sizeBytes = promoted?.latest?.validatedSize ?? artifact.sizeBytes.flatMap(Int64.init) ?? manifest?.latest?.validatedSize
        let mimeType = promoted?.latest?.mimeType ?? artifact.mimeType ?? manifest?.latest?.mimeType
        let fileName = promoted?.latest?.fileName ?? artifact.name ?? manifest?.latest?.fileName ?? manifest?.name ?? L10n.source("文件")
        let canOpen = canReadArtifact(artifact, messageIDs: messageIDs)
        let transferState: RemoteArtifactTransferState?
        if let promoted = promoted, let version = promoted.latest?.artifactVersion {
            transferState = viewModel.artifactState(artifactId: promoted.artifactId, version: version)
                ?? viewModel.artifactState(for: artifact)
        } else {
            transferState = viewModel.artifactState(for: artifact)
        }
        let version = artifact.referenceMode == "pinned" ? artifact.artifactVersion
            : (manifest?.latest?.artifactVersion ?? artifact.artifactVersion)
        let thumbnailKey = viewModel.thumbnailKey(sessionId: currentSession.sessionId,
            artifactId: artifact.artifactId ?? artifact.id, version: version ?? "latest")
        return ConversationDeliverableItem(
            id: artifact.artifactId ?? artifact.id,
            fileName: fileName,
            mimeType: mimeType,
            sizeBytes: sizeBytes,
            availability: .remoteFile(
                effectiveAvailability,
                reason: effectiveReason,
                syncState: manifest?.syncState
            ),
            statusText: RemoteConversationArtifacts.statusText(availability: effectiveAvailability, reason: effectiveReason),
            canOpen: canOpen,
            transferState: transferState,
            thumbnailKey: thumbnailKey,
            imageUnavailable: effectiveAvailability == "missing" || effectiveAvailability == "deleted"
        )
    }

    private func artifactCards(
        _ blocks: [RemoteContentBlock],
        messageIDs: Set<String> = [],
        trailingReplyTexts: [String] = []
    ) -> some View {
        let values = RemoteConversationArtifacts.cards(
            blocks, sessionId: currentSession.sessionId, messageIDs: messageIDs, manifests: viewModel.artifacts
        )
        let byID = Dictionary(values.map { ($0.artifactId ?? $0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let items = values.map { remoteDeliverableItem(for: $0, messageIDs: messageIDs) }
        return ConversationDeliverablesSection(
            items: items,
            trailingReplyTexts: trailingReplyTexts,
            exportingID: exportingArtifactID,
            onOpen: { item in
                guard let block = byID[item.id] else { return }
                if canReadArtifactBlockDirectly(block) {
                    present(block, latest: false)
                    return
                }
                if let manifest = promotedReadyManifest(for: block, messageIDs: messageIDs),
                   viewModel.supportsArtifactDownload(for: currentSession) {
                    present(manifest, entry: "message")
                    return
                }
                showCommandToast(item.unavailableFeedbackMessage)
            },
            onExport: { item in
                guard let block = byID[item.id] else { return }
                if canReadArtifactBlockDirectly(block) {
                    exportArtifactBlock(block)
                    return
                }
                if let manifest = promotedReadyManifest(for: block, messageIDs: messageIDs),
                   viewModel.supportsArtifactDownload(for: currentSession) {
                    exportArtifactManifest(manifest, itemID: item.id)
                }
            },
            loadImageThumbnail: { item, completion in
                guard let block = byID[item.id] else {
                    completion(.failure(RemoteArtifactFileError.unavailable))
                    return
                }
                let promoted = canReadArtifactBlockDirectly(block) ? nil
                    : promotedReadyManifest(for: block, messageIDs: messageIDs)
                viewModel.loadThumbnail(key: item.imageKey, sessionId: currentSession.sessionId,
                                        block: block, promoted: promoted, completion: completion)
            }
        )
    }

    private func openArtifactFromMarkdownLink(
        _ artifactId: String,
        responseArtifacts: [RemoteContentBlock],
        messageIDs: Set<String> = []
    ) {
        if let block = responseArtifacts.first(where: { $0.artifactId == artifactId || $0.id == artifactId }) {
            let item = remoteDeliverableItem(for: block, messageIDs: messageIDs)
            if canReadArtifactBlockDirectly(block) {
                present(block, latest: false, entry: "markdown_link")
                return
            }
            if let manifest = promotedReadyManifest(for: block, messageIDs: messageIDs),
               viewModel.supportsArtifactDownload(for: currentSession) {
                present(manifest, entry: "markdown_link")
                return
            }
            showCommandToast(item.unavailableFeedbackMessage)
            return
        }
        if let manifest = viewModel.artifacts.first(where: {
            $0.sessionId == currentSession.sessionId && ($0.artifactId == artifactId || $0.localArtifactId == artifactId)
        }) {
            guard manifest.availability == "ready", manifest.latest != nil else {
                showCommandToast(RemoteMarkdownArtifactLinkContext.Availability.remoteFile(
                    manifest.availability, reason: manifest.reason, syncState: manifest.syncState
                ).linkFeedback)
                return
            }
            present(manifest, entry: "markdown_link")
            return
        }
        showCommandToast(L10n.text("artifact.link.unavailable"))
    }

    private func exportArtifactBlock(_ block: RemoteContentBlock) {
        let key = block.artifactId ?? block.id
        guard exportingArtifactID == nil else { return }
        exportingArtifactID = key
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "export", .page: "conversation",
            .resourceSource: "artifact", .entry: "message", .versionMode: block.referenceMode == "pinned" ? "pinned" : "latest"])
        viewModel.openArtifact(block, sessionId: currentSession.sessionId, latest: false, purpose: .export) { result in
            finishArtifactExport(result, analytics: analytics)
        }
    }

    private func exportArtifactManifest(_ manifest: RemoteArtifact, itemID: String) {
        guard exportingArtifactID == nil else { return }
        exportingArtifactID = itemID
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "export", .page: "conversation",
            .resourceSource: "artifact", .entry: "message", .versionMode: "latest"])
        viewModel.openArtifact(manifest, purpose: .export) { result in
            finishArtifactExport(result, analytics: analytics)
        }
    }

    private func finishArtifactExport(
        _ result: Result<RemoteDownloadedArtifact, Error>,
        analytics: AnalyticsUserAction
    ) {
        switch result {
        case .failure(let error):
            analytics.fail(error)
            exportingArtifactID = nil
            showCommandToast(error.localizedDescription)
        case .success(let file):
            ConversationArtifactPreviewItem(file: file).prepareExport { exportResult in
                analytics.finish(exportResult, success: "ready")
                exportingArtifactID = nil
                switch exportResult {
                case .success(let prepared):
                    previewExportDirectory = prepared.directory
                    previewExport = RemoteArtifactExport(url: prepared.url)
                case .failure(let error):
                    showCommandToast(error.localizedDescription)
                }
            }
        }
    }

    private func canReadArtifactBlockDirectly(_ block: RemoteContentBlock) -> Bool {
        block.availability == "ready" && block.artifactId != nil
            && viewModel.supportsArtifactDownload(for: currentSession)
            && (block.referenceMode != "pinned" || block.artifactVersion != nil)
    }

    private func canReadArtifact(_ block: RemoteContentBlock, messageIDs: Set<String> = []) -> Bool {
        if canReadArtifactBlockDirectly(block) { return true }
        return viewModel.supportsArtifactDownload(for: currentSession)
            && promotedReadyManifest(for: block, messageIDs: messageIDs) != nil
    }

    private func present(_ manifest: RemoteArtifact, entry: String) {
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "preview", .page: "conversation",
            .resourceSource: "artifact", .entry: entry, .versionMode: "latest"])
        viewModel.openArtifact(manifest, purpose: .preview) { result in
            analytics.finish(result, success: "ready")
            switch result {
            case .success(let file):
                presentPreview(ConversationArtifactPreviewItem(file: file), source: entry == "markdown_link" ? "markdown_link" : "message_artifact")
            case .failure(let error):
                showCommandToast(error.localizedDescription)
            }
        }
    }

    private func present(_ block: RemoteContentBlock, latest: Bool, entry: String = "message") {
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "preview", .page: "conversation",
            .resourceSource: "artifact", .entry: entry, .versionMode: !latest && block.referenceMode == "pinned" ? "pinned" : "latest"])
        os_log(
            "Remote artifact preview requested; source=message latest=%{public}@",
            log: AppLog.renderer, type: .info, latest ? "true" : "false"
        )
        viewModel.openArtifact(block, sessionId: currentSession.sessionId, latest: latest, purpose: .preview) { result in
            analytics.finish(result, success: "ready")
            switch result {
            case .success(let file):
                var item = ConversationArtifactPreviewItem(file: file)
                if !latest || block.referenceMode != "pinned" { item.galleryKey = RemoteConversationImage.key(block) }
                presentPreview(item, source: "message_artifact")
            case .failure(let error): showCommandToast(error.localizedDescription)
            }
        }
    }

    private func videoHistoryKey(_ attachment: RemoteContentBlock, _ messageId: String) -> String? {
        WrappedVideoFile.historyKey(["computer", currentSession.deviceId, currentSession.sessionId, messageId, attachment.assetId,
                                     attachment.assetVersion ?? attachment.version])
    }

    private func presentInputAttachment(
        _ attachment: RemoteContentBlock, messageId: String
    ) {
        AppAnalytics.record(.file, [.operation: "preview", .page: "conversation", .resourceSource: "input_attachment"])
        os_log(
            "Remote input attachment preview requested",
            log: AppLog.renderer, type: .info
        )
        let sessionId = currentSession.sessionId
        viewModel.openInputAttachment(
            attachment, sessionId: sessionId, messageId: messageId
        ) { result in
            guard let current = viewModel.detail, current.session.sessionId == sessionId,
                  viewModel.supportsInputAttachmentDownload(for: current.session) else { return }
            switch result {
            case .success(let url):
                presentPreview(
                    at: url,
                    name: attachment.name,
                    mimeType: attachment.mimeType,
                    sizeBytes: attachment.sizeBytes.flatMap(Int64.init),
                    videoHistoryKey: videoHistoryKey(attachment, messageId), source: "input_attachment",
                    galleryKey: RemoteConversationImage.key(attachment)
                )
            case .failure(let error): showCommandToast(error.localizedDescription)
            }
        }
    }

    private func presentPreview(
        at url: URL,
        name: String?,
        mimeType: String? = nil,
        sizeBytes: Int64? = nil,
        videoHistoryKey: String? = nil, source: String, galleryKey: [String]? = nil
    ) {
        let resolvedName = RemoteHTMLPreview.isBundleEntry(url) ? url.lastPathComponent : (name ?? url.lastPathComponent)
        var item = ConversationArtifactPreviewItem(url: url, name: resolvedName, mimeType: mimeType,
            sizeBytes: sizeBytes, videoHistoryKey: videoHistoryKey)
        item.galleryKey = galleryKey
        presentPreview(item, source: source)
    }

    private func presentPreview(_ item: ConversationArtifactPreviewItem, source: String) {
        let url = item.url
        let mode = item.descriptor.previewMode
        let supported: Bool = {
            switch mode {
            case .markdown, .code, .html, .image: return true
            case .quickLook: return QLPreviewController.canPreview(url as NSURL)
            case .exportOnly: return false
            }
        }()
        DiagnosticLog.record("artifact_preview source=\(DiagnosticLog.artifactField(source)) supported=\(supported) extension=\(DiagnosticLog.artifactField(url.pathExtension.lowercased()))", category: .remote)
        os_log(
            "Remote file preview resolved; source=%{public}@ supported=%{public}@ file_extension=%{public}@",
            log: AppLog.renderer,
            type: supported ? .info : .info,
            source,
            supported ? "true" : "false",
            url.pathExtension.lowercased()
        )
        dismissConversationKeyboard()
        withAnimation(.easeInOut(duration: 0.25)) {
            artifactPresentation = item
        }
    }

    private var showsGenerationNotice: Bool {
        if matchingOptimisticCreate != nil || matchingOptimisticContinuation != nil {
            return true
        }
        if let cache = matchingDetail {
            return !cache.messages.isEmpty
                || !cache.tools.isEmpty
                || !cache.approvals.isEmpty
                || !cache.questions.isEmpty
        }
        if showsDetailLoadingCurtain || !isContentPresentationReady {
            return !session.preview.isEmpty || session.latestSeq != "0"
        }
        return false
    }

    private var detailInputLockedPlaceholder: String? {
        guard !isOptimisticCreate, !viewModel.showsCurrentRunStopControl else { return nil }
        if !viewModel.isNetworkAvailable {
            return L10n.text("conversation.composer.locked.networkOffline")
        }
        if let device = currentDevice, !device.remoteEnabled || device.connectionBlockReason == "REMOTE_DISABLED" {
            return L10n.text("conversation.composer.locked.remoteDisabled")
        }
        let status = viewModel.presentationConnectionStatus(for: currentSession.deviceId)
        if status == "offline" {
            return L10n.text("conversation.composer.locked.offline")
        }
        if status == "unknown", currentDevice?.connectionStatus == "offline" {
            return L10n.source("连接状态未知")
        }
        if currentDevice?.isSyncOnly == true {
            return L10n.text("conversation.composer.locked.syncOnly")
        }
        return nil
    }

    private func retryDetailDesktopStatus() {
        LobsterHaptics.play(.selectionChanged)
        viewModel.refreshDesktopStatus(for: currentSession.deviceId) { outcome in
            switch outcome {
            case .online:
                LobsterHaptics.play(.selectionChanged)
                showCommandToast(L10n.text("home.desktopStatus.toast.online"))
            case .stillOffline:
                showCommandToast(L10n.text("home.desktopStatus.toast.stillOffline"))
            case .stillSyncOnly:
                showCommandToast(L10n.text("remote.syncOnly.stillDisabledToast"))
            case .networkOffline:
                showCommandToast(L10n.source("网络不可用，请检查网络连接。"))
            case .failed(let message):
                showCommandToast(message)
            case .stillUnavailable(let message):
                showCommandToast(message ?? L10n.text("home.desktopStatus.toast.stillUnavailable"))
            }
        }
    }

    private var controlComposer: some View {
        // Attachment and model selections are keyed by the real session ID.
        let hasSessionID = !currentSession.sessionId.hasPrefix("pending:")
        let lockedPlaceholder = detailInputLockedPlaceholder
        let isInputVisuallyLocked = lockedPlaceholder != nil
            && viewModel.detailDraftText.isEmpty
            && attachments.isEmpty
            && !isOptimisticCreate
            && !viewModel.showsCurrentRunStopControl
        return VStack(spacing: 0) {
            if let notice = detailComposerStatusNotice {
                notice
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                    .padding(.bottom, 4)
            }
            RemoteRejectedDraftBanner(viewModel: viewModel, deviceId: currentSession.deviceId,
                                      sessionId: currentSession.sessionId, text: $viewModel.detailDraftText,
                                      attachments: $attachments)
            TaskComposer(
                draft: $viewModel.detailDraftText,
                placeholder: L10n.text("home.input.placeholder"),
                voiceInput: detailVoiceInput,
                attachments: $attachments,
                canSend: viewModel.canContinueCurrentSession
                    && resendRefresh == nil
                    && activeAttachmentPicker != .file
                    && !viewModel.isSubmittingCommand
                    && !isPreparingAttachments,
                canStartVoiceInput: !isInputVisuallyLocked
                    && !viewModel.isSubmittingCommand
                    && !isPreparingAttachments,
                onEditingEnded: viewModel.persistDetailDraft,
                toggleAttachmentMenu: toggleAttachmentMenu,
                submitRemoteTask: submitConversationTask,
                stopControl: isOptimisticCreate || viewModel.showsCurrentRunStopControl
                    ? TaskComposerStopControl(
                        isEnabled: viewModel.canCancelCurrentRun,
                        isStopping: viewModel.isStoppingCurrentRun,
                        action: viewModel.cancelCurrentRun
                    )
                    : nil,
                analyticsPage: "conversation",
                showsAttachmentButton: hasSessionID,
                inlineModelChip: (hasSessionID && !isInputVisuallyLocked) ? detailInlineModelChip : nil,
                permissionControl: hasSessionID && !isInputVisuallyLocked ? permissionControl : nil,
                inputLockedPlaceholder: lockedPlaceholder,
                onLockedTap: {
                    LobsterHaptics.play(.selectionChanged)
                    if let lockedPlaceholder {
                        showCommandToast(lockedPlaceholder)
                    }
                }
            )
            .padding(.top, 6)
            ComposerGenerationNotice(showsNotice: showsGenerationNotice)
        }
        .padding(.top, 4)
        .background(LobsterTheme.Colors.surface)
    }

    private var permissionControl: AnyView? {
        let busy = viewModel.isChangingPermission(in: currentSession)
        guard let preset = currentSession.permissionPreset,
              busy || viewModel.showsPermissionPreset(in: currentSession) else { return nil }
        return AnyView(Button {
            LobsterHaptics.play(.selectionChanged)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            permissionTarget = currentSession
        } label: {
            Group {
                if busy {
                    LobsterActivityIndicator(size: 16)
                } else {
                    LobsterIcon(preset.permissionIcon, size: 22)
                        .foregroundColor(preset == .fullAccess ? LobsterTheme.Colors.catalogWarning : LobsterTheme.Colors.primaryText)
                }
            }
            .frame(width: 40, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(!viewModel.canSetPermissionPreset(in: currentSession))
        .accessibilityIdentifier("conversation.permission")
        .accessibilityLabel(Text(L10n.source("权限模式")))
        .accessibilityValue(Text(busy ? L10n.source("正在加载") : preset.displayName)))
    }

    private var detailInlineModelChip: AnyView? {
        guard let device = viewModel.devices.first(where: { $0.deviceId == currentSession.deviceId }),
              viewModel.supportsInputV2(on: device, purpose: .sendMessage) else { return nil }
        return AnyView(
            Button(action: {
                LobsterHaptics.play(.selectionChanged)
                AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "conversation"])
                isModelPickerPresented = true
            }) {
                ComposerInlineChip(
                    title: selectedSessionModelTitle(on: device),
                    icon: .waveform,
                    modelIconIdentity: viewModel.effectiveSessionModel(for: currentSession, on: device)
                        .map { ModelIconIdentity(name: $0.displayName, provider: $0.providerLabel, modelID: $0.modelId) }
                        ?? currentSession.inputModel.map { ModelIconIdentity(name: $0.displayName) },
                    isCustomModel: isSelectedSessionModelCustom(on: device)
                )
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibility(label: Text(L10n.source(
                "选择会话模型，当前为%@",
                selectedSessionModelTitle(on: device)
            )))
            .accessibilityValue(Text(isSelectedSessionModelCustom(on: device) ? L10n.source("自定义模型") : ""))
        )
    }

    private var detailComposerStatusNotice: AnyView? {
        if showsDesktopUnavailableState {
            guard desktopUnavailableReason == .offline else { return nil }
            return AnyView(
                HStack(spacing: 6) {
                    LobsterIcon(.infoCircle, size: 13)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                    Text(L10n.source("电脑离线，草稿会保留"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                    Spacer()
                }
                .padding(.horizontal, 20)
            )
        }
        let status = viewModel.presentationConnectionStatus(for: currentSession.deviceId)
        if status == "offline" {
            let hasDraft = !viewModel.detailDraftText.isEmpty || !attachments.isEmpty
            let statusLabel = hasDraft ? L10n.source("电脑离线，草稿会保留") : L10n.source("电脑离线")
            let retrying = viewModel.isRefreshingDesktopStatus
            return AnyView(
                HStack(spacing: 8) {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundColor(LobsterTheme.Colors.sidebarStatusAttentionDot)
                            .accessibilityHidden(true)
                        Text(verbatim: "\(currentSession.deviceName) · \(statusLabel)")
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Button(action: retryDetailDesktopStatus) {
                        ZStack {
                            Text(L10n.text("home.desktopStatus.action.retry"))
                                .lobsterFont(size: 12, weight: .medium)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .opacity(retrying ? 0 : 1)
                            if retrying {
                                LobsterActivityIndicator(size: 12)
                            }
                        }
                        .padding(.horizontal, 10)
                        .frame(minHeight: 26)
                        .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                        .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(LobsterScalePressStyle())
                    .disabled(retrying)
                    .accessibilityIdentifier("conversation.offlineRetry")
                }
                .padding(.horizontal, 20)
                .accessibilityIdentifier("conversation.currentDevice")
            )
        }
        if let conflict = viewModel.inputVersionConflict, conflict.sessionId == currentSession.sessionId {
            return AnyView(
                HStack(spacing: 8) {
                    if conflict.needsManualRetry {
                        Text(L10n.text("conversation.inputConflict.waiting"))
                        Spacer()
                        Button(L10n.text("conversation.inputConflict.retry")) {
                            viewModel.retryInputVersionSync()
                        }
                        .accessibilityIdentifier("conversation.inputConflict.retry")
                    } else {
                        LobsterActivityIndicator()
                        Text(L10n.text(resendRefresh == nil
                            ? "conversation.inputConflict.syncing" : "conversation.inputConflict.sending"))
                            .accessibilityIdentifier("conversation.inputConflict.syncing")
                    }
                }
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .padding(.horizontal, 20)
            )
        }
        if let device = viewModel.devices.first(where: { $0.deviceId == currentSession.deviceId }) {
            if viewModel.supportsInputV2(on: device, purpose: .sendMessage),
               let prepStatus = viewModel.inputPreparationStatus {
                return AnyView(
                    Text(prepStatus)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.horizontal, 20)
                )
            } else if !viewModel.supportsInputV2(on: device, purpose: .sendMessage) {
                if device.isSyncOnly {
                    if showsSyncOnlyControlNotice { return nil }
                    return AnyView(
                        Button(action: { viewModel.refreshDeviceCapabilities(for: device.deviceId) }) {
                            HStack(spacing: 6) {
                                LobsterIcon(.infoCircle, size: 13)
                                Text(L10n.text("remote.syncOnly.compactStatus"))
                            }
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.horizontal, 20)
                        }
                        .buttonStyle(PlainButtonStyle())
                    )
                }
                if let metaStatus = viewModel.inputMetadataStatus(on: device, purpose: .sendMessage) {
                    return AnyView(
                        Button(action: { viewModel.refreshInputMetadata(on: device) }) {
                            HStack(spacing: 6) {
                                LobsterIcon(.infoCircle, size: 13)
                                Text(metaStatus)
                            }
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.horizontal, 20)
                        }
                        .buttonStyle(PlainButtonStyle())
                    )
                }
            }
        }
        return nil
    }

    private var detailInputSelectors: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 16) {
                sessionDeviceLabel
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)

                if let device = viewModel.devices.first(where: { $0.deviceId == currentSession.deviceId }),
                   viewModel.supportsInputV2(on: device, purpose: .sendMessage) {
                    Button(action: {
                        AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "conversation"])
                        isModelPickerPresented = true
                    }) {
                        ComposerConfigurationLabel(
                            title: selectedSessionModelTitle(on: device),
                            icon: .waveform,
                            modelIconIdentity: viewModel.effectiveSessionModel(for: currentSession, on: device)
                                .map { ModelIconIdentity(name: $0.displayName, provider: $0.providerLabel, modelID: $0.modelId) }
                                ?? currentSession.inputModel.map { ModelIconIdentity(name: $0.displayName) },
                            isCustomModel: isSelectedSessionModelCustom(on: device)
                        )
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PlainButtonStyle())
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .trailing)
                    .accessibility(label: Text(L10n.source(
                        "选择会话模型，当前为%@",
                        selectedSessionModelTitle(on: device)
                    )))
                    .accessibilityValue(Text(isSelectedSessionModelCustom(on: device) ? L10n.source("自定义模型") : ""))
                }
            }

            if let device = viewModel.devices.first(where: { $0.deviceId == currentSession.deviceId }) {
                if viewModel.supportsInputV2(on: device, purpose: .sendMessage) {
                    if let status = viewModel.inputPreparationStatus {
                        Text(status).lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                } else if let status = viewModel.inputMetadataStatus(on: device, purpose: .sendMessage) {
                    Button(action: {
                        if device.isSyncOnly {
                            viewModel.refreshDeviceCapabilities(for: device.deviceId)
                        } else {
                            viewModel.refreshInputMetadata(on: device)
                        }
                    }) {
                        HStack(spacing: 6) {
                            LobsterIcon(.infoCircle, size: 14)
                            Text(status)
                        }
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(minHeight: 44)
                    }
                    .buttonStyle(PlainButtonStyle())
                }
            }
        }
        .padding(.horizontal, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var sessionDeviceLabel: some View {
        let device = viewModel.devices.first { $0.deviceId == currentSession.deviceId }
        let name = (device?.displayName ?? currentSession.deviceName)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let title = name.isEmpty ? L10n.source("未命名电脑") : name
        let status = viewModel.presentationConnectionStatus(for: currentSession.deviceId)
        let statusTitle = L10n.source(status == "online" ? "在线"
            : status == "offline" ? "电脑离线" : "连接状态未知")

        return HStack(spacing: LobsterTheme.Spacing.small) {
            LobsterIcon(.computer, size: 20)
                .fixedSize()
                .overlay(alignment: .topTrailing) {
                    if status == "offline" {
                        LobsterIcon(.alertCircle, size: 12)
                            .foregroundColor(LobsterTheme.Colors.catalogWarning)
                            .background(Circle().fill(LobsterTheme.Colors.surface))
                            .offset(x: 5, y: -4)
                    } else {
                        Circle()
                            .fill(status == "online" ? LobsterTheme.Colors.statusOnline : LobsterTheme.Colors.secondaryText)
                            .frame(width: 6, height: 6)
                            .overlay(Circle().stroke(LobsterTheme.Colors.canvas, lineWidth: 1.5))
                            .offset(x: 2, y: -2)
                    }
                }
                .accessibilityHidden(true)
            Text(title)
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .foregroundColor(LobsterTheme.Colors.secondaryText)
        .frame(minHeight: 44)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(statusTitle))
        .accessibilityIdentifier("conversation.currentDevice")
    }

    private func isSelectedSessionModelCustom(on device: RemoteDesktopDevice) -> Bool {
        if viewModel.selectedSessionModelKey(sessionId: currentSession.sessionId) == "__keep_session__" {
            return currentSession.inputModel?.source == RemoteModelSource.custom.rawValue
        }
        return viewModel.effectiveSessionModel(for: currentSession, on: device)?.source == .custom
    }

    private func selectedSessionModelTitle(on device: RemoteDesktopDevice) -> String {
        let key = viewModel.selectedSessionModelKey(sessionId: currentSession.sessionId)
        if key == "__keep_session__" {
            guard let model = currentSession.inputModel else { return L10n.source("选择模型") }
            let detail = [model.displayName, model.thinkingLevel].compactMap { value in
                guard let value = value, !value.isEmpty else { return nil }
                return value
            }.joined(separator: " · ")
            return detail.isEmpty ? L10n.source("选择模型") : detail
        }
        guard let model = viewModel.availableModels(on: device).first(where: { $0.id == key }) else {
            return L10n.source("选择模型")
        }
        return [model.displayName, viewModel.selectedSessionThinking[currentSession.sessionId]].compactMap { value in
            guard let value = value, !value.isEmpty else { return nil }
            return value
        }.joined(separator: " · ")
    }

    private var hasConnectionIssue: Bool {
        !viewModel.isNetworkAvailable
            || viewModel.connectionStatus(for: currentSession.deviceId) != "online"
    }

    private var conversationStatusNotice: RemoteConversationStatusNotice? {
        guard let cache = viewModel.detail, cache.session.sessionId == currentSession.sessionId else { return nil }
        let continuation = matchingOptimisticContinuation
        let pendingContinuation = continuation?.awaitsRunProjection(currentSession.run, messages: cache.messages) ?? false
        let pendingInput = pendingContinuation || viewModel.pendingCommands(for: currentSession.sessionId).contains {
            guard $0.request.type == .sendMessage, !$0.status.isTerminal else { return false }
            if $0.commandId == continuation?.commandId { return pendingContinuation }
            return RemoteActivityPresentation.inputAwaitsRunProjection(commandId: $0.commandId, runId: $0.runId,
                run: currentSession.run, messages: cache.messages)
        }
        return RemoteActivityPresentation.conversationStatusNotice(
            session: currentSession, messages: cache.messages, approvals: cache.approvals, questions: cache.questions,
            tools: cache.tools,
            hasPendingInput: pendingInput, hasInterruptionNotice: activityPaused
        )
    }

    private var showsUnavailableControlNotice: Bool {
        guard viewModel.inputVersionConflict == nil,
              currentSession.run?.status != "reconciling" || viewModel.isStoppingCurrentRun,
              !viewModel.isStoppingCurrentRun,
              conversationStatusNotice == nil else { return false }
        return !isOptimisticCreate
            && matchingOptimisticContinuation == nil
            && !viewModel.isSubmittingCommand
            && !viewModel.isLoadingDetail
            && viewModel.isCurrentControlReady
            && viewModel.detail?.session.sessionId == currentSession.sessionId
            && !viewModel.pendingCommands(for: currentSession.sessionId).contains(where: {
                [.createSession, .sendMessage].contains($0.request.type) && !$0.status.isTerminal
            })
            && !viewModel.canContinueCurrentSession && !hasConnectionIssue
            && activityInterruptionMessage == nil
            && (currentSession.run == nil || ["succeeded", "failed", "cancelled", "interrupted"].contains(currentSession.run?.status ?? ""))
    }

    private var showsSyncOnlyControlNotice: Bool {
        showsUnavailableControlNotice && currentDevice?.isSyncOnly == true
    }

    private func stoppedFooterMessage(
        _ notice: RemoteConversationStatusNotice?, entries: [RemoteConversationEntry],
        lastTranscriptEntry: RemoteConversationEntry?, latestUser: RemoteMessage?
    ) -> RemoteMessage? {
        guard currentSession.run?.status == "cancelled", let notice, let runID = notice.terminalRunID,
              let latestUser, latestUser.runId == runID else { return nil }
        var lastAssistant: RemoteMessage?
        // The normal footer can be on an earlier response group if history contains a reference boundary.
        for entry in entries.reversed() {
            if entry.messageIDs.contains(latestUser.messageId) { break }
            guard case .response(let items, _) = entry, notice.concludes(items, latestUser: latestUser) else { continue }
            if lastAssistant == nil {
                lastAssistant = items.reversed().compactMap { item -> RemoteMessage? in
                    guard case .message(let message) = item, message.role == "assistant" else { return nil }
                    return message
                }.first
            }
            let terminal = entry.id == lastTranscriptEntry?.id && notice.concludes(items, latestUser: latestUser)
            let active = !terminal && isResponseActive(items, latestUser: latestUser, respectsConnection: false)
            guard !active else { continue }
            let layout = RemoteResponseLayout.processPresentation(in: RemoteResponseLayout.sections(items),
                isInProgress: false, tools: matchingDetail?.tools ?? [], hasTerminalNotice: terminal)
            if let id = layout.trailingAnswerID, let section = layout.visible.first(where: { $0.id == id }),
               case .message(let message) = section.message, hasAssistantFooter(message) { return nil }
        }
        return lastAssistant ?? latestUser
    }

    private func hasAssistantFooter(_ message: RemoteMessage) -> Bool {
        message.role == "assistant" && !isToolOnly(message) && !assistantCopyText(message).isEmpty
    }

    @ViewBuilder private func taskControlNotice(_ statusNotice: RemoteConversationStatusNotice?, stoppedMessage: RemoteMessage?,
                                              latestUser: RemoteMessage?, usage: RemoteTurnUsage?) -> some View {
        if currentSession.run?.status == "reconciling" && !viewModel.isStoppingCurrentRun {
            RemoteConversationNotice(
                title: L10n.source("停止结果尚未确认"),
                detail: L10n.source("可重试停止，输入内容已保留。"),
                actionTitle: L10n.source("重试停止"),
                action: viewModel.canCancelCurrentRun ? viewModel.cancelCurrentRun : nil
            )
        } else if viewModel.isStoppingCurrentRun {
            RemoteConversationNotice(title: L10n.source("正在停止当前任务"),
                                     detail: L10n.source("草稿已保留，请稍候。"), isInformational: true)
        } else if let notice = statusNotice {
            if currentSession.run?.status == "cancelled" {
                if let stoppedMessage {
                    assistantMessageFooter(stoppedMessage, usage: usage, fallbackModel: latestUser?.inputModel?.displayName,
                                           finishedAt: currentSession.run?.finishedAt)
                }
            } else {
                RemoteConversationNotice(title: L10n.source(notice.title), detail: notice.detail.map { L10n.source($0) } ?? "",
                                         isInformational: notice.isInformational)
            }
        } else if showsUnavailableControlNotice {
            if currentDevice?.isSyncOnly == true {
                RemoteConversationNotice(
                    title: L10n.text("remote.syncOnly.controlNotice.title"),
                    detail: L10n.text("remote.syncOnly.controlNotice.detail"),
                    actionTitle: L10n.text(viewModel.isRefreshingDeviceCapabilities
                        ? "remote.syncOnly.controlNotice.refreshing"
                        : "remote.syncOnly.controlNotice.refresh"),
                    action: { viewModel.refreshDeviceCapabilities(for: currentSession.deviceId) }
                )
            } else {
                RemoteConversationNotice(title: L10n.source("当前会话暂不可控制"),
                                         detail: L10n.source("草稿已保留，请稍后重试。"))
            }
        }
    }

    private var attachmentErrorPresented: Binding<Bool> {
        Binding(
            get: { attachmentErrorMessage != nil },
            set: { if !$0 { attachmentErrorMessage = nil } }
        )
    }

    private var remainingImageSlots: Int {
        let imageCount = attachments.lazy.filter {
            if case .image = $0 { return true }
            return false
        }.count
        return max(0, HomeAttachmentPolicy.maximumImageCount - imageCount)
    }

    private func toggleAttachmentMenu() {
        dismissConversationKeyboard()
        guard supportsConversationAttachments else {
            os_log("Remote conversation attachment menu rejected; reason=unsupported",
                   log: AppLog.renderer, type: .error)
            showCommandToast(currentDevice?.isSyncOnly == true
                ? L10n.text("remote.syncOnly.inputGuide")
                : L10n.source("当前电脑暂不支持在会话中发送附件。"))
            return
        }
        os_log("Remote conversation attachment menu toggled; presented=%{public}@",
               log: AppLog.renderer, type: .debug,
               isAttachmentMenuPresented ? "false" : "true")
        withAnimation(.easeOut(duration: 0.2)) {
            isAttachmentMenuPresented.toggle()
        }
    }

    private func dismissAttachmentMenu() {
        guard isAttachmentMenuPresented else { return }
        withAnimation(.easeOut(duration: 0.2)) {
            isAttachmentMenuPresented = false
        }
    }

    private func openAttachmentPicker(_ picker: HomeAttachmentPicker) {
        dismissConversationKeyboard()
        dismissAttachmentMenu()
        os_log("Remote conversation attachment picker requested; kind=%{public}@",
               log: AppLog.renderer, type: .info, picker.logValue)
        guard supportsConversationAttachments else {
            os_log("Remote conversation attachment picker rejected; reason=unsupported kind=%{public}@",
                   log: AppLog.renderer, type: .error, picker.logValue)
            showCommandToast(currentDevice?.isSyncOnly == true
                ? L10n.text("remote.syncOnly.inputGuide")
                : L10n.source("当前电脑暂不支持在会话中发送附件。"))
            return
        }
        if picker == .camera && remainingImageSlots == 0 {
            reportAttachmentError(
                title: L10n.source("图片数量已达上限"),
                message: L10n.source("最多可添加 %lld 张图片。", HomeAttachmentPolicy.maximumImageCount)
            )
            return
        }
        if picker == .camera && !UIImagePickerController.isSourceTypeAvailable(.camera) {
            reportAttachmentError(
                title: L10n.source("无法打开相机"),
                message: L10n.source("当前设备不支持相机。")
            )
            return
        }
        AppAnalytics.record(.file, [.operation: "pick", .page: "conversation", .resourceSource: picker.logValue])
        DispatchQueue.main.async {
            self.activeAttachmentPicker = picker
        }
    }

    private var supportsConversationAttachments: Bool {
        guard let device = currentDevice else { return false }
        return viewModel.supportsAttachmentUpload(on: device, purpose: .sendMessage)
    }

    private func addImages(_ images: [UIImage]) {
        let availableSlots = remainingImageSlots
        let accepted = Array(images.prefix(availableSlots))
        attachments.append(contentsOf: accepted.map {
            .image(id: UUID(), image: $0)
        })
        os_log("Remote conversation images added; selected=%{public}d accepted=%{public}d total=%{public}d",
               log: AppLog.renderer, type: .info,
               images.count, accepted.count, attachments.count)
    }

    private func addFile(_ attachment: HomeAttachment) {
        attachments.append(attachment)
        os_log("Remote conversation file added; total=%{public}d",
               log: AppLog.renderer, type: .info, attachments.count)
    }

    private func reportAttachmentError(title: String = L10n.source("无法添加附件"), message: String) {
        attachmentErrorTitle = title
        attachmentErrorMessage = message
        os_log("Remote conversation attachment error; title=%{public}@",
               log: AppLog.renderer, type: .error, title)
    }

    private func cancelPendingResend() {
        guard let resendRefresh else { return }
        resendRefresh.cancel()
        self.resendRefresh = nil
    }

    private func submitConversationTask(_ text: String, hasAttachments: Bool, analytics: AnalyticsOperation) -> Bool {
        guard viewModel.canContinueCurrentSession, resendRefresh == nil, !isPreparingAttachments else { return false }
        let submittedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !submittedText.isEmpty || hasAttachments else { return false }
        if let conflict = viewModel.inputVersionConflict, conflict.sessionId == currentSession.sessionId {
            let attachmentIds = attachments.map(\.id)
            resendRefresh = viewModel.refreshBeforeResend { isCurrent in
                self.resendRefresh = nil
                guard isCurrent, self.isMounted, UIApplication.shared.applicationState == .active,
                      self.viewModel.navigationSessionId == conflict.sessionId,
                      self.viewModel.inputVersionConflict == nil,
                      conflict.resolved(by: self.currentSession),
                      self.viewModel.detailDraftText.trimmingCharacters(in: .whitespacesAndNewlines) == submittedText,
                      self.attachments.map(\.id) == attachmentIds else { return }
                _ = self.prepareConversationTask(submittedText, analytics: analytics)
            }
            return true
        }
        return prepareConversationTask(submittedText, analytics: analytics)
    }

    private func prepareConversationTask(_ submittedText: String, analytics: AnalyticsOperation) -> Bool {
        guard let device = currentDevice, viewModel.canContinueCurrentSession else { return false }
        let selectedAttachments = attachments
        let submittedAttachmentIds = Set(selectedAttachments.map(\.id))
        if let limits = viewModel.inputCapabilitiesByDevice[device.deviceId]?.limits {
            let maximum = min(limits.maxAttachments, limits.attachments?.maxCount ?? Int.max)
            guard selectedAttachments.count <= maximum else {
                reportAttachmentError(
                    title: L10n.source("附件过多"),
                    message: L10n.source("当前电脑最多允许选择 %lld 个附件。", maximum)
                )
                return false
            }
        }
        guard !selectedAttachments.isEmpty else {
            return sendConversationTask(
                analytics: analytics, text: submittedText,
                uploads: [],
                attachmentIds: []
            )
        }
        isPreparingAttachments = true
        DispatchQueue.global(qos: .userInitiated).async {
            var staged: [RemoteUploadAttachment] = []
            let result: Result<[RemoteUploadAttachment], Error>
            do {
                for attachment in selectedAttachments {
                    staged.append(try attachment.remoteUpload())
                }
                result = .success(staged)
            } catch {
                staged.forEach { $0.cleanup() }
                result = .failure(error)
            }
            DispatchQueue.main.async {
                self.isPreparingAttachments = false
                guard self.isMounted, self.viewModel.navigationSessionId == self.session.sessionId else {
                    if case .success(let uploads) = result { uploads.forEach { $0.cleanup() } }
                    return
                }
                switch result {
                case .failure(let error):
                    self.reportAttachmentError(
                        title: L10n.source("无法读取附件"),
                        message: error.localizedDescription
                    )
                case .success(let uploads):
                    guard Set(self.attachments.map(\.id)).isSuperset(of: submittedAttachmentIds) else {
                        uploads.forEach { $0.cleanup() }
                        self.reportAttachmentError(
                            title: L10n.source("附件已变化"),
                            message: L10n.source("请确认当前附件后重新发送。")
                        )
                        return
                    }
                    if !self.sendConversationTask(
                        analytics: analytics, text: submittedText,
                        uploads: uploads,
                        attachmentIds: submittedAttachmentIds
                    ) {
                        uploads.forEach { $0.cleanup() }
                    }
                }
            }
        }
        return true
    }

    private func sendConversationTask(
        analytics: AnalyticsOperation, text: String,
        uploads: [RemoteUploadAttachment],
        attachmentIds: Set<UUID>
    ) -> Bool {
        guard isMounted, viewModel.navigationSessionId == session.sessionId,
              viewModel.detail?.session.sessionId == session.sessionId else { return false }
        let submission = RemoteOptimisticContinuation(
            id: UUID(),
            sessionId: currentSession.sessionId,
            text: text,
            attachmentCount: uploads.count,
            commandId: nil,
            baselineUserMessageIds: messageIds(role: "user"),
            baselineResponseMessageIds: responseMessageIds(),
            baselineRunId: currentSession.run?.runId,
            baselineDisplayOrdinal: viewModel.detail?.messages.map(\.displayOrdinal).max {
                RemoteDecimalString.compare($0, $1) == .orderedAscending
            }
        )
        optimisticContinuation = submission
        continuationRefreshKey = nil
        if let cache = viewModel.detail, cache.session.sessionId == session.sessionId {
            captureContinuationRevealBaseline(for: cache)
        }
        // Move only this turn's attachments out of the draft with the optimistic bubble.
        var submittedAttachments = attachments.filter { attachmentIds.contains($0.id) }
        if !submittedAttachments.isEmpty {
            attachments.removeAll { attachmentIds.contains($0.id) }
        }
        func rollbackSubmission() {
            guard isMounted, viewModel.navigationSessionId == submission.sessionId,
                  optimisticContinuation?.id == submission.id else { return }
            optimisticContinuation = nil
            continuationRefreshKey = nil
            if !submittedAttachments.isEmpty {
                attachments.insert(contentsOf: submittedAttachments, at: 0)
                submittedAttachments = []
            }
        }
        let started = viewModel.sendCurrentMessage(
            text: text,
            attachments: uploads, analytics: analytics,
            onCommandCreated: { commandId in
                if self.optimisticContinuation?.id == submission.id {
                    self.optimisticContinuation?.commandId = commandId
                }
            },
            onAccepted: { command in
                submittedAttachments = []
                self.localModelChanges.seal()
                if self.optimisticContinuation?.id == submission.id {
                    self.optimisticContinuation?.commandId = command.commandId
                    self.optimisticContinuation?.runId = command.runId ?? self.optimisticContinuation?.runId
                }
            },
            onError: { message in
                rollbackSubmission()
                guard self.isMounted, self.viewModel.navigationSessionId == submission.sessionId,
                      self.viewModel.inputVersionConflict == nil else { return }
                self.reportAttachmentError(title: L10n.source("消息未发送"), message: message)
            }
        )
        if !started { rollbackSubmission() }
        if !started && attachmentErrorMessage == nil {
            reportAttachmentError(
                title: L10n.source("消息未发送"),
                message: viewModel.errorMessage ?? L10n.source("请刷新电脑和模型状态后重试。")
            )
        }
        return started
    }

    private func pendingCommand(_ command: RemotePendingCommand) -> some View {
        HStack(alignment: .top, spacing: 10) {
            if !command.status.isTerminal { LobsterActivityIndicator() }
            VStack(alignment: .leading, spacing: 4) {
                if let text = command.request.payload.visibleText {
                    RemoteReadableText(source: text, markdown: false)
                }
                Text(commandStatus(command))
                    .lobsterFont(.caption)
                    .foregroundColor(command.status == .rejected || command.status == .expired ? .orange : LobsterTheme.Colors.secondaryText)
            }
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(LobsterTheme.Colors.elevatedSurface)
        .cornerRadius(14)
    }

    private func commandStatus(_ command: RemotePendingCommand) -> String {
        switch command.status {
        case .queuedLocal, .submitting: return L10n.source("正在提交")
        case .accepted: return L10n.source("等待电脑接收")
        case .received: return L10n.source("电脑已接收")
        case .applied: return L10n.source("命令已应用，等待任务状态更新")
        case .reconciling: return L10n.source("结果待核对")
        case .rejected:
            let reason = command.response?.error?.message.trimmingCharacters(in: .whitespacesAndNewlines)
            return reason.map {
                $0.isEmpty
                    ? L10n.source("未能执行，草稿已保留")
                    : L10n.source("%@，草稿已保留", $0)
            } ?? L10n.source("未能执行，草稿已保留")
        case .expired: return L10n.source("命令已过期，草稿已保留")
        }
    }

    private var streamingLabel: some View {
        ConversationWaitingRow(text: L10n.text("remote.activity.status.replying"), animating: allowsLiveActivity)
    }

    private func copyUserMessageText(_ text: String) {
        guard !text.isEmpty else { return }
        UIPasteboard.general.string = text
        AppAnalytics.record(.conversation, [.operation: "copy_user_message", .page: "conversation"])
        LobsterHaptics.play(.copied)
        showCommandToast(L10n.source("已复制"))
    }

    private func assistantMessageFooter(_ message: RemoteMessage, usage: RemoteTurnUsage?,
                                        fallbackModel: String? = nil, finishedAt: String? = nil) -> some View {
        let copied = copiedMessageId == message.messageId
        let modelName = message.inputModel?.displayName ?? fallbackModel
        return ConversationAssistantFooter(
            timestamp: RemoteSessionLabels.messageTime(finishedAt ?? message.createdAt),
            modelName: modelName,
            usage: usage,
            copied: copied,
            canCopy: message.role == "assistant" && !assistantCopyText(message).isEmpty,
            copy: { copyAssistantMessage(message) }
        ) {
            ConversationShareButton {
                AppAnalytics.record(.navigation, [.page: "conversation_share", .entry: "conversation"])
                conversationShare = ConversationShareRequest(messageID: message.id)
            }
        }
    }

    private func copyAssistantMessage(_ message: RemoteMessage) {
        let text = assistantCopyText(message)
        guard !text.isEmpty else { return }
        UIPasteboard.general.string = text
        AppAnalytics.record(.conversation, [.operation: "copy_reply", .page: "conversation"])
        LobsterHaptics.play(.copied)
        copiedMessageId = message.messageId
        os_log(
            "Remote assistant reply copied; characters=%{public}d",
            log: AppLog.renderer,
            type: .info,
            text.count
        )
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            if self.copiedMessageId == message.messageId { self.copiedMessageId = nil }
        }
    }

    private func assistantCopyText(_ message: RemoteMessage) -> String {
        visibleText(message).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func maxDisplayOrdinal(in items: [RemoteMessage]) -> String? {
        items.map(\.effectiveDisplayOrdinal).max {
            RemoteDecimalString.compare($0, $1) == .orderedAscending
        }
    }

    private func syncLiveRevealBaseline(for cache: RemoteSessionCache) {
        let sessionId = cache.session.sessionId
        let activeRun = cache.session.run.flatMap {
            ["starting", "queued", "running"].contains($0.status) ? $0 : nil
        }
        let assistantMessages: [RemoteMessage] = cache.messages.compactMap { item in
            guard case .message(let message) = item, message.role != "user" else { return nil }
            return message
        }
        if liveRevealSessionID != sessionId {
            liveRevealSessionID = sessionId
            if isOptimisticCreate || viewModel.isLocallyCreatedSession(sessionId) {
                hasObservedLiveTurn = true
                baselineAssistantMessageIDs = []
                liveBaselineMaxOrdinal = nil
            } else if let activeRun {
                hasObservedLiveTurn = true
                let prior = assistantMessages.filter {
                    $0.runId != activeRun.runId && $0.status != "streaming"
                }
                baselineAssistantMessageIDs = Set(prior.map(\.messageId))
                liveBaselineMaxOrdinal = maxDisplayOrdinal(in: prior)
            } else {
                hasObservedLiveTurn = false
                baselineAssistantMessageIDs = Set(assistantMessages.map(\.messageId))
                liveBaselineMaxOrdinal = maxDisplayOrdinal(in: assistantMessages)
            }
            return
        }
        if !hasObservedLiveTurn, activeRun != nil || optimisticContinuation != nil {
            hasObservedLiveTurn = true
            let prior = assistantMessages.filter { message in
                if let activeRun, message.runId == activeRun.runId { return false }
                return message.status != "streaming"
            }
            baselineAssistantMessageIDs.formUnion(prior.map(\.messageId))
            if let nextMax = maxDisplayOrdinal(in: prior) {
                if let existing = liveBaselineMaxOrdinal {
                    if RemoteDecimalString.compare(nextMax, existing) == .orderedDescending {
                        liveBaselineMaxOrdinal = nextMax
                    }
                } else {
                    liveBaselineMaxOrdinal = nextMax
                }
            }
        }
    }

    private func captureContinuationRevealBaseline(for cache: RemoteSessionCache) {
        liveRevealSessionID = cache.session.sessionId
        hasObservedLiveTurn = true
        let existing: [RemoteMessage] = cache.messages.compactMap { item in
            guard case .message(let message) = item, message.role != "user" else { return nil }
            return message
        }
        baselineAssistantMessageIDs.formUnion(existing.map(\.messageId))
        if let nextMax = maxDisplayOrdinal(in: existing) {
            if let current = liveBaselineMaxOrdinal {
                if RemoteDecimalString.compare(nextMax, current) == .orderedDescending {
                    liveBaselineMaxOrdinal = nextMax
                }
            } else {
                liveBaselineMaxOrdinal = nextMax
            }
        }
    }

    private func shouldSmoothRevealMessage(_ message: RemoteMessage) -> Bool {
        guard let cache = matchingDetail,
              RemoteActivityPresentation.canAnimateReply(message, run: cache.session.run) else { return false }
        if message.status == "streaming" { return true }
        if liveRevealSessionID == cache.session.sessionId {
            guard hasObservedLiveTurn else { return false }
            if baselineAssistantMessageIDs.contains(message.messageId) { return false }
            if let maxOrdinal = liveBaselineMaxOrdinal,
               RemoteDecimalString.compare(message.effectiveDisplayOrdinal, maxOrdinal) != .orderedDescending {
                return false
            }
            return true
        }
        if isOptimisticCreate || viewModel.isLocallyCreatedSession(cache.session.sessionId) {
            return true
        }
        if let run = cache.session.run, ["starting", "queued", "running"].contains(run.status),
           message.runId == run.runId {
            return true
        }
        return false
    }

    private var matchingDetail: RemoteSessionCache? {
        guard let cache = viewModel.detail, cache.session.sessionId == session.sessionId else { return nil }
        return cache
    }
    private var currentSession: RemoteSessionSummary { matchingDetail?.session ?? session }
    private var matchingOptimisticCreate: RemoteSessionsViewModel.OptimisticCreateState? {
        guard let optimistic = viewModel.optimisticCreate,
              optimistic.sessionId == currentSession.sessionId else { return nil }
        return optimistic
    }
    private var matchingOptimisticContinuation: RemoteOptimisticContinuation? {
        guard var optimistic = optimisticContinuation,
              optimistic.sessionId == currentSession.sessionId else { return nil }
        if let commandId = optimistic.commandId, let command = viewModel.pendingCommands[commandId] {
            optimistic.runId = command.runId ?? optimistic.runId
        }
        return optimistic
    }
    private var isOptimisticCreate: Bool { matchingOptimisticCreate != nil }
    private var currentDevice: RemoteDesktopDevice? {
        viewModel.devices.first { $0.deviceId == currentSession.deviceId }
    }

    private func visibleText(_ message: RemoteMessage) -> String {
        let text = message.blocks.filter {
            ($0.type == "text" || $0.type == "markdown") && !isLegacyUpgradePlaceholder($0)
        }
            .compactMap(visibleBlockText).joined(separator: "\n\n")
        return text.isEmpty ? message.preview : text
    }
    private func visibleBlockText(_ block: RemoteContentBlock) -> String? {
        if let text = block.text { return text }
        guard let reference = block.contentRef,
              case .loaded(let text) = viewModel.replyContentState(for: reference, sessionId: currentSession.sessionId)
        else { return nil }
        return text
    }

    private func cacheContainsUserMessage(_ cache: RemoteSessionCache) -> Bool {
        cache.messages.contains { item in
            guard case .message(let message) = item else { return false }
            return message.role == "user"
        }
    }
    private func cacheContainsAssistantMessage(_ cache: RemoteSessionCache) -> Bool {
        cache.messages.contains { item in
            guard case .message(let message) = item else { return false }
            return message.role == "assistant"
        }
    }
    private func messageIds(role: String) -> Set<String> {
        Set(matchingDetail?.messages.compactMap { item in
            guard case .message(let message) = item, message.role == role else { return nil }
            return message.messageId
        } ?? [])
    }
    private func responseMessageIds() -> Set<String> {
        Set(matchingDetail?.messages.compactMap { item in
            guard case .message(let message) = item, message.role != "user" else { return nil }
            return message.messageId
        } ?? [])
    }
    private func cacheContainsOptimisticUserMessage(
        _ cache: RemoteSessionCache,
        continuation: RemoteOptimisticContinuation
    ) -> Bool {
        continuation.projectedUser(in: cache.messages) != nil
    }
    private func shouldShowContinuationLoading(in cache: RemoteSessionCache) -> Bool {
        if matchingOptimisticCreate != nil { return false }
        if let continuation = matchingOptimisticContinuation {
            return !continuationHasTerminalRun(continuation, in: cache)
                && !continuation.hasResponse(in: cache.messages)
                && continuation.placementResponseMessageID(in: cache.messages) == nil
        }
        let hasPendingInput = viewModel.pendingCommands.values.contains { command in
            command.request.sessionId == cache.session.sessionId
                && command.request.type == .sendMessage
                && !command.status.isTerminal
                && !RemoteActivityPresentation.hasTerminalRun(commandId: command.commandId,
                    runId: command.runId, run: cache.session.run, messages: cache.messages)
        }
        if hasPendingInput { return true }
        guard let run = cache.session.run,
              ["starting", "queued", "running"].contains(run.status) else { return false }
        return !cache.messages.contains { item in
            guard case .message(let message) = item else { return false }
            return message.role == "assistant" && message.runId == run.runId
        }
    }
    private func displayedPendingCommands(for sessionId: String) -> [RemotePendingCommand] {
        viewModel.pendingCommands(for: sessionId).filter { command in
            command.request.type != .setPermissionPreset
                && !(command.request.type == .sendMessage && !command.status.isTerminal)
        }
    }
    private func continuationHasTerminalRun(_ continuation: RemoteOptimisticContinuation,
                                            in cache: RemoteSessionCache) -> Bool {
        continuation.hasTerminalRun(cache.session.run, messages: cache.messages)
    }

    private func reconcileOptimisticContinuation(in cache: RemoteSessionCache) {
        guard var continuation = matchingOptimisticContinuation else { return }
        // Persist any runId discovered from pendingCommands or matched messages
        // so clearing the pending command can never drop run correlation.
        let discoveredRunId = continuation.effectiveRunId(in: cache.messages) ?? continuation.runId
        if let discoveredRunId, optimisticContinuation?.runId != discoveredRunId {
            optimisticContinuation?.runId = discoveredRunId
            continuation.runId = discoveredRunId
        }
        if let commandId = continuation.commandId,
           let command = viewModel.pendingCommands[commandId],
           command.status == .rejected || command.status == .expired {
            optimisticContinuation = nil
            continuationRefreshKey = nil
            reportAttachmentError(title: L10n.source("消息未发送"), message: commandStatus(command))
            return
        }
        let terminal = continuationHasTerminalRun(continuation, in: cache)
        if continuation.canRetire(run: cache.session.run, messages: cache.messages) {
            os_log("Remote continuation placeholder cleared; reason=%{public}@ run=%{public}@",
                   log: AppLog.renderer, type: .info, terminal ? "terminal_run" : "response",
                   String((continuation.runId ?? cache.session.run?.runId ?? "none").prefix(8)))
            optimisticContinuation = nil
            continuationRefreshKey = nil
            return
        }
        // When a response or terminal run arrives before the user message is
        // projected, schedule a bounded snapshot refresh to reconcile promptly.
        let hasMatchedOrOrphanResponse = continuation.hasResponse(in: cache.messages)
            || continuation.placementResponseMessageID(in: cache.messages) != nil
        if continuation.projectedUser(in: cache.messages) == nil,
           hasMatchedOrOrphanResponse || terminal || cache.messages.contains(where: continuation.deferredUntilUser) {
            let key = "\(continuation.id.uuidString):\(cache.lastAppliedSeq)"
            if continuationRefreshKey != key {
                continuationRefreshKey = key
                DiagnosticLog.record(
                    "continuation_awaiting_user session=\(cache.session.sessionId.prefix(8)) has_cmd=\(continuation.commandId != nil) has_run=\(continuation.runId != nil) has_response=\(hasMatchedOrOrphanResponse) terminal=\(terminal)",
                    category: .remote
                )
                viewModel.requestProjectionRefreshIfNeeded(sessionId: cache.session.sessionId)
            }
        }
    }
    private func conversationScrollToken(_ cache: RemoteSessionCache) -> String {
        let latest = cache.messages.max { left, right in
            RemoteDecimalString.compare(left.displayOrdinal, right.displayOrdinal) == .orderedAscending
        }
        let pending = viewModel.pendingCommands(for: cache.session.sessionId)
            .filter { $0.request.type != .setPermissionPreset }
            .map { "\($0.commandId):\($0.status.rawValue)" }
            .joined(separator: ",")
        return [
            latest?.id ?? "none", latest?.revision ?? "0",
            String(cache.messages.count),
            matchingOptimisticContinuation.map { continuation in
                if continuation.canRetire(run: cache.session.run, messages: cache.messages) {
                    return "reconciled"
                }
                if continuation.placementResponseMessageID(in: cache.messages) != nil {
                    return "placed_before_response"
                }
                return "awaiting_projection"
            } ?? "none",
            cache.session.run?.runId ?? "none", cache.session.run?.status ?? "idle",
            localModelChanges.notices.map { $0.id.uuidString }.joined(separator: ","),
            modelChangeTipID?.uuidString ?? "no_tip",
            pending, optimisticContinuation?.id.uuidString ?? "none",
            optimisticContinuation?.commandId ?? "none",
            matchingOptimisticContinuation.flatMap { $0.effectiveRunId(in: cache.messages) } ?? "none"
        ].joined(separator: "|")
    }
    private func optimisticUserMessage(
        _ optimistic: RemoteSessionsViewModel.OptimisticCreateState
    ) -> some View {
        let trimmed = optimistic.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayText = trimmed.isEmpty
            ? L10n.source("已添加 %lld 个附件", optimistic.attachmentCount)
            : trimmed
        return ConversationUserBubble(onCopy: trimmed.isEmpty ? nil : { copyUserMessageText(trimmed) }) {
            ConversationUserMessageText(source: displayText)
            if optimistic.attachmentCount > 0 && !trimmed.isEmpty {
                RemoteIconText(
                    L10n.source("%lld 个附件", optimistic.attachmentCount),
                    icon: .paperclip
                )
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
    }
    private var optimisticAssistantLoading: some View {
        let uploadStatus: String? = {
            if let status = viewModel.inputPreparationStatus, status.contains("%") {
                return status
            }
            return nil
        }()
        return RemoteActiveProcessIndicator(
            statusOverride: activityInterruptionMessage.map { L10n.source($0) } ?? uploadStatus ?? optimisticCreateDeliveryLabel,
            hasContent: false,
            animating: allowsLiveActivity,
            rotatesThinkingPhases: true,
            awaitingRunStart: matchingOptimisticCreate?.commandId == nil,
            awaitingRunStartLabel: L10n.source("正在创建会话…"),
            enablesLongWaitHint: true,
            progressFingerprint: activityProgressSignature
        )
    }
    private func optimisticContinuationUserMessage(
        _ continuation: RemoteOptimisticContinuation
    ) -> some View {
        let trimmed = continuation.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayText = trimmed.isEmpty
            ? L10n.source("已添加 %lld 个附件", continuation.attachmentCount)
            : trimmed
        return ConversationUserBubble(onCopy: trimmed.isEmpty ? nil : { copyUserMessageText(trimmed) }) {
            ConversationUserMessageText(source: displayText)
            if continuation.attachmentCount > 0 && !trimmed.isEmpty {
                RemoteIconText(
                    L10n.source("%lld 个附件", continuation.attachmentCount),
                    icon: .paperclip
                )
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
    }
    private var continuationAssistantLoading: some View {
        RemoteActiveProcessIndicator(
            statusOverride: activityInterruptionMessage.map { L10n.source($0) },
            hasContent: false,
            animating: allowsLiveActivity,
            rotatesThinkingPhases: true,
            enablesLongWaitHint: true,
            progressFingerprint: activityProgressSignature
        )
    }
    private func messageTopSpacing(_ item: RemoteMessageItem) -> CGFloat {
        guard case .message(let message) = item else { return 10 }
        return ConversationMessageSpacing.top(role: message.role)
    }
    private func messageBottomSpacing(_ item: RemoteMessageItem) -> CGFloat {
        guard case .message(let message) = item else { return 10 }
        return ConversationMessageSpacing.bottom(role: message.role)
    }
    private func isToolOnly(_ message: RemoteMessage) -> Bool {
        !message.blocks.isEmpty && message.blocks.allSatisfy { $0.type == "tool" }
    }
    private func foldableResponses(_ entries: [RemoteConversationEntry]) -> [String: String] {
        var result: [String: String] = [:]
        var newer = 0
        var candidate: String?
        for entry in entries.reversed() {
            switch entry {
            case .response(let items, let files):
                candidate = files.isEmpty && RemoteResponseFolding.canFold(items, newerReplies: newer) ? entry.id : nil
                newer += 1
            case .message(.message(let question), _) where question.role == "user":
                if let candidate { result[candidate] = String(question.preview.prefix(70)) }
                candidate = nil
            case .modelChange: break
            default: candidate = nil
            }
        }
        return result
    }

    private func conversationEntries(_ cache: RemoteSessionCache) -> [RemoteConversationEntry] {
        let responseID = matchingOptimisticContinuation?.placementResponseMessageID(in: cache.messages)
        let displayedMessages = matchingOptimisticContinuation?.messagesForDisplay(cache.messages) ?? cache.messages
        let groupedMessages = RemoteActivityTimingStore.groups(displayedMessages, startingResponseAt: responseID)
        let manifests = RemoteConversationArtifacts.manifestsByMessage(
            viewModel.supportsArtifactDownload(for: cache.session) ? viewModel.artifacts : [],
            sessionId: cache.session.sessionId
        )
        let entries = groupedMessages.map { items -> RemoteConversationEntry in
            let artifacts = RemoteConversationArtifacts.blocks(in: items, manifestsByMessage: manifests)
            // Keep the response row and its expansion state stable as thinking
            // fragments are appended to the same assistant response.
            let isUser: Bool
            if case .message(let value) = items[0] { isUser = value.role == "user" }
            else { isUser = true }
            let conversation: RemoteConversationEntry = isUser
                ? .message(items[0], artifacts)
                : .response(items, artifacts)
            return conversation
        }
        var result: [RemoteConversationEntry] = []
        var remaining = localModelChanges.notices[...]
        for entry in entries {
            while let notice = remaining.first, let ordinal = entry.firstOrdinal,
                  RemoteDecimalString.compare(notice.afterOrdinal, ordinal) == .orderedAscending {
                result.append(.modelChange(notice))
                remaining.removeFirst()
            }
            result.append(entry)
        }
        result.append(contentsOf: remaining.map { .modelChange($0) })
        if let optimistic = matchingOptimisticCreate, !cacheContainsUserMessage(cache) {
            if let firstResponseIndex = result.firstIndex(where: {
                if case .response = $0 { return true }
                return false
            }) {
                result.insert(.optimisticCreate(optimistic), at: firstResponseIndex)
            } else {
                result.append(.optimisticCreate(optimistic))
            }
        }
        if let continuation = matchingOptimisticContinuation,
           !cacheContainsOptimisticUserMessage(cache, continuation: continuation) {
            if let responseID,
               let responseIndex = result.firstIndex(where: { $0.messageIDs.contains(responseID) }) {
                result.insert(.optimisticContinuation(continuation), at: responseIndex)
            } else {
                result.append(.optimisticContinuation(continuation))
            }
        }
        return result
    }

    private func recordModelChange(_ previous: RemoteLocalModelChanges.Selection,
                                   _ next: RemoteLocalModelChanges.Selection) {
        guard let cache = viewModel.detail, cache.session.sessionId == session.sessionId,
              let ordinal = cache.messages.map(\.displayOrdinal).max(by: {
                  RemoteDecimalString.compare($0, $1) == .orderedAscending
              }) else { return }
        let latestUserID = RemoteActivityPresentation.latestUserMessage(in: cache.messages)?.messageId
        let id = localModelChanges.record(previous: previous, next: next,
                                          afterOrdinal: ordinal, latestUserID: latestUserID)
        // No-op selections must not reopen an existing tip.
        guard !previous.matches(next) else { return }
        modelChangeTipID = id
        if let id {
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                guard modelChangeTipID == id else { return }
                modelChangeTipID = nil
            }
        }
        transcriptLayoutRevision &+= 1
    }
}

private struct RemoteModelChangeNotice: View {
    let previousName: String
    let nextName: String
    let showsExplanation: Bool
    let dismiss: () -> Void
    @State private var showsHint = false

    @ViewBuilder private var infoButton: some View {
        let hint = L10n.text("remote.model.change.hint")
        let button = Button {
            showsHint = true
        } label: {
            LobsterIcon(.infoCircle, size: 14)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(hint))
        .accessibilityIdentifier("remote.model.change.info")

        if #available(iOS 16.4, *) {
            button.popover(isPresented: $showsHint, arrowEdge: .bottom) {
                Text(hint)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 280)
                    .padding()
                    .presentationCompactAdaptation(.popover)
            }
        } else {
            button.alert(L10n.text("remote.model.change.pending", previousName, nextName), isPresented: $showsHint) {
                Button(L10n.text("common.confirm"), role: .cancel) {}
            } message: {
                Text(hint)
            }
        }
    }

    var body: some View {
        VStack(spacing: 10) {
            if showsExplanation {
                HStack(alignment: .top, spacing: 10) {
                    LobsterIcon(.infoCircle, size: 17)
                        .foregroundColor(LobsterTheme.Colors.accent)
                        .frame(width: 28, height: 28)
                        .background(LobsterTheme.Colors.accent.opacity(0.08))
                        .clipShape(Circle())
                        .padding(.top, 8)
                    Text(L10n.text("remote.model.change.warning"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                    Button(action: dismiss) {
                        LobsterIcon(.close, size: 14)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(L10n.source("关闭")))
                }
                .padding(.leading, 14)
                .padding(.trailing, 4)
                .padding(.top, 6)
                .padding(.bottom, 14)
                .background(RemoteModelTipShape().fill(LobsterTheme.Colors.elevatedSurface))
                .overlay(RemoteModelTipShape().stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 1))
                .shadow(color: .black.opacity(0.06), radius: 8, y: 3)
                .accessibilityIdentifier("remote.model.change.tip")
            }
            HStack(spacing: 8) {
                Rectangle().fill(LobsterTheme.Colors.subtleBorder)
                    .frame(minWidth: 12, maxWidth: 28, maxHeight: 1)
                    .accessibilityHidden(true)
                Text(L10n.text("remote.model.change.pending", previousName, nextName))
                    .lobsterFont(.caption)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                infoButton
                    .padding(.horizontal, -15)
                    .padding(.vertical, -8)
                Rectangle().fill(LobsterTheme.Colors.subtleBorder)
                    .frame(minWidth: 12, maxWidth: 28, maxHeight: 1)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 28)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct RemoteModelTipShape: Shape {
    func path(in rect: CGRect) -> Path {
        let r: CGFloat = 12
        let bottom = rect.maxY - 7
        return Path { p in
            p.move(to: CGPoint(x: r, y: 0))
            p.addLine(to: CGPoint(x: rect.maxX - r, y: 0))
            p.addQuadCurve(to: CGPoint(x: rect.maxX, y: r), control: CGPoint(x: rect.maxX, y: 0))
            p.addLine(to: CGPoint(x: rect.maxX, y: bottom - r))
            p.addQuadCurve(to: CGPoint(x: rect.maxX - r, y: bottom), control: CGPoint(x: rect.maxX, y: bottom))
            p.addLine(to: CGPoint(x: rect.midX + 7, y: bottom))
            p.addLine(to: CGPoint(x: rect.midX, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.midX - 7, y: bottom))
            p.addLine(to: CGPoint(x: r, y: bottom))
            p.addQuadCurve(to: CGPoint(x: 0, y: bottom - r), control: CGPoint(x: 0, y: bottom))
            p.addLine(to: CGPoint(x: 0, y: r))
            p.addQuadCurve(to: CGPoint(x: r, y: 0), control: .zero)
            p.closeSubpath()
        }
    }
}

private struct RemoteSessionModelPicker: View {
    private struct PendingSwitch: Identifiable {
        let id = UUID()
        let cached: RemoteLocalModelChanges.Selection
        let next: RemoteLocalModelChanges.Selection
    }

    @ObservedObject var viewModel: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    let session: RemoteSessionSummary
    let modelChanges: RemoteLocalModelChanges
    let dismiss: () -> Void
    let didSelect: (RemoteLocalModelChanges.Selection, RemoteLocalModelChanges.Selection) -> Void
    @AppStorage("lobsterai.skip-model-switch-confirm") private var skipConfirmation = false
    @State private var pendingSwitch: PendingSwitch?
    @State private var dontAskAgain = false
    @State private var selectedSource: RemoteModelSource
    @State private var draftModelKey: String
    @State private var draftThinkingLevels: [String: String]
    @State private var lastEnabledThinkingLevels: [String: String] = [:]

    init(
        viewModel: RemoteSessionsViewModel, device: RemoteDesktopDevice,
        session: RemoteSessionSummary, modelChanges: RemoteLocalModelChanges, dismiss: @escaping () -> Void,
        didSelect: @escaping (RemoteLocalModelChanges.Selection, RemoteLocalModelChanges.Selection) -> Void
    ) {
        self.viewModel = viewModel
        self.device = device
        self.session = session
        self.modelChanges = modelChanges
        self.dismiss = dismiss
        self.didSelect = didSelect
        let selectedKey = viewModel.selectedSessionModelKey(sessionId: session.sessionId)
        let models = viewModel.availableModels(on: device)
        let selectedModel = RemoteInputModelSelection.effectiveSessionModel(
            selectedKey: selectedKey, sessionModel: session.inputModel, models: models
        )
        _selectedSource = State(initialValue: selectedModel?.source ?? .subscription)
        _draftModelKey = State(initialValue: selectedKey)
        let selectedThinking = selectedKey == "__keep_session__"
            ? session.inputModel?.thinkingLevel
            : viewModel.selectedSessionThinking[session.sessionId]
        let thinkingKey = selectedModel?.id ?? selectedKey
        _draftThinkingLevels = State(
            initialValue: selectedThinking.map { [thinkingKey: $0] } ?? [:]
        )
    }

    var body: some View {
        RemoteModelPickerView(
            context: .session,
            models: models,
            selectedSource: $selectedSource,
            defaultChoice: nil,
            isSelected: isSelected(modelKey:),
            selectModel: selectModel,
            thinkingEnabledBinding: thinkingEnabledBinding(for:),
            effectiveThinkingLevel: effectiveThinkingLevel(for:),
            selectThinking: selectThinking(_:for:),
            done: requestSwitch,
            canConfirm: draftModelKey == "__keep_session__" || models.contains(where: { $0.id == draftModelKey && $0.available })
        )
        .lobsterAlert(item: $pendingSwitch) { change in
            var alert = LobsterAlert(
                title: Text(L10n.text("remote.model.switch.title")),
                message: Text(L10n.text("remote.model.switch.message", change.cached.name, change.next.name)),
                primaryButton: .default(Text(L10n.text("remote.model.switch.confirm"))) {
                    commitAndDismiss(rememberChoice: dontAskAgain)
                },
                secondaryButton: .cancel(action: dismiss)
            )
            alert.usesLeadingTextAlignment = true
            alert.checkbox = (Text(L10n.text("remote.model.switch.skip")), $dontAskAgain)
            return alert
        }
    }

    private var models: [RemoteModelCatalogItem] { viewModel.modelPickerItems(on: device) }

    private func thinkingEnabledBinding(for model: RemoteModelCatalogItem) -> Binding<Bool> {
        Binding(
            get: { self.thinkingEnabled(for: model) },
            set: { enabled in
                if enabled {
                    let restored = self.lastEnabledThinkingLevels[model.id].flatMap {
                        model.thinking.enabledOptions.contains($0) ? $0 : nil
                    }
                    guard let level = restored ?? model.thinking.preferredEnabledLevel else { return }
                    self.selectThinking(level, for: model)
                } else {
                    if let level = self.effectiveThinkingLevel(for: model), level != "off" {
                        self.lastEnabledThinkingLevels[model.id] = level
                    }
                    self.selectThinking("off", for: model)
                }
            }
        )
    }

    private func effectiveThinkingLevel(for model: RemoteModelCatalogItem) -> String? {
        model.thinking.effectiveLevel(selected: draftThinkingLevels[model.id])
    }

    private func thinkingEnabled(for model: RemoteModelCatalogItem) -> Bool {
        effectiveThinkingLevel(for: model) != "off"
    }

    private func isSelected(modelKey: String) -> Bool {
        if pendingSwitch != nil {
            return viewModel.effectiveSessionModel(for: session, on: device)?.id == modelKey
        }
        if draftModelKey == modelKey { return true }
        guard draftModelKey == "__keep_session__" else { return false }
        return RemoteInputModelSelection.effectiveSessionModel(
            selectedKey: draftModelKey, sessionModel: session.inputModel, models: models
        )?.id == modelKey
    }

    private func selectModel(_ key: String) {
        guard key == "__keep_session__" || models.contains(where: { $0.id == key && $0.available }) else { return }
        draftModelKey = key
    }

    private func selectThinking(_ level: String, for model: RemoteModelCatalogItem) {
        selectModel(model.id)
        if level != "off" { lastEnabledThinkingLevels[model.id] = level }
        draftThinkingLevels[model.id] = level
    }

    private func selection(for key: String) -> RemoteLocalModelChanges.Selection? {
        if key == "__keep_session__", let input = session.inputModel {
            return .init(modelRef: input.modelRef, source: input.source, name: input.displayName)
        }
        guard let model = models.first(where: { $0.id == key && $0.available }) else { return nil }
        return .init(modelRef: model.modelRef, source: model.source.rawValue, name: model.displayName)
    }

    private func requestSwitch() {
        if !skipConfirmation, let cache = viewModel.detail, cache.session.sessionId == session.sessionId,
           viewModel.effectiveSessionModel(for: session, on: device) != nil,
           let previous = selection(for: viewModel.selectedSessionModelKey(sessionId: session.sessionId)),
           let next = selection(for: draftModelKey),
           let cached = modelChanges.cachedModelRequiringConfirmation(
               previous: previous, next: next,
               latestUserID: RemoteActivityPresentation.latestUserMessage(in: cache.messages)?.messageId,
               hasEarlierMessages: cache.messagesBeforeCursor != nil
           ) {
            pendingSwitch = PendingSwitch(cached: cached, next: next)
            return
        }
        commitAndDismiss(rememberChoice: false)
    }

    private func commitAndDismiss(rememberChoice: Bool) {
        guard draftModelKey == "__keep_session__" || viewModel.availableModels(on: device).contains(where: { $0.id == draftModelKey }) else { return }
        if rememberChoice { skipConfirmation = true }
        let previous = selection(for: viewModel.selectedSessionModelKey(sessionId: session.sessionId))
        let next = selection(for: draftModelKey)
        viewModel.selectSessionModel(draftModelKey, sessionId: session.sessionId, device: device)
        if draftModelKey != "__keep_session__", let level = draftThinkingLevels[draftModelKey] {
            viewModel.selectSessionThinking(level, sessionId: session.sessionId, device: device)
        }
        if let previous, let next { didSelect(previous, next) }
        dismiss()
    }
}

struct ConversationArtifactListItem: Identifiable {
    let id: String
    let name: String
    let size: Int64?
    let ready: Bool
    let canOpen: Bool
    var isPreviewOnly = false
    let fetch: (_ preview: Bool, _ completion: @escaping (Result<ConversationArtifactPreviewItem, Error>) -> Void) -> Void
}

struct ConversationArtifactListSheet: View {
    var analyticsEntry = "computer_list"
    @Environment(\.lobsterDuoEnabled) private var duo
    let items: [ConversationArtifactListItem]
    let loading: Bool
    let loadingDetail: Bool
    let hasMore: Bool
    var pageFailed = false
    var busy = false
    let loadMore: () -> Void
    let close: () -> Void
    let isPresented: () -> Bool
    let openPreview: (ConversationArtifactPreviewItem) -> Void
    private struct OpenRequest {
        let analytics: AnalyticsUserAction
        let fileID: String
        let token = UUID()
    }

    @State private var activeRequest: OpenRequest?
    @State private var export: RemoteArtifactExport?
    @State private var exportDirectory: URL?
    @State private var errorMessage: String?

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .bottom) {
                LobsterTheme.Colors.overlay
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture(perform: dismiss)
                    .accessibilityHidden(true)
                sheetContent
                    .frame(height: min(proxy.size.height * 0.68, 680))
                    .frame(maxWidth: .infinity)
                    .lobsterModalSurface(cornerRadius: 26)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .edgesIgnoringSafeArea(.bottom)
        }
        .accessibilityAction(.escape, dismiss)
        .transition(.opacity)
        .zIndex(50)
        .onDisappear { activeRequest = nil }
    }

    private func dismiss() {
        activeRequest = nil
        close()
    }

    private var sheetContent: some View {
        VStack(spacing: 0) {
            HStack {
                Text(L10n.source("产物"))
                    .lobsterFont(.sectionTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                Spacer()
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .lobsterFont(size: 18, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .accessibility(label: Text(L10n.source("关闭")))
            }
            .padding(.leading, 20)
            .padding(.trailing, 12)
            .padding(.top, 12)
            .padding(.bottom, 8)

            if items.isEmpty && !loading && !loadingDetail && !hasMore {
                Text(L10n.source("暂无产物"))
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(.horizontal, 16)
            } else {
                artifactList
            }
        }
        .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity)
        .frame(maxWidth: .infinity)
        .background(LobsterTheme.Colors.modalSurface)
        .sheet(item: $export, onDismiss: {
            if let directory = exportDirectory {
                try? FileManager.default.removeItem(at: directory)
                exportDirectory = nil
            }
        }) { item in
            FileShareSheet(item: item.url) { export = nil }
        }
        .lobsterAlert(isPresented: Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )) {
            LobsterAlert(
                title: Text(L10n.source("无法打开产物")),
                message: Text(errorMessage ?? ""),
                dismissButton: .default(Text(L10n.source("知道了")))
            )
        }
    }

    private var artifactList: some View {
        ScrollView {
            VStack(spacing: 12) {
                if items.isEmpty {
                    if loading || loadingDetail {
                        VStack(spacing: LobsterTheme.Spacing.small) {
                            LobsterActivityIndicator()
                            Text(L10n.source("正在加载…"))
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                        }
                    }
                } else {
                    ForEach(items) { artifact in
                        artifactRow(artifact)
                    }
                }

                if hasMore {
                    Button(action: loadMore) {
                        if loading {
                            LobsterActivityIndicator()
                        } else {
                            Text(L10n.source(pageFailed ? "加载失败，点击重试" : "加载更多"))
                        }
                    }
                    .disabled(loading)
                    .padding(.vertical, 16)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 16)
            .padding(.bottom, 20)
        }
    }

    private func artifactRow(_ artifact: ConversationArtifactListItem) -> some View {
        let available = artifact.canOpen && !busy
        return HStack(spacing: 12) {
            Button(action: { open(artifact, exporting: false) }) {
                HStack(spacing: 12) {
                    ArtifactFileIconTile(fileName: artifact.name)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(verbatim: artifact.name)
                            .lobsterFont(size: 15, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(verbatim: subtitle(for: artifact))
                            .lobsterFont(size: 12.5, weight: .regular)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .monospacedDigit()
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .disabled(!available || activeRequest != nil)
            if activeRequest?.fileID == artifact.id {
                LobsterActivityIndicator(size: 16)
                    .frame(width: 40, height: 40)
            } else {
                Button(action: { open(artifact, exporting: true) }) {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 15, weight: .medium))
                        .frame(width: 40, height: 40)
                        .contentShape(Rectangle())
                }
                .disabled(!available || activeRequest != nil)
                .accessibility(label: Text(L10n.source("下载或分享")))
            }
        }
        .foregroundColor(LobsterTheme.Colors.supportingIcon)
        .buttonStyle(PlainButtonStyle())
        .padding(.horizontal, 12)
        .padding(.vertical, 11)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(LobsterTheme.Colors.elevatedSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
        )
    }

    private func subtitle(for artifact: ConversationArtifactListItem) -> String {
        let descriptor = ConversationArtifactDescriptor.describe(fileName: artifact.name)
        guard artifact.ready else {
            return descriptor.subtitle(statusText: L10n.text("artifact.status.unavailable"))
        }
        return artifact.isPreviewOnly ? L10n.text("artifact.preview.copyOnly") : descriptor.subtitle(sizeBytes: artifact.size)
    }

    private func open(_ artifact: ConversationArtifactListItem, exporting: Bool) {
        guard isPresented(), activeRequest == nil else { return }
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: exporting ? "export" : "preview",
            .page: "artifacts", .entry: analyticsEntry, .resourceSource: "artifact"])
        let request = OpenRequest(analytics: analytics, fileID: artifact.id)
        activeRequest = request
        artifact.fetch(!exporting) { result in
            guard isPresented(), activeRequest?.token == request.token else { analytics.finish(outcome: "cancelled"); return }
            switch result {
            case .failure(let error):
                analytics.fail(error)
                activeRequest = nil
                errorMessage = error.localizedDescription
            case .success(let file):
                let url = file.url
                if exporting {
                    prepareExport(file, request: request)
                } else {
                    let mode = file.descriptor.previewMode
                    let supported: Bool = {
                        switch mode {
                        case .markdown, .code, .html, .image: return true
                        case .quickLook: return QLPreviewController.canPreview(url as NSURL)
                        case .exportOnly: return false
                        }
                    }()
                    DiagnosticLog.record("artifact_preview source=list supported=\(supported) extension=\(DiagnosticLog.artifactField(url.pathExtension.lowercased()))", category: .remote)
                    activeRequest = nil
                    analytics.finish(outcome: "ready")
                    openPreview(file)
                }
            }
        }
    }

    private func prepareExport(_ file: ConversationArtifactPreviewItem, request: OpenRequest) {
        file.prepareExport { result in
            guard isPresented(), activeRequest?.token == request.token else {
                request.analytics.finish(outcome: "cancelled")
                if case .success(let prepared) = result { try? FileManager.default.removeItem(at: prepared.directory) }
                return
            }
            request.analytics.finish(result, success: "ready")
            activeRequest = nil
            switch result {
            case .success(let prepared):
                exportDirectory = prepared.directory
                export = RemoteArtifactExport(url: prepared.url)
            case .failure(let error):
                errorMessage = error.localizedDescription
            }
        }
    }
}

private struct RemoteArtifactExport: Identifiable {
    let id = UUID()
    let url: URL
}

private struct RemoteResponseToggle: View {
    @Environment(\.remoteProcessExpansionChanged) private var expansionChanged
    let prompt: String
    let expanded: Bool
    let toggle: () -> Void

    var body: some View {
        Button {
            expansionChanged(!expanded)
            toggle()
        } label: {
            Label {
                Text(verbatim: L10n.text(expanded ? "remote.reply.collapse" : "remote.reply.expand") + "  " + prompt)
                    .lineLimit(1).lobsterFont(.secondaryBody)
            } icon: { Image(systemName: expanded ? "chevron.up" : "chevron.down") }
        }
    }
}

private enum RemoteConversationEntry: Identifiable {
    case modelChange(RemoteLocalModelChanges.Notice)
    case message(RemoteMessageItem, [RemoteContentBlock])
    case response([RemoteMessageItem], [RemoteContentBlock])
    case optimisticCreate(RemoteSessionsViewModel.OptimisticCreateState)
    case optimisticContinuation(RemoteOptimisticContinuation)

    var firstOrdinal: String? {
        switch self {
        case .message(let item, _): return item.displayOrdinal
        case .response(let items, _): return items.first?.displayOrdinal
        case .modelChange, .optimisticCreate, .optimisticContinuation: return nil
        }
    }

    var messageIDs: [String] {
        switch self {
        case .modelChange, .optimisticCreate, .optimisticContinuation: return []
        case .message(let item, _): return [item.id]
        case .response(let items, _): return items.map(\.id)
        }
    }

    var id: String {
        switch self {
        case .modelChange(let notice): return "model-change:\(notice.id)"
        case .message(let item, _): return "message:\(item.id)"
        case .response(let items, _):
            return "response:\(items.first?.id ?? "empty")"
        case .optimisticCreate:
            return "optimistic-create"
        case .optimisticContinuation(let continuation):
            return "optimistic-continuation:\(continuation.id.uuidString)"
        }
    }
}

struct RemoteReadableText: View {
    let source: String
    let markdown: Bool
    var foregroundColor = LobsterTheme.Colors.conversationText
    var typography: LobsterTypography = .body
    var isStreaming = false
    var prefersSmoothReveal = false
    var revealID: String? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOverEnabled
    @ScaledMetric(relativeTo: .body) private var bodySize = LobsterTypography.body.pointSize
    @ScaledMetric(relativeTo: .body) private var secondarySize = LobsterTypography.secondaryBody.pointSize
    @ScaledMetric(relativeTo: .body) private var captionSize = LobsterTypography.caption.pointSize
    @State private var baseCount = 0
    @State private var targetCount = 0
    @State private var anchorDate = Date()
    @State private var revealDuration: TimeInterval = 0
    @State private var isAnimating = false
    @State private var settleWork: DispatchWorkItem?
    @State private var applicationActive = UIApplication.shared.applicationState == .active

    private var activeSize: CGFloat {
        switch typography {
        case .secondaryBody:
            return secondarySize
        case .caption:
            return captionSize
        default:
            return bodySize
        }
    }

    private var lineSpacing: CGFloat {
        switch typography {
        case .secondaryBody:
            return 4.5
        case .caption:
            return 2.5
        default:
            return 5.5
        }
    }

    private var shouldSmoothReveal: Bool {
        !reduceMotion && !voiceOverEnabled && applicationActive
            && (isStreaming || (prefersSmoothReveal && !RemoteMarkdownRevealTracker.hasCompleted(revealID)))
    }

    private func displayedSource(at now: Date) -> String {
        guard shouldSmoothReveal, isAnimating, targetCount > baseCount else { return source }
        let count = min(source.count, LobsterSmoothTextRevealMath.revealedCount(
            base: baseCount,
            target: targetCount,
            elapsed: now.timeIntervalSince(anchorDate),
            duration: revealDuration
        ))
        return count >= source.count ? source : String(source.prefix(count))
    }

    var body: some View {
        Group {
            if isAnimating && shouldSmoothReveal {
                TimelineView(.animation(minimumInterval: 1.0 / 60.0)) { context in
                    rendered(displayedSource(at: context.date))
                        .lineSpacing(lineSpacing)
                        .foregroundColor(foregroundColor)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if !markdown {
                ConversationSelectableTextView(
                    text: source,
                    font: typography.uiFont(at: activeSize),
                    textColor: UIColor(foregroundColor),
                    lineSpacing: lineSpacing
                )
            } else {
                rendered(source)
                    .lineSpacing(lineSpacing)
                    .foregroundColor(foregroundColor)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onAppear {
            applicationActive = UIApplication.shared.applicationState == .active
            finishImmediately(source.count)
        }
        .onChange(of: source.count) { next in
            syncTarget(next)
        }
        .onChange(of: isStreaming) { streaming in
            if !streaming { finishImmediately(source.count) }
        }
        .onDisappear {
            settleWork?.cancel()
            settleWork = nil
            if !isStreaming && isAnimating {
                RemoteMarkdownRevealTracker.markCompleted(revealID)
            }
            isAnimating = false
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            applicationActive = true
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            applicationActive = false
            finishImmediately(source.count)
        }
    }

    private func finishImmediately(_ total: Int) {
        settleWork?.cancel()
        settleWork = nil
        baseCount = total
        targetCount = total
        revealDuration = 0
        isAnimating = false
        if !isStreaming {
            RemoteMarkdownRevealTracker.markCompleted(revealID)
        }
    }

    private func syncTarget(_ nextTotal: Int) {
        settleWork?.cancel()
        settleWork = nil
        guard shouldSmoothReveal, nextTotal > 0 else {
            finishImmediately(nextTotal)
            return
        }
        let now = Date()
        let currentVisible: Int
        if nextTotal < baseCount {
            finishImmediately(nextTotal)
            return
        } else if isAnimating {
            currentVisible = min(nextTotal, LobsterSmoothTextRevealMath.revealedCount(
                base: baseCount,
                target: targetCount,
                elapsed: now.timeIntervalSince(anchorDate),
                duration: revealDuration
            ))
        } else {
            currentVisible = min(nextTotal, baseCount)
        }
        guard nextTotal > currentVisible else {
            finishImmediately(nextTotal)
            return
        }
        let duration = LobsterSmoothTextRevealMath.duration(forDelta: nextTotal - currentVisible, isStreaming: isStreaming)
        baseCount = currentVisible
        targetCount = nextTotal
        anchorDate = now
        revealDuration = duration
        isAnimating = true
        let work = DispatchWorkItem { [nextTotal] in
            if targetCount == nextTotal {
                finishImmediately(nextTotal)
            }
        }
        settleWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + duration + 0.05, execute: work)
    }

    private func rendered(_ value: String) -> Text {
        let lines = value.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        return lines.enumerated().reduce(Text("")) { result, entry in
            let line = styledLine(entry.element)
            return entry.offset == 0 ? line : result + Text("\n") + line
        }
    }

    private func styledLine(_ raw: String) -> Text {
        let baseFont = typography.font(at: activeSize)
        guard markdown else { return Text(raw).font(baseFont) }
        let depth = raw.prefix(while: { $0 == "#" }).count
        let heading = (1...3).contains(depth) && raw.dropFirst(depth).first == " "
        var value = heading ? String(raw.dropFirst(depth + 1)) : raw
        var font: Font = heading ? .system(size: activeSize * 1.06, weight: .semibold) : baseFont
        var weight: Font.Weight = heading ? .semibold : .regular
        if value.hasPrefix("- ") || value.hasPrefix("* ") {
            value = "• " + value.dropFirst(2)
            font = baseFont
            weight = .regular
        }
        return inline(value, font: font, weight: weight)
    }

    private func inline(_ value: String, font: Font, weight: Font.Weight) -> Text {
        var remainder = value[...]
        var output = Text("")
        while let opening = remainder.range(of: "**") {
            output = output + Text(String(remainder[..<opening.lowerBound])).font(font).fontWeight(weight)
            let afterOpening = remainder[opening.upperBound...]
            guard let closing = afterOpening.range(of: "**") else {
                return output + Text(String(remainder[opening.lowerBound...])).font(font).fontWeight(weight)
            }
            output = output + Text(String(afterOpening[..<closing.lowerBound])).font(font).fontWeight(.semibold)
            remainder = afterOpening[closing.upperBound...]
        }
        return output + Text(String(remainder)).font(font).fontWeight(weight)
    }
}

enum RemoteSessionLabels {
    static func sync(_ value: String) -> String {
        switch value {
        case "synced": return L10n.source("已同步")
        case "syncing": return L10n.source("同步中")
        case "failed": return L10n.source("同步异常")
        default: return L10n.source("同步状态未知")
        }
    }
    static func tool(_ value: String) -> String {
        switch value {
        case "waiting_user": return L10n.source("待回答")
        case "starting", "running": return L10n.source("执行中")
        case "succeeded": return L10n.source("已完成")
        case "failed": return L10n.source("执行失败")
        case "cancelled": return L10n.source("已取消")
        default: return L10n.source("状态更新中")
        }
    }
    static func time(_ value: String) -> String {
        guard let date = RemoteISO8601.date(from: value) else { return L10n.source("时间未知") }
        return RemoteSessionTimeFormatter.string(from: date)
    }
    static func messageTime(_ value: String) -> String {
        guard let date = RemoteISO8601.date(from: value) else { return L10n.source("时间未知") }
        let formatter = DateFormatter()
        formatter.locale = L10n.locale
        formatter.setLocalizedDateFormatFromTemplate("yMdHm")
        return formatter.string(from: date)
    }
}

extension View {
    @ViewBuilder
    func remoteSessionListRow() -> some View {
        let card = self
            .background(LobsterTheme.Colors.elevatedSurface)
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
            )
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .shadow(color: Color.black.opacity(0.025), radius: 5, x: 0, y: 2)

        if #available(iOS 15.0, *) {
            card
                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                .listRowBackground(LobsterTheme.Colors.surface)
                .listRowSeparator(.hidden)
        } else {
            card
                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                .listRowBackground(LobsterTheme.Colors.surface)
        }
    }

}

private struct RemoteIconText: View {
    let text: String
    let icon: LobsterIconName

    init(_ text: String, icon: LobsterIconName) {
        self.text = text
        self.icon = icon
    }

    var body: some View {
        HStack(alignment: .top, spacing: 5) {
            LobsterIcon(icon, size: 14)
                .padding(.top, 2)
            Text(text)
        }
    }
}

struct RemoteProcessNoticeLabel: View {
    let text: String
    let icon: LobsterIconName
    @ScaledMetric(relativeTo: .subheadline) private var iconSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var textSize = LobsterTypography.secondaryBody.pointSize

    var body: some View {
        HStack(alignment: .noticeTitleCenter, spacing: 7) {
            LobsterIcon(icon, size: iconSize)
                .alignmentGuide(.noticeTitleCenter) { $0[VerticalAlignment.center] }
            Text(verbatim: text)
                .lobsterFont(.secondaryBody)
                .alignmentGuide(.noticeTitleCenter) { dimensions in
                    dimensions[.firstTextBaseline]
                        - LobsterTypography.secondaryBody.uiFont(at: textSize).capHeight / 2
                }
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundColor(LobsterTheme.Colors.processText)
    }
}

struct RemoteLoadingView: View {
    let text: String

    var body: some View {
        HStack(spacing: LobsterTheme.Spacing.small) {
            LobsterActivityIndicator()
                .accessibilityHidden(true)
            Text(text)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.processText)
        }
    }
}

/// Use the same partition and completion gate for the conversation and UI tests.
private struct RemoteResponseProcessView<Content: View>: View {
    let presentation: RemoteResponseLayout.ProcessPresentation
    var title = L10n.source("执行过程")
    @ViewBuilder let content: ([RemoteResponseSection], Bool) -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if !presentation.folded.isEmpty {
                RemoteCompletedProcessView(title: title) {
                    content(presentation.folded, true)
                }
            }
            content(presentation.visible, false)
        }
    }
}

/// Rows keep one ForEach parent when they move out of the recent window, so
/// streaming updates and opening history do not reset another row's disclosure.
/// Matches desktop ActivityGroupBlock: live runs show their latest 5 work steps
/// with thoughts behind one "earlier steps" line; settled runs fold only when
/// they contain at least two non-thinking tool steps, expanding flush-left.
struct RemoteActivityWindowView<Entry: Identifiable, Row: View>: View where Entry.ID == String {
    let blocks: [Entry]
    let tools: [RemoteToolState]
    let isLive: Bool
    var scrollEarlierSteps = false
    let blockForEntry: (Entry) -> RemoteContentBlock
    @ViewBuilder let row: (Entry, @escaping (Bool) -> Void) -> Row
    @State private var earlierExpanded = false
    @State private var expandedRowIDs: Set<String> = []

    @State private var earlierHeight: CGFloat = 44

    private var window: RemoteResponseLayout.Window {
        let base = RemoteResponseLayout.window(blocks.map(blockForEntry), tools: tools,
                                               limit: RemoteResponseLayout.liveWindowSteps)
        let pinned = Set(blocks.indices.filter { expandedRowIDs.contains(blocks[$0].id) })
        let earlier = base.earlier.subtracting(pinned)
        let earlierStepCount = earlier.filter {
            !RemoteResponseLayout.isTransient(blockForEntry(blocks[$0])) && blockForEntry(blocks[$0]).type != "thinking"
        }.count
        return RemoteResponseLayout.Window(
            recent: base.recent.union(pinned),
            earlier: earlier,
            earlierStepCount: earlierStepCount
        )
    }

    var body: some View {
        Group {
            if isLive {
                let liveWindow = window
                let earlierIDs = Set(liveWindow.earlier.map { blocks[$0].id })
                VStack(alignment: .leading, spacing: 0) {
                    if liveWindow.earlierStepCount > 0 {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            var transaction = Transaction()
                            transaction.disablesAnimations = true
                            withTransaction(transaction) { earlierExpanded.toggle() }
                        } label: {
                            RemoteProcessRowLabel(title: earlierLabel(count: liveWindow.earlierStepCount), isExpanded: earlierExpanded)
                        }
                        .buttonStyle(PlainButtonStyle())
                        .accessibilityIdentifier("remote.activity.earlier")
                        .accessibilityValue(Text(L10n.text(earlierExpanded
                            ? "remote.error.expanded" : "remote.error.collapsed")))
                    }
                    if scrollEarlierSteps && earlierExpanded && !liveWindow.earlier.isEmpty {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(blocks.filter { earlierIDs.contains($0.id) }) { block in
                                    row(block) { _ in }
                                }
                            }
                            .background(GeometryReader { geometry in
                                Color.clear.onAppear { earlierHeight = geometry.size.height }
                                    .onChange(of: geometry.size.height) { earlierHeight = $0 }
                            })
                        }
                        .frame(height: min(earlierHeight, min(400, UIScreen.main.bounds.height / 2)))
                        .accessibilityIdentifier("cloud.activity.earlierSteps")
                    }
                    ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                        if (!scrollEarlierSteps && earlierExpanded && liveWindow.earlier.contains(index))
                            || liveWindow.recent.contains(index)
                            || expandedRowIDs.contains(block.id) {
                            activityRow(block)
                        }
                    }
                }
            } else {
                let ordinary = blocks.filter { !RemoteResponseLayout.requiresUserAction(blockForEntry($0), tools: tools) }
                let attention = blocks.filter { RemoteResponseLayout.requiresUserAction(blockForEntry($0), tools: tools) }
                let ordinaryBlocks = ordinary.map(blockForEntry)
                VStack(alignment: .leading, spacing: 0) {
                    if RemoteResponseLayout.shouldFoldActivityGroup(ordinaryBlocks) {
                        RemoteResponseActivityView(
                            header: RemoteActivityPresentation.groupHeader(blocks: ordinaryBlocks, tools: tools),
                            isLive: false,
                            icon: RemoteActivityPresentation.groupKind(blocks: ordinaryBlocks, tools: tools).icon,
                            hasError: RemoteActivityPresentation.groupHasEditError(blocks: ordinaryBlocks, tools: tools)
                        ) {
                            ForEach(ordinary) { activityRow($0) }
                        }
                    } else {
                        ForEach(ordinary) { activityRow($0) }
                    }
                    ForEach(attention) { activityRow($0) }
                }
            }
        }
    }

    private func activityRow(_ block: Entry) -> some View {
        row(block) { expanded in
            if expanded { expandedRowIDs.insert(block.id) }
            else { expandedRowIDs.remove(block.id) }
        }
    }

    private func earlierLabel(count: Int) -> String {
        if earlierExpanded {
            return L10n.text(count == 1 ? "remote.activity.hideEarlierOne" : "remote.activity.hideEarlierSteps", count)
        }
        return L10n.text(count == 1 ? "remote.activity.showEarlierOne" : "remote.activity.showEarlier", count)
    }
}

extension RemoteActivityPresentation.StepKind {
    var icon: LobsterIconName? {
        switch self {
        case .command: return .activityCommand
        case .read: return .activityRead
        case .edit: return .activityEdit
        case .search: return .activitySearch
        case .web: return .activityWeb
        case .media: return .activityMedia
        case .agent: return .activityAgent
        case .todo: return .activityTodo
        case .schedule: return .activitySchedule
        case .tool: return .activityTool
        case .thinking: return .activityThinking
        }
    }
}

/// Compact disclosure content with a full-width hit area on phone and iPad.
/// Mirrors desktop ActivityStepLine: keeps the leading step icon while live,
/// shimmers the label when active, and optionally displays a single-line
/// settled summary beside the label.
struct RemoteProcessRowLabel: View {
    let title: String
    var summary: String? = nil
    var icon: LobsterIconName? = nil
    var isLive = false
    var loading = false
    var isExpanded = false
    var hasError = false
    var diffStats: RemoteToolContentFormatter.DiffStats? = nil
    @ScaledMetric(relativeTo: .body) private var firstLineHeight: CGFloat = 20
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 14
    @ScaledMetric(relativeTo: .body) private var chevronSize: CGFloat = 12

    private var shimmers: Bool { isLive || loading }

    var body: some View {
        let hasSummary = summary?.isEmpty == false
        HStack(alignment: .center, spacing: 6) {
            if let icon = icon {
                LobsterIcon(icon, size: iconSize)
                    .foregroundColor(hasError ? LobsterTheme.Colors.notification : LobsterTheme.Colors.supportingIcon)
                    .frame(width: iconSize, height: firstLineHeight)
            } else if loading {
                LobsterActivityDot(color: LobsterTheme.Colors.activityIndicatorDot, size: 7.5, isActive: true)
                    .frame(width: iconSize, height: firstLineHeight)
            }
            if shimmers {
                LobsterShimmerText(text: title, font: .secondaryBody)
                    .fixedSize(horizontal: hasSummary, vertical: true)
            } else {
                Text(verbatim: title)
                    .monospacedDigit()
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: hasSummary, vertical: true)
            }
            if let summary, !summary.isEmpty {
                Circle()
                    .fill(LobsterTheme.Colors.processText.opacity(0.5))
                    .frame(width: 2.5, height: 2.5)
                    .accessibilityHidden(true)
                Text(verbatim: summary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .foregroundColor(LobsterTheme.Colors.processText.opacity(0.75))
                    .accessibilityIdentifier("remote.activity.stepSummary")
            }
            if let stats = diffStats {
                (Text(verbatim: "+\(stats.added)").foregroundColor(LobsterTheme.Colors.supporting)
                    + Text(verbatim: " -\(stats.removed)").foregroundColor(LobsterTheme.Colors.notification))
                    .lobsterFont(.caption)
                    .monospacedDigit()
                    .fixedSize()
                    .accessibilityIdentifier("remote.tool.diffStats")
            }
            LobsterIcon(.chevronRight, size: chevronSize)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                .rotationEffect(.degrees(isExpanded ? 90 : 0))
                .frame(width: chevronSize, height: firstLineHeight)
            Spacer(minLength: 0)
        }
        .lobsterFont(.secondaryBody)
        .foregroundColor(LobsterTheme.Colors.processText)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }
}

struct RemoteResponseActivityView<Content: View>: View {
    let header: String
    let isLive: Bool
    let icon: LobsterIconName?
    let hasError: Bool
    let content: Content
    @State private var isExpanded = false

    init(
        header: String,
        isLive: Bool,
        icon: LobsterIconName? = nil,
        hasError: Bool = false,
        @ViewBuilder content: () -> Content
    ) {
        self.header = header
        self.isLive = isLive
        self.icon = icon
        self.hasError = hasError
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: {
                LobsterHaptics.play(.selectionChanged)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded.toggle() }
            }) {
                RemoteProcessRowLabel(title: header, icon: icon, isLive: isLive, isExpanded: isExpanded, hasError: hasError)
            }
            .buttonStyle(PlainButtonStyle())
            .accessibilityIdentifier("remote.activity.group")
            .accessibilityValue(Text(L10n.text(isExpanded
                ? "remote.error.expanded" : "remote.error.collapsed")))

            if isExpanded {
                // Mirror desktop ActivityGroupBlock: expand flush-left without tree indentation
                // so thoughts and tool rows keep the same visual hierarchy.
                VStack(alignment: .leading, spacing: 0) { content }
            }
        }
    }
}

struct RemoteCompletedProcessView<Content: View>: View {
    @Environment(\.remoteProcessExpansionChanged) private var processExpansionChanged
    let title: String
    let content: Content
    @State private var isExpanded = false

    init(title: String = L10n.source("执行过程"), @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button(action: {
                LobsterHaptics.play(.selectionChanged)
                processExpansionChanged(!isExpanded)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded.toggle() }
            }) {
                RemoteProcessRowLabel(title: title, isExpanded: isExpanded)
            }
            .buttonStyle(PlainButtonStyle())
            .accessibilityIdentifier("remote.process.completed")
            .accessibilityValue(Text(L10n.text(isExpanded
                ? "remote.error.expanded" : "remote.error.collapsed")))
            if isExpanded {
                VStack(alignment: .leading, spacing: 2) {
                    content
                }
            }
        }
    }
}

/// Plan exhaustion is actionable account feedback, rather than a technical failure.
/// Superseded turns downgrade to a quiet inline notice so past exhaustion does not
/// read as a current blocker after the user has already recharged and continued.
struct RemoteCreditsExhaustedCard: View {
    var message: String? = nil
    var isHistorical = false
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.openPurchasePage) private var openPurchasePage
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.sizeCategory) private var sizeCategory

    private var usesInlineAction: Bool {
        horizontalSizeClass == .regular && !sizeCategory.isAccessibilityCategory
    }

    var body: some View {
        if isHistorical {
            HStack(alignment: .center, spacing: 7) {
                LobsterIcon(.pointsStack, size: 15)
                    .foregroundColor(LobsterTheme.Colors.creditGold)
                    .accessibilityHidden(true)
                Text(L10n.text("remote.credits.exhausted.title"))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.processText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(LobsterTheme.Colors.creditNoticeSurface)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(LobsterTheme.Colors.creditNoticeBorder, lineWidth: 0.75))
            .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            HStack(alignment: .top, spacing: 12) {
                LobsterIcon(.pointsStack, size: 26)
                    .foregroundColor(LobsterTheme.Colors.creditGold)
                    .frame(width: 44, height: 44)
                    .background(LobsterTheme.Colors.creditGoldSurface)
                    .clipShape(Circle())
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(L10n.text("remote.credits.exhausted.title"))
                            .lobsterFont(.cardTitle)
                            .foregroundColor(LobsterTheme.Colors.conversationText)
                        Text(message ?? L10n.text("remote.credits.exhausted.message"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.processText)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    if !usesInlineAction { purchaseButton }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if usesInlineAction { purchaseButton }
            }
            .padding(16)
            .frame(maxWidth: duo ? 600 : .infinity, alignment: .leading)
            .background(LobsterTheme.Colors.creditNoticeSurface)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(LobsterTheme.Colors.creditNoticeBorder, lineWidth: 0.75))
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var purchaseButton: some View {
        Button(action: openPurchasePage) {
            Text(L10n.text("remote.credits.purchase"))
                .lobsterFont(.cardTitle)
                .padding(.horizontal, 20)
                .frame(minHeight: 44)
                .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(RemoteCreditPurchaseButtonStyle())
    }
}

private struct RemoteCreditPurchaseButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundColor(LobsterTheme.Colors.primaryActionText)
            .background(LobsterTheme.Colors.primaryActionSurface)
            .clipShape(Capsule())
            .opacity(configuration.isPressed ? 0.75 : 1)
    }
}

/// Quiet, desktop-style error summary. Diagnostics remain available on demand.
private struct RemoteReplyErrorCard: View {
    let text: String
    @State private var isExpanded = false

    private var lines: [String] {
        text.components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    private func field(_ name: String) -> String? {
        lines.first(where: { $0.hasPrefix(name + ":") })
            .map { String($0.dropFirst(name.count + 1)).trimmingCharacters(in: .whitespaces) }
            .flatMap { $0.isEmpty ? nil : $0 }
    }

    private var title: String {
        guard let first = lines.first else { return L10n.source("执行出错") }
        // A diagnostics-only payload must not expose a machine field as its heading.
        let keys = ["provider", "model", "modelSource", "failoverReason",
                    "providerRuntimeFailureKind", "stopReason", "rawErrorMessage", "rawErrorPreview"]
        return keys.contains(where: { first.hasPrefix($0 + ":") })
            ? L10n.source("执行出错") : first
    }

    private var modelSummary: String? {
        let source = field("modelSource").map {
            $0 == "lobsterai-plan" ? L10n.text("remote.error.lobsterPlan") : $0
        }
        let parts = [field("model"), source].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var details: String {
        (lines.first == title ? Array(lines.dropFirst()) : lines).joined(separator: "\n")
    }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            LobsterIcon(.alertCircle, size: 16)
                .foregroundColor(LobsterTheme.Colors.processText)
                .padding(.top, 2)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .lobsterFont(.emphasis)
                    .foregroundColor(LobsterTheme.Colors.conversationText)
                    .fixedSize(horizontal: false, vertical: true)
                if let modelSummary = modelSummary {
                    Text(L10n.text("remote.error.model", modelSummary))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.processText)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !details.isEmpty {
                    Button(action: {
                        // Keep the List row resize and its contents in one layout update.
                        // An animated resize can move this control over the error title.
                        var transaction = Transaction()
                        transaction.disablesAnimations = true
                        withTransaction(transaction) { isExpanded.toggle() }
                    }) {
                        HStack(spacing: 4) {
                            LobsterIcon(.chevronRight, size: 14)
                                .rotationEffect(.degrees(isExpanded ? 90 : 0))
                                .accessibilityHidden(true)
                            Text(L10n.text("remote.error.details"))
                                .lobsterFont(.secondaryBody)
                            Spacer(minLength: 0)
                        }
                        .foregroundColor(LobsterTheme.Colors.processText)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PlainButtonStyle())
                    .accessibilityValue(Text(L10n.text(isExpanded
                        ? "remote.error.expanded" : "remote.error.collapsed")))
                    if isExpanded {
                        Text(details)
                            .lobsterFont(size: 13, design: .monospaced)
                            .foregroundColor(LobsterTheme.Colors.processText)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(LobsterTheme.Colors.surface)
                            .cornerRadius(LobsterTheme.Radius.control)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(12)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(RoundedRectangle(cornerRadius: LobsterTheme.Radius.panel))
        .overlay(RoundedRectangle(cornerRadius: LobsterTheme.Radius.panel)
            .stroke(LobsterTheme.Colors.composerBorder, lineWidth: 1))
        .accessibilityElement(children: .contain)
    }
}

struct ConversationThinkingStep<LoadStatus: View>: View {
    let text: String
    let isThinkingActive: Bool
    let onExpansionChanged: (Bool) -> Void
    @ViewBuilder let loadStatus: () -> LoadStatus
    @State private var isExpanded = false
    @ScaledMetric(relativeTo: .body) private var stepIconSize: CGFloat = 14

    var body: some View {
        let settledSummary = !isThinkingActive && !isExpanded
            ? RemoteActivityPresentation.thinkingFirstLineSummary(text)
            : nil
        let thinkingBody = RemoteActivityPresentation.stripLeadingThinkingSignature(text)
        let hasThinkingBody = thinkingBody.contains(where: { !$0.isWhitespace })

        VStack(alignment: .leading, spacing: 0) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded.toggle() }
            } label: {
                RemoteProcessRowLabel(
                    title: L10n.source("深度思考"),
                    summary: settledSummary,
                    icon: .activityThinking,
                    isLive: isThinkingActive,
                    isExpanded: isExpanded
                )
            }
            .buttonStyle(PlainButtonStyle())
            .accessibilityValue(Text(L10n.text(isExpanded
                ? "remote.error.expanded" : "remote.error.collapsed")))

            if !isExpanded && isThinkingActive && hasThinkingBody {
                SmoothLiveThinkingPreview(
                    cleanedText: thinkingBody,
                    foregroundColor: LobsterTheme.Colors.processText,
                    reservesTwoLines: false
                )
                .padding(.leading, stepIconSize + 6)
                .padding(.bottom, 8)
            }

            if isExpanded {
                VStack(alignment: .leading, spacing: 8) {
                    if hasThinkingBody {
                        Text(verbatim: thinkingBody)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.processText)
                            .lineSpacing(5)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    loadStatus()
                }
                .modifier(RemoteProcessContentStyle())
                .padding(.bottom, 8)
            }
        }
        .onChange(of: isExpanded) { onExpansionChanged($0) }
        .onChange(of: isThinkingActive) { active in
            if !active && isExpanded {
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded = false }
            }
        }
    }
}

private struct RemoteReplyBlockView: View {
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let block: RemoteContentBlock
    let responseArtifacts: [RemoteContentBlock]
    let responseMessageIDs: Set<String>
    let pairedToolOutput: RemoteResponseBlock?
    let toolState: RemoteToolState?
    let allowsToolActivity: Bool
    let sessionId: String
    let messageId: String
    let isThinkingActive: Bool
    let isNestedThinking: Bool
    let isHistoricalTurn: Bool
    let prefersSmoothReveal: Bool
    let onExpansionChanged: ((Bool) -> Void)?
    let onOpenArtifactLink: ((String) -> Void)?
    @State private var isExpanded: Bool
    @State private var previousThinkingActive: Bool
    @ScaledMetric(relativeTo: .body) private var stepIconSize: CGFloat = 14

    init(
        viewModel: RemoteSessionsViewModel,
        block: RemoteContentBlock,
        responseArtifacts: [RemoteContentBlock],
        responseMessageIDs: Set<String> = [],
        pairedToolOutput: RemoteResponseBlock?,
        toolState: RemoteToolState?,
        allowsToolActivity: Bool,
        sessionId: String,
        messageId: String,
        isThinkingActive: Bool,
        isNestedThinking: Bool = false,
        isHistoricalTurn: Bool = false,
        prefersSmoothReveal: Bool = false,
        onExpansionChanged: ((Bool) -> Void)? = nil,
        onOpenArtifactLink: ((String) -> Void)? = nil
    ) {
        self.viewModel = viewModel
        self.block = block
        self.responseArtifacts = responseArtifacts
        self.responseMessageIDs = responseMessageIDs
        self.pairedToolOutput = pairedToolOutput
        self.toolState = toolState
        self.allowsToolActivity = allowsToolActivity
        self.sessionId = sessionId
        self.messageId = messageId
        self.isThinkingActive = isThinkingActive
        self.isNestedThinking = isNestedThinking
        self.isHistoricalTurn = isHistoricalTurn
        self.prefersSmoothReveal = prefersSmoothReveal
        self.onExpansionChanged = onExpansionChanged
        self.onOpenArtifactLink = onOpenArtifactLink
        let initiallyExpanded = block.type == "thinking" && isThinkingActive && !isNestedThinking
        _isExpanded = State(initialValue: initiallyExpanded)
        _previousThinkingActive = State(initialValue: isThinkingActive)
    }

    var body: some View {
        Group {
            switch block.type {
            case "text": readable(markdown: false)
            case "markdown": readable(markdown: true)
            case "thinking":
                if isNestedThinking {
                    ConversationThinkingStep(text: resolvedText, isThinkingActive: isThinkingActive,
                                             onExpansionChanged: { onExpansionChanged?($0) }) { loadStatus }
                } else {
                    collapsible(title: isThinkingActive ? L10n.source("思考中") : L10n.source("深度思考"), markdown: true)
                }
            case "tool_input", "tool_output": toolCall
            case "notice":
                let notice = RemoteActivityPresentation.noticeText(resolvedText, display: block.display)
                if !notice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    RemoteProcessNoticeLabel(text: notice, icon: block.display?.kind == "context_compaction" ? .archive : .infoCircle)
                }
            case "error":
                if RemoteCreditExhaustion.matches(resolvedText) {
                    RemoteCreditsExhaustedCard(isHistorical: isHistoricalTurn)
                } else {
                    RemoteReplyErrorCard(text: resolvedText)
                }
            case "tool", "artifact", "attachment": EmptyView()
            default:
                RemoteIconText(L10n.source("暂不支持的内容类型"), icon: .helpSquare)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
        .onAppear {
            if block.contentRef != nil {
                viewModel.loadReplyContent(block, sessionId: sessionId, messageId: messageId)
            }
            if let output = pairedToolOutput, output.block.contentRef != nil {
                viewModel.loadReplyContent(
                    output.block, sessionId: sessionId, messageId: output.messageId
                )
            }
        }
        .onChange(of: isExpanded) { onExpansionChanged?($0) }
        .onReceive(Just(isThinkingActive)) { isActive in
            guard block.type == "thinking", !isNestedThinking, isActive != previousThinkingActive else { return }
            previousThinkingActive = isActive
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { isExpanded = isActive }
        }
    }

    @ViewBuilder private func readable(markdown: Bool) -> some View {
        if isNestedThinking {
            VStack(alignment: .leading, spacing: 6) {
                readableContent(markdown: markdown, isProcess: true)
            }
            .modifier(RemoteProcessContentStyle())
            .padding(.bottom, 6)
        } else {
            readableContent(markdown: markdown, isProcess: false)
        }
    }

    private var isMessageStreaming: Bool {
        guard !isHistoricalTurn, let detail = viewModel.detail, detail.session.sessionId == sessionId,
              let item = detail.messages.first(where: { $0.id == messageId }),
              case .message(let message) = item else { return false }
        return message.status == "streaming" && RemoteActivityPresentation.canAnimateReply(message, run: detail.session.run)
    }

    private var markdownArtifactLinkContext: RemoteMarkdownArtifactLinkContext {
        let supportsDownload = viewModel.detail.map { viewModel.supportsArtifactDownload(for: $0.session) } == true
        let turnMessageIDs = responseMessageIDs.union([messageId])
        var seen = Set<String>()
        var entries: [RemoteMarkdownArtifactLinkContext.Entry] = []

        for artifact in responseArtifacts {
            guard let id = artifact.artifactId ?? (artifact.name != nil ? artifact.id : nil),
                  let name = artifact.name, !name.isEmpty,
                  seen.insert(id).inserted else { continue }
            let manifest = RemoteArtifact.matchingManifest(for: artifact, sessionId: sessionId, in: viewModel.artifacts)
            let promoted = manifest.flatMap { $0.canPromotePlaceholder(artifact, inMessageIDs: turnMessageIDs) ? $0 : nil }
            let nonReadyManifestAvailability = manifest?.availability == "ready" ? nil : manifest?.availability
            let effectiveAvailability = promoted != nil
                ? "ready"
                : (artifact.availability == "ready" ? "ready" : (nonReadyManifestAvailability ?? artifact.availability))
            let effectiveReason = promoted != nil
                ? nil
                : (artifact.availability == "ready" ? artifact.reason : (manifest?.reason ?? artifact.reason))
            let availability = RemoteMarkdownArtifactLinkContext.Availability.remoteFile(
                effectiveAvailability, reason: effectiveReason, syncState: manifest?.syncState
            )
            let canOpen = supportsDownload && (
                promoted != nil
                    || (artifact.availability == "ready"
                        && artifact.artifactId != nil
                        && (artifact.referenceMode != "pinned" || artifact.artifactVersion != nil))
            )
            if let manifest = manifest {
                seen.insert(manifest.artifactId)
            }
            entries.append(.init(id: id, fileName: name, availability: availability, canOpen: canOpen))
        }

        for manifest in viewModel.artifacts where manifest.sessionId == sessionId {
            let name = manifest.latest?.fileName ?? manifest.name
            guard !name.isEmpty, seen.insert(manifest.artifactId).inserted else { continue }
            let availability = RemoteMarkdownArtifactLinkContext.Availability.remoteFile(
                manifest.availability, reason: manifest.reason, syncState: manifest.syncState
            )
            let canOpen = manifest.availability == "ready" && manifest.latest != nil && supportsDownload
            entries.append(.init(id: manifest.artifactId, fileName: name, availability: availability, canOpen: canOpen))
        }

        return RemoteMarkdownArtifactLinkContext(entries: entries)
    }

    @ViewBuilder private func readableContent(markdown: Bool, isProcess: Bool = false) -> some View {
        if !resolvedText.isEmpty {
            let revealKey = "remote:\(sessionId):\(messageId):\(block.id)"
            if markdown {
                RemoteMarkdownView(
                    source: resolvedText,
                    tone: isProcess ? .process : .primary,
                    isStreaming: isMessageStreaming,
                    prefersSmoothReveal: prefersSmoothReveal,
                    showsInitialStreamingSnapshot: true,
                    revealID: revealKey,
                    artifactLinks: markdownArtifactLinkContext,
                    onOpenArtifactLink: onOpenArtifactLink
                )
            } else {
                RemoteReadableText(
                    source: resolvedText,
                    markdown: false,
                    foregroundColor: isProcess ? LobsterTheme.Colors.processText : LobsterTheme.Colors.conversationText,
                    typography: isProcess ? .secondaryBody : .body,
                    isStreaming: isMessageStreaming,
                    prefersSmoothReveal: prefersSmoothReveal,
                    revealID: revealKey
                )
            }
        }
        loadStatus
    }

    private func collapsible(title: String, markdown: Bool) -> some View {
        let settledSummary = !isThinkingActive && !isExpanded
            ? RemoteActivityPresentation.thinkingFirstLineSummary(resolvedText)
            : nil
        let thinkingBody = RemoteActivityPresentation.stripLeadingThinkingSignature(resolvedText)
        return VStack(alignment: .leading, spacing: 0) {
            Button(action: {
                LobsterHaptics.play(.selectionChanged)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded.toggle() }
            }) {
                RemoteProcessRowLabel(
                    title: title,
                    summary: settledSummary,
                    icon: .activityThinking,
                    isLive: isThinkingActive,
                    isExpanded: isExpanded
                )
            }
            .buttonStyle(PlainButtonStyle())
            .accessibilityValue(Text(L10n.text(isExpanded
                ? "remote.error.expanded" : "remote.error.collapsed")))

            if isExpanded {
                VStack(alignment: .leading, spacing: 8) {
                    if !thinkingBody.isEmpty {
                        if markdown {
                            RemoteMarkdownView(source: thinkingBody, tone: .process, isStreaming: isMessageStreaming,
                                               showsInitialStreamingSnapshot: true)
                        } else {
                            RemoteReadableText(source: thinkingBody, markdown: false, foregroundColor: LobsterTheme.Colors.processText, typography: .secondaryBody)
                        }
                    }
                    loadStatus
                }
                .modifier(RemoteProcessContentStyle())
                .padding(.bottom, 8)
            }
        }
    }

    private var toolCall: some View {
        let inputText = block.type == "tool_input" ? resolvedText : ""
        let output = pairedToolOutput?.block ?? (block.type == "tool_output" ? block : nil)
        let outputMessageId = pairedToolOutput?.messageId ?? messageId
        let outputText = output.map { resolvedText(for: $0) } ?? ""
        let inputDisplay = RemoteToolContentFormatter.inputDisplay(
            toolName: effectiveToolName, text: inputText
        )
        let failed = toolFailed
        let incomplete = !isToolActive && !failed
            && RemoteActivityPresentation.isIncompleteTool(block: block, tool: toolState)
        let title = RemoteActivityPresentation.toolLabel(
            toolName: effectiveToolName,
            text: inputText,
            isActive: isToolActive,
            isFailed: failed,
            isIncomplete: incomplete
        )
        let changes = RemoteToolContentFormatter.fileChanges(toolName: effectiveToolName, text: inputText)
        let diffStats = RemoteToolContentFormatter.diffStats(changes)
        let accessibilityStatus = failed ? toolState.map { RemoteSessionLabels.tool($0.status) } : nil
        let liveOutputLine = isToolActive && !isExpanded
            ? RemoteActivityPresentation.liveCommandOutputLine(
                toolName: effectiveToolName,
                output: RemoteToolContentFormatter.outputDisplay(outputText)
            )
            : nil

        return VStack(alignment: .leading, spacing: 0) {
            Button(action: {
                LobsterHaptics.play(.selectionChanged)
                var transaction = Transaction()
                transaction.disablesAnimations = true
                withTransaction(transaction) { isExpanded.toggle() }
            }) {
                RemoteProcessRowLabel(
                    title: title,
                    icon: activityIcon,
                    isLive: isToolActive,
                    isExpanded: isExpanded,
                    hasError: failed,
                    diffStats: diffStats
                )
            }
            .buttonStyle(PlainButtonStyle())
            .accessibilityValue(Text([accessibilityStatus, L10n.text(isExpanded
                ? "remote.error.expanded" : "remote.error.collapsed")].compactMap { $0 }.joined(separator: ", ")))

            if let liveOutputLine {
                Text(verbatim: liveOutputLine)
                    .lobsterFont(size: 12.5, design: .monospaced)
                    .foregroundColor(LobsterTheme.Colors.processText)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .padding(.leading, stepIconSize + 6)
                    .padding(.bottom, 6)
                    .accessibilityIdentifier("remote.activity.liveOutputPreview")
            }

            if isExpanded {
                VStack(alignment: .leading, spacing: 12) {
                    if let inputDisplay = inputDisplay, !inputDisplay.isEmpty {
                        toolSection(title: L10n.source("工具参数"), text: inputDisplay, isError: false)
                    }
                    if block.type == "tool_input" {
                        if !changes.isEmpty {
                            RemoteFileChangesView(changes: changes)
                        }
                    }
                    loadStatus(for: block, messageId: messageId)
                    if let output = output {
                        if !outputText.isEmpty {
                            toolSection(
                                title: L10n.source("执行结果"),
                                text: RemoteToolContentFormatter.outputDisplay(outputText),
                                isError: failed
                                    || output.type == "error"
                                    || output.display?.kind == "error"
                            )
                        }
                        loadStatus(for: output, messageId: outputMessageId)
                    } else if let error = toolState?.error?.message, !error.isEmpty {
                        toolSection(title: L10n.source("执行结果"), text: error, isError: true)
                    } else if block.type == "tool_input" {
                        Text(toolState.map { RemoteSessionLabels.tool($0.status) } ?? L10n.source("执行中…"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(failed
                                ? LobsterTheme.Colors.notification
                                : LobsterTheme.Colors.processText)
                    }
                }
                .modifier(RemoteProcessContentStyle())
                .padding(.bottom, 8)
            }
        }
    }

    private var effectiveToolName: String? {
        if let name = block.toolName, !name.isEmpty { return name }
        return toolState?.name
    }

    private var toolFailed: Bool {
        let output = pairedToolOutput?.block ?? (block.type == "tool_output" ? block : nil)
        return RemoteActivityPresentation.isFailedTool(block: block, output: output, tool: toolState)
    }

    private var isToolActive: Bool {
        RemoteActivityPresentation.isToolActive(
            block: block, output: pairedToolOutput?.block, tool: toolState,
            responseIsActive: allowsToolActivity
        )
    }

    private var activityIcon: LobsterIconName {
        RemoteActivityPresentation.stepKind(toolName: effectiveToolName,
            display: pairedToolOutput?.block.display ?? block.display).icon ?? .tool
    }

    private func toolSection(title: String, text: String, isError: Bool) -> some View {
        RemoteToolTextSection(title: title, text: text, isError: isError)
    }

    @ViewBuilder private var loadStatus: some View {
        loadStatus(for: block, messageId: messageId)
    }

    @ViewBuilder private func loadStatus(
        for value: RemoteContentBlock, messageId: String
    ) -> some View {
        switch state(for: value) {
        case .loading:
            HStack(spacing: 7) {
                LobsterActivityIndicator()
                Text(L10n.source("正文加载中"))
            }
            .lobsterFont(.secondaryBody)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
        case .failed(let message):
            if message.contains("电脑查看") || message.contains(L10n.source("电脑查看")) {
                RemoteIconText(message, icon: .computer)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            } else {
                Button(action: {
                    viewModel.loadReplyContent(
                        value, sessionId: sessionId, messageId: messageId, retry: true
                    )
                }) {
                    HStack(spacing: 7) {
                        LobsterIcon(.refresh, size: 14)
                        Text(message)
                    }
                    .lobsterFont(.secondaryBody)
                }
                .buttonStyle(PlainButtonStyle())
                .foregroundColor(LobsterTheme.Colors.accent)
            }
        case .loaded, .none: EmptyView()
        }
    }

    private var state: RemoteReplyContentLoadState? {
        state(for: block)
    }

    private func state(for value: RemoteContentBlock) -> RemoteReplyContentLoadState? {
        guard let reference = value.contentRef else { return nil }
        return viewModel.replyContentState(for: reference, sessionId: sessionId)
    }

    private var resolvedText: String {
        RemoteGeneratedImagePresentation.text(
            resolvedText(for: block), type: block.type, artifacts: responseArtifacts
        )
    }

    private func resolvedText(for value: RemoteContentBlock) -> String {
        if let text = value.text { return text }
        switch state(for: value) {
        case .loading(let partial), .loaded(let partial): return partial
        default: return ""
        }
    }
}

/// Quiet left-aligned guide for expanded thinking and tool details without nested card chrome.
struct RemoteProcessContentStyle: ViewModifier {
    func body(content: Content) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 12)
            .padding(.vertical, 4)
            .overlay(alignment: .leading) {
                Capsule()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(width: 1.5)
                    .padding(.vertical, 4)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
    }
}

/// Show supplied replacement blocks without implying the tool succeeded.
private struct RemoteFileChangesView: View {
    let changes: [RemoteToolContentFormatter.FileChange]
    @State private var displayMode: DisplayMode = .unified
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var codeFontSize: CGFloat = 13

    private enum DisplayMode: String, CaseIterable {
        case unified = "Unified"
        case split = "Split"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(changes.indices, id: \.self) { index in
                        changeContent(changes[index])
                    }
                }
                .padding(.vertical, 1)
            }
            // Mode changes must not resize the conversation row or trigger bottom-follow.
            // Long code scrolls inside this viewport; short edits keep a compact height.
            .frame(height: viewportHeight)
            .background(LobsterTheme.Colors.toolContentSurface)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay(
                RoundedRectangle(cornerRadius: 8)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                    .allowsHitTesting(false)
            )
            .transaction { transaction in
                transaction.animation = nil
                transaction.disablesAnimations = true
            }
            .accessibilityIdentifier("remote.tool.diff.viewport")
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("remote.tool.fileChanges")
    }

    @ViewBuilder private var header: some View {
        if sizeCategory.isAccessibilityCategory {
            VStack(alignment: .leading, spacing: 2) {
                title
                if hasComparison { displayModeSelector }
            }
        } else {
            HStack(spacing: 8) {
                title
                Spacer(minLength: 0)
                if hasComparison { displayModeSelector }
            }
        }
    }

    private var title: some View {
        Text(L10n.source("修改内容"))
            .lobsterFont(.caption)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
    }

    private var hasComparison: Bool { changes.contains { $0.before != nil } }

    private var viewportHeight: CGFloat {
        let rows = changes.reduce(0) { count, change in
            count + lineCount(change.before ?? "") + lineCount(change.after)
        }
        let lineHeight = UIFont.monospacedSystemFont(ofSize: codeFontSize, weight: .regular).lineHeight
        let padding = CGFloat(changes.count) * 24 + CGFloat(max(0, changes.count - 1)) * 8
        return min(260, max(80, CGFloat(rows) * lineHeight + padding + 2))
    }

    private func lineCount(_ source: String) -> Int {
        // Count LF bytes so Windows CRLF payloads use the same viewport sizing.
        source.isEmpty ? 0 : source.utf8.reduce(1) { $1 == 10 ? $0 + 1 : $0 }
    }

    private func changeContent(_ change: RemoteToolContentFormatter.FileChange) -> some View {
        Group {
            if displayMode == .split, let before = change.before {
                HStack(alignment: .top, spacing: 1) {
                    code(before, prefix: "−", color: LobsterTheme.Colors.notification)
                    code(change.after, prefix: "+", color: LobsterTheme.Colors.supporting)
                }
            } else {
                VStack(alignment: .leading, spacing: 1) {
                    if let before = change.before, !before.isEmpty {
                        code(before, prefix: "−", color: LobsterTheme.Colors.notification)
                    }
                    if !change.after.isEmpty {
                        code(change.after, prefix: change.before == nil ? "" : "+",
                             color: change.before == nil ? LobsterTheme.Colors.processText : LobsterTheme.Colors.supporting)
                    }
                }
            }
        }
        .transition(.identity)
    }

    private var displayModeSelector: some View {
        HStack(spacing: 0) {
            ForEach(DisplayMode.allCases, id: \.self) { mode in
                Button {
                    guard displayMode != mode else { return }
                    withTransaction(Transaction(animation: nil)) { displayMode = mode }
                } label: {
                    Text(verbatim: mode.rawValue)
                        .lobsterFont(size: 12.5, weight: .medium)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .foregroundColor(displayMode == mode
                            ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.secondaryText)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .accessibilityAddTraits(displayMode == mode ? [.isSelected] : [])
                .accessibilityIdentifier("remote.tool.diff.mode.\(mode.rawValue.lowercased())")
            }
        }
        .padding(.horizontal, 3)
        .frame(width: sizeCategory.isAccessibilityCategory ? nil : 160)
        .background(
            GeometryReader { geometry in
                let segmentWidth = max(0, (geometry.size.width - 6) / 2)
                RoundedRectangle(cornerRadius: 6)
                    .fill(LobsterTheme.Colors.elevatedSurface)
                    .overlay(RoundedRectangle(cornerRadius: 6)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                    .frame(width: segmentWidth, height: max(0, geometry.size.height - 12))
                    .offset(x: 3 + (displayMode == .split ? segmentWidth : 0), y: 6)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: displayMode)
            }
            .background(RoundedRectangle(cornerRadius: 8)
                .fill(LobsterTheme.Colors.toolContentSurface)
                .padding(.vertical, 3))
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        )
    }

    private func code(_ source: String, prefix: String, color: Color) -> some View {
        HStack(alignment: .top, spacing: 6) {
            if !prefix.isEmpty {
                Text(verbatim: source.isEmpty ? " " : prefix)
                    .foregroundColor(color)
                    .frame(width: codeFontSize)
                    .accessibilityHidden(source.isEmpty)
            }
            ScrollView(.horizontal, showsIndicators: true) {
                Text(verbatim: source.isEmpty ? " " : source)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .fixedSize(horizontal: true, vertical: true)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(.system(size: codeFontSize, design: .monospaced))
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color.opacity(0.08))
    }
}

/// Preserve terminal columns while constraining scrolling to the tool's viewport.
struct RemoteToolTextSection: View {
    let title: String
    let text: String
    let isError: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            ScrollView(.horizontal, showsIndicators: true) {
                Text(verbatim: text)
                    .lobsterFont(size: 13, design: .monospaced)
                    .foregroundColor(isError ? LobsterTheme.Colors.notification : LobsterTheme.Colors.processText)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: true)
            }
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("remote.tool.preformatted")
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .background(LobsterTheme.Colors.toolContentSurface)
            .cornerRadius(9)
            .overlay(
                RoundedRectangle(cornerRadius: 9)
                    .stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            )
        }
    }
}

private struct RemoteQuestionDeadline<Content: View>: View {
    let deadline: Date
    @ViewBuilder let content: (Date) -> Content
    @State private var lastCheck = Date.distantPast

    var body: some View {
        content(max(lastCheck, Date()))
            .task(id: deadline) {
                let delay = deadline.timeIntervalSinceNow
                guard delay > 0, delay < Double(UInt64.max) / 1_000_000_000 else { return }
                do {
                    try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                    lastCheck = deadline
                } catch {
                    // The card disappeared or its deadline changed.
                }
            }
    }
}

private struct RemoteQuestionNotice: View {
    let state: RemoteQuestionResponseState
    let canStop: Bool

    private var message: String? {
        switch state {
        case .ready: return nil
        case .expired:
            return canStop ? L10n.text("conversation.question.status.expiredCanStop")
                : L10n.text("conversation.question.status.expired")
        case .stopping: return L10n.text("conversation.question.status.stopping")
        case .desktopOnly: return L10n.text("conversation.question.status.desktopOnly")
        case .phoneOffline: return L10n.text("conversation.question.status.phoneOffline")
        case .desktopOffline: return L10n.text("conversation.question.status.desktopOffline")
        case .syncing: return L10n.text("conversation.question.status.syncing")
        case .unsupported: return L10n.text("conversation.question.status.unsupported")
        case .verifying: return L10n.text("conversation.question.status.verifying")
        }
    }

    var body: some View {
        if let message {
            let busy = state == .syncing || state == .verifying || state == .stopping
            let color = busy ? LobsterTheme.Colors.secondaryText : LobsterTheme.Colors.catalogWarning
            HStack(alignment: .center, spacing: 8) {
                if busy {
                    LobsterActivityIndicator(size: 13)
                } else {
                    Image(systemName: state == .expired ? "clock" : "info.circle")
                        .lobsterFont(size: 14, weight: .medium)
                        .accessibilityHidden(true)
                }
                Text(message)
                    .lobsterFont(size: 13, weight: .regular)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundColor(color)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(color.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("conversation.question.status")
        }
    }
}

private func expiredQuestionStopButton(_ stopRun: @escaping () -> Void) -> some View {
    conversationQuestionAction(
        title: L10n.text("conversation.question.stopRun"), primary: false, enabled: true,
        fullWidth: true, action: stopRun
    )
    .accessibilityIdentifier("conversation.question.stopRun")
}

private struct RemoteQuestionCard: View {
    var isModal = false
    var availableHeight: CGFloat? = nil
    let title: String
    let question: RemoteQuestion
    let responseState: RemoteQuestionResponseState
    let stopRun: (() -> Void)?
    @Binding var flowState: RemoteQuestionFlowState
    @Binding var isInputFocused: Bool
    let onCollapse: () -> Void
    let submit: (RemoteQuestionAction, [String: [String]]) -> Void

    @Environment(\.composerViewportHeight) private var viewportHeight
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var isOtherFieldFocused: Bool
    @State private var stepDirectionForward = true

    private var currentIndex: Int {
        flowState.clampedIndex(in: question)
    }

    private var currentItem: RemoteQuestionItem? {
        flowState.currentItem(in: question)
    }

    private var hasMultipleQuestions: Bool {
        question.questions.count > 1
    }

    private var isLastStep: Bool {
        question.questions.isEmpty || currentIndex >= question.questions.count - 1
    }

    private var maxQuestionBodyHeight: CGFloat {
        let referenceHeight = availableHeight
            ?? (viewportHeight.isFinite ? viewportHeight : UIScreen.main.bounds.height)
        if isOtherFieldFocused {
            return max(104, min(220, referenceHeight - 316))
        }
        if availableHeight != nil {
            return max(132, min(330, referenceHeight * 0.44))
        }
        return max(148, min(350, referenceHeight - 474))
    }

    private var stepTransition: AnyTransition {
        guard !reduceMotion else { return .opacity }
        return .asymmetric(
            insertion: .move(edge: stepDirectionForward ? .trailing : .leading).combined(with: .opacity),
            removal: .move(edge: stepDirectionForward ? .leading : .trailing).combined(with: .opacity)
        )
    }

    var body: some View {
        VStack(spacing: 8) {
            if isModal {
                ConversationCardCollapsePill(
                    accessibilityLabel: L10n.text("conversation.question.collapse"),
                    accessibilityIdentifier: "conversation.question.collapse"
                ) {
                    isOtherFieldFocused = false
                    LobsterHaptics.play(.selectionChanged)
                    onCollapse()
                }
            }

            ConversationQuestionCard(
                title: title,
                isModal: isModal,
                showsStackedDeck: hasMultipleQuestions && !isLastStep
            ) {
                RemoteQuestionNotice(state: responseState, canStop: stopRun != nil)
                if let item = currentItem {
                    VStack(alignment: .leading, spacing: 0) {
                        if hasMultipleQuestions {
                            stepperRow(for: item)
                                .padding(.top, 2)
                                .padding(.bottom, 10)
                        } else if hasMetadataBadges(for: item) {
                            stepMetadataBadges(for: item)
                                .padding(.top, 2)
                                .padding(.bottom, 8)
                        }

                        adaptiveQuestionBody(for: item)
                            .id(item.questionId)
                            .transition(stepTransition)
                            .clipped()

                        if item.isOther && responseState == .ready {
                            replyTextField(for: item)
                                .padding(.top, item.options.isEmpty ? 12 : 10)
                        }

                        if responseState == .ready {
                            footerView(for: item)
                                .padding(.top, 14)
                        } else if let stopRun {
                            expiredQuestionStopButton(stopRun).padding(.top, 14)
                        }
                    }
                }
            }
        }
        .accessibilityAction(.escape) {
            isOtherFieldFocused = false
            onCollapse()
        }
        .onChange(of: responseState) { state in
            if state != .ready {
                isOtherFieldFocused = false
                isInputFocused = false
            }
        }
        .onChange(of: isOtherFieldFocused) { focused in
            if isInputFocused != focused {
                isInputFocused = focused
            }
        }
        .onChange(of: isInputFocused) { focused in
            if !focused && isOtherFieldFocused {
                isOtherFieldFocused = false
            }
        }
        .onChange(of: question.questionId) { _ in
            isOtherFieldFocused = false
        }
        .onDisappear {
            if isInputFocused {
                isInputFocused = false
            }
        }
    }

    private func hasMetadataBadges(for item: RemoteQuestionItem) -> Bool {
        let trimmedHeader = item.header.trimmingCharacters(in: .whitespacesAndNewlines)
        let showsHeader = !trimmedHeader.isEmpty && trimmedHeader != title && trimmedHeader != item.question
        return showsHeader || item.multiSelect
    }

    @ViewBuilder private func stepMetadataBadges(for item: RemoteQuestionItem) -> some View {
        let trimmedHeader = item.header.trimmingCharacters(in: .whitespacesAndNewlines)
        let showsHeader = !trimmedHeader.isEmpty && trimmedHeader != title && trimmedHeader != item.question
        if showsHeader || item.multiSelect {
            HStack(spacing: 6) {
                if showsHeader {
                    Text(trimmedHeader)
                        .lobsterFont(.badge)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                }
                if item.multiSelect {
                    Text(L10n.text("conversation.question.multiSelect"))
                        .lobsterFont(.badge)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                }
            }
        }
    }

    private func stepperRow(for item: RemoteQuestionItem) -> some View {
        let canPrev = flowState.canStepPrevious(in: question)
        let canNext = flowState.canStepNext(in: question)
        return HStack(spacing: 8) {
            Button(action: { stepTo(currentIndex - 1) }) {
                Image(systemName: "chevron.left")
                    .lobsterFont(size: 13, weight: .semibold)
                    .foregroundColor(canPrev ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.tertiaryText.opacity(0.42))
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PlainButtonStyle())
            .disabled(!canPrev)
            .accessibilityLabel(Text(L10n.text("conversation.question.previous")))

            Text("\(currentIndex + 1) / \(question.questions.count)")
                .lobsterFont(size: 15, weight: .regular)
                .monospacedDigit()
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .accessibilityLabel(Text(L10n.text("conversation.question.progress", currentIndex + 1, question.questions.count)))

            Button(action: { stepTo(currentIndex + 1) }) {
                Image(systemName: "chevron.right")
                    .lobsterFont(size: 13, weight: .semibold)
                    .foregroundColor(canNext ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.tertiaryText.opacity(0.42))
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PlainButtonStyle())
            .disabled(!canNext)
            .accessibilityLabel(Text(L10n.text("conversation.question.nextQuestion")))

            Spacer(minLength: 8)
            stepMetadataBadges(for: item)
        }
        .padding(.leading, -6)
    }

    @ViewBuilder private func adaptiveQuestionBody(for item: RemoteQuestionItem) -> some View {
        ConversationAdaptiveQuestionBody(maxHeight: maxQuestionBodyHeight) {
            questionPromptAndOptions(for: item)
        }
    }

    private func questionPromptAndOptions(for item: RemoteQuestionItem) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(item.question)
                .lobsterFont(size: 17, weight: .semibold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)

            if !item.options.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(item.options.enumerated()), id: \.element.id) { index, option in
                        if index > 0 {
                            Rectangle()
                                .fill(LobsterTheme.Colors.separator)
                                .frame(height: 0.5)
                        }
                        conversationQuestionOption(
                            label: option.label,
                            description: option.description,
                            selected: flowState.isSelected(option.label, for: item),
                            multiSelect: item.multiSelect,
                            canRespond: responseState == .ready
                        ) {
                            LobsterHaptics.play(.selectionChanged)
                            if !item.multiSelect {
                                isOtherFieldFocused = false
                            }
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                                flowState.toggleOption(option.label, for: item)
                            }
                        }
                    }
                }
            }
        }
    }

    private func replyTextField(for item: RemoteQuestionItem) -> some View {
        TextField(
            L10n.text("conversation.question.replyPlaceholder"),
            text: Binding(
                get: { flowState.otherInput(for: item) },
                set: { flowState.setOtherText($0, for: item) }
            )
        )
        .textFieldStyle(PlainTextFieldStyle())
        .lobsterFont(size: 15, weight: .regular)
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .focused($isOtherFieldFocused)
        .submitLabel(isLastStep ? .done : .next)
        .onSubmit {
            isOtherFieldFocused = false
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(minHeight: 44)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(LobsterTheme.Colors.questionInputSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(
                    isOtherFieldFocused
                        ? LobsterTheme.Colors.composerFocusedBorder
                        : LobsterTheme.Colors.questionInputBorder,
                    lineWidth: isOtherFieldFocused ? 1.25 : 1
                )
        )
    }

    @ViewBuilder private func footerView(for item: RemoteQuestionItem) -> some View {
        let secondary = flowState.secondaryAction(for: question)
        let primary = flowState.primaryAction(for: question)
        let primaryEnabled = flowState.isPrimaryActionEnabled(for: question)

        if sizeCategory.isAccessibilityCategory {
            VStack(spacing: 8) {
                conversationQuestionAction(
                    title: primaryActionTitle(for: primary),
                    primary: true,
                    enabled: primaryEnabled,
                    fullWidth: true
                ) { handlePrimaryAction(primary) }

                if let secondary {
                    conversationQuestionAction(
                        title: secondaryActionTitle(for: secondary),
                        primary: false,
                        enabled: true,
                        fullWidth: true
                    ) { handleSecondaryAction(secondary, item: item) }
                }
            }
        } else {
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                if let secondary {
                    conversationQuestionAction(
                        title: secondaryActionTitle(for: secondary),
                        primary: false,
                        enabled: true
                    ) { handleSecondaryAction(secondary, item: item) }
                }
                conversationQuestionAction(
                    title: primaryActionTitle(for: primary),
                    primary: true,
                    enabled: primaryEnabled
                ) { handlePrimaryAction(primary) }
            }
        }
    }

    private func primaryActionTitle(for action: RemoteQuestionFlowState.PrimaryAction) -> String {
        switch action {
        case .next:
            return L10n.text("conversation.question.next")
        case .jumpToUnanswered(let targetIndex):
            return L10n.text("conversation.question.jumpToUnanswered", targetIndex + 1)
        case .submit:
            return L10n.source("提交")
        }
    }

    private func secondaryActionTitle(for action: RemoteQuestionFlowState.SecondaryAction) -> String {
        switch action {
        case .skip:
            return L10n.text("conversation.question.skip")
        case .cancel:
            return L10n.source("取消")
        }
    }

    private func stepTo(_ target: Int) {
        let clamped = min(max(0, target), max(0, question.questions.count - 1))
        guard clamped != currentIndex else { return }
        isOtherFieldFocused = false
        stepDirectionForward = clamped > currentIndex
        LobsterHaptics.play(.selectionChanged)
        withAnimation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 1.0)) {
            flowState.currentIndex = clamped
        }
    }

    private func handlePrimaryAction(_ action: RemoteQuestionFlowState.PrimaryAction) {
        isOtherFieldFocused = false
        switch action {
        case .next(let targetIndex):
            stepTo(targetIndex)
        case .jumpToUnanswered(let targetIndex):
            stepTo(targetIndex)
        case .submit:
            let currentAnswers = flowState.answers(for: question)
            guard question.accepts(action: .answer, answers: currentAnswers) else { return }
            LobsterHaptics.play(.primaryAction)
            submit(.answer, currentAnswers)
        }
    }

    private func handleSecondaryAction(
        _ action: RemoteQuestionFlowState.SecondaryAction,
        item: RemoteQuestionItem
    ) {
        isOtherFieldFocused = false
        switch action {
        case .skip:
            flowState.clearAnswer(for: item)
            if currentIndex < question.questions.count - 1 {
                stepTo(currentIndex + 1)
            } else {
                let currentAnswers = flowState.answers(for: question)
                if question.accepts(action: .answer, answers: currentAnswers) {
                    LobsterHaptics.play(.primaryAction)
                    submit(.answer, currentAnswers)
                } else if let missing = flowState.firstInvalidIndex(in: question) {
                    stepTo(missing)
                }
            }
        case .cancel:
            LobsterHaptics.play(.selectionChanged)
            submit(.cancel, [:])
        }
    }
}

private struct RemoteMediaConfirmationCard: View {
    var isModal = false
    var availableHeight: CGFloat? = nil
    let question: RemoteQuestion
    let presentation: RemoteMediaConfirmationPresentation
    let responseState: RemoteQuestionResponseState
    let stopRun: (() -> Void)?
    let onCollapse: () -> Void
    let submit: (RemoteQuestionAction, [String: [String]]) -> Void

    @Environment(\.composerViewportHeight) private var viewportHeight
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isPromptExpanded = false

    private var iconName: String {
        presentation.kind == .image ? "photo" : "film"
    }

    private var maxBodyHeight: CGFloat {
        let referenceHeight = availableHeight
            ?? (viewportHeight.isFinite ? viewportHeight : UIScreen.main.bounds.height)
        if availableHeight != nil {
            return max(120, min(300, referenceHeight * 0.42))
        }
        return max(136, min(320, referenceHeight - 460))
    }

    private var showsPromptToggle: Bool {
        guard let prompt = presentation.promptText else { return false }
        return prompt.count > 90 || prompt.components(separatedBy: .newlines).count > 3
    }

    var body: some View {
        VStack(spacing: 8) {
            if isModal {
                ConversationCardCollapsePill(
                    accessibilityLabel: L10n.text("conversation.mediaConfirm.collapse"),
                    accessibilityIdentifier: "conversation.question.collapse"
                ) {
                    LobsterHaptics.play(.selectionChanged)
                    onCollapse()
                }
            }

            VStack(alignment: .leading, spacing: 0) {
                headerRow
                    .padding(.bottom, 12)

                if responseState != .ready {
                    RemoteQuestionNotice(state: responseState, canStop: stopRun != nil)
                        .padding(.bottom, 12)
                }

                ConversationAdaptiveQuestionBody(maxHeight: maxBodyHeight) {
                    detailsBody
                }

                Rectangle()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(height: 0.5)
                    .padding(.top, 14)

                footerSection
                    .padding(.top, 12)
            }
            .padding(.horizontal, 18)
            .padding(.top, 16)
            .padding(.bottom, 16)
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(isModal ? LobsterTheme.Colors.modalSurface : LobsterTheme.Colors.elevatedSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(
                        isModal ? LobsterTheme.Colors.modalBorder : LobsterTheme.Colors.subtleBorder,
                        lineWidth: 0.75
                    )
            )
            .shadow(color: LobsterTheme.Colors.questionCardShadow, radius: 18, y: 6)
            .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 3, y: 1)
        }
        .accessibilityAction(.escape, onCollapse)
        .accessibilityIdentifier("conversation.mediaConfirm.card")
        .onChange(of: question.questionId) { _ in
            isPromptExpanded = false
        }
    }

    private var headerRow: some View {
        HStack(alignment: .center, spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 11, style: .continuous)
                    .fill(LobsterTheme.Colors.switchOn.opacity(0.12))
                Image(systemName: iconName)
                    .lobsterFont(size: 17, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.switchOn)
            }
            .frame(width: 36, height: 36)
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(presentation.title)
                    .lobsterFont(size: 17, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .fixedSize(horizontal: false, vertical: true)
                Text(L10n.text("conversation.mediaConfirm.summary"))
                    .lobsterFont(size: 12.5, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var detailsBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let repriced = presentation.repricedNotice {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .lobsterFont(size: 13, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.approvalCautionAccent)
                        .padding(.top, 1)
                    Text(repriced)
                        .lobsterFont(size: 13, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.approvalCautionTitle)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(LobsterTheme.Colors.approvalCautionSurface)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.approvalCautionBorder, lineWidth: 0.75)
                )
            }

            if let bodyText = presentation.bodyText, !bodyText.isEmpty {
                Text(bodyText)
                    .lobsterFont(size: 15, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let prompt = presentation.promptText, !prompt.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    Text(L10n.text("conversation.mediaConfirm.promptLabel"))
                        .lobsterFont(size: 12, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)

                    Text(prompt)
                        .lobsterFont(size: 14, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineSpacing(2.5)
                        .lineLimit(isPromptExpanded ? nil : 3)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)

                    if showsPromptToggle {
                        Button {
                            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.16)) {
                                isPromptExpanded.toggle()
                            }
                        } label: {
                            HStack(spacing: 3) {
                                Text(isPromptExpanded
                                     ? L10n.text("conversation.mediaConfirm.showLess")
                                     : L10n.text("conversation.mediaConfirm.showMore"))
                                Image(systemName: isPromptExpanded ? "chevron.up" : "chevron.down")
                                    .lobsterFont(size: 10, weight: .semibold)
                            }
                            .lobsterFont(size: 12, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.top, 2)
                        }
                        .buttonStyle(PlainButtonStyle())
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(LobsterTheme.Colors.secondarySurface)
                )
            }

            if !presentation.specs.isEmpty {
                specChipsView
            }
        }
    }

    @ViewBuilder private var specChipsView: some View {
        if #available(iOS 16.0, *) {
            MediaConfirmationChipFlowLayout(spacing: 6) {
                ForEach(presentation.specs) { chip in
                    specChip(chip)
                }
            }
        } else {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(presentation.specs) { chip in
                        specChip(chip)
                    }
                }
            }
        }
    }

    private func specChip(_ chip: RemoteMediaConfirmationPresentation.SpecChip) -> some View {
        HStack(spacing: 5) {
            if !chip.label.isEmpty {
                Text(chip.label)
                    .lobsterFont(size: 12, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            Text(chip.value)
                .lobsterFont(size: 12, weight: .medium)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(LobsterTheme.Colors.secondarySurface.opacity(0.65))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
        )
    }

    private var footerSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let costText = presentation.costText, !costText.isEmpty {
                Text(costText)
                    .lobsterFont(size: 13.5, weight: presentation.kind == .video ? .medium : .regular)
                    .foregroundColor(presentation.kind == .video
                                     ? LobsterTheme.Colors.primaryText
                                     : LobsterTheme.Colors.secondaryText)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            if responseState == .ready {
                actionButtons
            } else if let stopRun {
                expiredQuestionStopButton(stopRun)
            }

            if let hint = presentation.turnGrantHint, presentation.turnGrantLabel != nil {
                Text(hint)
                    .lobsterFont(size: 12, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if presentation.kind == .video {
                Text(L10n.text("conversation.mediaConfirm.videoFinePrint"))
                    .lobsterFont(size: 12, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder private var actionButtons: some View {
        if sizeCategory.isAccessibilityCategory {
            VStack(spacing: 8) {
                acceptButton(fullWidth: true)
                if let turnLabel = presentation.turnGrantLabel {
                    turnGrantButton(title: turnLabel, fullWidth: true)
                }
                if presentation.allowCancel {
                    cancelButton(fullWidth: true)
                }
            }
        } else if let turnLabel = presentation.turnGrantLabel {
            if #available(iOS 16.0, *) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        if presentation.allowCancel {
                            cancelButton(compact: true)
                        }
                        turnGrantButton(title: turnLabel, compact: true)
                        acceptButton(compact: true)
                    }
                    VStack(spacing: 8) {
                        HStack(spacing: 8) {
                            Spacer(minLength: 0)
                            if presentation.allowCancel {
                                cancelButton(compact: false)
                            }
                            acceptButton(compact: false)
                        }
                        turnGrantButton(title: turnLabel, fullWidth: true)
                    }
                }
            } else {
                VStack(spacing: 8) {
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        if presentation.allowCancel {
                            cancelButton(compact: true)
                        }
                        acceptButton(compact: true)
                    }
                    turnGrantButton(title: turnLabel, fullWidth: true)
                }
            }
        } else {
            HStack(spacing: 10) {
                Spacer(minLength: 0)
                if presentation.allowCancel {
                    cancelButton(compact: false)
                }
                acceptButton(compact: false)
            }
        }
    }

    private func acceptButton(fullWidth: Bool = false, compact: Bool = false) -> some View {
        mediaActionButton(
            title: presentation.acceptLabel,
            primary: true,
            fullWidth: fullWidth,
            compact: compact
        ) {
            LobsterHaptics.play(.primaryAction)
            AppAnalytics.record(.conversation, [.page: "conversation", .operation: "media_confirm",
                .entry: presentation.kind == .image ? "image" : "video", .decision: "accept_once"])
            submit(.answer, [presentation.itemQuestionId: [presentation.acceptLabel]])
        }
        .accessibilityIdentifier("conversation.mediaConfirm.accept")
    }

    private func turnGrantButton(title: String, fullWidth: Bool = false, compact: Bool = false) -> some View {
        mediaActionButton(
            title: title,
            primary: false,
            fullWidth: fullWidth,
            compact: compact
        ) {
            LobsterHaptics.play(.primaryAction)
            AppAnalytics.record(.conversation, [.page: "conversation", .operation: "media_confirm",
                .entry: presentation.kind == .image ? "image" : "video", .decision: "allow_turn"])
            submit(.answer, [presentation.itemQuestionId: [title]])
        }
        .accessibilityIdentifier("conversation.mediaConfirm.turnGrant")
    }

    private func cancelButton(fullWidth: Bool = false, compact: Bool = false) -> some View {
        mediaActionButton(
            title: L10n.source("取消"),
            primary: false,
            fullWidth: fullWidth,
            compact: compact
        ) {
            LobsterHaptics.play(.selectionChanged)
            AppAnalytics.record(.conversation, [.page: "conversation", .operation: "media_confirm",
                .entry: presentation.kind == .image ? "image" : "video", .decision: "cancel"])
            submit(.cancel, [:])
        }
        .accessibilityIdentifier("conversation.mediaConfirm.cancel")
    }

    private func mediaActionButton(
        title: String,
        primary: Bool,
        fullWidth: Bool,
        compact: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Text(title)
                .lobsterFont(size: compact ? 14 : 15, weight: primary ? .semibold : .medium)
                .foregroundColor(primary ? LobsterTheme.Colors.primaryActionText : LobsterTheme.Colors.primaryText)
                .lineLimit(1)
                .fixedSize(horizontal: !fullWidth, vertical: false)
                .padding(.horizontal, compact ? 14 : (primary ? 20 : 18))
                .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 38)
                .background(
                    Capsule()
                        .fill(primary
                              ? LobsterTheme.Colors.primaryActionSurface
                              : LobsterTheme.Colors.questionSecondaryButtonSurface)
                )
                .overlay(
                    Capsule()
                        .strokeBorder(
                            primary ? Color.clear : LobsterTheme.Colors.questionSecondaryButtonBorder,
                            lineWidth: 1
                        )
                )
                .contentShape(Capsule())
        }
        .buttonStyle(LobsterScalePressStyle())
    }
}

@available(iOS 16.0, *)
private struct MediaConfirmationChipFlowLayout: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var rowWidth: CGFloat = 0
        var rowHeight: CGFloat = 0
        var totalWidth: CGFloat = 0
        var totalHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if rowWidth > 0 && rowWidth + spacing + size.width > maxWidth {
                totalWidth = max(totalWidth, rowWidth)
                totalHeight += rowHeight + spacing
                rowWidth = size.width
                rowHeight = size.height
            } else {
                rowWidth = rowWidth > 0 ? rowWidth + spacing + size.width : size.width
                rowHeight = max(rowHeight, size.height)
            }
        }
        totalWidth = max(totalWidth, rowWidth)
        totalHeight += rowHeight
        return CGSize(width: totalWidth, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            rowHeight = max(rowHeight, size.height)
        }
    }
}

private struct RemoteApprovalCard: View {
    var isModal = false
    var availableHeight: CGFloat? = nil
    let approval: RemoteApproval
    let presentation: RemoteApprovalPresentation
    let currentIndex: Int
    let totalCount: Int
    let hasMoreApprovals: Bool
    let canRespond: Bool
    let statusText: String
    let onStep: (Int) -> Void
    let onLoadMore: () -> Void
    let onCollapse: () -> Void
    let onRespond: (RemoteApprovalDecision) -> Void

    @Environment(\.composerViewportHeight) private var viewportHeight
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isCommandExpanded = false
    @State private var stepDirectionForward = true

    private var hasMultipleApprovals: Bool {
        totalCount > 1
    }

    private var isLastApproval: Bool {
        totalCount <= 1 || currentIndex >= totalCount - 1
    }

    private var showsWarningBanner: Bool {
        presentation.dangerLevel != .safe
            && (presentation.dangerHeadline != nil || presentation.dangerDetailText != nil)
    }

    private var headerIconName: String {
        presentation.dangerLevel == .safe ? "checkmark.shield" : "exclamationmark.triangle.fill"
    }

    private var headerIconColor: Color {
        switch presentation.dangerLevel {
        case .destructive: return LobsterTheme.Colors.approvalDestructiveAccent
        case .caution: return LobsterTheme.Colors.approvalCautionAccent
        case .safe: return LobsterTheme.Colors.secondaryText
        }
    }

    private var headerIconBadgeSurface: Color? {
        switch presentation.dangerLevel {
        case .destructive: return LobsterTheme.Colors.approvalDestructiveIconSurface
        case .caution: return LobsterTheme.Colors.approvalCautionIconSurface
        case .safe: return nil
        }
    }

    private var headerTitleColor: Color {
        presentation.dangerLevel == .destructive
            ? LobsterTheme.Colors.approvalDestructiveTitle
            : LobsterTheme.Colors.secondaryText
    }

    private var maxBodyHeight: CGFloat {
        let referenceHeight = availableHeight
            ?? (viewportHeight.isFinite ? viewportHeight : UIScreen.main.bounds.height)
        if availableHeight != nil {
            let factor: CGFloat = showsWarningBanner ? (isCommandExpanded ? 0.44 : 0.34) : 0.46
            return max(132, min(isCommandExpanded ? 350 : 290, referenceHeight * factor))
        }
        if showsWarningBanner {
            let reserved: CGFloat = isCommandExpanded ? 426 : 476
            return max(132, min(isCommandExpanded ? 350 : 280, referenceHeight - reserved))
        }
        return max(148, min(isCommandExpanded ? 370 : 310, referenceHeight - 446))
    }

    private var stepTransition: AnyTransition {
        guard !reduceMotion else { return .opacity }
        return .asymmetric(
            insertion: .move(edge: stepDirectionForward ? .trailing : .leading).combined(with: .opacity),
            removal: .move(edge: stepDirectionForward ? .leading : .trailing).combined(with: .opacity)
        )
    }

    var body: some View {
        VStack(spacing: 8) {
            if isModal {
                ConversationCardCollapsePill(
                    accessibilityLabel: L10n.text("conversation.approval.collapse"),
                    accessibilityIdentifier: "conversation.approval.collapse"
                ) {
                    LobsterHaptics.play(.selectionChanged)
                    onCollapse()
                }
            }

            ConversationQuestionCard(
                title: presentation.headerBadgeTitle,
                isModal: isModal,
                iconSystemName: headerIconName,
                iconColor: headerIconColor,
                iconBadgeSurface: headerIconBadgeSurface,
                titleColor: headerTitleColor,
                showsStackedDeck: hasMultipleApprovals && !isLastApproval
            ) {
                VStack(alignment: .leading, spacing: 0) {
                    if hasMultipleApprovals || hasMoreApprovals {
                        stepperRow
                            .padding(.top, 2)
                            .padding(.bottom, 10)
                    }

                    ConversationAdaptiveQuestionBody(maxHeight: maxBodyHeight) {
                        approvalDetailsBody
                    }
                    .id(approval.approvalId)
                    .transition(stepTransition)
                    .clipped()

                    if showsWarningBanner {
                        warningCalloutBanner
                            .padding(.top, 12)
                    }

                    footerView
                        .padding(.top, 14)
                }
            }
        }
        .accessibilityAction(.escape, onCollapse)
        .onChange(of: approval.approvalId) { _ in
            isCommandExpanded = false
        }
    }

    private var stepperRow: some View {
        let canPrev = currentIndex > 0
        let canNext = currentIndex < totalCount - 1
        return HStack(spacing: 8) {
            if hasMultipleApprovals {
                Button(action: { stepTo(currentIndex - 1) }) {
                    Image(systemName: "chevron.left")
                        .lobsterFont(size: 13, weight: .semibold)
                        .foregroundColor(canPrev ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.tertiaryText.opacity(0.42))
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .disabled(!canPrev)
                .accessibilityLabel(Text(L10n.text("conversation.approval.previous")))

                Text("\(currentIndex + 1) / \(totalCount)")
                    .lobsterFont(size: 15, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .accessibilityLabel(Text(L10n.text("conversation.approval.progress", currentIndex + 1, totalCount)))

                Button(action: { stepTo(currentIndex + 1) }) {
                    Image(systemName: "chevron.right")
                        .lobsterFont(size: 13, weight: .semibold)
                        .foregroundColor(canNext ? LobsterTheme.Colors.primaryText : LobsterTheme.Colors.tertiaryText.opacity(0.42))
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PlainButtonStyle())
                .disabled(!canNext)
                .accessibilityLabel(Text(L10n.text("conversation.approval.next")))
            }

            Spacer(minLength: 8)

            if hasMoreApprovals {
                Button(action: {
                    LobsterHaptics.play(.selectionChanged)
                    onLoadMore()
                }) {
                    Text(L10n.text("conversation.approval.loadMore"))
                        .lobsterFont(.badge)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                }
                .buttonStyle(LobsterScalePressStyle())
            }
        }
        .padding(.leading, hasMultipleApprovals ? -6 : 0)
    }

    private var approvalDetailsBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(presentation.title)
                    .lobsterFont(size: 17, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)

                if !presentation.subtitle.isEmpty {
                    Text(presentation.subtitle)
                        .lobsterFont(size: 14, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineSpacing(2.5)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            if let note = presentation.modelNote, !note.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    if let label = presentation.modelNoteLabel, !label.isEmpty {
                        Text(label)
                            .lobsterFont(size: 11.5, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                    Text(note)
                        .lobsterFont(size: 14, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(LobsterTheme.Colors.toolContentSurface)
                )
            }

            ForEach(presentation.metadataItems) { item in
                HStack(alignment: .top, spacing: 9) {
                    Image(systemName: item.icon)
                        .lobsterFont(size: 13.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(width: 16, alignment: .center)
                        .padding(.top, 2)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.label)
                            .lobsterFont(size: 11.5, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                        if item.isMonospaced {
                            Text(item.value)
                                .lobsterFont(size: 12.5, design: .monospaced)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text(item.value)
                                .lobsterFont(size: 14, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(LobsterTheme.Colors.toolContentSurface)
                )
            }

            if let command = presentation.command, !command.isEmpty {
                commandBlock(command)
            }

            if let detailBody = presentation.detailBody, !detailBody.isEmpty {
                Text(detailBody)
                    .lobsterFont(size: 14, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(LobsterTheme.Colors.toolContentSurface)
                    )
            }

            if presentation.isSummaryTruncated {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: "info.circle")
                        .lobsterFont(size: 12.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.approvalCautionAccent)
                        .padding(.top, 1.5)
                    Text(L10n.text("conversation.approval.truncatedNotice"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.approvalCautionTitle)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder private func commandBlock(_ command: String) -> some View {
        let lines = presentation.commandLines
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                Text(presentation.commandLabel ?? L10n.text("conversation.approval.commandLabel"))
                    .lobsterFont(size: 12, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Spacer(minLength: 4)
                if presentation.canExpandCommand {
                    Button(action: {
                        LobsterHaptics.play(.selectionChanged)
                        withAnimation(reduceMotion ? nil : LobsterTheme.Motion.smooth) {
                            isCommandExpanded.toggle()
                        }
                    }) {
                        HStack(spacing: 3) {
                            Text(
                                isCommandExpanded
                                    ? L10n.text("conversation.approval.commandCollapse")
                                    : L10n.text("conversation.approval.commandExpand", lines.count)
                            )
                            .lobsterFont(size: 12, weight: .medium)
                            Image(systemName: isCommandExpanded ? "chevron.up" : "chevron.down")
                                .lobsterFont(size: 10.5, weight: .semibold)
                        }
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PlainButtonStyle())
                }
            }

            let codeContent = commandLinesContent(command: command, lines: lines)
            Group {
                if presentation.canExpandCommand && !isCommandExpanded {
                    ScrollView(.vertical, showsIndicators: true) {
                        codeContent
                    }
                    .frame(maxHeight: 138)
                } else {
                    codeContent
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(LobsterTheme.Colors.toolContentSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.75)
            )
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    @ViewBuilder private func commandLinesContent(command: String, lines: [String]) -> some View {
        if presentation.isDiffPreview {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    let trimmed = line.trimmingCharacters(in: .whitespaces)
                    let isRemoved = trimmed.hasPrefix("−") || trimmed.hasPrefix("-")
                    let isAdded = trimmed.hasPrefix("+")
                    Text(line.isEmpty ? " " : line)
                        .lobsterFont(size: 12.5, design: .monospaced)
                        .foregroundColor(
                            isRemoved
                                ? LobsterTheme.Colors.approvalDiffRemovedText
                                : (isAdded ? LobsterTheme.Colors.approvalDiffAddedText : LobsterTheme.Colors.primaryText)
                        )
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 3)
                        .background(
                            isRemoved
                                ? LobsterTheme.Colors.approvalDiffRemovedSurface
                                : (isAdded ? LobsterTheme.Colors.approvalDiffAddedSurface : Color.clear)
                        )
                }
            }
            .padding(.vertical, 6)
        } else if presentation.isMultiLineCommand {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                    let lineNum = index + 1
                    let isTriggered = presentation.triggeredLineNumber > 0
                        && lineNum == presentation.triggeredLineNumber
                    let rowBg: Color = {
                        guard isTriggered else { return .clear }
                        return presentation.dangerLevel == .destructive
                            ? LobsterTheme.Colors.approvalDestructiveLineHighlight
                            : LobsterTheme.Colors.approvalCautionLineHighlight
                    }()
                    let rowTextColor: Color = {
                        guard isTriggered else { return LobsterTheme.Colors.primaryText }
                        return presentation.dangerLevel == .destructive
                            ? LobsterTheme.Colors.approvalDestructiveTitle
                            : LobsterTheme.Colors.approvalCautionTitle
                    }()

                    HStack(alignment: .top, spacing: 10) {
                        Text("\(lineNum)")
                            .lobsterFont(size: 11, design: .monospaced)
                            .monospacedDigit()
                            .foregroundColor(rowTextColor.opacity(0.55))
                            .frame(minWidth: 20, alignment: .trailing)
                        Text(line.isEmpty ? " " : line)
                            .lobsterFont(size: 12.5, design: .monospaced)
                            .foregroundColor(rowTextColor)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 2)
                    .background(rowBg)
                }
            }
            .padding(.vertical, 6)
        } else {
            Text(command)
                .lobsterFont(size: 12.5, design: .monospaced)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
        }
    }

    private var warningCalloutBanner: some View {
        let isDestructive = presentation.dangerLevel == .destructive
        let surface = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveSurface
            : LobsterTheme.Colors.approvalCautionSurface
        let border = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveBorder
            : LobsterTheme.Colors.approvalCautionBorder
        let accent = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveAccent
            : LobsterTheme.Colors.approvalCautionAccent
        let titleColor = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveTitle
            : LobsterTheme.Colors.approvalCautionTitle
        let bodyColor = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveBody
            : LobsterTheme.Colors.approvalCautionBody
        let snippetSurface = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveSnippetSurface
            : LobsterTheme.Colors.approvalCautionSnippetSurface
        let snippetBorder = isDestructive
            ? LobsterTheme.Colors.approvalDestructiveSnippetBorder
            : LobsterTheme.Colors.approvalCautionSnippetBorder

        return HStack(alignment: .top, spacing: 9) {
            Image(systemName: "exclamationmark.triangle.fill")
                .lobsterFont(size: 14, weight: .medium)
                .foregroundColor(accent)
                .padding(.top, 1.5)

            VStack(alignment: .leading, spacing: 4) {
                if let headline = presentation.dangerHeadline, !headline.isEmpty {
                    Text(headline)
                        .lobsterFont(size: 13.5, weight: .semibold)
                        .foregroundColor(titleColor)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let detail = presentation.dangerDetailText, !detail.isEmpty {
                    Text(detail)
                        .lobsterFont(size: 12.5, weight: .regular)
                        .foregroundColor(bodyColor)
                        .lineSpacing(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if presentation.showTriggeredSnippet,
                   let snippet = presentation.triggeredSnippet, !snippet.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(
                            presentation.triggeredLineNumber > 0 && presentation.isMultiLineCommand
                                ? L10n.text("conversation.approval.triggeredLineLabel", presentation.triggeredLineNumber)
                                : L10n.text("conversation.approval.triggeredSnippetLabel")
                        )
                        .lobsterFont(size: 11, weight: .medium)
                        .foregroundColor(titleColor.opacity(0.85))
                        Text(snippet)
                            .lobsterFont(size: 12, design: .monospaced)
                            .foregroundColor(titleColor)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .background(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .fill(snippetSurface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 9, style: .continuous)
                            .strokeBorder(snippetBorder, lineWidth: 0.75)
                    )
                    .padding(.top, 2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(border, lineWidth: 0.75)
        )
    }

    @ViewBuilder private var footerView: some View {
        if canRespond {
            if sizeCategory.isAccessibilityCategory {
                VStack(spacing: 8) {
                    conversationQuestionAction(
                        title: L10n.text("conversation.approval.allowOnce"),
                        primary: true,
                        enabled: true,
                        fullWidth: true
                    ) {
                        LobsterHaptics.play(.primaryAction)
                        onRespond(.approve)
                    }
                    conversationQuestionAction(
                        title: L10n.text("conversation.approval.deny"),
                        primary: false,
                        enabled: true,
                        fullWidth: true
                    ) {
                        LobsterHaptics.play(.selectionChanged)
                        onRespond(.deny)
                    }
                }
            } else {
                HStack(spacing: 10) {
                    conversationQuestionAction(
                        title: L10n.text("conversation.approval.deny"),
                        primary: false,
                        enabled: true,
                        fullWidth: true
                    ) {
                        LobsterHaptics.play(.selectionChanged)
                        onRespond(.deny)
                    }
                    conversationQuestionAction(
                        title: L10n.text("conversation.approval.allowOnce"),
                        primary: true,
                        enabled: true,
                        fullWidth: true
                    ) {
                        LobsterHaptics.play(.primaryAction)
                        onRespond(.approve)
                    }
                }
            }
        } else {
            let isInFlight = statusText == L10n.source("正在提交")
                || statusText == L10n.source("正在核对处理结果")
            HStack(spacing: 8) {
                if isInFlight {
                    LobsterActivityIndicator(size: 14)
                } else {
                    Image(systemName: approval.requiresLocalAction ? "desktopcomputer" : "info.circle")
                        .lobsterFont(size: 13.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                }
                Text(statusText)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 2)
        }
    }

    private func stepTo(_ target: Int) {
        let clamped = min(max(0, target), max(0, totalCount - 1))
        guard clamped != currentIndex else { return }
        stepDirectionForward = clamped > currentIndex
        LobsterHaptics.play(.selectionChanged)
        withAnimation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 1.0)) {
            onStep(clamped)
        }
    }
}

private struct ConversationCardCollapsePill: View {
    let accessibilityLabel: String
    let accessibilityIdentifier: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "chevron.down")
                    .lobsterFont(size: 11, weight: .semibold)
                Text(L10n.source("收起查看上下文"))
                    .lobsterFont(.caption)
                    .lineLimit(1)
            }
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Capsule().fill(LobsterTheme.Colors.modalSurface))
            .overlay(Capsule().strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.75))
            .shadow(color: LobsterTheme.Colors.questionCardShadow, radius: 10, y: 3)
            .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 2, y: 1)
            .contentShape(Capsule())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(accessibilityLabel))
        .accessibilityHint(Text(L10n.source("收起查看上下文")))
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

struct ConversationQuestionCard<Content: View>: View {
    let title: String
    let isModal: Bool
    var iconSystemName = "questionmark.bubble"
    var iconColor: Color = LobsterTheme.Colors.secondaryText
    var iconBadgeSurface: Color? = nil
    var titleColor: Color = LobsterTheme.Colors.secondaryText
    var collapseAccessibilityLabel: String = L10n.text("conversation.question.collapse")
    var showsStackedDeck = false
    var onDismiss: (() -> Void)? = nil
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 7) {
                if let badgeSurface = iconBadgeSurface {
                    ZStack {
                        Circle()
                            .fill(badgeSurface)
                        Image(systemName: iconSystemName)
                            .lobsterFont(size: 12.5, weight: .semibold)
                            .foregroundColor(iconColor)
                    }
                    .frame(width: 24, height: 24)
                } else {
                    Image(systemName: iconSystemName)
                        .lobsterFont(size: 16, weight: .medium)
                        .foregroundColor(iconColor)
                }
                Text(title)
                    .lobsterFont(size: 15, weight: .medium)
                    .foregroundColor(titleColor)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if let onDismiss {
                    Button(action: onDismiss) {
                        Image(systemName: "xmark")
                            .lobsterFont(size: 14, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .frame(width: 32, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(LobsterScalePressStyle())
                    .padding(.trailing, -8)
                    .accessibilityLabel(Text(collapseAccessibilityLabel))
                }
            }
            content
        }
        .padding(.horizontal, 18)
        .padding(.top, 14)
        .padding(.bottom, 16)
        .background(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(isModal ? LobsterTheme.Colors.modalSurface : LobsterTheme.Colors.elevatedSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .strokeBorder(
                    isModal ? LobsterTheme.Colors.modalBorder : LobsterTheme.Colors.subtleBorder,
                    lineWidth: 0.75
                )
        )
        .shadow(color: LobsterTheme.Colors.questionCardShadow, radius: 18, y: 6)
        .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 3, y: 1)
        .background(alignment: .bottom) {
            if showsStackedDeck {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(LobsterTheme.Colors.questionDeckPeekSurface)
                    .overlay(
                        RoundedRectangle(cornerRadius: 22, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.questionDeckPeekBorder, lineWidth: 0.75)
                    )
                    .shadow(color: LobsterTheme.Colors.questionCardAmbientShadow, radius: 6, y: 3)
                    .padding(.horizontal, 8)
                    .frame(height: 28)
                    .offset(y: 7)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .padding(.bottom, showsStackedDeck ? 7 : 0)
    }
}

struct ConversationAdaptiveQuestionBody<Content: View>: View {
    let maxHeight: CGFloat
    @ViewBuilder let content: Content
    @State private var measuredHeight: CGFloat = 0

    var body: some View {
        if #available(iOS 16.0, *) {
            QuestionBodyHeightLimit(maxHeight: maxHeight) {
                ScrollView(.vertical, showsIndicators: true) {
                    content
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.trailing, 2)
                }
            }
        } else {
            ScrollView(.vertical, showsIndicators: measuredHeight > maxHeight) {
                content
                    .fixedSize(horizontal: false, vertical: true)
                    .background(
                        GeometryReader { proxy in
                            Color.clear
                                .onAppear { measuredHeight = proxy.size.height }
                                .onChange(of: proxy.size.height) { measuredHeight = $0 }
                        }
                    )
            }
            .frame(height: measuredHeight > 0 ? min(measuredHeight, maxHeight) : maxHeight)
        }
    }
}

// Cap the proposal used to choose the scrolling fallback, then report the chosen body's height.
@available(iOS 16.0, *)
private struct QuestionBodyHeightLimit: Layout {
    let maxHeight: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let height = min(proposal.height ?? maxHeight, maxHeight)
        return subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width, height: height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews[0].place(at: bounds.origin, anchor: .topLeading, proposal: ProposedViewSize(bounds.size))
    }
}

@ViewBuilder func conversationQuestionOption(
    label: String,
    description: String?,
    selected: Bool,
    multiSelect: Bool,
    canRespond: Bool,
    action: @escaping () -> Void
) -> some View {
    let hasDescription = description?.isEmpty == false
    let content = HStack(alignment: hasDescription ? .top : .center, spacing: 14) {
        if canRespond || selected {
            selectionIndicator(selected: selected, multiSelect: multiSelect)
                .padding(.top, hasDescription ? 2 : 0)
        }
        VStack(alignment: .leading, spacing: 3) {
            RemoteReadableText(
                source: label,
                markdown: true,
                foregroundColor: LobsterTheme.Colors.primaryText,
                typography: .body
            )
            if let description, !description.isEmpty {
                RemoteReadableText(
                    source: description,
                    markdown: true,
                    foregroundColor: LobsterTheme.Colors.secondaryText,
                    typography: .caption
                )
            }
        }
        Spacer(minLength: 0)
    }
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    .contentShape(Rectangle())
    if canRespond {
        Button(action: action) { content }
            .buttonStyle(PlainButtonStyle())
            .accessibility(addTraits: selected ? .isSelected : [])
    } else {
        content
            .accessibilityElement(children: .combine)
            .accessibility(addTraits: selected ? .isSelected : [])
    }
}

@ViewBuilder private func selectionIndicator(selected: Bool, multiSelect: Bool) -> some View {
    if multiSelect {
        ZStack {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(selected ? LobsterTheme.Colors.primaryActionSurface : Color.clear)
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .strokeBorder(
                    selected ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.questionOptionRing,
                    lineWidth: 1.5
                )
            if selected {
                Image(systemName: "checkmark")
                    .lobsterFont(size: 11, weight: .bold)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
            }
        }
        .frame(width: 22, height: 22)
    } else {
        ZStack {
            Circle()
                .fill(selected ? LobsterTheme.Colors.primaryActionSurface : Color.clear)
            Circle()
                .strokeBorder(
                    selected ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.questionOptionRing,
                    lineWidth: 1.5
                )
            if selected {
                Image(systemName: "checkmark")
                    .lobsterFont(size: 11.5, weight: .bold)
                    .foregroundColor(LobsterTheme.Colors.primaryActionText)
            }
        }
        .frame(width: 24, height: 24)
    }
}

func conversationQuestionAction(
    title: String,
    primary: Bool,
    enabled: Bool,
    fullWidth: Bool = false,
    action: @escaping () -> Void
) -> some View {
    Button(action: action) {
        Text(title)
            .lobsterFont(size: 15, weight: primary ? .semibold : .medium)
            .foregroundColor(
                primary
                    ? (enabled ? LobsterTheme.Colors.primaryActionText : LobsterTheme.Colors.primaryActionDisabledText)
                    : LobsterTheme.Colors.primaryText
            )
            .lineLimit(1)
            .padding(.horizontal, primary ? 22 : 20)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 40)
            .background(
                Capsule()
                    .fill(
                        primary
                            ? (enabled ? LobsterTheme.Colors.primaryActionSurface : LobsterTheme.Colors.primaryActionDisabledSurface)
                            : LobsterTheme.Colors.questionSecondaryButtonSurface
                    )
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        primary ? Color.clear : LobsterTheme.Colors.questionSecondaryButtonBorder,
                        lineWidth: 1
                    )
            )
            .contentShape(Capsule())
    }
    .buttonStyle(LobsterScalePressStyle())
    .disabled(!enabled)
    .opacity(enabled ? 1 : (primary ? 0.65 : 0.45))
}


enum RemoteToolContentFormatter {
    struct FileChange: Equatable {
        // nil means a write payload with no original content available.
        let before: String?
        let after: String
    }

    struct DiffStats: Equatable {
        var added: Int
        var removed: Int
    }

    static func diffStats(_ changes: [FileChange]) -> DiffStats? {
        var total = DiffStats(added: 0, removed: 0)
        for change in changes {
            // Keep trailing empty lines, matching desktop's String.split("\n").
            let newLines = change.after.components(separatedBy: "\n")
            guard let before = change.before else {
                total.added += newLines.count
                continue
            }
            let oldLines = before.components(separatedBy: "\n")
            var common = 0
            if oldLines.count <= 500_000 / newLines.count {
                // Same LCS count as desktop, using one row instead of a full matrix.
                var row = Array(repeating: 0, count: newLines.count + 1)
                for old in oldLines {
                    var diagonal = 0
                    for j in newLines.indices {
                        let previous = row[j + 1]
                        row[j + 1] = old == newLines[j] ? diagonal + 1 : max(row[j], previous)
                        diagonal = previous
                    }
                }
                common = row[newLines.count]
            } else {
                // Desktop uses a bounded ten-line lookahead above 500,000 cells.
                var i = 0, j = 0
                while i < oldLines.count && j < newLines.count {
                    if oldLines[i] == newLines[j] {
                        common += 1; i += 1; j += 1
                    } else {
                        let ahead = min(10, max(oldLines.count - i, newLines.count - j))
                        var matched = false
                        for distance in 1...ahead {
                            if i + distance < oldLines.count && oldLines[i + distance] == newLines[j] {
                                i += distance; matched = true; break
                            }
                            if j + distance < newLines.count && oldLines[i] == newLines[j + distance] {
                                j += distance; matched = true; break
                            }
                        }
                        if !matched { i += 1; j += 1 }
                    }
                }
            }
            total.added += newLines.count - common
            total.removed += oldLines.count - common
        }
        return total.added > 0 || total.removed > 0 ? total : nil
    }

    static func fileChanges(toolName: String?, text: String) -> [FileChange] {
        guard let input = dictionary(from: text) else { return [] }
        func replacement(_ value: [String: Any]) -> FileChange? {
            let before = (value["old_string"] ?? value["oldText"] ?? value["old_text"]) as? String
            let after = (value["new_string"] ?? value["newText"] ?? value["new_text"]) as? String
            guard let before = before, let after = after, before != after else { return nil }
            return FileChange(before: before, after: after)
        }
        switch normalized(toolName ?? "") {
        case "edit", "editfile", "multiedit":
            // OpenClaw's edit tool also sends batches; the name is not MultiEdit.
            if let edits = input["edits"] as? [[String: Any]] {
                return edits.compactMap(replacement)
            }
            return replacement(input).map { [$0] } ?? []
        case "write", "writefile":
            guard let content = input["content"] as? String, !content.isEmpty else { return [] }
            return [FileChange(before: nil, after: content)]
        default:
            return []
        }
    }

    static func displayName(_ toolName: String?) -> String {
        guard let toolName = toolName, !toolName.isEmpty else { return "Tool" }
        switch normalized(toolName) {
        case "cron": return "Cron"
        case "exec", "execcommand", "bash", "shell": return "Bash"
        case "read", "readfile": return "Read"
        case "write", "writefile": return "Write"
        case "edit", "editfile": return "Edit"
        case "multiedit": return "MultiEdit"
        case "process": return "Process"
        case "sessionsspawn": return "Subagent"
        default: return toolName
        }
    }

    static func inputDisplay(toolName: String?, text: String) -> String? {
        guard let dictionary = dictionary(from: text) else {
            return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        }
        if let summary = inputSummary(toolName: toolName, dictionary: dictionary) {
            return summary
        }
        return formattedJSON(dictionary)
    }

    static func titleSummary(toolName: String?, text: String) -> String? {
        guard let dictionary = dictionary(from: text),
              let summary = inputSummary(toolName: toolName, dictionary: dictionary) else { return nil }
        switch normalized(toolName ?? "") {
        case "read", "readfile", "write", "writefile", "edit", "editfile", "multiedit":
            let name = (summary as NSString).lastPathComponent
            return name.isEmpty ? summary : name
        default:
            let firstLine = summary.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? summary
            return truncate(firstLine, length: 48)
        }
    }

    static func outputDisplay(_ text: String) -> String {
        guard let dictionary = dictionary(from: text) else { return text }
        for key in ["result", "output", "message", "text"] {
            if let value = dictionary[key] as? String, !value.isEmpty { return value }
        }
        return formattedJSON(dictionary)
    }

    private static func inputSummary(
        toolName: String?, dictionary: [String: Any]
    ) -> String? {
        let keys: [String]
        switch normalized(toolName ?? "") {
        case "exec", "execcommand", "bash", "shell":
            keys = ["command", "cmd", "script"]
        case "read", "readfile", "write", "writefile", "edit", "editfile", "multiedit":
            keys = ["file_path", "path", "filePath", "target_file", "targetFile"]
        case "glob", "grep":
            keys = ["pattern", "query"]
        case "task":
            keys = ["description", "task"]
        case "webfetch":
            keys = ["url"]
        case "process":
            keys = ["action", "sessionId", "session_id"]
        case "sessionsspawn":
            keys = ["agentId", "agent_id", "task"]
        default:
            return nil
        }
        let values = keys.compactMap { dictionary[$0] as? String }.filter { !$0.isEmpty }
        return values.isEmpty ? nil : values.joined(separator: " · ")
    }

    private static func dictionary(from text: String) -> [String: Any]? {
        guard let data = text.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data, options: []),
              let dictionary = object as? [String: Any],
              !dictionary.isEmpty else { return nil }
        return dictionary
    }

    private static func formattedJSON(_ object: Any) -> String {
        // SwiftUI can render the same payload repeatedly, including after a run stops.
        // Dictionary iteration order must not reshuffle visible lines on each render.
        guard JSONSerialization.isValidJSONObject(object),
              let data = try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys]),
              let text = String(data: data, encoding: .utf8) else {
            return String(describing: object)
        }
        return text
    }

    private static func normalized(_ value: String) -> String {
        String(value.lowercased().filter { $0.isLetter || $0.isNumber })
    }

    private static func truncate(_ value: String, length: Int) -> String {
        guard value.count > length else { return value }
        return String(value.prefix(max(0, length - 1))) + "…"
    }
}


private struct RemoteZoomableImageView: UIViewRepresentable {
    let image: UIImage

    func makeUIView(context: Context) -> RemoteImageZoomScrollView {
        let view = RemoteImageZoomScrollView()
        view.setImage(image)
        return view
    }

    func updateUIView(_ uiView: RemoteImageZoomScrollView, context: Context) {
        uiView.setImage(image)
    }
}

private final class RemoteImageZoomScrollView: UIScrollView, UIScrollViewDelegate {
    private let previewImageView = UIImageView()
    private var renderedImage: UIImage?
    private var lastLayoutSize = CGSize.zero
    private var needsBaseLayout = true

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        minimumZoomScale = 1
        maximumZoomScale = 4
        bouncesZoom = true
        showsHorizontalScrollIndicator = false
        showsVerticalScrollIndicator = false
        decelerationRate = .fast
        backgroundColor = .black

        previewImageView.contentMode = .scaleAspectFit
        previewImageView.clipsToBounds = true
        addSubview(previewImageView)

        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(handleDoubleTap(_:)))
        doubleTap.numberOfTapsRequired = 2
        addGestureRecognizer(doubleTap)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setImage(_ image: UIImage) {
        guard renderedImage !== image else { return }
        renderedImage = image
        previewImageView.image = image
        needsBaseLayout = true
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let image = renderedImage, bounds.width > 0, bounds.height > 0 else { return }

        if needsBaseLayout || lastLayoutSize != bounds.size {
            setZoomScale(minimumZoomScale, animated: false)

            let imageSize = image.size
            let scale = min(bounds.width / max(imageSize.width, 1),
                            bounds.height / max(imageSize.height, 1))
            let fittedSize = CGSize(width: imageSize.width * scale, height: imageSize.height * scale)
            previewImageView.frame = CGRect(origin: .zero, size: fittedSize)
            contentSize = fittedSize
            lastLayoutSize = bounds.size
            needsBaseLayout = false
        }

        centerImage()
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? {
        previewImageView
    }

    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        centerImage()
    }

    @objc private func handleDoubleTap(_ gesture: UITapGestureRecognizer) {
        if zoomScale > minimumZoomScale + 0.01 {
            setZoomScale(minimumZoomScale, animated: true)
            return
        }

        let targetScale = min(2.5, maximumZoomScale)
        let point = gesture.location(in: previewImageView)
        let size = CGSize(width: bounds.width / targetScale, height: bounds.height / targetScale)
        let rect = CGRect(
            x: point.x - size.width / 2,
            y: point.y - size.height / 2,
            width: size.width,
            height: size.height
        )
        zoom(to: rect, animated: true)
    }

    private func centerImage() {
        let horizontalInset = max(0, (bounds.width - contentSize.width) / 2)
        let verticalInset = max(0, (bounds.height - contentSize.height) / 2)
        contentInset = UIEdgeInsets(
            top: verticalInset,
            left: horizontalInset,
            bottom: verticalInset,
            right: horizontalInset
        )
    }
}

private extension RemoteCommandPayload {
    var visibleText: String? {
        switch self {
        case .createSession(let text, _, _, _), .sendMessage(let text): return text
        case .preparedInput: return nil
        case .cancelRun: return L10n.source("已申请停止当前任务")
        case .approvalResponse(_, _, _, _, let decision):
            return decision == .approve
                ? L10n.source("正在提交允许操作")
                : L10n.source("正在提交拒绝操作")
        case .questionResponse(_, _, _, _, let action, let answers):
            if answers.keys.contains(RemoteMediaConfirmationPresentation.imageQuestionId)
                || answers.keys.contains(RemoteMediaConfirmationPresentation.videoQuestionId) {
                return L10n.text("conversation.mediaConfirm.submitting")
            }
            return action == .answer
                ? L10n.source("正在提交回答")
                : L10n.source("正在取消问题")
        case .setPermissionPreset(let preset):
            return L10n.source("正在切换权限 · %@", preset.displayName)
        }
    }
}

// Descendant title alignment propagates through the text/action containers.
private enum RemoteNoticeTitleAlignment: AlignmentID {
    static func defaultValue(in dimensions: ViewDimensions) -> CGFloat {
        dimensions[VerticalAlignment.center]
    }
}

private extension VerticalAlignment {
    static let noticeTitleCenter = VerticalAlignment(RemoteNoticeTitleAlignment.self)
}

private struct RemoteConversationNotice: View {
    let title: String
    let detail: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var isInformational = false
    @Environment(\.sizeCategory) private var sizeCategory

    private var tint: Color {
        isInformational ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.catalogWarning
    }

    var body: some View {
        HStack(alignment: .noticeTitleCenter, spacing: 8) {
            LobsterIcon(isInformational ? .infoCircle : .alertCircle, size: 16)
                .foregroundColor(tint)
                .alignmentGuide(.noticeTitleCenter) { $0[VerticalAlignment.center] }
                .accessibilityHidden(true)
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 4) {
                    noticeText
                    retryAction
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .center, spacing: 8) {
                    noticeText
                        .frame(maxWidth: .infinity, alignment: .leading)
                    retryAction
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(tint.opacity(0.035))
        .cornerRadius(10)
        .overlay(RoundedRectangle(cornerRadius: 10)
            .stroke(tint.opacity(0.12), lineWidth: 0.5))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("remote.conversation.statusNotice")
    }

    @ScaledMetric(relativeTo: .body) private var noticeTitleSize = LobsterTypography.emphasis.pointSize

    private var noticeText: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title)
                .lobsterFont(.emphasis)
                .alignmentGuide(.noticeTitleCenter) { dimensions in
                    dimensions[.firstTextBaseline]
                        - LobsterTypography.emphasis.uiFont(at: noticeTitleSize).capHeight / 2
                }
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .fixedSize(horizontal: false, vertical: true)
            if !detail.isEmpty {
                Text(detail)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder private var retryAction: some View {
        if let label = actionTitle, let action = action {
            Button(action: action) {
                Text(label)
                    .lobsterFont(.emphasis)
                    .foregroundColor(LobsterTheme.Colors.catalogAccent)
                    .fixedSize(horizontal: !sizeCategory.isAccessibilityCategory, vertical: true)
                    .padding(.horizontal, 4)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(RemoteNoticeActionStyle())
            .layoutPriority(1)
        }
    }
}

private struct RemoteNoticeActionStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.65 : 1)
            .background(configuration.isPressed
                ? LobsterTheme.Colors.catalogAccent.opacity(0.08) : Color.clear)
            .cornerRadius(6)
    }
}

private struct RemoteNoticeSheet: View {
    let title: String
    let detail: String
    @Environment(\.presentationMode) private var presentationMode

    var body: some View {
        NavigationView {
            ScrollView {
                RemoteConversationNotice(title: title, detail: detail)
                    .padding(20)
            }
            .lobsterDuoLayoutScope()
            .background(LobsterTheme.Colors.modalSurface)
            .lobsterNavigationTitle(L10n.source("连接状态"))
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.source("完成")) { presentationMode.wrappedValue.dismiss() }
                }
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
        .lobsterPresentationSurface()
    }
}

enum MessageFooterLayout {
    static let contentSpacing: CGFloat = 2
    static let spacing: CGFloat = 0
    static let iconSize: CGFloat = 14
    static let buttonWidth: CGFloat = 32
    static let buttonHeight: CGFloat = 44
    static let textTrailingPadding: CGFloat = 9
    static let topPadding: CGFloat = 2
}


struct ConversationMessageStack<Content: View>: View {
    let alignment: HorizontalAlignment
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(alignment: alignment, spacing: MessageFooterLayout.contentSpacing, content: content)
    }
}

struct ConversationShareButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            LobsterIcon(.share, size: MessageFooterLayout.iconSize)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(width: MessageFooterLayout.buttonWidth, height: MessageFooterLayout.buttonHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.text("conversation.share.entry"))
    }
}

struct ConversationCopyButton: View {
    let copied: Bool
    let label: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            LobsterIcon(copied ? .check : .copy, size: MessageFooterLayout.iconSize)
                .foregroundColor(copied ? LobsterTheme.Colors.accent : LobsterTheme.Colors.secondaryText)
                .frame(width: MessageFooterLayout.buttonWidth, height: MessageFooterLayout.buttonHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? L10n.source("已复制") : label)
    }
}

struct ConversationAssistantFooter<Actions: View>: View {
    let timestamp: String?
    let modelName: String?
    let credits: TurnCreditsDisplay?
    let copied, canCopy: Bool
    let copy: () -> Void
    @ViewBuilder let actions: () -> Actions

    init(
        timestamp: String?,
        modelName: String?,
        usage: RemoteTurnUsage? = nil,
        credits: TurnCreditsDisplay? = nil,
        copied: Bool,
        canCopy: Bool,
        copy: @escaping () -> Void,
        @ViewBuilder actions: @escaping () -> Actions
    ) {
        self.timestamp = timestamp
        self.modelName = modelName
        self.credits = credits ?? usage?.display
        self.copied = copied
        self.canCopy = canCopy
        self.copy = copy
        self.actions = actions
    }

    private var normalizedModelName: String? {
        guard let trimmed = modelName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else { return nil }
        return trimmed
    }

    var body: some View {
        HStack(spacing: MessageFooterLayout.spacing) {
            if let timestamp, !timestamp.isEmpty {
                Text(timestamp)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.trailing, MessageFooterLayout.textTrailingPadding)
            }
            ConversationCopyButton(copied: copied, label: L10n.source("复制回复"), action: copy)
                .disabled(!canCopy)
            actions()
            if normalizedModelName != nil || credits != nil {
                ConversationAssistantMetaButton(modelName: normalizedModelName, credits: credits)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, MessageFooterLayout.topPadding)
    }
}

private struct TurnUsageActionKey: EnvironmentKey {
    static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
    var openTurnUsage: () -> Void {
        get { self[TurnUsageActionKey.self] }
        set { self[TurnUsageActionKey.self] = newValue }
    }
}

@available(iOS 16.4, *)
private struct TurnUsageCard: View {
    let model: String?
    let credits: TurnCreditsDisplay
    let details: TurnTokenDetails
    let openUsage: () -> Void
    @State private var copied = false

    private var displayModel: String? {
        guard let model, let start = model.lastIndex(where: { $0 == "（" || $0 == "(" }),
              model.hasSuffix("）") || model.hasSuffix(")") else { return model }
        return String(model[model.index(after: start)...].dropLast())
    }

    var body: some View {
        ViewThatFits(in: .vertical) {
            content.fixedSize(horizontal: false, vertical: true)
            ScrollView { content }
        }
        .frame(idealWidth: 286, maxWidth: 286)
        .lobsterPresentationSurface()
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(L10n.text("conversation.tokens.title"))
                Spacer()
                if let period = details.periodLabel {
                    HStack(spacing: 4) {
                        LobsterIcon(.usageClock, size: 12)
                        Text(period).font(.system(size: 11))
                    }
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(Color.secondary.opacity(0.09), in: Capsule())
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(verbatim: credits.formattedFooterValue)
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                if credits.displayCreditsUsed != nil { Text(L10n.text("conversation.footer.credits")) }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("credits.turn")
            Color(red: 0.075, green: 0.75, blue: 0.506).frame(height: 1.5)
            HStack(spacing: 6) {
                Circle().fill(Color.green).frame(width: 6, height: 6)
                Text(L10n.text("conversation.tokens.chat"))
                Spacer()
                Text(verbatim: credits.formattedFooterValue)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .fontWeight(.medium)
            if let displayModel {
                Text(verbatim: displayModel).padding(.leading, 12)
                    .accessibilityIdentifier("conversation.assistant.meta.model")
            }
            VStack(spacing: 5) {
                ForEach(details.tokenRows(compact: true)) { row in
                    HStack(spacing: 5) {
                        Text(verbatim: row.title + " " + row.value)
                        Spacer(minLength: 0)
                        if let amount = row.credits { Text(verbatim: amount) }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.leading, 9)
            .overlay(alignment: .leading) { Rectangle().fill(Color.secondary.opacity(0.15)).frame(width: 1) }
            .padding(.leading, 12)
            .accessibilityIdentifier("conversation.assistant.meta.tokens")
            if let speed = details.speedLabel {
                Text(verbatim: L10n.text("conversation.tokens.speed") + " " + speed)
            }
            if let amount = details.savings {
                HStack(spacing: 6) {
                    LobsterIcon(.usageInfo, size: 14)
                    Text(L10n.text("conversation.tokens.saved", amount))
                }
            }
            Divider()
            HStack {
                Button {
                    let rows = details.rows.map { [$0.title, $0.value, $0.credits].compactMap { $0 }.joined(separator: "  ") }
                    UIPasteboard.general.string = ([model, credits.formattedFooterValue + " " + L10n.text("conversation.footer.credits")].compactMap { $0 } + rows).joined(separator: "\n")
                    copied = true
                } label: {
                    HStack(spacing: 6) {
                        LobsterIcon(.copy, size: 14)
                        Text(copied ? L10n.source("已复制") : L10n.text("cloud.error.copyDiagnostics"))
                    }.frame(minHeight: 32)
                }
                Spacer()
                Button(action: openUsage) {
                    HStack(spacing: 5) {
                        Text(L10n.source("用量明细"))
                        LobsterIcon(.usageExternal, size: 12)
                    }.foregroundColor(.blue).frame(minHeight: 32)
                }.accessibilityIdentifier("conversation.usage.open")
            }
            .buttonStyle(.plain)
        }
        .lobsterFont(.caption)
        .monospacedDigit()
        .foregroundColor(LobsterTheme.Colors.secondaryText)
        .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 5)

    }
}

private struct ConversationAssistantMetaButton: View {
    @Environment(\.openTurnUsage) private var openUsage
    let modelName: String?
    let credits: TurnCreditsDisplay?
    @State private var showsDetails = false

    private var moreIcon: some View {
        Image(systemName: "ellipsis")
            .font(.system(size: MessageFooterLayout.iconSize, weight: .medium))
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .frame(width: MessageFooterLayout.buttonWidth, height: MessageFooterLayout.buttonHeight)
            .contentShape(Rectangle())
    }

    var body: some View {
        if #available(iOS 16.4, *) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                showsDetails = true
            } label: {
                moreIcon
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.text("conversation.footer.more"))
            .accessibilityIdentifier("conversation.assistant.more")
            .popover(isPresented: $showsDetails) {
                Group {
                    if let credits, let details = credits.details {
                        TurnUsageCard(model: modelName, credits: credits, details: details) {
                            showsDetails = false
                            openUsage()
                        }
                    } else {
                        popoverContent
                    }
                }
                .presentationCompactAdaptation(.popover)
            }
        } else {
            Menu {
                if let modelName {
                    Button {} label: {
                        Label {
                            Text(verbatim: "\(L10n.source("模型")) · \(modelName)")
                        } icon: {
                            Image(systemName: "cpu")
                        }
                    }
                }
                if let credits {
                    Button {} label: {
                        Label {
                            Text(verbatim: "\(L10n.text("conversation.footer.credits")) · \(credits.formattedFooterValue)")
                        } icon: {
                            Image(systemName: "circle.grid.2x1")
                        }
                    }
                    ForEach(credits.details?.rows ?? []) { row in
                        Text(verbatim: [row.title, row.value, row.credits].compactMap { $0 }.joined(separator: " · "))
                    }
                    if credits.details != nil {
                        Button(L10n.source("用量明细"), action: openUsage)
                    }
                }
            } label: {
                moreIcon
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.text("conversation.footer.more"))
            .accessibilityIdentifier("conversation.assistant.more")
        }
    }

    private var popoverContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let modelName {
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    HStack(spacing: 6) {
                        LobsterIcon(.model, size: 13)
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .accessibilityHidden(true)
                        Text(L10n.source("模型"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                    Spacer(minLength: 16)
                    Text(verbatim: modelName)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("conversation.assistant.meta.model")
            }
            if modelName != nil && credits != nil {
                Divider()
            }
            if let credits {
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    HStack(spacing: 6) {
                        LobsterIcon(.creditsConsumed, size: 13)
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .accessibilityHidden(true)
                        Text(L10n.text("conversation.footer.credits"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                    Spacer(minLength: 16)
                    Text(verbatim: credits.formattedFooterValue)
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .monospacedDigit()
                        .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(Text(verbatim: "\(L10n.text("conversation.footer.credits")) \(credits.formattedFooterValue)"))
                .accessibilityValue(Text(credits.statusLabel))
                .accessibilityIdentifier("credits.turn")
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(minWidth: 168, maxWidth: 260, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .lobsterPresentationSurface()
    }
}

struct ConversationWaitingRow: View {
    let text: String
    var animating = true
    var waitingForFirstOutput = false
    var body: some View {
        if animating && waitingForFirstOutput {
            RemoteActiveProcessIndicator(waitingForFirstOutput: true)
        } else {
            RemoteActiveProcessIndicator(label: text, animating: animating)
        }
    }
}

struct ConversationMenuButton: View {
    let disabled: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) { ConversationMenuIcon() }
            .buttonStyle(LobsterScalePressStyle())
            .disabled(disabled)
            .opacity(disabled ? 0.4 : 1)
            .accessibilityLabel(L10n.source("会话操作"))
            .accessibilityIdentifier("conversation.menu")
    }
}

private struct ConversationMenuIcon: View {
    var body: some View {
        Image(systemName: "ellipsis")
            .font(.system(size: 16, weight: .semibold))
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .frame(width: 40, height: 40)
            .lobsterGlassControl(in: Circle())
            .frame(width: LobsterTheme.Metrics.iconButton, height: LobsterTheme.Metrics.iconButton)
            .contentShape(Circle())
    }
}

extension RemotePermissionPreset {
    var permissionIcon: LobsterIconName {
        switch self {
        case .readOnly: return .permissionEye
        case .workspaceWrite: return .permissionShieldCheck
        case .fullAccess: return .permissionShieldExclamation
        }
    }
}

struct RemotePermissionPresetPicker: View {
    let selected: RemotePermissionPreset?
    let finish: (RemotePermissionPreset?) -> Void
    @State private var confirm = false
    private let warning = LobsterTheme.Colors.catalogWarning

    var body: some View {
        if #available(iOS 16, *) {
            panel.presentationDetents([.height(confirm ? 500 : 364), .large])
                .presentationDragIndicator(.visible)
        } else {
            panel
        }
    }

    private var panel: some View {
        VStack(spacing: 8) {
            ZStack(alignment: .leading) {
                Text(confirm ? L10n.source("确认启用完全权限？") : L10n.source("权限模式"))
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .padding(.horizontal, 44).frame(maxWidth: .infinity)
                    .accessibilityAddTraits(.isHeader)
                ModelPickerGlassCircleButton(
                    systemImage: "xmark", accessibilityLabel: L10n.source("关闭"),
                    accessibilityIdentifier: "permission.close", action: { finish(nil) }
                )
            }.frame(minHeight: 48)
            ScrollView {
                if confirm {
                    VStack(alignment: .leading, spacing: 14) {
                        Text(L10n.source("启用完全权限后，智能体将在未经逐项确认的情况下，在此计算机上直接执行命令、访问网络以及创建和编辑文件。这包括但不限于：")).lobsterFont(size: 15)
                        risk(.permissionFolder, L10n.source("文件和文件夹"), L10n.source("读取、创建、修改、上传或删除此计算机上任意位置的文件"))
                        risk(.permissionCommandLine, L10n.source("终端命令"), L10n.source("运行命令、安装软件和更改系统设置"))
                        risk(.permissionGlobeAlt, L10n.source("互联网和已连接的应用"), L10n.source("访问网站、发送数据并使用已启用的技能或插件"))
                        Text(L10n.source("这会带来敏感数据丢失或泄露、提示注入等风险。仅建议在你信任当前任务时使用，随时可在权限模式中切回。")).lobsterFont(size: 14)
                            .foregroundColor(LobsterTheme.Colors.approvalDestructiveTitle)
                            .padding(12).background(RoundedRectangle(cornerRadius: 14).fill(LobsterTheme.Colors.approvalDestructiveSurface))
                    }.padding(.horizontal, 8)
                } else {
                    VStack(spacing: 0) {
                        ForEach(RemotePermissionPreset.allCases) { preset in
                            if preset != RemotePermissionPreset.allCases.first {
                                ModelPickerFlatDivider(horizontalInset: 4)
                            }
                            option(preset)
                        }
                    }
                }
            }.id(confirm)
            if confirm {
                HStack(spacing: 12) {
                    Button { confirm = false } label: {
                        Text(L10n.source("取消")).frame(maxWidth: .infinity, minHeight: 48)
                            .background(Capsule().fill(LobsterTheme.Colors.modalButtonSurface))
                    }.accessibilityIdentifier("permission.cancel")
                    Button { finish(.fullAccess) } label: {
                        Text(L10n.source("启用完全权限")).foregroundColor(LobsterTheme.Colors.surface)
                            .frame(maxWidth: .infinity, minHeight: 48).background(Capsule().fill(LobsterTheme.Colors.approvalDestructiveTitle))
                    }.accessibilityIdentifier("permission.enable")
                }.lobsterFont(size: 16, weight: .semibold).padding(.bottom, 8)
            }
        }
        .buttonStyle(LobsterScalePressStyle())
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .padding(.horizontal, 16).padding(.top, 14)
        .modelPickerSheetSurface()
    }

    private func risk(_ icon: LobsterIconName, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            LobsterIcon(icon, size: 20).frame(width: 24, height: 22)
            labels(title, detail)
        }
    }

    private func labels(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).lobsterFont(size: 16)
            Text(detail).lobsterFont(size: 14).lineSpacing(2).foregroundColor(LobsterTheme.Colors.secondaryText)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func option(_ preset: RemotePermissionPreset) -> some View {
        let active = preset == selected
        return Button {
            if active { finish(nil) }
            else if preset == .fullAccess { confirm = true }
            else { finish(preset) }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                LobsterIcon(preset.permissionIcon, size: 22)
                    .foregroundColor(preset == .fullAccess ? warning : LobsterTheme.Colors.primaryText)
                    .frame(width: 24, height: 22)
                labels(preset.displayName, description(preset))
                if active {
                    ModelPickerFlatCheckmark()
                }
            }.padding(.horizontal, 4).padding(.vertical, 14).contentShape(Rectangle())
        }
        .buttonStyle(ModelPickerFlatRowButtonStyle())
        .accessibilityIdentifier("permission." + preset.rawValue)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func description(_ preset: RemotePermissionPreset) -> String {
        switch preset {
        case .readOnly: return L10n.source("仅读取和分析内容，不直接修改文件；涉及写入或命令时需确认")
        case .workspaceWrite: return L10n.source("工作区内自动读写和执行常规命令；越界或敏感操作时再确认")
        case .fullAccess: return L10n.source("自动执行所有操作，不再反复弹窗确认（仅建议在信任任务时开启）")
        }
    }
}

private struct DesktopHistorySheet: View {
    @ObservedObject var model: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    let kind: DesktopHistoryKind
    @Binding var drafts: [String: RunQuestionDraft]
    let openSession: (RemoteSessionSummary) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var history = DesktopHistoryPage.Pagination()
    @State private var busy = false
    @State private var failed = false

    var body: some View {
        NavigationView {
            List {
                Section {
                    Text(verbatim: device.displayName)
                    if kind == .im {
                        Text(L10n.text("automationHistory.read")).foregroundColor(.secondary)
                    }
                }
                ForEach(history.items) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: item.title).font(.headline)
                        Text(verbatim: RemoteSessionLabels.messageTime(item.occurredAt) + " · " + item.status.title)
                            .font(.caption).foregroundColor(.secondary)
                        if item.deliveryFailed { Text(L10n.text("automationHistory.missed")).foregroundColor(.orange) }
                        if !item.question.isEmpty { Text(verbatim: item.question).fontWeight(.medium) }
                        if item.answer.isEmpty {
                            Text(L10n.text("automationHistory.none")).foregroundColor(.secondary)
                        } else {
                            Text(verbatim: item.answer)
                            if item.partial { Text(L10n.text("automationHistory.partial")).font(.caption) }
                        }
                        if kind == .scheduled || item.allowsIndependentTask || item.linkedSession != nil {
                            RunQuestionEditor(model: model, device: device, item: item,
                                              draft: $drafts[device.deviceId + "/" + item.id], openSession: openSession)
                        }
                    }
                    .padding(.vertical, 6)
                    .textSelection(.enabled)
                }
                if busy {
                    ProgressView()
                } else if failed {
                    Text(L10n.text("automationHistory.error"))
                    Button(L10n.text("automationHistory.retry"), action: load)
                } else if history.cursor != nil {
                    Button(L10n.text("automationHistory.more"), action: load)
                } else if history.items.isEmpty {
                    Text(L10n.text("automationHistory.empty"))
                }
            }
            .navigationTitle(kind.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.text("automationHistory.close")) { dismiss() }
                }
            }
        }
        .navigationViewStyle(.stack)
        .onAppear { if history.isInitial { load() } }
    }

    private func load() {
        guard !busy else { return }
        busy = true
        failed = false
        let requested = history.cursor
        model.loadDesktopHistory(device: device.deviceId, kind: kind, cursor: requested) { result in
            guard history.cursor == requested else { return }
            busy = false
            switch result {
            case .success(let page):
                failed = !history.append(page, after: requested, kind: kind)
            case .failure:
                failed = true
            }
        }
    }
}

private struct RunQuestionEditor: View {
    @ObservedObject var model: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    let item: DesktopHistoryPage.Item
    @Binding var draft: RunQuestionDraft?
    let openSession: (RemoteSessionSummary) -> Void
    @State private var busy = false
    @State private var visible = false
    @State private var linked: String?
    @State private var creatingTask = false
    @State private var unavailable = false

    private var session: String? { linked ?? item.linkedSession }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let id = session {
                if let unsent = draft, unsent.valid, unsent.acceptedSessionId != id {
                    Text(L10n.text("automationHistory.unsent")).font(.caption).foregroundColor(.secondary)
                    Text(verbatim: unsent.text).textSelection(.enabled)
                }
                Button(L10n.text("automationHistory.open")) { open(id) }.disabled(busy)
            } else if item.allowsIndependentTask && !creatingTask && draft == nil && model.supportsRunQuestions {
                Button(L10n.text("automationHistory.imCreate")) { creatingTask = true }
            } else if (item.acceptsQuestion || item.allowsIndependentTask) && model.supportsRunQuestions {
                if device.hasControlAccess && device.supportsSessionCreation {
                    Text(item.allowsIndependentTask ? L10n.text("automationHistory.imHint") : L10n.text("automationHistory.hint"))
                        .font(.caption).foregroundColor(.secondary)
                    TextField(item.allowsIndependentTask ? L10n.text("automationHistory.imAsk") : L10n.text("automationHistory.ask"), text: Binding(
                        get: { draft?.text ?? "" },
                        set: { if $0.utf16.count <= 4000 { draft = RunQuestionDraft($0) } }
                    )).textFieldStyle(.roundedBorder).disabled(busy)
                    if !model.isNetworkAvailable || !device.isOnline {
                        Text(L10n.text("automationHistory.offline")).font(.caption).foregroundColor(.secondary)
                    }
                    Button(item.allowsIndependentTask ? L10n.text("automationHistory.imSend") : L10n.text("automationHistory.send"), action: submit)
                        .disabled(busy || draft?.valid != true || !model.canAskAboutRun(on: device))
                } else {
                    Text(L10n.text("automationHistory.control")).font(.caption).foregroundColor(.secondary)
                }
            }
            if busy { ProgressView() }
            if unavailable {
                Text(L10n.text("automationHistory.pending")).font(.caption).foregroundColor(.secondary)
            }
        }
        .buttonStyle(.borderless)
        .onAppear { visible = true }
        .onDisappear { visible = false }
    }

    private func submit() {
        guard !busy, let value = draft, value.valid else { return }
        busy = true
        unavailable = false
        model.askAboutRun(device: device, item: item, draft: value) { result in
            busy = false
            guard let result = result else { unavailable = true; return }
            linked = result.sessionId
            if result.submitted && value == draft {
                draft?.acceptedSessionId = result.sessionId
                if visible { open(result.sessionId) }
            }
        }
    }

    private func open(_ id: String) {
        busy = true
        unavailable = false
        model.openRunConversation(id, device: device.deviceId) { summary in
            busy = false
            guard let summary = summary else { unavailable = true; return }
            if draft?.acceptedSessionId == id { draft = nil }
            if visible { openSession(summary) }
        }
    }
}
