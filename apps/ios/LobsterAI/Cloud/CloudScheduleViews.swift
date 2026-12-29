import SwiftUI

private struct ScheduleCreationKey: EnvironmentKey {
    static let defaultValue: (String) -> Void = { _ in }
}
extension EnvironmentValues {
    var scheduleCreation: (String) -> Void {
        get { self[ScheduleCreationKey.self] }
        set { self[ScheduleCreationKey.self] = newValue }
    }
}
extension View {
    func scheduleCard() -> some View {
        let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
        return self.frame(maxWidth: .infinity, alignment: .leading).padding(16)
            .background(shape.fill(LobsterTheme.Colors.elevatedSurface))
            .overlay(shape.strokeBorder(LobsterTheme.Colors.secondaryText.opacity(0.28), lineWidth: 0.75))
    }
    func schedulePrimary() -> some View {
        self.lobsterFont(size: 16, weight: .semibold).frame(maxWidth: .infinity, minHeight: 48)
            .foregroundColor(LobsterTheme.Colors.canvas)
            .background(Capsule().fill(LobsterTheme.Colors.primaryText))
    }

    func schedulePanel<Panel: View>(isPresented: Bool, title: String? = nil, dismiss: @escaping () -> Void,
                                   @ViewBuilder panel: @escaping () -> Panel) -> some View {
        allowsHitTesting(!isPresented)
            .accessibilityHidden(isPresented)
            .overlay {
                SchedulePanel(isPresented: isPresented, title: title, dismiss: dismiss, panel: panel)
            }
    }
}

/// Keep short pickers within reach, including on iOS 15 where sheet detents aren't available.
private struct SchedulePanel<Panel: View>: View {
    let isPresented: Bool
    let title: String?
    let dismiss: () -> Void
    @ViewBuilder let panel: () -> Panel
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.sizeCategory) private var sizeCategory
    @GestureState(resetTransaction: Transaction(animation: .easeOut(duration: 0.18))) private var dragOffset: CGFloat = 0

    var body: some View {
        ZStack {
            if isPresented {
                Color.black.opacity(colorScheme == .dark ? 0.62 : 0.38)
                    .ignoresSafeArea().onTapGesture(perform: dismiss).accessibilityHidden(true)
                    .transition(.opacity)
                GeometryReader { proxy in
                    let region = LobsterDuoLayout.focusedRegion(in: proxy, enabled: duo)
                    // Leave a reachable backdrop even when the model or time-zone list is long.
                    let height = sizeCategory.isAccessibilityCategory ? region.height
                        : min(region.height, max(560, region.height * 0.65))
                    VStack(spacing: 0) {
                        header
                        panel()
                    }
                    .padding(.bottom, 12)
                    .frame(maxWidth: 540)
                    .background(
                        RoundedRectangle(cornerRadius: 26, style: .continuous)
                            .fill(LobsterTheme.Colors.modalSurface)
                            .padding(.bottom, -28)
                            .ignoresSafeArea(edges: .bottom)
                    )
                    .contentShape(Rectangle())
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                    .accessibilityAction(.escape, dismiss)
                    .offset(y: reduceMotion ? 0 : dragOffset)
                    .padding(.top, 8)
                    .frame(width: region.width, height: height, alignment: .bottom)
                    .position(x: region.midX, y: region.maxY - height / 2)
                }
                .transition(reduceMotion ? .opacity : .move(edge: .bottom))
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.12) : .easeInOut(duration: 0.24), value: isPresented)
    }

    private var header: some View {
        VStack(spacing: 0) {
            Capsule().fill(Color.secondary.opacity(0.35)).frame(width: 36, height: 4)
                .padding(.vertical, 10).accessibilityHidden(true)
            if let title {
                HStack {
                    Text(title).lobsterFont(size: 17, weight: .semibold)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    Button(action: dismiss) {
                        Image(systemName: "xmark").font(.system(size: 15, weight: .medium))
                            .foregroundColor(.secondary).frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(Text(L10n.text("common.close")))
                    .accessibilityIdentifier("schedule.picker.close")
                }
                .padding(.leading, 20).padding(.trailing, 6).padding(.top, -8)
            }
        }
        .frame(maxWidth: .infinity)
        .layoutPriority(1)
        .contentShape(Rectangle())
        .simultaneousGesture(DragGesture(minimumDistance: 8, coordinateSpace: .global)
            .updating($dragOffset) { drag, offset, _ in
                offset = max(0, drag.translation.height)
            }
            .onEnded { drag in
                let distance = drag.translation.height
                guard distance > abs(drag.translation.width) else { return }
                if distance > 60 || (distance > 18 && drag.predictedEndTranslation.height > 120) { dismiss() }
            })
    }
}

struct ScheduleLoadingIndicator: View {
    @State private var show = false

    var body: some View {
        ZStack {
            if show { ProgressView().accessibilityIdentifier("schedule.loading") }
        }
        .frame(maxWidth: .infinity, minHeight: 96)
        .task {
            do { try await Task.sleep(nanoseconds: 250_000_000) } catch { return }
            show = true
        }
    }
}

struct ScheduleConfirmation: Identifiable {
    let id = UUID()
    let title: String
    let message: String
    let action: String
    var destructive = false
    let confirm: () -> Void
    var alert: Alert {
        let label = Text(action)
        return Alert(title: Text(title), message: Text(message),
                     primaryButton: destructive ? .destructive(label, action: confirm) : .default(label, action: confirm),
                     secondaryButton: .cancel(Text(L10n.text("common.cancel"))))
    }
}

