import SwiftUI

private enum ScheduleLocation: Hashable {
    case cloud, computer(String)
}

struct ScheduleLocationBar: View {
    let title: String
    let icon: String
    let grouped: Bool
    let choose, chooseNew, focus: () -> Void
    var requestCreation = false

    var body: some View {
        HStack(spacing: 12) {
            Button(action: choose) {
                HStack(spacing: 6) {
                    Image(systemName: grouped ? "rectangle.stack" : icon)
                    Text(grouped ? L10n.text("desktop.schedule.all") : title).lineLimit(1)
                    Image(systemName: "chevron.down").font(.caption)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityIdentifier("schedule.location")
            if grouped {
                Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
                Button(action: focus) {
                    Label(title, systemImage: icon).lineLimit(1).frame(minHeight: 44)
                }
            }
        }
        .buttonStyle(.plain).lobsterFont(size: 15, weight: .medium).padding(.horizontal, 16)
    }
}

/// Keep the drawer's execution target and the history catalog filter independent
/// of this page. Only the expanded location ever mounts its network-backed view.
struct ScheduleHub: View {
    @ObservedObject var store: CloudScheduleStore
    @ObservedObject var cloud: CloudWorkspace
    @ObservedObject var model: RemoteSessionsViewModel
    let active: Bool
    let seed: String?
    let drawer, home: () -> Void
    let open: (ScheduleOccurrence) -> Void
    let composeSchedule: (String) -> Void
    let openSession: (RemoteSessionSummary) -> Void
    @Binding var requestedDetail: AppNavigationState.ScheduleLink?
    @State private var selected: ScheduleLocation?
    @State private var grouped = false
    @State private var choosing = false
    @State private var choosingNew = false
    @State private var creating: ScheduleLocation?
    @State private var verified: [String: DesktopScheduleAccess] = [:]

    private var computers: [RemoteDesktopDevice] { model.scheduleDevices }
    private var cloudAvailable: Bool {
        if let features = cloud.capabilities?.features { return features.scheduledTasks == true }
        return cloud.discovery != .unsupported
    }
    private var multiple: Bool { computers.count + (cloudAvailable ? 1 : 0) > 1 }
    private var current: ScheduleLocation? {
        if requestedDetail != nil || seed != nil || store.detailID != nil { return .cloud }
        return selected
    }

    var body: some View {
        content
            .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
            .schedulePanel(isPresented: choosing, title: choosingNew ? L10n.text("desktop.schedule.where") :
                L10n.text("desktop.schedule.range"), dismiss: { choosing = false }) {
                picker
            }
            .onAppear {
                guard selected == nil else { return }
                if cloudAvailable { selected = .cloud }
                else if computers.count == 1, let one = computers.first { selected = .computer(one.id) }
                else { choosing = true }
            }
            .onChange(of: requestedDetail?.id) { if $0 != nil { selected = .cloud; grouped = false } }
            .onChange(of: store.detailID) { if $0 != nil { selected = .cloud; grouped = false } }
            .onChange(of: model.desktopHistoryScope) { _ in verified = [:]; creating = nil; choosing = false }
            .onChange(of: computers.map(\.grant)) { _ in verified = [:] }
            .onChange(of: active) { if !$0 { choosing = false; creating = nil; verified = [:] } }
    }

    private func bar(_ title: String, icon: String) -> ScheduleLocationBar? {
        guard (multiple || grouped), seed == nil else { return nil }
        return .init(title: title, icon: icon, grouped: grouped,
                     choose: { choosingNew = false; choosing = true },
                     chooseNew: { choosingNew = true; choosing = true },
                     focus: { grouped = false }, requestCreation: creating == current)
    }

    @ViewBuilder private var content: some View {
        if current == .cloud && (cloudAvailable || seed != nil || requestedDetail != nil) {
            CloudScheduleView(store: store, cloud: cloud, active: active, seed: seed,
                              drawer: drawer, home: home, open: open, composeSchedule: composeSchedule,
                              requestedDetail: $requestedDetail, location: bar(L10n.text("history.source.cloud"), icon: "cloud"),
                              creationHandled: { creating = nil })
        } else if case .computer(let id) = current, let device = computers.first(where: { $0.id == id }),
                  let client = model.scheduleClient(device) {
            DesktopSchedulePageView(model: model, client: client, active: active,
                                    location: bar(device.displayName, icon: device.platformSymbolName), drawer: drawer,
                                    openSession: openSession, verified: { verified[id] = $0 }, creationHandled: { creating = nil })
                .id(client.viewIdentity)
        } else {
            VStack(spacing: 20) {
                Button(action: drawer) { Image(systemName: "line.3.horizontal").frame(width: 44, height: 44) }
                    .accessibilityLabel(Text(L10n.text("cloud.schedule.menu")))
                Text(L10n.text("cloud.schedule.title")).font(.headline)
                if current != nil { Text(L10n.text("cloud.schedule.unavailable")) }
                Button(L10n.text("desktop.schedule.range")) { choosingNew = false; choosing = true }
                Spacer()
            }.frame(maxWidth: .infinity)
        }
    }

    private func choose(_ location: ScheduleLocation, browsing: Bool = false) {
        selected = location
        grouped = browsing
        creating = choosingNew ? location : nil
        choosing = false
        if choosingNew && location == .cloud { store.selectTab(results: false) }
    }

    private var picker: some View {
        SchedulePanelScroll {
            VStack(alignment: .leading, spacing: 4) {
                if multiple && !choosingNew {
                    row(L10n.text("desktop.schedule.all"), symbol: "rectangle.stack", detail: nil, checked: grouped) {
                        if let current { choose(current, browsing: !grouped) }
                        else { grouped = true }
                    }
                }
                if cloudAvailable {
                    row(L10n.text("history.source.cloud"), symbol: "cloud", detail: nil, checked: current == .cloud) {
                        choose(.cloud, browsing: grouped && !choosingNew)
                    }
                }
                if !computers.isEmpty {
                    Text(L10n.text("desktop.schedule.computers")).font(.caption).foregroundColor(.secondary)
                }
                ForEach(computers) { device in
                    let access = verified[device.id]
                    let status = device.isOnline ? L10n.text("desktop.schedule.online") : L10n.text("desktop.schedule.disconnected")
                    let line = [device.platformDisplayName, device.instanceLabel, status, permission(access)]
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    row(device.displayName, symbol: device.platformSymbolName, detail: line,
                        checked: current == .computer(device.id)) {
                        choose(.computer(device.id), browsing: grouped && !choosingNew)
                    }.disabled(choosingNew && (!device.isReadyForControl || !model.supportsDesktopPlans || access?.allows(.create) == false))
                }
            }.padding(.horizontal, 20)
        }
    }

    private func permission(_ access: DesktopScheduleAccess?) -> String {
        if !model.supportsDesktopPlans { return L10n.text("desktop.schedule.onlyResults") }
        guard let access else { return L10n.text("desktop.schedule.unchecked") }
        if access.binding?.mode == "manage" { return L10n.text("desktop.schedule.manage") }
        if access.binding?.mode == "view" { return L10n.text("desktop.schedule.view") }
        return model.supportsDesktopHistory ? L10n.text("desktop.schedule.onlyResults") : L10n.text("desktop.schedule.noAccess")
    }

    private func row(_ title: String, symbol: String, detail: String?, checked: Bool, select: @escaping () -> Void) -> some View {
        Button(action: select) {
            HStack(spacing: 12) {
                Image(systemName: symbol).frame(width: 24)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title)
                    if let detail { Text(detail).foregroundColor(.secondary).font(.caption) }
                }.multilineTextAlignment(.leading)
                Spacer()
                if checked { Image(systemName: "checkmark") }
            }.frame(minHeight: 54).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(checked ? .isSelected : [])
    }
}

struct DesktopSchedulePageView: View {
    @ObservedObject var model: RemoteSessionsViewModel
    @StateObject private var store: DesktopScheduleStore
    let active: Bool
    let location: ScheduleLocationBar?
    let drawer: () -> Void
    let openSession: (RemoteSessionSummary) -> Void
    let verified: (DesktopScheduleAccess?) -> Void
    let creationHandled: () -> Void
    let inHistory: Bool
    @Environment(\.lobsterDuoEnabled) private var duo
    @State private var confirmation: ScheduleConfirmation?
    @State private var inBackground = false

