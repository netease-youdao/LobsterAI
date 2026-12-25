import SwiftUI
import UIKit
import os.log

struct UsageView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var model: UsageViewModel
    @ObservedObject private var loginClient: LoginClient
    @State private var focusRecords: Bool
    @State private var expandedAllCredits = false
    @State private var expandedLegacy = false
    @State private var expandedSessionID: String?
    @State private var hideTitles = true
    @State private var showRecordsInfo = false
    @State private var hasCompletedInitialLoad = false
    @State private var pendingPurchaseRefresh = false
    private let initialBalanceText: String?
    private let isFreeUser: Bool
    private let showsTrial: Bool
    private let onUpgrade: (() -> Void)?

    private static let canvasBackground = Color(dynamicLight: 0xF5F6FA, dark: 0x0B0C10)

    init(user: LoginUser,
         loginClient: LoginClient,
         initialBalanceText: String? = nil,
         focusRecords: Bool = false,
         isFreeUser: Bool = false,
         showsTrial: Bool = false,
         onUpgrade: (() -> Void)? = nil,
         onBalanceUpdated: ((Decimal) -> Void)? = nil) {
        let model = UsageViewModel(user: user)
        model.onBalanceUpdated = onBalanceUpdated
        _model = StateObject(wrappedValue: model)
        self.loginClient = loginClient
        _focusRecords = State(initialValue: focusRecords)
        self.initialBalanceText = initialBalanceText
        self.isFreeUser = isFreeUser
        self.showsTrial = showsTrial
        self.onUpgrade = onUpgrade
    }

    var body: some View {
        GeometryReader { viewport in
            let split = LobsterDuoLayout.usesColumns(enabled: duo, width: viewport.size.width,
                                                     largeText: sizeCategory.isAccessibilityCategory)
            ScrollViewReader { proxy in
                ScrollView(showsIndicators: false) {
                    LazyVStack(spacing: 16) {
                        LobsterAdaptiveColumns(split: split, spacing: 16) {
                            VStack(spacing: 16) {
                                balanceCard
                                creditBreakdownCard
                            }
                            .frame(maxWidth: split ? 360 : .infinity)

                            recordsCard
                                .id("usage-records")
                                .frame(maxWidth: .infinity)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 28)
                    .frame(maxWidth: LobsterDuoLayout.formContentWidth(enabled: duo, split: split))
                    .frame(maxWidth: .infinity)
                }
                .coordinateSpace(name: "usage-scroll")
                .environment(\.usageViewportHeight, viewport.size.height)
                .refreshable {
                    AppAnalytics.record(.usage, [.operation: "refresh"])
                    await model.refreshCredits()
                }
                .onChange(of: hasCompletedInitialLoad && !model.loading) { ready in
                    guard ready, focusRecords, !split else { return }
                    focusRecords = false
                    proxy.scrollTo("usage-records", anchor: .top)
                }
            }
        }
        .background(Self.canvasBackground)
        .lobsterFont(.body)
        .task {
            if !hasCompletedInitialLoad {
                if !model.hasCachedCredits {
                    try? await Task.sleep(nanoseconds: 280_000_000)
                    guard !Task.isCancelled else { return }
                }
                hasCompletedInitialLoad = true
            }
            await model.refreshCredits()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { await model.refreshCredits() }
        }
        .onReceive(AppleIAPCoordinator.shared.$accountRefreshRevision.dropFirst()) { _ in
            // A foreground refresh may already be reading the pre-purchase balance.
            pendingPurchaseRefresh = true
        }
        .onChange(of: pendingPurchaseRefresh && !model.loading && model.retrying.isEmpty) { ready in
            guard ready else { return }
            pendingPurchaseRefresh = false
            Task { await model.refreshCredits() }
        }
        .onAppear {
            AppAnalytics.record(.usage, [.operation: "view"])
            os_log("Usage screen appeared", log: AppLog.renderer, type: .info)
        }
        .lobsterAlert(isPresented: $showRecordsInfo) {
            LobsterAlert(title: Text(L10n.text("usage.recent")),
                message: Text(L10n.text("usage.records_web_hint")),
                dismissButton: .cancel(Text(L10n.text("usage.done"))))
        }
    }

    private var displayedBalance: String {
        model.balance.map { UsageFormat.credits($0.totalCreditsRemaining) } ?? initialBalanceText ?? "—"
    }

    private var balanceAmount: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(L10n.text("purchase.balance.title"))
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
            Text(displayedBalance)
                .lobsterFont(.displayTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .monospacedDigit()
                .minimumScaleFactor(0.7)
                .lineLimit(1)
        }
    }

    private var balanceRow: some View {
        HStack(spacing: 0) {
            balanceAmount
            Spacer(minLength: 12)
            if showsTrial {
                TrialEntryButton(placement: .usage)
            } else if isFreeUser, let onUpgrade {
                Button {
                    LobsterHaptics.play(.primaryAction)
                    onUpgrade()
                } label: {
                    Text(L10n.source("升级"))
                        .lobsterFont(size: 14, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.primaryActionText)
                        .padding(.horizontal, 16)
                        .frame(minHeight: 36)
                        .background(Capsule().fill(LobsterTheme.Colors.primaryActionSurface))
                        .frame(minHeight: 44)
                        .contentShape(Capsule())
                }
                .buttonStyle(LobsterScalePressStyle())
            }
        }
    }

    private var stackedTrial: some View {
        VStack(alignment: .leading, spacing: 6) {
            balanceAmount
            TrialEntryButton(placement: .usage)
        }
    }

    private var balanceCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            if showsTrial, #available(iOS 16.0, *) {
                ViewThatFits(in: .horizontal) {
                    balanceRow
                    stackedTrial
                }
            } else if showsTrial && (sizeCategory > .large || displayedBalance.count > 5) {
                stackedTrial
            } else {
                balanceRow
            }

            if !showsTrial, isFreeUser, let onUpgrade {
                Button {
                    LobsterHaptics.play(.primaryAction)
                    onUpgrade()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 13.5, weight: .medium))
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                        Text(L10n.source("升级解锁更多积分与权益"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.primaryText)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundColor(LobsterTheme.Colors.tertiaryText)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(LobsterTheme.Colors.secondarySurface)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(HomeRecentTaskButtonStyle())
            }

            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)

            // Fixed-height single-line today usage summary so loading never shifts layout.
            HStack(spacing: 8) {
                Text(L10n.text("usage.today_credits"))
                    .lobsterFont(.caption)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Spacer(minLength: 8)
                if let stats = model.stats {
                    let creditsText = UsageFormat.credits(stats.summary.todayCreditsUsed) + " " + L10n.text("usage.credits")
                    let tokensText = UsageFormat.todayTokens(stats.summary.todayTokensUsed) + " " + L10n.text("usage.tokens_unit")
                    Text("\(creditsText) · \(tokensText)")
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .monospacedDigit()
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                } else if model.errors["stats"] != nil {
                    Text(verbatim: "—")
                        .lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                } else {
                    UsageSkeletonBar(width: 132, height: 13)
                }
            }
            .frame(minHeight: 22)

            if model.errors["stats"] != nil {
                issue("stats")
            }
        }
        .usageCard()
    }

    /// Always-mounted Credit Breakdown card — directly readable with zero collapse/pop-in jitter.
    private var creditBreakdownCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(L10n.text("usage.credit_details"))
                    .lobsterFont(size: 14, weight: .medium)
                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                Spacer(minLength: 8)
            }
            .padding(.horizontal, 18)
            .padding(.top, 14)
            .padding(.bottom, 10)

            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
                .padding(.horizontal, 18)

            if let balance = model.balance {
                if balance.creditItems.isEmpty {
                    Text(L10n.text("usage.no_credits"))
                        .lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                        .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
                        .padding(.horizontal, 18)
                } else {
                    let items = balance.creditItems
                    let visibleItems = expandedAllCredits ? items : Array(items.prefix(3))
                    ForEach(Array(visibleItems.enumerated()), id: \.offset) { index, credit in
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(L10n.language == .english ? (credit.labelEn ?? credit.label) : credit.label)
                                    .lobsterFont(size: 15, weight: .regular)
                                    .foregroundColor(LobsterTheme.Colors.primaryText)
                                    .lineLimit(2)
                                Text(credit.expiresAt.map { L10n.text("usage.expires", String($0.prefix(10))) } ?? L10n.text("usage.no_expiry"))
                                    .lobsterFont(.caption)
                                    .foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 12)
                            Text(UsageFormat.credits(credit.creditsRemaining))
                                .lobsterFont(size: 15.5, weight: .semibold)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                                .monospacedDigit()
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                        .frame(minHeight: 60)

                        if index < visibleItems.count - 1 || items.count > 3 {
                            Rectangle()
                                .fill(LobsterTheme.Colors.separator)
                                .frame(height: 0.5)
                                .padding(.horizontal, 18)
                        }
                    }

                    if items.count > 3 {
                        Button {
                            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                                expandedAllCredits.toggle()
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(expandedAllCredits
                                    ? L10n.source("收起")
                                    : L10n.source("展开全部 (%lld)", items.count))
                                    .lobsterFont(.caption)
                                Image(systemName: expandedAllCredits ? "chevron.up" : "chevron.down")
                                    .font(.system(size: 10.5, weight: .semibold))
                            }
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .frame(maxWidth: .infinity, minHeight: 42)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(HomeRecentTaskButtonStyle())
                    }
                }
            } else if model.errors["balance"] != nil {
                issue("balance")
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .frame(minHeight: 60, alignment: .leading)
            } else {
                // Two fixed-height skeleton rows matching the typical credit breakdown height.
                ForEach(0..<2, id: \.self) { index in
                    HStack(alignment: .center, spacing: 12) {
                        VStack(alignment: .leading, spacing: 7) {
                            UsageSkeletonBar(width: index == 0 ? 116 : 92, height: 14)
                            UsageSkeletonBar(width: 84, height: 11)
                        }
                        Spacer(minLength: 12)
                        UsageSkeletonBar(width: 58, height: 15)
                    }
                    .padding(.horizontal, 18)
                    .frame(height: 60)
                    if index == 0 {
                        Rectangle()
                            .fill(LobsterTheme.Colors.separator)
                            .frame(height: 0.5)
                            .padding(.horizontal, 18)
                    }
                }
            }
        }
        .usageCard(padded: false)
    }

    private var recordsCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            Group {
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .top) {
                            recordsTitle
                            Spacer(minLength: 8)
                            titleVisibilityButton
                        }
                        recordsDateRange
                    }
                } else {
                    HStack(spacing: 4) {
                        recordsTitle
                        titleVisibilityButton
                        recordsDateRange
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.top, 8)
            .padding(.bottom, 4)

            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
                .padding(.horizontal, 18)

            VStack(alignment: .leading, spacing: 0) {
                issue("records")
                if let data = model.conversations {
                    if model.sessions.isEmpty && model.legacy.isEmpty {
                        Text(L10n.source("暂无消耗记录"))
                            .lobsterFont(.secondaryBody)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .frame(maxWidth: .infinity, minHeight: 72, alignment: .center)
                    } else {
                        ForEach(model.sessions) { group in
                            UsageConversationRow(service: model.service,
                                selection: UsageDetailSelection(group: group, snapshot: data.snapshotId, query: model.query),
                                hideTitles: hideTitles, expanded: Binding(
                                    get: { expandedSessionID == group.id },
                                    set: { isExpanded in
                                        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.24)) {
                                            expandedSessionID = isExpanded ? group.id : nil
                                        }
                                    }))
                                .id(group.id + data.snapshotId)
                            Rectangle()
                                .fill(LobsterTheme.Colors.separator)
                                .frame(height: 0.5)
                        }
                        paginationFooter(legacy: false)
                            .padding(.vertical, 8)
                        if !model.legacy.isEmpty {
                            DisclosureGroup(isExpanded: Binding(get: { expandedLegacy }, set: { expanded in
                                if expandedLegacy != expanded { AppAnalytics.record(.usage, [.operation: "toggle_legacy", .outcome: expanded ? "expanded" : "collapsed"]) }
                                expandedLegacy = expanded
                            })) {
                                ForEach(model.legacy) { call in
                                    UsageCallRow(call: call, hideTitles: hideTitles)
                                    Rectangle()
                                        .fill(LobsterTheme.Colors.separator)
                                        .frame(height: 0.5)
                                }
                                paginationFooter(legacy: true)
                                    .padding(.vertical, 6)
                            } label: {
                                Text(L10n.text("usage.unlinked", data.legacy.total))
                                    .lobsterFont(.secondaryBody)
                                    .frame(minHeight: 44)
                            }
                        }
                    }
                } else if model.errors["records"] == nil {
                    ForEach(0..<3, id: \.self) { index in
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 7) {
                                UsageSkeletonBar(width: index == 0 ? 156 : (index == 1 ? 128 : 142), height: 14)
                                UsageSkeletonBar(width: 104, height: 11)
                            }
                            Spacer(minLength: 12)
                            UsageSkeletonBar(width: 52, height: 14)
                        }
                        .frame(height: 60)
                        if index < 2 {
                            Rectangle()
                                .fill(LobsterTheme.Colors.separator)
                                .frame(height: 0.5)
                        }
                    }
                }
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 6)
        }
        .usageCard(padded: false)
    }

    private var recordsTitle: some View {
        Text(L10n.text("usage.recent"))
            .lobsterFont(size: 15, weight: .semibold)
            .foregroundColor(LobsterTheme.Colors.titleText)
            .fixedSize(horizontal: false, vertical: true)
    }
    private var recordsDateRange: some View {
        Button { showRecordsInfo = true } label: {
            HStack(spacing: 4) {
                Text(L10n.text("usage.seven_days")).lobsterFont(.caption)
                    .fixedSize(horizontal: false, vertical: true)
                LobsterIcon(.infoCircle, size: 12)
            }
            .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
        .accessibilityLabel(L10n.text("usage.seven_days"))
        .accessibilityHint(L10n.text("usage.records_web_hint"))
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
    private var titleVisibilityButton: some View {
        Button {
            hideTitles.toggle()
            AppAnalytics.record(.usage, [.operation: "toggle_titles", .outcome: hideTitles ? "hidden" : "visible"])
        } label: {
            Image(systemName: hideTitles ? "eye.slash" : "eye")
                .font(.system(size: 16, weight: .regular))
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .frame(width: 36, height: 44)
                .contentShape(Rectangle())
        }.accessibilityLabel(L10n.text(hideTitles ? "usage.show_titles" : "usage.hide_titles"))
    }
    @ViewBuilder private func paginationFooter(legacy: Bool) -> some View {
        if let data = model.conversations {
            let section = legacy ? "legacyPage" : "sessionsPage"
            let page = legacy ? data.legacy.page : data.sessions.page
            UsagePaginationFooter(
                requestID: "\(model.generation):\(data.snapshotId):\(section):\(page)",
                hasMore: legacy ? data.legacy.hasMore : data.sessions.hasMore,
                loading: model.paging && model.pagingLegacy == legacy,
                enabled: !model.loading && !model.paging && model.retrying.isEmpty && model.errors["records"] == nil,
                error: model.errors[section], loginRequired: model.loginRequired.contains(section), analyticsCategory: section
            ) {
                Task {
                    if model.loginRequired.contains(section) {
                        do { try await performLogin() }
                        catch { model.errors[section] = ProfileLoadErrorPresentation.localizedMessage(for: error); return }
                    }
                    await model.more(legacy: legacy)
                }
            }
        }
    }
    @ViewBuilder private func issue(_ section: String) -> some View {
        if model.retrying.contains(section) {
            LobsterActivityIndicator().frame(minHeight: 44)
        } else if let message = model.errors[section] {
            VStack(alignment: .leading, spacing: 4) {
                Text(message).lobsterFont(.secondaryBody)
                Button(L10n.text(model.loginRequired.contains(section) ? "usage.login" : "usage.retry")) {
                    AppAnalytics.record(.usage, [.operation: "retry", .category: section])
                    Task {
                        if model.loginRequired.contains(section) {
                            do { try await performLogin() }
                            catch { model.errors[section] = ProfileLoadErrorPresentation.localizedMessage(for: error); return }
                        }
                        await model.retry(section)
                    }
                }.frame(minHeight: 44).disabled(model.loading || model.paging || loginClient.isLoginInProgress)
            }.foregroundColor(LobsterTheme.Colors.secondaryText)
        }
    }
    @MainActor private func performLogin() async throws {
        os_log("Usage login action requested", log: AppLog.renderer, type: .info)
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            loginClient.login { result in continuation.resume(with: result.mapError { $0 as Error }) }
        }
        guard let user = loginClient.currentUser,
              RemoteAuthService.ownerKey(for: user) == RemoteAuthService.ownerKey(for: model.service.user) else {
            throw AccountSessionRefreshError.cancelled
        }
    }
}

