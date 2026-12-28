import SwiftUI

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
    @StateObject private var chat: ScheduleChat
    @State private var didSubmitSeed = false
    @State private var preview: SchedulePreview?
    @State private var previewRule: ScheduleRule?
    @State private var previewClock: ScheduleClock?
    @State private var previewIssue: RemoteAPIError?
    @State private var issue: String?
    @State private var previewID = UUID()
    @State private var submissionID: String?
    @State private var picker: SchedulePicker?
    @State private var weekdayWidth: CGFloat = 320
    @State private var showMore = false
    @State private var confirmation: ScheduleConfirmation?
    @FocusState private var focus: ScheduleDraft.Field?
    @Environment(\.sizeCategory) private var sizeCategory

    init(store: CloudScheduleStore, cloud: CloudWorkspace, route: ScheduleEditorRoute, close: @escaping (ScheduleReceipt?) -> Void) {
        self.store = store
        self.cloud = cloud
        self.route = route
        self.close = close
        _chat = StateObject(wrappedValue: ScheduleChat(store: store))
        _draft = State(initialValue: route.draft)
        _editing = State(initialValue: route.editing)
        _conflict = State(initialValue: route.changed)
        _dialog = State(initialValue: route.seed != nil)
        _phrase = State(initialValue: route.seed ?? "")
    }

    private var selected: CloudCatalog.Model? { store.mode?.scheduleModel(for: draft.model?.modelRef) }
    private var canChangeDates: Bool { store.policy?.supportsDateRange == true }
    private var rangeLocked: Bool { !canChangeDates && draft.startDate != nil }
    private var pending: ScheduleIntent? { store.pending.first { $0.scheduleId == editing?.id } }
    private var fieldIssue: (field: ScheduleDraft.Field, message: String)? {
        draft.validationIssue(policy: store.policy, mode: store.mode)
    }
    private var first: String? {
        guard let rule = draft.rule, previewRule == rule else { return nil }
        return preview?.fireTimes.first
    }
    private var ready: Bool {
        store.allowsActivation && pending == nil && conflict == nil && first != nil &&
            fieldIssue == nil && previewIssue == nil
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
                ScheduleDialog(text: $phrase, chat: chat, cloud: cloud, replacing: replacing,
                               canGenerate: store.clock != nil && !chat.busy, cancel: exitDialog, generate: submitPhrase)
            } else {
                ScrollView {
                    VStack(spacing: 12) {
                        if let conflict { changed(conflict) }
                        taskFields
                        period
                    }
                    .padding(16)
                }
                .disabled(pending != nil)
                .simultaneousGesture(DragGesture(minimumDistance: 12).onChanged { _ in focus = nil })
                footer
            }
        }
        .lobsterDuoPageInset()
        .background(LobsterTheme.Colors.groupedCanvas.ignoresSafeArea())
        .interactiveDismissDisabled()
        .lobsterEdgeSwipeBack(isEnabled: picker == nil, action: back)
        .schedulePanel(isPresented: picker != nil, title: picker?.title, dismiss: dismissPicker) {
            pickerContent
        }
        .tint(LobsterTheme.Colors.primaryText)
        .alert(item: $confirmation) { $0.alert }
        .task(id: draft.rule) { await requestPreview() }
        .onChange(of: dialog) { isDialog in
            if !isDialog {
                focus = draft.prompt.isEmpty ? .prompt : nil
                if first == nil { refreshPreview() }
            }
        }
        .onChange(of: cloud.catalog?.catalogVersion) { _ in refreshPreview() }
        .onAppear {
            guard UIApplication.shared.applicationState == .active else { return }
            if !store.visible { store.enter(cloud) }
            if route.autoSubmit && !didSubmitSeed {
                didSubmitSeed = true
                submitPhrase(phrase)
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            store.enter(cloud)
            refreshPreview()
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didEnterBackgroundNotification)) { _ in
            didSubmitSeed = true
            chat.leave()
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
            if dialog { Spacer(minLength: 4) }
            Text(dialog ? L10n.text("cloud.schedule.dialog") : (editing == nil ? L10n.text("cloud.schedule.new") : L10n.text("cloud.schedule.edit")))
                .lobsterFont(size: 17, weight: .semibold)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 4)
            if dialog {
                Color.clear.frame(width: LobsterTheme.Metrics.iconButton, height: 1)
            } else if editing == nil {
                Button {
                    replacing = true
                    phrase = draft.original ?? draft.prompt
                    dialog = true
                } label: {
                    Text(L10n.text("cloud.schedule.dialog"))
                        .lobsterFont(size: 15, weight: .medium)
                        .padding(.horizontal, 12).padding(.vertical, 7)
                        .background(Capsule().fill(Color.secondary.opacity(0.09)))
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain).disabled(pending != nil)
            }
        }.padding(.horizontal, 16).padding(.vertical, 6)
    }

    private var taskFields: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let original = draft.original {
                Text(L10n.text("cloud.schedule.original", original)).lobsterFont(size: 14).foregroundColor(.secondary)
            }
            Text(L10n.text("cloud.schedule.name")).lobsterFont(size: 15, weight: .medium)
            TextField(draft.suggestedTitle.isEmpty ? L10n.text("cloud.schedule.namePlaceholder") : draft.suggestedTitle, text: $draft.title)
                .focused($focus, equals: .name)
                .submitLabel(.next)
                .onSubmit { focus = .prompt }
                .frame(minHeight: 44).accessibilityIdentifier("schedule.name")
            Divider()
            Text(L10n.text("cloud.schedule.prompt")).lobsterFont(size: 15, weight: .medium)
            promptEditor
                .focused($focus, equals: .prompt)
                .frame(minHeight: 88)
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
            Button { present(.model) } label: {
                HStack {
                    Image(systemName: "sparkles")
                    Text(draft.model?.scheduleLabel(in: store.mode) ?? L10n.text("cloud.schedule.selectModel"))
                    Image(systemName: "chevron.down").font(.caption).foregroundColor(.secondary)
                }
                .lobsterFont(size: 15, weight: .medium)
                .padding(.horizontal, 12).padding(.vertical, 7)
                .background(Capsule().fill(Color.secondary.opacity(0.09)))
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("schedule.model")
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

    private func present(_ next: SchedulePicker) {
        focus = nil
        picker = next
    }

    private func dismissPicker() { picker = nil }

    @ViewBuilder private var pickerContent: some View {
        switch picker {
        case .frequency:
            SchedulePanelScroll {
                ForEach(ScheduleFrequency.allCases.filter { $0 != .unknown }, id: \.self) { item in
                    if store.policy?.frequencies?.contains(item.rawValue) == true {
                        let chosen = draft.frequency == item
                        Button {
                            draft.frequency = item
                            dismissPicker()
                        } label: {
                            HStack {
                                Text(item.label).lobsterFont(size: 17, weight: chosen ? .semibold : .regular)
                                Spacer()
                                if chosen { Image(systemName: "checkmark").font(.body.weight(.semibold)) }
                            }
                            .padding(.horizontal, 16).frame(minHeight: 52)
                            .background(RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Color.secondary.opacity(chosen ? 0.12 : 0)))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                        .accessibilityIdentifier("schedule.frequency." + item.rawValue)
                    }
                }
            }.padding(.horizontal, 12)
        case .monthDay:
            SchedulePanelScroll {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 0)], spacing: 4) {
                    ForEach(1...31, id: \.self) { day in
                        let chosen = day == draft.dayOfMonth
                        Button {
                            draft.dayOfMonth = day
                            dismissPicker()
                        } label: {
                            Text(String(day)).lobsterFont(size: 16, weight: .medium)
                                .foregroundColor(chosen ? LobsterTheme.Colors.canvas : .primary)
                                .frame(minWidth: 44, minHeight: 44)
                                .background(Circle().fill(chosen ? LobsterTheme.Colors.primaryText : .clear))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                        .accessibilityIdentifier("schedule.day.\(day)")
                    }
                }.padding(.vertical, 8)
            }.padding(.horizontal, 16)
        case .model:
            SchedulePanelScroll {
                CloudModelPickerRows(models: store.mode?.models ?? [], unavailable: store.mode?.unavailablePresets ?? []) { model in
                    CloudModelChoice(title: model.displayName, icon: model.iconIdentity,
                                     pricing: ModelPickerPricing(limitedFree: false, subscriptionPriority: false, multiplier: model.costMultiplier),
                                     selected: selected == model) {
                        draft.model = model
                        dismissPicker()
                    }
                }
            }
        case .time:
            ScheduleWheelPicker(value: $draft.localTime, time: true, dismiss: dismissPicker)
        case .date:
            ScheduleWheelPicker(value: $draft.date, time: false,
                                minimum: store.clock.flatMap { draft.firstSelectableDate(now: $0.now) }, dismiss: dismissPicker)
        case .validity:
            ScheduleValidity(draft: $draft, now: store.clock?.now ?? Date(), dismiss: dismissPicker)
        case .zone:
            ScheduleZonePicker(zone: $draft.timeZone, date: ScheduleClock.parse(first) ?? store.clock?.now ?? Date(),
                               dismiss: dismissPicker)
        case nil:
            EmptyView()
        }
    }

    private var period: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(L10n.text("cloud.schedule.period")).lobsterFont(size: 17, weight: .semibold)
            choice(.frequency, draft.frequency.label).disabled(rangeLocked)
            if draft.frequency == .weekly {
                HStack(spacing: 10) {
                    weekPreset(Set(1...5), label: L10n.text("cloud.schedule.weekdays"), id: "schedule.weekdays")
                    weekPreset([6, 7], label: L10n.text("cloud.schedule.weekend"), id: "schedule.weekend")
                }
                weekdays
            } else if draft.frequency == .monthly {
                choice(.monthDay, L10n.text("cloud.schedule.monthDay", draft.dayOfMonth))
                if draft.dayOfMonth > 28 { Text(L10n.text("cloud.schedule.missingDay")).lobsterFont(size: 13).foregroundColor(.secondary) }
            } else if draft.frequency == .once {
                choice(.date, draft.date)
            }
            Divider()
            choice(.time, draft.localTime.isEmpty ? L10n.text("cloud.schedule.choose") : draft.localTime)
            if editing != nil {
                choice(.zone, draft.timeZone)
            }
            if draft.frequency != .once && (canChangeDates || draft.startDate != nil) {
                Divider()
                choice(.validity, draft.startDate.map { $0 + " – " + (draft.endDate ?? "") } ?? L10n.text("cloud.schedule.forever"))
                    .disabled(!canChangeDates)
            }
            if let data = preview, draft.rule != nil, previewIssue == nil,
               data.fireTimes.count > 1 || data.warnings.contains("DST_GAP") || data.warnings.contains("DST_OVERLAP") {
                Divider()
                previewDetails(data)
                    .redacted(reason: first == nil ? .placeholder : [])
                    .disabled(first == nil)
                    .accessibilityHidden(first == nil)
            }
        }.scheduleCard()
    }

    private func weekPreset(_ days: Set<Int>, label: String, id: String) -> some View {
        let chosen = draft.weekdays == days
        return Button { draft.weekdays = days } label: {
            HStack(spacing: 4) {
                if chosen { Image(systemName: "checkmark").font(.caption.weight(.semibold)) }
                Text(label)
            }
            .lobsterFont(size: 14, weight: chosen ? .semibold : .regular)
            .frame(maxWidth: .infinity, minHeight: 34)
            .background(Capsule().fill(Color.secondary.opacity(chosen ? 0.16 : 0.07)))
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
        .accessibilityIdentifier(id)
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
                        .foregroundColor(selected ? LobsterTheme.Colors.canvas : .primary)
                        .background(Capsule().fill(selected ? LobsterTheme.Colors.primaryText : Color.secondary.opacity(0.08))
                            .padding(3))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(ScheduleRule.weekday(day, long: true)))
                .accessibilityAddTraits(selected ? .isSelected : [])
                .accessibilityIdentifier("schedule.weekday.\(day)")
            }
        }.background(GeometryReader { proxy in
            Color.clear.onAppear { weekdayWidth = proxy.size.width }
                .onChange(of: proxy.size.width) { weekdayWidth = $0 }
        })
    }

    private func choice(_ field: SchedulePicker, _ value: String) -> some View {
        Button { present(field) } label: {
            HStack(spacing: 8) {
                Text(field.label).layoutPriority(1)
                Spacer(minLength: 4)
                Text(value).foregroundColor(.secondary).multilineTextAlignment(.trailing)
                Image(systemName: "chevron.right").font(.caption).foregroundColor(.secondary)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(field.identifier)
    }

    private func previewDetails(_ data: SchedulePreview) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if data.fireTimes.count > 1 {
                Button { showMore.toggle() } label: {
                    HStack {
                        Text(L10n.text("cloud.schedule.upcoming"))
                        Spacer()
                        Image(systemName: showMore ? "chevron.up" : "chevron.down").font(.caption)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundColor(.secondary)
                .accessibilityIdentifier("schedule.upcoming")
                .accessibilityHint(Text(L10n.text(showMore ? "cloud.schedule.collapse" : "cloud.schedule.expand")))
                if showMore {
                    ForEach(data.fireTimes.prefix(3), id: \.self) { value in
                        Text(ScheduleClock.display(value, zone: draft.timeZone)).monospacedDigit().padding(.vertical, 5)
                    }
                }
            }
            if data.warnings.contains("DST_GAP") { Text(L10n.text("cloud.schedule.dstGap")) }
            if data.warnings.contains("DST_OVERLAP") { Text(L10n.text("cloud.schedule.dstOverlap")) }
        }.lobsterFont(size: 14)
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

    private func fixField(_ field: ScheduleDraft.Field) {
        if field == .model { present(.model) }
        else { focus = field }
    }

    private func fixButton(_ text: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Text(text).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundColor(LobsterTheme.Colors.catalogWarning)
    }

    @ViewBuilder private var previewStatus: some View {
        if let first {
            Button { present(.time) } label: {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Image(systemName: "clock")
                        Text(L10n.text("cloud.schedule.next", ScheduleClock.display(first, zone: draft.timeZone)))
                            .lobsterFont(size: 14, weight: .medium)
                        Spacer(minLength: 0)
                        Image(systemName: "pencil").font(.body).foregroundColor(.secondary)
                    }
                    Text(L10n.text("cloud.schedule.cost", store.space)).foregroundColor(.secondary)
                }
                .multilineTextAlignment(.leading).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(Text(L10n.text("cloud.schedule.pickTime")))
            .accessibilityIdentifier("schedule.nextTime")
        } else if let previewIssue {
            switch previewIssue {
            case .server(_,48013,_,_), .server(_,48024,_,_):
                fixButton(previewIssue.scheduleMessage) {
                    if draft.frequency == .once { present(.date) }
                    else if canChangeDates && draft.startDate != nil { present(.validity) }
                    else { present(.time) }
                }
            default:
                Button(previewIssue.scheduleMessage + " · " + L10n.text("common.retry")) { refreshPreview() }
                    .multilineTextAlignment(.leading).frame(minHeight: 44)
            }
        } else if draft.localTime.isEmpty {
            fixButton(draft.timeIssue ?? L10n.text("cloud.schedule.chooseTime")) { present(.time) }
                .accessibilityIdentifier("schedule.chooseTime")
        } else if draft.frequency == .weekly && draft.weekdays.isEmpty {
            Text(L10n.text("cloud.schedule.chooseDays")).foregroundColor(LobsterTheme.Colors.catalogWarning)
        } else if draft.rule == nil {
            Text(L10n.text("cloud.schedule.invalidTime"))
        } else {
            Text(L10n.text("cloud.schedule.calculating")).frame(minHeight: 44)
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 5) {
            if let pending {
                SchedulePendingView(store: store, intent: pending)
            } else {
                if let issue { Text(issue).foregroundColor(LobsterTheme.Colors.catalogWarning) }
                previewStatus
                if let fieldIssue, fieldIssue.field != .prompt || !draft.prompt.isEmpty || !draft.title.isEmpty {
                    fixButton(fieldIssue.message) { fixField(fieldIssue.field) }
                        .accessibilityIdentifier("schedule.fixField")
                }
                if editing?.status == .paused || editing?.status == .blocked { Text(L10n.text("cloud.schedule.remainsPaused")) }
                Button(action: save) { Text(submitLabel).schedulePrimary() }
                    .opacity(ready ? 1 : 0.4).disabled(!ready)
                    .accessibilityIdentifier("schedule.submit")
            }
        }
        .lobsterFont(size: 13)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(LobsterTheme.Colors.elevatedSurface.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Divider() }
    }

    private func back() {
        if dialog { exitDialog(); return }
        guard pending == nil, draft != route.draft else { close(nil); return }
        confirmDiscard { close(nil) }
    }

    private func confirmDiscard(_ discard: @escaping () -> Void) {
        confirmation = ScheduleConfirmation(title: L10n.text("cloud.schedule.discard"), message: L10n.text("cloud.schedule.discardMessage"),
                                            action: L10n.text("cloud.schedule.discardAction"), destructive: true, confirm: discard)
    }

    private func exitDialog() {
        let initial = replacing ? (draft.original ?? draft.prompt) : (route.seed ?? "")
        let leave = {
            if replacing { dialog = false }
            else { chat.leave(); close(nil) }
        }
        if phrase != initial && !phrase.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            confirmDiscard(leave)
        } else { leave() }
    }

    private func submitPhrase(_ text: String) {
        if !replacing {
            phrase = ""
            chat.submit(text, cloud: cloud)
            return
        }
        guard let now = store.clock?.now else { return }
        var parsed = draft
        parsed.parse(text, now: now)
        let apply = { draft = parsed; dialog = false }
        var message = (parsed.rule?.summary ?? parsed.timeIssue ?? "") + "\n" + parsed.prompt
        if parsed.frequency == .once && draft.startDate != nil { message += "\n" + L10n.text("cloud.schedule.removeRange") }
        confirmation = ScheduleConfirmation(title: L10n.text("cloud.schedule.replace"), message: message, action: L10n.text("cloud.schedule.useDraft"), confirm: apply)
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
            case .failure(let error): previewIssue = error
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
    @ObservedObject var chat: ScheduleChat
    @ObservedObject var cloud: CloudWorkspace
    let replacing: Bool
    let canGenerate: Bool
    let cancel: () -> Void
    let generate: (String) -> Void
    @State private var voice = VoiceInputController()
    @State private var replace: String?
    @State private var attachments: [HomeAttachment] = []
    @State private var focusRequest = 0

    var body: some View {
        VStack(spacing: 8) {
            if chat.active && !replacing {
                GeometryReader { geometry in
                    ScrollViewReader { proxy in
                        ScrollView {
                            ScheduleChatTranscript(chat: chat, cloud: cloud)
                                .frame(minHeight: max(0, geometry.size.height - 32), alignment: .bottom)
                                .padding(.horizontal, 16).padding(.top, 12)
                            Color.clear.frame(height: 1).id("schedule.chat.end")
                        }
                        .onChange(of: chat.revision) { _ in proxy.scrollTo("schedule.chat.end", anchor: .bottom) }
                        .simultaneousGesture(DragGesture(minimumDistance: 12).onChanged { _ in dismissConversationKeyboard() })
                    }
                }
            } else { suggestions }
            TaskComposer(
                draft: $text, placeholder: L10n.text("cloud.schedule.dialogPlaceholder"),
                voiceInput: voice, attachments: $attachments, canSend: canGenerate, canStartVoiceInput: true,
                onEditingEnded: {}, toggleAttachmentMenu: {}, submitRemoteTask: { _,_,_ in false }, stopControl: nil,
                draftAction: .init(tag: AnyView(tag), title: L10n.text(replacing ? "cloud.schedule.generate" : "cloud.schedule.chat.send")) { value in
                    guard canGenerate, !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
                    voice.cancel()
                    generate(value)
                    return true
                },
                showsAttachmentButton: false, focusRequestToken: focusRequest
            )
            Text(L10n.text(replacing ? "cloud.schedule.draftHint" : "cloud.schedule.chat.hint"))
                .lobsterFont(size: 12)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
        }
        .padding(.bottom, 6)
        .frame(maxWidth: LobsterTheme.Metrics.contentWidth)
        .onDisappear { voice.cancel() }
        .alert(L10n.text("cloud.schedule.replaceText"), isPresented: Binding(get: { replace != nil }, set: { if !$0 { replace = nil } })) {
            Button(L10n.text("cloud.schedule.replaceAction")) { if let replace { fill(replace) } }
            Button(L10n.text("common.cancel"), role: .cancel) {}
        }
    }

    private var tag: some View {
        Button {
            voice.cancel()
            cancel()
        } label: {
            HStack(spacing: 5) {
                LobsterIcon(.activitySchedule, size: 16)
                Text(L10n.text("cloud.schedule.title")).lobsterFont(size: 14, weight: .medium)
                LobsterIcon(.close, size: 14)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Capsule().fill(LobsterTheme.Colors.primaryText.opacity(0.1)))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(L10n.text("cloud.schedule.removeTag")))
        .accessibilityIdentifier("schedule.dialog.tag")
    }

    private var suggestions: some View {
        GeometryReader { proxy in
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 10) {
                    if proxy.size.height >= 240 {
                        Text(L10n.text("cloud.schedule.dialogHeading"))
                            .lobsterFont(size: 24, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .padding(.bottom, 10)
                            .accessibilityAddTraits(.isHeader)
                    }
                    example(L10n.text("cloud.schedule.example1"), icon: "newspaper", tint: LobsterTheme.Colors.recommendationBlue)
                    example(L10n.text("cloud.schedule.example2"), icon: "film", tint: LobsterTheme.Colors.recommendationGreen)
                    example(L10n.text("cloud.schedule.example3"), icon: "globe", tint: LobsterTheme.Colors.recommendationViolet)
                }
                .padding(.horizontal, 20).padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .leading)
                .background(Color.clear.contentShape(Rectangle()).onTapGesture { dismissConversationKeyboard() })
            }
        }
    }

    private func example(_ value: String, icon: String, tint: Color) -> some View {
        Button {
            let current = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if current.isEmpty || text == value { fill(value) }
            else { replace = value }
        } label: {
            HStack(spacing: 9) {
                Image(systemName: icon).font(.system(size: 16)).frame(width: 19).foregroundColor(tint)
                Text(value).lobsterFont(size: 15).multilineTextAlignment(.leading)
                    .foregroundColor(LobsterTheme.Colors.primaryText)
                LobsterIcon(.arrowDownLeft, size: 16).foregroundColor(LobsterTheme.Colors.secondaryText)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(minHeight: 46)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(LobsterTheme.Colors.elevatedSurface))
        }
        .buttonStyle(LobsterScalePressStyle())
        .accessibilityLabel(Text(value))
    }

    private func fill(_ value: String) {
        text = value
        focusRequest += 1
    }
}

