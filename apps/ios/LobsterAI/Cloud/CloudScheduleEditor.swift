import SwiftUI

extension CloudCatalog.Model {
    var scheduleLabel: String {
        guard let costMultiplier else { return displayName }
        return displayName + " · " + NSDecimalNumber(decimal: costMultiplier).stringValue + "×"
    }
}

struct ScheduleEditorRoute: Identifiable {
    let id = UUID()
    let draft: ScheduleDraft
    var editing: CloudSchedule?
    var seed: String?
    var changed: CloudSchedule?
}

struct CloudScheduleEditor: View {
    @ObservedObject var store: CloudScheduleStore
    @ObservedObject var cloud: CloudWorkspace
    let route: ScheduleEditorRoute
    let close: (ScheduleReceipt?) -> Void
    @State private var draft: ScheduleDraft
    @State private var editing: CloudSchedule?
    @State private var conflict: CloudSchedule?
    @State private var dialog: Bool
    @State private var phrase: String
    @State private var replacing = false
    @State private var preview: SchedulePreview?
    @State private var previewRule: ScheduleRule?
    @State private var previewClock: ScheduleClock?
    @State private var previewIssue: String?
    @State private var issue: String?
    @State private var previewID = UUID()
    @State private var submissionID: String?
    @State private var showRepeats = false
    @State private var weekdayWidth: CGFloat = 320
    @State private var showDays = false
    @State private var showDates = false
    @State private var showZone = false
    @State private var showModels = false
    @State private var showTime = false
    @State private var showMore = false
    @State private var confirmation: ScheduleConfirmation?
    @FocusState private var focus: Bool
    @Environment(\.sizeCategory) private var sizeCategory

    init(store: CloudScheduleStore, cloud: CloudWorkspace, route: ScheduleEditorRoute, close: @escaping (ScheduleReceipt?) -> Void) {
        self.store = store
        self.cloud = cloud
        self.route = route
        self.close = close
        _draft = State(initialValue: route.draft)
        _editing = State(initialValue: route.editing)
        _conflict = State(initialValue: route.changed)
        _dialog = State(initialValue: route.seed != nil)
        _phrase = State(initialValue: route.seed ?? "")
    }