    init(model: RemoteSessionsViewModel, client: DesktopScheduleStore.Client, active: Bool,
         location: ScheduleLocationBar? = nil, drawer: @escaping () -> Void,
         openSession: @escaping (RemoteSessionSummary) -> Void, verified: @escaping (DesktopScheduleAccess?) -> Void = { _ in },
         creationHandled: @escaping () -> Void = {}, inHistory: Bool = false) {
        self.model = model
        _store = StateObject(wrappedValue: DesktopScheduleStore(client: client, results: inHistory))
        self.active = active
        self.location = location
        self.drawer = drawer
        self.openSession = openSession
        self.verified = verified
        self.creationHandled = creationHandled
        self.inHistory = inHistory
    }

    private var device: RemoteDesktopDevice { store.device }
    private var ready: Bool { active && !inBackground }
    private var askingToCreate: Bool { location?.requestCreation == true && !store.busy && store.access != nil }
    private var grouped: Bool { location?.grouped == true }

    var body: some View {
        ZStack {
            LobsterTheme.Colors.groupedCanvas.ignoresSafeArea()
            if !inBackground {
                if let draft = store.editor {
                    DesktopScheduleEditor(store: store, draft: draft).id(draft.id)
                } else if store.preview != nil {
                    DesktopScheduleReview(store: store)
                } else if let item = store.selectedResult {
                    VStack {
                        backBar(item.title, back: store.closeResult)
                        ScrollView { answer(item).padding(16) }
                    }
                } else if duo {
                    LobsterAdaptiveColumns(split: true) {
                        list
                        if let plan = store.detail { detail(plan) }
                        else { Image(systemName: "clock").font(.largeTitle).foregroundColor(.secondary) }
                    }
                } else {
                    list.disabled(store.detail != nil).accessibilityHidden(store.detail != nil)
                    if let plan = store.detail { detail(plan) }
                }
            }
        }
        .alert(item: $confirmation) { $0.alert }
        .onAppear { sync(ready) }
        .onDisappear { sync(false) }
        .onChange(of: ready, perform: sync)
        .onChange(of: model.isNetworkAvailable) { if ready { store.activate(network: $0) } }
        .onChange(of: model.devices.first { $0.id == device.id }?.isOnline) { connected in
            guard ready, let connected else { return }
            store.connectionChanged(online: connected)
        }
        .onChange(of: store.access?.serverTime) { _ in verified(store.access) }
        .onChange(of: askingToCreate) { shouldCreate in
            guard shouldCreate else { return }
            creationHandled()
            if store.canCreate { store.edit(nil) }
        }
        .onReceive(NotificationCenter.default.publisher(for: DesktopScheduleWire.change)) { note in
            if let hint = note.object as? DesktopScheduleHint { store.receive(hint) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .remoteAccessChanged)) { _ in
            sync(false)
            sync(ready)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            inBackground = true
            sync(false)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            inBackground = false
        }
    }

