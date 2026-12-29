import ImageIO
import SwiftUI
import Toaster

extension CloudCatalog.Model {
    var iconIdentity: ModelIconIdentity {
        ModelIconIdentity(name: displayName, modelID: modelRef)
    }

    @MainActor func pickerPricing(from store: ModelPricingStore) -> ModelPickerPricing? {
        if presetId != nil {
            return ModelPickerPricing(limitedFree: false, subscriptionPriority: false, multiplier: costMultiplier)
        }
        return store.pickerMetadata(modelID: modelRef, isSubscription: true)
    }
}

struct CloudModelPickerRows<Choice: View>: View {
    let models: [CloudCatalog.Model]
    let unavailable: [CloudCatalog.UnavailablePreset]
    @ViewBuilder let choice: (CloudCatalog.Model) -> Choice

    var body: some View {
        let entries = CloudCatalog.PickerEntry.ordered(models, unavailable: unavailable)
        ForEach(entries) { entry in
            switch entry {
            case .available(let model): choice(model)
            case .unavailable(let preset):
                VStack(alignment: .leading, spacing: 3) {
                    Text(preset.displayName)
                    Text(preset.reason).font(.footnote)
                }
                .foregroundColor(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.vertical, 6)
                .accessibilityElement(children: .combine)
            }
            if entry.id != entries.last?.id { ModelPickerFlatDivider() }
        }
    }
}

struct CloudTaskRows: View {
    @ObservedObject var cloud: CloudWorkspace
    let selectedID: String?
    var isActive = true
    var showsSectionHeader = false
    let select: (CloudTaskSummary) -> Void

