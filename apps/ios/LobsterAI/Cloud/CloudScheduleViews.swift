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
            .overlay(shape.stroke(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5))
    }
    func schedulePrimary() -> some View {
        self.lobsterFont(size: 16, weight: .semibold).frame(maxWidth: .infinity, minHeight: 48)
            .foregroundColor(LobsterTheme.Colors.canvas)
            .background(Capsule().fill(LobsterTheme.Colors.primaryText))
    }
}

struct ScheduleSkeleton: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach([145,220,178], id: \.self) { width in
                Capsule().fill(Color.secondary.opacity(0.13)).frame(maxWidth: CGFloat(width)).frame(height: 14)
            }
        }.scheduleCard().accessibilityHidden(true)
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
                        Button(L10n.text("cloud.schedule.check")) { store.check(intent) }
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
    let drawer: () -> Void
    let home: () -> Void
    let open: (ScheduleOccurrence) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.lobsterDuoEnabled) private var duo
    @Environment(\.sizeCategory) private var sizeCategory
    @State private var creating = false
    @State private var editor: ScheduleEditorRoute?
    @State private var didStart = false
    @State private var confirmation: ScheduleConfirmation?
    @State private var request = UUID()
    @State private var expanded = false
    @State private var truncated = false
    @State private var fetching = false

    private var available: Bool { cloud.capabilities?.features.scheduledTasks == true }
    // AppRootView supplies UIKit foreground state for this UIHostingController.
    private var observing: Bool { active && available }
    private var full: Bool { store.plans.count >= (store.policy?.maxSchedules ?? 20) }
    private var canCreate: Bool { store.allowsActivation && !store.locked(nil) && !full }
    private var filtered: [CloudSchedule] { store.plans.filter { store.filter == nil || store.filter == $0.status } }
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
                    if store.detailID != nil { detailPage }
                    else { Image(systemName: "clock").font(.largeTitle).foregroundColor(.secondary) }
                }
            } else {
                catalog.disabled(store.detailID != nil).accessibilityHidden(store.detailID != nil)
                if store.detailID != nil {
                    detailPage.transition(reduceMotion ? .opacity : .lobsterPage)
                }
            }
        }
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .alert(item: $confirmation) { $0.alert }
        .confirmationDialog(L10n.text("cloud.schedule.new"), isPresented: $creating) {
            Button(L10n.text("cloud.schedule.custom")) { begin(text: nil) }
            Button(L10n.text("cloud.schedule.dialog")) { begin(text: "") }
            Button(L10n.text("common.cancel"), role: .cancel) {}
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
        .onChange(of: cloud.preferenceKey) { _ in
            if observing && !store.loaded { store.enter(cloud) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            store.suspend(privacy: true)
            confirmation = nil
        }
        .onChange(of: cloud.activityRevision) { _ in store.scheduleRefresh() }
        .onChange(of: canCreate) { ready in if ready { startSeed() } }
        .onChange(of: available) { value in
            if !value { editor = nil; confirmation = nil; home() }
        }
        .onChange(of: store.detailID) { id in
            request = UUID()
            fetching = false
            expanded = false
            truncated = false
            if id == nil && seed != nil && didStart && editor == nil { home() }
        }
        .onDisappear {
            if editor == nil { store.suspend(privacy: true) }
            request = UUID()
        }
    }

    private func syncSchedulePage(_ shouldObserve: Bool) {
        DiagnosticLog.record("schedule_page active=\(shouldObserve) available=\(available) identity_ready=\(cloud.preferenceKey != nil)")
        if shouldObserve { store.enter(cloud); startSeed() }
        else {
            request = UUID()
            fetching = false
            store.suspend(privacy: !available || UIApplication.shared.applicationState == .background)
        }
    }

    private func startSeed() {
        guard let seed, !didStart, canCreate else { return }
        didStart = true
        begin(text: seed)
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
            if available && store.policy?.supportsResultFeed == true {
                Picker(L10n.text("cloud.schedule.title"), selection: Binding(get: { store.results }, set: { next in
                    store.results = next
                    if duo && store.detailID != nil { store.closeDetail() }
                    else { store.refresh(force: true) }
                })) {
                    Text(L10n.text("cloud.schedule.tasks")).tag(false)
                    Text(L10n.text("cloud.schedule.results")).tag(true)
                }.pickerStyle(.segmented).padding(.horizontal, 16).padding(.bottom, 6)
            }
            if !store.results && store.loaded && !store.redacting && !store.plans.isEmpty { filters }
            ZStack {
                // Keep each scroll position, with the active page above the
                // other page's native pull-to-refresh accessibility elements.
                page(results: false)
                    .opacity(store.results ? 0 : 1).allowsHitTesting(!store.results).accessibilityHidden(store.results)
                    .zIndex(store.results ? 0 : 1)
                if available && store.policy?.supportsResultFeed == true {
                    page(results: true)
                        .opacity(store.results ? 1 : 0).allowsHitTesting(store.results).accessibilityHidden(!store.results)
                        .zIndex(store.results ? 1 : 0)
                }
            }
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
                        if cloud.discovery == .loading { ScheduleSkeleton() }
                        else { retry(L10n.text("cloud.schedule.unavailable"), action: cloud.refresh) }
                    } else {
                        if results {
                            Color.clear.frame(height: 1)
                                .onAppear { store.holdFeed = false }
                                .onDisappear { if store.results { store.holdFeed = true } }
                        }
                        notices
                        if store.redacting || !store.loaded {
                            if let failure = store.failure ?? (results ? store.feed.failure : nil) { retry(failure, action: store.retry) }
                            else if store.online { ScheduleSkeleton(); ScheduleSkeleton() }
                        } else if results {
                            CloudScheduleResultsView(store: store, history: false, open: open, proxy: proxy)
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
                if store.loaded { store.refresh(force: true) }
                else { store.enter(cloud) }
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
        if fetching { ProgressView() }
        if let notice = store.notice {
            HStack {
                Text(notice).lobsterFont(size: 14)
                Spacer()
                Button { store.notice = nil } label: { Image(systemName: "xmark").frame(width: 44,height: 44) }
                    .accessibilityLabel(Text(L10n.text("common.close")))
            }.scheduleCard()
        }
        ForEach(store.pending) { intent in SchedulePendingView(store: store, intent: intent) }
        if let intent = store.closedDraft, !store.redacting {
            Button(L10n.text("cloud.schedule.recoverDraft")) { recover(intent) }
                .frame(minHeight: 44).disabled(!store.allowsActivation || store.locked(intent.scheduleId))
        }
        if let item = store.completed, store.detailID == nil, !store.redacting {
            Button(L10n.text("cloud.schedule.seeResult")) {
                store.completed = nil
                store.showDetail(item.scheduleId, focus: item.id)
            }.frame(minHeight: 44)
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
                menu(item, detail: false)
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
        !store.canManage || store.locked(item.id) || fetching || item.status == .unknown || item.rule.frequency == .unknown
    }

    @ViewBuilder private func toggle(_ item: CloudSchedule) -> some View {
        if item.status != .finished && item.status != .unknown {
            if item.requiresAttention {
                Button(L10n.text("cloud.schedule.fix")) { store.showDetail(item.id) }.frame(minHeight: 44)
            } else {
                Toggle(item.title, isOn: Binding(get: { item.status == .active }, set: { on in
                    if on { prepare(item, .resume) } else { pause(item) }
                })).labelsHidden().tint(LobsterTheme.Colors.switchOn)
                    .frame(minWidth: 52, minHeight: 44)
                    .disabled(disabled(item) || (item.status == .paused && !store.allowsActivation))
                    .accessibilityLabel(Text(item.title + " " + item.status.label))
            }
        } else { Text(item.status.label).lobsterFont(size: 13).foregroundColor(.secondary) }
    }

    private func menu(_ item: CloudSchedule, detail: Bool) -> some View {
        Menu {
            if item.status == .finished {
                if !detail {
                    Button(L10n.text("cloud.schedule.copy")) { openEditor(for: item) }.disabled(!canCreate)
                }
            } else {
                Button(L10n.text("cloud.schedule.edit")) { openEditor(for: item) }.disabled(!store.allowsActivation)
                if !detail { run(item) }
            }
            Button(L10n.text("cloud.schedule.delete"), role: .destructive) {
                confirmation = ScheduleConfirmation(title: item.title, message: L10n.text("cloud.schedule.deleteMessage") + (item.inFlight == nil ? "" : "\n" + L10n.text("cloud.schedule.stopHint")),
                                                    action: L10n.text("cloud.schedule.delete"), destructive: true) {
                    submit(ScheduleIntent(operation: .delete, target: item, command: ScheduleCommand()))
                }
            }
        } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(Rectangle()) }
            .accessibilityLabel(Text(L10n.text("cloud.schedule.actions"))).disabled(disabled(item))
    }

    @ViewBuilder private func run(_ item: CloudSchedule) -> some View {
        if let flight = item.inFlight {
            Button(L10n.text("cloud.schedule.viewActive")) { open(flight) }.disabled(!flight.canOpen)
        } else if item.canRun {
            Button(L10n.text("cloud.schedule.runOnce")) { prepare(item, .runNow) }.disabled(!store.allowsActivation)
        }
    }

    private var detailPage: some View {
        VStack(spacing: 0) {
            HStack {
                LobsterNavigationBackButton(action: store.closeDetail)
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
                        } else if let error = store.detailFailure ?? store.history.failure {
                            retry(error, action: store.retry)
                        } else if store.online { ScheduleSkeleton() }
                    }.padding(16)
                }.refreshable { store.refresh(force: true) }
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
        .lobsterEdgeSwipeBack(isEnabled: !duo && active, action: store.closeDetail)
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
            Label(item.rule.summary + " · " + item.rule.timeZone, systemImage: "clock")
            if let start = item.rule.startDate, let end = item.rule.endDate { Text(start + " – " + end) }
            Text(primary(item))
            if item.status == .active, !item.requiresAttention, store.policy?.dispatchEnabled != false,
               ScheduleClock.parse(item.nextFireAt) != nil {
                Text(L10n.text("cloud.schedule.dispatchHint")).lobsterFont(size: 13).foregroundColor(.secondary)
            }
            if let model = item.model { Text(L10n.text("cloud.schedule.model") + " · " + model.scheduleLabel) }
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
            } else if item.status == .paused || item.status == .blocked {
                Button(item.needsReview == true ? L10n.text("cloud.schedule.reviewResume") : L10n.text("cloud.schedule.resume")) {
                    prepare(item, .resume)
                }.disabled(!store.allowsActivation || item.lastOccurrence?.unknownState == true).frame(minHeight: 44)
            }
            run(item)
        }.disabled(disabled(item)).buttonStyle(.bordered)
    }

    private func begin(text: String?) {
        guard canCreate, let now = store.clock?.now else { return }
        editor = ScheduleEditorRoute(draft: ScheduleDraft(now: now, mode: store.mode), seed: text)
    }

    private func fetch(_ item: CloudSchedule, next: @escaping (CloudSchedule) -> Void) {
        let token = UUID()
        request = token
        fetching = true
        store.getDetail(item.id) { result in
            guard request == token else { return }
            fetching = false
            switch result {
            case .success(let value): next(value)
            case .failure(let error): store.notice = error.scheduleMessage; store.refresh(force: true)
            }
        }
    }

    private func recover(_ intent: ScheduleIntent) {
        guard let command = intent.body, let now = store.clock?.now,
              let draft = ScheduleDraft(recovering: command, now: now, models: store.mode?.models ?? []) else { return }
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
                fetching = true
                store.preview(value.rule) { result in
                    guard request == token else { return }
                    fetching = false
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
        store.send(intent) { result in
            guard request == token else { return }
            switch result {
            case .success(let value):
                if let focus = value.occurrenceId, value.resourceState != "deleted" {
                    store.showDetail(value.scheduleId, focus: focus)
                }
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