    private func sync(_ visible: Bool) {
        if visible { store.activate(network: model.isNetworkAvailable) }
        else { confirmation = nil; store.suspend() }
    }

    private func backBar(_ title: String, back: @escaping () -> Void) -> some View {
        HStack {
            LobsterNavigationBackButton(action: back)
            Text(title).font(.headline).lineLimit(1)
            Spacer()
        }.padding(.horizontal, 12).frame(minHeight: 56)
    }

    private var list: some View {
        VStack(spacing: 0) {
            HStack {
                Button(action: drawer) {
                    Image(systemName: inHistory ? "xmark" : "line.3.horizontal").frame(width: 44, height: 44)
                        .lobsterGlassControl(in: Circle())
                }.accessibilityLabel(Text(inHistory ? L10n.text("common.close") : L10n.text("cloud.schedule.menu")))
                Spacer()
                Text(L10n.text("cloud.schedule.title")).font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                if !store.results && (grouped || store.canCreate) {
                    Button {
                        if let location, location.grouped { location.chooseNew() }
                        else { store.edit(nil) }
                    } label: {
                        Image(systemName: "plus").frame(width: 44, height: 44).lobsterGlassControl(in: Circle())
                    }.disabled(store.busy && !grouped).accessibilityLabel(Text(L10n.text("cloud.schedule.new")))
                        .accessibilityIdentifier("desktop.schedule.add")
                } else { Color.clear.frame(width: 44, height: 44) }
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
            if let location { location }
            else {
                Label(device.displayName, systemImage: device.platformSymbolName).lineLimit(1).padding(.bottom, 12)
            }
            if store.client.supportsPlans && store.client.supportsHistory {
                Picker(L10n.text("cloud.schedule.title"), selection: Binding(get: { store.results }, set: store.switchTab)) {
                    Text(L10n.text("cloud.schedule.tasks")).tag(false)
                    Text(L10n.text("cloud.schedule.results")).tag(true)
                }.pickerStyle(.segmented).padding(.horizontal, 16)
            }
            if !store.results && store.canRead && !grouped { filters }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    DesktopScheduleFeedback(store: store)
                    if store.results {
                        ForEach(Array(store.history.enumerated()), id: \.element.id) { index, item in
                            if index == 0 || day(item) != day(store.history[index - 1]) {
                                Text(day(item)).font(.subheadline).foregroundColor(.secondary)
                            }
                            answer(item)
                        }
                    } else {
                        if !store.canRead, let stamp = store.observedAt {
                            Text(L10n.text("cloud.schedule.sync", RemoteSessionLabels.messageTime(stamp))).font(.caption)
                        }
                        ForEach(store.plans) { plan in card(plan) }
                    }
                    if !store.busy && store.hasMore {
                        Button(L10n.text("cloud.schedule.more"), action: store.more).frame(minHeight: 44)
                    } else if !store.busy && store.loaded && (store.results ? store.history.isEmpty : store.plans.isEmpty) {
                        if store.results { Text(L10n.text("cloud.schedule.emptyResults")) }
                        else if store.filter == .all { Text(L10n.text("desktop.schedule.empty")) }
                        else { Button(L10n.text("cloud.schedule.showAll")) { store.selectFilter(.all) } }
                    }
                }.padding(16)
            }.refreshable { store.refresh() }
        }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                ForEach(DesktopScheduleFilter.allCases, id: \.self) { filter in
                    let selected = store.filter == filter
                    Button { store.selectFilter(filter) } label: {
                        Text(filter.title).lobsterFont(size: 14, weight: selected ? .semibold : .regular)
                            .foregroundColor(selected ? .primary : .secondary)
                            .padding(.vertical, 6).padding(.horizontal, 9)
                            .background(Capsule().fill(selected ? LobsterTheme.Colors.elevatedSurface : Color.clear))
                            .frame(minHeight: 44)
                    }.accessibilityAddTraits(selected ? .isSelected : [])
                }
            }.padding(.horizontal, 12)
        }
    }

    private func day(_ item: DesktopHistoryPage.Item) -> String {
        guard let date = ScheduleClock.parse(item.occurredAt) else { return "" }
        return date.formatted(date: .abbreviated, time: .omitted)
    }

    private func answer(_ item: DesktopHistoryPage.Item) -> some View {
        DesktopScheduleAnswer(model: model, device: device, item: item, draft: $store.questions[item.id],
                              grouped: grouped, openSession: openSession)
    }

    private func card(_ plan: DesktopPlan) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Button {
                    if grouped { location?.focus() }
                    store.show(plan)
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(plan.name).font(.headline).lineLimit(2)
                        Text(plan.status + (plan.runningRunId == nil ? "" : " · " + L10n.text("cloud.schedule.running")))
                            .font(.subheadline)
                        rule(plan)
                        if let next = plan.nextRunAt {
                            Text(L10n.text("cloud.schedule.next", ScheduleClock.display(next, zone: plan.zone))).font(.subheadline)
                        }
                        if let status = plan.lastStatus {
                            Text(L10n.text("desktop.schedule.last", DesktopScheduleRun.title(status))).font(.caption)
                        }
                        if plan.lastDeliveryFailed == true {
                            Text(L10n.text("automationHistory.missed")).font(.caption).foregroundColor(.orange)
                        }
                        if let reason = plan.readOnlyReason { Text(reason == "VIEW_ONLY" ? L10n.text("desktop.schedule.view") : L10n.text("desktop.schedule.readOnly")).font(.caption) }
                    }.multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(store.busy || !store.permits(.get, on: plan))
                if !grouped && [.update, .setEnabled, .runNow, .stopRun, .delete].contains(where: { store.permits($0, on: plan) }) {
                    Menu {
                        actions(plan, fromList: true)
                        if store.permits(.delete, on: plan) {
                            Button(L10n.text("cloud.schedule.delete"), role: .destructive) { confirmDelete(plan) }
                        }
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 44)
                    }.disabled(store.busy).accessibilityLabel(Text(L10n.text("cloud.schedule.actions")))
                }
            }
        }.scheduleCard()
    }

    private func rule(_ plan: DesktopPlan) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let rule = plan.schedule {
                if rule.kind == "at" {
                    Text(L10n.text("cloud.schedule.once") + " · " + ScheduleClock.display(rule.at, zone: plan.zone))
                } else {
                    Text(rule.summary)
                }
                Text(plan.zone)
            }
        }.font(.subheadline).foregroundColor(.secondary)
    }

    @ViewBuilder private func actions(_ plan: DesktopPlan, fromList: Bool) -> some View {
        if store.permits(.update, on: plan) {
            Button(L10n.text("cloud.schedule.edit")) {
                if fromList { store.show(plan, then: .update) }
                else { store.edit(plan) }
            }
        }
        if store.permits(.setEnabled, on: plan) {
            Button(plan.enabled ? L10n.text("cloud.schedule.pause") : L10n.text("cloud.schedule.confirmResume")) {
                if fromList { store.show(plan, then: .setEnabled) }
                else { store.perform(.init(.setEnabled, plan: plan)) }
            }
        }
        if store.permits(.runNow, on: plan) {
            Button(L10n.text("cloud.schedule.runOnce")) {
                if fromList { store.show(plan, then: .runNow) }
                else { store.perform(.init(.runNow, plan: plan)) }
            }
        }
        if store.permits(.stopRun, on: plan) {
            Button(store.stopping == plan.runningRunId ? L10n.text("cloud.schedule.stopping") :
                    L10n.text("desktop.schedule.stop"), role: .destructive) {
                if fromList { store.show(plan, then: .stopRun) }
                else { store.perform(.init(.stopRun, plan: plan)) }
            }.disabled(store.stopping == plan.runningRunId)
        }
    }

    private func confirmDelete(_ plan: DesktopPlan) {
        confirmation = .init(title: L10n.text("cloud.schedule.delete") + " · " + plan.name,
                             message: L10n.text("desktop.schedule.delete", device.displayName),
                             action: L10n.text("cloud.schedule.delete"), destructive: true) {
            if store.detail?.id == plan.id { store.perform(.init(.delete, plan: plan)) }
            else { store.show(plan, then: .delete) }
        }
    }

    private func detail(_ plan: DesktopPlan) -> some View {
        VStack(spacing: 0) {
            HStack {
                backBar(plan.name, back: store.closeDetail)
                if store.permits(.delete, on: plan) {
                    Menu {
                        Button(L10n.text("cloud.schedule.delete"), role: .destructive) { confirmDelete(plan) }
                    } label: { Image(systemName: "ellipsis").frame(width: 44, height: 44) }
                        .disabled(store.busy).accessibilityLabel(Text(L10n.text("cloud.schedule.actions")))
                        .padding(.trailing, 8)
                }
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    DesktopScheduleFeedback(store: store)
                    VStack(alignment: .leading, spacing: 12) {
                        Label(device.displayName, systemImage: device.platformSymbolName)
                        Text(plan.status).font(.subheadline)
                        rule(plan)
                        if let next = plan.nextRunAt {
                            Text(L10n.text("cloud.schedule.next", ScheduleClock.display(next, zone: plan.zone)))
                        }
                        if let message = plan.message { Divider(); Text(verbatim: message).textSelection(.enabled) }
                        if let agent = plan.agentLabel { Label(agent, systemImage: "person") }
                        if let model = plan.modelLabel { Label(model, systemImage: "cpu") }
                        if let directory = plan.workspaceLabel { Label(directory, systemImage: "folder") }
                        if let reason = plan.readOnlyReason { Text(reason == "VIEW_ONLY" ? L10n.text("desktop.schedule.view") : L10n.text("desktop.schedule.readOnly")).foregroundColor(.secondary) }
                    }.scheduleCard()
                    Text(L10n.text("cloud.schedule.history")).font(.headline)
                    if !store.busy && store.runs.isEmpty && store.error == nil { Text(L10n.text("cloud.schedule.noHistory")) }
                    ForEach(store.runs) { run in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(DesktopScheduleRun.title(run.status)).font(.headline)
                            Text(ScheduleClock.display(run.startedAt, zone: plan.zone, seconds: true))
                                .font(.subheadline).foregroundColor(.secondary)
                            if let duration = run.durationMs {
                                Text(L10n.text("desktop.schedule.duration", duration / 1000)).font(.caption)
                            }
                            if run.deliveryStatus == "not-delivered" || run.deliveryStatus == "failed" {
                                Text(L10n.text("automationHistory.missed")).foregroundColor(.orange)
                            }
                            if let ref = run.historyRef, store.client.supportsHistory {
                                Button(L10n.text("cloud.schedule.seeResult")) { store.reveal(ref) }.disabled(store.busy)
                            } else if run.status != "running" {
                                Text(L10n.text("desktop.schedule.noResult")).font(.caption)
                            }
                        }.scheduleCard()
                    }
                    if store.hasMore && !store.busy { Button(L10n.text("cloud.schedule.more"), action: store.more) }
                }.padding(16)
            }.refreshable { store.refresh() }
            if !grouped {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 92))]) { actions(plan, fromList: false) }
                    .buttonStyle(.bordered).disabled(store.busy).padding(.horizontal, 10).padding(.bottom, 8)
            }
        }.background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
    }
}

