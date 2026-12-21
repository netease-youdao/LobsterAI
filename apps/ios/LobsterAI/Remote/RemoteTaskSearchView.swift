import SwiftUI
import UIKit

/// Unified sidebar search across both Cloud and Desktop tasks with independent capsule scope filtering.
struct UnifiedTaskSearchView: View {
    @ObservedObject var cloud: CloudWorkspace
    let hasCloud: Bool
    let hasDesktop: Bool
    let localSearchScope: RemoteOwnerScope?
    var entryID: UUID? = nil
    let isActive: Bool
    let back: () -> Void
    let openCloudTask: (CloudTaskSummary) -> Void
    let openDesktopSession: (RemoteSessionSummary, RemoteOwnerScope) -> Void

    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var scopeSelectionNamespace
    @State private var scopeFilter: TaskSearchScopeFilter = .all
    @State private var query = ""
    @State private var displayedQuery = ""
    @State private var desktopResults: [RemoteSessionSummary] = []
    @State private var hasLoadedDesktop = false
    @State private var desktopLoading = false
    @State private var desktopError: String?
    @State private var openingError: String?
    @State private var openingID: String?
    @State private var generation = UUID()
    @State private var scrollResetToken = UUID()
    @State private var pending: DispatchWorkItem?
    @State private var pendingUserInitiated = false
    @State private var initialized = false
    @State private var focused = false
    @State private var composing = false
    @State private var hasScrolled = false

    private var keyword: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var displayedTokens: [String] { displayedQuery.split(whereSeparator: \.isWhitespace).map(String.init) }
    private var showsScopeFilterBar: Bool { hasCloud && hasDesktop }

    private var effectiveScope: TaskSearchScopeFilter {
        if hasCloud && hasDesktop { return scopeFilter }
        if hasCloud { return .cloud }
        return .desktop
    }

    private var filteredCloudTasks: [CloudTaskSummary] {
        guard hasCloud, effectiveScope == .all || effectiveScope == .cloud else { return [] }
        let tokens = displayedTokens
        guard !tokens.isEmpty else { return cloud.tasks }
        return cloud.tasks.filter { task in
            tokens.allSatisfy { task.title.localizedCaseInsensitiveContains($0) }
        }
    }

    private var mergedResults: [UnifiedSearchResultItem] {
        UnifiedSearchMerger.merge(
            cloudTasks: filteredCloudTasks,
            desktopSessions: (hasDesktop && (effectiveScope == .all || effectiveScope == .desktop)) ? desktopResults : [],
            scope: effectiveScope,
            cloudDate: { $0.updatedAt.flatMap(RemoteISO8601.date) },
            desktopDate: { RemoteISO8601.date(from: $0.updatedAt) }
        )
    }

    private var isAnyLoading: Bool {
        let cloudBusy = hasCloud && (effectiveScope == .all || effectiveScope == .cloud) && cloud.listLoading
        let desktopBusy = hasDesktop && (effectiveScope == .all || effectiveScope == .desktop) && desktopLoading
        return cloudBusy || desktopBusy
    }

    private var showsSourceBadges: Bool {
        effectiveScope == .all && hasCloud && hasDesktop
    }