private enum SchedulePicker: String {
    case frequency = "repeat", monthDay, date, time, validity, zone, model

    var identifier: String { "schedule." + rawValue }

    var label: String {
        switch self {
        case .frequency: return L10n.text("cloud.schedule.repeat")
        case .monthDay, .date: return L10n.text("cloud.schedule.date")
        case .time: return L10n.text("cloud.schedule.time")
        case .validity: return L10n.text("cloud.schedule.validity")
        case .zone: return L10n.text("cloud.schedule.zone")
        case .model: return L10n.text("cloud.schedule.model")
        }
    }

    var title: String {
        switch self {
        case .frequency: return L10n.text("cloud.schedule.pickFrequency")
        case .monthDay: return L10n.text("cloud.schedule.monthDayPicker")
        case .date: return L10n.text("cloud.schedule.pickDate")
        case .time: return L10n.text("cloud.schedule.pickTime")
        case .model: return L10n.source("选择模型")
        default: return label
        }
    }
}

/// Use the content's natural height until the available viewport is full.
struct SchedulePanelScroll<Content: View>: View {
    @ViewBuilder let content: () -> Content
    @State private var height: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if #available(iOS 16.4, *) {
            scroll.scrollBounceBehavior(.basedOnSize, axes: .vertical)
        } else {
            scroll
        }
    }

    private var scroll: some View {
        ScrollView {
            VStack(spacing: 0) { content() }
                .frame(maxWidth: .infinity)
                .background(GeometryReader { proxy in
                    Color.clear.onAppear { height = proxy.size.height }
                        .onChange(of: proxy.size.height) { height = $0 }
                })
        }
        .frame(maxHeight: height ?? 216)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.2), value: height)
    }
}

