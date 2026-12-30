import SwiftUI
import AVFoundation
import Combine
import UIKit
import PhotosUI
import UniformTypeIdentifiers
import Toaster
import os.log

extension CloudCatalog.InputPolicy {
    func validateSelection(_ items: [HomeAttachment]) throws {
        guard items.count <= maxInputFiles, let limit = Int64(maxInputBytes) else { throw CloudFileError.limitExceeded }
        var remaining = limit
        for item in items {
            let file = try item.cloudFileMetadata()
            try validate(name: file.name, bytes: file.bytes)
            guard file.bytes > 0 else { throw HomeAttachmentConversionError.unreadable }
            guard file.bytes <= remaining else { throw CloudFileError.totalTooLarge(limit) }
            remaining -= file.bytes
        }
    }
}

enum HomeAttachmentPolicy {
    // The server policy is authoritative at send time. This only bounds the picker UI.
    static let maximumImageCount = 10
    static let maximumImagePixelDimension: CGFloat = 2_048
}

enum HomeAttachment: Identifiable {
    case image(id: UUID, image: UIImage)
    case file(id: UUID, url: URL, name: String? = nil, mimeType: String? = nil, ownedFile: OwnedAttachmentFile? = nil)

    var id: UUID {
        switch self {
        case .image(let id, _), .file(let id, _, _, _, _): return id
        }
    }

    var displayName: String {
        switch self {
        case .image: return L10n.source("图片")
        case .file(_, let url, let name, _, _): return name ?? url.lastPathComponent
        }
    }

    static func importedDocument(from url: URL, keepCopy: Bool) async throws -> HomeAttachment {
        if let file = await WrappedVideoFile.resolve(url, name: url.lastPathComponent) {
            return .file(id: UUID(), url: file.url, name: file.url.lastPathComponent, mimeType: file.mimeType, ownedFile: file)
        }
        guard keepCopy else { return .file(id: UUID(), url: url) }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let file = try ComposerFileCopy(copying: url)
        return .file(id: UUID(), url: file.url, ownedFile: file)
    }

    func cloudFileMetadata() throws -> (name: String, bytes: Int64) {
        switch self {
        case .image(_, let image):
            guard let data = image.jpegData(compressionQuality: 0.9) else { throw HomeAttachmentConversionError.unreadable }
            return ("image.jpg", Int64(data.count))
        case .file(_, let url, let name, _, _):
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize else {
                throw HomeAttachmentConversionError.unreadable
            }
            return (name ?? url.lastPathComponent, Int64(size))
        }
    }

    func remoteUpload() throws -> RemoteUploadAttachment {
        switch self {
        case .image(let id, let image):
            guard let data = image.jpegData(compressionQuality: 0.9), !data.isEmpty else {
                throw HomeAttachmentConversionError.unreadable
            }
            return try RemoteUploadAttachment.stage(
                fileName: "image-\(id.uuidString.lowercased()).jpg",
                mimeType: "image/jpeg", data: data, intent: .image
            )
        case .file(_, let url, let name, let mimeType, let ownedFile):
            return try withExtendedLifetime(ownedFile) {
                try RemoteUploadAttachment.stage(
                    fileName: name ?? url.lastPathComponent, mimeType: mimeType ?? Self.mimeType(for: url.pathExtension),
                    sourceURL: url,
                    intent: (mimeType?.hasPrefix("image/") ?? Self.imageExtensions.contains(url.pathExtension.lowercased())) ? .image : .file
                )
            }
        }
    }

    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "webp", "gif"]

    private static func mimeType(for fileExtension: String) -> String {
        switch fileExtension.lowercased() {
        case "md": return "text/markdown"
        case "txt", "js", "jsx", "ts", "tsx", "py", "java", "go", "rs", "c", "h", "cpp", "hpp", "css", "sql", "sh": return "text/plain"
        case "csv": return "text/csv"
        case "json": return "application/json"
        case "yaml", "yml": return "application/yaml"
        case "xml": return "application/xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "pdf": return "application/pdf"
        case "docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        case "xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        case "pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        case "mp3": return "audio/mpeg"
        case "wav": return "audio/wav"
        case "m4a": return "audio/mp4"
        case "mp4": return "video/mp4"
        case "mov": return "video/quicktime"
        case "m4v": return "video/x-m4v"
        case "webm": return "video/webm"
        default: return "application/octet-stream"
        }
    }
}

private enum HomeAttachmentConversionError: LocalizedError {
    case unreadable
    var errorDescription: String? { L10n.source("无法读取所选附件，请重新选择。") }
}

enum HomeAttachmentPicker: Int, Identifiable {
    case file
    case photo
    case camera

    var id: Int { rawValue }

    var logValue: String {
        switch self {
        case .file: return "file"
        case .photo: return "photo"
        case .camera: return "camera"
        }
    }
}

struct HomeView: View {
    @ObservedObject var viewModel: HomeViewModel
    @ObservedObject var remoteSessionsViewModel: RemoteSessionsViewModel
    let newTaskGeneration: Int
    let openDrawer: () -> Void
    let openDevices: () -> Void
    var openConnectComputer: (() -> Void)? = nil
    var isMascotActive = true
    var dailyCheckInBanner: HomeDailyCheckInBanner? = nil
    var isLoggedIn = false
    var creditsBalance: String? = nil
    var openCredits: (() -> Void)? = nil
    var openLogin: (() -> Void)? = nil
    var drawerBadgeState: HomeDrawerBadgeState = .none
    var scheduleAgent: Binding<ScheduleAgentDraft?> = .constant(nil)

    var body: some View {
        HomeMainContent(
            viewModel: viewModel,
            remoteSessionsViewModel: remoteSessionsViewModel,
            newTaskGeneration: newTaskGeneration,
            openDrawer: openDrawer,
            openDevices: openDevices,
            openConnectComputer: openConnectComputer,
            isMascotActive: isMascotActive,
            dailyCheckInBanner: dailyCheckInBanner,
            isLoggedIn: isLoggedIn,
            creditsBalance: creditsBalance,
            openCredits: openCredits,
            openLogin: openLogin,
            drawerBadgeState: drawerBadgeState,
            scheduleAgent: scheduleAgent
        )
        .background(LobsterTheme.Colors.surface.edgesIgnoringSafeArea(.all))
        .accentColor(LobsterTheme.Colors.accent)
    }
}

private enum HomeConfigurationPicker: Int, Identifiable {
    case model, cloudModel, agent

    var id: Int { rawValue }
}

private struct HomeMainContent: View {
    @Environment(\.scheduleCreation) private var createSchedule
    @State private var confirmTextOnly = false
    @EnvironmentObject private var cloud: CloudWorkspace
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var viewModel: HomeViewModel
    @ObservedObject var remoteSessionsViewModel: RemoteSessionsViewModel
    let newTaskGeneration: Int
    let openDrawer: () -> Void
    let openDevices: () -> Void
    var openConnectComputer: (() -> Void)? = nil
    let isMascotActive: Bool
    var dailyCheckInBanner: HomeDailyCheckInBanner? = nil
    var isLoggedIn = false
    var creditsBalance: String? = nil
    var openCredits: (() -> Void)? = nil
    var openLogin: (() -> Void)? = nil
    var drawerBadgeState: HomeDrawerBadgeState = .none
    @Binding var scheduleAgent: ScheduleAgentDraft?
    @State private var attachments: [HomeAttachment] = []
    @State private var cloudDraftID = UUID()
    @State private var submittedCloudAttachments = Set<UUID>()
    @State private var isAttachmentMenuPresented = false
    @State private var activeAttachmentPicker: HomeAttachmentPicker?
    @State private var attachmentErrorTitle = L10n.source("无法添加附件")
    @State private var attachmentErrorMessage: String?
    @State private var dockedKeyboardFrame = CGRect.null
    @State private var activeConfigurationPicker: HomeConfigurationPicker?
    @State private var inputGeneration = UUID()
    @State private var preparingDesktopAttachments = false
    @State private var preparingCloudIdentity: UUID?
    @State private var statusBannerHighlightToken = 0
    @State private var retryBannerAvailability: RemoteDesktopHomeAvailability?

    private var executionTarget: HomeExecutionTarget {
        HomeExecutionTarget(identity: cloud.identityGeneration, isCloud: cloud.isCloud,
                            deviceID: remoteSessionsViewModel.selectedCreateDevice?.deviceId)
    }

    private var isPreparingAttachments: Bool {
        preparingDesktopAttachments || preparingCloudIdentity == cloud.identityGeneration
            || (!cloud.isCloud && activeAttachmentPicker == .file)
    }

    private var awaitingCloudInitialTarget: Bool {
        cloud.discovery == .loading && cloud.capabilities == nil
    }

    private var desktopAvailability: RemoteDesktopHomeAvailability {
        remoteSessionsViewModel.homeDesktopAvailability
    }

    private var desktopBannerAvailability: RemoteDesktopHomeAvailability? {
        guard isLoggedIn, !cloud.isCloud, !awaitingCloudInitialTarget else { return nil }
        if desktopAvailability == .loading { return retryBannerAvailability }
        return desktopAvailability.showsStatusBanner ? desktopAvailability : nil
    }

    private var desktopInputLockedPlaceholder: String? {
        guard isLoggedIn, !cloud.isCloud, !awaitingCloudInitialTarget else { return nil }
        switch desktopAvailability {
        case .ready, .loading:
            return nil
        case .deviceOffline:
            return L10n.text("home.composer.locked.offline")
        case .syncOnly:
            return L10n.text("home.composer.locked.syncOnly")
        case .remoteDisabled:
            return L10n.text("home.composer.locked.remoteDisabled")
        case .networkOffline:
            return L10n.text("home.composer.locked.networkOffline")
        case .noDevice:
            return L10n.text("home.composer.locked.noDevice")
        case .blocked, .statusUnknown, .unsupportedControl:
            return L10n.text("home.composer.locked.unavailable")
        }
    }

    private var hasCloudSwitchOption: Bool {
        cloud.capabilities != nil
    }

    private var hasAnySwitchOption: Bool {
        hasCloudSwitchOption || remoteSessionsViewModel.hasOtherAvailableDesktop
    }

    @State private var initialPermission: RemotePermissionPreset?
    @State private var choosingPermission = false
    @State private var composerGeneration = 0
    @State private var composerFocusRequest = 0
    @State private var pendingHomeSubmission: (commandId: String, text: String)?
    @State private var isRecommendationSheetPresented = false
    @State private var selectedRecommendationID = ""
    @State private var pendingRecommendationFocus = false

    private var homeQuickActions: [HomeQuickAction] {
        if cloud.isCloud {
            let model = cloud.catalogPresentation == .ready ? cloud.model : nil
            let title: String
            switch cloud.catalogPresentation {
            case .loading: title = L10n.text("cloud.picker.loadingChip")
            case .ready where cloud.hasModelsToChoose:
                title = model?.displayName ?? L10n.source("选择模型")
            default: title = L10n.text("cloud.picker.unavailableChip")
            }
            return [HomeQuickAction(modelIconIdentity: model?.iconIdentity,
                                    id: "model", title: title, icon: .agent, showsNotification: false)]
        }
        guard let device = remoteSessionsViewModel.selectedCreateDevice,
              desktopAvailability.canSendTask else { return [] }
        let presentation = remoteSessionsViewModel.createModelPresentation(on: device)
        let displayedModel = presentation.resolution?.model
        let modelTitle: String
        let needsModelSelection: Bool
        switch presentation {
        case .model(let resolution):
            modelTitle = resolution.model.displayName
            needsModelSelection = false
        case .loading:
            modelTitle = L10n.text("cloud.picker.loadingChip")
            needsModelSelection = false
        case .selectModel:
            modelTitle = L10n.source("选择模型")
            needsModelSelection = true
        case .unavailable:
            modelTitle = L10n.source("模型信息暂不可用")
            needsModelSelection = false
        }
        return [
            HomeQuickAction(
                modelIconIdentity: displayedModel
                    .map { ModelIconIdentity(name: $0.displayName, provider: $0.providerLabel, modelID: $0.modelId) },
                isCustomModel: displayedModel?.source == .custom,
                id: "model",
                title: modelTitle,
                icon: .deepSeek, showsNotification: needsModelSelection
            )
        ]
    }