    var body: some View {
        let items = mergedResults
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        GeometryReader { geo in
                            Color.clear.preference(
                                key: TaskSearchScrollOffsetKey.self,
                                value: geo.frame(in: .named("unifiedSearch.scroll")).minY
                            )
                        }
                        .frame(height: 0)
                        .id("search.top")

                        if !items.isEmpty {
                            partialErrorRows
                            sectionHeader(count: items.count)
                        }

                        ForEach(items) { item in
                            resultRow(item)
                        }

                        if items.isEmpty && !isAnyLoading && !composing && hasSettled {
                            emptyState
                        }

                        footerSection(hasItems: !items.isEmpty)
                    }
                    .padding(.horizontal, 20)
                }
                .coordinateSpace(name: "unifiedSearch.scroll")
                .onPreferenceChange(TaskSearchScrollOffsetKey.self) { minY in
                    let scrolled = minY < -1
                    if scrolled != hasScrolled { hasScrolled = scrolled }
                }
                .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { _ in focused = false })
                .onChange(of: scrollResetToken) { _ in
                    hasScrolled = false
                    proxy.scrollTo("search.top", anchor: .top)
                }
            }
        }
        .lobsterTopBar {
            VStack(spacing: 0) {
                TaskSearchHeader(
                    query: $query,
                    focused: $focused,
                    isActive: isActive,
                    loading: isAnyLoading,
                    hasScrolled: hasScrolled && !showsScopeFilterBar,
                    back: back,
                    changed: { text, marked in
                        query = text
                        composing = marked
                        scheduleSearch(userInitiated: true)
                    },
                    submit: flushPendingSearch,
                    clear: {
                        query = ""
                        composing = false
                        scheduleSearch(force: true)
                    }
                )
                if showsScopeFilterBar {
                    scopeFilterBar
                }
            }
        }
        .frame(maxWidth: duo ? 760 : .infinity)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .onAppear {
            guard !initialized else { return }
            initialized = true
            if hasCloud && !cloud.hasLoadedTasks && !cloud.listLoading {
                cloud.loadTasks()
            }
            scheduleSearch(force: true)
        }
        .onChange(of: entryID) { _ in
            scopeFilter = .all
            query = ""
            displayedQuery = ""
            composing = false
            focused = false
            desktopResults = []
            hasLoadedDesktop = false
            desktopError = nil
            openingID = nil
            scrollResetToken = UUID()
            if hasCloud && !cloud.listLoading {
                cloud.loadTasks()
            }
            scheduleSearch(force: true)
        }
        .onChange(of: localSearchScope) { _ in
            desktopResults = []
            hasLoadedDesktop = false
            desktopError = nil
            openingID = nil
            scrollResetToken = UUID()
            scheduleSearch(force: true)
        }
        .onChange(of: isActive) { active in
            if active {
                guard initialized, !composing, pending == nil else { return }
                fetchDesktop(userInitiated: false, silent: true)
            } else {
                focused = false
                openingID = nil
            }
        }
        .onDisappear {
            pending?.cancel()
            pending = nil
            generation = UUID()
        }
        .alert(L10n.text("search.open_failed"), isPresented: Binding(
            get: { openingError != nil }, set: { if !$0 { openingError = nil } }
        )) {
            Button(L10n.source("确定"), role: .cancel) { openingError = nil }
        } message: { Text(openingError ?? "") }
    }

    private var hasSettled: Bool {
        switch effectiveScope {
        case .cloud:
            return cloud.hasLoadedTasks || cloud.listError != nil || !hasCloud
        case .desktop:
            return hasLoadedDesktop || desktopError != nil || !hasDesktop || localSearchScope == nil
        case .all:
            let cloudSettled = !hasCloud || cloud.hasLoadedTasks || cloud.listError != nil
            let desktopSettled = !hasDesktop || localSearchScope == nil || hasLoadedDesktop || desktopError != nil
            return cloudSettled && desktopSettled
        }
    }

    private var scopeFilterBar: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                scopePill(.all, title: L10n.text("drawer.filter.all"), id: "search.scope.all")
                scopePill(.cloud, title: L10n.text("drawer.filter.cloud"), id: "search.scope.cloud")
                scopePill(.desktop, title: L10n.text("drawer.filter.desktop"), id: "search.scope.desktop")
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .padding(.bottom, 10)

            LobsterTheme.Colors.subtleBorder
                .frame(height: 0.5)
                .opacity(hasScrolled ? 1 : 0)
                .animation(.easeInOut(duration: 0.15), value: hasScrolled)
        }
        .accessibilityIdentifier("search.scopeBar")
    }

    private func scopePill(_ target: TaskSearchScopeFilter, title: String, id: String) -> some View {
        let selected = scopeFilter == target
        return Button {
            guard scopeFilter != target else { return }
            LobsterHaptics.play(.selectionChanged)
            withAnimation(reduceMotion ? nil : LobsterTheme.Motion.snappy) {
                scopeFilter = target
            }
            scrollResetToken = UUID()
        } label: {
            Text(verbatim: title)
                .lobsterFont(size: 13, weight: selected ? .semibold : .medium)
                .foregroundColor(selected ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.secondaryText)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(minHeight: 30)
                .background {
                    if selected {
                        Capsule()
                            .fill(LobsterTheme.Colors.catalogFilterSelectedSurface)
                            .matchedGeometryEffect(id: "search.scope.selection", in: scopeSelectionNamespace)
                    } else {
                        Capsule()
                            .fill(LobsterTheme.Colors.homeAuxiliarySurface)
                    }
                }
                .contentShape(Capsule())
        }
        .buttonStyle(LobsterScalePressStyle(scale: 0.96))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(id)
    }

    @ViewBuilder private var partialErrorRows: some View {
        if effectiveScope != .desktop, hasCloud, cloud.listError != nil {
            searchPartialErrorBanner(
                message: L10n.text("drawer.partialError.cloud"),
                isLoading: cloud.listLoading
            ) {
                AppAnalytics.record(.history, [.operation: "retry", .page: "cloud_search"])
                cloud.retryTaskList()
            }
        }
        if effectiveScope != .cloud, hasDesktop, desktopError != nil {
            searchPartialErrorBanner(
                message: L10n.text("drawer.partialError.desktop"),
                isLoading: desktopLoading
            ) {
                AppAnalytics.record(.search, [.operation: "retry", .page: "search"])
                scheduleSearch(userInitiated: true, force: true)
            }
        }
    }

    private func searchPartialErrorBanner(message: String, isLoading: Bool, retry: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Text(message)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            Spacer(minLength: 4)
            Button(action: retry) {
                if isLoading {
                    LobsterActivityIndicator().scaleEffect(0.75)
                } else {
                    Text(L10n.text("search.retry"))
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.accent)
                }
            }
            .disabled(isLoading)
            .buttonStyle(TaskSearchRowStyle())
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(LobsterTheme.Colors.homeAuxiliarySurface)
        )
        .padding(.top, 10)
    }

    private func sectionHeader(count: Int) -> some View {
        HStack(spacing: 4) {
            Text(L10n.text(displayedQuery.isEmpty ? "search.recent" : "search.results"))
            if !displayedQuery.isEmpty {
                Text(verbatim: "(\(count))")
            }
        }
        .lobsterFont(.caption)
        .foregroundColor(LobsterTheme.Colors.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 12)
        .padding(.bottom, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private func resultRow(_ item: UnifiedSearchResultItem) -> some View {
        switch item {
        case .cloud(let task, _):
            let statusText = task.run.flatMap { CloudTaskDetailView.statusLabel($0.status) } ?? ""
            let parts = [showsSourceBadges ? L10n.text("cloud.target.title") : nil, statusText.isEmpty ? nil : statusText]
                .compactMap { $0 }
            let subtitle = parts.joined(separator: " · ")
            let timeText = task.updatedAt.flatMap(RemoteISO8601.date).map { RemoteSessionTimeFormatter.string(from: $0) }
            Button {
                focused = false
                openCloudTask(task)
            } label: {
                TaskSearchResultLabel(
                    title: task.title,
                    subtitle: subtitle,
                    timeText: timeText,
                    displayedTokens: displayedTokens,
                    sourceIsCloud: showsSourceBadges ? true : nil
                )
            }
            .buttonStyle(TaskSearchRowStyle())
            .accessibilityIdentifier("search.result.cloud.\(task.id)")

        case .desktop(let session, _):
            let deviceDisplay = DrawerDeviceNameFormatter.compactDisplayName(session.deviceName)
            let subtitle = [deviceDisplay.isEmpty ? nil : deviceDisplay, session.agent?.displayName]
                .compactMap { $0 }
                .filter { !$0.isEmpty }
                .joined(separator: " · ")
            let timeText = RemoteISO8601.date(from: session.updatedAt).map { RemoteSessionTimeFormatter.string(from: $0) }
            Button {
                selectDesktop(session)
            } label: {
                TaskSearchResultLabel(
                    title: session.displayTitle,
                    subtitle: subtitle,
                    isForked: session.isForked,
                    timeText: timeText,
                    displayedTokens: displayedTokens,
                    opening: openingID == session.sessionId,
                    sourceIsCloud: showsSourceBadges ? false : nil
                )
            }
            .buttonStyle(TaskSearchRowStyle())
            .disabled(openingID != nil)
            .accessibilityIdentifier("search.result.\(session.sessionId)")
        }
    }

    @ViewBuilder private var emptyState: some View {
        let blockingError: String? = {
            switch effectiveScope {
            case .cloud: return cloud.listError
            case .desktop: return desktopError
            case .all:
                if hasCloud && hasDesktop {
                    return (cloud.listError != nil && desktopError != nil) ? (desktopError ?? cloud.listError) : nil
                }
                return hasCloud ? cloud.listError : desktopError
            }
        }()
        if let error = blockingError {
            VStack(spacing: 12) {
                LobsterIcon(.alertCircle, size: 30)
                    .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 64, height: 64)
                    .background(LobsterTheme.Colors.homeAuxiliarySurface)
                    .clipShape(Circle())
                Text(error)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.center)
                Button(L10n.text("search.retry")) {
                    if effectiveScope != .desktop, hasCloud, cloud.listError != nil {
                        cloud.retryTaskList()
                    }
                    if effectiveScope != .cloud, hasDesktop, desktopError != nil {
                        scheduleSearch(userInitiated: true, force: true)
                    }
                }
                .frame(minWidth: 80, minHeight: 44)
                .foregroundColor(LobsterTheme.Colors.accent)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 64)
            .padding(.bottom, 24)
        } else {
            let emptyKey = effectiveScope == .cloud ? "cloud.history.empty" : "search.no_recent"
            TaskSearchEmptyLabel(hasQuery: !displayedTokens.isEmpty, emptyTitleKey: emptyKey)
        }
    }

    @ViewBuilder private func footerSection(hasItems: Bool) -> some View {
        let showsCloudMore = hasCloud && effectiveScope != .desktop && cloud.listCursor != nil && cloud.listError == nil
        if showsCloudMore {
            VStack(alignment: .leading, spacing: 4) {
                Text(L10n.text("cloud.search.scope"))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .padding(.top, 12)
                TaskListPageButton(
                    title: L10n.text("cloud.history.more"),
                    isLoading: cloud.listLoading,
                    leadingInset: 0
                ) {
                    AppAnalytics.record(.history, [.operation: "load_more", .page: "cloud_search"])
                    cloud.loadTasks(more: true)
                }
                .disabled(cloud.listLoading)
            }
            .padding(.bottom, 16)
        } else if hasItems && hasDesktop && effectiveScope != .cloud {
            Text(L10n.text("search.scope"))
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(24)
        }
    }

    private func scheduleSearch(userInitiated: Bool = false, force: Bool = false) {
        pending?.cancel()
        pending = nil
        guard !composing else {
            desktopLoading = false
            return
        }
        if !force, hasLoadedDesktop || !hasDesktop, desktopError == nil, keyword == displayedQuery {
            desktopLoading = false
            return
        }
        generation = UUID()
        desktopError = nil
        openingID = nil
        pendingUserInitiated = userInitiated
        let delay: TimeInterval = keyword.isEmpty ? 0 : 0.2
        if hasDesktop { desktopLoading = true }
        let work = DispatchWorkItem {
            pending = nil
            fetchDesktop(userInitiated: userInitiated, silent: false)
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    }

    private func flushPendingSearch() {
        guard let work = pending, !composing else { return }
        work.cancel()
        pending = nil
        fetchDesktop(userInitiated: pendingUserInitiated, silent: false)
    }

    private func fetchDesktop(userInitiated: Bool = false, silent: Bool = false) {
        let requestedQuery = keyword
        guard hasDesktop else {
            displayedQuery = requestedQuery
            desktopLoading = false
            hasLoadedDesktop = true
            return
        }
        guard let scope = localSearchScope else {
            displayedQuery = requestedQuery
            if !silent {
                desktopLoading = false
                if !hasCloud { desktopError = L10n.text("search.unavailable") }
            }
            return
        }
        let token = UUID()
        generation = token
        let analytics = !silent && userInitiated && isActive && !composing && !requestedQuery.isEmpty
            ? AppAnalytics.beginUserAction(.search, [.operation: "query", .page: "search"]) : nil
        if !silent {
            desktopLoading = true
            desktopError = nil
        }
        RemoteStore.shared.searchLocalSessions(scope: scope, query: "", limit: 100, offset: 0) { recentResult in
            guard generation == token, localSearchScope == scope else { return }
            switch recentResult {
            case .failure:
                if isActive { analytics?.finish(outcome: "failed") }
                displayedQuery = requestedQuery
                if !silent {
                    desktopLoading = false
                    desktopError = L10n.text("search.failed")
                }
            case .success(let recent):
                guard !requestedQuery.isEmpty else {
                    let queryChanged = displayedQuery != ""
                    desktopResults = recent
                    displayedQuery = ""
                    hasLoadedDesktop = true
                    if !silent {
                        desktopLoading = false
                        if queryChanged { scrollResetToken = UUID() }
                    }
                    return
                }
                RemoteStore.shared.searchLocalSessions(scope: scope, query: requestedQuery, limit: 100, offset: 0) { result in
                    guard generation == token, localSearchScope == scope else { return }
                    if !silent { desktopLoading = false }
                    switch result {
                    case .failure:
                        if isActive { analytics?.finish(outcome: "failed") }
                        displayedQuery = requestedQuery
                        if !silent { desktopError = L10n.text("search.failed") }
                    case .success(let titles):
                        let ids = Set(titles.map(\.sessionId))
                        let tokens = requestedQuery.split(whereSeparator: \.isWhitespace).map(String.init)
                        let recentMatches = recent.filter { session in
                            !ids.contains(session.sessionId) && tokens.allSatisfy { token in
                                session.title.localizedCaseInsensitiveContains(token)
                                    || (session.agent?.displayName.localizedCaseInsensitiveContains(token) ?? false)
                                    || (session.agent?.name.localizedCaseInsensitiveContains(token) ?? false)
                            }
                        }
                        let queryChanged = displayedQuery != requestedQuery
                        desktopResults = titles + recentMatches
                        displayedQuery = requestedQuery
                        hasLoadedDesktop = true
                        if !silent && queryChanged { scrollResetToken = UUID() }
                        if isActive {
                            let totalCount = mergedResults.count
                            analytics?.finish(outcome: "success", fields: [.resultCount: String(totalCount)])
                        }
                    }
                }
            }
        }
    }

    private func selectDesktop(_ session: RemoteSessionSummary) {
        guard let scope = localSearchScope, openingID == nil else { return }
        focused = false
        openingID = session.sessionId
        let token = generation
        RemoteStore.shared.loadSessionSummary(sessionId: session.sessionId, scope: scope) { result in
            guard isActive, openingID == session.sessionId, generation == token,
                  localSearchScope == scope else { return }
            openingID = nil
            switch result {
            case .success(let summary):
                guard let summary else {
                    desktopResults.removeAll { $0.sessionId == session.sessionId }
                    openingError = L10n.text("search.removed")
                    return
                }
                openDesktopSession(summary, scope)
            case .failure:
                openingError = L10n.text("search.failed")
            }
        }
    }
}