private struct ScheduleZonePicker: View {
    @Binding var zone: String
    let date: Date
    let dismiss: () -> Void
    @State private var search = ""
    var body: some View {
        TextField(L10n.text("cloud.schedule.searchZone"), text: $search)
            .textFieldStyle(.roundedBorder)
            .padding(.horizontal, 20).padding(.vertical, 8)
        List((["UTC"] + TimeZone.knownTimeZoneIdentifiers.filter { $0.contains("/") }).filter { search.isEmpty || label($0).localizedCaseInsensitiveContains(search) }, id: \.self) { id in
            Button { zone = id; dismiss() } label: {
                HStack { Text(label(id)); Spacer(); if zone == id { Image(systemName: "checkmark") } }
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(zone == id ? .isSelected : [])
            .listRowBackground(LobsterTheme.Colors.modalSurface)
        }.listStyle(.plain)
    }

    private func label(_ name: String) -> String {
        guard let value = TimeZone(identifier: name) else { return name }
        let minutes = value.secondsFromGMT(for: date) / 60
        let offset = String(format: "UTC%@%02d:%02d", minutes < 0 ? "−" : "+", abs(minutes)/60, abs(minutes)%60)
        return name + " · " + offset + "\n" + (value.localizedName(for: .generic, locale: L10n.locale) ?? "")
    }
}

private struct SchedulePickerConfirm: View {
    var enabled = true
    let action: () -> Void