    @ScaledMetric(relativeTo: .body) private var groupIconSize: CGFloat = 36
    private var leadingSlotWidth: CGFloat { min(groupIconSize, 48) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if showsSectionHeader {
                sectionHeader
            }
            if cloud.tasks.isEmpty && cloud.listCursor == nil {
                Spacer(minLength: LobsterTheme.Spacing.large)
                emptyState
                Spacer(minLength: LobsterTheme.Spacing.large)
            } else {
                VStack(alignment: .leading, spacing: 2) {
                    DrawerHistoryRows(items: cloud.tasks, bucket: timelineBucket, row: taskRow)
                    if let error = cloud.listError {
                        VStack(alignment: .leading, spacing: LobsterTheme.Spacing.xSmall) {
                            Text(error)
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .padding(.leading, 10)
                                .padding(.top, LobsterTheme.Spacing.xSmall)
                            TaskListPageButton(title: L10n.source("重试"), isLoading: cloud.listLoading,
                                               leadingInset: 10, action: {
                                                   AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_drawer"])
                                                   cloud.retryTaskList()
                                               })
                        }
                    } else if cloud.listCursor != nil {
                        TaskListPageButton(title: L10n.text("drawer.timeline.showMore"), isLoading: cloud.isLoadingMoreTasks,
                                           leadingInset: 10) {
                                               AppAnalytics.record(.history, [.operation: "load_more", .page: "cloud_drawer"])
                                               cloud.loadTasks(more: true)
                                           }
                            .disabled(cloud.listLoading)
                            .accessibilityIdentifier("drawer.timeline.showMore")
                    }
                }
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    private func timelineBucket(for task: CloudTaskSummary, now: Date) -> DrawerTimelineBucket {
        let date = task.updatedAt.flatMap(RemoteISO8601.date)
        let activeWithoutDate = date == nil && (task.run?.needsAttention == true || task.run?.isRunning == true)
        return DrawerTimelineBucket.classify(updatedAt: date, isActive: activeWithoutDate, now: now)
    }

    private func taskRow(_ task: CloudTaskSummary) -> some View {
        let selected = selectedID == task.id
        let status = task.run?.status.lowercased()
        let needsAttention = task.run?.needsAttention == true
        let loading = task.run?.isRunning == true
        let row = DrawerTimelineRowLabel(title: task.title, selected: selected, isScheduledTask: task.isScheduledTask) {
            DrawerTaskStatusIcon(
                loading: loading, needsAttention: needsAttention, unread: false, isActive: isActive,
                statusLabel: needsAttention
                    ? L10n.text("drawer.status.pendingConfirmation")
                    : (loading ? L10n.text("drawer.status.running") : (status.flatMap(CloudTaskDetailView.statusLabel) ?? L10n.source("状态待确认"))),
                leadingSpacing: 8
            )
        }
        return Button {
            if !selected { LobsterHaptics.play(.primaryAction) }
            select(task)
        } label: { row }
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .buttonStyle(RemoteSessionListButtonStyle(target: .cloud(id: task.id, version: task.version, title: task.title),
                                                  cornerRadius: 11, menuLeadingOffset: 10, preview: AnyView(row)))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("drawer.cloudTask." + task.id)
    }

    private var sectionHeader: some View {
        DrawerTaskGroupLabel(title: L10n.text("cloud.history.title")) {
            ExecutionLocationIcon(isCloud: true, size: leadingSlotWidth * 0.50)
                .foregroundColor(LobsterTheme.Colors.supportingIcon)
                .frame(width: leadingSlotWidth, height: leadingSlotWidth)
                .background(Circle().fill(LobsterTheme.Colors.drawerDockIconBadgeSurface))
                .accessibilityHidden(true)
        } accessory: {
            EmptyView()
        }
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var emptyState: some View {
        VStack(spacing: LobsterTheme.Spacing.medium) {
            if let error = cloud.listError {
                LobsterIcon(.alertCircle, size: 22)
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 44, height: 44)
                    .background(LobsterTheme.Colors.homeAuxiliarySurface)
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                    .accessibilityHidden(true)
                Text(error)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Button(action: {
                    AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_drawer"])
                    cloud.retryTaskList()
                }) {
                    HStack(spacing: 6) {
                        if cloud.listLoading {
                            LobsterActivityIndicator().accessibilityHidden(true)
                        } else {
                            LobsterIcon(.refresh, size: 14).accessibilityHidden(true)
                        }
                        Text(L10n.source("重试"))
                            .lobsterFont(.emphasis)
                    }
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .background(LobsterTheme.Colors.homeAuxiliarySurface)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
                .disabled(cloud.listLoading)
            } else if cloud.listLoading && !cloud.hasLoadedTasks {
                HStack(spacing: LobsterTheme.Spacing.small) {
                    LobsterActivityIndicator()
                    Text(L10n.source("正在同步任务…"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                }
            } else if cloud.hasLoadedTasks {
                Image(systemName: "cloud")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 44, height: 44)
                    .background(LobsterTheme.Colors.homeAuxiliarySurface)
                    .clipShape(Circle())
                    .overlay(Circle().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                    .accessibilityHidden(true)
                VStack(spacing: 6) {
                    Text(L10n.text("cloud.history.empty"))
                        .lobsterFont(.emphasis)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("cloud.history.empty")
                    Text(L10n.text("drawer.cloud.emptySubtitle"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                        .lineSpacing(3)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, LobsterTheme.Spacing.large)
        .frame(maxWidth: .infinity)
    }
}

struct CloudHistoryList: View {
    @ObservedObject var cloud: CloudWorkspace
    let isActive: Bool
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var refreshing = false
    let select: (CloudTaskSummary) -> Void

    var body: some View {
        GeometryReader { geometry in
            List {
                if cloud.tasks.isEmpty && cloud.listCursor == nil {
                    Group {
                        if cloud.listLoading && !refreshing {
                            RemoteLoadingView(text: L10n.source("正在同步会话…"))
                        } else {
                            RemoteStateContent(icon: cloud.listError == nil ? .messages : .alertCircle,
                                title: cloud.listError == nil ? L10n.text("cloud.history.empty") : L10n.source("暂时无法加载会话"),
                                message: cloud.listError ?? L10n.text("cloud.history.emptySubtitle"),
                                retry: cloud.listError == nil ? nil : {
                                    AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_history"])
                                    cloud.retryTaskList()
                                })
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                    .listRowInsets(EdgeInsets()).listRowSeparator(.hidden)
                    .listRowBackground(LobsterTheme.Colors.surface)
                } else {
                    ForEach(cloud.tasks) { task in
                        Button { select(task) } label: {
                            TaskHistoryCard(title: task.title, preview: task.historyPreview) {
                                let status = task.run.flatMap { run in
                                    CloudTaskDetailView.statusLabel(run.status).map {
                                        RemoteSessionStatusPresentation(title: $0, tone: RemoteSessionStatusPresentation.run(run.status).tone)
                                    }
                                }
                                TaskHistoryMetadata(status: status, time: task.updatedAt.flatMap(RemoteISO8601.date)
                                    .map { RemoteSessionTimeFormatter.string(from: $0) })
                            }
                        }
                        .buttonStyle(RemoteSessionListButtonStyle())
                        .remoteSessionListRow().accessibilityIdentifier("history.cloudTask." + task.id)
                        .onAppear {
                            if cloud.tasks.suffix(3).contains(where: { $0.id == task.id }) { loadMoreIfVisible() }
                        }
                    }
                    if cloud.listError != nil || (cloud.listCursor != nil && !refreshing && (!cloud.listLoading || cloud.isLoadingMoreTasks)) {
                        HistoryPageFooter(showsRetry: cloud.listError != nil, retry: {
                            AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_history"])
                            cloud.retryTaskList()
                        }) {
                            HistoryPageLoadingLabel()
                                .task(id: isActive ? cloud.listCursor : nil) { loadMoreIfVisible() }
                        }
                    }
                }
            }
            .listStyle(.plain)
            .background(RemoteSeparatorlessListBackground())
            .refreshable { await refresh() }
            .accessibilityAction(named: Text(L10n.source("刷新远程会话"))) { Task { await refresh() } }
        }
        .frame(maxWidth: duo ? 760 : .infinity)
        .lobsterDuoPageInset()
    }

    private func loadMoreIfVisible() {
        guard isActive, cloud.browsingTaskHistory, !refreshing, cloud.listError == nil else { return }
        cloud.loadTasks(more: true)
    }

    @MainActor private func refresh() async {
        guard isActive, !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let needsFirstPage = !cloud.listLoading || cloud.isLoadingMoreTasks
        if cloud.listLoading { await waitForList() }
        guard needsFirstPage, cloud.browsingTaskHistory, !Task.isCancelled else { return }
        cloud.loadTasks()
        await waitForList()
    }

    @MainActor private func waitForList() async {
        for await loading in cloud.$listLoading.values {
            if !loading || Task.isCancelled { return }
        }
    }
}

struct CloudTaskSearchView: View {
    @ObservedObject var cloud: CloudWorkspace
    let isActive: Bool
    let back: () -> Void
    let select: (CloudTaskSummary) -> Void
    @State private var query = ""
    @State private var keyword = ""
    @State private var focused = false
    @State private var scrolled = false
    @Environment(\.lobsterDuoEnabled) private var duo

    var body: some View {
        let tokens = keyword.split(whereSeparator: \.isWhitespace).map(String.init)
        let results = cloud.tasks.filter { task in tokens.allSatisfy { task.title.localizedCaseInsensitiveContains($0) } }
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Color.clear.frame(height: 0).id("search.top")
                        .onAppear { scrolled = false }.onDisappear { scrolled = true }
                    if !results.isEmpty {
                        Text(L10n.text(tokens.isEmpty ? "search.recent" : "search.results"))
                            .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.top, 12).accessibilityAddTraits(.isHeader)
                    }
                    ForEach(results) { task in
                        Button {
                            focused = false
                            select(task)
                        } label: {
                            TaskSearchResultLabel(title: task.title,
                                subtitle: task.run.flatMap { CloudTaskDetailView.statusLabel($0.status) } ?? "",
                                timeText: task.updatedAt.flatMap(RemoteISO8601.date).map { RemoteSessionTimeFormatter.string(from: $0) },
                                displayedTokens: tokens)
                        }
                        .buttonStyle(TaskSearchRowStyle())
                        .accessibilityIdentifier("search.result." + task.id)
                    }
                    if let error = cloud.listError {
                        Text(error).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
                        TaskListPageButton(title: L10n.source("重试"), isLoading: cloud.listLoading, leadingInset: 0,
                                           action: {
                                               AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_search"])
                                               cloud.retryTaskList()
                                           })
                    } else if cloud.listCursor != nil {
                        Text(L10n.text("cloud.search.scope")).lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText).padding(.vertical, 8)
                        TaskListPageButton(title: L10n.text("cloud.history.more"), isLoading: cloud.listLoading,
                                           leadingInset: 0) {
                                               AppAnalytics.record(.history, [.operation: "load_more", .page: "cloud_search"])
                                               cloud.loadTasks(more: true)
                                           }.disabled(cloud.listLoading)
                    } else if results.isEmpty && !cloud.listLoading {
                        TaskSearchEmptyLabel(hasQuery: !tokens.isEmpty, emptyTitleKey: "cloud.history.empty")
                    }
                }.padding(.horizontal, 20)
            }
            .onChange(of: keyword) { _ in proxy.scrollTo("search.top", anchor: .top) }
            .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { _ in focused = false })
        }
        .lobsterTopBar {
            TaskSearchHeader(query: $query, focused: $focused, isActive: isActive, loading: cloud.listLoading,
                             hasScrolled: scrolled, back: back, changed: { text, marked in
                query = text
                if !marked { keyword = text }
            }, submit: {
                let displayedQuery = keyword
                keyword = query
                if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    var fields: [RLogField: String] = [.operation: "query", .page: "cloud_search"]
                    if displayedQuery == query { fields[.resultCount] = String(results.count) }
                    AppAnalytics.record(.search, fields)
                }
            }, clear: { query = ""; keyword = "" })

        }
        .frame(maxWidth: duo ? 760 : .infinity)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .onChange(of: isActive) { if !$0 { focused = false } }
    }
}

struct CloudTaskDetailView: View {
    @ObservedObject var cloud: CloudWorkspace
    var isActive = true
    let usesDrawer: Bool
    let leadingAction: () -> Void
    var scheduleTarget: String?
    var scheduleVisible = true
    var showSchedule: ((String) -> Void)?
    @State private var viewingLatest = false
    @State private var searchStopped = false
    @State private var searchBudget = 3
    @State private var seenCursors = Set<String>()
    @State private var foundResult = false
    @State private var snapshotIDs = Set<String>()

    private var readingEarlierRun: Bool {
        guard let scheduleTarget, !viewingLatest else { return false }
        return cloud.snapshot?.run?.id != scheduleTarget
    }
    @State private var followup = ""
    @State private var scheduleReviewRequest = 0
    @State private var voiceInput = VoiceInputController()
    @State private var showsAttachments = false
    @State private var files: [HomeAttachment] = []
    @State private var picker: HomeAttachmentPicker?
    @State private var draftID = UUID()
    @State private var submittedID: String?
    @State private var uploadStatus: String?
    @State private var attachmentError: String?
    @State private var explicitModel: CloudCatalog.Model?
    @State private var copiedMessageID: String?
    @State private var conversationShare: ConversationShareRequest?
    @State private var cardExport: ConversationPreparedArtifactExport?
    @State private var cardExportDirectory: URL?
    @State private var exportingArtifactID: String?
    @State private var showsTurnOptions = false
    private enum TaskAction: Equatable { case menu, artifacts, confirmDelete(version: String) }
    @State private var failedArtifactCursor: String?
    @State private var taskAction: TaskAction?
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var deferredQuestion: String?
    @State private var questionTime = Date()
    @State private var answerText = ""
    @State private var answerOptions = Set<String>()
    @State private var applicationActive = UIApplication.shared.applicationState == .active
    @State private var headerCompletionHighlighted = false
    @State private var liveBaselineTaskID: String?
    @State private var hasObservedLiveRun = false
    @State private var baselineAssistantMessageIDs: Set<String> = []
    @State private var liveBaselineMaxSeq: UInt64 = 0

    var body: some View {
        ConversationKeyboardViewport {
            VStack(spacing: 0) {
                if let task = cloud.openedTask {
                    taskContent(task)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .lobsterTopBar(obscuresContent: true) {
                            let rawTitle = (cloud.snapshot?.task.id == task.id ? cloud.snapshot?.task.title : nil) ?? task.title
                            let displayTitle = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                ? L10n.source("未命名会话")
                                : rawTitle
                            let activeSnapshot = cloud.snapshot?.task.id == task.id ? cloud.snapshot : nil
                            let headerActivity = Self.headerActivitySnapshot(for: activeSnapshot)
                            let headerStatus = headerActivity.phase.headerStatus(
                                completedHighlight: headerCompletionHighlighted
                            )
                            let subtitle = headerActivity.headerSubtitle(
                                completedHighlight: headerCompletionHighlighted,
                                idleFallback: L10n.text("cloud.target.title")
                            )
                            VStack(spacing: 0) {
                                HStack(spacing: 8) {
                                    if usesDrawer { AppDrawerButton(action: leadingAction) }
                                    else { LobsterNavigationBackButton(action: leadingAction) }
                                    Spacer(minLength: 4)
                                    ConversationHeaderPill(
                                        title: displayTitle,
                                        subtitle: subtitle,
                                        status: headerStatus,
                                        isVisible: isActive
                                    ) {
                                        ConversationActivityAvatarBadge(
                                            snapshot: headerActivity,
                                            isVisible: isActive,
                                            size: 28,
                                            onCompletionHighlightChange: { headerCompletionHighlighted = $0 }
                                        ) {
                                            ZStack {
                                                Circle()
                                                    .fill(LobsterTheme.Colors.accent.opacity(0.14))
                                                    .frame(width: 28, height: 28)
                                                Image(systemName: "cloud.fill")
                                                    .font(.system(size: 13, weight: .semibold))
                                                    .foregroundColor(LobsterTheme.Colors.accent)
                                            }
                                        }
                                        .id(task.id)
                                    }
                                    .accessibilityAddTraits(.isHeader)
                                    .accessibilityValue(Text(subtitle))
                                    Spacer(minLength: 4)
                                    if activeSnapshot != nil {
                                        ConversationMenuButton(disabled: cloud.transferring || uploadStatus != nil) {
                                            dismissConversationKeyboard()
                                            withAnimation(LobsterTheme.Motion.snappy) { taskAction = .menu }
                                        }
                                    } else {
                                        ConversationMenuButton(disabled: true) {}
                                    }
                                }
                                .padding(.horizontal, LobsterTheme.Spacing.large)
                                .padding(.top, 6).padding(.bottom, 8)
                            }
                        }
                    if let snapshot = cloud.snapshot, snapshot.task.id == task.id {
                        if readingEarlierRun {
                            scheduleNavigation(snapshot)
                        } else if snapshot.allowsComposing {
                            followupComposer(snapshot)
                        }
                    } else if cloud.detailLoading && task.allowsComposingPreview {
                        loadingComposerPlaceholder
                    }
                }
            }
            .lobsterReadingWidth()
            .lobsterDuoPageInset()
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
            .allowsHitTesting(!showsAttachments)
            .accessibilityElement(children: .contain)
            .accessibilityHidden(taskAction != nil || showsAttachments || presentedQuestion != nil)
            .overlay(taskActionOverlay)
            .overlay(
                AttachmentMenuOverlay(
                    isPresented: showsAttachments,
                    selection: { item in
                        showsAttachments = false
                        guard files.count < (cloud.followupFilePolicy?.maxInputFiles ?? 0) else {
                            attachmentError = CloudFileError.limitExceeded.localizedDescription
                            return
                        }
                        if item == .camera && !UIImagePickerController.isSourceTypeAvailable(.camera) {
                            attachmentError = L10n.source("当前设备不支持相机。")
                        } else {
                            DispatchQueue.main.async { picker = item }
                        }
                    },
                    dismiss: {
                        showsAttachments = false
                    },
                    showsFiles: cloud.followupFilePolicy != nil,
                    bottomInset: 22
                ),
                alignment: .bottomLeading
            )
        }
        .overlay(questionOverlay)
        .onChange(of: pendingQuestion?.questionKey) { _ in
            answerText = ""
            answerOptions = []
            deferredQuestion = nil
        }
        .task(id: pendingQuestion?.expiresAt) {
            guard let expiry = pendingQuestion?.expiresAt.flatMap(RemoteISO8601.date(from:)) else { return }
            let delay = min(max(0, expiry.timeIntervalSinceNow), 60 * 60 * 24 * 365)
            do {
                try await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                questionTime = Date()
            } catch {}
        }
        .lobsterEdgeSwipeBack(isEnabled: isActive && !usesDrawer && cloud.previewTarget == nil && taskAction == nil && presentedQuestion == nil, action: leadingAction)
        .preference(key: AppDrawerOpeningDisabledKey.self, value: isActive && (cloud.previewTarget != nil || taskAction != nil || presentedQuestion != nil))
        .onChange(of: deletionVersion) { version in
            if case .confirmDelete(let expected) = taskAction, expected != version { taskAction = nil }
        }
        .onChange(of: isActive) { active in
            if !active {
                headerCompletionHighlighted = false
                voiceInput.cancel()
                showsAttachments = false
                showsTurnOptions = false
                cloud.clearPreview()
                if taskAction == .artifacts { closeArtifacts() }
                else { taskAction = nil }
            }
        }
        .onAppear {
            applicationActive = UIApplication.shared.applicationState == .active
            if let snapshot = cloud.snapshot, snapshot.task.id == cloud.openedTask?.id {
                syncLiveRevealBaseline(for: snapshot)
            }
        }
        .task(id: applicationActive && isActive ? cloud.openedTask?.id : nil) {
            guard applicationActive, isActive else { cloud.stopTaskStream(); return }
            while !Task.isCancelled && cloud.openedTask != nil {
                cloud.maintainTaskStream()
                let intervalNs: UInt64 = {
                    if cloud.detailError != nil { return 12_000_000_000 }
                    if !cloud.isTaskStreamSubscribed && cloud.snapshot?.run?.isTerminal == false {
                        return 1_200_000_000
                    }
                    return 3_000_000_000
                }()
                do { try await Task.sleep(nanoseconds: intervalNs) } catch { return }
            }
        }
        .onChange(of: cloud.snapshot?.task.id) { id in
            if let snapshot = cloud.snapshot, id != nil {
                syncLiveRevealBaseline(for: snapshot)
            }
            if id != nil && applicationActive && isActive { cloud.maintainTaskStream() }
        }
        .onChange(of: cloud.snapshot?.run?.status) { _ in
            if let snapshot = cloud.snapshot, snapshot.task.id == cloud.openedTask?.id {
                syncLiveRevealBaseline(for: snapshot)
            }
            cloud.refreshPendingTurnUsagesIfNeeded()
        }
        .onChange(of: cloud.capabilities?.features.turnCredits) { _ in
            cloud.refreshPendingTurnUsagesIfNeeded()
        }
        .onAppear {
            cloud.refreshPendingTurnUsagesIfNeeded()
        }
        .fullScreenCover(item: $conversationShare) { request in
            if let task = cloud.openedTask {
                ConversationShareView(cloud: cloud, sessionID: task.id,
                                      title: task.title, initialMessageID: request.messageID)
            }
        }
        .fullScreenCover(isPresented: Binding(
            get: { cloud.previewTarget != nil },
            set: { if !$0 { cloud.clearPreview() } }
        )) {
            if let target = cloud.previewTarget {
                ConversationArtifactPreviewPage(item: target, back: cloud.clearPreview)
                    .lobsterEdgeSwipeBack(action: cloud.clearPreview)
            }
        }
        .sheet(item: $cardExport, onDismiss: {
            if let dir = cardExportDirectory {
                try? FileManager.default.removeItem(at: dir)
                cardExportDirectory = nil
            }
        }) { prepared in
            FileShareSheet(item: prepared.url) { cardExport = nil }
        }
        .onDisappear {
            headerCompletionHighlighted = false
            cloud.abandonUploads(draftID)
            cloud.stopTaskStream()
            cloud.clearPreview()
        }
        .onReceive(cloud.$acceptedFollowup.compactMap { $0 }) { accepted in
            if accepted == submittedID {
                if scheduleTarget != nil { viewingLatest = true }
                resetFollowup()
            }
            DispatchQueue.main.async { cloud.clearAcceptedFollowup() }
        }
        .onChange(of: cloud.snapshot?.canSendFollowup) { canSend in
            if canSend != true { showsTurnOptions = false; showsAttachments = false }
        }
        .onChange(of: cloud.snapshot?.allowsComposing) { allowed in
            if allowed != true { showsAttachments = false; picker = nil; showsTurnOptions = false }
        }
        .onChange(of: cloud.followupFilePolicy == nil) { unavailable in
            if unavailable { showsAttachments = false }
        }
        .onChange(of: cloud.openedTask?.id) { _ in
            headerCompletionHighlighted = false
            deferredQuestion = nil
            conversationShare = nil
            exportingArtifactID = nil
            cardExport = nil
            liveBaselineTaskID = nil
            hasObservedLiveRun = false
            baselineAssistantMessageIDs = []
            liveBaselineMaxSeq = 0
            resetFollowup()
        }
        .onChange(of: cloud.writeError) { message in
            if isActive, let message { showComposerFeedback(message) }
        }
        .onChange(of: attachmentError) { message in
            if let message { showComposerFeedback(message); attachmentError = nil }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            applicationActive = false
            cloud.stopTaskStream()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            guard !applicationActive else { return }
            applicationActive = true
            if let task = cloud.openedTask { cloud.open(task, requireFreshSnapshot: scheduleTarget != nil) }
        }
    }

    private var pendingQuestion: CloudTaskSnapshot.Item? {
        guard let snapshot = cloud.snapshot, snapshot.task.id == cloud.openedTask?.id,
              let run = snapshot.run, run.status == "waiting_user" else { return nil }
        return snapshot.questions.items.first {
            $0.runId == run.id && $0.status == "pending" && $0.questionId != nil && $0.version != nil &&
                ($0.expiresAt.flatMap(RemoteISO8601.date(from:)) ?? .distantPast) > max(questionTime, Date())
        }
    }

    private var presentedQuestion: CloudTaskSnapshot.Item? {
        guard isActive, !readingEarlierRun, let question = pendingQuestion, deferredQuestion != question.questionKey,
              taskAction == nil, !showsAttachments, !showsTurnOptions, conversationShare == nil,
              picker == nil, cloud.previewTarget == nil else { return nil }
        return question
    }

    @ViewBuilder private var questionOverlay: some View {
        if let question = presentedQuestion {
            GeometryReader { viewport in
                ZStack {
                    LobsterTheme.Colors.overlay.ignoresSafeArea().contentShape(Rectangle())
                    CloudAnswerView(cloud: cloud, question: question,
                                    height: duo ? LobsterDuoLayout.focusedRegion(in: viewport, enabled: true).height : viewport.size.height,
                                    later: {
                                        AppAnalytics.record(.conversation, [.page: "cloud_conversation", .operation: "defer_question"])
                                        deferredQuestion = question.questionKey
                                    },
                                    text: $answerText, selected: $answerOptions)
                        .id(question.questionKey)
                        .frame(maxWidth: 560)
                        .padding(.horizontal, 16).padding(.vertical, 24)
                        .lobsterDuoFocusedPanel(maxWidth: 592)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityAddTraits(.isModal)
                .onAppear { dismissConversationKeyboard(); voiceInput.cancel() }
            }
        }
    }

    private var deletionVersion: String? {
        guard let snapshot = cloud.snapshot, snapshot.task.id == cloud.openedTask?.id,
              snapshot.run?.isTerminal != false, cloud.pendingControl == nil, !cloud.hasPendingTurn else { return nil }
        return snapshot.task.version
    }

    @ViewBuilder private var taskActionOverlay: some View {
        switch taskAction {
        case .menu:
            ConversationActionMenu(showArtifacts: {
                AppAnalytics.record(.navigation, [.page: "artifacts", .entry: "cloud_conversation"])
                withAnimation(.easeOut(duration: 0.22)) { taskAction = .artifacts }
            }, canDelete: deletionVersion != nil && !cloud.sending, dismiss: { taskAction = nil }) {
                if let version = deletionVersion { taskAction = .confirmDelete(version: version) }
            }
        case .artifacts:
            if let snapshot = cloud.snapshot, snapshot.task.id == cloud.openedTask?.id {
                ConversationArtifactListSheet(analyticsEntry: "cloud_list", items: snapshot.artifacts.items.map(artifactListItem),
                    loading: cloud.detailLoading, loadingDetail: false, hasMore: snapshot.artifacts.cursor != nil,
                    pageFailed: failedArtifactCursor != nil && failedArtifactCursor == snapshot.artifacts.cursor,
                    busy: cloud.transferring,
                    loadMore: {
                        failedArtifactCursor = nil
                        cloud.more("artifacts", \.artifacts) { failedArtifactCursor = snapshot.artifacts.cursor }
                    },
                    close: closeArtifacts, isPresented: { taskAction == .artifacts && cloud.openedTask?.id == snapshot.task.id },
                    openPreview: { cloud.previewTarget = $0 })
            }
        case .confirmDelete(let version):
            RemoteDeleteSessionDialog(message: L10n.text("cloud.delete.message"), isRunning: false,
                                      isSubmitting: cloud.sending, cancel: { taskAction = nil }) {
                taskAction = nil
                if deletionVersion == version { cloud.control(.delete) }
            }
            .accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { taskAction = nil }
        case nil: EmptyView()
        }
    }

    private func closeArtifacts() {
        withAnimation(.easeOut(duration: 0.22)) { taskAction = nil }
        cloud.clearPreview()
    }

    private func artifactListItem(_ file: CloudTaskSnapshot.Item) -> ConversationArtifactListItem {
        let available = file.downloadSize != nil && file.artifactId.map(CloudWorkspace.validID) == true
        let name = file.resolvedFileName ?? file.artifactId ?? L10n.source("文件")
        return ConversationArtifactListItem(id: file.artifactVersionID, name: name, size: file.sizeBytes.flatMap(Int64.init),
                                           ready: available, canOpen: available) { _, completion in
            cloud.fetchFile(file) { result in
                completion(result.map { file.previewItem(url: $0, namespace: cloud.preferenceKey) }.mapError { error in
                    NSError(domain: "CloudArtifact", code: 1, userInfo: [NSLocalizedDescriptionKey: cloudUserMessage(error)])
                })
            }
        }
    }

    private func showComposerFeedback(_ message: String) {
        Toast(text: message, duration: 2).show()
        UIAccessibility.post(notification: .announcement, argument: message)
    }

    private var loadingComposerPlaceholder: some View {
        VStack(alignment: .leading, spacing: 0) {
            TaskComposer(
                draft: .constant(""),
                placeholder: L10n.text("home.input.placeholder"),
                voiceInput: voiceInput,
                attachments: .constant([]),
                canSend: false,
                canStartVoiceInput: false,
                onEditingEnded: {},
                toggleAttachmentMenu: {},
                submitRemoteTask: { _, _, _ in false },
                stopControl: nil,
                analyticsPage: "cloud_followup",
                showsAttachmentButton: true
            )
            .disabled(true)
            .padding(.top, 8)
            ComposerGenerationNotice(showsNotice: true)
        }
        .padding(.top, 4)
        .background(LobsterTheme.Colors.surface)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    @ViewBuilder private func taskContent(_ task: CloudTaskSummary) -> some View {
        if let snapshot = cloud.snapshot, snapshot.task.id == task.id {
            let entries = snapshot.conversationEntries
            let lastAssistantRowByRun = snapshot.lastVisibleAssistantRowIDByRun(entries: entries, runs: cloud.previousRuns)
            let target = scheduleTarget.flatMap { id in
                snapshot.scheduleEntryID(runID: id, entries: entries, assistantRows: lastAssistantRowByRun)
            }
            let hasInlineStatus: Bool = {
                guard case .response(_, let runID, _, _)? = entries.last,
                      let run = snapshot.run, !run.isTerminal else { return false }
                return runID == nil || runID == run.id
            }()
            let currentRunFallbackCredits: TurnCreditsDisplay? = {
                guard let run = snapshot.run, run.isTerminal,
                      lastAssistantRowByRun[run.id] == nil else { return nil }
                return cloud.turnUsage(for: run.id)?.display(runIsTerminal: true)
            }()
            ConversationTranscript(
                snapshotToken: cloud.appliedEventSeq ?? snapshot.snapshotSeq, messageCount: snapshot.messages.items.count,
                entryCount: entries.count, firstEntryID: entries.first?.id, firstAnchor: entries.first?.rowIDs.first,
                rowForAnchor: { id in entries.first { $0.rowIDs.contains(id) }?.id },
                canLoadHistory: [snapshot.messages, snapshot.tools, snapshot.questions].contains { $0.cursor != nil } && !cloud.detailLoading,
                isLoadingHistory: cloud.isLoadingMessageHistory, loadHistory: {
                    if snapshot.messages.cursor != nil { return cloud.more("messages", \.messages, history: true) }
                    if snapshot.tools.cursor != nil { return cloud.more("tools", \.tools, history: true) }
                    return cloud.more("questions", \.questions, history: true)
                },
                showsBottomFade: snapshot.allowsComposing,
                waitsForInitialReveal: !entries.isEmpty,
                spinnerGraceDelay: cloud.wasRestoredFromMemoryCache(task.id) ? 0.16 : 0,
                startsInHistory: readingEarlierRun,
                initialEntryID: searchStopped ? nil : target,
                onHistoryInteraction: { searchStopped = true },
                onReturnToLatest: { viewingLatest = true },
                returnToLatestRequest: scheduleReviewRequest
            ) {
                timeline(
                    snapshot,
                    entries: entries,
                    hasInlineStatus: hasInlineStatus,
                    lastAssistantRowByRun: lastAssistantRowByRun
                )
                if let run = snapshot.run, hasImageTool(run.id, in: snapshot) {
                    imageOperationsPanel(run: run.id, snapshot: snapshot)
                }
                if let rejected = cloud.rejectedTurn, rejected.taskID == task.id {
                    CloudFailureNotice(rejection: rejected).remoteConversationRow()
                }
                if (!hasInlineStatus && snapshot.run?.status != "succeeded" && snapshot.run != nil)
                    || currentRunFallbackCredits != nil
                    || snapshot.historyOnlyMessage != nil || cloud.detailError != nil {
                    VStack(alignment: .leading, spacing: 8) {
                        if !hasInlineStatus {
                            runStatus(snapshot)
                        }
                        if let credits = currentRunFallbackCredits {
                            RemoteCreditsLabel(credits: credits)
                        }
                        if let message = snapshot.historyOnlyMessage {
                            Text(message)
                                .lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
                        }
                        detailError(task)
                    }
                    .remoteConversationRow()
                }
            }
            .buttonStyle(.borderless)
            .id(task.id)
            .task(id: searchKey(snapshot, target: target)) {
                guard readingEarlierRun, isActive, applicationActive, !searchStopped, !cloud.detailLoading else { return }
                if target != nil {
                    foundResult = true
                    if let run = scheduleTarget, cloud.turnUsage(for: run) == nil {
                        cloud.refreshTurnUsage(for: run, taskID: task.id, runIsTerminal: true)
                    }
                } else if !foundResult { seekEarlierResult(snapshot) }
            }
        } else if cloud.detailLoading {
            ConversationLoadingCurtain(spinnerGraceDelay: 0)
        } else if let error = cloud.detailError {
            VStack(spacing: 12) {
                RemoteReadStateView(title: L10n.source("暂时无法加载消息"), message: error,
                                    retry: {
                                        AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_detail"])
                                        cloud.open(task)
                                    })
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ConversationLoadingCurtain(spinnerGraceDelay: 0)
        }
    }

    @ViewBuilder private func scheduleNavigation(_ snapshot: CloudTaskSnapshot) -> some View {
        VStack(spacing: 6) {
            if foundResult { Text(L10n.text("cloud.schedule.followupHint")) }
            else if searchStopped || searchBudget == 0 {
                Text(L10n.text("cloud.schedule.notLocated"))
                if !searchStopped && searchBudget == 0 {
                    Button(L10n.text("cloud.schedule.searchMore")) { searchBudget = 3 }
                }
            } else { ProgressView() }
            Button(L10n.text("cloud.schedule.latest")) { viewingLatest = true }.frame(minHeight: 44)
        }.lobsterFont(size: 14).padding(.horizontal, 16)
    }

    private func searchKey(_ snapshot: CloudTaskSnapshot, target: String?) -> String? {
        guard readingEarlierRun, isActive, applicationActive, !cloud.detailLoading, !searchStopped else { return nil }
        return [snapshot.snapshotId, snapshot.snapshotSeq, target ?? "", String(searchBudget)].joined(separator: "/")
    }

    private func seekEarlierResult(_ snapshot: CloudTaskSnapshot) {
        guard searchBudget > 0, cloud.openedTask?.id == snapshot.task.id else { return }
        snapshotIDs.insert(snapshot.snapshotId)
        guard snapshotIDs.count <= 2 else { searchStopped = true; return }
        typealias Page = WritableKeyPath<CloudTaskSnapshot, CloudTaskSnapshot.Page>
        let sections: [(String, Page)] = [("messages", \.messages), ("questions", \.questions),
                                           ("artifacts", \.artifacts), ("tools", \.tools)]
        for (path, key) in sections {
            guard let cursor = snapshot[keyPath: key].cursor else { continue }
            let identity = snapshot.snapshotId + "/" + path + "/" + cursor
            guard seenCursors.insert(identity).inserted else { searchStopped = true; return }
            if cloud.more(path, key, history: true, onFailure: { searchStopped = true }) { searchBudget -= 1 }
            else { searchStopped = true }
            return
        }
        searchStopped = true
    }

    private func hasImageTool(_ run: String, in snapshot: CloudTaskSnapshot) -> Bool {
        snapshot.tools.items.contains { $0.runId == run && ($0.mediaOperationId != nil || $0.name == "cloud_generate_image") }
    }

    private func imageOperationsPanel(run: String, snapshot: CloudTaskSnapshot) -> some View {
        CloudImageOperationPanel(cloud: cloud, run: run, active: applicationActive && isActive,
                                 runActive: snapshot.run?.id == run && snapshot.run?.isTerminal == false)
            .id(cloud.identityGeneration.uuidString + "/" + snapshot.task.id + "/" + run)
    }

    @ViewBuilder private func runStatus(_ snapshot: CloudTaskSnapshot) -> some View {
        if let run = snapshot.run, run.displayFailure != nil || run.status == "failed" {
            CloudFailureNotice(run: run, taskID: snapshot.task.id)
        } else if let run = snapshot.run, snapshot.historyOnlyMessage == nil || run.status == "cancelled",
                  let status = Self.statusLabel(run.status) {
            switch run.status {
            case "queued", "preparing", "starting_sandbox", "starting", "persisting", "reconciling", "cancelling", "running":
                let isRunning = run.status == "running"
                let overrideLabel: String? = {
                    if isRunning { return nil }
                    if run.phase == "retry_wait" { return L10n.text("cloud.schedule.retryWait") }
                    return run.status == "queued" ? (run.queueInfo?.label ?? status) : status
                }()
                let hasContent = isRunning && snapshot.hasVisibleRunContent(for: run)
                let label = isRunning ? snapshot.liveStatusLabel(for: run) { item in
                    toolTitle(item, isLive: true, isFailed: false, isIncomplete: false)
                } : ""
                let isSilentGap = hasContent && label == L10n.text("remote.activity.status.processing")
                let fingerprint = "\(run.id):\(run.status):\(cloud.appliedEventSeq ?? snapshot.snapshotSeq):\(snapshot.messages.items.count):\(snapshot.tools.items.count)"
                VStack(alignment: .leading, spacing: 6) {
                    RemoteActiveProcessIndicator(
                        statusOverride: overrideLabel,
                        liveStatusLabel: (!isRunning || !hasContent || isSilentGap) ? nil : label,
                        hasContent: hasContent,
                        animating: true,
                        rotatesThinkingPhases: isRunning && !hasContent,
                        enablesLongWaitHint: isRunning && (!hasContent || isSilentGap),
                        progressFingerprint: fingerprint
                    )
                    .id(run.id)
                    if run.status == "reconciling", let hint = run.recovery?.detailHint() {
                        Text(hint)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("cloud.run.reconcilingHint")
                    }
                }
            case "succeeded": EmptyView()
            default: Text(status).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
    }

    @ViewBuilder private func detailError(_ task: CloudTaskSummary) -> some View {
        if let error = cloud.detailError {
            CloudInlineRetry(error: error) {
                AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_detail"])
                cloud.open(task)
            }
            .accessibilityIdentifier("cloud.detail.retry")
        }
    }

    private var selectedFollowupModel: CloudCatalog.Model? {
        guard let models = cloud.nextOptions?.models else { return nil }
        if let explicitModel { return explicitModel.matchingSelection(in: models) }
        let preferredRef = cloud.snapshot?.run?.selection?.model?.modelRef
        return models.first { $0.modelRef == preferredRef }
    }

    @ViewBuilder private func followupOptions(
        _ options: CloudNextOptions,
        pricingStore: ModelPricingStore
    ) -> some View {
        let entries = options.models
        if !entries.isEmpty || options.unavailablePresets?.isEmpty == false {
            let selected = selectedFollowupModel
            let activeExplicit = entries.contains { $0.presetId != nil } || options.unavailablePresets?.isEmpty == false ? nil : selected
            let remainingModels = entries.filter { $0.modelRef != activeExplicit?.modelRef }

            VStack(alignment: .leading, spacing: 0) {
                if let activeExplicit {
                    ModelPickerSectionHeader(title: L10n.text("modelPicker.section.active"))
                        .padding(.top, 8)
                        .padding(.bottom, 4)
                    CloudModelChoice(
                        title: activeExplicit.displayName,
                        icon: activeExplicit.iconIdentity,
                        pricing: pricingStore.pickerMetadata(modelID: activeExplicit.modelRef, isSubscription: true),
                        selected: true
                    ) {
                        AppAnalytics.record(.model, [.page: "cloud_followup", .selectionMode: "keep"])
                        showsTurnOptions = false
                    }
                }

                if !remainingModels.isEmpty || options.unavailablePresets?.isEmpty == false {
                    ModelPickerSectionHeader(title: L10n.text(activeExplicit == nil ? "modelPicker.section.allModels" : "modelPicker.section.more"))
                        .padding(.top, activeExplicit == nil ? 8 : 20)
                        .padding(.bottom, 4)

                    CloudModelPickerRows(models: remainingModels, unavailable: options.unavailablePresets ?? []) { model in
                        CloudModelChoice(title: model.displayName, icon: model.iconIdentity,
                                         pricing: model.pickerPricing(from: pricingStore),
                                         selected: selected?.modelRef == model.modelRef) {
                            if selected?.modelRef != model.modelRef {
                                LobsterHaptics.play(.selectionChanged)
                                explicitModel = model
                            }
                            AppAnalytics.record(.model, [.page: "cloud_followup", .selectionMode: selected?.modelRef == model.modelRef ? "keep" : "selected"])
                            showsTurnOptions = false
                        }
                        .accessibilityIdentifier("cloud.followup.modelOption." + model.modelRef)
                    }
                }
            }
        } else {
            Text(L10n.text("cloud.picker.empty"))
                .foregroundColor(LobsterTheme.Colors.secondaryText)
        }
    }

    private func followupComposer(_ snapshot: CloudTaskSnapshot) -> some View {
        let task = snapshot.task
        let limit = cloud.followupFilePolicy?.maxInputFiles ?? 0
        let remaining = max(0, limit - files.count)
        let draft = draftID
        let running = snapshot.run?.isTerminal == false
        let available = uploadStatus == nil && !cloud.sending && !cloud.hasPendingTurn && cloud.pendingControl == nil
        let options = cloud.nextOptions
        let model = selectedFollowupModel ?? (explicitModel == nil ? snapshot.run?.selection?.model : nil)
        let needsModelReview = explicitModel != nil && selectedFollowupModel == nil
        let canChoose = snapshot.canSendFollowup && available &&
            (needsModelReview || options?.models.isEmpty == false || options?.unavailablePresets?.isEmpty == false)
        let modelChip: AnyView? = (model != nil || canChoose) ? AnyView(
            Button {
                LobsterHaptics.play(.selectionChanged)
                AppAnalytics.record(.navigation, [.page: "model_picker", .entry: "cloud_followup"])
                showsTurnOptions = true
            } label: {
                ComposerInlineChip(
                    title: model?.displayName ?? L10n.source("选择模型"),
                    icon: .waveform,
                    modelIconIdentity: model?.iconIdentity,
                    showsChevron: canChoose
                )
            }
            .buttonStyle(LobsterScalePressStyle())
            .disabled(!canChoose)
            .accessibilityIdentifier("cloud.followup.modelPicker")
        ) : nil
        return VStack(alignment: .leading, spacing: 0) {
            if needsModelReview {
                Text(L10n.text("cloud.picker.reviewModel"))
                    .lobsterFont(size: 13)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.horizontal, 16)
                    .accessibilityIdentifier("cloud.followup.reviewModel")
            }
            TaskComposer(
                draft: $followup, placeholder: L10n.text("home.input.placeholder"), voiceInput: voiceInput,
                attachments: $files, canSend: available && !needsModelReview && snapshot.canSendFollowup && !cloud.transferring && files.count <= limit,
                canStartVoiceInput: available && !running, onEditingEnded: {},
                toggleAttachmentMenu: {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    if remaining > 0 { showsAttachments = true }
                    else { attachmentError = CloudFileError.limitExceeded.localizedDescription }
                },
                submitRemoteTask: { text, _, attempt in sendFollowup(task, text: text, analytics: attempt) },
                stopControl: running ? TaskComposerStopControl(isEnabled: available && !cloud.detailLoading && snapshot.run?.status != "cancelling",
                    isStopping: snapshot.run?.status == "cancelling", action: {
                        guard !readingEarlierRun, cloud.snapshot?.task.id == snapshot.task.id,
                              cloud.snapshot?.run?.id == snapshot.run?.id, cloud.snapshot?.run?.version == snapshot.run?.version else {
                            showComposerFeedback(L10n.text("cloud.turn.changed"))
                            return
                        }
                        cloud.control(.cancel)
                    }) : nil,
                authorizeSend: cloud.authorizeSharing, analyticsPage: "cloud_followup", showsAttachmentButton: limit > 0,
                progressLabel: uploadStatus ?? (cloud.sending && cloud.hasPendingTurn ? L10n.text("cloud.turn.sending") : nil),
                inlineModelChip: modelChip
            )
            .disabled(!available || showsAttachments)
            .padding(.top, 8)
            .sheet(isPresented: $showsTurnOptions) {
                CloudFollowupModelSheet(
                    refresh: { cloud.loadNextOptions(for: task) },
                    close: { showsTurnOptions = false }
                ) { pricingStore in
                    if let options = cloud.nextOptions {
                        followupOptions(options, pricingStore: pricingStore)
                    } else {
                        Text(L10n.text("cloud.picker.empty"))
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                    }
                }
            }
            ComposerGenerationNotice(showsNotice: !snapshot.timeline.isEmpty || !snapshot.unassignedFiles.isEmpty)
        }
        .padding(.top, 4)
        .background(LobsterTheme.Colors.surface)
        .background(AttachmentPickerPresenter(picker: $picker, photoSelectionLimit: remaining,
            addImages: { images in addFiles(images.map { .image(id: UUID(), image: $0) }, draft: draft, task: task) },
            keepsDocumentCopy: false,
            addFile: { addFiles([$0], draft: draft, task: task) },
            reportError: { _, message in if draft == draftID { attachmentError = message } },
            modalPresentationStyle: .overFullScreen, analyticsPage: "cloud_followup").frame(width: 0, height: 0).id(draft))
    }

    private func addFiles(_ items: [HomeAttachment], draft: UUID, task: CloudTaskSummary) {
        guard draftID == draft, cloud.openedTask?.id == task.id, uploadStatus == nil else { return }
        let remaining = max(0, (cloud.followupFilePolicy?.maxInputFiles ?? 0) - files.count)
        do {
            guard let policy = cloud.followupFilePolicy else { throw CloudFileError.taskChanged }
            try policy.validateSelection(files + items.prefix(remaining))
        } catch {
            attachmentError = error.localizedDescription
            return
        }
        files.append(contentsOf: items.prefix(remaining))
        attachmentError = items.count > remaining ? CloudFileError.limitExceeded.localizedDescription : nil
    }

    private func resetFollowup() {
        cloud.abandonUploads(draftID)
        showsAttachments = false
        followup = ""; files = []; explicitModel = nil
        draftID = UUID(); submittedID = nil; picker = nil; uploadStatus = nil; attachmentError = nil
    }

    private func sendFollowup(_ task: CloudTaskSummary, text: String, analytics: AnalyticsOperation) -> Bool {
        guard !readingEarlierRun, uploadStatus == nil, !cloud.sending, cloud.snapshot?.task.id == task.id,
              cloud.snapshot?.canSendFollowup == true else { return false }
        if files.isEmpty, explicitModel == nil, cloud.capabilities?.supportsScheduleAgent == true,
           let current = cloud.snapshot, let review = ScheduleCardReference.creationReview(for: text, in: current) {
            guard isActive, applicationActive, scheduleVisible, !cloud.detailLoading, !cloud.hasPendingTurn,
                  cloud.pendingControl == nil, cloud.openedTask?.id == task.id, current.task.version == task.version else {
                showComposerFeedback(L10n.text("cloud.turn.changed"))
                return false
            }
            resetFollowup()
            scheduleReviewRequest &+= 1
            showComposerFeedback(L10n.text(review.card.valid(at: Date())
                ? "cloud.schedule.agent.tapToCreate" : "cloud.schedule.agent.stale"))
            return true
        }
        let draft = draftID, identity = cloud.identityGeneration, request = UUID()
        let selected = files
        let model = explicitModel == nil ? nil : selectedFollowupModel
        guard explicitModel == nil || model != nil else { attachmentError = L10n.text("cloud.picker.reviewModel"); return false }
        let isCurrent = { draft == draftID && identity == cloud.identityGeneration && cloud.showsTaskDetail && cloud.openedTask?.id == task.id }
        func dispatch(_ staged: [RemoteUploadAttachment]) {
            cloud.sendFollowup(for: task, text: text, model: model, skills: [], files: staged, draftID: draft,
                requestID: request, analytics: analytics, isCurrent: isCurrent,
                progress: { index, count in if isCurrent() { uploadStatus = L10n.text("cloud.files.uploading", index, count) } }
            ) { result in
                guard isCurrent() else { return }
                uploadStatus = nil
                if case .failure(let error) = result { attachmentError = cloudUserMessage(error) }
            }
        }
        attachmentError = nil
        cloud.writeError = nil
        if let current = cloud.snapshot, current.task.id == task.id {
            captureFollowupRevealBaseline(for: current)
        }
        submittedID = request.uuidString.lowercased()
        if selected.isEmpty { dispatch([]); return cloud.hasPendingTurn }
        uploadStatus = L10n.text("cloud.files.preparing")
        DispatchQueue.global(qos: .userInitiated).async {
            var staged: [RemoteUploadAttachment] = []
            do {
                for file in selected { staged.append(try file.remoteUpload()) }
                let uploads = staged
                DispatchQueue.main.async { dispatch(uploads) }
            } catch {
                staged.forEach { $0.cleanup() }
                DispatchQueue.main.async {
                    guard isCurrent() else { return }
                    uploadStatus = nil
                    attachmentError = L10n.source("无法读取所选附件，请重新选择。")
                }
            }
        }
        return true
    }

    private func syncLiveRevealBaseline(for snapshot: CloudTaskSnapshot) {
        if liveBaselineTaskID != snapshot.task.id {
            liveBaselineTaskID = snapshot.task.id
            if cloud.freshlyCreatedTaskID == snapshot.task.id {
                hasObservedLiveRun = true
                baselineAssistantMessageIDs = []
                liveBaselineMaxSeq = 0
            } else if snapshot.run?.isTerminal == false {
                hasObservedLiveRun = true
                let prior = snapshot.messages.items.filter {
                    $0.role == "assistant" && $0.runId != snapshot.run?.id
                }
                baselineAssistantMessageIDs = Set(prior.compactMap(\.messageId))
                liveBaselineMaxSeq = prior.compactMap { UInt64($0.firstSeq ?? "") }.max() ?? 0
            } else {
                hasObservedLiveRun = false
                let all = snapshot.messages.items.filter { $0.role == "assistant" }
                baselineAssistantMessageIDs = Set(all.compactMap(\.messageId))
                liveBaselineMaxSeq = all.compactMap { UInt64($0.firstSeq ?? "") }.max() ?? 0
            }
            return
        }
        if snapshot.run?.isTerminal == false, !hasObservedLiveRun {
            hasObservedLiveRun = true
            let prior = snapshot.messages.items.filter {
                $0.role == "assistant" && $0.runId != snapshot.run?.id
            }
            baselineAssistantMessageIDs.formUnion(prior.compactMap(\.messageId))
            let maxSeq = prior.compactMap { UInt64($0.firstSeq ?? "") }.max() ?? 0
            liveBaselineMaxSeq = max(liveBaselineMaxSeq, maxSeq)
        }
    }

    private func captureFollowupRevealBaseline(for snapshot: CloudTaskSnapshot) {
        liveBaselineTaskID = snapshot.task.id
        hasObservedLiveRun = true
        let existing = snapshot.messages.items.filter { $0.role == "assistant" }
        baselineAssistantMessageIDs.formUnion(existing.compactMap(\.messageId))
        let maxSeq = existing.compactMap { UInt64($0.firstSeq ?? "") }.max() ?? 0
        liveBaselineMaxSeq = max(liveBaselineMaxSeq, maxSeq)
    }

    private func shouldSmoothReveal(_ item: CloudTaskSnapshot.Item, in snapshot: CloudTaskSnapshot) -> Bool {
        guard item.role == "assistant", let id = item.messageId,
              let run = snapshot.run, !run.isTerminal, item.runId == run.id else { return false }
        if liveBaselineTaskID == snapshot.task.id {
            guard hasObservedLiveRun else { return false }
            if baselineAssistantMessageIDs.contains(id) { return false }
            if let seq = UInt64(item.firstSeq ?? ""), seq <= liveBaselineMaxSeq { return false }
            return true
        }
        return true
    }

    fileprivate static func headerActivitySnapshot(for snapshot: CloudTaskSnapshot?) -> RemoteAgentActivitySnapshot {
        guard let activity = snapshot?.headerActivity() else {
            return RemoteAgentActivitySnapshot(runID: nil, phase: .idle)
        }
        let phase: RemoteAgentActivityPhase
        switch activity.kind {
        case .idle: phase = .idle
        case .queued: phase = .queued
        case .thinking: phase = .thinking
        case .executing: phase = .executing
        case .responding: phase = .responding
        case .waiting: phase = .waiting
        case .stopping: phase = .stopping
        case .succeeded: phase = .succeeded
        case .failed: phase = .failed
        case .cancelled: phase = .cancelled
        }
        return RemoteAgentActivitySnapshot(
            runID: activity.runID,
            phase: phase,
            detailLabel: activity.detailLabel
        )
    }

    static func statusLabel(_ status: String) -> String? {
        switch status {
        case "persisting": return L10n.text("cloud.run.persisting")
        case "preparing", "starting_sandbox": return L10n.text("cloud.run.preparing")
        case "reconciling": return L10n.text("cloud.run.reconciling")
        case "queued": return L10n.text("cloud.run.queued")
        case "running", "starting": return L10n.source("执行中")
        case "waiting_user": return L10n.source("待回答")
        case "succeeded": return L10n.source("已完成")
        case "failed": return L10n.source("执行失败")
        case "cancelled": return L10n.source("已停止")
        case "cancelling": return L10n.text("cloud.run.stopping")
        default: return nil
        }
    }

    private func toolTitle(
        _ item: CloudTaskSnapshot.Item,
        isLive: Bool,
        isFailed: Bool,
        isIncomplete: Bool
    ) -> String {
        switch item.name {
        case "read":
            return isLive ? L10n.source("正在读取文件") : L10n.text("cloud.tool.read")
        case "write", "edit":
            if !isLive {
                if isFailed { return L10n.text("remote.activity.failed.editGeneric") }
                if isIncomplete { return L10n.text("remote.activity.incomplete.editGeneric") }
            }
            return isLive ? L10n.source("正在修改文件") : L10n.text("cloud.tool.write")
        case "cloud_search":
            return isLive ? L10n.source("正在搜索网页") : L10n.text("cloud.tool.search")
        case "cloud_web_fetch":
            return isLive ? L10n.source("正在读取网页") : L10n.text("cloud.tool.fetch")
        case "ask_user_question":
            return isLive ? L10n.source("正在准备提问") : L10n.text("cloud.tool.ask")
        case "cloud_exec", "bash", "exec", "shell":
            return isLive ? L10n.source("正在运行命令") : L10n.text("cloud.tool.command")
        default:
            if let name = item.name, !name.isEmpty {
                return RemoteActivityPresentation.toolLabel(
                    toolName: name,
                    text: item.toolInputText ?? "",
                    isActive: isLive,
                    isFailed: isFailed,
                    isIncomplete: isIncomplete
                )
            }
            return L10n.text("cloud.history.tools")
        }
    }

    private func toolStatus(_ item: CloudTaskSnapshot.Item, run: CloudTaskSnapshot.Run?) -> String? {
        if item.outcome == "not_started" { return L10n.text("cloud.tool.notStarted") }
        if item.outcome == "unknown" { return L10n.text("cloud.tool.unknown") }
        if let outcome = item.outcome, let label = Self.statusLabel(outcome) { return label }
        if let run, run.id == item.runId, run.isTerminal, ["queued", "running", "waiting_user"].contains(item.status) {
            return L10n.text("cloud.tool.ended")
        }
        return item.status.flatMap(Self.statusLabel)
    }

    private func runFor(runId: String?, in snapshot: CloudTaskSnapshot) -> CloudTaskSnapshot.Run? {
        if let runId {
            return runId == snapshot.run?.id ? snapshot.run : cloud.previousRuns[runId] ?? snapshot.run
        }
        return snapshot.run
    }

    @ViewBuilder private func timeline(
        _ snapshot: CloudTaskSnapshot,
        entries: [CloudTaskSnapshot.ConversationEntry],
        hasInlineStatus: Bool,
        lastAssistantRowByRun: [String: String]
    ) -> some View {
        let lastResponseID = entries.last(where: {
            if case .response = $0 { return true }
            return false
        })?.id
        let cards = ScheduleCardReference.grouped(in: snapshot)
        ForEach(Array(entries.enumerated()), id: \.element.id) { entryIndex, entry in
            Group {
                switch entry {
                case .user(let row):
                    let canCopy = !row.item.displayText.isEmpty && row.item.contentRef == nil
                    VStack(alignment: .leading, spacing: 8) {
                        ConversationUserBubble(onCopy: canCopy ? { copyUserMessage(row) } : nil) {
                            messageContent(row.item)
                        }
                        ForEach(row.files, id: \.artifactVersionID) { file in fileButton(file) }
                    }
                    .remoteConversationRow(top: ConversationMessageSpacing.top(role: row.item.role),
                                           bottom: ConversationMessageSpacing.bottom(role: row.item.role))
                case .question(let row):
                    if let summary = row.item.answeredQuestionSummary {
                        let beforeStatus = entryIndex == entries.count - 1 && row.item.runId == snapshot.run?.id
                            && snapshot.run?.isTerminal == false
                        CloudAnsweredQuestionRow(summary: summary, prompt: row.item.prompt)
                            .id(row.item.questionKey)
                            .remoteConversationRow(
                                top: snapshot.toolPrecedesAnsweredQuestion(at: entryIndex, in: entries)
                                    ? 0 : ConversationMessageSpacing.top(role: nil),
                                bottom: beforeStatus ? 0 : ConversationMessageSpacing.bottom(role: nil)
                            )
                    } else {
                        questionCard(row, snapshot: snapshot)
                            .remoteConversationRow(top: ConversationMessageSpacing.top(role: nil),
                                                   bottom: ConversationMessageSpacing.bottom(role: nil))
                    }
                case .response(let id, let runId, let sections, _):
                    let isRunInProgress = snapshot.run?.isTerminal == false
                        && ((runId != nil && runId == snapshot.run?.id) || (runId == nil && id == lastResponseID))
                    let isActivelyStreaming = isRunInProgress && snapshot.run?.status != "waiting_user"
                    let responseRun = runId.flatMap { $0 == snapshot.run?.id ? snapshot.run : cloud.previousRuns[$0] }
                        ?? (runId == nil && id == lastResponseID ? snapshot.run : nil)
                    let presentation = CloudTaskSnapshot.processPresentation(
                        in: sections,
                        isInProgress: isRunInProgress, interrupted: ["failed", "cancelled"].contains(responseRun?.status)
                    )
                    let turnFiles = CloudTaskSnapshot.turnDeliverables(in: sections)
                    let trailingTexts = CloudTaskSnapshot.trailingReplyTexts(in: sections)
                    let linkContext = cloudArtifactLinkContext(turnFiles: turnFiles, snapshot: snapshot)
                    let lastVisibleAssistantRowID = presentation.visible.reversed().compactMap { section -> String? in
                        guard case .row(let row) = section, row.kind == .message, row.item.role == "assistant" else {
                            return nil
                        }
                        return row.id
                    }.first
                    let processDuration = snapshot.turnInterval(
                        forResponseAt: entryIndex,
                        in: entries,
                        runs: cloud.previousRuns
                    )?.duration
                    VStack(alignment: .leading, spacing: 2) {
                        if !presentation.folded.isEmpty {
                            RemoteCompletedProcessView(
                                title: RemoteActivityPresentation.completedProcessTitle(duration: processDuration)
                            ) {
                                responseSections(
                                    presentation.folded,
                                    snapshot: snapshot,
                                    isRunInProgress: false,
                                    isActivelyStreaming: false,
                                    isFoldedProcess: true,
                                    linkContext: linkContext,
                                    turnFiles: [],
                                    trailingTexts: [],
                                    deliverablesHostRowID: nil,
                                    fallbackRunID: responseRun?.id ?? runId,
                                    lastAssistantRowByRun: lastAssistantRowByRun
                                )
                            }
                        }
                        responseSections(
                            presentation.visible,
                            snapshot: snapshot,
                            isRunInProgress: isRunInProgress,
                            isActivelyStreaming: isActivelyStreaming,
                            isFoldedProcess: false,
                            linkContext: linkContext,
                            turnFiles: turnFiles,
                            trailingTexts: trailingTexts,
                            deliverablesHostRowID: lastVisibleAssistantRowID,
                            fallbackRunID: responseRun?.id ?? runId,
                            lastAssistantRowByRun: lastAssistantRowByRun
                        )
                        .padding(.top, presentation.folded.isEmpty ? 0 : 6)
                        if lastVisibleAssistantRowID == nil && !turnFiles.isEmpty {
                            cloudDeliverablesSection(files: turnFiles, trailingTexts: trailingTexts)
                        }
                        if hasInlineStatus && entryIndex == entries.count - 1 {
                            runStatus(snapshot)
                        }
                    }
                    .remoteConversationRow(
                        top: ConversationMessageSpacing.top(role: "assistant"),
                        bottom: snapshot.toolPrecedesAnsweredQuestion(at: entryIndex + 1, in: entries)
                            ? 4 : ConversationMessageSpacing.bottom(role: "assistant")
                    )
                }
            }
            .id(entry.id)
            if let run = entry.runId, let receipts = cards[run],
               entryIndex + 1 == entries.count || entries[entryIndex + 1].runId != run {
                ForEach(receipts) { card in
                    ScheduleAgentCard(cloud: cloud, reference: card,
                                      visible: scheduleVisible && applicationActive && isActive && !readingEarlierRun,
                                      showSchedule: showSchedule)
                        .remoteConversationRow()
                }
            }
            if let id = entry.runId, id != snapshot.run?.id,
               (entryIndex + 1 == entries.count || entries[entryIndex + 1].runId != id),
               let run = cloud.previousRuns[id] {
                if hasImageTool(id, in: snapshot) {
                    imageOperationsPanel(run: id, snapshot: snapshot)
                }
                let fallbackCredits: TurnCreditsDisplay? = lastAssistantRowByRun[id] == nil
                    ? cloud.turnUsage(for: id)?.display(runIsTerminal: run.isTerminal)
                    : nil
                if run.status == "failed" {
                    VStack(alignment: .leading, spacing: 6) {
                        CloudFailureNotice(run: run, taskID: snapshot.task.id, historical: true)
                        if let credits = fallbackCredits {
                            RemoteCreditsLabel(credits: credits)
                        }
                    }
                    .remoteConversationRow()
                } else if run.status == "cancelled", let status = Self.statusLabel(run.status) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(status).lobsterFont(.secondaryBody)
                        if let credits = fallbackCredits {
                            RemoteCreditsLabel(credits: credits)
                        }
                    }
                    .remoteConversationRow()
                } else if let credits = fallbackCredits {
                    RemoteCreditsLabel(credits: credits)
                        .remoteConversationRow()
                }
            }
        }
        if !snapshot.unassignedFiles.isEmpty {
            cloudDeliverablesSection(files: snapshot.unassignedFiles, trailingTexts: [])
                .remoteConversationRow()
        }
    }

    @ViewBuilder private func responseSections(
        _ sections: [CloudTaskSnapshot.ResponseSection],
        snapshot: CloudTaskSnapshot,
        isRunInProgress: Bool,
        isActivelyStreaming: Bool,
        isFoldedProcess: Bool,
        linkContext: RemoteMarkdownArtifactLinkContext,
        turnFiles: [CloudTaskSnapshot.Item],
        trailingTexts: [String],
        deliverablesHostRowID: String?,
        fallbackRunID: String?,
        lastAssistantRowByRun: [String: String]
    ) -> some View {
        VStack(alignment: .leading, spacing: isFoldedProcess ? 2 : 8) {
            ForEach(Array(sections.enumerated()), id: \.element.id) { index, section in
                switch section {
                case .activity(_, let steps):
                    let isTailSection = index == sections.count - 1
                    let hasRunningTool = isRunInProgress && steps.contains { step in
                        if case .tool(let row) = step { return row.item.status == "running" }
                        return false
                    }
                    let isLive = !isFoldedProcess && isTailSection && (isActivelyStreaming || hasRunningTool)
                    RemoteActivityWindowView(
                        blocks: steps, tools: steps.compactMap { $0.remoteToolState(run: runFor(runId: $0.runId, in: snapshot)) },
                        isLive: isLive, scrollEarlierSteps: true, blockForEntry: \.remoteBlock
                    ) { step, onExpansionChanged in
                        switch step {
                        case .thinking(_, let text, _, _, let activityOnly):
                            if activityOnly {
                                RemoteProcessNoticeLabel(text: text, icon: .activityThinking)
                                    .frame(minHeight: 44, alignment: .leading)
                            } else {
                                ConversationThinkingStep(
                                    text: text,
                                    isThinkingActive: isLive && step.id == steps.last?.id,
                                    onExpansionChanged: onExpansionChanged
                                ) { EmptyView() }
                                .modifier(LobsterLiveRowEntrance(enabled: isLive))
                            }
                        case .tool(let row):
                            CloudToolRowView(
                                cloud: cloud, taskID: snapshot.task.id, row: row,
                                run: runFor(runId: row.item.runId, in: snapshot),
                                allowsLiveActivity: isLive,
                                titleBuilder: toolTitle,
                                statusBuilder: toolStatus,
                                onExpansionChanged: onExpansionChanged
                            )
                            .modifier(LobsterLiveRowEntrance(enabled: isLive))
                        }
                    }
                case .row(let row):
                    if row.kind == .artifact {
                        // Turn artifacts render together in the unified deliverable slot below the answer.
                        EmptyView()
                    } else if isFoldedProcess {
                        VStack(alignment: .leading, spacing: 6) {
                            messageContent(
                                row.item,
                                isStreaming: false,
                                isProcess: true,
                                artifactLinks: linkContext,
                                onOpenArtifactLink: { openCloudArtifactByLinkID($0, in: snapshot) }
                            )
                        }
                        .modifier(RemoteProcessContentStyle())
                        .padding(.bottom, 6)
                    } else {
                        VStack(alignment: .leading, spacing: 8) {
                            let isLiveMessage = row.item.role == "assistant" &&
                                row.item.runId == snapshot.run?.id && snapshot.run?.isTerminal == false
                            let smoothReveal = shouldSmoothReveal(row.item, in: snapshot)
                            let revealKey = "cloud:\(snapshot.task.id):\(row.id)"
                            ConversationMessageStack(alignment: .leading) {
                                messageContent(
                                    row.item,
                                    isStreaming: isLiveMessage,
                                    prefersSmoothReveal: smoothReveal,
                                    revealID: revealKey,
                                    artifactLinks: linkContext,
                                    onOpenArtifactLink: { openCloudArtifactByLinkID($0, in: snapshot) }
                                )
                                if row.id == deliverablesHostRowID && !turnFiles.isEmpty {
                                    cloudDeliverablesSection(files: turnFiles, trailingTexts: trailingTexts)
                                }
                                let effectiveRunID = row.item.runId ?? fallbackRunID
                                let run = effectiveRunID.flatMap { $0 == snapshot.run?.id ? snapshot.run : cloud.previousRuns[$0] }
                                let runIsTerminal = run?.isTerminal ?? (snapshot.run?.isTerminal == true)
                                if case .row = sections.last, row.item.role == "assistant",
                                   row.item.contentRef == nil, !row.item.displayText.isEmpty,
                                   runIsTerminal {
                                    let turnCredits: TurnCreditsDisplay? = {
                                        guard let effectiveRunID,
                                              lastAssistantRowByRun[effectiveRunID] == row.id else { return nil }
                                        return cloud.turnUsage(for: effectiveRunID)?.display(runIsTerminal: runIsTerminal)
                                    }()
                                    ConversationAssistantFooter(
                                        timestamp: row.item.createdAt.map(RemoteSessionLabels.messageTime),
                                        modelName: run?.selection?.model?.replyLabel(legacy: row.item.modelLabel) ?? row.item.modelLabel,
                                        credits: turnCredits,
                                        copied: copiedMessageID == row.id,
                                        canCopy: true,
                                        copy: { copy(row) }
                                    ) {
                                        ConversationShareButton {
                                            for message in snapshot.messages.items where message.assets?.isEmpty == false {
                                                if let id = message.messageId, cloud.originalFiles[id] == nil { cloud.loadOriginals(message: id) }
                                            }
                                            AppAnalytics.record(.navigation, [.page: "conversation_share", .entry: "cloud_conversation"])
                                            conversationShare = ConversationShareRequest(messageID: row.item.messageId ?? "")
                                        }
                                    }
                                }
                            }
                        }
                        .modifier(LobsterLiveRowEntrance(enabled: shouldSmoothReveal(row.item, in: snapshot) && !RemoteMarkdownRevealTracker.hasCompleted("cloud:\(snapshot.task.id):\(row.id)")))
                    }
                }
            }
        }
    }

    private func questionCard(_ row: CloudTaskSnapshot.Row, snapshot: CloudTaskSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 7) {
                Image(systemName: "sparkles")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(LobsterTheme.Colors.accent)
                Text(L10n.source("需要你的确认"))
                    .lobsterFont(.badge)
                    .foregroundColor(LobsterTheme.Colors.accent)
                Spacer()
            }
            RemoteReadableText(
                source: row.item.prompt ?? L10n.text("cloud.history.questions"),
                markdown: true,
                foregroundColor: LobsterTheme.Colors.titleText,
                typography: .body
            )
            if snapshot.canAnswer(row.item) {
                Button {
                    LobsterHaptics.play(.primaryAction)
                    AppAnalytics.record(.conversation, [.page: "cloud_conversation", .operation: "reopen_question"])
                    deferredQuestion = nil
                } label: {
                    Text(L10n.source("待回答"))
                        .lobsterFont(.buttonLabel)
                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
                }
                .buttonStyle(LobsterScalePressStyle())
            } else if let status = row.item.questionStatus {
                Text(status)
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(LobsterTheme.Colors.elevatedSurface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.accent.opacity(0.28), lineWidth: 1)
        )
        .shadow(color: LobsterTheme.Colors.surfaceShadow.opacity(0.55), radius: 8, y: 3)
    }

    private func copyUserMessage(_ row: CloudTaskSnapshot.Row) {
        let text = ScheduleAgentDraft.untag(row.item.displayText) ?? row.item.displayText
        guard !text.isEmpty else { return }
        UIPasteboard.general.string = text
        AppAnalytics.record(.conversation, [.operation: "copy_user_message", .page: "cloud_conversation"])
        LobsterHaptics.play(.copied)
        Toast(text: L10n.source("已复制"), duration: 1.5).show()
    }

    private func copy(_ row: CloudTaskSnapshot.Row) {
        UIPasteboard.general.string = row.item.displayText
        AppAnalytics.record(.conversation, [.operation: "copy_reply", .page: "cloud_conversation"])
        LobsterHaptics.play(.copied)
        copiedMessageID = row.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
            if copiedMessageID == row.id { copiedMessageID = nil }
        }
    }

    private func cloudDeliverableItem(for file: CloudTaskSnapshot.Item) -> ConversationDeliverableItem {
        let canOpen = file.downloadSize != nil && file.artifactId.map(CloudWorkspace.validID) == true
        let name = file.resolvedFileName ?? file.artifactId ?? L10n.text("cloud.history.artifacts")
        return ConversationDeliverableItem(
            id: file.artifactVersionID,
            fileName: name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes.flatMap(Int64.init),
            availability: canOpen ? .ready : .unavailable,
            statusText: nil,
            canOpen: canOpen,
            transferState: cloud.artifactDownloadStates[file.artifactVersionID],
            isDownloadOnly: file.isDownloadOnly
        )
    }

    private func cloudArtifactLinkContext(
        turnFiles: [CloudTaskSnapshot.Item],
        snapshot: CloudTaskSnapshot
    ) -> RemoteMarkdownArtifactLinkContext {
        var seen = Set<String>()
        var entries: [RemoteMarkdownArtifactLinkContext.Entry] = []
        for file in (turnFiles + snapshot.artifacts.items) {
            let key = file.artifactVersionID
            guard seen.insert(key).inserted else { continue }
            let canOpen = file.downloadSize != nil && file.artifactId.map(CloudWorkspace.validID) == true
            for name in file.artifactLinkNames {
                entries.append(.init(
                    id: key,
                    fileName: name,
                    availability: canOpen ? .ready : .unavailable,
                    canOpen: canOpen
                ))
            }
        }
        return RemoteMarkdownArtifactLinkContext(entries: entries)
    }

    private func openCloudArtifactByLinkID(_ linkID: String, in snapshot: CloudTaskSnapshot) {
        guard let file = snapshot.artifacts.items.first(where: { $0.artifactVersionID == linkID || $0.artifactId == linkID }) else {
            showComposerFeedback(L10n.text("artifact.link.unavailable"))
            return
        }
        let item = cloudDeliverableItem(for: file)
        guard item.canOpen else {
            showComposerFeedback(item.unavailableFeedbackMessage)
            return
        }
        cloud.download(file, entry: "markdown_link")
    }

    private func exportCloudArtifact(_ file: CloudTaskSnapshot.Item, messageID: String? = nil) {
        let key = file.artifactVersionID
        guard exportingArtifactID == nil else { return }
        exportingArtifactID = key
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "export", .page: "cloud_conversation", .entry: "message",
            .resourceSource: messageID == nil ? "artifact" : "input_attachment"])
        let name = file.resolvedFileName ?? file.artifactId ?? file.assetId ?? L10n.source("文件")
        cloud.fetchFile(file, messageID: messageID) { result in
            switch result {
            case .failure(let error):
                analytics.fail(error)
                exportingArtifactID = nil
                showComposerFeedback(cloudUserMessage(error))
            case .success(let url):
                let displayName = WrappedVideoFile.displayName(name, key: WrappedVideoFile.historyKey(["cloud", cloud.preferenceKey, file.sha256]))
                ConversationArtifactFileExporter.prepare(url: url, name: displayName) { exportResult in
                    analytics.finish(exportResult, success: "ready")
                    exportingArtifactID = nil
                    switch exportResult {
                    case .success(let prepared):
                        cardExportDirectory = prepared.directory
                        cardExport = prepared
                    case .failure(let error):
                        showComposerFeedback(error.localizedDescription)
                    }
                }
            }
        }
    }

    @ViewBuilder private func cloudDeliverablesSection(
        files: [CloudTaskSnapshot.Item],
        trailingTexts: [String]
    ) -> some View {
        let byID = Dictionary(files.map { ($0.artifactVersionID, $0) }, uniquingKeysWith: { first, _ in first })
        let items = files.map(cloudDeliverableItem(for:))
        ConversationDeliverablesSection(
            items: items,
            trailingReplyTexts: trailingTexts,
            exportingID: exportingArtifactID,
            onOpen: { item in
                guard let file = byID[item.id] else { return }
                guard item.canOpen else {
                    showComposerFeedback(item.unavailableFeedbackMessage)
                    return
                }
                cloud.download(file)
            },
            onExport: { item in
                guard let file = byID[item.id], item.canOpen else { return }
                exportCloudArtifact(file)
            },
            loadImageThumbnail: { item, completion in
                guard let file = byID[item.id] else { completion(.failure(RemoteArtifactFileError.unavailable)); return }
                cloud.fetchInlineImageData(for: file) { data in
                    guard let data else { completion(.failure(RemoteArtifactFileError.unavailable)); return }
                    DispatchQueue.global(qos: .userInitiated).async {
                        let image = UIImage(data: data)
                        DispatchQueue.main.async {
                            if let image { completion(.success(image)) }
                            else { completion(.failure(RemoteArtifactFileError.invalidResponse)) }
                        }
                    }
                }
            }
        )
    }

    private func fileButton(_ file: CloudTaskSnapshot.Item) -> some View {
        let item = cloudDeliverableItem(for: file)
        return ConversationDeliverableCard(
            item: item,
            variant: .primary,
            isExporting: exportingArtifactID == item.id,
            onOpen: {
                guard item.canOpen else {
                    showComposerFeedback(item.unavailableFeedbackMessage)
                    return
                }
                cloud.download(file)
            },
            onExport: item.canOpen ? { exportCloudArtifact(file) } : nil
        )
    }

    @ViewBuilder private func messageContent(
        _ item: CloudTaskSnapshot.Item,
        isStreaming: Bool = false,
        isProcess: Bool = false,
        prefersSmoothReveal: Bool = false,
        revealID: String? = nil,
        artifactLinks: RemoteMarkdownArtifactLinkContext = .empty,
        onOpenArtifactLink: ((String) -> Void)? = nil
    ) -> some View {
        if item.contentRef != nil {
            Button(L10n.text("cloud.history.full")) { cloud.loadContent(item) }
                .lobsterFont(.emphasis)
                .foregroundColor(LobsterTheme.Colors.accent)
                .frame(minHeight: 44).disabled(cloud.detailLoading)
        } else if !item.displayText.isEmpty {
            if item.role == "user", let text = ScheduleAgentDraft.untag(item.displayText) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 4) {
                        Image(systemName: "clock").accessibilityHidden(true)
                        Text(L10n.text("cloud.schedule.title"))
                    }
                    .font(.caption).foregroundStyle(.secondary)
                    ConversationUserMessageText(source: text)
                }
            } else if item.role == "user" { ConversationUserMessageText(source: item.displayText) }
            else {
                RemoteMarkdownView(
                    source: item.displayText,
                    tone: isProcess ? .process : .primary,
                    isStreaming: isStreaming,
                    prefersSmoothReveal: prefersSmoothReveal,
                    showsInitialStreamingSnapshot: true,
                    revealID: revealID,
                    artifactLinks: artifactLinks,
                    onOpenArtifactLink: onOpenArtifactLink
                )
            }
        }
        if let id = item.messageId, item.assets?.isEmpty == false,
           cloud.capabilities?.features.inputAttachmentHistory == true {
            if let files = cloud.originalFiles[id] {
                let groups = ConversationAttachmentLayout.groups(files) { file in
                    item.role == "user" && file.canShowInputThumbnail
                }
                VStack(spacing: 8) {
                    ConversationAttachmentRows(groups: groups) { file in
                        let isDownloading: Bool = {
                            if case .downloading = cloud.artifactDownloadStates[file.artifactVersionID] { return true }
                            return false
                        }()
                        CloudInputAttachment(cloud: cloud, file: file, messageID: id, isDownloading: isDownloading)
                            .id([cloud.preferenceKey, cloud.openedTask?.id, id, file.artifactVersionID, file.sha256])
                    }
                }
            } else {
                Button {
                    cloud.loadOriginals(message: id)
                } label: {
                    HStack(spacing: 6) {
                        LobsterIcon(.documentFilled, size: 15)
                        Text(L10n.text("cloud.files.originals")).lobsterFont(.emphasis)
                    }
                    .foregroundColor(LobsterTheme.Colors.accent)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Capsule().fill(LobsterTheme.Colors.accent.opacity(0.10)))
                }
                .buttonStyle(LobsterScalePressStyle())
                .frame(minHeight: 40)
                .task(id: id) { cloud.loadOriginals(message: id, reportError: false) }
            }
        }
    }
}