/// A retained local search destination: opening a conversation does not discard its query or list.
struct RemoteTaskSearchView: View {
    let localSearchScope: RemoteOwnerScope?
    var entryID: UUID? = nil
    let isActive: Bool
    let back: () -> Void
    let openSession: (RemoteSessionSummary, RemoteOwnerScope) -> Void
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var query = ""
    @State private var displayedQuery = ""
    @State private var results: [RemoteSessionSummary] = []
    @State private var hasLoaded = false
    @State private var loading = false
    @State private var error: String?
    @State private var openingError: String?
    @State private var openingID: String?
    @State private var generation = UUID()
    @State private var scrollResetToken = UUID()
    @State private var pending: DispatchWorkItem?
    @State private var pendingUserInitiated = false
    @State private var initialized = false
    @State private var focused = false
    @State private var composing = false
    @State private var hasScrolled = false

    init(
        localSearchScope: RemoteOwnerScope?,
        entryID: UUID? = nil,
        isActive: Bool,
        back: @escaping () -> Void,
        openSession: @escaping (RemoteSessionSummary, RemoteOwnerScope) -> Void
    ) {
        self.localSearchScope = localSearchScope
        self.entryID = entryID
        self.isActive = isActive
        self.back = back
        self.openSession = openSession
    }

    init(
        viewModel: RemoteSessionsViewModel,
        entryID: UUID? = nil,
        isActive: Bool,
        back: @escaping () -> Void,
        openSession: @escaping (RemoteSessionSummary, RemoteOwnerScope) -> Void
    ) {
        self.init(
            localSearchScope: viewModel.localSearchScope,
            entryID: entryID,
            isActive: isActive,
            back: back,
            openSession: openSession
        )
    }