    var body: some View {
        Button(action: action) { Text(L10n.source("确定")).schedulePrimary() }
            .disabled(!enabled).opacity(enabled ? 1 : 0.4)
            .padding(.horizontal, 20).padding(.top, 12)
            .layoutPriority(1)
            .accessibilityIdentifier("schedule.picker.confirm")
    }
}

private struct ScheduleWheel: View {
    let label: String
    @Binding var value: Date
    var time = false
    var minimum: Date = .distantPast

    var body: some View {
        DatePicker(label, selection: $value, in: minimum..., displayedComponents: time ? .hourAndMinute : .date)
            .datePickerStyle(.wheel).labelsHidden()
            // Match the 24-hour time displayed on the schedule, including on 12-hour devices.
            .environment(\.locale, time ? Locale(identifier: L10n.language == .english ? "en_GB" : "zh_CN") : L10n.locale)
            .environment(\.calendar, Calendar(identifier: .gregorian))
            .environment(\.timeZone, ScheduleDraft.gmt)
            .frame(maxWidth: .infinity)
    }
}

private struct ScheduleWheelPicker: View {
    @Binding var value: String
    let time: Bool
    let minimum: Date
    let dismiss: () -> Void
    @State private var selection: Date
    private let format: DateFormatter

    init(value: Binding<String>, time: Bool, minimum: Date? = nil, dismiss: @escaping () -> Void) {
        _value = value
        self.time = time
        self.minimum = minimum ?? .distantPast
        self.dismiss = dismiss
        let formatter = ScheduleDraft.format(time ? "HH:mm" : "yyyy-MM-dd")
        format = formatter
        let initial = time && value.wrappedValue.isEmpty ? "09:00" : value.wrappedValue
        _selection = State(initialValue: max(self.minimum, formatter.date(from: initial) ?? Date()))
    }