private struct CloudInputAttachment: View {
    let cloud: CloudWorkspace
    let file: CloudTaskSnapshot.Item
    let messageID: String
    let isDownloading: Bool
    @State private var thumbnail: UIImage?

    private var cacheKey: String {
        ["input", cloud.preferenceKey, cloud.openedTask?.id, messageID, file.artifactVersionID, file.sha256]
            .compactMap { $0 }.joined(separator: "/")
    }

    var body: some View {
        let name = WrappedVideoFile.messageCardName(file.resolvedFileName ?? L10n.text("cloud.files.originals"),
            key: WrappedVideoFile.historyKey(["cloud", cloud.preferenceKey, file.sha256]))
        Button {
            cloud.download(file, messageID: messageID)
        } label: {
            if let thumbnail {
                Image(uiImage: thumbnail)
                    .resizable().scaledToFit()
                    .frame(maxWidth: 240, maxHeight: 260)
                    .cornerRadius(10)
                    .accessibilityLabel(Text(name))
                    .overlay { if isDownloading { LobsterActivityIndicator(size: 18) } }
            } else {
                let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
                HStack(spacing: 8) {
                    ArtifactFoldedSheetIcon(style: ConversationArtifactDescriptor.describe(
                        fileName: name, mimeType: file.mimeType).iconStyle, size: 18)
                    Text(name).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.primaryText)
                        .lineLimit(2)
                    if isDownloading { LobsterActivityIndicator(size: 16) }
                }
                .padding(10)
                .frame(minHeight: 44)
                .background(shape.fill(Color(dynamicLight: 0xFFFFFF, dark: 0x383C49)))
                .overlay(shape.strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
                .contentShape(shape)
            }
        }
        .buttonStyle(PlainButtonStyle())
        .disabled(cloud.transferring)
        .onAppear(perform: loadThumbnail)
    }