struct SchedulePendingView: View {
    @ObservedObject var store: CloudScheduleStore
    let intent: ScheduleIntent
    var resolved: ((ScheduleResolution) -> Void)?
    @State private var confirming = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if store.submitting.contains(intent.id) { ProgressView() }
            else {
                Text(intent.operation.label + " · " + L10n.text("cloud.schedule.pending"))
                if [.pause,.delete].contains(intent.operation) { Text(L10n.text("cloud.schedule.stillActive")).foregroundColor(.secondary) }
                Button(L10n.text("cloud.schedule.check")) { confirming = true }
                    .disabled(!store.online)
                    .frame(minHeight: 44)
                    .alert(L10n.text("cloud.schedule.check"), isPresented: $confirming) {
                        Button(L10n.text("cloud.schedule.check")) { store.check(intent, resolved: resolved) }
                        Button(L10n.text("common.cancel"), role: .cancel) {}
                    } message: { Text(L10n.text("cloud.schedule.checkMessage")) }
            }
        }.lobsterFont(size: 14).scheduleCard()
    }
}

struct CloudScheduleView: View {
    @ObservedObject var store: CloudScheduleStore
    @ObservedObject var cloud: CloudWorkspace
    let active: Bool
    let seed: String?
    var autoSubmit = false
    let drawer: () -> Void
    let home: () -> Void
    let open: (ScheduleOccurrence) -> Void
    var composeSchedule: ((String) -> Void)?
    var requestedDetail: Binding<AppNavigationState.ScheduleLink?> = .constant(nil)
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var creating = false
    @State private var actionTarget: (id: String, detail: Bool, repair: Bool)?
    @State private var editor: ScheduleEditorRoute?
    @State private var didStart = false
    @State private var confirmation: ScheduleConfirmation?
    @State private var request = UUID()
    @State private var expanded = false
    @State private var truncated = false
    @State private var fetchingID: String?
    @State private var switchOrder: [String] = []

    private var available: Bool { cloud.capabilities?.features.scheduledTasks == true }
    private var hasResultsTab: Bool { available && cloud.capabilities?.schedulePolicy?.supportsResultFeed == true }
    // AppRootView supplies UIKit foreground state for this UIHostingController.
    private var observing: Bool { active && available }
    private var linkedID: String? {
        guard let link = requestedDetail.wrappedValue, link.identity == cloud.identityGeneration,
              CloudWorkspace.validID(link.id) else { return nil }
        return link.id
    }
    private var readyDetail: String? { observing && store.canShowList ? linkedID : nil }
    private var showsDetail: Bool { store.supported && (store.detailID != nil || linkedID != nil) }
    private var full: Bool { store.plans.count >= (store.policy?.maxSchedules ?? 20) }
    private var canCreate: Bool { store.allowsActivation && !store.locked(nil) && !full }
    private var filtered: [CloudSchedule] {
        if let filter = store.filter { return store.plans.filter { $0.status == filter } }
        // Keep switches under the user's finger across background refreshes. A manual
        // refresh, navigation or a changed set of tasks restores the normal order.
        guard !switchOrder.isEmpty, switchOrder.count == store.plans.count else { return store.plans }
        let byID = Dictionary(uniqueKeysWithValues: store.plans.map { ($0.id, $0) })
        let rows = switchOrder.compactMap { byID[$0] }
        guard rows.count == store.plans.count else { return store.plans }
        return rows.filter(\.requiresAttention) + rows.filter { !$0.requiresAttention }
    }
    private var actionItem: CloudSchedule? {
        guard let actionTarget, !store.redacting else { return nil }
        if actionTarget.detail { return store.detail?.id == actionTarget.id ? store.detail : nil }
        return store.plans.first { $0.id == actionTarget.id }
    }
    private var statuses: [ScheduleStatus?] {
        var values: [ScheduleStatus?] = [nil,.active,.paused,.finished]
        if store.plans.contains(where: { $0.status == .blocked }) || store.filter == .blocked { values.append(.blocked) }
        return values
    }