/// Dedicated Level-3 screen for Token Activity metrics, 365-day heatmap, and shareable summary image.
struct UsageActivityView: View {
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @StateObject private var model: UsageViewModel
    @ObservedObject private var loginClient: LoginClient
    @State private var mode: ActivityMode = .daily
    @State private var selectedDay: String?
    @State private var share: UsageShareImage?
    @State private var exporting = false
    @State private var showPeakInfo = false
    @State private var hasCompletedInitialLoad = false

    private static let canvasBackground = Color(dynamicLight: 0xF5F6FA, dark: 0x0B0C10)

    init(user: LoginUser, loginClient: LoginClient) {
        _model = StateObject(wrappedValue: UsageViewModel(user: user))
        self.loginClient = loginClient
    }

    var body: some View {
        GeometryReader { viewport in
            let split = LobsterDuoLayout.usesColumns(enabled: duo, width: viewport.size.width,
                                                     largeText: sizeCategory.isAccessibilityCategory)
            ScrollView(showsIndicators: false) {
                VStack(spacing: 16) {
                    LobsterAdaptiveColumns(split: split, spacing: 16) {
                        overviewCard.frame(maxWidth: split ? 360 : .infinity)
                        heatmapCard.frame(maxWidth: .infinity)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .padding(.bottom, 28)
                .frame(maxWidth: LobsterDuoLayout.formContentWidth(enabled: duo, split: split))
                .frame(maxWidth: .infinity)
            }
            .refreshable {
                AppAnalytics.record(.usage, [.operation: "refresh"])
                await model.refreshActivity()
            }
        }
        .background(Self.canvasBackground)
        .lobsterFont(.body)
        .task {
            if !hasCompletedInitialLoad {
                if !model.hasCachedActivity {
                    try? await Task.sleep(nanoseconds: 280_000_000)
                    guard !Task.isCancelled else { return }
                }
                hasCompletedInitialLoad = true
            }
            await model.refreshActivity()
        }
        .onAppear {
            AppAnalytics.record(.usage, [.operation: "view", .activityMode: mode.rawValue])
        }
        .onChange(of: mode) { value in
            AppAnalytics.record(.usage, [.operation: "change_mode", .activityMode: value.rawValue])
        }
        .sheet(item: $share) { image in UsageSharePreview(image: image.image) }
        .lobsterAlert(isPresented: $showPeakInfo) {
            LobsterAlert(title: Text(L10n.text("usage.overview.peak")),
                message: Text(L10n.text("usage.overview.peak_hint")),
                dismissButton: .cancel(Text(L10n.text("usage.done"))))
        }
    }

    private var overviewCard: some View {
        let metrics = ActivityMetrics(days: model.days)
        let ready = !model.days.isEmpty
        return VStack(spacing: 20) {
            metricPair {
                metricCell(L10n.text("usage.overview.total"),
                           value: ready ? UsageFormat.compact(metrics.total) : nil)
                metricCell(L10n.text("usage.overview.peak"),
                           value: ready ? UsageFormat.compact(metrics.peak) : nil,
                           peakInfo: true)
            }
            Rectangle()
                .fill(LobsterTheme.Colors.separator)
                .frame(height: 0.5)
            metricPair {
                metricCell(L10n.text("usage.overview.current"),
                           value: ready ? String(metrics.current) : nil,
                           unit: L10n.text("usage.day_unit"))
                metricCell(L10n.text("usage.overview.longest"),
                           value: ready ? String(metrics.longest) : nil,
                           unit: L10n.text("usage.day_unit"))
            }
        }
        .usageCard()
    }

    private var heatmapCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(L10n.text("usage.activity"))
                    .lobsterFont(size: 15.5, weight: .semibold)
                    .foregroundColor(LobsterTheme.Colors.titleText)
                Spacer()
                Button {
                    guard !exporting else { return }
                    os_log("Usage share image requested; mode=%{public}@", log: AppLog.renderer, type: .info, mode.rawValue)
                    AppAnalytics.record(.usage, [.operation: "generate_share_image", .activityMode: mode.rawValue])
                    exporting = true
                    share = UsageShareImage(image: UsageImageRenderer.render(days: model.days, mode: mode, name: model.service.user.maskedDisplayName))
                    exporting = false
                } label: {
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 16.5, weight: .medium))
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .frame(width: 40, height: 40, alignment: .trailing)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(L10n.text("usage.share"))
                .disabled(model.days.isEmpty || model.errors["activity"] != nil || exporting)
                .opacity(model.days.isEmpty || model.errors["activity"] != nil || exporting ? 0.35 : 1)
            }