    var body: some View {
        SchedulePanelScroll {
            ScheduleWheel(label: time ? SchedulePicker.time.label : SchedulePicker.date.label, value: $selection,
                          time: time, minimum: minimum)
        }
        SchedulePickerConfirm {
            value = format.string(from: selection)
            dismiss()
        }
    }
}

private struct ScheduleValidity: View {
    private enum Boundary { case start, end }
    @Binding var draft: ScheduleDraft
    let dismiss: () -> Void
    @State private var custom: Bool
    @State private var start: Date
    @State private var end: Date
    @State private var editing: Boundary?
    private let format = ScheduleDraft.format("yyyy-MM-dd")

    init(draft: Binding<ScheduleDraft>, now: Date, dismiss: @escaping () -> Void) {
        _draft = draft
        self.dismiss = dismiss
        let rule = draft.wrappedValue
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: rule.timeZone) ?? .current
        let localDate = ScheduleDraft.format("yyyy-MM-dd", zone: calendar.timeZone)
        let weekLater = calendar.date(byAdding: .day, value: 7, to: now) ?? now
        _custom = State(initialValue: rule.startDate != nil)
        _start = State(initialValue: format.date(from: rule.startDate ?? localDate.string(from: now)) ?? now)
        _end = State(initialValue: format.date(from: rule.endDate ?? localDate.string(from: weekLater)) ?? weekLater)
    }