    var body: some View {
        ZStack {
            if duo {
                LobsterAdaptiveColumns(split: true) {
                    catalog
                    if showsDetail { detailPage }
                    else { Image(systemName: "clock").font(.largeTitle).foregroundColor(.secondary) }
                }
            } else {
                catalog.disabled(showsDetail).accessibilityHidden(showsDetail)
                if showsDetail {
                    detailPage.transition(reduceMotion ? .opacity : .lobsterPage)
                }
            }
        }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .tint(LobsterTheme.Colors.primaryText)
        .alert(item: $confirmation) { $0.alert }
        .schedulePanel(isPresented: creating || actionItem != nil, dismiss: dismissPanel) {
            if let item = actionItem {
                if actionTarget?.repair == true { repairChoices(item) }
                else { managementChoices(item) }
            } else if creating {
                creationChoices
            }
        }
        .fullScreenCover(item: $editor, onDismiss: {
            if seed != nil && store.detailID == nil { home() }
            else { syncSchedulePage(observing) }
        }) { route in
            CloudScheduleEditor(store: store, cloud: cloud, route: route) { receipt in
                if let receipt, receipt.resourceState != "deleted", route.editing == nil {
                    if !store.results { store.filter = nil }
                    store.showDetail(receipt.scheduleId)
                }
                editor = nil
            }
        }
        .onAppear { syncSchedulePage(observing) }
        // The iOS 15 onChange closure captures the previous view's `active` input.
        // Always forward the new value when the drawer or foreground state changes.
        .onChange(of: observing, perform: syncSchedulePage)
        .onChange(of: readyDetail) { id in openLinkedDetail(id) }
        .onChange(of: cloud.preferenceKey) { _ in
            if observing && !store.loaded { store.enter(cloud) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            dismissPanel()
            confirmation = nil
        }
        .onChange(of: cloud.activityRevision) { _ in store.scheduleRefresh() }
        .onChange(of: canCreate) { ready in
            if ready { startSeed() } else { creating = false }
        }
        .onChange(of: store.canManage) { if $0 { startSeed() } }
        .onChange(of: available) { value in
            if !value { editor = nil; confirmation = nil; home() }
        }
        .onChange(of: store.filter) { _ in switchOrder = [] }
        .onChange(of: store.detailID) { id in
            actionTarget = nil
            switchOrder = []
            request = UUID()
            fetchingID = nil
            expanded = false
            truncated = false
            if id == nil && seed != nil && didStart && editor == nil { home() }
        }
        .onChange(of: actionItem?.id) { id in
            if id == nil { actionTarget = nil }
        }
        .onDisappear {
            if editor == nil { syncSchedulePage(false) }
            else { request = UUID() }
        }
    }

    private func syncSchedulePage(_ shouldObserve: Bool) {
        DiagnosticLog.record("schedule_page active=\(shouldObserve) available=\(available) identity_ready=\(cloud.preferenceKey != nil)")
        if shouldObserve {
            // A warm list can route before enter() refreshes. On first entry
            // wait until the account has access to the list and write journal.
            if store.canShowList { openLinkedDetail(linkedID) }
            store.enter(cloud)
            startSeed()
        }
        else {
            dismissPanel()
            request = UUID()
            fetchingID = nil
            switchOrder = []
            store.suspend(privacy: !available || UIApplication.shared.applicationState == .background)
        }
    }

    private func openLinkedDetail(_ id: String?) {
        guard let id, id == linkedID, store.canShowList else { return }
        requestedDetail.wrappedValue = nil
        store.showDetail(id)
    }

    private func closeDetail() {
        requestedDetail.wrappedValue = nil
        if store.detailID != nil { store.closeDetail() }
    }

    private func startSeed() {
        guard let seed, !didStart, observing, store.canManage, let now = store.clock?.now else { return }
        didStart = true
        editor = ScheduleEditorRoute(draft: ScheduleDraft(now: now, mode: store.mode), seed: seed, autoSubmit: autoSubmit)
    }

    private func dismissPanel() {
        actionTarget = nil
        creating = false
    }

    private func choices<Content: View>(@ViewBuilder content: @escaping () -> Content) -> some View {
        VStack(spacing: 10) {
            SchedulePanelScroll {
                content()
            }
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.secondary.opacity(0.1)))
            Button(action: dismissPanel) {
                Text(L10n.text("common.cancel"))
                    .frame(maxWidth: .infinity, minHeight: 50)
                    .background(Capsule().fill(Color.secondary.opacity(0.08))).contentShape(Capsule())
            }
            .accessibilityIdentifier(creating ? "schedule.creation.cancel" : "schedule.actions.cancel")
            .layoutPriority(1)
        }
        .buttonStyle(.plain).lobsterFont(size: 17, weight: .medium)
        .padding(.horizontal, 16)
    }

    private var creationChoices: some View {
        choices {
            Button { begin(text: "") } label: {
                Text(L10n.text("cloud.schedule.dialog"))
                    .frame(maxWidth: .infinity, minHeight: 54).contentShape(Rectangle())
            }
            Divider().padding(.horizontal, 16)
            Button { begin(text: nil) } label: {
                Text(L10n.text("cloud.schedule.custom"))
                    .frame(maxWidth: .infinity, minHeight: 54).contentShape(Rectangle())
            }
        }
    }

    private func selectTab(_ results: Bool) {
        switchOrder = []
        store.selectTab(results: results)
    }

    private var catalog: some View {
        VStack(spacing: 0) {
            HStack {
                Button(action: seed == nil ? drawer : home) {
                    Image(systemName: seed == nil ? "line.3.horizontal" : "chevron.left").frame(width: 44, height: 44)
                        .lobsterGlassControl(in: Circle())
                }.accessibilityLabel(Text(seed == nil ? L10n.text("cloud.schedule.menu") : L10n.text("common.back")))
                Spacer()
                Text(L10n.text("cloud.schedule.title")).lobsterFont(size: 18, weight: .semibold).accessibilityAddTraits(.isHeader)
                Spacer()
                Button { creating = true } label: {
                    Image(systemName: "plus").font(.system(size: 19)).frame(width: 44, height: 44)
                        .lobsterGlassControl(in: Circle())
                }.accessibilityLabel(Text(L10n.text("cloud.schedule.new"))).accessibilityIdentifier("schedule.add")
                    .disabled(!canCreate).opacity(canCreate ? 1 : 0.4)
            }.foregroundColor(.primary).padding(.horizontal, 16).padding(.vertical, 8)
            if hasResultsTab {
                Picker(L10n.text("cloud.schedule.title"), selection: Binding(get: { store.results }, set: selectTab)) {
                    Text(L10n.text("cloud.schedule.tasks")).tag(false)
                    Text(L10n.text("cloud.schedule.results")).tag(true)
                }.pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 6)
            }
            ZStack {
                // Keep each scroll position, with the active page above the
                // other page's native pull-to-refresh accessibility elements.
                VStack(spacing: 0) {
                    if store.canShowList && !store.plans.isEmpty { filters }
                    page(results: false)
                }
                .opacity(store.results ? 0 : 1).allowsHitTesting(!store.results).accessibilityHidden(store.results)
                .zIndex(store.results ? 0 : 1)
                if hasResultsTab {
                    page(results: true)
                        .opacity(store.results ? 1 : 0).allowsHitTesting(store.results).accessibilityHidden(!store.results)
                        .zIndex(store.results ? 1 : 0)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: store.results)
        }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(statuses, id: \.self) { status in
                    let selected = status == store.filter
                    let count = store.plans.filter { status == nil || $0.status == status }.count
                    Button { store.filter = status } label: {
                        Text((status?.label ?? L10n.text("cloud.schedule.all")) + " " + String(count))
                            .lobsterFont(size: 14, weight: selected ? .semibold : .regular)
                            .foregroundColor(selected ? .primary : .secondary)
                            .padding(.vertical, 6).padding(.horizontal, 9)
                            .background(Capsule().fill(selected ? LobsterTheme.Colors.elevatedSurface : Color.clear))
                            .frame(minHeight: 44)
                    }.accessibilityAddTraits(selected ? .isSelected : [])
                }
            }.padding(.horizontal, 12)
        }
    }

    private func page(results: Bool) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 12) {
                    if !available {
                        if cloud.discovery == .loading { ScheduleLoadingIndicator() }
                        else { retry(L10n.text("cloud.schedule.unavailable"), action: cloud.refresh) }
                    } else {
                        if results {
                            Color.clear.frame(height: 1)
                                .onAppear { store.holdFeed = false }
                                .onDisappear { if store.results { store.holdFeed = true } }
                        }
                        if store.supported { notices }
                        if !store.canShowList, let failure = store.failure {
                            retry(failure, action: store.retry)
                        } else if !store.canShowList || (results && !store.feed.loaded && store.feed.failure == nil) {
                            // Keep one delay across list authorization and the first results request.
                            if store.online && results == store.results { ScheduleLoadingIndicator() }
                        } else if results {
                            CloudScheduleResultsView(store: store, history: false, open: open, proxy: proxy,
                                                     showTasks: { selectTab(false) })
                        } else if store.plans.isEmpty {
                            empty
                        } else if filtered.isEmpty {
                            Button { store.filter = nil } label: {
                                Text(L10n.text("cloud.schedule.showAll")).frame(minHeight: 44).contentShape(Rectangle())
                            }
                        } else {
                            ForEach(filtered) { item in planCard(item) }
                        }
                    }
                }
                .accessibilityHidden(results != store.results)
                .padding(.horizontal, 16).padding(.vertical, 8)
            }
            .refreshable {
                guard observing else { return }
                switchOrder = []
                if store.loaded { store.refresh(force: true) }
                else { store.enter(cloud) }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if results && store.results && store.canShowList {
                    ScheduleNewResultsButton(store: store, history: false, proxy: proxy)
                }
            }
        }
    }

    private var empty: some View {
        VStack(spacing: 16) {
            LobsterIcon(.activitySchedule, size: 38)
            Text(L10n.text("cloud.schedule.empty")).lobsterFont(size: 19, weight: .semibold)
            Button { creating = true } label: { Text(L10n.text("cloud.schedule.new")).schedulePrimary() }
                .disabled(!canCreate).opacity(canCreate ? 1 : 0.4)
            Button(L10n.text("cloud.schedule.example1")) { begin(text: L10n.text("cloud.schedule.example1")) }.disabled(!canCreate)
        }.padding(20).padding(.top, 36)
    }

    @ViewBuilder private var notices: some View {
        if !store.online { retry(L10n.text("cloud.schedule.offline"), action: store.retry) }
        else if let failure = store.failure, !store.redacting { retry(failure, action: store.retry) }
        if store.visible && store.loaded && store.online && !store.redacting && store.failure == nil,
           let message = store.activationMessage {
            retry(message, action: store.retryActivation)
        }
        if full && !store.redacting && (store.detailID == nil || store.detail?.status == .finished) {
            Text(L10n.text("cloud.schedule.limit")).scheduleCard()
        }
        if let notice = store.notice {
            HStack {
                Text(notice).lobsterFont(size: 14)
                Spacer()
                Button { store.notice = nil } label: { Image(systemName: "xmark").frame(width: 44,height: 44) }
                    .accessibilityLabel(Text(L10n.text("common.close")))
            }.scheduleCard()
        }
        ForEach(store.pending) { intent in
            // Active switch requests have an in-place indicator. Keep unresolved
            // commands visible here so a lost response can still be reconciled.
            if !intent.operation.isToggle || !store.submitting.contains(intent.id) {
                SchedulePendingView(store: store, intent: intent)
            }
        }
        if let intent = store.closedDraft, !store.redacting {
            Button(L10n.text("cloud.schedule.recoverDraft")) { recover(intent) }
                .frame(minHeight: 44).disabled(!store.allowsActivation || store.locked(intent.scheduleId))
        }
        if let item = store.completed, store.detailID == nil, !store.redacting,
           let plan = store.plans.first(where: { $0.id == item.scheduleId }) {
            HStack(alignment: .top, spacing: 8) {
                Button {
                    store.completed = nil
                    store.showDetail(item.scheduleId, focus: item.id)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(plan.title).lobsterFont(size: 16, weight: .semibold)
                        Text(item.runStatus == "succeeded" && item.resultUnavailable != true
                             ? L10n.text("cloud.schedule.success") : item.statusText(now: store.clock?.now))
                            .lobsterFont(size: 14).foregroundColor(.secondary)
                        HStack(spacing: 5) {
                            Text(L10n.text("cloud.schedule.seeResult"))
                            Image(systemName: "chevron.right").font(.caption).accessibilityHidden(true)
                        }.lobsterFont(size: 14, weight: .medium)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityIdentifier("schedule.completed.result")
                Button { store.completed = nil } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(Text(L10n.text("common.close")))
                .accessibilityIdentifier("schedule.completed.close")
            }.buttonStyle(.plain).scheduleCard()
        }
    }

    private func retry(_ value: String, action: @escaping () -> Void) -> some View {
        VStack(alignment: .leading) {
            Text(value)
            Button(action: action) {
                Text(L10n.text("common.retry")).frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
        }.scheduleCard()
    }

    private func primary(_ item: CloudSchedule, compact: Bool = false) -> String {
        if item.needsReview == true { return L10n.text("cloud.schedule.review") }
        if item.needsReauthorization == true { return L10n.text("cloud.schedule.reauthorize") }
        if item.status == .blocked { return ScheduleOccurrence.reasonMessage(item.reason) ?? item.status.label }
        guard item.status == .active else { return item.status.label }
        if let date = ScheduleClock.parse(item.nextFireAt), let now = store.clock?.now, date <= now {
            return store.online ? L10n.text("cloud.schedule.due") : L10n.text("cloud.schedule.offline")
        }
        if compact, let now = store.clock?.now {
            return ScheduleClock.nextDay(item.nextFireAt, zone: item.rule.timeZone, now: now)
        }
        return L10n.text("cloud.schedule.next", ScheduleClock.display(item.nextFireAt, zone: item.rule.timeZone))
    }

    private func planCard(_ item: CloudSchedule) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                Button { store.showDetail(item.id) } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "cloud").font(.system(size: 17))
                        Text(item.title).lobsterFont(size: 17, weight: .semibold).lineLimit(2).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
                if !sizeCategory.isAccessibilityCategory { toggle(item) }
            }
            if sizeCategory.isAccessibilityCategory { toggle(item) }
            Button { store.showDetail(item.id) } label: {
                VStack(alignment: .leading, spacing: 8) {
                    Text(item.promptPreview ?? item.prompt ?? "").lineLimit(2).lobsterFont(size: 15).foregroundColor(.secondary)
                    badges(item)
                }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.plain)
            if let flight = item.inFlight, flight.runStatus == "waiting_user" && flight.canOpen {
                Button(L10n.text("cloud.schedule.answer")) { open(flight) }.frame(minHeight: 44)
            }
            HStack {
                Button { store.showDetail(item.id) } label: {
                    Label(item.rule.summary + " · " + primary(item, compact: true), systemImage: "clock")
                        .lobsterFont(size: 13).foregroundColor(.secondary).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain)
                menu(item)
            }
        }.scheduleCard().accessibilityIdentifier("schedule.card." + item.id)
    }

    @ViewBuilder private func badges(_ item: CloudSchedule) -> some View {
        if item.inFlight != nil { Text(L10n.text("cloud.schedule.inFlight")).lobsterFont(size: 13).foregroundColor(.secondary) }
        let failures = item.consecutiveFailures ?? 0
        if failures >= (store.policy?.recoveryPolicy?.failureNoticeThreshold ?? 3) {
            Text(L10n.text("cloud.schedule.failures", failures)).lobsterFont(size: 14).foregroundColor(LobsterTheme.Colors.catalogWarning)
        }
    }

    private func disabled(_ item: CloudSchedule) -> Bool {
        !store.canManage || store.locked(item.id) || fetchingID == item.id || item.status == .unknown || item.rule.frequency == .unknown
    }

    private func busy(_ item: CloudSchedule) -> Bool {
        fetchingID == item.id || store.pending.contains {
            $0.scheduleId == item.id && $0.operation.isToggle && store.submitting.contains($0.id)
        }
    }

    @ViewBuilder private func toggle(_ item: CloudSchedule) -> some View {
        if item.status != .finished && item.status != .unknown {
            if item.requiresAttention {
                Button(L10n.text("cloud.schedule.fix")) { store.showDetail(item.id) }.frame(minHeight: 44)
            } else {
                let waiting = busy(item)
                Toggle(item.title, isOn: Binding(get: { item.status == .active }, set: { on in
                    if on { prepare(item, .resume) } else { pause(item) }
                })).labelsHidden().tint(LobsterTheme.Colors.switchOn)
                    .frame(minWidth: 52, minHeight: 44)
                    .disabled(disabled(item) || (item.status == .paused && !store.allowsActivation))
                    .accessibilityLabel(Text(item.title + " " + item.status.label))
                    .accessibilityIdentifier("schedule.switch." + item.id)
                    .opacity(waiting ? 0 : 1)
                    .overlay {
                        if waiting {
                            ProgressView().accessibilityLabel(Text(L10n.text("cloud.schedule.checking")))
                                .accessibilityIdentifier("schedule.switchProgress." + item.id)
                        }
                    }
            }
        } else { Text(item.status.label).lobsterFont(size: 13).foregroundColor(.secondary) }
    }

    private func menu(_ item: CloudSchedule, detail: Bool = false) -> some View {
        Button { actionTarget = (item.id, detail, false) } label: {
            Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(L10n.text("cloud.schedule.actions")))
        .disabled(disabled(item))
    }

    private func repairChoices(_ item: CloudSchedule) -> some View {
        choices {
            VStack(alignment: .leading, spacing: 8) {
                Text(item.title).lobsterFont(size: 17, weight: .semibold).lineLimit(2)
                Text(L10n.text("cloud.schedule.resumeConfigurationUnavailable"))
                    .lobsterFont(size: 15).foregroundColor(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 18).padding(.vertical, 14)
            actionRow(L10n.text("cloud.schedule.edit"), icon: "pencil") { openEditor(for: item) }
                .disabled(!store.allowsActivation)
        }
    }

    private func managementChoices(_ item: CloudSchedule) -> some View {
        let detail = actionTarget?.detail == true
        return choices {
            Text(item.title).lobsterFont(size: 17, weight: .semibold).lineLimit(2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 18).padding(.vertical, 14)
                .accessibilityAddTraits(.isHeader)
            if item.status == .finished {
                if !detail {
                    actionRow(L10n.text("cloud.schedule.copy"), icon: "doc.on.doc") { openEditor(for: item) }
                        .disabled(!canCreate)
                }
            } else {
                actionRow(L10n.text("cloud.schedule.edit"), icon: "pencil") { openEditor(for: item) }
                    .disabled(!store.allowsActivation)
                if !detail {
                    if let flight = item.inFlight {
                        actionRow(L10n.text("cloud.schedule.viewActive"), icon: "arrow.up.right") { open(flight) }
                            .disabled(!flight.canOpen)
                    } else if item.canRun {
                        actionRow(L10n.text("cloud.schedule.runOnce"), icon: "play") { prepare(item, .runNow) }
                            .disabled(!store.allowsActivation)
                    }
                }
            }
            actionRow(L10n.text("cloud.schedule.delete"), icon: "trash", role: .destructive) {
                confirmation = ScheduleConfirmation(title: item.title, message: L10n.text("cloud.schedule.deleteMessage") + (item.inFlight == nil ? "" : "\n" + L10n.text("cloud.schedule.stopHint")),
                                                    action: L10n.text("cloud.schedule.delete"), destructive: true) {
                    submit(ScheduleIntent(operation: .delete, target: item, command: ScheduleCommand()))
                }
            }
        }
    }

    @ViewBuilder private func actionRow(_ label: String, icon: String, role: ButtonRole? = nil,
                                        action: @escaping () -> Void) -> some View {
        Rectangle().fill(LobsterTheme.Colors.primaryText.opacity(0.18))
            .frame(height: 1).padding(.horizontal, 18).accessibilityHidden(true)
        Button(role: role) {
            dismissPanel()
            action()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 17)).frame(width: 24)
                Text(label)
                Spacer(minLength: 0)
            }
            .foregroundColor(role == .destructive ? .red : .primary)
            .padding(.horizontal, 18).frame(minHeight: 54).contentShape(Rectangle())
        }
        .disabled(actionItem.map(disabled) ?? true)
    }

    private var detailPage: some View {
        VStack(spacing: 0) {
            HStack {
                LobsterNavigationBackButton(action: closeDetail)
                Spacer()
                Text(L10n.text("cloud.schedule.detail")).lobsterFont(size: 18, weight: .semibold)
                Spacer()
                if let item = store.detail, !store.redacting { menu(item, detail: true) }
                else { Color.clear.frame(width: 44, height: 44) }
            }.padding(.horizontal, 16).padding(.vertical, 8)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        Color.clear.frame(height: 1)
                            .onAppear { store.holdHistory = false }
                            .onDisappear { if store.detailID != nil { store.holdHistory = true } }
                        notices
                        if let item = store.detail, !store.redacting {
                            detailFields(item)
                            Text(L10n.text("cloud.schedule.history")).lobsterFont(size: 17, weight: .semibold)
                            CloudScheduleResultsView(store: store, history: true, open: open, proxy: proxy)
                        } else if let error = store.detailFailure ?? store.history.failure ?? (linkedID == nil ? nil : store.failure) {
                            retry(error, action: store.retry)
                        } else if store.online { ScheduleLoadingIndicator() }
                    }.padding(16)
                }.refreshable { store.refresh(force: true) }
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        ScheduleNewResultsButton(store: store, history: true, proxy: proxy)
                    }
                    .onChange(of: store.history.items.first?.id) { _ in
                        if let focus = store.focusedOccurrence { proxy.scrollTo(focus, anchor: .center) }
                    }
            }
            if let item = store.detail, !store.redacting {
                if item.status == .finished {
                    let enabled = canCreate && !disabled(item)
                    Button { openEditor(for: item) } label: {
                        Text(L10n.text("cloud.schedule.copy")).schedulePrimary()
                    }
                    .accessibilityIdentifier("schedule.detail.copy")
                    .disabled(!enabled).opacity(enabled ? 1 : 0.4)
                    .padding(16)
                } else if sizeCategory.isAccessibilityCategory {
                    VStack { commands(item) }.padding(16)
                } else {
                    HStack(spacing: 16) { commands(item) }.padding(16)
                }
            }
        }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .lobsterEdgeSwipeBack(isEnabled: !duo && active && actionTarget == nil, action: closeDetail)
    }

    private func detailFields(_ item: CloudSchedule) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Label(item.title, systemImage: "cloud").lobsterFont(size: 20, weight: .semibold)
            if let prompt = item.prompt {
                ScheduleAnswerText(value: prompt, expanded: expanded, truncated: $truncated)
                if truncated || expanded {
                    Button(expanded ? L10n.text("cloud.schedule.collapse") : L10n.text("cloud.schedule.expand")) { expanded.toggle() }.frame(minHeight: 44)
                }
            }
            Divider()
            Label(store.space, systemImage: "person.2")
            Label(item.rule.summary + " · " + item.rule.timeZone, systemImage: "clock")
            if let start = item.rule.startDate, let end = item.rule.endDate { Text(start + " – " + end) }
            Text(primary(item))
            if item.status == .active, !item.requiresAttention, store.policy?.dispatchEnabled != false,
               ScheduleClock.parse(item.nextFireAt) != nil {
                Text(L10n.text("cloud.schedule.dispatchHint")).lobsterFont(size: 13).foregroundColor(.secondary)
            }
            if let model = item.model { Text(L10n.text("cloud.schedule.model") + " · " + model.scheduleLabel(in: store.mode)) }
            badges(item)
            if item.inFlight != nil { Text(L10n.text("cloud.schedule.stopHint")).foregroundColor(.secondary) }
            if item.needsReview == true {
                if let previous = store.history.items.first(where: { $0.needsReview == true && $0.canOpen }) {
                    Button(L10n.text("cloud.schedule.originalResult")) { open(previous) }.frame(minHeight: 44)
                }
                Text(L10n.text("cloud.schedule.reviewDetail")).foregroundColor(.secondary)
            } else if (item.consecutiveFailures ?? 0) >= (store.policy?.recoveryPolicy?.failureNoticeThreshold ?? 3),
                      let recent = store.history.items.first(where: { $0.kind == "scheduled" && $0.runStatus == "failed" && $0.canOpen }) {
                Button(L10n.text("cloud.schedule.lastFailure")) { open(recent) }.frame(minHeight: 44)
            }
            if let synced = store.syncedAt {
                Text(L10n.text("cloud.schedule.sync", ScheduleClock.display(synced, zone: item.rule.timeZone, seconds: true)))
                    .lobsterFont(size: 13).foregroundColor(.secondary)
            }
            Button(L10n.text("cloud.schedule.refresh")) { store.refresh(force: true) }.frame(minHeight: 44)
        }.scheduleCard()
    }

    @ViewBuilder private func commands(_ item: CloudSchedule) -> some View {
        Group {
            if item.status == .active {
                Button(L10n.text("cloud.schedule.pause")) { pause(item) }.frame(minHeight: 44)
                    .opacity(busy(item) ? 0 : 1).overlay { if busy(item) { ProgressView() } }
            } else if item.status == .paused || item.status == .blocked {
                Button(item.needsReview == true ? L10n.text("cloud.schedule.reviewResume") : L10n.text("cloud.schedule.resume")) {
                    prepare(item, .resume)
                }.disabled(!store.allowsActivation || item.lastOccurrence?.unknownState == true).frame(minHeight: 44)
                    .opacity(busy(item) ? 0 : 1).overlay { if busy(item) { ProgressView() } }
            }
            if let flight = item.inFlight {
                Button(L10n.text("cloud.schedule.viewActive")) { open(flight) }.disabled(!flight.canOpen)
            } else if item.canRun {
                Button(L10n.text("cloud.schedule.runOnce")) { prepare(item, .runNow) }.disabled(!store.allowsActivation)
            }
        }.disabled(disabled(item)).buttonStyle(.bordered)
    }

    private func begin(text: String?) {
        creating = false
        guard canCreate, let now = store.clock?.now else { return }
        if let text, cloud.capabilities?.supportsScheduleAgent == true, let composeSchedule {
            composeSchedule(text)
            return
        }
        editor = ScheduleEditorRoute(draft: ScheduleDraft(now: now, mode: store.mode), seed: text)
    }

    private func fetch(_ item: CloudSchedule, next: @escaping (CloudSchedule) -> Void) {
        guard fetchingID == nil else { return }
        let token = UUID()
        request = token
        fetchingID = item.id
        store.getDetail(item.id) { result in
            guard request == token else { return }
            fetchingID = nil
            switch result {
            case .success(let value): next(value)
            case .failure(let error): store.notice = error.scheduleMessage; store.refresh(force: true)
            }
        }
    }

    private func recover(_ intent: ScheduleIntent) {
        guard let command = intent.body, let now = store.clock?.now,
              let draft = ScheduleDraft(recovering: command, now: now, mode: store.mode) else { return }
        guard let id = intent.scheduleId else {
            if canCreate { editor = ScheduleEditorRoute(draft: draft) }
            return
        }
        guard let plan = store.plans.first(where: { $0.id == id }) else {
            store.notice = L10n.text("cloud.schedule.unavailable")
            return
        }
        fetch(plan) { latest in
            guard latest.status != .finished else { store.notice = L10n.text("cloud.schedule.finished"); return }
            editor = ScheduleEditorRoute(draft: draft, editing: latest,
                                         changed: command.expectedVersion == latest.version ? nil : latest)
        }
    }

    private func openEditor(for item: CloudSchedule) {
        let copying = item.status == .finished
        guard !disabled(item), copying ? canCreate : store.allowsActivation else { return }
        fetch(item) { value in
            guard copying == (value.status == .finished) else {
                store.notice = L10n.text("cloud.schedule.conflict")
                store.refresh(force: true)
                return
            }
            let token = request
            let present = {
                guard token == request, !disabled(value), copying ? canCreate : store.allowsActivation else { return }
                guard let now = store.clock?.now, let draft = ScheduleDraft(detail: value, now: now, copying: copying) else {
                    store.notice = L10n.text("cloud.schedule.unavailable"); return
                }
                editor = ScheduleEditorRoute(draft: draft, editing: copying ? nil : value)
            }
            // The last run can become reviewable after the plan has already finished.
            if copying && value.needsReview == true {
                let label = L10n.text("cloud.schedule.copy")
                confirmation = ScheduleConfirmation(title: label, message: L10n.text("cloud.schedule.reviewDetail"),
                                                    action: label, confirm: present)
            } else {
                present()
            }
        }
    }

    private func pause(_ item: CloudSchedule) {
        submit(ScheduleIntent(operation: .pause, target: item, command: ScheduleCommand()))
    }

    private func prepare(_ item: CloudSchedule, _ action: ScheduleOperation) {
        fetch(item) { value in
            guard value.version == item.version, value.status == item.status, let clock = ScheduleClock(value.serverNow) else {
                store.notice = L10n.text("cloud.schedule.conflict"); store.refresh(force: true); return
            }
            if action == .runNow && value.canRun {
                confirmation = ScheduleConfirmation(title: value.title, message: store.space + "\n" + L10n.text("cloud.schedule.runMessage"), action: L10n.text("cloud.schedule.runConfirm")) {
                    var body = ScheduleCommand()
                    body.validUntil = ScheduleClock.utc(clock.now.addingTimeInterval(120))
                    submit(ScheduleIntent(operation: .runNow, target: value, command: body))
                }
            } else if action == .resume && [.paused,.blocked].contains(value.status) && value.lastOccurrence?.unknownState != true {
                guard value.needsReauthorization != true || value.reauthorizationToken != nil else { store.notice = L10n.text("cloud.schedule.reauthorize"); return }
                let token = request
                fetchingID = item.id
                store.preview(value.rule) { result in
                    guard request == token else { return }
                    fetchingID = nil
                    guard case .success(let preview) = result, let first = preview.fireTimes.first else {
                        if case .failure(let error) = result { store.notice = error.scheduleMessage }
                        return
                    }
                    var message = L10n.text("cloud.schedule.next", ScheduleClock.display(first, zone: value.rule.timeZone)) + "\n" + store.space
                    if value.needsReview == true { message += "\n" + L10n.text("cloud.schedule.reviewDetail") }
                    if value.needsReauthorization == true { message += "\n" + L10n.text("cloud.schedule.authMessage") }
                    confirmation = ScheduleConfirmation(title: value.title, message: message,
                                                        action: value.needsReview == true ? L10n.text("cloud.schedule.reviewResume") : L10n.text("cloud.schedule.confirmResume")) {
                        var body = ScheduleCommand()
                        body.confirmedNextFireAt = first
                        if value.needsReview == true { body.reviewAcknowledged = true }
                        if value.needsReauthorization == true { body.reauthorizationToken = value.reauthorizationToken }
                        let intent = ScheduleIntent(operation: .resume, target: value, command: body)
                        if value.needsReview == true && value.needsReauthorization == true {
                            DispatchQueue.main.async {
                                guard token == request, observing else { return }
                                confirmation = ScheduleConfirmation(title: store.space, message: L10n.text("cloud.schedule.authMessage"),
                                                                    action: L10n.text("cloud.schedule.confirmResume")) { submit(intent) }
                            }
                        } else { submit(intent) }
                    }
                }
            } else { store.notice = L10n.text("cloud.schedule.conflict"); store.refresh(force: true) }
        }
    }

    private func submit(_ intent: ScheduleIntent) {
        let token = request
        let order = intent.operation.isToggle && store.detailID == nil && store.filter == nil ? filtered.map(\.id) : []
        store.send(intent) { result in
            guard request == token else { return }
            switch result {
            case .success(let value):
                if !order.isEmpty && store.filter == nil && !store.results { switchOrder = order }
                if let focus = value.occurrenceId, value.resourceState != "deleted" {
                    store.showDetail(value.scheduleId, focus: focus)
                }
            case .failure(let error) where intent.operation == .resume && error.rejectedScheduleConfiguration:
                guard let id = intent.scheduleId, !store.locked(id), observing else {
                    store.showSubmissionFailure(error, for: intent)
                    return
                }
                actionTarget = (id, store.detailID == id, true)
            case .failure(.server(409,48014,_,_)) where intent.operation == .pause:
                guard let id = intent.scheduleId else { return }
                store.getDetail(id) { latest in
                    guard request == token, case .success(let value) = latest, value.status == .active else { return }
                    confirmation = ScheduleConfirmation(title: value.title, message: value.inFlight == nil ? L10n.text("cloud.schedule.conflict") : L10n.text("cloud.schedule.pauseRace"),
                                                        action: L10n.text("cloud.schedule.pause")) { pause(value) }
                }
            case .failure(let error):
                store.showSubmissionFailure(error, for: intent)
            }
        }
    }
}