            if sizeCategory.isAccessibilityCategory {
                Picker(L10n.text("usage.activity_mode"), selection: $mode) {
                    ForEach(ActivityMode.allCases) { Text($0.title).tag($0) }
                }.pickerStyle(.menu)
            } else {
                Picker(L10n.text("usage.activity_mode"), selection: $mode) {
                    ForEach(ActivityMode.allCases) { Text($0.title).tag($0) }
                }.pickerStyle(.segmented)
            }

            // Fixed minimum height prevents vertical layout shift while heatmap loads.
            ZStack(alignment: .topLeading) {
                if !model.days.isEmpty {
                    ActivityHeatmap(days: model.days, mode: mode, selectedDay: $selectedDay)
                } else if let message = model.errors["activity"] {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(message).lobsterFont(.secondaryBody).foregroundColor(LobsterTheme.Colors.secondaryText)
                        Button(L10n.text(model.loginRequired.contains("activity") ? "usage.login" : "usage.retry")) {
                            Task {
                                if model.loginRequired.contains("activity") {
                                    do { try await performLogin() }
                                    catch { model.errors["activity"] = ProfileLoadErrorPresentation.localizedMessage(for: error); return }
                                }
                                await model.refreshActivity()
                            }
                        }.frame(minHeight: 44)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(LobsterTheme.Colors.secondarySurface)
                            .frame(height: 168)
                        UsageSkeletonBar(width: 140, height: 12)
                    }
                }
            }
            .frame(minHeight: 218, alignment: .topLeading)
        }
        .usageCard()
    }

    @ViewBuilder private func metricPair<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        if sizeCategory.isAccessibilityCategory { VStack(alignment: .leading, spacing: 18, content: content) }
        else { HStack(alignment: .top, spacing: 20, content: content) }
    }

    private func metricCell(_ title: String, value: String?, unit: String = "", peakInfo: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text(title).lobsterFont(.caption).fixedSize(horizontal: false, vertical: true)
                if peakInfo {
                    Button { showPeakInfo = true } label: {
                        LobsterIcon(.infoCircle, size: 12)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(L10n.text("usage.overview.peak_hint"))
                    .padding(.vertical, -14)
                }
            }
            .foregroundColor(LobsterTheme.Colors.secondaryText)

            Group {
                if let value {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(value).lobsterFont(.sectionTitle).monospacedDigit().lineLimit(1).minimumScaleFactor(0.7)
                        if !unit.isEmpty {
                            Text(unit).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                    }
                } else if model.errors["activity"] != nil {
                    Text(verbatim: "—").lobsterFont(.sectionTitle).foregroundColor(LobsterTheme.Colors.tertiaryText)
                } else {
                    UsageSkeletonBar(width: 64, height: 22)
                }
            }
            .frame(minHeight: 28, alignment: .leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    @MainActor private func performLogin() async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            loginClient.login { result in continuation.resume(with: result.mapError { $0 as Error }) }
        }
    }
}