    private func loadThumbnail() {
        guard thumbnail == nil, file.canShowInputThumbnail else { return }
        let key = cacheKey
        if let cached = ConversationInlineImageCache.shared.image(forKey: key) {
            thumbnail = cached
            return
        }
        cloud.fetchInlineImageData(for: file, messageID: messageID) { data in
            guard let data else { return }
            DispatchQueue.global(qos: .userInitiated).async {
                guard let source = CGImageSourceCreateWithData(data as CFData, nil),
                      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                          kCGImageSourceCreateThumbnailFromImageAlways: true,
                          kCGImageSourceCreateThumbnailWithTransform: true,
                          kCGImageSourceThumbnailMaxPixelSize: 720
                      ] as CFDictionary) else { return }
                DispatchQueue.main.async {
                    guard cacheKey == key else { return }
                    let preview = UIImage(cgImage: image)
                    ConversationInlineImageCache.shared.store(preview, forKey: key)
                    thumbnail = preview
                }
            }
        }
    }
}

private struct CloudAnsweredQuestionRow: View {
    let summary: String
    let prompt: String?
    @State private var isExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                LobsterHaptics.play(.selectionChanged)
                isExpanded.toggle()
            } label: {
                RemoteProcessRowLabel(title: L10n.text("cloud.answer.answered"), summary: summary,
                                      icon: .check, isExpanded: isExpanded)
            }
            .buttonStyle(.plain)
            .accessibilityValue(Text(L10n.text(isExpanded ? "remote.error.expanded" : "remote.error.collapsed")))

            if isExpanded {
                // Keep the toggle in reach when the transcript follows the latest message.
                ConversationAdaptiveQuestionBody(maxHeight: 300) {
                    RemoteReadableText(
                        source: prompt ?? L10n.text("cloud.history.questions"),
                        markdown: true,
                        foregroundColor: LobsterTheme.Colors.titleText,
                        typography: .body
                    )
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(14)
                .background(LobsterTheme.Colors.elevatedSurface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
        }
    }
}

