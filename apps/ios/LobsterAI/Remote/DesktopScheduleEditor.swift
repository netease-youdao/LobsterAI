import SwiftUI

struct DesktopScheduleReview: View {
    @ObservedObject var store: DesktopScheduleStore

    private var confirmation: String {
        switch store.intent?.type {
        case .runNow: return L10n.text("cloud.schedule.runOnce")
        case .setEnabled: return L10n.text("cloud.schedule.confirmResume")
        case .create: return store.preview?.enabled == true ? L10n.text("cloud.schedule.create") : L10n.text("desktop.schedule.savePaused")
        default: return L10n.text("cloud.schedule.save")
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                LobsterNavigationBackButton(action: store.discardPreview).disabled(store.busy)
                Text(L10n.text("cloud.schedule.agent.review")).font(.headline)
                Spacer()
            }.padding(.horizontal, 12).frame(minHeight: 56)
            if let preview = store.preview, let intent = store.intent {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        DesktopScheduleFeedback(store: store)
                        VStack(alignment: .leading, spacing: 10) {
                            Label(store.device.displayName, systemImage: store.device.platformSymbolName)
                            Text(intent.value?.name ?? intent.patch?.name ?? store.detail?.name ?? "").font(.headline)
                            if let agent = preview.agentLabel ?? store.detail?.agentLabel { Label(agent, systemImage: "person") }
                            if let workspace = preview.workspaceLabel ?? store.detail?.workspaceLabel { Label(workspace, systemImage: "folder") }
                            Label(preview.modelLabel ?? L10n.text("desktop.schedule.inherit"), systemImage: "cpu")
                            Divider()
                            Text(verbatim: intent.value?.message ?? intent.patch?.message ?? store.detail?.message ?? "")
                        }.scheduleCard()
                        VStack(alignment: .leading, spacing: 8) {
                            if intent.type == .runNow {
                                Text(L10n.text("cloud.schedule.runMessage"))
                            } else {
                                Text(preview.schedule.kind == "at" ? L10n.text("cloud.schedule.once") : preview.schedule.summary)
                                    .font(.headline)
                                Text(preview.timeZone).foregroundColor(.secondary)
                                if !preview.enabled {
                                    Text(L10n.text("cloud.schedule.remainsPaused"))
                                    Text(L10n.text("desktop.schedule.afterResume"))
                                } else { Text(L10n.text("cloud.schedule.upcoming")) }
                                ForEach(preview.nextRunTimes, id: \.self) { stamp in
                                    Text(ScheduleClock.display(stamp, zone: preview.timeZone))
                                    if let zone = TimeZone(identifier: preview.timeZone), let date = ScheduleClock.parse(stamp) {
                                        Text(ScheduleDraft.format("ZZZZ", zone: zone).string(from: date)).font(.caption)
                                    }
                                }
                            }
                        }.scheduleCard()
                        Text(L10n.text("desktop.schedule.risk")).font(.subheadline).foregroundColor(.secondary)
                    }.padding(16)
                }
                Button(action: store.confirm) { Text(confirmation).schedulePrimary() }
                    .disabled(store.busy || store.pending != nil)
                    .padding(16).accessibilityIdentifier("desktop.schedule.confirm")
            }
        }
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
    }
}

struct DesktopScheduleEditor: View {
    @ObservedObject var store: DesktopScheduleStore
    @State var draft: DesktopScheduleDraft
    @State private var confirmDiscard = false
    @State private var choosingZone = false
    @State private var validation: String?
    @Environment(\.sizeCategory) private var size