private struct UsageSkeletonBar: View {
    let width: CGFloat
    let height: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: height / 2, style: .continuous)
            .fill(LobsterTheme.Colors.secondarySurface)
            .frame(width: width, height: height)
            .accessibilityHidden(true)
    }
}

private struct UsageCardModifier: ViewModifier {
    var padded = true

    func body(content: Content) -> some View {
        content
            .padding(padded ? 18 : 0)
            .frame(maxWidth: .infinity, alignment: .leading)
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .background(LobsterTheme.Colors.elevatedSurface)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                    .allowsHitTesting(false)
            )
            .tint(LobsterTheme.Colors.catalogAccent)
    }
}
private extension View {
    func usageCard(padded: Bool = true) -> some View {
        modifier(UsageCardModifier(padded: padded))
    }
}
struct UsageRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
    }
}
struct UsageRecordRow: View {
    @Environment(\.sizeCategory) private var sizeCategory
    let title: String
    let subtitle: String
    let credits: Decimal
    var source: String? = nil
    var disclosure = false
    var expanded = false
    var body: some View {
        Group {
            if sizeCategory.isAccessibilityCategory {
                VStack(alignment: .leading, spacing: 8) {
                    labels
                    HStack { Spacer(minLength: 0); amount; disclosureIcon }
                }
            } else {
                HStack(alignment: .center, spacing: 12) {
                    labels
                    Spacer(minLength: 0)
                    amount
                    disclosureIcon
                }
            }
        }.foregroundColor(LobsterTheme.Colors.primaryText).padding(.vertical, 10).frame(minHeight: 58).contentShape(Rectangle())
    }
    private var labels: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).lobsterFont(.cardTitle)
                .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2).multilineTextAlignment(.leading)
            if let source {
                Text(source).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
            Text(subtitle).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.catalogSecondaryText).multilineTextAlignment(.leading)
        }
    }
    private var amount: some View {
        Text(verbatim: "−" + UsageFormat.credits(credits)).lobsterFont(.cardTitle).monospacedDigit()
            .lineLimit(1).minimumScaleFactor(0.7)
    }
    @ViewBuilder private var disclosureIcon: some View {
        if disclosure {
            Image(systemName: "chevron.right")
                .lobsterFont(.caption)
                .foregroundColor(LobsterTheme.Colors.supportingIcon)
                .rotationEffect(.degrees(expanded ? 90 : 0))
                .accessibilityHidden(true)
        }
    }
}
struct UsageCallRow: View {
    let call: UsageCall
    let hideTitles: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            UsageRecordRow(title: hideTitles ? L10n.text("usage.hidden") : (call.userMessage ?? L10n.text("usage.model_call")),
                           subtitle: UsageFormat.time(call.createdAt) + " · " + (call.model ?? "—"), credits: call.displayCreditsUsed)
            Text(L10n.text("usage.token_detail", UsageFormat.tokens(call.inputTokens ?? 0), UsageFormat.tokens(call.outputTokens ?? 0)))
                .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText).padding(.bottom, 10)
        }
    }
}