private struct CloudToolRowView: View {
    let cloud: CloudWorkspace
    let taskID: String
    let row: CloudTaskSnapshot.Row
    let run: CloudTaskSnapshot.Run?
    let allowsLiveActivity: Bool
    let titleBuilder: (CloudTaskSnapshot.Item, Bool, Bool, Bool) -> String
    let statusBuilder: (CloudTaskSnapshot.Item, CloudTaskSnapshot.Run?) -> String?
    let onExpansionChanged: (Bool) -> Void
    @State private var isExpanded = false
    @ScaledMetric(relativeTo: .body) private var firstLineHeight: CGFloat = 20
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 14

    var body: some View {
        let isLive = allowsLiveActivity && row.item.isExecutingTool
        let isFailed = ["failed", "cancelled"].contains(row.item.outcome ?? row.item.status)
        let isIncomplete = !isLive && !isFailed && (
            row.item.outcome == "unknown"
                || (run?.isTerminal == true && ["queued", "running", "waiting_user"].contains(row.item.status))
        )
        let title = titleBuilder(row.item, isLive, isFailed, isIncomplete)
        let status = statusBuilder(row.item, run)
        let summary = row.item.summary.flatMap { raw -> String? in
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty || trimmed == title ? nil : trimmed
        }
        let icon = RemoteActivityPresentation.stepKind(toolName: row.item.name).icon ?? .activityTool

        let input = row.item.toolInputText
        let output = row.item.toolOutputText
        if input != nil || output != nil || row.item.blocks?.contains(where: { $0.contentRef != nil }) == true || summary != nil || status != nil {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    LobsterHaptics.play(.selectionChanged)
                    var transaction = Transaction()
                    transaction.disablesAnimations = true
                    withTransaction(transaction) { isExpanded.toggle() }
                } label: {
                    RemoteProcessRowLabel(
                        title: title,
                        summary: (isFailed || isIncomplete || row.item.outcome == "not_started") ? status : nil,
                        icon: icon,
                        isLive: isLive,
                        isExpanded: isExpanded,
                        hasError: isFailed
                    )
                }
                .buttonStyle(PlainButtonStyle())
                .accessibilityValue(Text(L10n.text(isExpanded
                    ? "remote.error.expanded" : "remote.error.collapsed")))

                if isExpanded {
                    VStack(alignment: .leading, spacing: 12) {
                        toolPart("input", preview: input, isError: false)
                        toolPart("output", preview: output, isError: isFailed)
                        if input == nil && output == nil, let summary {
                            Text(verbatim: summary)
                                .lobsterFont(.secondaryBody)
                                .foregroundColor(LobsterTheme.Colors.processText)
                                .lineSpacing(4)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                        if let status {
                            Text(verbatim: status)
                                .lobsterFont(.caption)
                                .foregroundColor(isFailed ? LobsterTheme.Colors.notification : LobsterTheme.Colors.secondaryText)
                        }
                    }
                    .modifier(RemoteProcessContentStyle())
                    .padding(.bottom, 8)
                }
            }
            .onChange(of: isExpanded) { onExpansionChanged($0) }
        } else if isLive {
            HStack(alignment: .center, spacing: 6) {
                LobsterIcon(icon, size: iconSize)
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: iconSize, height: firstLineHeight)
                LobsterShimmerText(text: title, font: .secondaryBody)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 44)
        } else {
            RemoteProcessNoticeLabel(text: title, icon: icon)
                .frame(minHeight: 44, alignment: .leading)
        }
    }
    @ViewBuilder private func toolPart(_ part: String, preview: String?, isError: Bool) -> some View {
        let title = part == "input" ? L10n.source("工具参数") : L10n.source("执行结果")
        if let ref = row.item.blocks?.first(where: { $0.type == "tool_" + part })?.contentRef {
            CloudLongToolText(title: title, preview: preview, isError: isError) { reply in
                cloud.loadToolText(task: taskID, item: row.item, part: part, completion: reply)
            }
            .id(ref.url + ref.sha256)
        } else if let preview, !preview.isEmpty {
            RemoteToolTextSection(title: title, text: preview, isError: isError)
        }
    }
}