    private var selected: CloudCatalog.Model? { draft.model?.matchingSelection(in: store.mode?.models ?? []) }
    private var canChangeDates: Bool { store.policy?.supportsDateRange == true }
    private var rangeLocked: Bool { !canChangeDates && draft.startDate != nil }
    private var pending: ScheduleIntent? { store.pending.first { $0.scheduleId == editing?.id } }
    private var first: String? {
        guard let rule = draft.rule, previewRule == rule else { return nil }
        return preview?.fireTimes.first
    }
    private var ready: Bool {
        store.allowsActivation && pending == nil && conflict == nil && first != nil &&
            draft.validation(policy: store.policy, mode: store.mode) == nil && previewIssue == nil
    }
    private var submitLabel: String {
        if pending != nil { return L10n.text("cloud.schedule.checking") }
        if editing?.status == .blocked { return L10n.text("cloud.schedule.savePaused") }
        return editing == nil ? L10n.text("cloud.schedule.create") : L10n.text("cloud.schedule.save")
    }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            if dialog {
                ScheduleDialog(text: $phrase, cancel: exitDialog, generate: parse)
            } else {
                ScrollView {
                    VStack(spacing: 16) {
                        if let conflict { changed(conflict) }
                        taskFields
                        period
                        if let data = preview, draft.rule != nil, previewIssue == nil,
                           data.fireTimes.count > 1 || !data.warnings.isEmpty {
                            previewDetails(data)
                                .redacted(reason: first == nil ? .placeholder : [])
                                .disabled(first == nil)
                                .accessibilityHidden(first == nil)
                        }
                    }
                    .padding(16)
                }
                .disabled(pending != nil)
                .simultaneousGesture(DragGesture(minimumDistance: 12).onChanged { _ in focus = false })
                footer
            }
        }
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .interactiveDismissDisabled()
        .lobsterEdgeSwipeBack(isEnabled: true, action: back)
        .confirmationDialog(L10n.text("cloud.schedule.repeat"), isPresented: $showRepeats) {
            ForEach(ScheduleFrequency.allCases.filter { $0 != .unknown }, id: \.self) { item in
                if store.policy?.frequencies?.contains(item.rawValue) == true {
                    Button(item.label) { draft.frequency = item }
                }
            }
            Button(L10n.text("common.cancel"), role: .cancel) {}
        }
        .sheet(isPresented: $showDays) {
            ScheduleSheet(title: L10n.text("cloud.schedule.monthDayPicker")) {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))]) {
                        ForEach(1...31, id: \.self) { day in
                            Button { draft.dayOfMonth = day; showDays = false } label: {
                                Text(String(day)).frame(width: 44, height: 44)
                                    .background(Circle().fill(day == draft.dayOfMonth ? Color.blue.opacity(0.15) : .clear))
                            }
                        }
                    }
                }
            }
        }
        .sheet(isPresented: $showModels) { modelChoices }
        .sheet(isPresented: $showDates) {
            ScheduleValidity(draft: $draft, now: store.clock?.now ?? Date())
        }
        .sheet(isPresented: $showZone) {
            ScheduleZonePicker(zone: $draft.timeZone, date: ScheduleClock.parse(first) ?? store.clock?.now ?? Date())
        }
        .sheet(isPresented: $showTime) {
            ScheduleTimePicker(value: $draft.localTime)
        }
        .alert(item: $confirmation) { $0.alert }
        .task(id: draft.rule) { await requestPreview() }
        .onChange(of: dialog) { isDialog in
            if !isDialog {
                focus = draft.prompt.isEmpty
                if first == nil { refreshPreview() }
            }
        }
        .onChange(of: cloud.catalog?.catalogVersion) { _ in
            issue = L10n.text("cloud.schedule.catalogChanged")
            refreshPreview()
        }
        .onAppear {
            if UIApplication.shared.applicationState == .active { store.enter(cloud) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            store.enter(cloud)
            refreshPreview()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            store.suspend(privacy: true)
            confirmation = nil
        }
        .onChange(of: store.online) { if $0 { refreshPreview() } }
        .onChange(of: store.receipt?.requestId ?? store.receipt?.commandId) { id in
            if id != nil, submissionID == id, let receipt = store.receipt { close(receipt) }
        }
    }

    private var topBar: some View {
        HStack {
            LobsterNavigationBackButton(action: back)
            Text(dialog ? L10n.text("cloud.schedule.dialog") : (editing == nil ? L10n.text("cloud.schedule.new") : L10n.text("cloud.schedule.edit")))
                .lobsterFont(size: 17, weight: .semibold)
            Spacer(minLength: 4)
            if !dialog && editing == nil {
                Button(L10n.text("cloud.schedule.dialog")) {
                    replacing = true
                    phrase = draft.original ?? draft.prompt
                    dialog = true
                }.frame(minHeight: 44).disabled(pending != nil)
            }
        }.padding(.horizontal, 16).padding(.vertical, 6)
    }

    private var taskFields: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let original = draft.original {
                Text(L10n.text("cloud.schedule.original", original)).lobsterFont(size: 14).foregroundColor(.secondary)
            }
            Text(L10n.text("cloud.schedule.name")).lobsterFont(size: 15, weight: .medium)
            TextField(draft.suggestedTitle.isEmpty ? L10n.text("cloud.schedule.namePlaceholder") : draft.suggestedTitle, text: $draft.title)
                .frame(minHeight: 44).accessibilityIdentifier("schedule.name")
            Divider()
            Text(L10n.text("cloud.schedule.prompt")).lobsterFont(size: 15, weight: .medium)
            promptEditor
                .focused($focus)
                .frame(minHeight: 108)
                .overlay(alignment: .topLeading) {
                    if draft.prompt.isEmpty {
                        Text(L10n.text("cloud.schedule.promptPlaceholder"))
                            .foregroundColor(Color(uiColor: .placeholderText))
                            .padding(.horizontal, 5).padding(.top, 8)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
                .accessibilityIdentifier("schedule.prompt")
                .accessibilityLabel(Text(L10n.text("cloud.schedule.prompt")))
                .accessibilityHint(Text(L10n.text("cloud.schedule.promptPlaceholder")))
            Button { showModels = true } label: {
                HStack {
                    Image(systemName: "sparkles")
                    Text(selected?.scheduleLabel ?? draft.model?.displayName ?? L10n.text("cloud.schedule.selectModel"))
                    Image(systemName: "chevron.down").font(.caption)
                }.frame(minHeight: 44)
            }.foregroundColor(.primary)
            if let error = draft.validation(policy: store.policy, mode: store.mode),
               !draft.prompt.isEmpty || selected == nil {
                Text(error).lobsterFont(size: 14).foregroundColor(LobsterTheme.Colors.catalogWarning)
            }
        }.scheduleCard()
    }

    @ViewBuilder private var promptEditor: some View {
        let editor = TextEditor(text: $draft.prompt)
        if #available(iOS 16.0, *) {
            editor.scrollContentBackground(.hidden)
        } else {
            editor.cornerRadius(10)
        }
    }

    private var modelChoices: some View {
        ScheduleSheet(title: L10n.text("cloud.schedule.model")) {
            ScrollView {
                CloudModelPickerRows(models: store.mode?.models ?? [], unavailable: store.mode?.unavailablePresets ?? []) { model in
                    CloudModelChoice(title: model.displayName, icon: model.iconIdentity,
                                     pricing: ModelPickerPricing(limitedFree: false, subscriptionPriority: false, multiplier: model.costMultiplier),
                                     selected: selected == model) {
                        draft.model = model
                        showModels = false
                    }
                }
            }
        }
    }

    private var period: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.text("cloud.schedule.period")).lobsterFont(size: 17, weight: .semibold)
            choice(L10n.text("cloud.schedule.repeat"), draft.frequency.label) { showRepeats = true }.disabled(rangeLocked)
            if draft.frequency == .weekly {
                weekdays
                if draft.weekdays == Set(1...5) { Text(L10n.text("cloud.schedule.weekdays")).lobsterFont(size: 13).foregroundColor(.secondary) }
                if draft.weekdays.isEmpty { Text(L10n.text("cloud.schedule.chooseDays")).foregroundColor(.secondary) }
            } else if draft.frequency == .monthly {
                choice(L10n.text("cloud.schedule.date"), L10n.text("cloud.schedule.monthDay", draft.dayOfMonth)) { showDays = true }
                if draft.dayOfMonth > 28 { Text(L10n.text("cloud.schedule.missingDay")).lobsterFont(size: 13).foregroundColor(.secondary) }
            } else if draft.frequency == .once {
                ScheduleDatePicker(label: L10n.text("cloud.schedule.date"), value: $draft.date)
            }
            Divider()
            choice(L10n.text("cloud.schedule.time"), draft.localTime.isEmpty ? L10n.text("cloud.schedule.choose") : draft.localTime) { showTime = true }
            if editing != nil {
                choice(L10n.text("cloud.schedule.zone"), draft.timeZone) { showZone = true }
            }
            if draft.frequency != .once && (canChangeDates || draft.startDate != nil) {
                choice(L10n.text("cloud.schedule.validity"), draft.startDate.map { $0 + " – " + (draft.endDate ?? "") } ?? L10n.text("cloud.schedule.forever")) {
                    showDates = true
                }.disabled(!canChangeDates)
            }
        }.scheduleCard()
    }

    private var weekdays: some View {
        let wrapped = sizeCategory.isAccessibilityCategory || weekdayWidth < 308
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: wrapped ? 102 : 44, maximum: wrapped ? 184 : 60), spacing: 0)], spacing: 3) {
            ForEach(1...7, id: \.self) { day in
                let selected = draft.weekdays.contains(day)
                Button {
                    if selected { draft.weekdays.remove(day) } else { draft.weekdays.insert(day) }
                } label: {
                    Text(ScheduleRule.weekday(day, long: wrapped))
                        .lobsterFont(size: 13, weight: .medium).minimumScaleFactor(0.8)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundColor(selected ? .blue : .primary)
                        .background(Capsule().fill(selected ? Color.blue.opacity(0.12) : .clear))
                }
                .accessibilityLabel(Text(ScheduleRule.weekday(day, long: true)))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }.background(GeometryReader { proxy in
            Color.clear.onAppear { weekdayWidth = proxy.size.width }
                .onChange(of: proxy.size.width) { weekdayWidth = $0 }
        })
    }

    private func choice(_ title: String, _ value: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Text(title)
                Spacer()
                Text(value).foregroundColor(.secondary).multilineTextAlignment(.trailing)
                Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private func previewDetails(_ data: SchedulePreview) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if data.fireTimes.count > 1 {
                DisclosureGroup(L10n.text("cloud.schedule.upcoming"), isExpanded: $showMore) {
                    ForEach(data.fireTimes.prefix(3), id: \.self) { value in
                        Text(ScheduleClock.display(value, zone: draft.timeZone)).padding(.vertical, 5)
                    }
                }
            }
            if data.warnings.contains("MISSING_MONTH_DAY") { Text(L10n.text("cloud.schedule.missingDay")) }
            if data.warnings.contains("DST_GAP") { Text(L10n.text("cloud.schedule.dstGap")) }
            if data.warnings.contains("DST_OVERLAP") { Text(L10n.text("cloud.schedule.dstOverlap")) }
        }.lobsterFont(size: 14).scheduleCard()
    }

    @ViewBuilder private func changed(_ latest: CloudSchedule) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.text("cloud.schedule.conflict")).lobsterFont(size: 16, weight: .semibold)
            Text(latest.title + " · " + latest.rule.summary)
            Text(latest.prompt ?? "").lineLimit(4)
            Button(L10n.text("common.reload")) {
                guard let now = store.clock?.now, let original = ScheduleDraft(detail: latest, now: now, copying: false) else { return }
                draft = original
                rebase(latest)
            }
            Button(L10n.text("cloud.schedule.keepDraft")) { rebase(latest) }
        }.scheduleCard()
    }

    private func rebase(_ latest: CloudSchedule) {
        editing = latest
        conflict = nil
        issue = nil
        refreshPreview()
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let pending {
                SchedulePendingView(store: store, intent: pending)
            } else {
                if let issue { Text(issue).foregroundColor(LobsterTheme.Colors.catalogWarning) }
                if let first {
                    Text(L10n.text("cloud.schedule.next", ScheduleClock.display(first, zone: draft.timeZone)))
                        .lobsterFont(size: 14, weight: .medium)
                } else if let issue = previewIssue {
                    Button(issue + " · " + L10n.text("common.retry")) { refreshPreview() }
                        .multilineTextAlignment(.leading).frame(minHeight: 44)
                } else if draft.rule == nil {
                    if draft.localTime.isEmpty {
                        Text(draft.timeIssue ?? L10n.text("cloud.schedule.chooseTime"))
                    } else if draft.frequency == .weekly && draft.weekdays.isEmpty {
                        Text(L10n.text("cloud.schedule.chooseDays"))
                    } else {
                        Text(L10n.text("cloud.schedule.invalidTime"))
                    }
                } else { Text(L10n.text("cloud.schedule.calculating")) }
                if editing?.status == .paused || editing?.status == .blocked { Text(L10n.text("cloud.schedule.remainsPaused")) }
                Text(L10n.text("cloud.schedule.cost", store.space)).foregroundColor(.secondary)
                Button(action: save) { Text(submitLabel).schedulePrimary() }
                    .opacity(ready ? 1 : 0.4).disabled(!ready)
                    .accessibilityIdentifier("schedule.submit")
            }
        }
        .lobsterFont(size: 13)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(LobsterTheme.Colors.elevatedSurface.ignoresSafeArea(edges: .bottom))
    }

    private func back() {
        if dialog { exitDialog(); return }
        guard pending == nil, draft != route.draft else { close(nil); return }
        confirmation = ScheduleConfirmation(title: L10n.text("cloud.schedule.discard"), message: L10n.text("cloud.schedule.discardMessage"),
                                            action: L10n.text("cloud.schedule.discardAction"), destructive: true) { close(nil) }
    }

    private func exitDialog() {
        if replacing { dialog = false }
        else { close(nil) }
    }

    private func parse(_ text: String) {
        guard let now = store.clock?.now else { return }
        var parsed = draft
        parsed.parse(text, now: now)
        let apply = { draft = parsed; dialog = false }
        if replacing {
            var message = (parsed.rule?.summary ?? parsed.timeIssue ?? "") + "\n" + parsed.prompt
            if parsed.frequency == .once && draft.startDate != nil { message += "\n" + L10n.text("cloud.schedule.removeRange") }
            confirmation = ScheduleConfirmation(title: L10n.text("cloud.schedule.replace"), message: message, action: L10n.text("cloud.schedule.useDraft"), confirm: apply)
        } else { apply() }
    }

    private func refreshPreview() { Task { await requestPreview() } }

    @MainActor private func requestPreview() async {
        let token = UUID()
        previewID = token
        // Keep the expanded preview's height while refreshing, never its authorization.
        previewRule = nil
        previewClock = nil
        previewIssue = nil
        guard !dialog, let rule = draft.rule else { preview = nil; return }
        do { try await Task.sleep(nanoseconds: 300_000_000) } catch { return }
        guard token == previewID && draft.rule == rule else { return }
        store.preview(rule) { result in
            guard token == previewID && draft.rule == rule else { return }
            switch result {
            case .success(let response):
                previewClock = ScheduleClock(response.serverNow)
                previewRule = rule
                preview = response
            case .failure(let error): previewIssue = error.scheduleMessage
            }
        }
    }

    private func save() {
        guard ready, let first, let next = ScheduleClock.parse(first), let clock = previewClock,
              let selected, let version = store.catalog?.catalogVersion else { return }
        guard next > clock.now else { issue = L10n.text("cloud.schedule.previewChanged"); refreshPreview(); return }
        var command = ScheduleCommand()
        command.title = draft.effectiveTitle
        command.prompt = draft.prompt
        command.rule = draft.rule
        command.confirmedNextFireAt = first
        command.model = CloudTurnRequest.Model(modelRef: selected.modelRef, version: selected.version)
        command.catalogVersion = version
        let intent = ScheduleIntent(operation: editing == nil ? .create : .update, target: editing, command: command)
        submissionID = intent.id
        issue = nil
        store.send(intent) { result in
            guard case .failure(let error) = result else { return }
            issue = store.locked(editing?.id) ? nil : error.scheduleMessage
            switch error {
            case .server(_,48030,_,_): refreshPreview()
            case .server(_,48014,_,_), .server(_,48031,_,_):
                if let id = editing?.id {
                    store.getDetail(id) { value in
                        guard case .success(let latest) = value else { return }
                        conflict = latest
                    }
                }
            default: break
            }
        }
    }
}