private struct ActivityHeatmap: View {
    let days: [TokenActivity.Day]
    let mode: ActivityMode
    @Binding var selectedDay: String?

    private struct GridModel {
        let cells: [ActivityCell]
        let columns: [[Int: ActivityCell]]
        let monthHeaders: [Int: String]
        let maximum: Int64
        let columnCount: Int
    }

    private func buildGrid() -> GridModel {
        let values = ActivityCell.make(days: days, mode: mode)
        let columnCount = max(1, (values.last?.column ?? 0) + 1)
        var columns = Array(repeating: [Int: ActivityCell](), count: columnCount)
        var maximum: Int64 = 0
        var firstMonthColumn: Int?
        var monthHeaders: [Int: String] = [:]

        for cell in values {
            if cell.value > maximum { maximum = cell.value }
            if cell.column < columnCount {
                columns[cell.column][cell.row] = cell
            }
            if cell.day.date.hasSuffix("-01") {
                if firstMonthColumn == nil { firstMonthColumn = cell.column }
                if monthHeaders[cell.column] == nil {
                    monthHeaders[cell.column] = String(cell.day.date.prefix(7))
                }
            }
        }
        if (firstMonthColumn ?? 3) >= 3, let first = values.first, monthHeaders[0] == nil {
            monthHeaders[0] = String(first.day.date.prefix(7))
        }
        return GridModel(cells: values, columns: columns, monthHeaders: monthHeaders, maximum: maximum, columnCount: columnCount)
    }