private struct CloudInlineRetry: View {
    let error: String
    let retry: () -> Void

    var body: some View {
        Button(action: retry) {
            HStack(spacing: 8) {
                Image(systemName: "arrow.clockwise")
                    .accessibilityHidden(true)
                Text(error)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .lobsterFont(.caption)
            .foregroundColor(LobsterTheme.Colors.secondaryText)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(Capsule().fill(LobsterTheme.Colors.surface))
            .overlay(Capsule().strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(L10n.source("重试")))
        .accessibilityValue(Text(error))
    }
}

private struct CloudLongToolText: View {
    let title: String
    let preview: String?
    let isError: Bool
    let load: (@escaping (Result<String, RemoteAPIError>) -> Void) -> Void
    @State private var result: Result<String, RemoteAPIError>?
    @State private var loading = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if case .success(let text) = result {
                Text(title).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                // Bound measurement as well as display for multi-megabyte results.
                Text(verbatim: String(text.prefix(2048)))
                    .font(.system(.footnote, design: .monospaced))
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .frame(maxHeight: 240, alignment: .top)
                    .hidden()
                    .overlay(CloudToolTextViewport(text: text, isError: isError))
            } else {
                if let preview { RemoteToolTextSection(title: title, text: preview, isError: isError) }
                if case .failure(let error) = result {
                    CloudInlineRetry(error: error.localizedDescription, retry: {
                        AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_tool"])
                        fetch()
                    })
                        .disabled(loading)
                        .accessibilityIdentifier("cloud.tool.retry")
                } else {
                    ProgressView().onAppear { fetch() }
                }
            }
        }
    }