    var body: some View {
        GeometryReader { geometry in
            let contentReady = !self.viewModel.isLoading && self.viewModel.errorMessage == nil
            let desktopAgent = contentReady && !cloud.isCloud ? self.headerAgent : nil
            let customAgent = desktopAgent.flatMap { $0.isMain ? nil : $0 }
            let showsRecommendations = contentReady && activeSchedule == nil && self.dockedKeyboardFrame.isNull
            VStack(spacing: 0) {

                if self.viewModel.isLoading {
                    HomeLoadingView()
                        .modifier(HomeKeyboardDismissArea())
                } else if let errorMessage = self.viewModel.errorMessage {
                    HomeErrorView(message: errorMessage, retry: self.viewModel.load)
                        .modifier(HomeKeyboardDismissArea())
                } else {
                    let selectedDevice = remoteSessionsViewModel.selectedCreateDevice
                    let isRefreshingAgent = selectedDevice.map {
                        remoteSessionsViewModel.loadingAgentCatalogDeviceIds.contains($0.deviceId)
                    } ?? false
                    let canSwitchAgent = selectedDevice.map {
                        remoteSessionsViewModel.supportsAgentSelection(on: $0)
                    } ?? false
                    if let bannerAvailability = self.desktopBannerAvailability {
                        HomeDesktopStatusBanner(
                            availability: bannerAvailability,
                            hasCloudOption: self.hasCloudSwitchOption,
                            hasOtherOnlineDesktop: self.remoteSessionsViewModel.hasOtherAvailableDesktop,
                            isRetrying: self.remoteSessionsViewModel.isRefreshingDesktopStatus || self.desktopAvailability == .loading,
                            highlightToken: self.statusBannerHighlightToken,
                            onSwitch: self.hasAnySwitchOption ? self.openDevices : nil,
                            onConnect: self.openConnectComputer ?? self.openDevices,
                            onRetry: self.retryDesktopStatus
                        )
                        .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                        .padding(.top, 4)
                        .padding(.bottom, 4)
                        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                        .frame(maxWidth: .infinity)
                        .transition(self.reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
                    }
                    if let tag = activeSchedule {
                        ScheduleAgentSuggestions(showExamples: tag.text.isEmpty) { example in
                            guard scheduleAgent?.id == tag.id, scheduleAgent?.text.isEmpty == true else { return }
                            scheduleAgent?.text = example
                            composerFocusRequest += 1
                        }
                        .modifier(HomeKeyboardDismissArea())
                    } else if !duo || self.dockedKeyboardFrame.isNull {
                    HomeWorkspace(
                        content: self.viewModel.content,
                        showsRecommendations: showsRecommendations,
                        dailyCheckInBanner: self.dailyCheckInBanner,
                        customAgent: customAgent,
                        isRefreshingAgent: isRefreshingAgent,
                        onRefreshAgent: selectedDevice.map { device in
                            {
                                LobsterHaptics.play(.selectionChanged)
                                self.remoteSessionsViewModel.refreshAgents(on: device)
                            }
                        },
                        onSwitchAgent: canSwitchAgent ? self.openCurrentAgentPicker : nil,
                        openCategory: self.selectRecommendation
                    )
                    .modifier(HomeKeyboardDismissArea())
                    } else {
                        // Keep scarce keyboard-visible height for configuration and input.
                        // The workspace contains only decorative/recommendation content.
                        Color.clear.frame(maxHeight: .infinity)
                            .modifier(HomeKeyboardDismissArea())
                    }

                    if isLoggedIn, !awaitingCloudInitialTarget, activeSchedule == nil,
                       cloud.isCloud || desktopAvailability.canSendTask {
                        Text(L10n.text(cloud.isCloud ? "home.execution.cloud" : "home.execution.desktop"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                            .accessibilityIdentifier("home.execution.scope")
                    }
                    if cloud.isCloud, let rejected = cloud.rejectedTurn, rejected.taskID == nil {
                        CloudFailureNotice(rejection: rejected).padding(.horizontal, 16)
                    }
                    if !cloud.isCloud, isLoggedIn, let selectedDevice {
                        RemoteRejectedDraftBanner(viewModel: remoteSessionsViewModel, deviceId: selectedDevice.deviceId,
                                                  sessionId: nil, text: $viewModel.draft, attachments: $attachments)
                    }
                    let desktopAgentReady = self.desktopAvailability.canSendTask && (customAgent?.canCreate ?? true)
                    let lockedPlaceholder = self.desktopInputLockedPlaceholder
                    let displayedTarget = executionTarget
                    let displayedGeneration = inputGeneration
                    TaskComposer(
                        draft: composerDraft,
                        placeholder: composerPlaceholder(customAgent),
                        voiceInput: self.viewModel.voiceInput,
                        attachments: activeSchedule == nil ? self.$attachments : .constant([]),
                        canSend: cloud.isCloud ? (!cloud.waitingForFreshCatalog && !cloud.creationPaused && !cloud.sending && !cloud.hasPendingTurn && cloud.pendingControl == nil && !isPreparingAttachments && !cloud.transferring) : (desktopAgentReady && !self.isPreparingAttachments && !self.remoteSessionsViewModel.isSubmittingCommand),
                        canStartVoiceInput: (cloud.isCloud || (desktopAgentReady && lockedPlaceholder == nil)) && !self.isPreparingAttachments && !self.remoteSessionsViewModel.isSubmittingCommand,
                        onEditingEnded: {},
                        toggleAttachmentMenu: self.toggleAttachmentMenu,
                        submitRemoteTask: { text, hasAttachments, attempt in
                            guard displayedGeneration == inputGeneration,
                                  displayedTarget.accepts(executionTarget, desktop: desktopAvailability) else {
                                reportAttachmentError(title: L10n.source("任务未提交"), message: L10n.text("home.execution.changed"))
                                return false
                            }
                            return submitHomeTask(text, hasAttachments: hasAttachments, analytics: attempt)
                        },
                        stopControl: nil,
                        scheduleTag: activeSchedule == nil ? nil : AnyView(ScheduleAgentTag(remove: removeScheduleTag)),
                        authorizeSend: cloud.isCloud ? cloud.authorizeSharing : nil,
                        analyticsPage: cloud.isCloud ? "cloud_new" : "new_task",
                        showsAttachmentButton: activeSchedule == nil,
                        progressLabel: cloud.isCloud && (isPreparingAttachments || cloud.hasPendingTurn) ? L10n.text("cloud.turn.sending") : nil,
                        contextHeader: activeSchedule == nil ? AnyView(self.composerContextHeader(desktopAgent: desktopAgent)) : nil,
                        inlineModelChip: AnyView(self.homeInlineModelChip),
                        permissionControl: self.homePermissionControl,
                        focusRequestToken: self.composerFocusRequest,
                        inputLockedPlaceholder: lockedPlaceholder,
                        onLockedTap: self.handleLockedComposerTap
                    )
                    .id(activeSchedule?.id)
                    .disabled(isAttachmentMenuPresented)
                    ComposerGenerationNotice(text: L10n.text("cloud.schedule.agentTag.notice"), showsNotice: activeSchedule != nil)
                        .modifier(HomeKeyboardDismissArea())
                }
            }
            .lobsterReadingWidth()
            .lobsterTopBar {
                VStack(spacing: 0) {
                    self.header
                    if showsRecommendations, customAgent == nil { MobileTopBanner() }
                }
            }
            .lobsterDuoPageInset()
            .allowsHitTesting(!isAttachmentMenuPresented)
            .accessibilityElement(children: .contain)
            .accessibilityHidden(isAttachmentMenuPresented)
            .overlay(
                AttachmentMenuOverlay(
                    isPresented: isAttachmentMenuPresented,
                    selection: self.openAttachmentPicker,
                    dismiss: self.dismissAttachmentMenu,
                    schedule: cloud.isCloud && cloud.capabilities?.features.scheduledTasks == true ? {
                        dismissAttachmentMenu()
                        viewModel.voiceInput.cancel()
                        if attachments.isEmpty { addScheduleTag() }
                        else { confirmTextOnly = true }
                    } : nil
                ),
                alignment: .bottomLeading
            )
            .alert(L10n.text("cloud.schedule.textOnly"), isPresented: $confirmTextOnly) {
                Button(L10n.text("cloud.schedule.useText")) { addScheduleTag() }
                Button(L10n.text("common.cancel"), role: .cancel) {}
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(
                LobsterTheme.Colors.surface
                    .contentShape(Rectangle())
                    .onTapGesture {
                        Keyboard.dismiss(source: .backgroundTapped)
                    }
            )
            .background(
                AttachmentPickerPresenter(
                    picker: self.$activeAttachmentPicker,
                    photoSelectionLimit: self.remainingImageSlots,
                    addImages: self.addImages,
                    keepsDocumentCopy: !cloud.isCloud,
                    addFile: self.addFile,
                    reportError: self.reportAttachmentError
                )
                .frame(width: 0, height: 0)
            )
            .lobsterNotice(
                title: self.attachmentErrorTitle,
                message: self.$attachmentErrorMessage
            )
            .sheet(item: self.$activeConfigurationPicker) { picker in
                if picker == .cloudModel {
                    HomeCloudModelPicker(cloud: cloud, dismiss: { activeConfigurationPicker = nil })
                } else if picker == .agent, let device = self.remoteSessionsViewModel.selectedCreateDevice {
                    HomeRemoteAgentPicker(
                        viewModel: self.remoteSessionsViewModel,
                        device: device,
                        allowsSettings: true,
                        dismiss: { self.activeConfigurationPicker = nil }
                    )
                } else if let device = self.remoteSessionsViewModel.selectedCreateDevice {
                    HomeRemoteModelPicker(
                        viewModel: self.remoteSessionsViewModel,
                        device: device,
                        dismiss: { self.activeConfigurationPicker = nil }
                    )
                }
            }
            .frame(
                width: geometry.size.width,
                height: max(0, geometry.size.height - self.keyboardOverlap(in: geometry)),
                alignment: .top
            )
            .environment(\.composerViewportHeight, max(0, geometry.size.height - self.keyboardOverlap(in: geometry)))
            .environment(
                \.composerNoticeBottomSafeArea,
                self.keyboardOverlap(in: geometry) > 0 ? 0 : geometry.safeAreaInsets.bottom
            )
        }
        .background(Color.clear.preference(key: HomeInteractionActiveKey.self, value:
            isRecommendationSheetPresented || pendingRecommendationFocus || activeConfigurationPicker != nil ||
            isAttachmentMenuPresented || activeAttachmentPicker != nil || attachmentErrorMessage != nil))
        .sheet(isPresented: self.$isRecommendationSheetPresented, onDismiss: self.handleRecommendationSheetDismiss) {
            self.recommendationExamplesSheet
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            self.updateKeyboardFrame(from: $0)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
            self.updateKeyboardFrame(.null, duration: ComposerKeyboardAnimation.duration(from: notification))
        }
        .onReceive(remoteSessionsViewModel.$pendingCommands) { commands in
            guard let submitted = self.pendingHomeSubmission,
                  let command = commands[submitted.commandId], command.status.isTerminal else { return }
            if command.status == .rejected || command.status == .expired,
               self.viewModel.draft.isEmpty {
                self.viewModel.draft = submitted.text
            }
            self.pendingHomeSubmission = nil
        }
        .onChange(of: cloud.writeError) { error in
            if let error, cloud.isCloud, !cloud.showsTaskDetail, isMascotActive {
                reportAttachmentError(title: L10n.text("cloud.picker.sendFailed"), message: error)
            }
        }
        .onReceive(cloud.$acceptedText.compactMap { $0 }) { accepted in
            attachments.removeAll { submittedCloudAttachments.contains($0.id) }
            submittedCloudAttachments = []
            cloud.abandonUploads(cloudDraftID)
            cloudDraftID = UUID()
            if scheduleAgent?.request(for: cloud.identityGeneration) == accepted {
                scheduleAgent = nil
            } else if cloud.isCloud && viewModel.draft == accepted {
                viewModel.draft = ""
            }
            DispatchQueue.main.async { cloud.clearAcceptedText() }
        }
        .onChange(of: newTaskGeneration) { _ in
            scheduleAgent = nil
            resetInitialPermission()
            cloud.rejectedTurn = nil
            if let catalog = cloud.catalog { cloud.selectCreationMode(catalog.defaultMode) }
            cloud.abandonUploads(cloudDraftID)
            cloudDraftID = UUID()
            submittedCloudAttachments = []
            cloud.skills.removeAll()
            dismissAttachmentMenu()
            dismissRecommendationExamples()
            cancelPendingInput()
            composerGeneration += 1
            viewModel.draft = ""
            attachments = []
            preparingCloudIdentity = nil
            preparingDesktopAttachments = false
            pendingHomeSubmission = nil
            attachmentErrorMessage = nil
            os_log("Home new task composer reset", log: AppLog.renderer, type: .info)
        }
        .onChange(of: isLoggedIn) { loggedIn in
            if !loggedIn {
                cancelPendingInput()
                resetInitialPermission()
                activeConfigurationPicker = nil
                retryBannerAvailability = nil
            }
        }
        .onAppear { refreshHomeFallbackMetadata() }
        .onChange(of: executionTarget) { _ in
            cancelPendingInput()
        }
        .onChange(of: cloud.isCloud) { isCloud in
            if !isCloud { scheduleAgent = nil }
            resetInitialPermission()
        }
        .onChange(of: remoteSessionsViewModel.selectedCreateDevice?.deviceId) { _ in
            resetInitialPermission()
            refreshHomeFallbackMetadata()
            if activeConfigurationPicker == .agent || activeConfigurationPicker == .model {
                activeConfigurationPicker = nil
            }
        }
        .onChange(of: desktopAvailability) { next in
            if next != .loading { retryBannerAvailability = nil }
            if !next.canSendTask,
               activeConfigurationPicker == .agent || activeConfigurationPicker == .model {
                activeConfigurationPicker = nil
            }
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
        os_log(
            "Home keyboard avoidance updated; visible=%{public}@ height=%{public}ld",
            log: AppLog.renderer,
            type: .debug,
            frame.isNull ? "false" : "true",
            frame.isNull ? 0 : Int(frame.height)
        )
    }

    private func toggleAttachmentMenu() {
        Keyboard.dismiss(source: .attachmentSelected)
        dismissRecommendationExamples()
        let willPresent = !isAttachmentMenuPresented
        os_log(
            "Home attachment menu toggled; presented=%{public}@",
            log: AppLog.renderer,
            type: .debug,
            willPresent ? "true" : "false"
        )
        isAttachmentMenuPresented = willPresent
    }

    private func dismissAttachmentMenu() {
        guard isAttachmentMenuPresented else { return }
        os_log("Home attachment menu dismissed", log: AppLog.renderer, type: .debug)
        isAttachmentMenuPresented = false
    }

    private func resetInitialPermission() {
        initialPermission = nil
        choosingPermission = false
    }

    private var homePermissionControl: AnyView? {
        guard !cloud.isCloud, let device = remoteSessionsViewModel.selectedCreateDevice,
              remoteSessionsViewModel.canChooseInitialPermission(on: device),
              let desktopDefault = RemotePermissionPreset.desktopDefault(device.capabilities) else { return nil }
        // Only the explicit choice belongs in the create request.
        let displayed = initialPermission ?? desktopDefault
        return AnyView(Button {
            LobsterHaptics.play(.selectionChanged)
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            choosingPermission = true
        } label: {
            LobsterIcon(displayed.permissionIcon, size: 22)
                .foregroundColor(displayed == .fullAccess ? LobsterTheme.Colors.catalogWarning : LobsterTheme.Colors.primaryText)
                .frame(width: 40, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(isPreparingAttachments || remoteSessionsViewModel.isSubmittingCommand)
        .accessibilityIdentifier("home.permission")
        .accessibilityLabel(Text(L10n.source("权限模式")))
        .accessibilityValue(Text(displayed.displayName))
        .sheet(isPresented: $choosingPermission) {
            RemotePermissionPresetPicker(selected: displayed) { choice in
                if let choice { initialPermission = choice }
                choosingPermission = false
            }
        })
    }

    @ViewBuilder private var homeInlineModelChip: some View {
        if let action = homeQuickActions.first {
            Button(action: { self.selectQuickAction(action) }) {
                ComposerInlineChip(
                    title: action.title,
                    icon: action.icon.iconName,
                    modelIconIdentity: action.modelIconIdentity,
                    showsNotification: action.showsNotification,
                    isCustomModel: action.isCustomModel
                )
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibilityIdentifier(cloud.isCloud ? "home.cloudModel" : "home.model")
        }
    }

    private func cancelPendingInput() {
        // Dismissal invalidates the picker's document, camera and photo callbacks.
        inputGeneration = UUID()
        viewModel.voiceInput.cancel()
        activeAttachmentPicker = nil
        preparingDesktopAttachments = false
        preparingCloudIdentity = nil
    }

    private func openAttachmentPicker(_ picker: HomeAttachmentPicker) {
        os_log(
            "Home attachment picker requested; kind=%{public}@",
            log: AppLog.renderer,
            type: .info,
            picker.logValue
        )
        dismissAttachmentMenu()
        if cloud.isCloud && remainingImageSlots == 0 {
            reportAttachmentError(message: CloudFileError.limitExceeded.localizedDescription)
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
        AppAnalytics.record(.file, [.operation: "pick", .page: "new_task", .resourceSource: picker.logValue])
        // Defer to the next run loop so the tapped menu button can finish its
        // pressed state before UIKit starts the full-screen transition.
        let generation = inputGeneration
        let destination = executionTarget
        DispatchQueue.main.async {
            guard generation == self.inputGeneration, destination == self.executionTarget else { return }
            self.activeAttachmentPicker = picker
        }
    }

    private func appendPicked(_ items: [HomeAttachment]) {
        if cloud.isCloud {
            do {
                guard let policy = cloud.creationOptions?.inputPolicy else { throw CloudFileError.taskChanged }
                try policy.validateSelection(attachments + items)
            } catch {
                reportAttachmentError(message: error.localizedDescription)
                return
            }
        }
        attachments.append(contentsOf: items)
    }

    private func addImages(_ images: [UIImage]) {
        let availableSlots = remainingImageSlots
        appendPicked(images.prefix(availableSlots).map {
            .image(id: UUID(), image: $0)
        })
        os_log(
            "Home attachments added; kind=image count=%{public}ld",
            log: AppLog.renderer,
            type: .info,
            min(images.count, availableSlots)
        )
    }

    private func addFile(_ attachment: HomeAttachment) {
        appendPicked([attachment])
        os_log("Home attachment added; kind=file", log: AppLog.renderer, type: .info)
    }

    private func reportAttachmentError(title: String = L10n.source("无法添加附件"), message: String) {
        attachmentErrorTitle = title
        attachmentErrorMessage = message
        os_log(
            "Home attachment error presented; title=%{public}@",
            log: AppLog.renderer,
            type: .error,
            title
        )
    }

    private var remainingImageSlots: Int {
        if cloud.isCloud {
            return max(0, (cloud.creationOptions?.inputPolicy?.maxInputFiles ?? 0) - attachments.count)
        }
        let imageCount = attachments.lazy.filter {
            if case .image = $0 { return true }
            return false
        }.count
        return max(0, HomeAttachmentPolicy.maximumImageCount - imageCount)
    }

    private var primaryRecommendations: [HomeRecommendation] {
        let primary = viewModel.content.recommendations.filter(\.isPrimaryCapability)
        return primary.isEmpty ? Array(viewModel.content.recommendations.prefix(4)) : Array(primary.prefix(4))
    }

    private func selectRecommendation(_ recommendation: HomeRecommendation) {
        Keyboard.dismiss(source: .recommendationSelected)
        dismissAttachmentMenu()
        os_log(
            "Home recommendation examples presented; recommendation=%{public}@",
            log: AppLog.home,
            type: .info,
            recommendation.id
        )
        AppAnalytics.record(.recommendation, [.operation: "open_category", .recommendationID: recommendation.id])
        LobsterHaptics.play(.selectionChanged)
        selectedRecommendationID = recommendation.id
        pendingRecommendationFocus = false
        isRecommendationSheetPresented = true
    }

    private func selectRecommendationCase(_ recommendation: HomeRecommendation, _ item: HomeRecommendationCase) {
        AppAnalytics.record(.recommendation, [.recommendationID: recommendation.id, .exampleID: item.id])
        LobsterHaptics.play(.selectionChanged)
        if isLoggedIn, !cloud.isCloud, !desktopAvailability.canSendTask {
            isRecommendationSheetPresented = false
            pendingRecommendationFocus = false
            statusBannerHighlightToken &+= 1
            let message = hasCloudSwitchOption
                ? L10n.text("home.desktopStatus.recommendationBlockedCloudToast")
                : L10n.text("home.desktopStatus.recommendationBlockedToast")
            Toast(text: message, duration: 2.2).show()
            return
        }
        viewModel.selectRecommendationExample(item.prompt)
        os_log("Home recommendation example selected", log: AppLog.home, type: .info)
        pendingRecommendationFocus = true
        isRecommendationSheetPresented = false
    }

    private func dismissRecommendationExamples() {
        guard isRecommendationSheetPresented else { return }
        pendingRecommendationFocus = false
        isRecommendationSheetPresented = false
    }

    private func handleRecommendationSheetDismiss() {
        guard pendingRecommendationFocus else { return }
        pendingRecommendationFocus = false
        DispatchQueue.main.async {
            self.composerFocusRequest += 1
        }
    }

    @ViewBuilder private var recommendationExamplesSheet: some View {
        let categories = primaryRecommendations
        if !categories.isEmpty {
            HomeRecommendationExamplesSheet(
                recommendations: categories,
                selectedID: $selectedRecommendationID,
                selection: selectRecommendationCase,
                dismiss: dismissRecommendationExamples
            )
        }
    }

    private func selectQuickAction(_ action: HomeQuickAction) {
        if action.id == "model" {
            if cloud.isCloud {
                AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "cloud_new"])
                activeConfigurationPicker = .cloudModel
                return
            }
            if let device = remoteSessionsViewModel.selectedCreateDevice,
               desktopAvailability.canSendTask,
               remoteSessionsViewModel.supportsInputV2(on: device, purpose: .createSession) {
                AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "new_task"])
                activeConfigurationPicker = .model
                os_log("Home model picker presented", log: AppLog.renderer, type: .info)
            } else if let device = remoteSessionsViewModel.selectedCreateDevice {
                if device.isSyncOnly {
                    remoteSessionsViewModel.refreshDeviceCapabilities(for: device.deviceId, notifyIfStillSyncOnly: false)
                    attachmentErrorTitle = L10n.text("remote.syncOnly.controlNotice.title")
                    attachmentErrorMessage = remoteSessionsViewModel.inputMetadataStatus(
                        on: device, purpose: .createSession
                    ) ?? L10n.source("模型目录仍在同步，请稍后重试。")
                } else if device.connectionStatus != "online" {
                    attachmentErrorTitle = L10n.text("home.desktopStatus.offline.title")
                    attachmentErrorMessage = L10n.source("电脑当前离线，请上线后重试。")
                } else if !remoteSessionsViewModel.isLoadingCreateModelMetadata(on: device) {
                    remoteSessionsViewModel.refreshAgents(on: device)
                    remoteSessionsViewModel.refreshInputMetadata(on: device)
                    attachmentErrorTitle = L10n.source("模型信息暂不可用")
                    attachmentErrorMessage = remoteSessionsViewModel.inputMetadataStatus(
                        on: device, purpose: .createSession
                    ) ?? L10n.source("模型目录仍在同步，请稍后重试。")
                }
            } else {
                attachmentErrorTitle = L10n.source("尚未连接电脑")
                attachmentErrorMessage = L10n.source("请先连接并选择一台电脑。")
            }
        }
        Keyboard.dismiss(source: .quickActionSelected)
    }

    private var activeSchedule: ScheduleAgentDraft? {
        guard isLoggedIn, cloud.isCloud, scheduleAgent?.identity == cloud.identityGeneration else { return nil }
        return scheduleAgent
    }

    private var composerDraft: Binding<String> {
        guard let tag = activeSchedule else { return $viewModel.draft }
        return Binding(get: { scheduleAgent?.id == tag.id ? scheduleAgent?.text ?? "" : "" }, set: { value in
            if scheduleAgent?.id == tag.id { scheduleAgent?.text = value }
        })
    }

    private func composerPlaceholder(_ customAgent: HomeActiveAgentInfo?) -> String {
        if activeSchedule != nil { return L10n.text("cloud.schedule.dialogPlaceholder") }
        return customAgent.map { L10n.text("agentSpace.composer.placeholder", $0.name) } ?? viewModel.content.inputPlaceholder
    }

    private func addScheduleTag() {
        guard isLoggedIn, cloud.isCloud, cloud.capabilities?.features.scheduledTasks == true else { return }
        guard cloud.capabilities?.supportsScheduleAgent == true else {
            createSchedule(viewModel.draft)
            return
        }
        cloud.selectCreationMode("standard")
        guard cloud.creationMode == "standard", !cloud.hasPendingTurn, !cloud.sending, !isPreparingAttachments else {
            reportAttachmentError(title: L10n.text("cloud.schedule.title"), message: L10n.text("cloud.schedule.agentTag.busy"))
            return
        }
        scheduleAgent = ScheduleAgentDraft(identity: cloud.identityGeneration, text: viewModel.draft)
    }

    private func removeScheduleTag() {
        guard let tag = activeSchedule else { return }
        viewModel.voiceInput.cancel()
        if viewModel.draft.isEmpty && attachments.isEmpty { viewModel.draft = tag.text }
        scheduleAgent = nil
    }

    private func submitHomeTask(_ text: String, hasAttachments: Bool, analytics: AnalyticsOperation) -> Bool {
        let generation = inputGeneration
        let destination = executionTarget
        if let tag = scheduleAgent {
            guard isLoggedIn, cloud.isCloud, !hasAttachments, cloud.creationMode == "standard",
                  cloud.capabilities?.supportsScheduleAgent == true, text == tag.text,
                  let message = tag.request(for: cloud.identityGeneration) else {
                reportAttachmentError(title: L10n.text("cloud.schedule.title"), message: L10n.text("cloud.schedule.unavailable"))
                return false
            }
            guard cloud.canCreate else { activeConfigurationPicker = .cloudModel; return false }
            return cloud.create(text: message, analytics: analytics)
        }
        if cloud.isCloud {
            guard !cloud.sending, !cloud.hasPendingTurn, cloud.pendingControl == nil else { return false }
            guard cloud.canCreate else {
                activeConfigurationPicker = .cloudModel
                return false
            }
            if !hasAttachments { return cloud.create(text: text, analytics: analytics) }
            guard cloud.capabilities?.features.fileUpload == true, cloud.creationOptions?.inputPolicy != nil else {
                reportAttachmentError(message: L10n.text("cloud.picker.noUpload"))
                return false
            }
            guard !isPreparingAttachments, cloud.canCreate, let policy = cloud.creationOptions?.inputPolicy,
                  cloud.capabilities?.features.fileUpload == true else { return false }
            let selected = attachments
            let draft = cloudDraftID
            let identity = cloud.identityGeneration
            let mode = cloud.creationMode
            let directoryVersion = cloud.catalog?.catalogVersion
            let model = cloud.model
            let skills = cloud.skills
            preparingCloudIdentity = identity
            DispatchQueue.global(qos: .userInitiated).async {
                var files: [RemoteUploadAttachment] = []
                let staged = Result { for item in selected { files.append(try item.remoteUpload()) } }
                DispatchQueue.main.async {
                    guard generation == inputGeneration, identity == cloud.identityGeneration, draft == cloudDraftID else {
                        files.forEach { $0.cleanup() }
                        return
                    }
                    guard cloud.isCloud, mode == cloud.creationMode, directoryVersion == cloud.catalog?.catalogVersion else {
                        files.forEach { $0.cleanup() }
                        preparingCloudIdentity = nil
                        return
                    }
                    if case .failure = staged {
                        files.forEach { $0.cleanup() }
                        preparingCloudIdentity = nil
                        reportAttachmentError(message: L10n.source("无法读取所选附件，请重新选择。"))
                        return
                    }
                    cloud.upload(files, draftID: draft, policy: policy) { result in
                        guard generation == inputGeneration, identity == cloud.identityGeneration, draft == cloudDraftID else { return }
                        preparingCloudIdentity = nil
                        guard cloud.isCloud, viewModel.draft == text,
                              selected.map(\.id) == attachments.map(\.id),
                              directoryVersion == cloud.catalog?.catalogVersion, mode == cloud.creationMode,
                              model == cloud.model, skills == cloud.skills else { return }
                        switch result {
                        case .success(let assets):
                            submittedCloudAttachments = Set(selected.map(\.id))
                            if !cloud.create(text: text, assets: assets, analytics: analytics) {
                                submittedCloudAttachments = []
                                if cloud.writeError == nil { reportAttachmentError(message: cloudUserMessage(CloudFileError.taskChanged)) }
                            }
                        case .failure(let error): reportAttachmentError(message: cloudUserMessage(error))
                        }
                    }
                }
            }
            return true
        }
        guard remoteSessionsViewModel.isNetworkAvailable else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "network_offline"])
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = L10n.source("网络未连接，请检查网络连接后重试。")
            return false
        }
        guard let device = remoteSessionsViewModel.selectedCreateDevice else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "no_device"])
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = L10n.source("请先连接并选择一台可远程控制的电脑。")
            return false
        }
        guard device.remoteEnabled && device.connectionBlockReason != "REMOTE_DISABLED" else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "remote_disabled"])
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = L10n.text("home.desktopStatus.remoteDisabled.submitError")
            return false
        }
        guard device.connectionStatus == "online" else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "device_offline"])
            os_log("Home submission blocked locally; reason=computer_not_connected", log: AppLog.renderer, type: .info)
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = L10n.source("电脑未连接，请确认电脑在线并重新连接后重试。")
            return false
        }
        guard !device.isSyncOnly else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "sync_only"])
            os_log("Home submission blocked locally; reason=computer_sync_only", log: AppLog.renderer, type: .info)
            attachmentErrorTitle = L10n.text("remote.syncOnly.controlNotice.title")
            attachmentErrorMessage = L10n.text("remote.syncOnly.createGuide")
            return false
        }
        guard device.isAvailableForHomeTask else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "no_executable_device"])
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = L10n.source("请先连接并选择一台可远程控制的电脑。")
            return false
        }
        let submittedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let submittedAttachmentIds = Set(attachments.map(\.id))
        let submissionGeneration = composerGeneration
        guard !submittedText.isEmpty || hasAttachments else { return false }
        guard !isPreparingAttachments else { return false }
        let selectedAttachments = attachments
        if let limits = remoteSessionsViewModel.inputCapabilitiesByDevice[device.deviceId]?.limits {
            let maximum = min(limits.maxAttachments, limits.attachments?.maxCount ?? Int.max)
            guard selectedAttachments.count <= maximum else {
                attachmentErrorTitle = L10n.source("附件过多")
                attachmentErrorMessage = L10n.source("当前电脑最多允许选择 %lld 个附件。", maximum)
                return false
            }
        }
        guard !selectedAttachments.isEmpty else {
            return startRemoteTask(analytics: analytics, on: device, text: submittedText, uploads: [],
                                   attachmentIds: [], generation: submissionGeneration)
        }
        preparingDesktopAttachments = true
        os_log("Home attachment staging started; count=%{public}d", log: AppLog.renderer,
               type: .info, selectedAttachments.count)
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
                guard self.composerGeneration == submissionGeneration, generation == self.inputGeneration else {
                    if case .success(let uploads) = result { uploads.forEach { $0.cleanup() } }
                    return
                }
                self.preparingDesktopAttachments = false
                switch result {
                case .failure(let error):
                    self.attachmentErrorTitle = L10n.source("无法读取附件")
                    self.attachmentErrorMessage = error.localizedDescription
                    os_log("Home attachment staging failed; count=%{public}d", log: AppLog.renderer,
                           type: .error, selectedAttachments.count)
                case .success(let uploads):
                    guard destination.accepts(self.executionTarget, desktop: self.desktopAvailability),
                          self.viewModel.draft.trimmingCharacters(in: .whitespacesAndNewlines) == submittedText,
                          self.attachments.map(\.id) == selectedAttachments.map(\.id) else {
                        uploads.forEach { $0.cleanup() }
                        self.attachmentErrorTitle = L10n.source("任务未提交")
                        self.attachmentErrorMessage = L10n.text("home.execution.changed")
                        return
                    }
                    let totalBytes = uploads.reduce(Int64(0)) { $0 + $1.sizeBytes }
                    os_log("Home attachment staging completed; count=%{public}d total_bytes=%{public}lld",
                           log: AppLog.renderer, type: .info, uploads.count, totalBytes)
                    if !self.startRemoteTask(analytics: analytics, on: device, text: submittedText, uploads: uploads,
                                             attachmentIds: submittedAttachmentIds,
                                             generation: submissionGeneration) {
                        uploads.forEach { $0.cleanup() }
                    }
                }
            }
        }
        return true
    }

    private func startRemoteTask(analytics: AnalyticsOperation, on device: RemoteDesktopDevice, text: String,
                                 uploads: [RemoteUploadAttachment], attachmentIds: Set<UUID>,
                                 generation: Int) -> Bool {
        let started = remoteSessionsViewModel.createSession(
            on: device, text: text, initialPermissionPreset: initialPermission, attachments: uploads, analytics: analytics, onAccepted: { command in
            guard self.composerGeneration == generation else { return }
            if self.remoteSessionsViewModel.selectedCreateDevice?.deviceId == device.deviceId {
                self.initialPermission = nil
            }
            self.pendingHomeSubmission = command.status.isTerminal ? nil : (command.commandId, text)
            if self.viewModel.draft.trimmingCharacters(in: .whitespacesAndNewlines) == text {
                self.viewModel.draft = ""
            }
            self.attachments.removeAll { attachmentIds.contains($0.id) }
        }, onError: { message in
            guard self.composerGeneration == generation else { return }
            self.pendingHomeSubmission = nil
            self.attachmentErrorTitle = L10n.source("任务未提交")
            self.attachmentErrorMessage = message
        })
        if !started {
            guard composerGeneration == generation else { return false }
            pendingHomeSubmission = nil
            attachmentErrorTitle = L10n.source("任务未提交")
            attachmentErrorMessage = remoteSessionsViewModel.errorMessage
                ?? L10n.source("请刷新电脑和 Agent 状态后重试。")
        }
        return started
    }

    private func refreshHomeFallbackMetadata() {
        guard let device = remoteSessionsViewModel.selectedCreateDevice else { return }
        if !headerAgent.canCreate,
           !remoteSessionsViewModel.loadingAgentCatalogDeviceIds.contains(device.deviceId) {
            remoteSessionsViewModel.refreshAgents(on: device)
        }
    }

    private func handleLockedComposerTap() {
        LobsterHaptics.play(.selectionChanged)
        statusBannerHighlightToken &+= 1
    }

    private func retryDesktopStatus() {
        let previousAvailability = desktopAvailability
        LobsterHaptics.play(.selectionChanged)
        let targetDeviceId = remoteSessionsViewModel.selectedCreateDevice?.deviceId
        remoteSessionsViewModel.refreshDesktopStatus(for: targetDeviceId) { outcome in
            switch outcome {
            case .online:
                LobsterHaptics.play(.selectionChanged)
                Toast(text: L10n.text("home.desktopStatus.toast.online"), duration: 1.8).show()
            case .stillOffline:
                Toast(text: L10n.text("home.desktopStatus.toast.stillOffline"), duration: 2.0).show()
            case .stillSyncOnly:
                Toast(text: L10n.text("remote.syncOnly.stillDisabledToast"), duration: 2.2).show()
            case .networkOffline:
                Toast(text: L10n.source("网络不可用，请检查网络连接。"), duration: 2.0).show()
            case .failed(let message):
                Toast(text: message, duration: 2.2).show()
            case .stillUnavailable(let message):
                Toast(text: message ?? L10n.text("home.desktopStatus.toast.stillUnavailable"), duration: 2.0).show()
            }
        }
        // A retry without a session context restarts bootstrap synchronously.
        if desktopAvailability == .loading { retryBannerAvailability = previousAvailability }
    }

    private var headerAgent: HomeActiveAgentInfo {
        guard let device = remoteSessionsViewModel.selectedCreateDevice else {
            return HomeActiveAgentInfo(
                id: "main",
                name: RemoteAgentPresentation.displayName(agentId: "main", name: nil, kind: "default"),
                icon: nil,
                isMain: true,
                subtitle: L10n.text("drawer.agent.defaultRole"),
                availability: .available
            )
        }
        let catalog = remoteSessionsViewModel.agentCatalogs[device.deviceId]
        let defaultID = catalog?.defaultAgentId ?? "main"
        let agentID = remoteSessionsViewModel.selectedAgentIds[device.deviceId] ?? defaultID
        let item = catalog?.items.first { $0.agentId == agentID }
        let rawName = item?.name ?? remoteSessionsViewModel.drawerAgents(on: device)
            .first { $0.id == agentID }?.name
        let name = RemoteAgentPresentation.displayName(agentId: agentID, name: rawName, kind: item?.kind)
        let summaries = (
            remoteSessionsViewModel.sessions
            + remoteSessionsViewModel.recentSessions
            + remoteSessionsViewModel.drawerAgentSessions.values.flatMap { $0 }
        ).filter { $0.deviceId == device.deviceId }.compactMap(\.agent)
        let icon = RemoteAgentSummary.displayIcon(agentId: agentID, catalog: item, summaries: summaries)
        let isMain = RemoteAgentPresentation.isMainAgent(agentId: agentID, kind: item?.kind) || agentID == defaultID
        let modelLabel: String? = {
            if let input = item?.defaultInput, let ref = input.modelRef, let version = input.modelVersion,
               let model = remoteSessionsViewModel.availableModels(on: device).first(where: {
                   $0.modelRef == ref && $0.version == version
               }) {
                return model.displayName
            }
            let trimmed = item?.defaultModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return trimmed.isEmpty ? nil : trimmed
        }()
        let subtitle = modelLabel ?? L10n.text(isMain ? "drawer.agent.defaultRole" : "agentSpace.customRole")
        let availability = RemoteAgentCreateAvailability.resolve(
            catalog: catalog,
            agentId: agentID,
            summaries: summaries
        )
        return HomeActiveAgentInfo(
            id: agentID,
            name: name,
            icon: icon,
            isMain: isMain,
            subtitle: subtitle,
            availability: availability
        )
    }

    private var drawerBadgeColor: Color? {
        switch drawerBadgeState {
        case .none, .running: return nil
        case .failedUnread: return LobsterTheme.Colors.sidebarStatusError
        case .needsAttention: return LobsterTheme.Colors.sidebarStatusAttentionDot
        case .completedUnread: return LobsterTheme.Colors.completedUnread
        }
    }

    private var header: some View {
        HStack(spacing: LobsterTheme.Spacing.small) {
            AppDrawerButton(action: openDrawer, badgeColor: drawerBadgeColor)
            Spacer(minLength: 0)
        }
        .frame(height: duo && !dockedKeyboardFrame.isNull ? 44 : HomeVisualMetrics.headerHeight)
        .padding(.horizontal, LobsterTheme.Spacing.large)
        .background {
            Color.clear.contentShape(Rectangle())
                .onTapGesture { Keyboard.dismiss(source: .backgroundTapped) }
                .accessibilityHidden(true)
        }
        .accessibilityElement(children: .contain)
    }

    private func showsComposerAgentSelector(on device: RemoteDesktopDevice?, desktopAgent: HomeActiveAgentInfo?) -> Bool {
        guard !cloud.isCloud, let device, let desktopAgent,
              remoteSessionsViewModel.supportsAgentSelection(on: device) else {
            return false
        }
        let catalogCount = remoteSessionsViewModel.agentCatalogs[device.deviceId]?.items.count ?? 0
        return !desktopAgent.isMain || catalogCount > 1 || remoteSessionsViewModel.drawerAgents(on: device).count > 1
    }

    /// PC-isomorphic dual-layer composer top strip: Execution Target + Active Agent/Expert (when multiple exist).
    private func composerContextHeader(desktopAgent: HomeActiveAgentInfo?) -> some View {
        let device = remoteSessionsViewModel.selectedCreateDevice
        let locationBadge = ExecutionLocationIndicator.badge(isCloud: cloud.isCloud, device: device)
        let targetTitle: String = {
            if cloud.isCloud { return L10n.text("cloud.target.title") }
            let name = DrawerDeviceNameFormatter.compactDisplayName(device?.selectionName(in: remoteSessionsViewModel.devices) ?? "")
            return name.isEmpty ? L10n.text("home.quick_action.connect_computer") : name
        }()
        let compactStatusBadge: String? = {
            guard isLoggedIn, !cloud.isCloud, device != nil, !awaitingCloudInitialTarget else { return nil }
            switch desktopAvailability {
            case .deviceOffline: return L10n.source("离线")
            case .syncOnly: return L10n.text("home.composer.status.syncOnly")
            case .remoteDisabled: return L10n.source("远控已关闭")
            case .blocked, .statusUnknown, .unsupportedControl: return L10n.text("home.composer.status.unavailable")
            default: return nil
            }
        }()
        let awaitingTarget = isLoggedIn && !cloud.isCloud && device == nil
            && remoteSessionsViewModel.isAwaitingInitialDeviceList
        let showsAgent = showsComposerAgentSelector(on: device, desktopAgent: desktopAgent)

        return HStack(spacing: 4) {
            Button {
                os_log("Home device navigation requested; source=home_composer has_device=%{public}@",
                       log: AppLog.renderer, type: .info,
                       device == nil ? "false" : "true")
                Keyboard.dismiss(source: .quickActionSelected)
                guard !isPreparingAttachments, pendingHomeSubmission == nil, !remoteSessionsViewModel.isSubmittingCommand else { return }
                if cloud.isCloud && !cloud.canSwitchLocation { return }
                LobsterHaptics.play(.selectionChanged)
                self.openDevices()
            } label: {
                HStack(spacing: 6) {
                    ExecutionLocationIndicator(
                        isCloud: cloud.isCloud,
                        badge: locationBadge,
                        size: 14,
                        iconColor: LobsterTheme.Colors.supportingIcon
                    )
                    Text(verbatim: targetTitle)
                        .lobsterFont(size: 13, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .redacted(reason: awaitingTarget ? .placeholder : [])
                        .transaction { $0.animation = nil }
                    if let compactStatusBadge {
                        Text(verbatim: compactStatusBadge)
                            .lobsterFont(size: 11, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                            .fixedSize()
                    }
                    Image(systemName: "chevron.down")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .fixedSize()
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 6)
                .frame(minHeight: 38, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibilityLabel(Text(targetTitle))
            .accessibilityValue(Text(compactStatusBadge ?? ""))
            .accessibilityHint(Text(L10n.source("选择设备")))
            .accessibilityIdentifier("home.deviceSwitcher")

            if showsAgent, let desktopAgent {
                Button(action: openCurrentAgentPicker) {
                    HStack(spacing: 6) {
                        AgentAvatarIcon(icon: desktopAgent.icon, size: 17, isMainAgent: desktopAgent.isMain)
                            .fixedSize()
                        Text(verbatim: desktopAgent.name)
                            .lobsterFont(size: 13, weight: .medium)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .fixedSize()
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 6)
                    .frame(minHeight: 38)
                    .contentShape(Rectangle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityLabel(Text(desktopAgent.name))
                .accessibilityHint(Text(L10n.text("home.composer.switch_agent")))
                .accessibilityIdentifier("home.currentAgent")
            }

            Spacer(minLength: 4)
        }
        .padding(.horizontal, 10)
    }

    private func openCurrentAgentPicker() {
        guard let device = remoteSessionsViewModel.selectedCreateDevice,
              remoteSessionsViewModel.supportsAgentSelection(on: device) else { return }
        Keyboard.dismiss(source: .quickActionSelected)
        remoteSessionsViewModel.refreshAgents(on: device)
        AppAnalytics.record(.navigation, [.page: "agent_picker", .entry: "home"])
        LobsterHaptics.play(.selectionChanged)
        activeConfigurationPicker = .agent
    }

}

private struct HomeDesktopStatusBanner: View {
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let availability: RemoteDesktopHomeAvailability
    let hasCloudOption: Bool
    let hasOtherOnlineDesktop: Bool
    let isRetrying: Bool
    let highlightToken: Int
    let onSwitch: (() -> Void)?
    let onConnect: () -> Void
    let onRetry: () -> Void

    @State private var isHighlighted = false

    private var iconName: String {
        switch availability {
        case .networkOffline: return "wifi.slash"
        case .noDevice: return "desktopcomputer"
        default: return "exclamationmark.circle.fill"
        }
    }

    private var iconColor: Color {
        switch availability {
        case .noDevice: return LobsterTheme.Colors.supportingIcon
        default: return LobsterTheme.Colors.sidebarStatusAttentionDot
        }
    }

    private var titleText: String {
        switch availability {
        case .deviceOffline:
            return L10n.text("home.desktopStatus.offline.title")
        case .syncOnly:
            return L10n.text("home.desktopStatus.syncOnly.title")
        case .remoteDisabled:
            return L10n.text("home.desktopStatus.remoteDisabled.title")
        case .networkOffline:
            return L10n.text("home.desktopStatus.networkOffline.title")
        case .noDevice:
            return L10n.source("尚未连接电脑")
        case .blocked(let reason):
            return reason
        case .statusUnknown, .unsupportedControl:
            return L10n.text("home.desktopStatus.unavailable.title")
        case .ready, .loading:
            return ""
        }
    }

    private var subtitleText: String {
        switch availability {
        case .deviceOffline:
            if hasCloudOption && hasOtherOnlineDesktop {
                return L10n.text("home.desktopStatus.offline.subtitleCloudOrDesktop")
            } else if hasCloudOption {
                return L10n.text("home.desktopStatus.offline.subtitleCloud")
            } else if hasOtherOnlineDesktop {
                return L10n.text("home.desktopStatus.offline.subtitleDesktop")
            } else {
                return L10n.text("home.desktopStatus.offline.subtitleHistoryOnly")
            }
        case .syncOnly:
            if hasCloudOption {
                return L10n.text("home.desktopStatus.syncOnly.subtitleCloud")
            } else if hasOtherOnlineDesktop {
                return L10n.text("home.desktopStatus.syncOnly.subtitleDesktop")
            } else {
                return L10n.text("home.desktopStatus.syncOnly.subtitleHistoryOnly")
            }
        case .remoteDisabled:
            if hasCloudOption {
                return L10n.text("home.desktopStatus.remoteDisabled.subtitleCloud")
            } else {
                return L10n.text("home.desktopStatus.remoteDisabled.subtitleHistoryOnly")
            }
        case .networkOffline:
            return L10n.text("home.desktopStatus.networkOffline.subtitle")
        case .noDevice:
            return hasCloudOption
                ? L10n.text("home.desktopStatus.noDevice.subtitleCloud")
                : L10n.text("home.desktopStatus.noDevice.subtitleOnly")
        case .blocked, .statusUnknown, .unsupportedControl:
            if hasCloudOption {
                return L10n.text("home.desktopStatus.unavailable.subtitleCloud")
            } else if hasOtherOnlineDesktop {
                return L10n.text("home.desktopStatus.unavailable.subtitleDesktop")
            } else {
                return L10n.text("home.desktopStatus.unavailable.subtitleHistoryOnly")
            }
        case .ready, .loading:
            return ""
        }
    }

    private var showsSwitchButton: Bool {
        guard onSwitch != nil else { return false }
        switch availability {
        case .networkOffline: return false
        default: return true
        }
    }

    private var isNoDeviceMode: Bool {
        availability == .noDevice
    }

    var body: some View {
        Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 10) {
                    statusTextRow
                    actionButtonsRow
                }
            } else {
                HStack(alignment: .center, spacing: 10) {
                    statusTextRow
                        .frame(maxWidth: .infinity, alignment: .leading)
                    actionButtonsRow
                        .fixedSize()
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(LobsterTheme.Colors.elevatedSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                    isHighlighted
                        ? LobsterTheme.Colors.sidebarStatusAttentionDot.opacity(0.65)
                        : LobsterTheme.Colors.subtleBorder,
                    lineWidth: isHighlighted ? 1.25 : 0.5
                )
                .allowsHitTesting(false)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.75), radius: 8, y: 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("home.desktopStatusBanner")
        .onChange(of: highlightToken) { _ in
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                isHighlighted = true
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) {
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.28)) {
                    isHighlighted = false
                }
            }
        }
    }

    private var statusTextRow: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: iconName)
                .font(.system(size: 19, weight: .medium))
                .foregroundColor(iconColor)
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: titleText)
                    .lobsterFont(size: 14.5, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
                    .fixedSize(horizontal: false, vertical: true)
                Text(verbatim: subtitleText)
                    .lobsterFont(size: 12.5, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var actionButtonsRow: some View {
        HStack(spacing: 8) {
            if showsSwitchButton, let onSwitch {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    onSwitch()
                } label: {
                    Text(L10n.text("home.desktopStatus.action.switch"))
                        .lobsterFont(size: 13, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .lineLimit(1)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 32)
                        .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                        .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityIdentifier("home.desktopStatusBanner.switch")
            }

            if isNoDeviceMode {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    onConnect()
                } label: {
                    Text(L10n.text("home.desktopStatus.action.connect"))
                        .lobsterFont(size: 13, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                        .lineLimit(1)
                        .padding(.horizontal, 13)
                        .frame(minHeight: 32)
                        .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
                        .padding(.vertical, 6)
                        .contentShape(Rectangle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityIdentifier("home.desktopStatusBanner.connect")
            } else {
                Button(action: onRetry) {
                    ZStack {
                        Text(L10n.text("home.desktopStatus.action.retry"))
                            .lobsterFont(size: 13, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.primaryActionText)
                            .lineLimit(1)
                            .opacity(isRetrying ? 0 : 1)
                        if isRetrying {
                            LobsterActivityIndicator(
                                color: UIColor(LobsterTheme.Colors.primaryActionText),
                                size: 13
                            )
                        }
                    }
                    .padding(.horizontal, 13)
                    .frame(minHeight: 32)
                    .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(LobsterScalePressStyle(scale: 1))
                .disabled(isRetrying)
                .accessibilityLabel(Text(isRetrying
                    ? L10n.source("检查中…")
                    : L10n.text("home.desktopStatus.action.retry")))
                .accessibilityIdentifier("home.desktopStatusBanner.retry")
            }
        }
    }
}

struct HomeRemoteAgentPicker: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.openPurchasePage) private var openPurchasePage
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    var allowsSettings = false
    var openSettings: ((RemoteAgentCatalogItem) -> Void)? = nil
    let dismiss: () -> Void
    @State private var query = ""
    @State private var settingsNavigation = AgentSheetSettingsNavigationState<AgentSettingsContext>()
    @State private var settingsPresentationProgress: CGFloat = 0

    init(
        viewModel: RemoteSessionsViewModel,
        device: RemoteDesktopDevice,
        allowsSettings: Bool = false,
        openSettings: ((RemoteAgentCatalogItem) -> Void)? = nil,
        dismiss: @escaping () -> Void
    ) {
        self.viewModel = viewModel
        self.device = device
        self.allowsSettings = allowsSettings
        self.openSettings = openSettings
        self.dismiss = dismiss
    }

    private var showsSettingsButton: Bool {
        allowsSettings || openSettings != nil
    }

    var body: some View {
        pickerSheetContainer
            .modelPickerSheetSurface()
            .accentColor(LobsterTheme.Colors.catalogAccent)
            .interactiveDismissDisabled(settingsNavigation.locksSheetPresentation)
            .environment(\.openPurchasePage) {
                dismiss()
                DispatchQueue.main.async {
                    openPurchasePage()
                }
            }
            .onChange(of: showsSearchBar) { visible in
                if !visible && !query.isEmpty { query = "" }
            }
    }

    @ViewBuilder private var pickerSheetContainer: some View {
        if #available(iOS 16.0, *) {
            sheetContent
                .presentationDragIndicator(settingsNavigation.locksSheetPresentation ? .hidden : .visible)
        } else {
            sheetContent
        }
    }

    private var sheetContent: some View {
        GeometryReader { geometry in
            let isCompactHeight = verticalSizeClass == .compact
            ZStack {
                pickerListView(compact: isCompactHeight)
                    .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .lobsterDuoLayoutScope()
                    .frame(width: geometry.size.width, height: geometry.size.height)
                    .offset(x: reduceMotion ? 0 : -geometry.size.width * 0.25 * settingsPresentationProgress)
                    .allowsHitTesting(!settingsNavigation.isPresented)
                    .accessibilityHidden(settingsNavigation.isPresented)

                if let context = settingsNavigation.activeContext {
                    RemoteAgentSettingsContainerView(
                        viewModel: viewModel,
                        context: context,
                        handlesRootEdgeSwipeBack: false,
                        embeddedInSheet: true,
                        onDetailPresentationChanged: { settingsNavigation.setDetailPresented($0) },
                        close: closeSettings
                    )
                    .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
                    .lobsterRetainedPush(
                        isPresented: settingsNavigation.isPresented,
                        isInteractive: settingsNavigation.allowsRootEdgeSwipeBack,
                        width: geometry.size.width,
                        presentationProgress: $settingsPresentationProgress,
                        back: closeSettings,
                        onDismiss: finishSettingsDismissal
                    )
                    .id(context.id)
                    .allowsHitTesting(settingsNavigation.isPresented)
                    .accessibilityHidden(!settingsNavigation.isPresented)
                    .zIndex(1)
                }
            }
            .mask { Rectangle().ignoresSafeArea() }
        }
    }

    // MARK: - Data Derivation

    private var selectedAgentId: String {
        viewModel.selectedAgentIds[device.deviceId]
            ?? viewModel.agentCatalogs[device.deviceId]?.defaultAgentId
            ?? "main"
    }

    private var catalogDefaultAgentId: String? {
        viewModel.agentCatalogs[device.deviceId]?.defaultAgentId
    }

    private var agents: [RemoteAgentCatalogItem] {
        let catalog = viewModel.agentCatalogs[device.deviceId]
        return (catalog?.items ?? []).sorted { lhs, rhs in
            let lhsIsDefault = lhs.agentId == catalog?.defaultAgentId
            let rhsIsDefault = rhs.agentId == catalog?.defaultAgentId
            if lhsIsDefault != rhsIsDefault { return lhsIsDefault }
            let nameOrder = lhs.displayName.localizedCaseInsensitiveCompare(rhs.displayName)
            if nameOrder != .orderedSame { return nameOrder == .orderedAscending }
            return lhs.agentId < rhs.agentId
        }
    }

    private var showsSearchBar: Bool {
        AgentPickerSearchPolicy.showsSearch(totalCount: agents.count)
    }

    private var trimmedQuery: String {
        guard showsSearchBar else { return "" }
        return query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isSearching: Bool { !trimmedQuery.isEmpty }

    private var filteredAgents: [RemoteAgentCatalogItem] {
        guard isSearching else { return agents }
        let tokens = trimmedQuery.split(whereSeparator: \.isWhitespace).map(String.init)
        return agents.filter { agent in
            let fields = [agent.displayName, agent.name, agent.agentId]
            return tokens.allSatisfy { token in
                fields.contains { $0.localizedCaseInsensitiveContains(token) }
            }
        }
    }

    private var activeAgent: RemoteAgentCatalogItem? {
        guard !isSearching else { return nil }
        return agents.first { $0.agentId == selectedAgentId && $0.canCreate }
    }

    private var moreAgents: [RemoteAgentCatalogItem] {
        guard let active = activeAgent else { return agents }
        return agents.filter { $0.agentId != active.agentId }
    }

    private var moreSectionTitle: String {
        activeAgent != nil
            ? L10n.text("modelPicker.section.more")
            : L10n.text("agentPicker.section.allAgents")
    }

    // MARK: - Flat Active / More List

    private func pickerListView(compact: Bool) -> some View {
        let scrollsTopControls = compact || sizeCategory.isAccessibilityCategory
        return VStack(spacing: 0) {
            pickerHeader(compact: compact)
            if !scrollsTopControls && showsSearchBar {
                ModelPickerSearchField(
                    placeholder: L10n.source("搜索 Agent"),
                    query: $query,
                    accessibilityIdentifier: "agentPicker.search"
                )
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 10)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if scrollsTopControls && showsSearchBar {
                        ModelPickerSearchField(
                            placeholder: L10n.source("搜索 Agent"),
                            query: $query,
                            accessibilityIdentifier: "agentPicker.search"
                        )
                        .padding(.horizontal, 16)
                        .padding(.top, 4)
                        .padding(.bottom, 12)
                    }

                    if isSearching {
                        if filteredAgents.isEmpty {
                            emptySearchState
                                .padding(.horizontal, 20)
                        } else {
                            ModelPickerSectionHeader(title: L10n.text("modelPicker.section.searchResults"))
                                .padding(.top, 8)
                                .padding(.bottom, 6)
                            flatAgentList(filteredAgents)
                        }
                    } else if agents.isEmpty {
                        emptyAgentsState
                            .padding(.horizontal, 20)
                    } else {
                        if let active = activeAgent {
                            ModelPickerSectionHeader(title: L10n.text("modelPicker.section.active"))
                                .padding(.top, 8)
                                .padding(.bottom, 4)
                            agentRow(active)
                            if !moreAgents.isEmpty {
                                Spacer().frame(height: 18)
                            }
                        }
                        if !moreAgents.isEmpty {
                            ModelPickerSectionHeader(title: moreSectionTitle)
                                .padding(.top, activeAgent == nil ? 8 : 2)
                                .padding(.bottom, 4)
                            flatAgentList(moreAgents)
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

    private func pickerHeader(compact: Bool) -> some View {
        ZStack {
            Text(L10n.source("选择 Agent"))
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .padding(.horizontal, 64)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 12) {
                ModelPickerGlassCircleButton(
                    systemImage: "xmark",
                    accessibilityLabel: L10n.source("关闭"),
                    accessibilityIdentifier: "agentPicker.close",
                    action: dismiss
                )
                Spacer(minLength: 8)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, compact ? 8 : 16)
        .padding(.bottom, compact ? 4 : 8)
    }

    private func flatAgentList(_ items: [RemoteAgentCatalogItem]) -> some View {
        VStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, agent in
                agentRow(agent)
                if index < items.count - 1 {
                    ModelPickerFlatDivider()
                }
            }
        }
    }

    private func agentRow(_ agent: RemoteAgentCatalogItem) -> some View {
        let selected = agent.agentId == selectedAgentId && agent.canCreate
        let unavailable = !agent.canCreate
        return HStack(spacing: 0) {
            Button(action: { tapAgentRow(agent) }) {
                HStack(alignment: .center, spacing: 12) {
                    if !sizeCategory.isAccessibilityCategory {
                        agentIcon(agent, size: 28)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        if sizeCategory.isAccessibilityCategory {
                            HStack(spacing: 9) {
                                agentIcon(agent, size: 32)
                                Text(agent.displayName)
                                    .lobsterFont(.cardTitle)
                                    .foregroundColor(unavailable ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.titleText)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        } else {
                            Text(agent.displayName)
                                .lobsterFont(size: 16, weight: .regular)
                                .foregroundColor(unavailable ? LobsterTheme.Colors.catalogSecondaryText : LobsterTheme.Colors.titleText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                        if unavailable {
                            HStack(alignment: .firstTextBaseline, spacing: 4) {
                                LobsterIcon(.infoCircle, size: 12)
                                    .accessibilityHidden(true)
                                Text(unavailableDescription(for: agent))
                                    .lobsterFont(.badge)
                            }
                            .foregroundColor(LobsterTheme.Colors.catalogWarning)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    if !showsSettingsButton, selected {
                        ModelPickerFlatCheckmark()
                    }
                }
                .padding(.leading, 20)
                .padding(.trailing, showsSettingsButton ? 4 : 18)
                .padding(.vertical, 13)
                .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(ModelPickerFlatRowButtonStyle())
            .disabled(unavailable)
            .opacity(unavailable ? 0.62 : 1)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .accessibilityValue(unavailable ? unavailableDescription(for: agent) : "")
            .accessibilityIdentifier("agentPicker.choice.\(agent.agentId)")

            if showsSettingsButton {
                HStack(spacing: 2) {
                    Button(action: {
                        LobsterHaptics.play(.selectionChanged)
                        presentSettings(for: agent)
                    }) {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(LobsterScalePressStyle())
                    .accessibilityLabel(Text(L10n.text("agentPicker.settings.accessibility", agent.displayName)))
                    .accessibilityIdentifier("agentPicker.settings.\(agent.agentId)")

                    if selected {
                        ModelPickerFlatCheckmark()
                    }
                }
                .padding(.trailing, selected ? 18 : 8)
            }
        }
    }

    private var emptySearchState: some View {
        VStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 24, weight: .regular))
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
            Text(L10n.source("没有匹配的 Agent"))
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            Text(L10n.text("agentPicker.search.emptyHint"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.tertiaryText)
            Button(action: { query = "" }) {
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

    private var emptyAgentsState: some View {
        VStack(spacing: 8) {
            Text(L10n.source("没有匹配的 Agent"))
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 44)
    }

    // MARK: - Helpers & Actions

    private func resolvedIcon(for agent: RemoteAgentCatalogItem) -> String? {
        let summaries = (
            viewModel.sessions
            + viewModel.recentSessions
            + viewModel.drawerAgentSessions.values.flatMap { $0 }
        ).filter { $0.deviceId == device.deviceId }.compactMap(\.agent)
        return RemoteAgentSummary.displayIcon(agentId: agent.agentId, catalog: agent, summaries: summaries)
    }

    private func agentIcon(_ agent: RemoteAgentCatalogItem, size: CGFloat) -> some View {
        AgentAvatarIcon(
            icon: resolvedIcon(for: agent),
            size: size,
            isMainAgent: agent.isMainAgent || agent.agentId == catalogDefaultAgentId
        )
    }

    private func unavailableDescription(for agent: RemoteAgentCatalogItem) -> String {
        RemoteAgentCreateAvailability.resolve(catalogItem: agent).shortStatusLabel
            ?? L10n.text("agentAvailability.short.unavailable")
    }

    private func tapAgentRow(_ agent: RemoteAgentCatalogItem) {
        guard agent.canCreate else { return }
        dismissKeyboard()
        if selectedAgentId != agent.agentId {
            LobsterHaptics.play(.selectionChanged)
        }
        viewModel.selectAgent(agent.agentId, on: device)
        dismiss()
    }

    private func presentSettings(for agent: RemoteAgentCatalogItem) {
        if let openSettings {
            openSettings(agent)
            return
        }
        AppAnalytics.record(.navigation, [.page: "agent_settings", .entry: "home"])
        RemoteSyncDiagnostics.record("settings_view open_requested")
        dismissKeyboard()
        let context = AgentSettingsContext(
            deviceID: device.deviceId,
            agentID: agent.agentId,
            name: agent.displayName,
            icon: resolvedIcon(for: agent)
        )
        if settingsNavigation.activeContext?.id != context.id {
            settingsPresentationProgress = 0
        }
        settingsNavigation.present(context)
    }

    private func closeSettings() {
        settingsNavigation.dismiss()
    }

    private func finishSettingsDismissal() {
        settingsNavigation.finishDismissal()
        if !settingsNavigation.locksSheetPresentation {
            settingsPresentationProgress = 0
        }
    }

    private func dismissKeyboard() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}

private struct HomeCloudModelPicker: View {
    @ObservedObject var cloud: CloudWorkspace
    let dismiss: () -> Void
    @Environment(\.modelPricingUser) private var pricingUser
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.sizeCategory) private var sizeCategory
    @StateObject private var pricingStore = ModelPricingStore()
    @State private var searchQuery = ""

    private var trimmedQuery: String {
        searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var isSearching: Bool { !trimmedQuery.isEmpty }

    private var availableModels: [CloudCatalog.Model] {
        cloud.creationOptions?.models ?? []
    }

    private var showsSearchBar: Bool {
        cloud.catalogPresentation == .ready && (availableModels.count >= 4 || isSearching)
    }

    private var filteredModels: [CloudCatalog.Model] {
        guard isSearching else { return availableModels }
        let tokens = trimmedQuery.split(whereSeparator: \.isWhitespace).map(String.init)
        return availableModels.filter { model in
            let fields = [
                model.displayName,
                model.modelRef
            ]
            return tokens.allSatisfy { token in
                fields.contains { $0.localizedCaseInsensitiveContains(token) }
            }
        }
    }

    var body: some View {
        sheetContainer
            .onAppear {
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
            }
            .onChange(of: pricingUser.map { RemoteAuthService.ownerKey(for: $0) }) { _ in
                pricingStore.reload(automaticallyRefresh: true, user: pricingUser)
            }
            .onDisappear {
                pricingStore.invalidate()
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

    @ViewBuilder private var sheetContainer: some View {
        if #available(iOS 16.0, *) {
            let hasChoices = cloud.hasModelsToChoose
            panel.presentationDetents(typeSize.isAccessibilitySize ? [.large] : [hasChoices ? .medium : .height(240), .large])
                .presentationDragIndicator(.visible)
        } else {
            panel
        }
    }

    private var panel: some View {
        VStack(alignment: .leading, spacing: 0) {
            ZStack {
                Text(L10n.text("cloud.model.title"))
                    .lobsterFont(.navigationTitle)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(1)
                    .padding(.horizontal, 64)
                    .accessibilityAddTraits(.isHeader)

                HStack(spacing: 12) {
                    ModelPickerGlassCircleButton(
                        systemImage: "xmark",
                        accessibilityLabel: L10n.source("关闭"),
                        accessibilityIdentifier: "cloud.picker.close",
                        action: dismiss
                    )
                    Spacer(minLength: 8)
                    ModelPickerGlassCircleButton(
                        icon: .refresh,
                        showsProgress: cloud.discovery == .loading && cloud.catalog != nil,
                        accessibilityLabel: L10n.text("cloud.picker.refreshModels"),
                        action: cloud.refresh
                    )
                    .disabled(cloud.discovery == .loading)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 8)

            if showsSearchBar && !sizeCategory.isAccessibilityCategory {
                ModelPickerSearchField(
                    placeholder: L10n.text("modelPicker.search.placeholder"),
                    query: $searchQuery,
                    accessibilityIdentifier: "cloud.picker.search"
                )
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .padding(.bottom, 10)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if showsSearchBar && sizeCategory.isAccessibilityCategory {
                        ModelPickerSearchField(
                            placeholder: L10n.text("modelPicker.search.placeholder"),
                            query: $searchQuery,
                            accessibilityIdentifier: "cloud.picker.search"
                        )
                        .padding(.horizontal, 16)
                        .padding(.top, 4)
                        .padding(.bottom, 12)
                    }

                    switch cloud.catalogPresentation {
                    case .loading:
                        HStack(spacing: 10) {
                            LobsterActivityIndicator()
                            Text(L10n.text("cloud.picker.loading"))
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 44)
                    case .offline:
                        state("cloud.picker.offline", "cloud.picker.offlineHint", icon: .wifiOff)
                    case .signIn:
                        state("cloud.picker.auth", "cloud.picker.authHint", icon: .userFilled)
                    case .unavailable:
                        serviceState
                    case .unsupported:
                        state("cloud.location.unsupported", "cloud.picker.serviceHint", icon: .infoCircle)
                    case .ready:
                        if cloud.discovery == .offline || cloud.discovery == .unavailable {
                            noticeBanner(L10n.text("cloud.picker.refreshFailed"))
                                .padding(.horizontal, 20)
                                .padding(.top, 4)
                                .padding(.bottom, 12)
                        } else if cloud.creationPaused {
                            noticeBanner(L10n.text("cloud.admission.unavailable"))
                                .padding(.horizontal, 20)
                                .padding(.top, 4)
                                .padding(.bottom, 12)
                        }
                        let unavailable = (cloud.creationOptions?.unavailablePresets ?? []).filter {
                            !isSearching || $0.displayName.localizedCaseInsensitiveContains(trimmedQuery)
                        }
                        if !availableModels.isEmpty || !unavailable.isEmpty {
                            if isSearching {
                                if filteredModels.isEmpty && unavailable.isEmpty {
                                    emptySearchState
                                } else {
                                    ModelPickerSectionHeader(title: L10n.text("modelPicker.section.searchResults"))
                                        .padding(.top, 8)
                                        .padding(.bottom, 4)
                                    cloudModelList(filteredModels, unavailable: unavailable)
                                }
                            } else {
                                let active = availableModels.contains { $0.presetId != nil } || !unavailable.isEmpty ? nil : cloud.model?.matchingSelection(in: availableModels)
                                let others = active.map { current in
                                    availableModels.filter { $0 != current }
                                } ?? availableModels

                                if let active {
                                    ModelPickerSectionHeader(title: L10n.text("modelPicker.section.active"))
                                        .padding(.top, 8)
                                        .padding(.bottom, 4)
                                    cloudChoiceRow(active, selected: true)
                                    if !others.isEmpty {
                                        Spacer().frame(height: 18)
                                    }
                                }

                                if !others.isEmpty || !unavailable.isEmpty {
                                    ModelPickerSectionHeader(
                                        title: L10n.text(active != nil ? "modelPicker.section.more" : "modelPicker.section.allModels")
                                    )
                                    .padding(.top, active == nil ? 8 : 2)
                                    .padding(.bottom, 4)
                                    cloudModelList(others, unavailable: unavailable)
                                }
                            }
                        } else if unavailable.isEmpty {
                            state("cloud.picker.empty", "cloud.picker.emptyHint", icon: .model)
                        }
                    }
                }
                .padding(.bottom, 28)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }
            .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { _ in
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
            })
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .modelPickerSheetSurface()
    }

    private func cloudModelList(_ models: [CloudCatalog.Model], unavailable: [CloudCatalog.UnavailablePreset]) -> some View {
        VStack(spacing: 0) {
            CloudModelPickerRows(models: models, unavailable: unavailable) { model in
                cloudChoiceRow(model, selected: cloud.model == model)
            }
        }
    }

    private func cloudChoiceRow(_ model: CloudCatalog.Model, selected: Bool) -> some View {
        CloudModelChoice(
            title: model.displayName,
            icon: model.iconIdentity,
            pricing: model.pickerPricing(from: pricingStore),
            selected: selected
        ) {
            if cloud.model != model {
                LobsterHaptics.play(.selectionChanged)
            }
            cloud.selectModel(model)
            AppAnalytics.record(.model, [.page: "cloud_new", .selectionMode: selected ? "keep" : "selected"])
            dismiss()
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
        .padding(.horizontal, 20)
        .padding(.vertical, 44)
    }

    private var serviceState: some View {
        state("cloud.picker.service", "cloud.picker.serviceHint", icon: .alertCircle)
    }

    private func noticeBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            LobsterIcon(.infoCircle, size: 15)
                .foregroundColor(LobsterTheme.Colors.catalogWarning)
                .padding(.top, 2)
            Text(message)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.secondarySurface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
        )
    }

    private func state(_ title: String, _ hint: String, icon: LobsterIconName) -> some View {
        VStack(spacing: 8) {
            LobsterIcon(icon, size: 20)
                .foregroundColor(LobsterTheme.Colors.supportingIcon)
                .frame(width: 42, height: 42)
                .background(LobsterTheme.Colors.secondarySurface)
                .clipShape(Circle())
                .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
            Text(L10n.text(title))
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
            Text(L10n.text(hint))
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 24)
        .padding(.vertical, 36)
        .accessibilityElement(children: .combine)
    }
}

struct CloudModelChoice: View {
    let title: String
    var subtitle: String? = nil
    let icon: ModelIconIdentity
    var pricing: ModelPickerPricing? = nil
    let selected: Bool
    let action: () -> Void
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 11) {
                if !sizeCategory.isAccessibilityCategory {
                    rowIcon(size: 20)
                }
                VStack(alignment: .leading, spacing: 3) {
                    if sizeCategory.isAccessibilityCategory {
                        HStack(spacing: 9) {
                            rowIcon(size: 24)
                            Text(title)
                                .lobsterFont(.cardTitle)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let pricing {
                            RemoteModelPricingLabel(metadata: pricing, showsPromotions: true, showsMultiplier: true)
                        }
                    } else if let pricing, pricing.hasPromotions {
                        titleWithPromotions(pricing)
                    } else {
                        Text(title)
                            .lobsterFont(size: 16, weight: .regular)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    if let subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if !sizeCategory.isAccessibilityCategory, let pricing, pricing.multiplierLabel != nil {
                    RemoteModelPricingLabel(metadata: pricing, showsPromotions: false, showsMultiplier: true)
                }
                if selected {
                    ModelPickerFlatCheckmark()
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(ModelPickerFlatRowButtonStyle())
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private func titleWithPromotions(_ metadata: ModelPickerPricing) -> some View {
        let stacked = VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .lobsterFont(size: 16, weight: .regular)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .truncationMode(.tail)
            RemoteModelPricingLabel(metadata: metadata, showsPromotions: true, showsMultiplier: false)
        }

        if #available(iOS 16.0, *) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 7) {
                    Text(title)
                        .lobsterFont(size: 16, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.titleText)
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

    private func rowIcon(size: CGFloat) -> some View {
        ModelBrandIcon(identity: icon, size: size)
    }
}

struct HomeRemoteModelPicker: View {
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    let dismiss: () -> Void
    @State private var selectedSource: RemoteModelSource
    @State private var draftModelKey: String
    @State private var draftThinkingLevels: [String: String]
    @State private var lastEnabledThinkingLevels: [String: String] = [:]

    init(viewModel: RemoteSessionsViewModel, device: RemoteDesktopDevice, dismiss: @escaping () -> Void) {
        self.viewModel = viewModel
        self.device = device
        self.dismiss = dismiss
        let selectedKey = viewModel.selectedCreateModelKey(on: device)
        let resolution = viewModel.effectiveCreateModelResolution(on: device)
        let selectedModel = resolution?.model
        _selectedSource = State(initialValue: selectedModel?.source ?? .subscription)
        _draftModelKey = State(initialValue: selectedKey)
        let selectedThinking = selectedKey == "__inherit_agent__"
            ? resolution?.thinkingLevel
            : viewModel.selectedCreateThinking[device.deviceId]
        let thinkingKey = selectedModel?.id ?? selectedKey
        _draftThinkingLevels = State(
            initialValue: selectedThinking.map { [thinkingKey: $0] } ?? [:]
        )
    }

    var body: some View {
        RemoteModelPickerView(
            context: .create,
            models: models,
            selectedSource: $selectedSource,
            defaultChoice: viewModel.selectedAgentDefaultModel(on: device) == nil
                ? .unavailable(message: L10n.source("当前 Agent 没有可用的默认模型，请选择一个模型。"))
                : nil,
            isSelected: isSelected(modelKey:),
            selectModel: selectModel,
            thinkingEnabledBinding: thinkingEnabledBinding(for:),
            effectiveThinkingLevel: effectiveThinkingLevel(for:),
            selectThinking: selectThinking(_:for:),
            done: commitAndDismiss,
            canConfirm: canCommitSelection
        )
    }

    private var models: [RemoteModelCatalogItem] { viewModel.modelPickerItems(on: device) }

    private var canCommitSelection: Bool {
        if draftModelKey == "__inherit_agent__" {
            return viewModel.selectedAgentDefaultModel(on: device) != nil
        }
        return models.contains(where: { $0.id == draftModelKey && $0.available })
    }

    private func isSelected(modelKey: String) -> Bool {
        if draftModelKey == modelKey { return true }
        guard draftModelKey == "__inherit_agent__" else { return false }
        return viewModel.selectedAgentDefaultModel(on: device)?.id == modelKey
    }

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

    private func selectModel(_ key: String) {
        guard key == "__inherit_agent__" || models.contains(where: { $0.id == key && $0.available }) else { return }
        draftModelKey = key
    }

    private func selectThinking(_ level: String, for model: RemoteModelCatalogItem) {
        selectModel(model.id)
        if level != "off" { lastEnabledThinkingLevels[model.id] = level }
        draftThinkingLevels[model.id] = level
    }

    private func commitAndDismiss() {
        guard draftModelKey == "__inherit_agent__" || viewModel.availableModels(on: device).contains(where: { $0.id == draftModelKey }) else { return }
        viewModel.selectCreateModel(draftModelKey, on: device)
        if draftModelKey != "__inherit_agent__", let level = draftThinkingLevels[draftModelKey] {
            viewModel.selectCreateThinking(level, on: device)
        }
        dismiss()
    }
}

// Attach to non-editor regions: a background-only gesture cannot receive taps
// swallowed by the workspace scroll view. Simultaneous recognition keeps buttons active.
private struct HomeKeyboardDismissArea: ViewModifier {
    func body(content: Content) -> some View {
        content
            .contentShape(Rectangle())
            .simultaneousGesture(TapGesture().onEnded {
                Keyboard.dismiss(source: .backgroundTapped)
            })
    }
}

private struct ScheduleAgentTag: View {
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Button(action: remove) {
                HStack(spacing: 5) {
                    LobsterIcon(.activitySchedule, size: 16)
                    Text(L10n.text("cloud.schedule.title")).lobsterFont(size: 14, weight: .medium)
                    LobsterIcon(.close, size: 14)
                }
                .foregroundColor(LobsterTheme.Colors.accent)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Capsule().fill(LobsterTheme.Colors.accent.opacity(0.1)))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibilityIdentifier("composer.schedule.tag")
            .accessibilityLabel(Text(L10n.text("cloud.schedule.agentTag.remove")))
            Spacer(minLength: 0)
            Label(L10n.text("cloud.target.title"), systemImage: "cloud")
                .lobsterFont(size: 13)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .lineLimit(1)
        }
    }
}

private struct ScheduleAgentSuggestions: View {
    let showExamples: Bool
    let choose: (String) -> Void
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        let examples = [L10n.text("cloud.schedule.example1"), L10n.text("cloud.schedule.example2"),
                        L10n.text("cloud.schedule.example3")]
        GeometryReader { proxy in
            if showExamples {
                ScrollView(showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(examples.indices, id: \.self) { index in
                            let example = examples[index]
                            if index > 0 { Divider() }
                            Button { choose(example) } label: {
                                HStack(spacing: 12) {
                                    Text(example).lobsterFont(size: 15)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                                        .fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: 0)
                                    Image(systemName: "arrow.down.left").accessibilityHidden(true)
                                }
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .padding(.vertical, 6).frame(minHeight: 46)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(LobsterScalePressStyle())
                            .accessibilityIdentifier("composer.schedule.example.\(index)")
                            .accessibilityHint(Text(L10n.text("cloud.schedule.agentTag.fill")))
                        }
                    }
                    .padding(.horizontal, 14)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                    .padding(.bottom, 8)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .bottom)
                }
            }
        }
    }
}

private struct HomeActiveAgentInfo: Equatable {
    let id: String
    let name: String
    let icon: String?
    let isMain: Bool
    let subtitle: String
    let availability: RemoteAgentCreateAvailability
    var canCreate: Bool { availability.canCreate }
}

private struct HomeWorkspace: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var headlineFontSize: CGFloat = 27
    let content: HomeContent
    let showsRecommendations: Bool
    let dailyCheckInBanner: HomeDailyCheckInBanner?
    let customAgent: HomeActiveAgentInfo?
    var isRefreshingAgent: Bool = false
    var onRefreshAgent: (() -> Void)? = nil
    var onSwitchAgent: (() -> Void)? = nil
    let openCategory: (HomeRecommendation) -> Void

    private var primaryCapabilities: [HomeRecommendation] {
        let primary = content.recommendations.filter(\.isPrimaryCapability)
        return primary.isEmpty ? Array(content.recommendations.prefix(4)) : Array(primary.prefix(4))
    }

    private var editorialHeadlineFont: Font {
        let isCJK = content.headline.unicodeScalars.contains { $0.value >= 0x4E00 && $0.value <= 0x9FFF }
        if isCJK,
           let songti = UIFont(name: "STSongti-SC-Bold", size: headlineFontSize)
            ?? UIFont(name: "STSongti-SC-Regular", size: headlineFontSize)
            ?? UIFont(name: "Songti SC", size: headlineFontSize) {
            return Font(songti)
        }
        return .system(size: headlineFontSize, weight: .semibold, design: .serif)
    }

    var body: some View {
        GeometryReader { geometry in
            let isCompactHeight = geometry.size.height < 460
            let contentWidth = min(geometry.size.width - HomeVisualMetrics.horizontalPadding * 2, LobsterTheme.Metrics.contentWidth)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    Spacer(minLength: duo ? 24 : (isCompactHeight ? 20 : 64))

                    if let customAgent {
                        customAgentHero(customAgent)
                            .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                            .frame(maxWidth: .infinity)
                            .transition(.opacity)
                    } else {
                        headlineView
                            .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                            .frame(maxWidth: .infinity)

                        if showsRecommendations {
                            HomeCapabilityGrid(
                                capabilities: primaryCapabilities,
                                availableWidth: contentWidth,
                                openCategory: openCategory
                            )
                            .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                            .padding(.top, isCompactHeight ? 20 : 28)
                            .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                            .frame(maxWidth: .infinity)

                            dailyCheckInBanner
                                .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                                .frame(maxWidth: .infinity)
                        }
                    }

                    Spacer(minLength: duo && isCompactHeight ? 12 : 56)
                }
                .padding(.top, 4)
                .padding(.bottom, duo && isCompactHeight ? 8 : (showsRecommendations ? 20 : 10))
                .frame(minHeight: geometry.size.height)
                .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: customAgent)
            }
        }
    }

    private func customAgentHero(_ agent: HomeActiveAgentInfo) -> some View {
        VStack(spacing: 14) {
            ZStack {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                LobsterTheme.Colors.accent.opacity(0.12),
                                Color.clear
                            ],
                            center: .center,
                            startRadius: 8,
                            endRadius: 44
                        )
                    )
                    .frame(width: 84, height: 84)
                    .accessibilityHidden(true)

                AgentAvatarIcon(icon: agent.icon, size: 56, isMainAgent: agent.isMain)
            }

            Text(verbatim: agent.name)
                .tracking(-0.3)
                .lobsterFont(size: 24, weight: .semibold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("home.customAgent.title")

            if !agent.canCreate {
                VStack(spacing: 10) {
                    HStack(alignment: .top, spacing: 6) {
                        LobsterIcon(.infoCircle, size: 13)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(agent.availability.bannerMessage ?? L10n.text("agentSpace.cannotCreate"))
                            .lobsterFont(.caption)
                            .multilineTextAlignment(.leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundColor(LobsterTheme.Colors.catalogWarning)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(LobsterTheme.Colors.liveAttentionSurface))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(LobsterTheme.Colors.liveAttentionBorder, lineWidth: 0.5))
                    .frame(maxWidth: 320)

                    if onRefreshAgent != nil || onSwitchAgent != nil {
                        HStack(spacing: 10) {
                            if let onRefreshAgent {
                                Button(action: onRefreshAgent) {
                                    HStack(spacing: 5) {
                                        if isRefreshingAgent {
                                            ProgressView()
                                                .scaleEffect(0.75)
                                                .frame(width: 12, height: 12)
                                        } else {
                                            Image(systemName: "arrow.clockwise")
                                                .font(.system(size: 11.5, weight: .medium))
                                        }
                                        Text(L10n.text("agentAvailability.action.refresh"))
                                            .lobsterFont(size: 12.5, weight: .medium)
                                    }
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                                    .padding(.horizontal, 12)
                                    .frame(minHeight: 32)
                                    .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                                    .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                                }
                                .buttonStyle(LobsterScalePressStyle())
                                .disabled(isRefreshingAgent)
                                .accessibilityIdentifier("home.customAgent.refresh")
                            }
                            if let onSwitchAgent {
                                Button(action: onSwitchAgent) {
                                    Text(L10n.text("agentAvailability.action.switchAgent"))
                                        .lobsterFont(size: 12.5, weight: .medium)
                                        .foregroundColor(LobsterTheme.Colors.primaryText)
                                        .padding(.horizontal, 12)
                                        .frame(minHeight: 32)
                                        .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                                        .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                                }
                                .buttonStyle(LobsterScalePressStyle())
                                .accessibilityIdentifier("home.customAgent.switchAgent")
                            }
                        }
                    }
                }
            }
        }
    }

    private var headlineView: some View {
        Text(verbatim: self.content.headline)
            .font(editorialHeadlineFont)
            .tracking(-0.3)
            .foregroundColor(LobsterTheme.Colors.titleText)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
    }
}

private struct HomeCapabilityGrid: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let capabilities: [HomeRecommendation]
    let availableWidth: CGFloat
    let openCategory: (HomeRecommendation) -> Void

    private var usesFourColumns: Bool {
        availableWidth >= 680 && !sizeCategory.isAccessibilityCategory
    }

    var body: some View {
        Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(spacing: 10) {
                    ForEach(capabilities) { capability in
                        capabilityCard(capability, compact: true)
                    }
                }
            } else if usesFourColumns {
                HStack(alignment: .top, spacing: 12) {
                    ForEach(capabilities) { capability in
                        capabilityCard(capability, compact: false)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            } else {
                let rowCount = (capabilities.count + 1) / 2
                VStack(spacing: 12) {
                    ForEach(0..<rowCount, id: \.self) { row in
                        let first = row * 2
                        let second = first + 1
                        HStack(alignment: .top, spacing: 12) {
                            capabilityCard(capabilities[first], compact: false)
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                            if second < capabilities.count {
                                capabilityCard(capabilities[second], compact: false)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            } else {
                                Color.clear.frame(maxWidth: .infinity)
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }

    private func capabilityCard(_ capability: HomeRecommendation, compact: Bool) -> some View {
        let accent = RecommendationList.iconColor(for: capability.appearance)
        return Button(action: { openCategory(capability) }) {
            Group {
                if compact {
                    HStack(spacing: 12) {
                        capabilityIcon(capability, accent: accent)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: capability.title)
                                .lobsterFont(.cardTitle)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .fixedSize(horizontal: false, vertical: true)
                            if !capability.subtitle.isEmpty {
                                Text(verbatim: capability.subtitle)
                                    .lobsterFont(.caption)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .accessibilityHidden(true)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 14) {
                        capabilityIcon(capability, accent: accent)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: capability.title)
                                .lobsterFont(size: 15, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            if !capability.subtitle.isEmpty {
                                Text(verbatim: capability.subtitle)
                                    .lobsterFont(size: 12, weight: .regular)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                        }
                    }
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, minHeight: compact ? 64 : 104, maxHeight: .infinity, alignment: .topLeading)
            .background(
                RoundedRectangle(cornerRadius: HomeVisualMetrics.controlRadius, style: .continuous)
                    .fill(LobsterTheme.Colors.elevatedSurface)
            )
            .overlay(
                RoundedRectangle(cornerRadius: HomeVisualMetrics.controlRadius, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: HomeVisualMetrics.borderWidth)
                    .allowsHitTesting(false)
            )
            .contentShape(RoundedRectangle(cornerRadius: HomeVisualMetrics.controlRadius, style: .continuous))
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityIdentifier("home.capability.\(capability.id)")
    }

    private func capabilityIcon(_ capability: HomeRecommendation, accent: Color) -> some View {
        Group {
            if let sfSymbol = capability.sfSymbol {
                Image(systemName: sfSymbol)
                    .font(.system(size: 20, weight: .regular))
                    .frame(width: 24, height: 24, alignment: .leading)
            } else {
                LobsterIcon(capability.icon.iconName, size: 24)
            }
        }
        .foregroundColor(accent)
        .accessibilityHidden(true)
    }
}

private struct RecommendationList: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    let recommendations: [HomeRecommendation]
    let selection: (HomeRecommendation) -> Void
    var usesGrid = false
    var prefersRow = false

    var body: some View {
        Group {
            if prefersRow, #available(iOS 16.0, *) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { recommendationButtons }
                        .fixedSize(horizontal: true, vertical: false)
                    recommendationArrangement
                }
            } else {
                recommendationArrangement
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var recommendationArrangement: some View {
        if usesGrid {
            if duo {
                LobsterAdaptiveColumns(split: true, spacing: 10) {
                    VStack(spacing: 10) {
                        ForEach(Array(recommendations.enumerated()).filter { $0.offset.isMultiple(of: 2) }, id: \.element.id) { item in
                            recommendationButton(item.element)
                        }
                    }
                    VStack(spacing: 10) {
                        ForEach(Array(recommendations.enumerated()).filter { !$0.offset.isMultiple(of: 2) }, id: \.element.id) { item in
                            recommendationButton(item.element)
                        }
                    }
                }
            } else {
                let rowCount = (recommendations.count + 1) / 2
                VStack(spacing: 10) {
                    ForEach(0..<rowCount, id: \.self) { row in
                        let firstIndex = row * 2
                        let secondIndex = firstIndex + 1
                        HStack(alignment: .top, spacing: 10) {
                            recommendationButton(recommendations[firstIndex])
                                .frame(maxWidth: .infinity, maxHeight: .infinity)
                            if secondIndex < recommendations.count {
                                recommendationButton(recommendations[secondIndex])
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            } else {
                                Color.clear.frame(maxWidth: .infinity)
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 10) { recommendationButtons }
        }
    }

    private var recommendationButtons: some View {
        ForEach(recommendations) { recommendation in
            recommendationButton(recommendation)
        }
    }

    private func recommendationButton(_ recommendation: HomeRecommendation) -> some View {
        Button(action: { self.selection(recommendation) }) {
            HStack(spacing: LobsterTheme.Spacing.small) {
                LobsterIcon(recommendation.icon.iconName, size: 15)
                    .foregroundColor(Self.iconColor(for: recommendation.appearance))
                    .frame(width: 18)
                Text(recommendation.title)
                    .lobsterFont(.emphasis)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : (usesGrid ? 2 : 1))
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                if usesGrid || sizeCategory.isAccessibilityCategory {
                    Spacer(minLength: 0)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: (usesGrid || sizeCategory.isAccessibilityCategory) ? .infinity : nil,
                   minHeight: 48, maxHeight: (usesGrid && !duo) ? .infinity : nil, alignment: .leading)
            .background(LobsterTheme.Colors.homeAuxiliarySurface)
            .clipShape(RoundedRectangle(cornerRadius: HomeVisualMetrics.controlRadius, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: HomeVisualMetrics.controlRadius, style: .continuous))
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
    }

    static func iconColor(for appearance: HomeRecommendationAppearance) -> Color {
        switch appearance {
        case .blue: return LobsterTheme.Colors.recommendationBlue
        case .green: return LobsterTheme.Colors.recommendationGreen
        case .violet: return LobsterTheme.Colors.recommendationViolet
        case .pink: return LobsterTheme.Colors.recommendationPink
        case .amber: return LobsterTheme.Colors.recommendationAmber
        }
    }
}

private struct HomeRecommendationExamplesSheet: View {
    let recommendations: [HomeRecommendation]
    @Binding var selectedID: String
    let selection: (HomeRecommendation, HomeRecommendationCase) -> Void
    let dismiss: () -> Void

    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let tabTrackColor = Color(dynamicLight: 0xECEEF5, dark: 0x151821)
    private static let topScrollAnchor = "home.cases.top"

    private var activeRecommendation: HomeRecommendation {
        recommendations.first(where: { $0.id == selectedID }) ?? recommendations[0]
    }

    private var usesLargeDetentOnly: Bool {
        sizeCategory.isAccessibilityCategory || verticalSizeClass == .compact
    }

    var body: some View {
        sheetContainer
            .accessibilityAction(.escape) { dismiss() }
    }

    @ViewBuilder private var sheetContainer: some View {
        if #available(iOS 16.0, *) {
            panel
                .presentationDetents(usesLargeDetentOnly ? [.large] : [.fraction(0.70), .large])
                .presentationDragIndicator(.visible)
        } else {
            panel
        }
    }

    private var panel: some View {
        let current = activeRecommendation
        return VStack(alignment: .leading, spacing: 0) {
            header

            if recommendations.count > 1 {
                categoryBar(activeID: current.id)
                    .padding(.top, 2)
                    .padding(.bottom, 14)
            }

            ScrollViewReader { scrollProxy in
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        Color.clear
                            .frame(height: 0)
                            .id(Self.topScrollAnchor)
                            .accessibilityHidden(true)

                        sectionCaption(for: current)
                            .padding(.bottom, 10)

                        VStack(spacing: 10) {
                            ForEach(current.cases) { item in
                                caseCard(item, in: current)
                            }
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 28)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .frame(maxWidth: .infinity)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onChange(of: current.id) { _ in
                    scrollProxy.scrollTo(Self.topScrollAnchor, anchor: .top)
                }
            }
        }
        .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity, maxHeight: .infinity, alignment: .top)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .modelPickerGroupedPresentationSurface()
        .lobsterDuoLayoutScope()
    }

    private var header: some View {
        ZStack {
            Text(L10n.text("home.cases.library_title"))
                .lobsterFont(.navigationTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .padding(.horizontal, 64)
                .accessibilityAddTraits(.isHeader)

            HStack(spacing: 12) {
                ModelPickerGlassCircleButton(
                    systemImage: "xmark",
                    accessibilityLabel: L10n.source("关闭推荐示例"),
                    accessibilityIdentifier: "home.cases.close",
                    action: dismiss
                )
                Spacer(minLength: 8)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 16)
        .padding(.bottom, 10)
    }

    private func selectCategory(_ id: String) {
        guard selectedID != id else { return }
        LobsterHaptics.play(.selectionChanged)
        selectedID = id
    }

    @ViewBuilder private func categoryBar(activeID: String) -> some View {
        Group {
            if #available(iOS 16.0, *), !sizeCategory.isAccessibilityCategory {
                ViewThatFits(in: .horizontal) {
                    segmentedCategoryBar(activeID: activeID)
                        .padding(.horizontal, 16)
                    scrollableCategoryBar(activeID: activeID)
                }
            } else {
                scrollableCategoryBar(activeID: activeID)
            }
        }
        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
        .frame(maxWidth: .infinity)
    }

    private func segmentedCategoryBar(activeID: String) -> some View {
        HStack(spacing: 3) {
            ForEach(recommendations) { item in
                let isSelected = item.id == activeID
                Button {
                    selectCategory(item.id)
                } label: {
                    tabLabel(title: item.title, isSelected: isSelected)
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .background(
                            Capsule()
                                .fill(isSelected ? LobsterTheme.Colors.pricingTabSelected : Color.clear)
                                .shadow(
                                    color: isSelected ? LobsterTheme.Colors.surfaceShadow.opacity(0.65) : .clear,
                                    radius: 2,
                                    y: 1
                                )
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(
                                    isSelected ? LobsterTheme.Colors.subtleBorder : Color.clear,
                                    lineWidth: 0.5
                                )
                        )
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: isSelected)
                        .contentShape(Capsule())
                }
                .buttonStyle(PlainButtonStyle())
                .accessibilityAddTraits(isSelected ? .isSelected : [])
                .accessibilityIdentifier("home.cases.tab.\(item.id)")
            }
        }
        .padding(3)
        .background(Capsule().fill(Self.tabTrackColor))
        .overlay(
            Capsule()
                .strokeBorder(LobsterTheme.Colors.subtleBorder.opacity(0.55), lineWidth: 0.5)
                .allowsHitTesting(false)
        )
    }

    private func scrollableCategoryBar(activeID: String) -> some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(recommendations) { item in
                        let isSelected = item.id == activeID
                        Button {
                            selectCategory(item.id)
                        } label: {
                            tabLabel(title: item.title, isSelected: isSelected)
                                .fixedSize(horizontal: true, vertical: false)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .frame(minHeight: 36)
                                .background(
                                    Capsule()
                                        .fill(isSelected ? LobsterTheme.Colors.pricingTabSelected : Self.tabTrackColor)
                                        .shadow(
                                            color: isSelected ? LobsterTheme.Colors.surfaceShadow.opacity(0.65) : .clear,
                                            radius: 2,
                                            y: 1
                                        )
                                )
                                .overlay(
                                    Capsule()
                                        .strokeBorder(
                                            isSelected ? LobsterTheme.Colors.subtleBorder : Color.clear,
                                            lineWidth: 0.5
                                        )
                                )
                                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: isSelected)
                                .contentShape(Capsule())
                        }
                        .buttonStyle(PlainButtonStyle())
                        .id(item.id)
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                        .accessibilityIdentifier("home.cases.tab.\(item.id)")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 2)
            }
            .onAppear {
                proxy.scrollTo(activeID, anchor: .center)
            }
            .onChange(of: activeID) { next in
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                    proxy.scrollTo(next, anchor: .center)
                }
            }
        }
    }

    private func tabLabel(title: String, isSelected: Bool) -> some View {
        ZStack {
            Text(verbatim: title)
                .lobsterFont(size: 13.5, weight: .semibold)
                .lineLimit(1)
                .hidden()
                .accessibilityHidden(true)
            Text(verbatim: title)
                .lobsterFont(size: 13.5, weight: isSelected ? .semibold : .medium)
                .foregroundColor(isSelected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                .lineLimit(1)
        }
    }

    private func sectionCaption(for recommendation: HomeRecommendation) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if !recommendation.subtitle.isEmpty {
                Text(verbatim: recommendation.subtitle)
                    .lobsterFont(size: 13, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if !sizeCategory.isAccessibilityCategory {
                Text(L10n.text("home.cases.tap_to_fill"))
                    .lobsterFont(size: 12, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 4)
    }

    private func caseCard(_ item: HomeRecommendationCase, in category: HomeRecommendation) -> some View {
        Button(action: { selection(category, item) }) {
            VStack(alignment: .leading, spacing: 8) {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 6) {
                        caseTitle(item.title)
                        if !item.outputTag.isEmpty {
                            caseOutputTag(item.outputTag)
                        }
                    }
                } else {
                    HStack(alignment: .center, spacing: 10) {
                        caseTitle(item.title)
                        Spacer(minLength: 8)
                        if !item.outputTag.isEmpty {
                            caseOutputTag(item.outputTag)
                        }
                    }
                }

                Text(verbatim: item.prompt)
                    .lobsterFont(size: 13.5, weight: .regular)
                    .lineSpacing(3)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(LobsterScalePressStyle(scale: 0.985))
        .accessibilityLabel(Text(L10n.source("填入输入框：%@", item.prompt)))
        .accessibilityIdentifier("home.case.\(item.id)")
    }

    private func caseTitle(_ text: String) -> some View {
        Text(verbatim: text)
            .lobsterFont(size: 15, weight: .semibold)
            .foregroundColor(LobsterTheme.Colors.titleText)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func caseOutputTag(_ text: String) -> some View {
        Text(verbatim: text)
            .lobsterFont(size: 11.5, weight: .medium)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .lineLimit(1)
            .fixedSize(horizontal: true, vertical: true)
            .padding(.horizontal, 8.5)
            .padding(.vertical, 3.5)
            .background(
                Capsule()
                    .fill(LobsterTheme.Colors.purchaseNeutralBadgeSurface)
            )
    }
}

private struct HomeErrorView: View {
    let message: String
    let retry: () -> Void

    var body: some View {
        VStack(spacing: LobsterTheme.Spacing.large) {
            LobsterIcon(.wifiOff, size: 28)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            Text(message)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .multilineTextAlignment(.center)
            Button(action: retry) {
                Text(L10n.source("重新加载"))
            }
                .lobsterFont(.buttonLabel)
        }
        .padding(LobsterTheme.Spacing.xLarge)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct HomeLoadingView: View {
    var body: some View {
        LobsterActivityIndicator()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibility(label: Text(L10n.source("正在加载")))
    }
}


private struct QuickActionBar: View {
    let cloudSelected: Bool
    let device: RemoteDesktopDevice?
    let actions: [HomeQuickAction]
    let openDevices: () -> Void
    let selection: (HomeQuickAction) -> Void

    var body: some View {
        HStack(spacing: 10) {
            HomeDeviceButton(
                cloudSelected: cloudSelected, device: device,
                typography: .emphasis,
                color: LobsterTheme.Colors.secondaryText,
                action: openDevices
            )

            Spacer(minLength: 0)

            ForEach(actions) { action in
                Button(action: { self.selection(action) }) {
                    ComposerConfigurationLabel(
                        title: action.title,
                        icon: action.icon.iconName,
                        showsNotification: action.showsNotification,
                        modelIconIdentity: action.modelIconIdentity,
                        isCustomModel: action.isCustomModel
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
                .accessibilityIdentifier(cloudSelected ? "home.cloudModel" : "home.model")
            }
        }
        .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
    }
}

/// Shared label for Home, new-task and conversation configuration buttons.
struct ComposerConfigurationLabel: View {
    let title: String
    let icon: LobsterIconName
    var fieldTitle: String? = nil
    var showsNotification = false
    var modelIconIdentity: ModelIconIdentity? = nil
    var isCustomModel = false
    var showsChevron = true

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let fieldTitle = fieldTitle {
                Text(fieldTitle)
                    .lobsterFont(.badge)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .lineLimit(1)
                    .padding(.leading, 2)
            }
            HStack(spacing: 6) {
                leadingIcon
                    .fixedSize()
                modelTitle
                if showsChevron {
                    LobsterIcon(.chevronDown, size: 13)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .fixedSize()
                }
            }
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .padding(.horizontal, LobsterTheme.Spacing.medium)
            .padding(.top, isCustomModel ? 11 : 8)
            .padding(.bottom, isCustomModel ? 5 : 8)
            .frame(minHeight: 44)
            .background(LobsterTheme.Colors.homeAuxiliarySurface)
            .overlay(alignment: .topTrailing) {
                if isCustomModel {
                    customModelBadge
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text([fieldTitle, isCustomModel ? L10n.source("自定义模型") : nil, title]
            .compactMap { $0 }.joined(separator: "，")))
    }

    private struct CornerTagShape: Shape {
        let bottomLeadingRadius: CGFloat

        func path(in rect: CGRect) -> Path {
            let radius = min(bottomLeadingRadius, rect.width / 2, rect.height / 2)
            var path = Path()
            path.move(to: CGPoint(x: rect.minX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX + radius, y: rect.maxY))
            path.addArc(
                center: CGPoint(x: rect.minX + radius, y: rect.maxY - radius),
                radius: radius,
                startAngle: .degrees(90),
                endAngle: .degrees(180),
                clockwise: false
            )
            path.closeSubpath()
            return path
        }
    }

    private var customModelBadge: some View {
        Text(L10n.source("自定义"))
            .lobsterFont(.compactBadge)
            .foregroundColor(LobsterTheme.Colors.modelCustomTagText)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(LobsterTheme.Colors.modelCustomTagSurface)
            .clipShape(CornerTagShape(bottomLeadingRadius: 6))
            .fixedSize()
            // A fixed-size corner annotation leaves the model's Dynamic Type layout unchanged.
            // The button's accessibility label exposes the source and complete model name.
            .environment(\.sizeCategory, .large)
    }

    private var modelTitle: some View {
        Text(title)
            .lobsterFont(.emphasis)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .lineLimit(1)
            .truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var leadingIcon: some View {
        ZStack(alignment: .topTrailing) {
            if let identity = modelIconIdentity {
                ModelBrandIcon(identity: identity, size: 16)
            } else {
                LobsterIcon(icon, size: 16)
            }
            if showsNotification {
                Circle()
                    .fill(LobsterTheme.Colors.notification)
                    .frame(width: 6, height: 6)
                    .offset(x: 4, y: -3)
            }
        }
    }
}

private enum HomeVisualMetrics {
    static let headerHeight: CGFloat = 54
    static let minimumWideTopInset: CGFloat = 16
    static let horizontalPadding: CGFloat = 16
    static let controlRadius: CGFloat = 16
    static let panelRadius: CGFloat = 22
    static let composerRadius: CGFloat = LobsterTheme.Radius.composer
    static let borderWidth: CGFloat = 0.75
    static let recommendationComposerClearance: CGFloat = 90
}

/// Clean borderless inline trigger inside the floating Composer toolbar for Model selection.
struct ComposerInlineChip: View {
    let title: String
    let icon: LobsterIconName
    var modelIconIdentity: ModelIconIdentity? = nil
    var showsNotification = false
    var isCustomModel = false
    var showsChevron = true

    var body: some View {
        HStack(spacing: 5) {
            ZStack(alignment: .topTrailing) {
                if let identity = modelIconIdentity {
                    ModelBrandIcon(identity: identity, size: 15)
                } else {
                    LobsterIcon(icon, size: 14)
                        .foregroundColor(LobsterTheme.Colors.supportingIcon)
                }
                if showsNotification {
                    Circle()
                        .fill(LobsterTheme.Colors.notification)
                        .frame(width: 6, height: 6)
                        .offset(x: 3, y: -2)
                }
            }
            .fixedSize()
            .accessibilityHidden(true)
            Text(title)
                .lobsterFont(size: 14, weight: .medium)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineLimit(1)
                .truncationMode(.tail)
            if isCustomModel {
                Text(L10n.source("自定义"))
                    .lobsterFont(.compactBadge)
                    .foregroundColor(LobsterTheme.Colors.modelCustomTagText)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1.5)
                    .background(Capsule().fill(LobsterTheme.Colors.modelCustomTagSurface))
                    .fixedSize()
            }
            if showsChevron {
                Image(systemName: "chevron.down")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .fixedSize()
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 6)
        .frame(minHeight: 40)
        .contentShape(Rectangle())
    }
}

struct TaskComposerStopControl {
    let isEnabled: Bool
    let isStopping: Bool
    let action: () -> Void
}

/// Synchronously observes window detachment so leaving a screen cancels active
/// voice permission, recording, or finalization even if SwiftUI defers onDisappear.
private struct ComposerDetachObserver: UIViewRepresentable {
    let onDetach: () -> Void

    final class ObserverView: UIView {
        var onDetach: (() -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window == nil {
                onDetach?()
            }
        }
    }

    func makeUIView(context: Context) -> ObserverView {
        let view = ObserverView()
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.onDetach = onDetach
        return view
    }

    func updateUIView(_ view: ObserverView, context: Context) {
        view.onDetach = onDetach
    }

    static func dismantleUIView(_ view: ObserverView, coordinator: ()) {
        let callback = view.onDetach
        view.onDetach = nil
        callback?()
    }
}

private struct VoiceDictationSpinner: View {
    let color: Color
    var size: CGFloat = 15
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isSpinning = false

    var body: some View {
        Circle()
            .trim(from: 0.14, to: 0.88)
            .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(isSpinning ? 360 : 0))
            .animation(
                reduceMotion ? nil : .linear(duration: 0.85).repeatForever(autoreverses: false),
                value: isSpinning
            )
            .onAppear { isSpinning = !reduceMotion }
            .onDisappear { isSpinning = false }
            .accessibilityHidden(true)
    }
}

private struct VoiceDictationWaveform: View {
    @ObservedObject var meter: VoiceRecordingMeter
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private enum Metrics {
        static let barWidth: CGFloat = 2.5
        static let barSpacing: CGFloat = 3
        static let dotHeight: CGFloat = 2.5
        static let minimumActiveBarHeight: CGFloat = 4.5
        static let maximumBarHeight: CGFloat = 24
    }

    var body: some View {
        Canvas { context, size in
            guard size.width > 0, size.height > 0 else { return }
            let stride = Metrics.barWidth + Metrics.barSpacing
            let barCount = max(1, Int(floor((size.width + Metrics.barSpacing) / stride)))
            let totalWidth = CGFloat(barCount) * Metrics.barWidth + CGFloat(max(0, barCount - 1)) * Metrics.barSpacing
            let originX = max(0, size.width - totalWidth)
            let centerY = size.height / 2
            let samples = meter.samples

            for slot in 0..<barCount {
                let offsetFromRight = barCount - 1 - slot
                let sampleIndex = samples.count - 1 - offsetFromRight
                let level: CGFloat
                if reduceMotion {
                    let normalizedPosition = barCount > 1 ? abs(CGFloat(slot) / CGFloat(barCount - 1) * 2 - 1) : 0
                    let envelope = max(0.18, 1 - normalizedPosition * 0.72)
                    level = meter.currentLevel * envelope
                } else if sampleIndex >= 0 && sampleIndex < samples.count {
                    level = samples[sampleIndex]
                } else {
                    level = 0
                }

                let isActive = level > 0.01
                let height: CGFloat
                let opacity: Double
                if isActive {
                    let clamped = min(max(level, 0), 1)
                    height = min(
                        size.height,
                        Metrics.minimumActiveBarHeight + clamped * (Metrics.maximumBarHeight - Metrics.minimumActiveBarHeight)
                    )
                    opacity = 0.44 + Double(clamped) * 0.48
                } else {
                    height = Metrics.dotHeight
                    opacity = 0.24
                }

                let x = originX + CGFloat(slot) * stride
                let rect = CGRect(x: x, y: centerY - height / 2, width: Metrics.barWidth, height: height)
                let capsule = Path(roundedRect: rect, cornerRadius: Metrics.barWidth / 2)
                context.fill(capsule, with: .color(LobsterTheme.Colors.primaryText.opacity(opacity)))
            }
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .clear, location: 0),
                    .init(color: .black, location: 0.08),
                    .init(color: .black, location: 0.96),
                    .init(color: .clear, location: 1)
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
        )
        .accessibilityElement(children: .ignore)
        .accessibility(label: Text(L10n.text("voice.input.listening")))
    }
}

private struct VoiceDictationTimer: View {
    @ObservedObject var meter: VoiceRecordingMeter
    let warningThresholdSeconds: Int

    private var isApproachingLimit: Bool {
        meter.elapsedSeconds >= warningThresholdSeconds
    }

    private var formattedDuration: String {
        let minutes = meter.elapsedSeconds / 60
        let seconds = meter.elapsedSeconds % 60
        return String(format: "%d:%02d", minutes, seconds)
    }

    var body: some View {
        Text(verbatim: formattedDuration)
            .font(.system(size: 13.5, weight: .medium).monospacedDigit())
            .foregroundColor(isApproachingLimit
                ? LobsterTheme.Colors.notification
                : LobsterTheme.Colors.secondaryText)
            .lineLimit(1)
            .fixedSize()
    }
}

/// Defer optional launch prompts while a sheet, picker or editor owns the user's attention.
struct HomeInteractionActiveKey: PreferenceKey {
    static let defaultValue = false

    static func reduce(value: inout Bool, nextValue: () -> Bool) {
        value = value || nextValue()
    }
}

struct TaskComposer: View {
    struct DraftAction {
        let tag: AnyView
        let title: String
        let submit: (String) -> Bool
    }

    @Binding var draft: String
    let placeholder: String
    @ObservedObject var voiceInput: VoiceInputController
    @Binding var attachments: [HomeAttachment]
    let canSend: Bool
    // Dictating a draft does not require the remote computer to accept a send.
    let canStartVoiceInput: Bool
    let onEditingEnded: () -> Void
    let toggleAttachmentMenu: () -> Void
    let submitRemoteTask: (String, Bool, AnalyticsOperation) -> Bool
    let stopControl: TaskComposerStopControl?
    var draftAction: DraftAction?
    var scheduleTag: AnyView?
    private var composerTag: AnyView? { scheduleTag ?? draftAction?.tag }
    var authorizeSend: ((@escaping () -> Void) -> Void)?
    var analyticsPage: String = "new_task"
    var showsAttachmentButton = true
    var skillSelection: ComposerSkillSelection? = nil
    @ScaledMetric(relativeTo: .body) private var skillFontSize = LobsterTypography.secondaryBody.pointSize
    @State private var skillContainerWidth: CGFloat = 0
    @Environment(\.composerViewportHeight) private var composerViewportHeight
    var progressLabel: String? = nil
    var contextHeader: AnyView? = nil
    var inlineModelChip: AnyView? = nil
    var permissionControl: AnyView? = nil
    var openSkillsPicker: (() -> Void)? = nil
    var focusRequestToken: Int = 0
    var inputLockedPlaceholder: String? = nil
    var onLockedTap: (() -> Void)? = nil
    @State private var isApplyingVoiceResult = false
    @State private var showsVoiceDraftPreview = false
    @State private var restoresFocusAfterVoice = false
    @Environment(\.isEnabled) private var isContentEnabled
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var recordingStartedAt: Date?
    @State private var voiceBaseDraft = ""
    @State private var voiceResultDraft = ""
    @State private var isTextFocused = false
    @State private var composerLayout = ComposerFocusLayout()
    @State private var keyboardAnimationDuration: TimeInterval = 0
    @State private var isExpanded = false
    @State private var isExpandedFocused = false
    @State private var restoresFocusAfterExpansion = true
    @State private var editorHeight: CGFloat = 44
    @State private var visibleEditorViewportHeight: CGFloat?
    @State private var editorSelection = NSRange(location: 0, length: 0)
    @State private var editorInput = ComposerTextEditor.InputSession()

    private var isVoiceDictating: Bool {
        voiceInput.state == .recording || voiceInput.state == .finalizing
    }

    private var isPreparingVoiceInput: Bool {
        voiceInput.state == .requestingPermission
    }

    private var reservedComposerHeight: CGFloat {
        220 + (contextHeader == nil ? 0 : 38) + (composerTag == nil ? 0 : 44) + (attachments.isEmpty ? 0 : 80)
    }

    private var skillFont: UIFont { LobsterTypography.secondaryBody.uiFont(at: skillFontSize) }
    private var skillRowHeight: CGFloat { max(44, ceil(skillFont.lineHeight) + 14) }

    private enum SkillSpacing {
        static let between: CGFloat = 6
        static let inset: CGFloat = 10
        static let icon: CGFloat = 16
        static let remove: CGFloat = 14
        static let rowInset: CGFloat = 12
    }

    private var wrappedSkills: [[CloudCatalog.Skill]] {
        guard let selection = skillSelection else { return [] }
        let width = max(0, skillContainerWidth - 2 * SkillSpacing.rowInset)
        let font = skillFont
        let chrome = 2 * (SkillSpacing.inset + SkillSpacing.between) + SkillSpacing.icon + SkillSpacing.remove
        var rows: [[CloudCatalog.Skill]] = []
        var used: CGFloat = 0
        for skill in selection.chosen {
            let text = (skill.id as NSString).size(withAttributes: [.font: font])
            let itemWidth = ceil(text.width) + chrome
            if rows.isEmpty || used + SkillSpacing.between + itemWidth > width {
                rows.append([skill])
                used = itemWidth
            } else {
                rows[rows.count - 1].append(skill)
                used += SkillSpacing.between + itemWidth
            }
        }
        return rows
    }

    private func skillChip(_ skill: CloudCatalog.Skill, selection: ComposerSkillSelection) -> some View {
        Button {
            selection.selected.removeAll { $0 == skill }
        } label: {
            HStack(spacing: SkillSpacing.between) {
                LobsterIcon(.puzzle, size: SkillSpacing.icon).foregroundColor(LobsterTheme.Colors.catalogAccent)
                Text(verbatim: skill.id).font(Font(skillFont)).lineLimit(1)
                LobsterIcon(.close, size: SkillSpacing.remove).foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(.horizontal, SkillSpacing.inset).padding(.vertical, 7)
            .background(Capsule().fill(LobsterTheme.Colors.homeAuxiliarySurface))
            .frame(minHeight: skillRowHeight).contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .disabled(!selection.editable)
        .accessibilityLabel(Text(L10n.text("cloud.files.remove", skill.id)))
        .accessibilityIdentifier("composer.skill." + skill.id)
    }

    private var skillStripHeightLimit: CGFloat {
        // Leave the text editor, attachment previews and toolbar outside this viewport.
        let remaining = composerViewportHeight - reservedComposerHeight - inlineEditorHeight
        return max(skillRowHeight, min(composerViewportHeight / 3, remaining))
    }

    private func skillRows(_ rows: [[CloudCatalog.Skill]], selection: ComposerSkillSelection) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(rows, id: \.self) { row in
                HStack(spacing: SkillSpacing.between) {
                    ForEach(row, id: \.self) { skill in
                        skillChip(skill, selection: selection).id(skill)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, SkillSpacing.rowInset)
    }

    @ViewBuilder private var skillStrip: some View {
        if let selection = skillSelection, !selection.chosen.isEmpty {
            let rows = wrappedSkills
            let naturalHeight = CGFloat(rows.count) * skillRowHeight
            let overflows = naturalHeight > skillStripHeightLimit
            ScrollViewReader { proxy in
                Group {
                    if overflows {
                        ScrollView { skillRows(rows, selection: selection) }
                            .frame(height: skillStripHeightLimit)
                    } else {
                        skillRows(rows, selection: selection)
                    }
                }
                .onChange(of: selection.selected) { [previous = selection.selected] current in
                    if overflows, let added = current.last, !previous.contains(added) {
                        proxy.scrollTo(added)
                    }
                }
            }
        }
    }

    private var isBodyInputLocked: Bool {
        inputLockedPlaceholder != nil && draft.isEmpty && attachments.isEmpty && stopControl == nil
    }

    private var displayedPlaceholder: String {
        isBodyInputLocked ? (inputLockedPlaceholder ?? placeholder) : placeholder
    }

    private var composerBody: some View {
        VStack(spacing: 0) {
            if let composerTag {
                composerTag
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            skillStrip
            if !attachments.isEmpty {
                AttachmentPreviewStrip(attachments: attachments, remove: removeAttachment)
                    .padding(.top, 8)
            }
            textComposer
        }
        .padding(.vertical, 4)
    }

    var body: some View {
        VStack(spacing: 0) {
            if let contextHeader {
                contextHeader
            }
            composerBody
                .modifier(ComposerNestedCardSurface(
                    radius: HomeVisualMetrics.composerRadius,
                    isActive: contextHeader != nil
                ))
        }
        .background {
            if skillSelection != nil {
                GeometryReader { proxy in
                    Color.clear
                        .onAppear { skillContainerWidth = proxy.size.width }
                        .onChange(of: proxy.size.width) { skillContainerWidth = $0 }
                }
            }
        }
        .modifier(ComposerSurface(
            isFocused: isTextFocused || isVoiceDictating,
            radius: HomeVisualMetrics.composerRadius,
            fill: contextHeader == nil
                ? LobsterTheme.Colors.elevatedSurface
                : LobsterTheme.Colors.composerContextSurface
        ))
        .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
        .frame(maxWidth: .infinity)
        .onReceive(Just(draft)) { currentDraft in
            if !self.isApplyingVoiceResult, self.voiceInput.state != .idle,
               currentDraft != self.voiceResultDraft {
                self.cancelVoiceDictation(reason: "draft_changed")
            }
            if currentDraft.isEmpty { editorInput.dictatedDraft = nil }
            if currentDraft.isEmpty && self.showsVoiceDraftPreview {
                self.showsVoiceDraftPreview = false
            }
        }
        .onReceive(Just(canStartVoiceInput)) { available in
            guard !available else { return }
            self.cancelVoiceDictation(reason: "voice_input_unavailable")
        }
        .onReceive(Just(stopControl != nil)) { isStoppingAvailable in
            guard isStoppingAvailable else { return }
            self.cancelVoiceDictation(reason: "stop_control_shown")
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            // System microphone permission prompts briefly fire willResignActive;
            // only stop an active recording, not a pending permission prompt.
            guard self.voiceInput.state == .recording else { return }
            self.cancelVoiceDictation(reason: "app_inactive")
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            guard self.voiceInput.state == .requestingPermission || self.voiceInput.state == .recording else { return }
            self.cancelVoiceDictation(reason: "app_backgrounded")
        }
        .onReceive(voiceInput.$state) { state in
            guard state == .idle, self.recordingStartedAt != nil else { return }
            self.recordingStartedAt = nil
            self.restoresFocusAfterVoice = false
            os_log("Composer voice recording ended by transcription service", log: AppLog.renderer, type: .debug)
        }
        .onReceive(voiceInput.$didReachRecordingLimit) { didReachLimit in
            guard didReachLimit, self.voiceInput.state == .recording else { return }
            self.finishVoiceDictation(reachedLimit: true)
        }
        .sheet(isPresented: $isExpanded, onDismiss: {
            isTextFocused = restoresFocusAfterExpansion && isContentEnabled
            os_log("Composer expanded editor dismissed; restore_focus=%{public}@",
                   log: AppLog.renderer, type: .debug, (restoresFocusAfterExpansion && isContentEnabled) ? "true" : "false")
        }) {
            expandedEditor
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            updateEditorViewport(from: $0)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
            keyboardAnimationDuration = ComposerKeyboardAnimation.duration(from: notification)
            withAnimation(ComposerKeyboardAnimation.animation(duration: keyboardAnimationDuration)) {
                composerLayout.keyboardChanged(isDocked: false)
                visibleEditorViewportHeight = nil
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in
            keyboardAnimationDuration = 0
        }
        .onChange(of: isTextFocused) { focused in
            if focused {
                // Preserve the existing touch-release gate for long-press selection.
                composerLayout.focusChanged(true)
            } else {
                showsVoiceDraftPreview = false
                withAnimation(ComposerKeyboardAnimation.animation(duration: keyboardAnimationDuration)) {
                    composerLayout.focusChanged(false)
                }
            }
        }
        .onChange(of: focusRequestToken) { _ in
            guard isContentEnabled, !isBodyInputLocked, stopControl == nil else { return }
            cancelVoiceDictation(reason: "focus_requested")
            ComposerInputModeStore.shared.select(.text)
            editorSelection = NSRange(location: (draft as NSString).length, length: 0)
            withAnimation(ComposerKeyboardAnimation.animation(duration: 0.22)) {
                composerLayout.focusChanged(true)
            }
            isTextFocused = true
        }
        .onChange(of: isContentEnabled) { enabled in
            guard !enabled else { return }
            isTextFocused = false
            isExpandedFocused = false
            cancelVoiceDictation(reason: "composer_disabled")
        }
        .onChange(of: isBodyInputLocked) { locked in
            guard locked else { return }
            isTextFocused = false
            isExpandedFocused = false
            cancelVoiceDictation(reason: "composer_locked")
        }
        .background(
            ComposerDetachObserver {
                cancelVoiceDictation(reason: "composer_detached")
            }
        )
        .onDisappear {
            cancelVoiceDictation(reason: "composer_disappeared")
        }
        .preference(key: HomeInteractionActiveKey.self, value:
            isTextFocused || isExpanded || isVoiceDictating || isPreparingVoiceInput || voiceInput.userMessage != nil)
        .lobsterAlert(isPresented: voiceErrorPresented) {
            LobsterAlert(
                title: Text(L10n.source("语音输入不可用")),
                message: Text(self.voiceInput.userMessage ?? L10n.source("请稍后重试。")),
                dismissButton: .default(Text(L10n.source("知道了"))) {
                    self.voiceInput.clearMessage()
                }
            )
        }
    }

    private var canSubmit: Bool {
        hasTextDraft || !attachments.isEmpty
    }

    private var hasTextDraft: Bool {
        !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var minimumEditorHeight: CGFloat {
        // Match 44pt at standard sizes while expanding for large Dynamic Type so
        // the unfocused single-line placeholder or draft is never clipped.
        _ = sizeCategory
        return max(44, ceil(ComposerTextStyle.font.lineHeight) + 24)
    }

    private var maximumEditorHeight: CGFloat {
        // Leave room for the page header, selectors, toolbar and generation notice
        // on smaller phones; the attachment strip consumes additional space.
        var available = (visibleEditorViewportHeight ?? .greatestFiniteMagnitude) - reservedComposerHeight
        if skillSelection?.chosen.isEmpty == false {
            available = min(available, composerViewportHeight - reservedComposerHeight - skillRowHeight)
        }
        return max(minimumEditorHeight, min(ComposerTextStyle.maximumHeight, available))
    }

    private var showsExpandedEditor: Bool {
        composerLayout.isExpanded || ((composerTag != nil || showsVoiceDraftPreview) && !draft.isEmpty)
    }

    private var inlineEditorHeight: CGFloat {
        if isVoiceDictating && !draft.isEmpty {
            return min(editorHeight, min(maximumEditorHeight, 96))
        }
        return showsExpandedEditor ? min(editorHeight, maximumEditorHeight) : minimumEditorHeight
    }

    private var showsExpandButton: Bool {
        (composerLayout.isExpanded || composerTag != nil) && editorHeight >= maximumEditorHeight
    }

    private func updateEditorViewport(from notification: Notification) {
        guard let frame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect,
              let window = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .flatMap({ $0.windows }).first(where: { $0.isKeyWindow }) else { return }
        let localFrame = window.convert(frame, from: nil)
        let intersection = window.bounds.intersection(localFrame)
        let isDocked = ComposerKeyboardVisibility.obscuresBottom(keyboardFrame: localFrame, windowBounds: window.bounds)
        let overlap = isDocked ? intersection.height : 0
        let height = max(0, window.bounds.height - window.safeAreaInsets.top
                         - (isDocked ? 0 : window.safeAreaInsets.bottom) - overlap)
        keyboardAnimationDuration = ComposerKeyboardAnimation.duration(from: notification)
        withAnimation(ComposerKeyboardAnimation.animation(duration: keyboardAnimationDuration)) {
            composerLayout.keyboardChanged(isDocked: isDocked)
            visibleEditorViewportHeight = height
        }
        os_log("Composer viewport changed; visible_height=%{public}.0f editor_limit=%{public}.0f",
               log: AppLog.renderer, type: .debug, Double(height), Double(maximumEditorHeight))
    }

    private var manualDraftBinding: Binding<String> {
        Binding(get: { self.draft }, set: {
            ComposerInputModeStore.shared.select(.text)
            if let previous = editorInput.dictatedDraft {
                editorInput.dictatedDraft = !self.draft.isEmpty && previous == self.draft && !$0.isEmpty ? $0 : nil
            }
            self.draft = $0
        })
    }

    private var textComposer: some View {
        // Keep the editor at the same structural position across focus changes.
        // UIKit defers publishing touch-driven focus until the gesture ends.
        VStack(spacing: 0) {
            if !isVoiceDictating || !draft.isEmpty {
                HStack(alignment: .top, spacing: LobsterTheme.Spacing.small) {
                    ComposerTextEditor(
                        text: manualDraftBinding,
                        isFocused: $isTextFocused,
                        measuredHeight: $editorHeight,
                        selection: $editorSelection,
                        minimumHeight: minimumEditorHeight,
                        maximumHeight: maximumEditorHeight,
                        reservesResizeButton: showsExpandButton && !isVoiceDictating,
                        allowsFocus: isContentEnabled && !isBodyInputLocked && !isExpanded && !isVoiceDictating && !isPreparingVoiceInput,
                        allowsUnfocusedScroll: (composerTag != nil || showsVoiceDraftPreview) && !draft.isEmpty && !isVoiceDictating,
                        onEditingEnded: onEditingEnded,
                        onSubmit: submit,
                        inputSession: editorInput
                    )
                    .frame(height: inlineEditorHeight)
                    .opacity(isVoiceDictating ? 0.72 : 1)
                    .accessibility(label: Text(displayedPlaceholder))
                    .overlay(alignment: .topLeading) {
                        if draft.isEmpty {
                            Text(displayedPlaceholder)
                                .lobsterFont(size: ComposerTextStyle.fontSize, weight: .regular)
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                                .padding(.top, 12)
                                .allowsHitTesting(false)
                        }
                    }
                    .overlay {
                        if isBodyInputLocked {
                            Color.clear
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    onLockedTap?()
                                }
                                .accessibilityIdentifier("composer.lockedOverlay")
                        }
                    }
                    .clipped()
                    .overlay(alignment: .topTrailing) {
                        if showsExpandButton && !isVoiceDictating {
                            resizeButton(expanded: false) {
                                onEditingEnded()
                                restoresFocusAfterExpansion = true
                                isExpandedFocused = true
                                isExpanded = true
                                os_log("Composer expanded editor requested", log: AppLog.renderer, type: .debug)
                            }
                            .offset(x: 6, y: -2)
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 4)
                .transition(.identity)
            }

            if isVoiceDictating {
                voiceDictationBar
                    .transition(.opacity)
            } else {
                composerToolbarRow
                    .transition(.identity)
            }
        }
        .padding(.bottom, 4)
    }

    private var composerToolbarRow: some View {
        // Unified floating toolbar: attachments, inline model & skills chips, voice, morphing send/stop.
        HStack(spacing: 4) {
            if draftAction != nil {
                voiceInputButton
            } else if showsAttachmentButton {
                attachmentButton
            }
            if let inlineModelChip {
                inlineModelChip
                    .layoutPriority(1)
            }
            if let openSkillsPicker, let selection = skillSelection {
                composerSkillsChip(selection: selection, action: openSkillsPicker)
                    .layoutPriority(2)
            }
            Spacer(minLength: 4)
            if let draftAction {
                draftButton(draftAction.title)
            } else {
                composerTrailingControls
                    .layoutPriority(permissionControl == nil ? 0 : 3)
            }
        }
        .padding(.leading, 6)
        .padding(.trailing, 8)
        .padding(.top, 2)
    }

    private func draftButton(_ title: String) -> some View {
        let ready = canSubmit && canSend
        return Button(action: submit) {
            HStack(spacing: 5) {
                Text(title).lobsterFont(size: 14, weight: .semibold)
                LobsterIcon(.arrowUp, size: 16).accessibilityHidden(true)
            }
            .foregroundColor(ready ? LobsterTheme.Colors.composerSendForeground : LobsterTheme.Colors.secondaryText)
            .padding(.horizontal, 14)
            .padding(.vertical, 7)
            .frame(minHeight: 34)
            .background(Capsule().fill(ready ? LobsterTheme.Colors.composerSendBackground : LobsterTheme.Colors.composerSendDisabledBackground))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(!ready)
    }

    private var composerTrailingControls: some View {
        HStack(spacing: 4) {
            permissionControl
            if stopControl == nil { voiceInputButton }
            primaryActionButton
        }
    }

    private var expandedEditor: some View {
        VStack(spacing: 0) {
            HStack {
                if let scheduleTag { scheduleTag }
                else { Spacer() }
                resizeButton(expanded: true) { isExpanded = false }
                    .offset(x: 8, y: -8)
            }
            ComposerTextEditor(
                text: manualDraftBinding,
                isFocused: $isExpandedFocused,
                measuredHeight: .constant(44),
                selection: $editorSelection,
                maximumHeight: .greatestFiniteMagnitude,
                reservesResizeButton: false,
                allowsFocus: isContentEnabled,
                onEditingEnded: onEditingEnded,
                onSubmit: submit,
                inputSession: editorInput
            )
            .accessibility(label: Text(placeholder))
            .overlay(alignment: .topLeading) {
                if draft.isEmpty {
                    Text(placeholder)
                        .lobsterFont(size: ComposerTextStyle.fontSize, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .padding(.top, 12)
                        .allowsHitTesting(false)
                }
            }
        }
        .padding(16)
        .lobsterDuoLayoutScope()
        .lobsterPresentationSurface()
    }

    private func resizeButton(expanded: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            LobsterIcon(expanded ? .composerCollapse : .composerExpand, size: 18)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(width: 32, height: 32)
                .background(LobsterTheme.Colors.surface)
                .clipShape(Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(PlainButtonStyle())
        .accessibility(label: Text(L10n.text(expanded ? "composer.collapse" : "composer.expand")))
    }

    private func composerSkillsChip(selection: ComposerSkillSelection, action: @escaping () -> Void) -> some View {
        let count = selection.chosen.count
        return Button(action: action) {
            HStack(spacing: 4) {
                LobsterIcon(.puzzle, size: 15)
                    .foregroundColor(count > 0 ? LobsterTheme.Colors.accent : LobsterTheme.Colors.supportingIcon)
                Text(count > 0 ? "\(L10n.text("cloud.skills.title")) · \(count)" : L10n.text("cloud.skills.title"))
                    .lobsterFont(size: 13.5, weight: .medium)
                    .foregroundColor(count > 0 ? LobsterTheme.Colors.accent : LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
            }
            .padding(.horizontal, count > 0 ? 10 : 6)
            .frame(height: 30)
            .background(Capsule().fill(count > 0 ? LobsterTheme.Colors.accent.opacity(0.10) : Color.clear))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(!selection.editable)
        .accessibilityIdentifier("composer.skillsChip")
    }

    private var voiceInputButton: some View {
        Button(action: startVoiceDictation) {
            Group {
                if isPreparingVoiceInput {
                    VoiceDictationSpinner(color: LobsterTheme.Colors.primaryText, size: 16)
                } else {
                    LobsterIcon(.microphone, size: 20)
                        .offset(x: permissionControl == nil ? 0 : -3)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                }
            }
            .frame(width: 40, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(isBodyInputLocked || !canStartVoiceInput || isPreparingVoiceInput)
        .opacity((!isBodyInputLocked && canStartVoiceInput) ? 1 : 0.38)
        .accessibility(label: Text(L10n.text("voice.input.start")))
        .accessibilityIdentifier("composer.voiceButton")
    }

    @ViewBuilder private var primaryActionButton: some View {
        if let progressLabel {
            ProgressView()
                .frame(width: 40, height: 44)
                .accessibilityLabel(Text(progressLabel))
        } else if let stopControl = stopControl {
            Button(action: {
                guard stopControl.isEnabled, !stopControl.isStopping else { return }
                LobsterHaptics.play(.primaryAction)
                Keyboard.dismiss(source: .taskStopped)
                stopControl.action()
            }) {
                ZStack {
                    Circle()
                        .fill(stopControl.isEnabled || stopControl.isStopping
                            ? LobsterTheme.Colors.composerSendBackground
                            : LobsterTheme.Colors.composerSendDisabledBackground)
                        .frame(width: 32, height: 32)
                    RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                        .fill(LobsterTheme.Colors.composerSendForeground)
                        .frame(width: 10, height: 10)
                }
                .opacity(stopControl.isStopping ? 0.62 : 1)
                .frame(width: 40, height: 44)
                .contentShape(Circle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .disabled(!stopControl.isEnabled || stopControl.isStopping)
            .accessibility(label: Text(stopControl.isStopping
                ? L10n.source("正在停止当前任务")
                : L10n.source("停止当前任务")))
        } else {
            let ready = canSubmit && canSend
            Button(action: submit) {
                LobsterIcon(.sendArrow, size: 16)
                    .foregroundColor(ready
                        ? LobsterTheme.Colors.composerSendForeground
                        : LobsterTheme.Colors.composerSendDisabledForeground)
                    .frame(width: 32, height: 32)
                    .background(ready
                        ? LobsterTheme.Colors.composerSendBackground
                        : LobsterTheme.Colors.composerSendDisabledBackground)
                    .clipShape(Circle())
                    .animation(LobsterTheme.Motion.snappy, value: ready)
                    .frame(width: 40, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .disabled(!ready)
            .accessibility(label: Text(L10n.source("发送")))
        }
    }

    private var voiceDictationBar: some View {
        let isFinalizing = voiceInput.state == .finalizing
        return HStack(spacing: 8) {
            Button(action: cancelVoiceDictationByUser) {
                Image(systemName: "xmark")
                    .font(.system(size: 13.5, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .frame(width: 32, height: 32)
                    .background(LobsterTheme.Colors.modalButtonSurface)
                    .clipShape(Circle())
                    .frame(width: 40, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibility(label: Text(L10n.text("voice.input.cancel")))
            .accessibilityIdentifier("composer.voiceCancelButton")

            Group {
                if isFinalizing {
                    Text(L10n.source("正在识别…"))
                        .lobsterFont(size: 14.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .frame(maxWidth: .infinity, minHeight: 44)
                } else {
                    HStack(spacing: 10) {
                        VoiceDictationWaveform(meter: voiceInput.meter)
                            .frame(maxWidth: .infinity)
                            .frame(height: 28)
                        VoiceDictationTimer(
                            meter: voiceInput.meter,
                            warningThresholdSeconds: max(0, Int(VoiceInputController.maximumRecordingDuration) - 10)
                        )
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                }
            }

            Button(action: finishVoiceDictation) {
                ZStack {
                    Circle()
                        .fill(LobsterTheme.Colors.composerSendBackground)
                        .frame(width: 32, height: 32)
                    if isFinalizing {
                        VoiceDictationSpinner(color: LobsterTheme.Colors.composerSendForeground, size: 15)
                    } else {
                        Image(systemName: "checkmark")
                            .font(.system(size: 13.5, weight: .bold))
                            .foregroundColor(LobsterTheme.Colors.composerSendForeground)
                    }
                }
                .frame(width: 40, height: 44)
                .contentShape(Circle())
            }
            .buttonStyle(LobsterScalePressStyle())
            .disabled(isFinalizing)
            .accessibility(label: Text(isFinalizing
                ? L10n.source("正在识别…")
                : L10n.text("voice.input.finish")))
            .accessibilityIdentifier("composer.voiceFinishButton")
        }
        .padding(.horizontal, 8)
        .padding(.top, draft.isEmpty ? 4 : 2)
        .frame(minHeight: draft.isEmpty ? 52 : 44)
    }

    private var attachmentButton: some View {
        Button(action: toggleAttachmentMenu) {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .regular))
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .disabled(isBodyInputLocked)
        .opacity(isBodyInputLocked ? 0.35 : 1)
        .accessibility(label: Text(L10n.source("添加附件")))
    }

    private var voiceErrorPresented: Binding<Bool> {
        Binding(
            get: { self.voiceInput.userMessage != nil },
            set: { isPresented in
                if !isPresented {
                    self.voiceInput.clearMessage()
                }
            }
        )
    }

    private func startVoiceDictation() {
        guard isContentEnabled, canStartVoiceInput, stopControl == nil,
              voiceInput.state == .idle else { return }
        if let committedText = editorInput.commitComposition() {
            draft = committedText
        }
        let wasFocused = isTextFocused
        restoresFocusAfterVoice = wasFocused
        isTextFocused = false
        Keyboard.dismiss(source: .voiceModeSelected)
        voiceBaseDraft = draft
        voiceResultDraft = draft
        os_log("Composer voice dictation requested", log: AppLog.renderer, type: .debug)
        voiceInput.requestAndStartRecording(canStillStart: {
            self.isContentEnabled && self.canStartVoiceInput && self.stopControl == nil
                && UIApplication.shared.applicationState != .background
        }) { started in
            if started {
                self.recordingStartedAt = Date()
                LobsterHaptics.play(.recordingStarted)
                os_log("Composer voice dictation started", log: AppLog.renderer, type: .info)
            } else {
                self.restoresFocusAfterVoice = false
            }
        }
    }

    private func finishVoiceDictation() {
        finishVoiceDictation(reachedLimit: false)
    }

    private func finishVoiceDictation(reachedLimit: Bool) {
        guard voiceInput.state == .recording else { return }
        voiceInput.recordRelease(reachedLimit ? "time_limit" : "manual")
        let duration = recordingStartedAt.map { Date().timeIntervalSince($0) } ?? 0
        recordingStartedAt = nil
        LobsterHaptics.play(.primaryAction)
        os_log(
            "Composer voice dictation finishing; duration_ms=%{public}ld",
            log: AppLog.renderer,
            type: .info,
            Int(duration * 1_000)
        )
        voiceInput.finish { result in
            switch result {
            case .success(let text):
                // A new draft can arrive before SwiftUI delivers onReceive.
                // Never overwrite it using an earlier recording result.
                guard self.draft == self.voiceResultDraft else {
                    os_log("Composer voice result ignored; reason=draft_changed", log: AppLog.renderer, type: .debug)
                    return
                }
                self.applyVoiceResult(text)
            case .failure(let error):
                self.restoresFocusAfterVoice = false
                if error == .noSpeechDetected {
                    self.voiceInput.clearMessage()
                    Toast(text: error.localizedDescription, duration: 2).show()
                    os_log("Composer voice no-speech feedback shown", log: AppLog.renderer, type: .info)
                    return
                }
                os_log(
                    "Composer voice result unavailable; error=%{public}@",
                    log: AppLog.renderer,
                    type: .error,
                    String(describing: error)
                )
            }
        }
    }

    private func cancelVoiceDictationByUser() {
        guard voiceInput.state != .idle else { return }
        if voiceInput.state == .recording {
            voiceInput.recordRelease("cancel")
        }
        LobsterHaptics.play(.selectionChanged)
        cancelVoiceDictation(reason: "user_cancelled")
    }

    private func cancelVoiceDictation(reason: String) {
        guard voiceInput.state != .idle else { return }
        recordingStartedAt = nil
        restoresFocusAfterVoice = false
        voiceInput.cancel()
        os_log("Composer voice dictation cancelled; reason=%{public}@", log: AppLog.renderer, type: .info, reason)
    }

    private func applyVoiceResult(_ text: String) {
        isApplyingVoiceResult = true
        let merged = mergedVoiceDraft(with: text)
        draft = merged
        if !text.isEmpty { editorInput.dictatedDraft = merged }
        editorSelection = NSRange(location: (merged as NSString).length, length: 0)
        showsVoiceDraftPreview = !merged.isEmpty
        let shouldRestoreFocus = restoresFocusAfterVoice && isContentEnabled
        restoresFocusAfterVoice = false
        if shouldRestoreFocus {
            isTextFocused = true
        }
        onEditingEnded()
        os_log(
            "Composer voice result applied; character_count=%{public}ld",
            log: AppLog.renderer,
            type: .info,
            text.count
        )
        LobsterHaptics.play(.success)
        DispatchQueue.main.async {
            self.isApplyingVoiceResult = false
        }
    }

    private func mergedVoiceDraft(with transcript: String) -> String {
        let base = voiceBaseDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        if base.isEmpty { return spoken }
        if spoken.isEmpty { return base }
        return "\(base) \(spoken)"
    }

    private func submit() {
        guard canSend else {
            if stopControl != nil {
                Keyboard.dismiss(source: .conversationReturn)
            }
            return
        }
        if let authorizeSend { authorizeSend(submitAuthorized) }
        else { submitAuthorized() }
    }

    private func submitAuthorized() {
        guard canSend else { return }
        let attachmentCount = attachments.count
        os_log(
            "Home composer submission requested; has_content=%{public}@ attachment_count=%{public}ld",
            log: AppLog.renderer,
            type: .debug,
            canSubmit ? "true" : "false",
            attachmentCount
        )
        // Finish the IME transaction before the submission callback can clear
        // the draft. Otherwise resigning below can publish the old marked text
        // back into the now-empty binding.
        if let committedText = editorInput.commitComposition() {
            draft = committedText
        }
        // A parent may synchronously clear the draft, even when marked text
        // never rendered in SwiftUI. Accept that next model value as authoritative.
        (editorInput.focusedEditor?.delegate as? ComposerTextEditor.Coordinator)?.prepareForSubmission()
        let accepted: Bool
        if let draftAction {
            accepted = draftAction.submit(draft)
        } else {
            let attempt = AppAnalytics.begin(.inputSubmit, [.page: analyticsPage,
                .conversationState: ["conversation", "cloud_followup"].contains(analyticsPage) ? "continue" : "new",
                .inputMode: editorInput.dictatedDraft == draft ? "voice" : "text", .attachmentCount: String(attachmentCount)])
            accepted = submitRemoteTask(draft, !attachments.isEmpty, attempt)
            attempt.record(stage: "dispatch", outcome: accepted ? "started" : "blocked")
        }
        os_log("Composer submission handled; accepted=%{public}@",
               log: AppLog.renderer, type: .debug, accepted ? "true" : "false")
        if accepted {
            LobsterHaptics.play(.primaryAction)
            showsVoiceDraftPreview = false
            restoresFocusAfterExpansion = false
            isExpandedFocused = false
            isTextFocused = false
            isExpanded = false
            Keyboard.dismiss(source: .composerSubmitted)
        }
    }

    private func removeAttachment(_ attachment: HomeAttachment) {
        let existed = attachments.contains { $0.id == attachment.id }
        attachments.removeAll { $0.id == attachment.id }
        if existed { AppAnalytics.record(.file, [.operation: "remove", .page: analyticsPage, .attachmentCount: "1"]) }
        os_log(
            "Home attachment removed; remaining_count=%{public}ld",
            log: AppLog.renderer,
            type: .debug,
            attachments.count
        )
    }
}

struct ComposerSkillSelection {
    let options: [CloudCatalog.Skill]
    @Binding var selected: [CloudCatalog.Skill]
    let editable: Bool

    var chosen: [CloudCatalog.Skill] {
        let available = Set(options)
        return selected.filter(available.contains)
    }
}

struct AttachmentMenu: View {
    var schedule: (() -> Void)?
    let selection: (HomeAttachmentPicker) -> Void
    let dismiss: () -> Void

    var skillSelection: ComposerSkillSelection? = nil
    var showsFiles = true
    var initialShowsSkills = false
    var availableWidth: CGFloat = 340
    @State private var showsSkills = false
    @ScaledMetric(relativeTo: .body) private var skillHeight: CGFloat = 46
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        selection: @escaping (HomeAttachmentPicker) -> Void,
        dismiss: @escaping () -> Void,
        skillSelection: ComposerSkillSelection? = nil,
        showsFiles: Bool = true,
        initialShowsSkills: Bool = false,
        availableWidth: CGFloat = 340,
        schedule: (() -> Void)? = nil
    ) {
        self.schedule = schedule
        self.selection = selection
        self.dismiss = dismiss
        self.skillSelection = skillSelection
        self.showsFiles = showsFiles
        self.initialShowsSkills = initialShowsSkills
        self.availableWidth = availableWidth
        _showsSkills = State(initialValue: (initialShowsSkills || !showsFiles) && skillSelection != nil)
    }

    private var iconBadgeFill: Color {
        colorScheme == .dark ? Color.white.opacity(0.10) : Color.black.opacity(0.055)
    }

    var body: some View {
        let inSkillList = showsSkills && skillSelection != nil
        let targetWidth: CGFloat = inSkillList
            ? 292
            : (sizeCategory.isAccessibilityCategory ? 300 : 252)
        let menuWidth = min(targetWidth, max(220, availableWidth))
        let shape = RoundedRectangle(cornerRadius: 28, style: .continuous)

        VStack(alignment: .leading, spacing: 0) {
            if inSkillList, let selection = skillSelection {
                skillHeader
                Rectangle()
                    .fill(LobsterTheme.Colors.separator)
                    .frame(height: 0.5)
                    .padding(.horizontal, 14)
                    .accessibilityHidden(true)
                skillList(selection)
                    .padding(.top, 6)
                    .padding(.bottom, 10)
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    if showsFiles {
                        attachmentRow(
                            title: L10n.text("profile.permission.camera"),
                            symbol: "camera",
                            picker: .camera
                        )
                        attachmentRow(
                            title: L10n.text("attachment.album"),
                            symbol: "photo",
                            picker: .photo
                        )
                        attachmentRow(
                            title: L10n.source("文件"),
                            symbol: "paperclip",
                            picker: .file
                        )
                    }
                    if let schedule {
                        Button(action: schedule) {
                            HStack(spacing: 12) {
                                LobsterIcon(.activitySchedule, size: 18)
                                Text(L10n.text("cloud.schedule.title")).lobsterFont(size: 16)
                                Spacer()
                            }.padding(.horizontal, 14).frame(minHeight: 48).contentShape(Rectangle())
                        }.buttonStyle(AttachmentMenuButtonStyle()).accessibilityIdentifier("composer.schedule")
                    }
                    if let selection = skillSelection {
                        skillEntryRow(selection)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 12)
            }
        }
        .frame(width: menuWidth, alignment: .leading)
        .modifier(AttachmentPopoverGlassSurface(shape: shape))
        .animation(reduceMotion ? nil : LobsterTheme.Motion.snappy, value: inSkillList)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { dismiss() }
    }

    private var showsSkillBackButton: Bool {
        !initialShowsSkills && showsFiles
    }

    private var skillHeader: some View {
        HStack(spacing: 6) {
            if showsSkillBackButton {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) { showsSkills = false }
                } label: {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .frame(width: 32, height: 32)
                        .contentShape(Circle())
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityLabel(Text(L10n.text("common.back")))
            }

            Text(L10n.text("cloud.skills.title"))
                .lobsterFont(size: 15.5, weight: .semibold)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
                .padding(.leading, showsSkillBackButton ? 0 : 6)

            Spacer(minLength: 8)

            Button(action: dismiss) {
                Text(L10n.source("完成"))
                    .lobsterFont(size: 14, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .padding(.horizontal, 10)
                    .frame(minHeight: 32)
                    .contentShape(Capsule())
            }
            .buttonStyle(LobsterScalePressStyle())
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func skillEntryRow(_ selection: ComposerSkillSelection) -> some View {
        let count = selection.chosen.count
        return Button {
            LobsterHaptics.play(.selectionChanged)
            withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) { showsSkills = true }
        } label: {
            HStack(spacing: 14) {
                ZStack {
                    Circle()
                        .fill(count > 0 ? LobsterTheme.Colors.accent.opacity(0.12) : iconBadgeFill)
                        .frame(width: 38, height: 38)
                    Image(systemName: "puzzlepiece.extension")
                        .font(.system(size: 17, weight: .regular))
                        .foregroundColor(count > 0 ? LobsterTheme.Colors.accent : LobsterTheme.Colors.primaryText)
                }
                .accessibilityHidden(true)

                Text(L10n.text("cloud.skills.title"))
                    .lobsterFont(size: 16, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
                    .truncationMode(.tail)

                Spacer(minLength: 4)

                if count > 0 {
                    Text("\(count)")
                        .lobsterFont(.badge)
                        .foregroundColor(LobsterTheme.Colors.accent)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(LobsterTheme.Colors.accent.opacity(0.12)))
                }

                Image(systemName: "chevron.right")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(AttachmentMenuButtonStyle())
        .disabled(!selection.editable)
        .opacity(selection.editable ? 1 : 0.45)
        .accessibilityIdentifier("composer.addSkill")
    }

    private func skillList(_ selection: ComposerSkillSelection) -> some View {
        let rowSpacing: CGFloat = 4
        let items = selection.options
        let visibleRows = min(5.5, CGFloat(items.count))
        return ScrollView {
            VStack(spacing: rowSpacing) {
                ForEach(items, id: \.self) { skill in
                    let added = selection.selected.contains(skill)
                    Button {
                        guard selection.editable else { return }
                        LobsterHaptics.play(.selectionChanged)
                        withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                            if let idx = selection.selected.firstIndex(of: skill) {
                                selection.selected.remove(at: idx)
                            } else {
                                selection.selected.append(skill)
                            }
                        }
                    } label: {
                        skillRow(skill, added: added)
                    }
                    .buttonStyle(SkillOptionButtonStyle(selected: added))
                    .disabled(!selection.editable)
                    .accessibilityAddTraits(added ? .isSelected : [])
                    .accessibilityIdentifier("composer.skillOption." + skill.id)
                }
            }
            .padding(.horizontal, 10)
        }
        .frame(maxHeight: visibleRows * skillHeight + max(0, visibleRows - 1) * rowSpacing)
    }

    private func skillRow(_ skill: CloudCatalog.Skill, added: Bool) -> some View {
        HStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(added ? LobsterTheme.Colors.accent.opacity(0.14) : iconBadgeFill)
                    .frame(width: 32, height: 32)
                Image(systemName: "puzzlepiece.extension")
                    .font(.system(size: 14.5, weight: .regular))
                    .foregroundColor(added ? LobsterTheme.Colors.accent : LobsterTheme.Colors.primaryText)
            }
            .accessibilityHidden(true)

            Text(verbatim: skill.id)
                .lobsterFont(size: 15, weight: added ? .medium : .regular)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .lineLimit(2)
                .multilineTextAlignment(.leading)

            Spacer(minLength: 6)

            ZStack {
                Circle()
                    .fill(added ? LobsterTheme.Colors.accent : Color.clear)
                    .frame(width: 20, height: 20)
                Circle()
                    .strokeBorder(added ? LobsterTheme.Colors.accent : LobsterTheme.Colors.tertiaryText.opacity(0.55), lineWidth: 1.5)
                    .frame(width: 20, height: 20)
                if added {
                    Image(systemName: "checkmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundColor(.white)
                }
            }
            .accessibilityHidden(true)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, minHeight: skillHeight, alignment: .leading)
        .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func attachmentRow(
        title: String,
        symbol: String,
        picker: HomeAttachmentPicker
    ) -> some View {
        Button {
            LobsterHaptics.play(.selectionChanged)
            self.selection(picker)
        } label: {
            HStack(spacing: 14) {
                ZStack {
                    Circle()
                        .fill(iconBadgeFill)
                        .frame(width: 38, height: 38)
                    Image(systemName: symbol)
                        .font(.system(size: 17, weight: .regular))
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                }
                .accessibilityHidden(true)

                Text(title)
                    .lobsterFont(size: 16, weight: .regular)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? 2 : 1)
                    .truncationMode(.tail)

                Spacer(minLength: 4)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(AttachmentMenuButtonStyle())
    }
}

struct AttachmentMenuOverlay: View {
    let isPresented: Bool
    let selection: (HomeAttachmentPicker) -> Void
    let dismiss: () -> Void
    var schedule: (() -> Void)?
    var skillSelection: ComposerSkillSelection? = nil
    var showsFiles = true
    var initialShowsSkills = false
    var bottomInset: CGFloat = 14
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geometry in
            let maxMenuWidth = max(220, min(geometry.size.width, LobsterTheme.Metrics.contentWidth) - HomeVisualMetrics.horizontalPadding * 2)
            ZStack(alignment: .bottomLeading) {
                if isPresented {
                    Color.black.opacity(0.001)
                        .contentShape(Rectangle())
                        .onTapGesture(perform: dismiss)
                        .simultaneousGesture(
                            DragGesture(minimumDistance: 12).onChanged { _ in dismiss() }
                        )
                        .edgesIgnoringSafeArea(.all)
                        .accessibilityHidden(true)

                    HStack(spacing: 0) {
                        AttachmentMenu(
                            selection: selection,
                            dismiss: dismiss,
                            skillSelection: skillSelection,
                            showsFiles: showsFiles,
                            initialShowsSkills: initialShowsSkills,
                            availableWidth: maxMenuWidth,
                            schedule: schedule
                        )
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, HomeVisualMetrics.horizontalPadding)
                    .padding(.bottom, bottomInset)
                    .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                    .frame(maxWidth: .infinity)
                    .transition(
                        reduceMotion
                            ? .opacity
                            : .asymmetric(
                                insertion: .opacity.combined(with: .scale(scale: 0.90, anchor: .bottomLeading)),
                                removal: .opacity.combined(with: .scale(scale: 0.94, anchor: .bottomLeading))
                            )
                    )
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading)
            .animation(reduceMotion ? nil : .spring(response: 0.28, dampingFraction: 0.88), value: isPresented)
        }
        .allowsHitTesting(isPresented)
    }
}

private struct AttachmentPopoverGlassSurface<S: InsettableShape>: ViewModifier {
    let shape: S
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background(shape.fill(LobsterTheme.Colors.modalSurface))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5).allowsHitTesting(false))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.34 : 0.08), radius: 20, x: 0, y: 8)
        } else if #available(iOS 26, *) {
            content
                .glassEffect(.regular, in: shape)
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.34 : 0.08), radius: 20, x: 0, y: 8)
        } else {
            content
                .background(.ultraThinMaterial, in: shape)
                .background(shape.fill(LobsterTheme.Colors.modalSurface.opacity(colorScheme == .dark ? 0.78 : 0.88)))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.modalBorder, lineWidth: 0.5).allowsHitTesting(false))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.34 : 0.08), radius: 20, x: 0, y: 8)
        }
    }
}

private struct SkillOptionButtonStyle: ButtonStyle {
    var selected: Bool = false
    @Environment(\.colorScheme) private var colorScheme

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        let fill: Color = {
            if configuration.isPressed {
                return colorScheme == .dark ? Color.white.opacity(0.10) : Color.black.opacity(0.06)
            }
            return selected ? LobsterTheme.Colors.accent.opacity(colorScheme == .dark ? 0.16 : 0.09) : Color.clear
        }()
        configuration.label
            .background(shape.fill(fill))
            .contentShape(shape)
    }
}

private struct AttachmentMenuButtonStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        configuration.label
            .background {
                shape.fill(
                    (colorScheme == .dark ? Color.white : Color.black)
                        .opacity(configuration.isPressed ? (colorScheme == .dark ? 0.10 : 0.055) : 0)
                )
                .allowsHitTesting(false)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
            }
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.985 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct AttachmentPreviewStrip: View {
    let attachments: [HomeAttachment]
    let remove: (HomeAttachment) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(attachments) { attachment in
                    preview(for: attachment)
                }
            }
            .padding(.horizontal, 16)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func preview(for attachment: HomeAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        switch attachment {
        case .image(_, let image):
            Image(uiImage: image)
                .resizable()
                .scaledToFill()
                .frame(width: 64, height: 64)
                .clipShape(shape)
                .overlay(alignment: .topTrailing) {
                    removeButton(for: attachment, overImage: true)
                }
        case .file(_, let url, _, _, _):
            HStack(spacing: 0) {
                LobsterIcon(fileIcon(for: url), size: 20)
                    .foregroundColor(fileColor(for: url))
                    .padding(.trailing, 8)
                Text(verbatim: attachment.displayName)
                    .lobsterFont(.emphasis)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .frame(maxWidth: 176, alignment: .leading)
                removeButton(for: attachment)
            }
            .padding(.leading, 12)
            .frame(minHeight: 48)
            .background(shape.fill(LobsterTheme.Colors.composerAttachmentSurface))
        }
    }

    private func removeButton(for attachment: HomeAttachment, overImage: Bool = false) -> some View {
        Button(action: { remove(attachment) }) {
            LobsterIcon(.close, size: overImage ? 14 : 16)
                .foregroundColor(overImage ? .white : LobsterTheme.Colors.supportingIcon)
                .frame(width: 20, height: 20)
                .background(Circle().fill(overImage ? Color.black.opacity(0.55) : Color.clear))
                .padding(5)
                .frame(width: 44, height: 44, alignment: overImage ? .topTrailing : .center)
                .contentShape(Rectangle())
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .accessibilityLabel(Text(L10n.source("删除%@", attachment.displayName)))
    }

    private func fileIcon(for url: URL) -> LobsterIconName {
        switch url.pathExtension.lowercased() {
        case "xls", "xlsx", "csv": return .table
        case "ppt", "pptx": return .presentation
        case "zip", "rar", "7z": return .archive
        case "mp3", "m4a", "wav": return .waveform
        case "mp4", "mov", "webm", "m4v": return .video
        default: return .documentFilled
        }
    }

    private func fileColor(for url: URL) -> Color {
        switch url.pathExtension.lowercased() {
        case "pdf": return LobsterTheme.Colors.filePdf
        case "xls", "xlsx", "csv": return LobsterTheme.Colors.fileTable
        case "ppt", "pptx": return LobsterTheme.Colors.filePresentation
        default: return LobsterTheme.Colors.catalogAccent
        }
    }
}

/// Owns the copy of a picker file for the lifetime of the draft and any in-flight snapshots.
/// Each upload stages a separate file, so cleaning up a failed attempt leaves this copy intact.
final class ComposerFileCopy: OwnedAttachmentFile {
    let url: URL
    private let directory: URL

    init(copying source: URL) throws {
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true, (values.fileSize ?? 0) > 0 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // Keep the existing temporary directory prefix recognized by StorageMaintenance.
        directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("photo-video-\(UUID().uuidString)", isDirectory: true)
        StorageMaintenance.shared.protect(directory)
        url = directory.appendingPathComponent(source.lastPathComponent)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        do {
            // File-to-file copy keeps large videos out of application memory.
            try FileManager.default.copyItem(at: source, to: url)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            throw error
        }
    }

    deinit { try? FileManager.default.removeItem(at: directory) }
}

/// Main-queue state machine; file loading/copying and image processing run off the UI thread.
/// A per-item deadline handles stalled iCloud downloads. Late callbacks cannot add stale attachments.
final class PhotoLibraryImport {
    enum Item {
        case image(UIImage)
        case video(OwnedAttachmentFile)
    }
    private var generation = UUID()
    private var progress: Progress?
    private var deadline: DispatchWorkItem?
    private var items: [Item] = []
    private var completion: (([Item], Int) -> Void)?
    private let timeout: TimeInterval

    init(timeout: TimeInterval = 120) { self.timeout = timeout }

    static func configuration(imageSlots: Int) -> PHPickerConfiguration {
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = imageSlots <= 0 ? HomeAttachmentPolicy.maximumImageCount : imageSlots
        configuration.filter = imageSlots <= 0 ? .videos : .any(of: [.images, .videos])
        configuration.preferredAssetRepresentationMode = .current
        return configuration
    }

    func cancel() {
        generation = UUID()
        deadline?.cancel()
        deadline = nil
        progress?.cancel()
        progress = nil
        items.removeAll()
        completion = nil
    }

    func load(_ providers: [NSItemProvider], prepareImage: @escaping (UIImage) -> UIImage?,
              completion: @escaping ([Item], Int) -> Void) {
        cancel()
        self.completion = completion
        next(providers, index: 0, failed: 0, prepareImage: prepareImage)
    }

    private func next(_ providers: [NSItemProvider], index: Int, failed: Int,
                      prepareImage: @escaping (UIImage) -> UIImage?) {
        guard index < providers.count else {
            let result = items
            let callback = completion
            cancel()
            callback?(result, failed)
            return
        }
        let token = UUID()
        generation = token
        let receive: (Item?) -> Void = { [weak self] item in
            DispatchQueue.main.async {
                guard let self = self, self.generation == token else { return }
                self.generation = UUID()
                self.deadline?.cancel()
                self.deadline = nil
                self.progress?.cancel()
                self.progress = nil
                if let item = item { self.items.append(item) }
                self.next(providers, index: index + 1, failed: failed + (item == nil ? 1 : 0),
                          prepareImage: prepareImage)
            }
        }
        let deadline = DispatchWorkItem { receive(nil) }
        self.deadline = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: deadline)
        let provider = providers[index]
        if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) {
            progress = provider.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { url, _ in
                // Must copy synchronously within this callback: the provider owns the original URL.
                guard let url = url, let file = try? ComposerFileCopy(copying: url) else {
                    receive(nil)
                    return
                }
                if WrappedVideoFile.candidate(file.url.lastPathComponent) != nil {
                    Task {
                        if let verified = await WrappedVideoFile.resolve(file.url, name: file.url.lastPathComponent) {
                            receive(.video(verified))
                        } else {
                            receive(nil)
                        }
                    }
                } else {
                    receive(.video(file))
                }
            }
        } else if provider.canLoadObject(ofClass: UIImage.self) {
            progress = provider.loadObject(ofClass: UIImage.self) { object, _ in
                DispatchQueue.global(qos: .userInitiated).async {
                    let image = autoreleasepool { (object as? UIImage).flatMap(prepareImage) }
                    receive(image.map(Item.image))
                }
            }
        } else {
            receive(nil)
        }
    }

    deinit {
        deadline?.cancel()
        progress?.cancel()
    }
}

struct AttachmentPickerPresenter: UIViewControllerRepresentable {
    @Binding var picker: HomeAttachmentPicker?
    let photoSelectionLimit: Int
    let addImages: ([UIImage]) -> Void
    var keepsDocumentCopy = true
    let addFile: (HomeAttachment) -> Void
    let reportError: (String, String) -> Void
    var modalPresentationStyle: UIModalPresentationStyle = .fullScreen
    var analyticsPage: String = "new_task"

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIViewController(context: Context) -> UIViewController {
        let viewController = UIViewController()
        viewController.view.backgroundColor = .clear
        return viewController
    }

    func updateUIViewController(_ viewController: UIViewController, context: Context) {
        context.coordinator.parent = self
        guard let picker = picker else {
            context.coordinator.cancelPresentation(from: viewController)
            return
        }
        context.coordinator.present(picker, from: viewController)
    }

    static func dismantleUIViewController(_ controller: UIViewController, coordinator: Coordinator) {
        coordinator.cancelPresentation(from: controller)
    }

    final class Coordinator: NSObject,
        UIImagePickerControllerDelegate,
        UINavigationControllerDelegate,
        UIDocumentPickerDelegate {
        var parent: AttachmentPickerPresenter {
            didSet {
                if presentedPicker == .file, oldValue.keepsDocumentCopy != parent.keepsDocumentCopy {
                    documentDestinationChanged = true
                }
            }
        }
        private var documentDestinationChanged = false
        private var presentedPicker: HomeAttachmentPicker?
        private var isRequestingCameraPermission = false
        private var analyticsImport: AnalyticsUserAction?
        private var mediaImport: PhotoLibraryImport?
        private weak var presentedController: UIViewController?
        private weak var presentationHost: UIViewController?
        private var presentationID = UUID()
        private var isFinishing = false

        init(parent: AttachmentPickerPresenter) {
            self.parent = parent
        }

        func present(_ picker: HomeAttachmentPicker, from presenter: UIViewController) {
            guard parent.picker == picker, presentedPicker == nil,
                  !isRequestingCameraPermission else { return }
            guard presenter.viewIfLoaded?.window != nil else {
                let token = presentationID
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self, weak presenter] in
                    guard let self = self, let presenter = presenter, self.presentationID == token else { return }
                    self.present(picker, from: presenter)
                }
                return
            }
            guard presenter.presentedViewController == nil else {
                os_log(
                    "Home attachment picker presentation rejected; reason=presenter_busy kind=%{public}@",
                    log: AppLog.renderer,
                    type: .error,
                    picker.logValue
                )
                parent.reportError(
                    L10n.source("无法打开选择器"),
                    L10n.source("当前有其他页面正在显示，请稍后重试。")
                )
                parent.picker = nil
                return
            }

            let pickerController: UIViewController
            switch picker {
            case .camera:
                guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
                    authorizeCamera(from: presenter)
                    return
                }
                let imagePicker = UIImagePickerController()
                imagePicker.sourceType = .camera
                imagePicker.allowsEditing = false
                imagePicker.delegate = self
                pickerController = imagePicker
            case .photo:
                if #available(iOS 14.0, *) {
                    let configuration = PhotoLibraryImport.configuration(imageSlots: parent.photoSelectionLimit)
                    let photoPicker = PHPickerViewController(configuration: configuration)
                    photoPicker.delegate = self
                    pickerController = photoPicker
                } else {
                    let imagePicker = UIImagePickerController()
                    imagePicker.sourceType = .photoLibrary
                    imagePicker.delegate = self
                    pickerController = imagePicker
                }
            case .file:
                let documentTypes = [
                    "com.adobe.pdf",
                    "public.text",
                    "org.openxmlformats.spreadsheetml.sheet",
                    "com.microsoft.excel.xls",
                    "org.openxmlformats.presentationml.presentation",
                    "com.microsoft.powerpoint.ppt",
                    "public.data"
                ]
                let documentPicker = UIDocumentPickerViewController(
                    documentTypes: documentTypes,
                    in: .import
                )
                documentPicker.allowsMultipleSelection = false
                documentPicker.delegate = self
                pickerController = documentPicker
            }

            // Present the system picker directly instead of wrapping it in a
            // SwiftUI sheet. The full-screen transition does not dim or retint
            // the controls on the home screen underneath.
            pickerController.modalPresentationStyle = parent.modalPresentationStyle
            presentedPicker = picker
            documentDestinationChanged = false
            presentedController = pickerController
            presentationHost = presenter
            presentationID = UUID()
            isFinishing = false
            presenter.present(pickerController, animated: true) {
                os_log(
                    "Home attachment picker presented; kind=%{public}@",
                    log: AppLog.renderer,
                    type: .info,
                    picker.logValue
                )
            }
        }

        private func authorizeCamera(from presenter: UIViewController) {
            isRequestingCameraPermission = true
            let completion: (Bool) -> Void = { [weak self, weak presenter] granted in
                // Defer binding updates until after SwiftUI's current update and
                // return to the main queue after the system permission callback.
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    self.isRequestingCameraPermission = false
                    guard self.parent.picker == .camera,
                          let presenter = presenter,
                          presenter.viewIfLoaded?.window != nil else { return }
                    if granted {
                        self.present(.camera, from: presenter)
                    } else {
                        self.parent.picker = nil
                        self.parent.reportError(
                            L10n.source("无法打开相机"),
                            L10n.source("未获得相机权限，请在系统设置中允许 LobsterAI 使用相机。")
                        )
                    }
                }
            }
            switch AVCaptureDevice.authorizationStatus(for: .video) {
            case .authorized:
                completion(true)
            case .notDetermined:
                AVCaptureDevice.requestAccess(for: .video, completionHandler: completion)
            case .denied, .restricted:
                completion(false)
            @unknown default:
                completion(false)
            }
        }

        private func beginImport() -> AnalyticsUserAction {
            let action = AppAnalytics.beginUserAction(.file, [.operation: "add", .page: parent.analyticsPage,
                .resourceSource: presentedPicker?.logValue ?? "unknown"])
            analyticsImport = action
            return action
        }

        func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            guard isCurrent(picker) else { return }
            let analytics = beginImport()
            guard let image = info[.originalImage] as? UIImage else {
                parent.reportError(
                    L10n.source("无法使用照片"),
                    L10n.source("没有读取到有效的照片，请重新拍摄或选择。")
                )
                os_log(
                    "Home image picker completed without image",
                    log: AppLog.renderer,
                    type: .error
                )
                analytics.finish(outcome: "failed", reason: "invalid", fields: [.attachmentCount: "0"])
                finish(picker, outcome: "invalid_image")
                return
            }
            prepareImages([image]) { [weak self, weak picker] images in
                guard let self = self, let picker = picker, self.isCurrent(picker) else { return }
                let accepted = min(images.count, self.parent.photoSelectionLimit)
                if images.isEmpty {
                    self.parent.reportError(
                        L10n.source("无法使用照片"),
                        L10n.source("照片处理失败，请重新拍摄或选择。")
                    )
                } else {
                    self.parent.addImages(images)
                }
                analytics.finish(outcome: accepted > 0 ? "success" : "failed", reason: accepted > 0 ? nil : "invalid", fields: [.attachmentCount: String(accepted)])
                self.finish(picker, outcome: images.isEmpty ? "processing_failed" : "selected")
            }
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            finish(picker, outcome: "cancelled")
        }

        func documentPicker(
            _ controller: UIDocumentPickerViewController,
            didPickDocumentsAt urls: [URL]
        ) {
            guard isCurrent(controller), analyticsImport == nil else { return }
            guard !documentDestinationChanged else {
                finish(controller, outcome: "cancelled")
                return
            }
            guard let url = urls.first else {
                finish(controller, outcome: "empty_selection")
                return
            }
            let analytics = beginImport()
            let keepCopy = parent.keepsDocumentCopy
            if !keepCopy, WrappedVideoFile.candidate(url.lastPathComponent) == nil {
                parent.addFile(.file(id: UUID(), url: url))
                analytics.finish(outcome: "success", fields: [.attachmentCount: "1"])
                finish(controller, outcome: "selected")
                return
            }
            Task { @MainActor in
                guard self.isCurrent(controller) else { return }
                let attachment = try? await HomeAttachment.importedDocument(from: url, keepCopy: keepCopy)
                guard self.isCurrent(controller) else { return }
                guard !self.documentDestinationChanged else {
                    analytics.finish(outcome: "cancelled")
                    self.finish(controller, outcome: "cancelled")
                    return
                }
                if let attachment {
                    self.parent.addFile(attachment)
                    analytics.finish(outcome: "success", fields: [.attachmentCount: "1"])
                    self.finish(controller, outcome: "selected")
                } else {
                    analytics.finish(outcome: "failed", reason: "read")
                    self.finish(controller, outcome: "failed") {
                        guard !self.documentDestinationChanged else { return }
                        self.parent.reportError(L10n.source("无法添加附件"), HomeAttachmentConversionError.unreadable.localizedDescription)
                    }
                }
            }
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            finish(controller, outcome: "cancelled")
        }

        @available(iOS 14.0, *)
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            guard isCurrent(picker) else { return }
            guard !results.isEmpty else {
                finish(picker, outcome: "cancelled")
                return
            }

            guard mediaImport == nil else { return }
            let analytics = beginImport()
            let loader = PhotoLibraryImport()
            mediaImport = loader
            let loading = UIAlertController(
                title: L10n.text("attachment.import.title"),
                message: L10n.text("attachment.import.message"), preferredStyle: .alert
            )
            loading.addAction(UIAlertAction(title: L10n.source("取消"), style: .cancel) { [weak self, weak picker] _ in
                guard let self = self, let picker = picker, self.isCurrent(picker) else { return }
                self.cancelMediaImport()
                self.finish(picker, outcome: "cancelled")
            })
            picker.present(loading, animated: true) { [weak self, weak picker] in
                guard let self = self, let picker = picker, self.mediaImport === loader, self.isCurrent(picker) else { return }
                loader.load(results.map(\.itemProvider), prepareImage: { [weak self] in self?.preparedImage($0) }) {
                    [weak self, weak picker] items, failed in
                    guard let self = self, let picker = picker, self.mediaImport === loader, self.isCurrent(picker) else { return }
                    loading.dismiss(animated: false) {
                        guard self.mediaImport === loader, self.isCurrent(picker) else { return }
                        self.mediaImport = nil
                        // Keep the picker covering the composer until the whole import finishes.
                        // This prevents sending a partial selection or switching its destination.
                        var accepted = 0
                        var imageSlots = self.parent.photoSelectionLimit
                        for item in items {
                            switch item {
                            case .image(let image):
                                if imageSlots > 0 { accepted += 1; imageSlots -= 1 }
                                self.parent.addImages([image])
                            case .video(let file):
                                accepted += 1
                                self.parent.addFile(.file(id: UUID(), url: file.url, ownedFile: file))
                            }
                        }
                        analytics.finish(outcome: accepted == 0 ? "failed" : (failed > 0 || accepted < items.count ? "partial" : "success"),
                                         reason: accepted == 0 ? "read" : nil, fields: [.attachmentCount: String(accepted)])
                        self.finish(picker, outcome: failed == 0 ? "selected" : "partial_failure") {
                            if failed > 0 {
                                self.parent.reportError(
                                    L10n.text(items.isEmpty ? "attachment.import.allFailedTitle" : "attachment.import.failedTitle"),
                                    items.isEmpty ? L10n.text("attachment.import.allFailed")
                                        : L10n.text("attachment.import.failed", failed)
                                )
                            }
                        }
                    }
                }
            }
        }

        private func isCurrent(_ controller: UIViewController) -> Bool {
            presentedController === controller && parent.picker == presentedPicker && !isFinishing
        }

        func cancelPresentation(from presenter: UIViewController) {
            cancelMediaImport()
            let controller = presentedController
            let host = controller?.presentingViewController ?? presentationHost
            presentationID = UUID()
            presentedPicker = nil
            presentedController = nil
            presentationHost = nil
            isFinishing = false
            // Never dismiss another feature's modal when SwiftUI updates an idle presenter.
            if let controller = controller, let host = host,
               host.presentedViewController === controller {
                host.dismiss(animated: false)
            }
        }

        func cancelMediaImport() {
            analyticsImport = nil
            mediaImport?.cancel()
            mediaImport = nil
        }

        private func prepareImages(_ images: [UIImage], completion: @escaping ([UIImage]) -> Void) {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                guard let self = self else { return }
                let prepared = images.compactMap { image in
                    autoreleasepool { self.preparedImage(image) }
                }
                DispatchQueue.main.async { completion(prepared) }
            }
        }

        private func preparedImage(_ image: UIImage) -> UIImage? {
            let maximumDimension = HomeAttachmentPolicy.maximumImagePixelDimension
            let pixelWidth = image.size.width * image.scale
            let pixelHeight = image.size.height * image.scale
            let largestDimension = max(pixelWidth, pixelHeight)
            guard largestDimension > 0 else { return nil }
            guard largestDimension > maximumDimension else { return image }

            let scale = maximumDimension / largestDimension
            let targetSize = CGSize(
                width: max(1, floor(pixelWidth * scale)),
                height: max(1, floor(pixelHeight * scale))
            )
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = false
            return UIGraphicsImageRenderer(size: targetSize, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: targetSize))
            }
        }

        private func finish(_ controller: UIViewController, outcome: String, completion: (() -> Void)? = nil) {
            guard isCurrent(controller), let host = controller.presentingViewController ?? presentationHost else { return }
            let kind = presentedPicker?.logValue ?? "unknown"
            let token = presentationID
            isFinishing = true
            cancelMediaImport()
            let complete = {
                guard self.presentationID == token, self.presentedController === controller else { return }
                os_log(
                    "Home attachment picker dismissed; kind=%{public}@ outcome=%{public}@",
                    log: AppLog.renderer,
                    type: .info,
                    kind,
                    outcome
                )
                self.presentedPicker = nil
                self.presentedController = nil
                self.presentationHost = nil
                self.isFinishing = false
                self.parent.picker = nil
                completion?()
            }
            // UIKit can finish dismissing a document picker while its file is being copied.
            if controller is UIDocumentPickerViewController,
               controller.isBeingDismissed || host.presentedViewController !== controller {
                complete()
            } else {
                // Dismiss from the owning host so a loading alert and its picker close together.
                host.dismiss(animated: true, completion: complete)
            }
        }
    }
}

@available(iOS 14.0, *)
extension AttachmentPickerPresenter.Coordinator: PHPickerViewControllerDelegate {}

private enum ComposerTextStyle {
    static let maximumHeight: CGFloat = 180
    static let fontSize: CGFloat = 16
    static var font: UIFont {
        UIFontMetrics(forTextStyle: .body).scaledFont(
            for: UIFont.systemFont(ofSize: fontSize),
            compatibleWith: UITraitCollection(preferredContentSizeCategory: AppAppearanceStore.shared.uiContentSizeCategory)
        )
    }
    static let color = LobsterTheme.Colors.composerTextUI
    static var attributes: [NSAttributedString.Key: Any] {
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = 5
        return [.font: font, .foregroundColor: color, .paragraphStyle: paragraph.copy()]
    }
}

/// Observes the whole touch sequence without recognizing or blocking UIKit gestures.
private final class ComposerTouchObserver: UIGestureRecognizer {
    private(set) var hasActiveTouches = false
    var onTouchesFinished: (() -> Void)?
    private var activeTouches = Set<UITouch>()

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        activeTouches.formUnion(touches)
        hasActiveTouches = true
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        finish(touches)
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        finish(touches)
    }

    private func finish(_ touches: Set<UITouch>) {
        activeTouches.subtract(touches)
        guard activeTouches.isEmpty else { return }
        hasActiveTouches = false
        state = .failed
        onTouchesFinished?()
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }

    override func reset() {
        super.reset()
        activeTouches.removeAll()
        let wasTracking = hasActiveTouches
        hasActiveTouches = false
        if wasTracking { onTouchesFinished?() }
    }
}

/// Reports height after UIKit layout, including wrapping caused by width changes.
private final class ComposerUIKitTextView: UITextView {
    let touchObserver = ComposerTouchObserver(target: nil, action: nil)
    var didLayout: (() -> Void)?
    var reservesResizeButton = false
    var allowsFocus = true
    private(set) var isInsertingNewline = false
    private var previousLegacyMenuItems: [UIMenuItem]?
    private var ownsLegacyMenu = false

    override var canBecomeFirstResponder: Bool {
        allowsFocus && super.canBecomeFirstResponder
    }

    override func becomeFirstResponder() -> Bool {
        guard allowsFocus else { return false }
        let focused = super.becomeFirstResponder()
        if #available(iOS 16.0, *) { return focused }
        if focused, !ownsLegacyMenu {
            previousLegacyMenuItems = UIMenuController.shared.menuItems
            let existing = (previousLegacyMenuItems ?? []).filter { $0.action != #selector(insertComposerNewline(_:)) }
            UIMenuController.shared.menuItems = existing + [
                UIMenuItem(title: L10n.text("composer.newline"), action: #selector(insertComposerNewline(_:)))
            ]
            ownsLegacyMenu = true
        }
        return focused
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned { restoreLegacyMenu() }
        return resigned
    }

    func restoreLegacyMenu() {
        guard ownsLegacyMenu else { return }
        UIMenuController.shared.menuItems = previousLegacyMenuItems
        previousLegacyMenuItems = nil
        ownsLegacyMenu = false
    }

    override func paste(_ sender: Any?) {
        // A single pasted newline must not be mistaken for the keyboard Send
        // action, including when UIKit otherwise loads paste data asynchronously.
        if UIPasteboard.general.string == "\n" {
            insertComposerNewline(sender)
            return
        }
        super.paste(sender)
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(insertComposerNewline(_:)) {
            return isEditable && isFirstResponder
        }
        return super.canPerformAction(action, withSender: sender)
    }

    @objc func insertComposerNewline(_ sender: Any?) {
        guard isEditable, isFirstResponder else { return }
        os_log("Composer newline insertion requested; replaces_selection=%{public}@",
               log: AppLog.renderer, type: .debug, selectedRange.length > 0 ? "true" : "false")
        unmarkText()
        isInsertingNewline = true
        defer { isInsertingNewline = false }
        // Use UIKit's editing path so selection, undo and draft updates stay in sync.
        insertText("\n")
        scrollRangeToVisible(selectedRange)
    }

    override func layoutSubviews() {
        // At maximum height, keep every line clear of the resize button and
        // leave the scroll indicator at the outer edge of the editor.
        let rightInset: CGFloat = reservesResizeButton ? 44 : 0
        if textContainerInset.right != rightInset {
            var insets = textContainerInset
            insets.right = rightInset
            textContainerInset = insets
        }
        super.layoutSubviews()
        didLayout?()
    }
}

private struct ComposerTextEditor: UIViewRepresentable {
    @Environment(\.sizeCategory) private var sizeCategory
    @Binding var text: String
    @Binding var isFocused: Bool
    @Binding var measuredHeight: CGFloat
    @Binding var selection: NSRange
    var minimumHeight: CGFloat = 44
    let maximumHeight: CGFloat
    let reservesResizeButton: Bool
    let allowsFocus: Bool
    var allowsUnfocusedScroll: Bool = false
    let onEditingEnded: () -> Void
    let onSubmit: () -> Void
    var inputSession: InputSession? = nil

    final class InputSession {
        // Local provenance only. Never serialize the draft into an analytics event.
        var dictatedDraft: String?
        weak var focusedEditor: UITextView?

        func commitComposition() -> String? {
            guard let editor = focusedEditor, editor.isFirstResponder,
                  editor.markedTextRange != nil else { return nil }
            editor.unmarkText()
            // unmarkText need not deliver textViewDidChange; explicitly return
            // UIKit's committed text so submission reads the latest draft.
            return editor.text
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ComposerUIKitTextView {
        let view = ComposerUIKitTextView()
        view.backgroundColor = .clear
        view.font = ComposerTextStyle.font
        view.textColor = ComposerTextStyle.color
        view.typingAttributes = ComposerTextStyle.attributes
        view.tintColor = LobsterTheme.Colors.accentUI
        view.returnKeyType = .default
        view.textContainerInset = UIEdgeInsets(top: 12, left: 0, bottom: 12, right: 0)
        view.textContainer.lineFragmentPadding = 0
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.delegate = context.coordinator
        view.touchObserver.cancelsTouchesInView = false
        view.touchObserver.delaysTouchesBegan = false
        view.touchObserver.delaysTouchesEnded = false
        view.touchObserver.onTouchesFinished = { [weak coordinator = context.coordinator, weak view] in
            // Let UIKit finish updating the selection before changing the layout.
            DispatchQueue.main.async {
                guard let view = view else { return }
                coordinator?.publishFocus(view)
            }
        }
        view.addGestureRecognizer(view.touchObserver)
        view.didLayout = { [weak coordinator = context.coordinator, weak view] in
            guard let view = view else { return }
            coordinator?.measure(view)
        }
        return view
    }

    func updateUIView(_ view: ComposerUIKitTextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.isUpdating = true
        defer { context.coordinator.isUpdating = false }
        if view.font != ComposerTextStyle.font, view.markedTextRange == nil {
            view.font = ComposerTextStyle.font
            view.textStorage.addAttributes(ComposerTextStyle.attributes, range: NSRange(location: 0, length: view.textStorage.length))
            view.typingAttributes = ComposerTextStyle.attributes
            context.coordinator.invalidateMeasurement()
        }
        // Never replace marked text while the IME is composing Chinese input.
        if view.markedTextRange == nil,
           context.coordinator.needsTextUpdate(model: text, editor: view.text) {
            context.coordinator.invalidateMeasurement()
            view.attributedText = NSAttributedString(string: text, attributes: ComposerTextStyle.attributes)
            view.typingAttributes = ComposerTextStyle.attributes
            let length = (text as NSString).length
            view.selectedRange = NSRange(location: min(selection.location, length),
                                         length: min(selection.length, max(0, length - selection.location)))
        }
        if view.reservesResizeButton != reservesResizeButton {
            view.reservesResizeButton = reservesResizeButton
            view.setNeedsLayout()
        }
        view.allowsFocus = allowsFocus
        if !allowsFocus {
            if view.isFirstResponder {
                // Resign BEFORE disabling. UIScrollView otherwise remembers the
                // responder and promotes it again when interaction is re-enabled.
                // The delegate defers binding writes made during updateUIView.
                view.resignFirstResponder()
            } else if isFocused {
                // Clear any pending/stale focus request while focus is disallowed so
                // re-enabling the editor cannot unexpectedly summon the keyboard later.
                DispatchQueue.main.async { [weak coordinator = context.coordinator] in
                    guard let coordinator, coordinator.isActive, !coordinator.parent.allowsFocus,
                          coordinator.parent.isFocused else { return }
                    coordinator.parent.isFocused = false
                }
            }
        }
        view.isUserInteractionEnabled = allowsFocus
        if allowsFocus, isFocused, !view.isFirstResponder {
            let length = (view.text as NSString).length
            view.selectedRange = NSRange(location: min(selection.location, length),
                                         length: min(selection.length, max(0, length - selection.location)))
            context.coordinator.requestFocus(view)
        }
        context.coordinator.measure(view)
    }

    static func dismantleUIView(_ view: ComposerUIKitTextView, coordinator: Coordinator) {
        coordinator.isActive = false
        view.didLayout = nil
        view.touchObserver.onTouchesFinished = nil
        view.delegate = nil
        view.restoreLegacyMenu()
        _ = view.resignFirstResponder()
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextEditor
        var isUpdating = false
        private var isPublishingText = false
        private var lastRenderedText: String?

        func prepareForSubmission() { lastRenderedText = nil }

        // Focus and keyboard layout can render the last SwiftUI value again
        // while UIKit is already handling the next batch of keystrokes.
        func needsTextUpdate(model: String, editor: String) -> Bool {
            guard !isPublishingText else { return false }
            defer { lastRenderedText = model }
            return model != editor && model != lastRenderedText
        }
        var isActive = true
        private var isFocusPending = false
        private var pendingHeight: CGFloat?
        private var latestHeight: CGFloat?
        private var cachedWidth: CGFloat?
        private var cachedInsets: UIEdgeInsets?
        private var cachedNaturalHeight: CGFloat?

        init(_ parent: ComposerTextEditor) { self.parent = parent }

        func invalidateMeasurement() { cachedNaturalHeight = nil }

        func requestFocus(_ view: UITextView) {
            guard !isFocusPending, isActive else { return }
            isFocusPending = true
            DispatchQueue.main.async { [weak self, weak view] in
                guard let self = self else { return }
                self.isFocusPending = false
                guard self.isActive else { return }
                guard self.parent.allowsFocus, self.parent.isFocused,
                      let view = view, view.window != nil, view.isUserInteractionEnabled else {
                    if !self.parent.allowsFocus, self.parent.isFocused {
                        self.parent.isFocused = false
                    }
                    return
                }
                let handled = view.becomeFirstResponder()
                if !handled, !view.isFirstResponder, self.parent.isFocused {
                    self.parent.isFocused = false
                }
                os_log("Composer editor focus requested; handled=%{public}@",
                       log: AppLog.renderer, type: .debug, handled ? "true" : "false")
            }
        }

        func measure(_ view: UITextView) {
            guard isActive, view.bounds.width.isFinite, view.bounds.width > 0 else { return }
            if parent.maximumHeight == .greatestFiniteMagnitude {
                if !view.isScrollEnabled { view.isScrollEnabled = true }
                return
            }
            let naturalHeight: CGFloat
            if let cached = cachedNaturalHeight, cachedWidth == view.bounds.width,
               cachedInsets == view.textContainerInset {
                naturalHeight = cached
            } else {
                naturalHeight = ceil(view.sizeThatFits(CGSize(width: view.bounds.width,
                                                             height: .greatestFiniteMagnitude)).height)
                guard naturalHeight.isFinite else {
                    os_log("Composer editor measurement invalid", log: AppLog.renderer, type: .error)
                    return
                }
                cachedWidth = view.bounds.width
                cachedInsets = view.textContainerInset
                cachedNaturalHeight = naturalHeight
            }
            let height = min(parent.maximumHeight, max(parent.minimumHeight, naturalHeight))
            let scrolls = (parent.isFocused || parent.allowsUnfocusedScroll) && naturalHeight > parent.maximumHeight
            if view.isScrollEnabled != scrolls {
                view.isScrollEnabled = scrolls
                os_log("Composer editor scrolling changed; enabled=%{public}@",
                       log: AppLog.renderer, type: .debug, scrolls ? "true" : "false")
            }
            if !view.isFirstResponder, !parent.allowsUnfocusedScroll, view.contentOffset != .zero {
                view.setContentOffset(.zero, animated: false)
            }
            latestHeight = height
            guard height != parent.measuredHeight, pendingHeight != height else { return }
            pendingHeight = height
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.isActive, self.pendingHeight == height else { return }
                self.pendingHeight = nil
                guard self.latestHeight == height else { return }
                if self.parent.measuredHeight != height { self.parent.measuredHeight = height }
            }
        }

        @available(iOS 16.0, *)
        func textView(_ textView: UITextView, editMenuForTextIn range: NSRange,
                      suggestedActions: [UIMenuElement]) -> UIMenu? {
            let select = UIAction(title: L10n.text("composer.select"),
                                  attributes: textView.hasText && range.length == 0 ? [] : .disabled) { [weak textView] _ in
                textView?.select(nil)
            }
            let selectAll = UIAction(title: L10n.text("composer.select_all"),
                                     attributes: textView.hasText ? [] : .disabled) { [weak textView] _ in
                textView?.selectAll(nil)
            }
            let newline = UIAction(title: L10n.text("composer.newline")) { [weak textView] _ in
                (textView as? ComposerUIKitTextView)?.insertComposerNewline(nil)
            }
            var autoFill: UIMenu?
            var copy: UICommand?
            var cut: UICommand?
            var paste: UICommand?
            func remainingActions(_ elements: [UIMenuElement]) -> [UIMenuElement] {
                elements.compactMap { element in
                    if let menu = element as? UIMenu {
                        if #available(iOS 17.0, *), menu.identifier == .autoFill {
                            autoFill = menu
                            return nil
                        }
                        let children = remainingActions(menu.children)
                        return children.isEmpty ? nil : menu.replacingChildren(children)
                    }
                    if let command = element as? UICommand {
                        if command.action == #selector(UIResponderStandardEditActions.copy(_:)) {
                            copy = command
                            return nil
                        }
                        if command.action == #selector(UIResponderStandardEditActions.cut(_:)) {
                            cut = command
                            return nil
                        }
                        if command.action == #selector(UIResponderStandardEditActions.paste(_:)) {
                            paste = command
                            return nil
                        }
                        if command.action == #selector(UIResponderStandardEditActions.select(_:))
                            || command.action == #selector(UIResponderStandardEditActions.selectAll(_:)) {
                            return nil
                        }
                    }
                    return element
                }
            }
            // Keep the system AutoFill submenu and other editing actions functional.
            let remaining = remainingActions(suggestedActions)
            os_log("Composer edit menu requested; has_selection=%{public}@ has_autofill=%{public}@",
                   log: AppLog.renderer, type: .debug,
                   range.length > 0 ? "true" : "false", autoFill == nil ? "false" : "true")
            // Put selection actions first so custom items cannot push Copy
            // into the menu's overflow. Reuse UIKit commands and their validation.
            var ordered: [UIMenuElement] = []
            if range.length > 0 {
                if let copy = copy { ordered.append(copy) }
                if let cut = cut { ordered.append(cut) }
            } else {
                ordered.append(select)
            }
            if let paste = paste { ordered.append(paste) }
            ordered.append(selectAll)
            ordered.append(newline)
            if let autoFill = autoFill { ordered.append(autoFill) }
            ordered.append(contentsOf: remaining)
            return UIMenu(children: ordered)
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange,
                      replacementText text: String) -> Bool {
            // Keyboard Return inserts a newline; sending uses the explicit send button.
            true
        }

        func textViewDidChange(_ textView: UITextView) {
            guard isActive, !isUpdating else { return }
            // A published draft can synchronously render its previous value inside the binding setter.
            // Let UIKit keep its insertion point until both the text and selection are published.
            let selection = textView.selectedRange
            isPublishingText = true
            defer { isPublishingText = false }
            invalidateMeasurement()
            parent.text = textView.text
            parent.selection = selection
            measure(textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard isActive, textView.isFirstResponder, !isUpdating else { return }
            parent.selection = textView.selectedRange
        }

        func publishFocus(_ textView: UITextView) {
            guard isActive, parent.allowsFocus, textView.window != nil, textView.isFirstResponder,
                  (textView as? ComposerUIKitTextView)?.touchObserver.hasActiveTouches != true else { return }
            parent.isFocused = true
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            guard isActive else { return }
            parent.inputSession?.focusedEditor = textView
            publishFocus(textView)
            os_log("Composer editor editing began", log: AppLog.renderer, type: .debug)
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            guard isActive else { return }
            // Disabling a retained editor can synchronously end UIKit editing
            // inside updateUIView. Publish bindings after that transaction, or
            // SwiftUI can restore stale focus when the page becomes active again.
            if isUpdating {
                DispatchQueue.main.async { [weak self, weak textView] in
                    guard let self = self, self.isActive,
                          let textView = textView, !textView.isFirstResponder else { return }
                    self.finishEditing()
                }
            } else {
                finishEditing()
            }
        }

        private func finishEditing() {
            parent.isFocused = false
            os_log("Composer editor editing ended", log: AppLog.renderer, type: .debug)
            parent.onEditingEnded()
        }
    }
}

private enum Keyboard {
    enum DismissalSource: String {
        case attachmentSelected = "attachment_selected"
        case cameraSelected = "camera_selected"
        case composerSubmitted = "composer_submitted"
        case drawerOpened = "drawer_opened"
        case quickActionSelected = "quick_action_selected"
        case quickActionsScrolled = "quick_actions_scrolled"
        case recommendationSelected = "recommendation_selected"
        case backgroundTapped = "background_tapped"
        case voiceModeSelected = "voice_mode_selected"
        case taskStopped = "task_stopped"
        case conversationReturn = "conversation_return"
    }

    static func dismiss(source: DismissalSource) {
        // Deferring avoids changing UIKit focus while SwiftUI is committing a
        // gesture or TextField binding transaction.
        DispatchQueue.main.async {
            let handled = UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder),
                to: nil,
                from: nil,
                for: nil
            )
            os_log(
                "Home keyboard dismissal requested; source=%{public}@ handled=%{public}@",
                log: AppLog.renderer,
                type: .debug,
                source.rawValue,
                handled ? "true" : "false"
            )
        }
    }

}

struct AgentSpaceView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var viewModel: RemoteSessionsViewModel
    let agentID: String
    let isPinned: Bool
    var showsPinToggle = true
    let isActive: Bool
    let openDrawer: () -> Void
    let openDevices: () -> Void
    let togglePin: () -> Void
    let openSession: (RemoteSessionSummary) -> Void

    @State private var lastTaskStatusRefresh = Date.distantPast
    @State private var draft = ""
    @State private var voiceInput = VoiceInputController()
    @State private var attachments: [HomeAttachment] = []
    @State private var isAttachmentMenuPresented = false
    @State private var activeAttachmentPicker: HomeAttachmentPicker?
    @State private var isModelPickerPresented = false
    @State private var attachmentErrorTitle = L10n.source("无法添加附件")
    @State private var attachmentErrorMessage: String?
    @State private var dockedKeyboardFrame = CGRect.null
    @State private var preparingAttachments = false
    @State private var composerGeneration = 0
    @State private var pendingSubmission: (commandId: String, text: String)?

    private var device: RemoteDesktopDevice? { viewModel.selectedCreateDevice }

    private var catalogItem: RemoteAgentCatalogItem? {
        guard let device else { return nil }
        return viewModel.agentCatalogs[device.deviceId]?.items.first { $0.agentId == agentID }
    }

    private var agentName: String {
        let rawName: String? = {
            if let name = catalogItem?.name, !name.isEmpty { return name }
            if let device, let filter = viewModel.drawerAgents(on: device).first(where: { $0.id == agentID }) {
                return filter.name
            }
            return nil
        }()
        return RemoteAgentPresentation.displayName(agentId: agentID, name: rawName, kind: catalogItem?.kind)
    }

    private var deviceAgentSummaries: [RemoteAgentSummary] {
        guard let device else { return [] }
        return (
            viewModel.sessions
            + viewModel.recentSessions
            + viewModel.drawerAgentSessions.values.flatMap { $0 }
        )
            .filter { $0.deviceId == device.deviceId }
            .compactMap(\.agent)
    }

    private var agentIcon: String? {
        guard device != nil else { return nil }
        return RemoteAgentSummary.displayIcon(agentId: agentID, catalog: catalogItem, summaries: deviceAgentSummaries)
    }

    private var isDefaultAgent: Bool {
        if RemoteAgentPresentation.isMainAgent(agentId: agentID, kind: catalogItem?.kind) { return true }
        guard let device else { return false }
        return agentID == (viewModel.agentCatalogs[device.deviceId]?.defaultAgentId ?? "main")
    }

    private var createAvailability: RemoteAgentCreateAvailability {
        guard let device else { return .unavailable(nil) }
        return RemoteAgentCreateAvailability.resolve(
            catalog: viewModel.agentCatalogs[device.deviceId],
            agentId: agentID,
            summaries: deviceAgentSummaries
        )
    }

    private var canCreateTasks: Bool {
        guard let device else { return false }
        return device.isAvailableForHomeTask && viewModel.canCreateSession(on: device) && createAvailability.canCreate
    }

    private var agentSpaceLockedPlaceholder: String? {
        guard !canCreateTasks else { return nil }
        switch viewModel.homeDesktopAvailability {
        case .deviceOffline: return L10n.text("home.composer.locked.offline")
        case .syncOnly: return L10n.text("home.composer.locked.syncOnly")
        case .remoteDisabled: return L10n.text("home.composer.locked.remoteDisabled")
        case .networkOffline: return L10n.text("home.composer.locked.networkOffline")
        case .blocked, .statusUnknown, .unsupportedControl: return L10n.text("home.composer.locked.unavailable")
        case .noDevice: return L10n.text("home.composer.locked.noDevice")
        case .ready, .loading: return nil
        }
    }

    private var agentSessions: [RemoteSessionSummary] {
        guard let device else { return [] }
        return viewModel.drawerVisibleSessions(for: agentID, on: device)
    }

    private var isLoadingSessions: Bool {
        guard let device else { return false }
        return viewModel.drawerAgentDeviceID == device.deviceId
            && viewModel.loadingDrawerAgentIDs.contains(agentID)
    }

    private var hasLoadedSessions: Bool {
        guard let device else { return false }
        return viewModel.drawerAgentDeviceID == device.deviceId
            && viewModel.drawerAgentSessions[agentID] != nil
    }

    private var hasMoreSessions: Bool {
        guard let device else { return false }
        return viewModel.drawerAgentDeviceID == device.deviceId
            && viewModel.drawerAgentCursors[agentID] != nil
    }

    private var sessionsError: String? {
        guard let device, viewModel.drawerAgentDeviceID == device.deviceId else { return nil }
        return viewModel.drawerAgentErrors[agentID]
    }

    private var defaultModelSubtitle: String? {
        if let device, let input = catalogItem?.defaultInput,
           let ref = input.modelRef, let version = input.modelVersion,
           let model = viewModel.availableModels(on: device).first(where: { $0.modelRef == ref && $0.version == version }) {
            return model.displayName
        }
        if let label = catalogItem?.defaultModelLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            return label
        }
        return nil
    }

    private var subtitleLine: String {
        var parts: [String] = []
        if let model = defaultModelSubtitle {
            parts.append(model)
        } else {
            parts.append(L10n.text(isDefaultAgent ? "drawer.agent.defaultRole" : "agentSpace.customRole"))
        }
        if let device {
            let name = device.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
            if !name.isEmpty { parts.append(name) }
        }
        return parts.joined(separator: " · ")
    }

    private var inlineModelAction: HomeQuickAction {
        let presentation = device.map { viewModel.createModelPresentation(on: $0) } ?? .unavailable
        let displayedModel = presentation.resolution?.model
        let modelTitle: String
        let needsModelSelection: Bool
        switch presentation {
        case .model(let resolution):
            modelTitle = resolution.model.displayName
            needsModelSelection = false
        case .loading:
            modelTitle = L10n.text("cloud.picker.loadingChip")
            needsModelSelection = false
        case .selectModel:
            modelTitle = L10n.source("选择模型")
            needsModelSelection = true
        case .unavailable:
            modelTitle = L10n.source("模型信息暂不可用")
            needsModelSelection = false
        }
        return HomeQuickAction(
            modelIconIdentity: displayedModel
                .map { ModelIconIdentity(name: $0.displayName, provider: $0.providerLabel, modelID: $0.modelId) },
            isCustomModel: displayedModel?.source == .custom,
            id: "model",
            title: modelTitle,
            icon: .deepSeek,
            showsNotification: needsModelSelection
        )
    }

    private func isSessionNeedsAttention(_ session: RemoteSessionSummary) -> Bool {
        let activity = viewModel.drawerTaskActivity(session)
        guard let run = activity.session.run, !run.runId.isEmpty,
              RemoteDecimalString.normalized(run.statusVersion) != nil else { return false }
        return ["waiting_user", "waiting_approval", "waiting_local"].contains(run.status)
    }

    private func isSessionInFlight(_ session: RemoteSessionSummary, at now: Date = Date()) -> Bool {
        guard !isSessionNeedsAttention(session) else { return false }
        let activity = viewModel.drawerTaskActivity(session)
        let updatedAt = activity.lastProgressAt ?? RemoteCommandDate.date(activity.session.updatedAt)
        if activity.isPendingExecution && RemoteSessionLoadingPolicy.isLoading(
            status: "starting", finishedAt: nil, updatedAt: updatedAt, now: now
        ) { return true }
        if let run = activity.session.run, !run.runId.isEmpty,
           RemoteDecimalString.normalized(run.statusVersion) != nil {
            return RemoteSessionLoadingPolicy.isLoading(
                status: run.status, finishedAt: run.finishedAt, updatedAt: updatedAt, now: now
            )
        }
        return false
    }

    private var nextTaskStatusExpiration: Date? {
        let now = Date()
        guard isActive else { return nil }
        let expirations = agentSessions.compactMap { session -> Date? in
            guard isSessionInFlight(session, at: now) else { return nil }
            let activity = viewModel.drawerTaskActivity(session)
            let progress = activity.lastProgressAt ?? RemoteCommandDate.date(activity.session.updatedAt)
            return progress?.addingTimeInterval(RemoteSessionLoadingPolicy.inactivityTimeout)
        }
        return expirations.min()
    }

    private func groupedSessions(at now: Date) -> [(bucket: DrawerTimelineBucket, sessions: [RemoteSessionSummary])] {
        var buckets: [DrawerTimelineBucket: [RemoteSessionSummary]] = [:]
        for session in agentSessions {
            let activity = viewModel.drawerTaskActivity(session)
            let updatedAt = activity.displayUpdatedAt
            let isActiveTask = isSessionNeedsAttention(session) || isSessionInFlight(session, at: now)
            let bucket = DrawerTimelineBucket.classify(
                updatedAt: updatedAt,
                isActive: isActiveTask,
                now: now
            )
            buckets[bucket, default: []].append(session)
        }
        return DrawerTimelineBucket.allCases.compactMap { bucket in
            guard let items = buckets[bucket], !items.isEmpty else { return nil }
            return (bucket: bucket, sessions: items)
        }
    }

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 20) {
                        heroHeader
                        let expiration = nextTaskStatusExpiration
                        tasksSection(at: max(Date(), lastTaskStatusRefresh))
                            .task(id: expiration) {
                                guard let expiration else { return }
                                let delay = max(0, expiration.timeIntervalSinceNow)
                                do {
                                    try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                                } catch { return }
                                lastTaskStatusRefresh = max(Date(), expiration)
                            }
                    }
                    .padding(.horizontal, LobsterTheme.Spacing.large)
                    .padding(.top, 8)
                    .padding(.bottom, 24)
                    .frame(maxWidth: duo ? 760 : LobsterTheme.Metrics.contentWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .modifier(HomeKeyboardDismissArea())

                VStack(spacing: 0) {
                    if !canCreateTasks {
                        let desktopBlocked = !viewModel.homeDesktopAvailability.canSendTask
                        HStack(alignment: .center, spacing: 8) {
                            HStack(alignment: .top, spacing: 6) {
                                LobsterIcon(.infoCircle, size: 13)
                                    .padding(.top, 2)
                                    .accessibilityHidden(true)
                                Text(desktopBlocked
                                     ? (agentSpaceLockedPlaceholder ?? L10n.text("home.desktopStatus.unavailable.title"))
                                     : (createAvailability.bannerMessage ?? L10n.text("agentSpace.cannotCreate")))
                                    .lobsterFont(.caption)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .foregroundColor(LobsterTheme.Colors.catalogWarning)
                            .frame(maxWidth: .infinity, alignment: .leading)

                            if let device {
                                let refreshing = desktopBlocked
                                    ? viewModel.isRefreshingDesktopStatus
                                    : viewModel.loadingAgentCatalogDeviceIds.contains(device.deviceId)
                                Button {
                                    LobsterHaptics.play(.selectionChanged)
                                    if desktopBlocked {
                                        viewModel.refreshDesktopStatus(for: device.deviceId)
                                    } else {
                                        viewModel.refreshAgents(on: device)
                                    }
                                } label: {
                                    Text(L10n.text(desktopBlocked
                                        ? "home.desktopStatus.action.retry"
                                        : "agentAvailability.action.refresh"))
                                        .lobsterFont(size: 12, weight: .medium)
                                        .foregroundColor(LobsterTheme.Colors.primaryText)
                                        .padding(.horizontal, 10)
                                        .frame(minHeight: 28)
                                        .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                                        .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                                }
                                .buttonStyle(LobsterScalePressStyle())
                                .disabled(refreshing)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.top, 8)
                        .padding(.bottom, 4)
                    }

                    TaskComposer(
                        draft: $draft,
                        placeholder: L10n.text("agentSpace.composer.placeholder", agentName),
                        voiceInput: voiceInput,
                        attachments: $attachments,
                        canSend: canCreateTasks && activeAttachmentPicker != .file && !preparingAttachments && !viewModel.isSubmittingCommand,
                        canStartVoiceInput: canCreateTasks && !preparingAttachments && !viewModel.isSubmittingCommand,
                        onEditingEnded: {},
                        toggleAttachmentMenu: toggleAttachmentMenu,
                        submitRemoteTask: submitTask,
                        stopControl: nil,
                        analyticsPage: "agent_space",
                        inlineModelChip: canCreateTasks ? AnyView(modelChip) : nil,
                        inputLockedPlaceholder: agentSpaceLockedPlaceholder
                    )
                    .disabled(isAttachmentMenuPresented || (!canCreateTasks && agentSpaceLockedPlaceholder == nil))
                    .padding(.top, 6)
                    ComposerGenerationNotice(showsNotice: false)
                        .modifier(HomeKeyboardDismissArea())
                }
                .background(
                    LobsterTheme.Colors.surface
                        .ignoresSafeArea(edges: .bottom)
                )
                .overlay(alignment: .top) {
                    Rectangle()
                        .fill(LobsterTheme.Colors.subtleBorder)
                        .frame(height: 0.5)
                        .allowsHitTesting(false)
                }
            }
            .lobsterReadingWidth()
            .lobsterTopBar { topHeader }
            .lobsterDuoPageInset()
            .allowsHitTesting(!isAttachmentMenuPresented)
            .accessibilityElement(children: .contain)
            .accessibilityHidden(isAttachmentMenuPresented)
            .overlay(attachmentMenuOverlay, alignment: .bottomLeading)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(
                LobsterTheme.Colors.groupedCanvas
                    .contentShape(Rectangle())
                    .onTapGesture { Keyboard.dismiss(source: .backgroundTapped) }
                    .ignoresSafeArea()
            )
            .background(
                AttachmentPickerPresenter(
                    picker: $activeAttachmentPicker,
                    photoSelectionLimit: remainingImageSlots,
                    addImages: addImages,
                    addFile: { attachments.append($0) },
                    reportError: reportAttachmentError
                )
                .frame(width: 0, height: 0)
            )
            .lobsterNotice(title: attachmentErrorTitle, message: $attachmentErrorMessage)
            .sheet(isPresented: $isModelPickerPresented) {
                if let device {
                    HomeRemoteModelPicker(
                        viewModel: viewModel,
                        device: device,
                        dismiss: { isModelPickerPresented = false }
                    )
                }
            }
            .frame(
                width: geometry.size.width,
                height: max(0, geometry.size.height - keyboardOverlap(in: geometry)),
                alignment: .top
            )
            .environment(\.composerViewportHeight, max(0, geometry.size.height - keyboardOverlap(in: geometry)))
            .environment(
                \.composerNoticeBottomSafeArea,
                keyboardOverlap(in: geometry) > 0 ? 0 : geometry.safeAreaInsets.bottom
            )
        }
        .onAppear {
            if let device {
                viewModel.selectAgent(agentID, on: device, entry: "agent_space")
                viewModel.openAgentSpaceSessions(agentID)
            }
        }
        .onChange(of: agentID) { nextAgentID in
            draft = ""
            attachments = []
            pendingSubmission = nil
            preparingAttachments = false
            isAttachmentMenuPresented = false
            if activeAttachmentPicker == .file { activeAttachmentPicker = nil }
            composerGeneration += 1
            if let device {
                viewModel.selectAgent(nextAgentID, on: device, entry: "agent_space")
                viewModel.openAgentSpaceSessions(nextAgentID)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) {
            updateKeyboardFrame(from: $0)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { notification in
            updateKeyboardFrame(.null, duration: ComposerKeyboardAnimation.duration(from: notification))
        }
        .onReceive(viewModel.$pendingCommands) { commands in
            guard let submitted = pendingSubmission,
                  let command = commands[submitted.commandId], command.status.isTerminal else { return }
            if (command.status == .rejected || command.status == .expired) && draft.isEmpty {
                draft = submitted.text
            }
            pendingSubmission = nil
        }
    }

    private var topHeader: some View {
        let locationBadge = ExecutionLocationIndicator.badge(isCloud: false, device: device)
        let deviceTitle: String = {
            let name = (device?.displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? L10n.source("选择工作空间") : name
        }()
        return HStack(spacing: LobsterTheme.Spacing.small) {
            AppDrawerButton(action: openDrawer)
            Spacer(minLength: 4)
            Button {
                Keyboard.dismiss(source: .quickActionSelected)
                guard !preparingAttachments, pendingSubmission == nil, !viewModel.isSubmittingCommand else { return }
                LobsterHaptics.play(.selectionChanged)
                openDevices()
            } label: {
                HStack(spacing: 7) {
                    ExecutionLocationIndicator(
                        isCloud: false,
                        badge: locationBadge,
                        size: 15,
                        iconColor: LobsterTheme.Colors.secondaryText
                    )
                    Text(deviceTitle)
                        .lobsterFont(.cardTitle)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                }
                .padding(.horizontal, 14)
                .frame(height: 38)
                .lobsterGlassControl(in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Capsule())
            }
            .buttonStyle(LobsterScalePressStyle())
            .accessibilityIdentifier("agentSpace.deviceSwitcher")

            Spacer(minLength: 4)

            Spacer().frame(width: LobsterTheme.Metrics.iconButton)
        }
        .frame(height: duo && !dockedKeyboardFrame.isNull ? 44 : HomeVisualMetrics.headerHeight)
        .padding(.horizontal, LobsterTheme.Spacing.large)
    }

    private var heroHeader: some View {
        VStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [
                                (isDefaultAgent
                                 ? LobsterTheme.Colors.primaryText.opacity(0.06)
                                 : LobsterTheme.Colors.accent.opacity(0.14)),
                                Color.clear
                            ],
                            center: .center,
                            startRadius: 8,
                            endRadius: 42
                        )
                    )
                    .frame(width: 80, height: 80)
                    .accessibilityHidden(true)

                AgentAvatarIcon(icon: agentIcon, size: 52, isMainAgent: isDefaultAgent)
            }

            VStack(spacing: 5) {
                Text(agentName)
                    .lobsterFont(size: 22, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .accessibilityAddTraits(.isHeader)
                    .accessibilityIdentifier("agentSpace.title")

                Text(subtitleLine)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }

            if showsPinToggle {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                        togglePin()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: isPinned ? "pin.fill" : "pin")
                            .font(.system(size: 12.5, weight: .semibold))
                            .rotationEffect(.degrees(isPinned ? 35 : 0))
                        Text(L10n.text(isPinned ? "agentSpace.pinned" : "agentSpace.pin"))
                            .lobsterFont(size: 13, weight: .medium)
                    }
                    .foregroundColor(isPinned ? LobsterTheme.Colors.accent : LobsterTheme.Colors.primaryText)
                    .padding(.horizontal, 14)
                    .frame(height: 34)
                    .background(
                        Capsule().fill(isPinned
                                       ? LobsterTheme.Colors.accent.opacity(0.12)
                                       : LobsterTheme.Colors.elevatedSurface)
                    )
                    .overlay(
                        Capsule().strokeBorder(isPinned
                                               ? LobsterTheme.Colors.accent.opacity(0.28)
                                               : LobsterTheme.Colors.subtleBorder,
                                               lineWidth: 0.75)
                    )
                }
                .buttonStyle(LobsterScalePressStyle())
                .accessibilityIdentifier("agentSpace.pinToggle")
                .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
        .padding(.bottom, 4)
    }

    private func tasksSection(at now: Date) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(L10n.text("agentSpace.tasksTitle"))
                    .lobsterFont(size: 12.5, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if isLoadingSessions {
                    LobsterActivityIndicator()
                        .scaleEffect(0.8)
                } else {
                    Button {
                        LobsterHaptics.play(.selectionChanged)
                        viewModel.openAgentSpaceSessions(agentID, forceRefresh: true)
                    } label: {
                        LobsterIcon(.refresh, size: 13.5)
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                            .frame(width: 32, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(HomeRecentTaskButtonStyle())
                    .accessibilityLabel(Text(L10n.source("刷新")))
                }
            }
            .padding(.horizontal, 4)

            if agentSessions.isEmpty {
                if isLoadingSessions && !hasLoadedSessions {
                    VStack(spacing: 0) {
                        ForEach(0..<3, id: \.self) { index in
                            VStack(alignment: .leading, spacing: 8) {
                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    .fill(LobsterTheme.Colors.secondarySurface)
                                    .frame(height: 15)
                                    .frame(maxWidth: index == 1 ? 180 : 230)
                                RoundedRectangle(cornerRadius: 5, style: .continuous)
                                    .fill(LobsterTheme.Colors.secondarySurface.opacity(0.75))
                                    .frame(height: 12)
                                    .frame(maxWidth: 140)
                            }
                            .frame(maxWidth: .infinity, minHeight: 62, alignment: .leading)
                            .padding(.horizontal, 16)
                            if index < 2 {
                                Rectangle()
                                    .fill(LobsterTheme.Colors.separator)
                                    .frame(height: 0.5)
                                    .padding(.leading, 16)
                            }
                        }
                    }
                    .background(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LobsterTheme.Colors.elevatedSurface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    )
                } else if let error = sessionsError {
                    VStack(spacing: 12) {
                        Text(error)
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .multilineTextAlignment(.center)
                        Button {
                            LobsterHaptics.play(.primaryAction)
                            viewModel.openAgentSpaceSessions(agentID, forceRefresh: true)
                        } label: {
                            Text(L10n.text("drawer.agent.retry"))
                                .lobsterFont(.emphasis)
                                .foregroundColor(LobsterTheme.Colors.primaryText)
                                .padding(.horizontal, 18)
                                .frame(height: 36)
                                .background(Capsule().fill(LobsterTheme.Colors.secondarySurface))
                        }
                        .buttonStyle(LobsterScalePressStyle())
                    }
                    .padding(24)
                    .frame(maxWidth: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LobsterTheme.Colors.elevatedSurface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    )
                } else {
                    VStack(spacing: 10) {
                        LobsterIcon(.messages, size: 22)
                            .foregroundColor(LobsterTheme.Colors.supportingIcon)
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(LobsterTheme.Colors.secondarySurface))
                            .accessibilityHidden(true)
                        Text(L10n.text("agentSpace.empty.title", agentName))
                            .lobsterFont(size: 15, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .multilineTextAlignment(.center)
                        Text(L10n.text("agentSpace.empty.subtitle"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .multilineTextAlignment(.center)
                    }
                    .padding(.horizontal, 24)
                    .padding(.vertical, 28)
                    .frame(maxWidth: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LobsterTheme.Colors.elevatedSurface)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    )
                }
            } else {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(groupedSessions(at: now), id: \.bucket) { group in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L10n.text(group.bucket.localizationKey))
                                .lobsterFont(size: 11.5, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.tertiaryText)
                                .padding(.horizontal, 6)
                                .accessibilityAddTraits(.isHeader)

                            VStack(spacing: 0) {
                                ForEach(group.sessions) { session in
                                    let row = agentTaskRow(session, at: now)
                                    Button {
                                        Keyboard.dismiss(source: .quickActionSelected)
                                        LobsterHaptics.play(.primaryAction)
                                        openSession(session)
                                    } label: {
                                        row
                                    }
                                    .buttonStyle(RemoteSessionListButtonStyle(
                                        target: .computer(session),
                                        cornerRadius: 14,
                                        menuLeadingOffset: 16,
                                        preview: AnyView(row)
                                    ))
                                    .accessibilityIdentifier("agentSpace.session.\(session.sessionId)")

                                    if session.sessionId != group.sessions.last?.sessionId {
                                        Rectangle()
                                            .fill(LobsterTheme.Colors.separator)
                                            .frame(height: 0.5)
                                            .padding(.leading, 16)
                                    }
                                }
                            }
                            .background(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .fill(LobsterTheme.Colors.elevatedSurface)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                                    .allowsHitTesting(false)
                            )
                        }
                    }

                    if hasMoreSessions || sessionsError != nil {
                        Button {
                            LobsterHaptics.play(.selectionChanged)
                            viewModel.loadMoreAgentSpaceSessions(agentID)
                        } label: {
                            HStack(spacing: 8) {
                                if isLoadingSessions && hasLoadedSessions {
                                    LobsterActivityIndicator()
                                }
                                Text(L10n.text(sessionsError != nil ? "drawer.agent.retry" : "agentSpace.loadMore"))
                                    .lobsterFont(size: 14, weight: .medium)
                            }
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .fill(LobsterTheme.Colors.elevatedSurface)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                            )
                            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(HomeRecentTaskButtonStyle())
                        .disabled(isLoadingSessions)
                        .accessibilityIdentifier("agentSpace.loadMore")
                    }
                }
            }
        }
    }

    private func agentTaskRow(_ session: RemoteSessionSummary, at now: Date) -> some View {
        let activity = viewModel.drawerTaskActivity(session)
        let updatedAt = activity.displayUpdatedAt
        let relativeTime = updatedAt.map { DrawerRelativeTimeToken.resolve(from: $0).localizedLabel }
        let needsAttention = isSessionNeedsAttention(session)
        let isInProgress = isSessionInFlight(session, at: now)
        let failed = viewModel.failedUnreadSessionIDs.contains(session.sessionId) && !isInProgress && !needsAttention
        let unread = viewModel.completedUnreadSessionIDs.contains(session.sessionId) && !isInProgress && !needsAttention && !failed
        let hasStatusIndicator = needsAttention || isInProgress || failed || unread
        let previewText = cleanPreview(session.preview, title: session.title)
        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(session.displayTitle)
                    .lobsterFont(size: 15, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .sessionForkIndicator(session.isForked)
                if !previewText.isEmpty {
                    Text(previewText)
                        .lobsterFont(size: 13, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: 6) {
                if hasStatusIndicator {
                    DrawerTaskStatusIcon(
                        loading: isInProgress,
                        needsAttention: needsAttention,
                        failed: failed,
                        unread: unread,
                        isActive: isActive,
                        statusLabel: needsAttention
                            ? L10n.text("drawer.status.pendingConfirmation")
                            : (isInProgress
                                ? L10n.text("drawer.status.running")
                                : (failed
                                    ? L10n.source(activity.session.statusPresentation?.title ?? "执行失败")
                                    : L10n.text("remote.session.completed_unread")))
                    )
                    .fixedSize()
                } else if let relativeTime, !sizeCategory.isAccessibilityCategory {
                    Text(relativeTime)
                        .lobsterFont(size: 12, weight: .regular)
                        .monospacedDigit()
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .lineLimit(1)
                }
                LobsterIcon(.chevronRight, size: 13)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 13)
        .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
        .contentShape(Rectangle())
    }

    private func cleanPreview(_ preview: String, title: String) -> String {
        let cleaned = preview
            .replacingOccurrences(of: "**", with: "")
            .replacingOccurrences(of: "__", with: "")
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
        let normalizedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return cleaned == normalizedTitle ? "" : cleaned
    }

    private var modelChip: some View {
        let action = inlineModelAction
        return Button {
            Keyboard.dismiss(source: .quickActionSelected)
            if let device, viewModel.supportsInputV2(on: device, purpose: .createSession) {
                AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "agent_space"])
                isModelPickerPresented = true
            } else if let device {
                if device.isSyncOnly {
                    viewModel.refreshDeviceCapabilities(for: device.deviceId, notifyIfStillSyncOnly: false)
                    reportAttachmentError(
                        title: L10n.text("remote.syncOnly.controlNotice.title"),
                        message: viewModel.inputMetadataStatus(on: device, purpose: .createSession)
                            ?? L10n.source("模型目录仍在同步，请稍后重试。")
                    )
                } else if !viewModel.isLoadingCreateModelMetadata(on: device) {
                    viewModel.refreshAgents(on: device)
                    viewModel.refreshInputMetadata(on: device)
                    reportAttachmentError(
                        title: L10n.source("模型信息暂不可用"),
                        message: viewModel.inputMetadataStatus(on: device, purpose: .createSession)
                            ?? L10n.source("模型目录仍在同步，请稍后重试。")
                    )
                }
            } else {
                reportAttachmentError(
                    title: L10n.source("尚未连接电脑"),
                    message: L10n.source("请先连接并选择一台电脑。")
                )
            }
        } label: {
            ComposerInlineChip(
                title: action.title,
                icon: action.icon.iconName,
                modelIconIdentity: action.modelIconIdentity,
                showsNotification: action.showsNotification,
                isCustomModel: action.isCustomModel
            )
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityIdentifier("agentSpace.model")
    }

    private var attachmentMenuOverlay: some View {
        AttachmentMenuOverlay(
            isPresented: isAttachmentMenuPresented,
            selection: openAttachmentPicker,
            dismiss: { isAttachmentMenuPresented = false }
        )
    }

    private var remainingImageSlots: Int {
        let count = attachments.lazy.filter {
            if case .image = $0 { return true }
            return false
        }.count
        return max(0, HomeAttachmentPolicy.maximumImageCount - count)
    }

    private func toggleAttachmentMenu() {
        Keyboard.dismiss(source: .attachmentSelected)
        isAttachmentMenuPresented.toggle()
    }

    private func openAttachmentPicker(_ picker: HomeAttachmentPicker) {
        isAttachmentMenuPresented = false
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
        AppAnalytics.record(.file, [.operation: "pick", .page: "agent_space", .resourceSource: picker.logValue])
        DispatchQueue.main.async { activeAttachmentPicker = picker }
    }

    private func addImages(_ images: [UIImage]) {
        attachments.append(contentsOf: images.prefix(remainingImageSlots).map { .image(id: UUID(), image: $0) })
    }

    private func reportAttachmentError(title: String = L10n.source("无法添加附件"), message: String) {
        attachmentErrorTitle = title
        attachmentErrorMessage = message
    }

    private func submitTask(_ text: String, hasAttachments: Bool, analytics: AnalyticsOperation) -> Bool {
        guard viewModel.isNetworkAvailable else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "network_offline"])
            reportAttachmentError(
                title: L10n.source("任务未提交"),
                message: L10n.source("网络未连接，请检查网络连接后重试。")
            )
            return false
        }
        guard let device else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "no_device"])
            reportAttachmentError(
                title: L10n.source("任务未提交"),
                message: L10n.source("请先连接并选择一台可远程控制的电脑。")
            )
            return false
        }
        guard device.connectionStatus == "online" else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "device_offline"])
            reportAttachmentError(
                title: L10n.source("任务未提交"),
                message: L10n.source("电脑未连接，请确认电脑在线并重新连接后重试。")
            )
            return false
        }
        guard !device.isSyncOnly else {
            analytics.record(stage: "local_result", outcome: "blocked", fields: [.reasonCode: "sync_only"])
            reportAttachmentError(
                title: L10n.text("remote.syncOnly.controlNotice.title"),
                message: L10n.text("remote.syncOnly.createGuide")
            )
            return false
        }
        let submittedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !submittedText.isEmpty || hasAttachments else { return false }
        guard !preparingAttachments else { return false }
        viewModel.selectAgent(agentID, on: device, entry: "agent_space")
        let selectedAttachments = attachments
        let submittedAttachmentIds = Set(selectedAttachments.map(\.id))
        let generation = composerGeneration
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
            return startTask(analytics: analytics, on: device, text: submittedText, uploads: [], attachmentIds: [], generation: generation)
        }
        preparingAttachments = true
        DispatchQueue.global(qos: .userInitiated).async {
            var staged: [RemoteUploadAttachment] = []
            let result: Result<[RemoteUploadAttachment], Error>
            do {
                for item in selectedAttachments { staged.append(try item.remoteUpload()) }
                result = .success(staged)
            } catch {
                staged.forEach { $0.cleanup() }
                result = .failure(error)
            }
            DispatchQueue.main.async {
                guard composerGeneration == generation else {
                    if case .success(let uploads) = result { uploads.forEach { $0.cleanup() } }
                    return
                }
                preparingAttachments = false
                switch result {
                case .failure(let error):
                    reportAttachmentError(title: L10n.source("无法读取附件"), message: error.localizedDescription)
                case .success(let uploads):
                    guard Set(attachments.map(\.id)).isSuperset(of: submittedAttachmentIds) else {
                        uploads.forEach { $0.cleanup() }
                        reportAttachmentError(
                            title: L10n.source("附件已变化"),
                            message: L10n.source("请确认当前附件后重新发送。")
                        )
                        return
                    }
                    if !startTask(analytics: analytics, on: device, text: submittedText, uploads: uploads,
                                  attachmentIds: submittedAttachmentIds, generation: generation) {
                        uploads.forEach { $0.cleanup() }
                    }
                }
            }
        }
        return true
    }

    private func startTask(
        analytics: AnalyticsOperation, on device: RemoteDesktopDevice,
        text: String,
        uploads: [RemoteUploadAttachment],
        attachmentIds: Set<UUID>,
        generation: Int
    ) -> Bool {
        let started = viewModel.createSession(
            on: device,
            text: text,
            attachments: uploads, analytics: analytics,
            onAccepted: { command in
                guard composerGeneration == generation else { return }
                pendingSubmission = command.status.isTerminal ? nil : (command.commandId, text)
                if draft.trimmingCharacters(in: .whitespacesAndNewlines) == text {
                    draft = ""
                }
                attachments.removeAll { attachmentIds.contains($0.id) }
            },
            onError: { message in
                guard composerGeneration == generation else { return }
                pendingSubmission = nil
                reportAttachmentError(title: L10n.source("任务未提交"), message: message)
            }
        )
        if !started {
            guard composerGeneration == generation else { return false }
            pendingSubmission = nil
            reportAttachmentError(
                title: L10n.source("任务未提交"),
                message: viewModel.errorMessage ?? L10n.source("请刷新电脑和 Agent 状态后重试。")
            )
        }
        return started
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

struct HomeDeviceButton: View {
    var cloudSelected = false
    let device: RemoteDesktopDevice?
    let typography: LobsterTypography
    let color: Color
    let action: () -> Void

    private var displayTitle: String {
        if cloudSelected { return L10n.text("cloud.target.title") }
        guard let device = device else { return L10n.source("暂无设备") }
        let trimmedTitle = device.displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmedTitle.isEmpty ? L10n.source("未命名电脑") : trimmedTitle
    }

    private var isOnline: Bool { device?.connectionStatus == "online" }

    private var accessibilityStatus: String {
        if cloudSelected { return L10n.text("cloud.target.title") }
        guard let device = device else { return "" }
        switch device.connectionStatus {
        case "online": return L10n.source("在线")
        case "offline": return L10n.source("电脑离线")
        default: return L10n.source("状态未知")
        }
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if cloudSelected { Image(systemName: "cloud") } else { LobsterIcon(.computer, size: 18)
                    .fixedSize()
                    .overlay(alignment: .topTrailing) {
                        Circle()
                            .fill(isOnline ? LobsterTheme.Colors.statusOnline : LobsterTheme.Colors.secondaryText)
                            .frame(width: 6, height: 6)
                            .overlay(Circle().stroke(LobsterTheme.Colors.homeAuxiliarySurface, lineWidth: 1.5))
                            .offset(x: 2, y: -2)
                    }
                    .accessibilityHidden(true)
                }
                Text(displayTitle)
                    .lobsterFont(typography)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: true)
                LobsterIcon(.chevronDown, size: 13)
                    .fixedSize()
            }
            .foregroundColor(color)
            .padding(.horizontal, LobsterTheme.Spacing.medium)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(LobsterTheme.Colors.homeAuxiliarySurface)
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(HomeRecentTaskButtonStyle())
        .accessibility(label: Text(displayTitle))
        .accessibility(value: Text(accessibilityStatus))
        .accessibility(hint: Text(L10n.source("选择设备")))
        .accessibilityIdentifier("home.deviceSwitcher")
    }
}