    var body: some View {
        if store.preview != nil {
            DesktopScheduleReview(store: store)
        } else {
            VStack(spacing: 0) {
                HStack {
                    LobsterNavigationBackButton {
                        if draft != store.editor { confirmDiscard = true }
                        else { store.dismissEditor() }
                    }
                    Text(draft.original == nil ? L10n.text("cloud.schedule.new") : L10n.text("cloud.schedule.edit"))
                        .font(.headline)
                    Spacer()
                }.padding(.horizontal, 12).frame(minHeight: 56)
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        Label(store.device.displayName, systemImage: store.device.platformSymbolName)
                            .foregroundColor(.secondary)
                        DesktopScheduleFeedback(store: store)
                        conflict
                        VStack(alignment: .leading, spacing: 10) {
                            Text(L10n.text("cloud.schedule.name")).font(.headline)
                            TextField(L10n.text("cloud.schedule.name"), text: $draft.name)
                                .textFieldStyle(.roundedBorder).accessibilityIdentifier("desktop.schedule.name")
                            Text(L10n.text("cloud.schedule.prompt")).font(.headline)
                            TextEditor(text: $draft.message).frame(minHeight: 142)
                                .accessibilityLabel(Text(L10n.text("cloud.schedule.prompt")))
                                .accessibilityIdentifier("desktop.schedule.message")
                            Divider()
                            catalogs
                        }.scheduleCard()
                        timing
                        if draft.original == nil {
                            Toggle(L10n.text("desktop.schedule.enable"), isOn: $draft.enabled)
                                .tint(LobsterTheme.Colors.switchOn).scheduleCard()
                        } else if !draft.enabled { Text(L10n.text("cloud.schedule.remainsPaused")).font(.subheadline) }
                    }.padding(16).disabled(store.busy)
                }
                if let validation { Text(validation).font(.subheadline).foregroundColor(.red).padding(.horizontal, 16) }
                Button(action: advance) { Text(L10n.text("conversation.question.next")).schedulePrimary() }
                    .disabled(store.busy || store.pending != nil || store.stale || draft.original?.revision != store.detail?.revision)
                    .padding(16).accessibilityIdentifier("desktop.schedule.next")
            }
            .onChange(of: draft) { _ in validation = nil }
            .lobsterDuoPageInset()
            .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
            .schedulePanel(isPresented: choosingZone, title: L10n.text("cloud.schedule.zone"), dismiss: { choosingZone = false }) {
                ScheduleZonePicker(zone: $draft.timing.zone, date: store.now, dismiss: { choosingZone = false })
            }
            .alert(L10n.text("cloud.schedule.discard"), isPresented: $confirmDiscard) {
                Button(L10n.text("cloud.schedule.discardAction"), role: .destructive, action: store.dismissEditor)
                Button(L10n.text("common.cancel"), role: .cancel) {}
            } message: { Text(L10n.text("cloud.schedule.discardMessage")) }
        }
    }

    @ViewBuilder private var conflict: some View {
        if store.stale {
            Button(L10n.text("cloud.schedule.conflict"), action: store.reloadEditingPlan).scheduleCard()
        } else if let latest = store.detail, latest.revision != draft.original?.revision {
            VStack(alignment: .leading, spacing: 8) {
                Text(L10n.text("desktop.schedule.latest")).font(.headline)
                Text(latest.name)
                if let message = latest.message { Text(verbatim: message) }
                if let rule = latest.schedule { Text(rule.summary) }
                Text(latest.status)
                if let label = latest.modelLabel { Text(label) }
                Button(L10n.text("cloud.schedule.keepDraft")) { draft.rebase(latest, now: store.now) }
                    .disabled(!latest.allows(.update))
            }.scheduleCard()
        }
    }

    private var catalogs: some View {
        VStack(alignment: .leading, spacing: 10) {
            if draft.original == nil {
                Picker(L10n.text("desktop.schedule.agent"), selection: $draft.agentID) {
                    ForEach(draft.agents) { agent in Text(agent.name).tag(agent.id) }
                }.pickerStyle(.menu)
            } else {
                Label(draft.original?.agentLabel ?? draft.agent?.name ?? "", systemImage: "person")
            }
            Label(draft.original?.workspaceLabel ?? L10n.text("desktop.schedule.workspace"), systemImage: "folder")
                .font(.subheadline).foregroundColor(.secondary)
            Menu {
                Button(L10n.text("desktop.schedule.inherit")) { draft.model = .inherit }
                ForEach(draft.models) { item in
                    Button(item.displayName) {
                        draft.model = .init(mode: "selected", modelRef: item.modelRef, expectedVersion: item.version)
                    }
                }
            } label: {
                HStack {
                    Label(modelLabel, systemImage: "cpu")
                    Spacer()
                    Image(systemName: "chevron.down")
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityLabel(Text(L10n.text("cloud.schedule.model")))
                .accessibilityValue(modelLabel)
        }
    }

    private var modelLabel: String {
        if draft.model.mode == "inherit" { return L10n.text("desktop.schedule.inherit") }
        return draft.models.first { $0.modelRef == draft.model.modelRef && $0.version == draft.model.expectedVersion }?.displayName
            ?? L10n.text("cloud.schedule.selectModel")
    }

    private var timing: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(L10n.text("cloud.schedule.period")).font(.headline)
            Picker(L10n.text("cloud.schedule.period"), selection: $draft.timing.kind) {
                Text(L10n.text("desktop.schedule.period")).tag(DesktopScheduleTiming.Kind.cron)
                Text(L10n.text("desktop.schedule.interval")).tag(DesktopScheduleTiming.Kind.every)
                Text(L10n.text("cloud.schedule.once")).tag(DesktopScheduleTiming.Kind.at)
            }.pickerStyle(.segmented)
            if draft.timing.kind == .cron {
                calendar
            } else {
                if draft.timing.kind == .every {
                    Text(L10n.text("desktop.schedule.minutes"))
                    TextField(L10n.text("desktop.schedule.minutes"), text: $draft.timing.interval).keyboardType(.numberPad).textFieldStyle(.roundedBorder)
                }
                DatePicker(draft.timing.kind == .at ? L10n.text("cloud.schedule.time") : L10n.text("desktop.schedule.first"),
                           selection: draft.timing.kind == .at ? $draft.timing.single : $draft.timing.first,
                           displayedComponents: [.date, .hourAndMinute])
                    .environment(\.timeZone, DesktopScheduleTiming.gmt)
                    .environment(\.calendar, Calendar(identifier: .gregorian))
                if draft.timing.options.count == 2, let zone = TimeZone(identifier: draft.timing.zone) {
                    Picker(L10n.text("desktop.schedule.offset"), selection: $draft.timing.later) {
                        ForEach(Array(draft.timing.options.enumerated()), id: \.offset) { index, date in
                            Text(ScheduleDraft.format("ZZZZ", zone: zone).string(from: date)).tag(index == 1)
                        }
                    }.pickerStyle(.segmented)
                }
            }
            Divider()
            Button { choosingZone = true } label: {
                HStack {
                    Text(L10n.text("cloud.schedule.zone"))
                    Spacer()
                    Text(draft.timing.zone)
                    Image(systemName: "chevron.right")
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }.scheduleCard()
    }

    @ViewBuilder private var calendar: some View {
        Picker(L10n.text("cloud.schedule.repeat"), selection: $draft.timing.period) {
            Text(L10n.text("desktop.schedule.hourly")).tag(DesktopScheduleTiming.Period.hourly)
            Text(L10n.text("cloud.schedule.daily")).tag(DesktopScheduleTiming.Period.daily)
            Text(L10n.text("cloud.schedule.weekly")).tag(DesktopScheduleTiming.Period.weekly)
            Text(L10n.text("cloud.schedule.monthly")).tag(DesktopScheduleTiming.Period.monthly)
            Text(L10n.text("desktop.schedule.cron")).tag(DesktopScheduleTiming.Period.custom)
        }.pickerStyle(.menu)
        if draft.timing.period == .weekly {
            HStack(spacing: 14) {
                Button(L10n.text("cloud.schedule.weekdays")) { draft.timing.weekdays = Set(1...5) }
                Button(L10n.text("cloud.schedule.weekend")) { draft.timing.weekdays = [6, 7] }
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: size.isAccessibilityCategory ? 112 : 42), spacing: 0)]) {
                ForEach(1...7, id: \.self) { day in
                    let selected = draft.timing.weekdays.contains(day)
                    Button {
                        if selected { draft.timing.weekdays.remove(day) }
                        else { draft.timing.weekdays.insert(day) }
                    } label: {
                        Text(ScheduleRule.weekday(day, long: size.isAccessibilityCategory))
                            .font(.subheadline).frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundColor(selected ? LobsterTheme.Colors.canvas : .primary)
                            .background(Capsule().fill(selected ? LobsterTheme.Colors.primaryText : Color.secondary.opacity(0.08)).padding(3))
                    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityLabel(Text(ScheduleRule.weekday(day, long: true)))
                }
            }
        }
        if draft.timing.period == .monthly {
            Stepper(L10n.text("cloud.schedule.monthDay", draft.timing.day), value: $draft.timing.day, in: 1...31)
            if draft.timing.day > 28 { Text(L10n.text("cloud.schedule.missingDay")).font(.caption) }
        }
        if draft.timing.period == .custom {
            TextField(L10n.text("desktop.schedule.example"), text: $draft.timing.custom).textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never).disableAutocorrection(true)
        } else if draft.timing.period == .hourly {
            Stepper(L10n.text("desktop.schedule.hourMinute", minute.wrappedValue), value: minute, in: 0...59)
        } else {
            DatePicker(L10n.text("cloud.schedule.time"), selection: $draft.timing.clock, displayedComponents: .hourAndMinute)
                .environment(\.timeZone, DesktopScheduleTiming.gmt)
        }
    }

    private var minute: Binding<Int> {
        Binding(get: { Int(draft.timing.clock.timeIntervalSince1970 / 60) % 60 },
                set: { draft.timing.clock = Date(timeIntervalSince1970: Double($0 * 60)) })
    }

    private func advance() {
        if let issue = draft.validation(now: store.now) { validation = issue; return }
        guard let request = draft.intent(now: store.now) else { validation = L10n.text("desktop.schedule.unchanged"); return }
        store.perform(request)
    }
}