    private func fetch() {
        guard !loading else { return }
        loading = true
        load { response in
            loading = false
            result = response
        }
    }
}

// A bounded, selectable viewport avoids laying out a multi-megabyte tool result
// as a single unbounded SwiftUI transcript row.
private struct CloudToolTextViewport: UIViewRepresentable {
    let text: String
    let isError: Bool

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.adjustsFontForContentSizeCategory = true
        view.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        view.backgroundColor = .secondarySystemBackground
        view.layer.cornerRadius = 9
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        view.textColor = isError ? .systemRed : .label
    }
}

private extension CloudTaskSnapshot.Item {
    var liveToolLabel: String {
        switch name {
        case "read": return "正在读取文件"
        case "write": return "正在写入文件"
        case "edit": return "正在修改文件"
        case "cloud_search": return "正在搜索网页"
        case "cloud_web_fetch": return "正在读取网页"
        case "ask_user_question": return "正在准备提问"
        case "cloud_exec", "exec", "bash", "shell": return "正在运行命令"
        default: return "正在调用工具"
        }
    }

    var questionKey: String { [runId, questionId, version].compactMap { $0 }.joined(separator: "/") }
    var questionStatus: String? {
        switch status {
        case "cancelled": return L10n.source("已取消")
        case "expired": return L10n.source("问题已过期")
        case "pending" where expiresAt.flatMap(RemoteISO8601.date(from:)).map({ $0 <= Date() }) == true:
            return L10n.source("问题已过期")
        default: return nil
        }
    }
}

private struct CloudFollowupModelSheet<Content: View>: View {
    let refresh: () -> Void
    let close: () -> Void
    let content: (ModelPricingStore) -> Content
    @Environment(\.modelPricingUser) private var pricingUser
    @Environment(\.dynamicTypeSize) private var typeSize
    @StateObject private var pricingStore = ModelPricingStore()

    init(refresh: @escaping () -> Void, close: @escaping () -> Void, @ViewBuilder content: @escaping (ModelPricingStore) -> Content) {
        self.refresh = refresh
        self.close = close
        self.content = content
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
            panel
                .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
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
                        accessibilityIdentifier: "cloud.followup.models.close",
                        action: close
                    )
                    Spacer(minLength: 8)
                    ModelPickerGlassCircleButton(
                        icon: .refresh,
                        accessibilityLabel: L10n.source("刷新"),
                        action: refresh
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)
            .padding(.bottom, 8)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    content(pricingStore)
                }
                .padding(.bottom, 28)
                .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
                .frame(maxWidth: .infinity)
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .modelPickerSheetSurface()
    }
}

private struct CloudAnswerView: View {
    @ObservedObject var cloud: CloudWorkspace
    let question: CloudTaskSnapshot.Item
    let height: CGFloat
    let later: () -> Void
    @Binding var text: String
    @Binding var selected: Set<String>
    @Environment(\.sizeCategory) private var sizeCategory
    @FocusState private var isInputFocused: Bool