struct DesktopScheduleFeedback: View {
    @ObservedObject var store: DesktopScheduleStore
    var body: some View {
        if let notice = store.notice {
            HStack {
                Text(notice)
                Spacer()
                Button { store.notice = nil } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                    .accessibilityLabel(Text(L10n.text("common.close")))
            }.scheduleCard()
        }
        if let error = store.error {
            VStack(alignment: .leading, spacing: 6) {
                Text(error)
                if !store.busy && store.editor == nil && store.preview == nil {
                    Button(L10n.text("common.retry"), action: store.refresh).frame(minHeight: 44)
                }
            }.scheduleCard()
        }
        if store.busy {
            HStack {
                ProgressView()
                if let progress = store.progress { Text(progress).font(.subheadline) }
            }.frame(maxWidth: .infinity, minHeight: 44)
        } else if store.pending != nil {
            VStack(alignment: .leading) {
                Text(L10n.text("cloud.schedule.pending"))
                Button(L10n.text("cloud.schedule.check"), action: store.checkReceipt).frame(minHeight: 44)
            }.scheduleCard()
        }
    }
}

private struct DesktopScheduleAnswer: View {
    @ObservedObject var model: RemoteSessionsViewModel
    let device: RemoteDesktopDevice
    let item: DesktopHistoryPage.Item
    @Binding var draft: RunQuestionDraft?
    let grouped: Bool
    let openSession: (RemoteSessionSummary) -> Void
    @State private var expanded = false
    @State private var truncated = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(device.displayName + " · " + RemoteSessionLabels.messageTime(item.occurredAt), systemImage: device.platformSymbolName)
                .font(.caption).foregroundColor(.secondary)
            Text(item.title).font(.headline)
            Text(item.status.title).font(.subheadline)
            if item.deliveryFailed { Text(L10n.text("automationHistory.missed")).foregroundColor(.orange) }
            if item.answer.isEmpty { Text(L10n.text("automationHistory.none")).foregroundColor(.secondary) }
            else {
                ScheduleAnswerText(value: item.answer, expanded: expanded, truncated: $truncated).textSelection(.enabled)
                if truncated || expanded {
                    Button(expanded ? L10n.text("cloud.schedule.collapse") : L10n.text("cloud.schedule.expand")) { expanded.toggle() }
                        .frame(minHeight: 44)
                }
                if item.partial { Text(L10n.text("automationHistory.partial")).font(.caption) }
            }
            if !grouped {
                RunQuestionEditor(model: model, device: device, item: item, draft: $draft, openSession: openSession)
            }
        }.scheduleCard()
    }
}