    var body: some View {
        SchedulePanelScroll {
            VStack(spacing: 12) {
                HStack(spacing: 10) {
                    option(false, label: L10n.text("cloud.schedule.forever"))
                    option(true, label: L10n.text("cloud.schedule.customRange"))
                }
                if custom {
                    VStack(spacing: 0) {
                        row(.start, date: start)
                        Divider()
                        row(.end, date: end)
                    }
                    .padding(.horizontal, 14)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Color.secondary.opacity(0.08)))
                    if let editing {
                        ScheduleWheel(label: label(editing), value: editing == .start ? $start : $end)
                            .id(editing)
                    }
                }
            }
            .padding(.horizontal, 20).padding(.vertical, 8)
        }
        if custom {
            Text(end < start ? L10n.text("cloud.schedule.invalidRange") : L10n.text("cloud.schedule.inclusive"))
                .lobsterFont(size: 13)
                .foregroundColor(end < start ? LobsterTheme.Colors.catalogWarning : .secondary)
                .padding(.horizontal, 20)
                .layoutPriority(1)
        }
        SchedulePickerConfirm(enabled: !custom || end >= start) {
            draft.startDate = custom ? format.string(from: start) : nil
            draft.endDate = custom ? format.string(from: end) : nil
            dismiss()
        }
    }

    private func option(_ value: Bool, label: String) -> some View {
        Button {
            custom = value
            if !value { editing = nil }
        } label: {
            let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
            Text(label).lobsterFont(size: 16, weight: custom == value ? .semibold : .regular)
                .frame(maxWidth: .infinity, minHeight: 48)
                .background(shape.fill(Color.secondary.opacity(0.08)))
                .overlay(shape.stroke(custom == value ? LobsterTheme.Colors.primaryText : .clear, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(custom == value ? .isSelected : [])
        .accessibilityIdentifier(value ? "schedule.validity.custom" : "schedule.validity.forever")
    }

    private func label(_ boundary: Boundary) -> String {
        boundary == .start ? L10n.text("cloud.schedule.start") : L10n.text("cloud.schedule.end")
    }

    private func row(_ boundary: Boundary, date: Date) -> some View {
        Button { editing = editing == boundary ? nil : boundary } label: {
            HStack {
                Text(label(boundary))
                Spacer()
                Text(format.string(from: date)).monospacedDigit()
                Image(systemName: editing == boundary ? "chevron.down" : "chevron.right").font(.caption)
            }
            .lobsterFont(size: 16, weight: editing == boundary ? .semibold : .regular)
            .frame(minHeight: 50).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(editing == boundary ? .isSelected : [])
        .accessibilityIdentifier(boundary == .start ? "schedule.validity.start" : "schedule.validity.end")
    }
}

/// Both the dedicated composer and an existing cloud conversation render the
/// same native controls. Only the most recent card is actionable.
struct ScheduleChatTranscript: View {
    @ObservedObject var chat: ScheduleChat
    @ObservedObject var cloud: CloudWorkspace
    @Environment(\.sizeCategory) private var sizeCategory

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(chat.lines) { line in
                if line.user {
                    Text(line.text)
                        .lobsterFont(size: 16)
                        .padding(.horizontal, 14).padding(.vertical, 11)
                        .background(RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(LobsterTheme.Colors.accent.opacity(0.12)))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding(.leading, 32)
                } else {
                    Text(line.text).lobsterFont(size: 16).fixedSize(horizontal: false, vertical: true)
                }
            }
            if chat.busy {
                ProgressView().frame(minHeight: 36).accessibilityIdentifier("schedule.chat.busy")
            } else if chat.suggestsTimes {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(["08:00", "09:00", "18:00"], id: \.self) { value in
                            Button { chat.submit(value, cloud: cloud) } label: {
                                Label(value, systemImage: "clock").lobsterFont(size: 16, weight: .medium)
                                    .padding(.horizontal, 13).frame(minHeight: 44)
                                    .background(Capsule().fill(LobsterTheme.Colors.elevatedSurface))
                            }
                            .accessibilityIdentifier("schedule.chat.time." + value)
                        }
                    }
                }
            } else if let review = chat.review, let rule = review.draft.rule {
                VStack(alignment: .leading, spacing: 10) {
                    heading(review.draft.effectiveTitle)
                    if review.draft.prompt != review.draft.effectiveTitle {
                        Text(review.draft.prompt).lobsterFont(size: 15).fixedSize(horizontal: false, vertical: true)
                    }
                    timing(rule, next: review.first, model: review.draft.model?.displayName)
                    if review.warnings.contains("MISSING_MONTH_DAY") { Text(L10n.text("cloud.schedule.missingDay")) }
                    if review.warnings.contains("DST_GAP") { Text(L10n.text("cloud.schedule.dstGap")) }
                    if review.warnings.contains("DST_OVERLAP") { Text(L10n.text("cloud.schedule.dstOverlap")) }
                    Button { chat.confirm() } label: { Text(L10n.text("cloud.schedule.create")).schedulePrimary() }
                        .accessibilityIdentifier("schedule.chat.confirm")
                    HStack {
                        Button(L10n.text("common.cancel")) { chat.cancelReview() }.frame(minHeight: 44)
                        Spacer()
                        Button(L10n.text("cloud.schedule.edit")) { chat.openForm(review.draft) }.frame(minHeight: 44)
                    }
                }.scheduleCard()
            } else if let fallback = chat.fallback {
                Button { chat.openForm(fallback) } label: {
                    Label(L10n.text("cloud.schedule.custom"), systemImage: "slider.horizontal.3").frame(minHeight: 44)
                }.accessibilityIdentifier("schedule.chat.custom")
            }
            ForEach(chat.cards) { card in
                VStack(alignment: .leading, spacing: 10) {
                    heading(card.title)
                    timing(card.rule, next: card.next, model: card.model)
                    Divider()
                    if sizeCategory.isAccessibilityCategory {
                        VStack(alignment: .leading) { actions(card) }
                    } else {
                        HStack(spacing: 14) { actions(card) }
                    }
                }
                .scheduleCard()
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("schedule.chat.card." + card.id)
                .disabled(chat.busy)
            }
            if !chat.busy { ScheduleChatPending(store: chat.store, resolved: chat.checked) }
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .fullScreenCover(item: $chat.editor) { route in
            CloudScheduleEditor(store: chat.store, cloud: cloud, route: route, close: chat.editorClosed)
        }
    }

    private func heading(_ title: String) -> some View {
        Label(title, systemImage: "clock")
            .lobsterFont(size: 17, weight: .semibold).accessibilityAddTraits(.isHeader)
    }

    private func timing(_ rule: ScheduleRule, next: String?, model: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text((rule.frequency == .weekly ? rule.frequency.label + " · " : "") + rule.summary)
                .lobsterFont(size: 16, weight: .medium)
            if let next {
                Text(L10n.text("cloud.schedule.next", ScheduleClock.display(next, zone: rule.timeZone)))
            }
            Text([chat.store.space, model].compactMap { $0 }.joined(separator: " · "))
        }
        .lobsterFont(size: 14)
        .foregroundColor(.secondary)
    }

    @ViewBuilder private func actions(_ card: ScheduleChat.Card) -> some View {
        Text(card.status.label).lobsterFont(size: 14, weight: .medium)
            .foregroundColor(card.status == .active ? LobsterTheme.Colors.accent : .secondary)
        Spacer(minLength: 0)
        if card.status != .finished {
            Button(L10n.text("cloud.schedule.edit")) { chat.act(.edit, on: card) }
                .frame(minHeight: 44).accessibilityIdentifier("schedule.chat.edit")
        }
        if card.status == .active || card.status == .paused {
            Button(L10n.text(card.status == .active ? "cloud.schedule.pause" : "cloud.schedule.resume")) {
                chat.act(card.status == .active ? .pause : .resume, on: card)
            }
            .padding(.horizontal, 14).frame(minHeight: 44)
            .background(Capsule().fill(Color.secondary.opacity(0.1)))
            .accessibilityIdentifier("schedule.chat.toggle")
        }
    }
}

private struct ScheduleChatPending: View {
    @ObservedObject var store: CloudScheduleStore
    let resolved: (ScheduleResolution) -> Void
    var body: some View {
        ForEach(store.pending) { intent in SchedulePendingView(store: store, intent: intent, resolved: resolved) }
    }
}