    var body: some View {
        let busy = cloud.detailLoading || cloud.sending || cloud.pendingControl != nil || cloud.hasPendingTurn
        let answer = question.makeAnswer(text: text, selected: selected)
        let options = question.options ?? []
        let multiple = question.inputPolicy?.multiple != false
        let maxBodyHeight = min(340, max(108, height * 0.42))

        ConversationQuestionCard(
            title: L10n.text("conversation.question.title"),
            isModal: true,
            onDismiss: {
                isInputFocused = false
                LobsterHaptics.play(.selectionChanged)
                later()
            }
        ) {
            VStack(alignment: .leading, spacing: 0) {
                ConversationAdaptiveQuestionBody(maxHeight: maxBodyHeight) {
                    VStack(alignment: .leading, spacing: 8) {
                        RemoteReadableText(
                            source: question.prompt ?? L10n.text("cloud.history.questions"),
                            markdown: true,
                            foregroundColor: LobsterTheme.Colors.titleText,
                            typography: .body
                        )
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if !options.isEmpty {
                            VStack(spacing: 0) {
                                ForEach(Array(options.enumerated()), id: \.element.id) { index, option in
                                    if index > 0 {
                                        Rectangle()
                                            .fill(LobsterTheme.Colors.separator)
                                            .frame(height: 0.5)
                                    }
                                    conversationQuestionOption(
                                        label: option.label ?? option.id,
                                        description: option.description,
                                        selected: selected.contains(option.id),
                                        multiSelect: multiple,
                                        canRespond: !busy
                                    ) {
                                        LobsterHaptics.play(.selectionChanged)
                                        if selected.contains(option.id) { selected.remove(option.id) }
                                        else if multiple { selected.insert(option.id) }
                                        else { selected = [option.id] }
                                    }
                                }
                            }
                        }
                    }
                }

                if question.inputPolicy?.allowText != false {
                    TextField(L10n.text("conversation.question.replyPlaceholder"), text: $text)
                        .textFieldStyle(PlainTextFieldStyle())
                        .lobsterFont(size: 15, weight: .regular)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .focused($isInputFocused)
                        .submitLabel(.done)
                        .onSubmit { isInputFocused = false }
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
                                    isInputFocused
                                        ? LobsterTheme.Colors.composerFocusedBorder
                                        : LobsterTheme.Colors.questionInputBorder,
                                    lineWidth: isInputFocused ? 1.25 : 1
                                )
                        )
                        .disabled(busy)
                        .opacity(busy ? 0.6 : 1)
                        .padding(.top, options.isEmpty ? 14 : 10)
                }

                let submitTitle = cloud.pendingControl?.target == question.questionId
                    ? L10n.source("正在提交回答")
                    : L10n.text("cloud.answer.submit")
                let submitAction = {
                    isInputFocused = false
                    if let answer {
                        LobsterHaptics.play(.primaryAction)
                        cloud.authorizeSharing { cloud.control(.answer, question: question, answer: answer) }
                    }
                }
                let laterAction = {
                    isInputFocused = false
                    LobsterHaptics.play(.selectionChanged)
                    later()
                }

                if sizeCategory.isAccessibilityCategory {
                    VStack(spacing: 8) {
                        conversationQuestionAction(
                            title: submitTitle,
                            primary: true,
                            enabled: !busy && answer != nil,
                            fullWidth: true,
                            action: submitAction
                        )
                        conversationQuestionAction(
                            title: L10n.source("稍后"),
                            primary: false,
                            enabled: true,
                            fullWidth: true,
                            action: laterAction
                        )
                    }
                    .padding(.top, 16)
                } else {
                    HStack(spacing: 10) {
                        Spacer(minLength: 0)
                        conversationQuestionAction(
                            title: L10n.source("稍后"),
                            primary: false,
                            enabled: true,
                            action: laterAction
                        )
                        conversationQuestionAction(
                            title: submitTitle,
                            primary: true,
                            enabled: !busy && answer != nil,
                            action: submitAction
                        )
                    }
                    .padding(.top, 16)
                }
            }
        }
        .accessibilityAction(.escape, later)
    }
}

struct CloudFailureNotice: View {
    let failure: CloudFailure?
    let runID: String?
    let diagnostics: [String?]
    let historical: Bool

    init(run: CloudTaskSnapshot.Run, taskID: String, historical: Bool = false) {
        failure = run.displayFailure
        runID = CloudWorkspace.validID(run.id) ? run.id : nil
        diagnostics = [failure?.code, failure?.businessCode.map(String.init), taskID, run.id, run.attemptId]
        self.historical = historical
    }

    init(rejection: CloudWorkspace.RejectedTurn) {
        failure = rejection.failure
        runID = nil
        diagnostics = [rejection.failure.code, rejection.failure.businessCode.map(String.init),
                       rejection.taskID, rejection.diagnosticID]
        historical = false
    }

    var body: some View {
        if #available(iOS 16.0, *) {
            notice.menuOrder(.fixed)
        } else {
            notice
        }
    }

    private var notice: some View {
        VStack(alignment: .leading, spacing: MessageFooterLayout.contentSpacing) {
            message
                .accessibilityAction(named: Text(L10n.text("cloud.error.copyDiagnostics"))) {
                    copyDiagnostics()
                }
            if let runID {
                runFooter(runID)
            }
        }
    }

    @ViewBuilder private var message: some View {
        if let failure, failure.isPersonalCreditLimit {
            RemoteCreditsExhaustedCard(message: failure.message, isHistorical: historical, diagnosticActions: copyActions)
        } else {
            Text(failure?.message ?? L10n.source("执行失败"))
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.conversationText)
                .fixedSize(horizontal: false, vertical: true)
                .overlay {
                    ConversationScopedContextMenuOverlay(actions: copyActions, fixedOrder: true, cornerRadius: 8)
                }
        }
    }

    private var copyActions: [ConversationScopedContextMenuAction] {
        let image = UIImage(named: LobsterIconName.copy.rawValue)
        var actions: [ConversationScopedContextMenuAction] = []
        if let runID {
            actions.append(.init(title: L10n.text("cloud.error.copyRunID"), image: image) { copy(runID) })
        }
        actions.append(.init(title: L10n.text("cloud.error.copyDiagnostics"), image: image, handler: copyDiagnostics))
        return actions
    }

    @ScaledMetric(relativeTo: .body) private var captionSize = LobsterTypography.caption.pointSize

    private func runFooter(_ id: String) -> some View {
        let title = L10n.text("cloud.error.runID", id)
        let label = Text(verbatim: title)
            .lobsterFont(.caption)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("cloud.error.runID")
        let menu = Menu {
            ForEach(copyActions, id: \.title) { action in
                Button(action: action.handler) {
                    Label(action.title, image: LobsterIconName.copy.rawValue)
                }
            }
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: MessageFooterLayout.iconSize, weight: .medium))
                .frame(width: MessageFooterLayout.buttonWidth, height: MessageFooterLayout.buttonHeight)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.text("conversation.footer.more"))
        .accessibilityIdentifier("cloud.error.more")

        // Reserve the button width on every line, then anchor the menu to the last visible glyph.
        return Group {
            if #available(iOS 18.0, *) {
                label.overlayPreferenceValue(Text.LayoutKey.self) { layouts in
                    if let line = layouts.first?.layout.last {
                        let rect = line.typographicBounds.rect
                        menu.position(x: rect.maxX + MessageFooterLayout.buttonWidth / 2, y: rect.midY)
                    }
                }
            } else {
                label.overlay {
                    GeometryReader { proxy in
                        let rect = lastRunLine(title, width: proxy.size.width)
                        menu.position(x: rect.maxX + MessageFooterLayout.buttonWidth / 2, y: rect.midY)
                    }
                }
            }
        }
        .padding(.trailing, MessageFooterLayout.buttonWidth)
        .frame(minHeight: MessageFooterLayout.buttonHeight)
        .foregroundColor(LobsterTheme.Colors.secondaryText)
    }

    // Text.LayoutKey is unavailable before iOS 18.
    private func lastRunLine(_ title: String, width: CGFloat) -> CGRect {
        let storage = NSTextStorage(string: title, attributes: [.font: LobsterTypography.caption.uiFont(at: captionSize)])
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: CGSize(width: width, height: .greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        layout.ensureLayout(for: container)
        guard layout.numberOfGlyphs > 0 else { return .zero }
        return layout.lineFragmentUsedRect(forGlyphAt: layout.numberOfGlyphs - 1, effectiveRange: nil)
    }

    private func copyDiagnostics() {
        copy(diagnostics.compactMap { $0 }.joined(separator: "\n"))
    }

    private func copy(_ text: String) {
        UIPasteboard.general.string = text
        LobsterHaptics.play(.copied)
        Toast(text: L10n.source("已复制"), duration: 1.5).show()
    }
}

private struct CloudImageOperationPanel: View {
    @ObservedObject var cloud: CloudWorkspace
    let run: String
    let active: Bool
    let runActive: Bool
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var items: [CloudImageOperation] = []
    @State private var readID: UUID?
    @State private var submission = CloudImageOperation.Submission()
    @State private var needsRefresh = true
    @State private var error: String?
    @State private var readFailed = false

    @State private var quoteClock = Date.distantPast

    var body: some View {
        let now = max(Date(), quoteClock)
        let nextDeadline = items.compactMap(\.quoteDeadline).filter { $0 > now }.min()
        let visibleItems = items.filter { $0.showsStatusCard(at: now) }
        let loading = items.isEmpty && !readFailed && (needsRefresh || runActive)
        let showsContent = !visibleItems.isEmpty || submission.isSending || loading || error != nil
        if runActive || showsContent {
            // Keep the run's observation alive when an earlier image no longer needs a card.
            VStack(spacing: 0) {
                if showsContent { panelContent(visibleItems, loading: loading) }
            }
            .remoteConversationRow(top: showsContent ? 10 : 0, bottom: showsContent ? 10 : 0)
            .environment(\.defaultMinListRowHeight, 0)
            .task(id: nextDeadline) {
                guard let nextDeadline else { return }
                while nextDeadline > Date() {
                    let seconds = min(86400, max(0, nextDeadline.timeIntervalSinceNow))
                    do { try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) } catch { return }
                }
                quoteClock = Date()
            }
            .task(id: active ? runActive : nil) {
                guard active else { return }
                refresh()
                while !Task.isCancelled {
                    do { try await Task.sleep(nanoseconds: 4_000_000_000) } catch { return }
                    if !readFailed && (runActive || items.contains(where: \.pending)) { refresh() }
                }
            }
        }
    }

    private func panelContent(_ visibleItems: [CloudImageOperation], loading: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(visibleItems) { item in
                VStack(alignment: .leading, spacing: 6) {
                    imageStatusLabel([stateLabel(item), item.billingStatus == "refunded" ? L10n.text("cloud.image.refunded") : nil]
                        .compactMap { $0 }.joined(separator: " · "))
                    if item.state == "awaiting_confirmation", let quote = item.quote {
                        quoteDetails(quote, item: item)
                    }
                    if item.canCancel { imageAction("cancel", item) }
                    if item.canClaim { imageAction("claim", item) }
                }
            }
            if submission.isSending || loading { ProgressView() }
            if let error { imageStatusLabel(error) }
            if readFailed {
                conversationQuestionAction(title: L10n.text("cloud.image.retry"), primary: false,
                                           enabled: active && !submission.isSending) { refresh() }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func imageStatusLabel(_ label: String) -> some View {
        HStack(alignment: .top, spacing: 6) {
            // Measure one line in the label's font so wrapped text keeps the icon on its first line.
            Text(verbatim: String(label.prefix(1))).fixedSize().hidden()
                .frame(width: 16)
                .overlay(LobsterIcon(.photo, size: 15))
                .accessibilityHidden(true)
            Text(label)
        }
        .font(.subheadline)
        .foregroundColor(.secondary)
    }

    private func quoteDetails(_ quote: CloudImageOperation.Quote, item: CloudImageOperation) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(quote.prompt).font(.body)
            Text([quote.modelDisplayName, quote.params.size, quote.params.output_format.uppercased()].compactMap { $0 }.joined(separator: " · "))
                .font(.footnote).foregroundColor(.secondary)
            if RemoteISO8601.date(from: quote.expiresAt) != nil {
                Text(L10n.text("cloud.image.quote", quote.maxCredits, RemoteSessionLabels.messageTime(quote.expiresAt)))
                if item.permits("approve") {
                    if sizeCategory.isAccessibilityCategory {
                        VStack(spacing: 8) {
                            imageAction("approve", item)
                            imageAction("decline", item)
                        }
                    } else {
                        HStack(spacing: 10) {
                            imageAction("decline", item)
                            imageAction("approve", item)
                        }
                    }
                }
            }
        }
    }

    private func stateLabel(_ item: CloudImageOperation) -> String {
        if item.state == "succeeded" {
            switch item.deliveryStatus {
            case "pending": return L10n.text("cloud.image.delivering")
            case "failed": return L10n.text("cloud.image.deliveryFailed")
            default: break
            }
        }
        let states = ["awaiting_confirmation", "declined", "expired", "queued", "processing", "verifying", "succeeded", "failed", "timeout", "cancelled"]
        let key = states.contains(item.state) ? "cloud.image." + item.state : "cloud.image.unknown"
        return L10n.text(key)
    }

    private func refresh() {
        guard active, !submission.isSending, readID == nil else { return }
        let id = UUID()
        readID = id
        cloud.imageOperations(run: run) { result in
            guard readID == id else { return }
            readID = nil
            switch result {
            case .success(let page):
                if readFailed { error = nil }
                if page.items.contains(where: { item in
                    item.deliveryStatus == "ready" && !items.contains { $0.id == item.id && $0.deliveryStatus == "ready" }
                }) { cloud.refreshRunningTask() }
                items = page.items
                needsRefresh = false
                readFailed = false
            case .failure(let failure):
                needsRefresh = true
                readFailed = true
                error = cloudUserMessage(failure)
            }
        }
    }

    private func imageAction(_ action: String, _ item: CloudImageOperation) -> some View {
        let key = "cloud.image." + action
        let primary = action == "approve" || action == "claim"
        return conversationQuestionAction(title: L10n.text(key), primary: primary,
                                          enabled: active && !submission.isSending && !needsRefresh,
                                          fullWidth: action == "approve" || action == "decline") {
            let perform = { performImageAction(action, item, primary: primary) }
            if action == "approve" { cloud.authorizeSharing(perform) } else { perform() }
        }
        .padding(.top, 4)
        .accessibilityIdentifier("cloud.image." + action)
    }

    private func performImageAction(_ action: String, _ item: CloudImageOperation, primary: Bool) {
        guard !needsRefresh, active, let command = submission.begin(item, action: action) else { return }
        LobsterHaptics.play(primary ? .primaryAction : .selectionChanged)
        readID = nil
        error = nil
        cloud.submitImageCommand(run: run, operation: item, command: command) { result in
            submission.finish()
            needsRefresh = true
            if case .failure(let failure) = result {
                switch failure {
                case .server(_, _, _, let details) where details?.reason == "IMAGE_CREDITS_INSUFFICIENT":
                    error = L10n.text("cloud.image.insufficient")
                case .server(_, _, _, let details) where details?.reason == "BILLING_CONTEXT_CHANGED":
                    error = L10n.text("cloud.image.accountChanged")
                case .server(409, 48014, _, _): error = L10n.text("cloud.image.changed")
                default: error = cloudUserMessage(failure)
                }
            }
            refresh()
            cloud.refreshRunningTask()
        }
    }
}