private struct ScheduleDialog: View {
    @Binding var text: String
    let cancel: () -> Void
    let generate: (String) -> Void
    @State private var voice = VoiceInputController()
    @State private var replace: String?
    @State private var attachments: [HomeAttachment] = []

    var body: some View {
        VStack(spacing: 12) {
            ScrollView {
                VStack(spacing: 12) {
                    ForEach([L10n.text("cloud.schedule.example1"), L10n.text("cloud.schedule.example2"), L10n.text("cloud.schedule.example3")], id: \.self) { value in
                        Button {
                            if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { text = value }
                            else { replace = value }
                        } label: {
                            HStack {
                                Text(value).multilineTextAlignment(.leading)
                                Spacer()
                                Image(systemName: "arrow.down.left")
                            }.scheduleCard()
                        }.buttonStyle(.plain)
                    }
                }
            }
            Text(L10n.text("cloud.schedule.draftHint")).lobsterFont(size: 13).foregroundColor(.secondary)
            TaskComposer(draft: $text, placeholder: L10n.text("cloud.schedule.dialogPlaceholder"), voiceInput: voice, attachments: $attachments,
                         canSend: true, canStartVoiceInput: true, onEditingEnded: {}, toggleAttachmentMenu: {},
                         submitRemoteTask: { _,_,_ in false }, stopControl: nil,
                         draftSubmission: { value in
                             guard !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
                             voice.cancel()
                             generate(value)
                             return true
                         }, showsAttachmentButton: false,
                         contextHeader: AnyView(
                            Button { voice.cancel(); cancel() } label: {
                                HStack { LobsterIcon(.activitySchedule, size: 16); Text(L10n.text("cloud.schedule.title")); Image(systemName: "xmark") }
                                    .lobsterFont(size: 14).padding(.horizontal, 12).frame(minHeight: 44)
                                    .background(Capsule().fill(Color.secondary.opacity(0.1)))
                            }.foregroundColor(.primary).accessibilityLabel(Text(L10n.text("cloud.schedule.removeTag")))
                         ))
        }
        .padding(16)
        .onDisappear { voice.cancel() }
        .alert(L10n.text("cloud.schedule.replaceText"), isPresented: Binding(get: { replace != nil }, set: { if !$0 { replace = nil } })) {
            Button(L10n.text("cloud.schedule.replaceAction")) { if let replace { text = replace } }
            Button(L10n.text("common.cancel"), role: .cancel) {}
        }
    }
}