    var body: some View {
        let grid = buildGrid()
        let selection = grid.cells.first { $0.id == selectedDay } ?? grid.cells.last
        VStack(alignment: .leading, spacing: 10) {
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(alignment: .top, spacing: 4) {
                        ForEach(0..<grid.columnCount, id: \.self) { column in
                            let week = grid.columns[column]
                            VStack(spacing: 4) {
                                Color.clear.frame(width: 18, height: 16).overlay(alignment: .leading) {
                                    if let label = grid.monthHeaders[column] {
                                        Text(label).lobsterFont(.caption)
                                            .foregroundColor(LobsterTheme.Colors.secondaryText).fixedSize()
                                    }
                                }
                                ForEach(0..<7, id: \.self) { row in
                                    if let cell = week[row] {
                                        RoundedRectangle(cornerRadius: 3)
                                            .fill(UsageHeatColors.color(value: cell.colorValue, maximum: grid.maximum))
                                            .overlay {
                                                if cell.id == selectedDay {
                                                    RoundedRectangle(cornerRadius: 3).strokeBorder(.white, lineWidth: 2)
                                                    RoundedRectangle(cornerRadius: 3).stroke(Color.orange, lineWidth: 2)
                                                }
                                            }
                                            .frame(width: 18, height: 18)
                                            .onTapGesture { selectedDay = cell.id }
                                            .accessibilityLabel(cell.day.date)
                                            .accessibilityAddTraits(.isButton)
                                            .accessibilityAction { selectedDay = cell.id }
                                    } else { Color.clear.frame(width: 18, height: 18) }
                                }
                            }.frame(width: 18).id(column)
                        }
                    }
                    .padding(.vertical, 3)
                    .padding(.horizontal, 4)
                    .id("activity-grid")
                }.onAppear { proxy.scrollTo(max(0, grid.columnCount - 1), anchor: .trailing) }
                .onChange(of: selectedDay) { _ in
                    if let cell = grid.cells.first(where: { $0.id == selectedDay }) ?? grid.cells.last {
                        if cell.column == grid.cells.last?.column {
                            proxy.scrollTo(max(0, grid.columnCount - 1), anchor: .trailing)
                        } else if cell.column == grid.cells.first?.column {
                            proxy.scrollTo(0, anchor: .leading)
                        } else {
                            proxy.scrollTo(cell.column, anchor: .center)
                        }
                    }
                }
            }
            HStack {
                Text(selection.map { $0.consumptionText(mode: mode) } ?? "—")
                    .lobsterFont(.caption).monospacedDigit().accessibilityAddTraits(.updatesFrequently)
                Spacer()
            }
            HStack(spacing: 5) {
                Spacer()
                Text(L10n.text("usage.less")).lobsterFont(.caption)
                ForEach(0..<5) { level in RoundedRectangle(cornerRadius: 2).fill(UsageHeatColors.color(value: Int64(level), maximum: 4)).frame(width: 9, height: 9).accessibilityHidden(true) }
                Text(L10n.text("usage.more_intense")).lobsterFont(.caption)
            }
        }
    }

}
enum UsageHeatColors {
    static func color(value: Int64, maximum: Int64) -> Color {
        guard value > 0, maximum > 0 else { return LobsterTheme.Colors.usageHeatmapEmpty }
        let level = min(3, max(0, Int(ceil(Double(value) / Double(maximum) * 4)) - 1))
        return [Color(red: 0.72, green: 0.83, blue: 0.94), Color(red: 0.37, green: 0.67, blue: 0.83),
                Color(red: 0.13, green: 0.45, blue: 0.71), Color(red: 0.04, green: 0.31, blue: 0.61)][level]
    }
}