    private var keyword: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var displayedTokens: [String] { displayedQuery.split(whereSeparator: \.isWhitespace).map(String.init) }

    private var searchNavigation: some View {
        TaskSearchHeader(query: $query, focused: $focused, isActive: isActive, loading: loading,
                         hasScrolled: hasScrolled, back: back, changed: { text, marked in
            query = text
            composing = marked
            scheduleSearch(userInitiated: true)
        }, submit: flushPendingSearch, clear: {
            query = ""; composing = false; scheduleSearch(force: true)
        })
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) {
                        GeometryReader { geo in
                            Color.clear.preference(
                                key: TaskSearchScrollOffsetKey.self,
                                value: geo.frame(in: .named("search.scroll")).minY
                            )
                        }
                        .frame(height: 0)
                        .id("search.top")
                        if !results.isEmpty, let error = error { retryView(error) }
                        if results.isEmpty && !loading && !composing && (hasLoaded || error != nil) {
                            emptyState
                        }
                        if !results.isEmpty {
                            sectionHeader
                        }
                        ForEach(results) { session in
                            Button(action: { select(session) }) { row(session) }
                                .buttonStyle(TaskSearchRowStyle())
                                .disabled(openingID != nil)
                                .accessibilityIdentifier("search.result.\(session.sessionId)")
                        }
                        if !results.isEmpty {
                            Text(L10n.text("search.scope"))
                                .lobsterFont(.caption)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .padding(24)
                        }
                    }
                    .padding(.horizontal, 20)
                }
                .coordinateSpace(name: "search.scroll")
                .onPreferenceChange(TaskSearchScrollOffsetKey.self) { minY in
                    let scrolled = minY < -1
                    if scrolled != hasScrolled { hasScrolled = scrolled }
                }
                .simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { _ in focused = false })
                .onChange(of: scrollResetToken) { _ in
                    hasScrolled = false
                    proxy.scrollTo("search.top", anchor: .top)
                }
            }
        }
        .lobsterTopBar { searchNavigation }
        .frame(maxWidth: duo ? 760 : .infinity)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
        .onAppear {
            guard !initialized else { return }
            initialized = true
            scheduleSearch(force: true)
        }
        .onChange(of: entryID) { _ in
            query = ""; displayedQuery = ""; composing = false; focused = false
            results = []; hasLoaded = false; error = nil; openingID = nil
            scrollResetToken = UUID()
            scheduleSearch(force: true)
        }
        .onChange(of: localSearchScope) { _ in
            results = []; displayedQuery = ""; hasLoaded = false; error = nil; openingID = nil
            scrollResetToken = UUID()
            scheduleSearch(force: true)
        }
        .onChange(of: isActive) { active in
            if active {
                guard initialized, !composing, pending == nil else { return }
                fetch(userInitiated: false, silent: true)
            } else {
                focused = false; openingID = nil
            }
        }
        .onDisappear { pending?.cancel(); pending = nil; generation = UUID() }
        .alert(L10n.text("search.open_failed"), isPresented: Binding(
            get: { openingError != nil }, set: { if !$0 { openingError = nil } }
        )) {
            Button(L10n.source("确定"), role: .cancel) { openingError = nil }
        } message: { Text(openingError ?? "") }
    }

    private var sectionHeader: some View {
        HStack(spacing: 4) {
            Text(L10n.text(displayedQuery.isEmpty ? "search.recent" : "search.results"))
            if !displayedQuery.isEmpty {
                Text(verbatim: "(\(results.count))")
            }
        }
        .lobsterFont(.caption)
        .foregroundColor(LobsterTheme.Colors.secondaryText)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 12)
        .padding(.bottom, 4)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var emptyState: some View {
        if let error = error {
            VStack(spacing: 12) {
                LobsterIcon(.alertCircle, size: 30).foregroundColor(LobsterTheme.Colors.supportingIcon)
                    .frame(width: 64, height: 64).background(LobsterTheme.Colors.homeAuxiliarySurface).clipShape(Circle())
                retryView(error)
            }.frame(maxWidth: .infinity).padding(.top, 64).padding(.bottom, 24)
        } else {
            TaskSearchEmptyLabel(hasQuery: !displayedQuery.isEmpty)
        }
    }

    private func retryView(_ message: String) -> some View {
        VStack(spacing: 8) {
            Text(message).lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .multilineTextAlignment(.center)
            Button(L10n.text("search.retry")) {
                AppAnalytics.record(.search, [.operation: "retry", .page: "search"])
                scheduleSearch(userInitiated: true, force: true)
            }
            .frame(minWidth: 80, minHeight: 44)
            .foregroundColor(LobsterTheme.Colors.accent)
        }.padding(.vertical, 16)
    }

    private func row(_ session: RemoteSessionSummary) -> some View {
        let subtitle = [session.deviceName, session.agent?.displayName].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let timeText = RemoteISO8601.date(from: session.updatedAt).map { RemoteSessionTimeFormatter.string(from: $0) }
        return TaskSearchResultLabel(title: session.displayTitle, subtitle: subtitle, isForked: session.isForked, timeText: timeText,
                                     displayedTokens: displayedTokens, opening: openingID == session.sessionId)
    }

    private func scheduleSearch(userInitiated: Bool = false, force: Bool = false) {
        pending?.cancel()
        pending = nil
        guard !composing else {
            loading = false
            return
        }
        if !force, hasLoaded, error == nil, keyword == displayedQuery {
            loading = false
            return
        }
        generation = UUID()
        error = nil
        openingID = nil
        loading = true
        pendingUserInitiated = userInitiated
        let work = DispatchWorkItem {
            pending = nil
            fetch(userInitiated: userInitiated, silent: false)
        }
        pending = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (keyword.isEmpty ? 0 : 0.2), execute: work)
    }

    private func flushPendingSearch() {
        guard let work = pending, !composing else { return }
        work.cancel()
        pending = nil
        fetch(userInitiated: pendingUserInitiated, silent: false)
    }

    /// Match desktop: at most 100 title matches, merged with Agent-name matches
    /// from the 100 recent tasks. The returned set is displayed without pagination.
    private func fetch(userInitiated: Bool = false, silent: Bool = false) {
        guard let scope = localSearchScope else {
            if !silent {
                loading = false
                error = L10n.text("search.unavailable")
            }
            return
        }
        let token = UUID()
        generation = token
        let requestedQuery = keyword
        let analytics = !silent && userInitiated && isActive && !composing && !requestedQuery.isEmpty
            ? AppAnalytics.beginUserAction(.search, [.operation: "query", .page: "search"]) : nil
        if !silent {
            loading = true
            error = nil
        }
        RemoteStore.shared.searchLocalSessions(scope: scope, query: "", limit: 100, offset: 0) { recentResult in
            guard generation == token, localSearchScope == scope else { return }
            switch recentResult {
            case .failure:
                if isActive { analytics?.finish(outcome: "failed") }
                if !silent {
                    loading = false
                    error = L10n.text("search.failed")
                }
            case .success(let recent):
                guard !requestedQuery.isEmpty else {
                    let queryChanged = displayedQuery != ""
                    results = recent
                    displayedQuery = ""
                    hasLoaded = true
                    if !silent {
                        loading = false
                        if queryChanged { scrollResetToken = UUID() }
                    }
                    return
                }
                RemoteStore.shared.searchLocalSessions(scope: scope, query: requestedQuery, limit: 100, offset: 0) { result in
                    guard generation == token, localSearchScope == scope else { return }
                    if !silent { loading = false }
                    switch result {
                    case .failure:
                        if isActive { analytics?.finish(outcome: "failed") }
                        if !silent { error = L10n.text("search.failed") }
                    case .success(let titles):
                        let ids = Set(titles.map(\.sessionId))
                        let tokens = requestedQuery.split(whereSeparator: \.isWhitespace).map(String.init)
                        let recentMatches = recent.filter { session in
                            !ids.contains(session.sessionId) && tokens.allSatisfy { token in
                                session.title.localizedCaseInsensitiveContains(token)
                                    || (session.agent?.displayName.localizedCaseInsensitiveContains(token) ?? false)
                                    || (session.agent?.name.localizedCaseInsensitiveContains(token) ?? false)
                            }
                        }
                        let queryChanged = displayedQuery != requestedQuery
                        results = titles + recentMatches
                        displayedQuery = requestedQuery
                        hasLoaded = true
                        if !silent && queryChanged { scrollResetToken = UUID() }
                        if isActive { analytics?.finish(outcome: "success", fields: [.resultCount: String(results.count)]) }
                    }
                }
            }
        }
    }

    private func select(_ session: RemoteSessionSummary) {
        guard let scope = localSearchScope, openingID == nil else { return }
        focused = false
        openingID = session.sessionId
        let token = generation
        RemoteStore.shared.loadSessionSummary(sessionId: session.sessionId, scope: scope) { result in
            guard isActive, openingID == session.sessionId, generation == token,
                  localSearchScope == scope else { return }
            openingID = nil
            switch result {
            case .success(let summary):
                guard let summary = summary else {
                    results.removeAll { $0.sessionId == session.sessionId }
                    openingError = L10n.text("search.removed")
                    return
                }
                openSession(summary, scope)
            case .failure: openingError = L10n.text("search.failed")
            }
        }
    }
}

private struct TaskSearchScrollOffsetKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

struct TaskSearchRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// UIKit exposes markedTextRange, so unfinished Chinese composition never triggers a query.
private struct TaskSearchTextField: UIViewRepresentable {
    @ScaledMetric(relativeTo: .body) private var fontSize = LobsterTypography.body.pointSize
    @Binding var text: String
    @Binding var focused: Bool
    let enabled: Bool
    let changed: (String, Bool) -> Void
    let submit: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UITextField {
        let field = UITextField()
        field.delegate = context.coordinator
        field.returnKeyType = .search
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.font = LobsterTypography.body.uiFont(at: fontSize)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        field.addTarget(context.coordinator, action: #selector(Coordinator.edit(_:)), for: .editingChanged)
        field.accessibilityIdentifier = "search.input"
        return field
    }
    func updateUIView(_ field: UITextField, context: Context) {
        context.coordinator.parent = self
        field.font = LobsterTypography.body.uiFont(at: fontSize)
        field.placeholder = L10n.text("search.placeholder")
        field.accessibilityLabel = L10n.text("search.placeholder")
        field.textColor = UIColor(LobsterTheme.Colors.primaryText)
        field.tintColor = UIColor(LobsterTheme.Colors.accent)
        if text.isEmpty && field.markedTextRange != nil { field.unmarkText() }
        if field.markedTextRange == nil && field.text != text { field.text = text }
        if enabled && focused && !field.isFirstResponder {
            DispatchQueue.main.async { [weak field, weak coordinator = context.coordinator] in
                guard let coordinator = coordinator, coordinator.parent.enabled,
                      coordinator.parent.focused, field?.window != nil else { return }
                field?.becomeFirstResponder()
            }
        } else if (!enabled || !focused) && field.isFirstResponder { field.resignFirstResponder() }
    }
    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: TaskSearchTextField
        init(_ parent: TaskSearchTextField) { self.parent = parent }
        @objc func edit(_ field: UITextField) {
            parent.changed(field.text ?? "", field.markedTextRange != nil)
        }
        func textFieldDidBeginEditing(_ textField: UITextField) { parent.focused = true }
        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            guard textField.markedTextRange == nil else { return false }
            parent.focused = false
            textField.resignFirstResponder()
            parent.submit()
            return true
        }
    }
}