private struct ScheduleSheet<Content: View>: View {
    let title: String
    @ViewBuilder let content: () -> Content
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack {
            HStack {
                Text(title).lobsterFont(size: 18, weight: .semibold)
                Spacer()
                Button(L10n.text("common.cancel")) { dismiss() }.frame(minHeight: 44)
            }
            content()
            Spacer(minLength: 0)
        }.padding(16).lobsterDuoPageInset()
    }
}

private struct ScheduleZonePicker: View {
    @Binding var zone: String
    let date: Date
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    var body: some View {
        ScheduleSheet(title: L10n.text("cloud.schedule.zone")) {
            TextField(L10n.text("cloud.schedule.searchZone"), text: $search).textFieldStyle(.roundedBorder)
            List((["UTC"] + TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") }).filter { (search.isEmpty || label($0).localizedCaseInsensitiveContains(search)) }, id: \.self) { id in
                Button { zone = id; dismiss() } label: {
                    HStack { Text(label(id)); Spacer(); if zone == id { Image(systemName: "checkmark") } }
                }
            }.listStyle(.plain)
        }
    }

    private func label(_ name: String) -> String {
        guard let value = TimeZone(identifier: name) else { return name }
        let minutes = value.secondsFromGMT(for: date) / 60
        let offset = String(format: "UTC%@%02d:%02d", minutes < 0 ? "−" : "+", abs(minutes)/60, abs(minutes)%60)
        return name + " · " + offset + "\n" + (value.localizedName(for: .generic, locale: L10n.locale) ?? "")
    }
}

private struct ScheduleTimePicker: View {
    @Binding var value: String
    @State private var selection: Date = ScheduleDraft.format("HH:mm").date(from: "09:00")!
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ScheduleSheet(title: L10n.text("cloud.schedule.time")) {
            DatePicker(L10n.text("cloud.schedule.time"), selection: $selection, displayedComponents: .hourAndMinute)
                .datePickerStyle(.wheel).labelsHidden().environment(\.timeZone, ScheduleDraft.gmt)
            Button { value = ScheduleDraft.format("HH:mm").string(from: selection); dismiss() } label: {
                Text(L10n.text("common.done")).schedulePrimary()
            }
        }.onAppear { if let time = ScheduleDraft.format("HH:mm").date(from: value) { selection = time } }
    }
}