private struct UsageViewportHeightKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}
extension EnvironmentValues {
    var usageViewportHeight: CGFloat {
        get { self[UsageViewportHeightKey.self] }
        set { self[UsageViewportHeightKey.self] = newValue }
    }
}

/// Geometry gates pagination because the surrounding VStack eagerly creates offscreen rows.
struct UsagePaginationFooter: View {
    let requestID: String
    let hasMore: Bool
    let loading: Bool
    var enabled = true
    var error: String?
    var loginRequired = false
    var showsStatus = true
    var analyticsCategory: String? = nil
    let load: () -> Void
    @Environment(\.usageViewportHeight) private var viewportHeight
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var visible = false
    @State private var lastAutomaticRequestID: String?

    private var trigger: String {
        "\(requestID):\(visible):\(hasMore):\(loading):\(enabled):\(error == nil)"
    }
    var body: some View {
        VStack(spacing: 4) {
            if showsStatus {
                if let error = error {
                    if sizeCategory.isAccessibilityCategory {
                        VStack(spacing: 0) { errorContent(error) }
                    } else {
                        HStack(spacing: 8) { errorContent(error) }
                    }
                } else if hasMore || loading {
                    HStack(spacing: 6) {
                        if loading { LobsterActivityIndicator() }
                        Text(L10n.text("usage.loading_more"))
                    }
                } else {
                    Text(L10n.text("usage.all_loaded"))
                }
            }
        }
        .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
        .frame(maxWidth: .infinity, minHeight: showsStatus ? 32 : 1)
        .accessibilityHidden(!showsStatus)
        .background {
            GeometryReader { geometry in
                let frame = geometry.frame(in: .named("usage-scroll"))
                Color.clear
                    .onAppear { updateVisibility(frame) }
                    .onChange(of: frame) { updateVisibility($0) }
                    .onChange(of: viewportHeight) { _ in updateVisibility(frame) }
            }
        }
        .task(id: trigger) {
            // Another section may win the shared paging lock; retry this footer when it is released.
            if !enabled && !loading { lastAutomaticRequestID = nil }
            // Re-evaluate after layout, including when a short page leaves the footer visible.
            await Task.yield()
            guard !Task.isCancelled else { return }
            loadIfVisible()
        }
    }
    @ViewBuilder private func errorContent(_ message: String) -> some View {
        Text(message).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        Button(action: {
            if let analyticsCategory { AppAnalytics.record(.usage, [.operation: "retry", .category: analyticsCategory]) }
            load()
        }) {
            Text(L10n.text(loginRequired ? "usage.login" : "usage.retry"))
                .padding(.horizontal, 8)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!enabled || loading)
    }
    private func updateVisibility(_ frame: CGRect) {
        visible = viewportHeight > 0 && frame.maxY > 0 && frame.minY < viewportHeight
    }
    private func loadIfVisible() {
        guard visible, hasMore, !loading, enabled, error == nil,
              lastAutomaticRequestID != requestID else { return }
        lastAutomaticRequestID = requestID
        load()
    }
}