struct TaskSearchHeader: View {
    @Environment(\.colorScheme) private var colorScheme
    @Binding var query: String
    @Binding var focused: Bool
    let isActive, loading, hasScrolled: Bool
    let back: () -> Void
    let changed: (String, Bool) -> Void
    let submit, clear: () -> Void
    @ScaledMetric(relativeTo: .body) private var searchFieldHeight: CGFloat = 44

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                LobsterNavigationBackButton {
                    focused = false
                    back()
                }
                .accessibilityIdentifier("search.back")
                HStack(spacing: 8) {
                    if loading {
                        LobsterActivityIndicator()
                            .frame(width: 18, height: 18)
                    } else {
                        LobsterIcon(.search, size: 18)
                            .foregroundColor(LobsterTheme.Colors.supportingIcon)
                    }
                    TaskSearchTextField(text: $query, focused: $focused, enabled: isActive,
                                        changed: changed, submit: submit)
                    .frame(height: max(44, searchFieldHeight))
                    if !query.isEmpty {
                        Button(action: { focused = true; clear() }) {
                            LobsterIcon(.closeCircleFilled, size: 18).frame(width: 44, height: 44)
                        }
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .accessibilityLabel(Text(L10n.text("search.clear")))
                    }
                }
                .padding(.leading, 12)
                .background(LobsterTheme.Colors.homeAuxiliarySurface)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .frame(minHeight: 56)
            .padding(.leading, LobsterTheme.Spacing.small)
            .padding(.trailing, 16)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            LobsterTheme.Colors.subtleBorder
                .frame(height: 0.5)
                .opacity(hasScrolled && colorScheme != .dark ? 1 : 0)
                .animation(.easeInOut(duration: 0.15), value: hasScrolled)
        }
    }
}