private struct ScheduleDatePicker: View {
    let label: String
    @Binding var value: String
    private let format = ScheduleDraft.format("yyyy-MM-dd")

    var body: some View {
        DatePicker(label, selection: Binding(get: { format.date(from: value) ?? Date() },
                                            set: { value = format.string(from: $0) }), displayedComponents: .date)
            .environment(\.calendar, Calendar(identifier: .gregorian))
            .environment(\.timeZone, ScheduleDraft.gmt)
            .frame(minHeight: 44)
    }
}

private struct ScheduleValidity: View {
    @Binding var draft: ScheduleDraft
    @State private var custom = false
    @State private var start = ""
    @State private var end = ""
    let now: Date
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        ScheduleSheet(title: L10n.text("cloud.schedule.validity")) {
            Picker(L10n.text("cloud.schedule.validity"), selection: $custom) {
                Text(L10n.text("cloud.schedule.forever")).tag(false)
                Text(L10n.text("cloud.schedule.customRange")).tag(true)
            }.pickerStyle(.segmented)
            if custom {
                ScheduleDatePicker(label: L10n.text("cloud.schedule.start"), value: $start)
                ScheduleDatePicker(label: L10n.text("cloud.schedule.end"), value: $end)
                Text(L10n.text("cloud.schedule.inclusive")).foregroundColor(.secondary)
                if end < start { Text(L10n.text("cloud.schedule.invalidRange")).foregroundColor(.red) }
            }
            Button {
                draft.startDate = custom ? start : nil
                draft.endDate = custom ? end : nil
                dismiss()
            } label: { Text(L10n.text("common.done")).schedulePrimary() }.disabled(custom && end < start)
        }.onAppear {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: draft.timeZone) ?? .current
            let format = ScheduleDraft.format("yyyy-MM-dd", zone: calendar.timeZone)
            custom = draft.startDate != nil
            start = draft.startDate ?? format.string(from: now)
            end = draft.endDate ?? format.string(from: calendar.date(byAdding: .day, value: 7, to: now) ?? now)
        }
    }
}