struct TaskSearchResultLabel: View {
    let title, subtitle: String
    var isForked = false
    let timeText: String?
    let displayedTokens: [String]
    var opening = false
    var sourceIsCloud: Bool? = nil
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric(relativeTo: .body) private var titleFontSize = LobsterTypography.cardTitle.pointSize

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 8) {
                highlighted(title.isEmpty ? L10n.source("未命名会话") : title)
                    .lobsterFont(.cardTitle)
                    .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .sessionForkIndicator(isForked && sourceIsCloud == nil)
                if opening { LobsterActivityIndicator() }
            }
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 4) {
                    if !subtitle.isEmpty || sourceIsCloud != nil {
                        subtitleLabel
                    }
                    if let timeText = timeText {
                        Text(timeText)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            } else {
                HStack(alignment: .top, spacing: 12) {
                    subtitleLabel
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if let timeText = timeText {
                        Text(timeText).lineLimit(1)
                    }
                }
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            }
        }
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, minHeight: 72, alignment: .leading)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) { LobsterTheme.Colors.subtleBorder.frame(height: 0.5) }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var subtitleLabel: some View {
        HStack(alignment: .center, spacing: 5) {
            if let sourceIsCloud {
                ExecutionLocationIcon(isCloud: sourceIsCloud, size: 11.5)
                    .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    .accessibilityHidden(true)
            }
            if isForked && sourceIsCloud != nil { SessionForkIcon(tint: LobsterTheme.Colors.tertiaryText) }
            Text(subtitle)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func highlighted(_ title: String) -> Text {
        var value = AttributedString(title)
        value.foregroundColor = LobsterTheme.Colors.primaryText
        for token in displayedTokens {
            var start = title.startIndex
            while start < title.endIndex,
                  let range = title.range(of: token, options: [.caseInsensitive], range: start..<title.endIndex) {
                if let lower = AttributedString.Index(range.lowerBound, within: value),
                   let upper = AttributedString.Index(range.upperBound, within: value) {
                    value[lower..<upper].foregroundColor = LobsterTheme.Colors.catalogAccent
                    value[lower..<upper].font = LobsterTypography.navigationTitle.font(at: titleFontSize)
                }
                start = range.upperBound
            }
        }
        return Text(value)
    }
}

struct TaskSearchEmptyLabel: View {
    let hasQuery: Bool
    var emptyTitleKey = "search.no_recent"
    var body: some View {
        VStack(spacing: 12) {
            LobsterIcon(.search, size: 30)
                .foregroundColor(LobsterTheme.Colors.supportingIcon)
                .frame(width: 64, height: 64)
                .background(LobsterTheme.Colors.homeAuxiliarySurface)
                .clipShape(Circle())
            Text(L10n.text(hasQuery ? "search.no_results" : emptyTitleKey))
                .lobsterFont(.cardTitle)
                .foregroundColor(LobsterTheme.Colors.primaryText)
            if hasQuery {
                Text(L10n.text("search.no_results_hint"))
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 64)
        .padding(.bottom, 24)
    }
}
