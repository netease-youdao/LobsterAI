import SwiftUI

struct CloudScheduleResultsView: View {
    @ObservedObject var store: CloudScheduleStore
    let history: Bool
    let open: (ScheduleOccurrence) -> Void
    let proxy: ScrollViewProxy
    private var state: SchedulePageState { history ? store.history : store.feed }

    var body: some View {
        if !state.buffered.isEmpty {
            Button(L10n.text("cloud.schedule.newResults")) {
                if history { store.holdHistory = false }
                else { store.holdFeed = false }
                store.loadPage(history: history)
                if let first = state.items.first { proxy.scrollTo(first.id, anchor: .top) }
            }
        }
        if state.items.isEmpty && state.failure == nil {
            if !state.loaded || state.loading { ScheduleSkeleton() }
            else {
                Label(L10n.text("cloud.schedule.noHistory"), systemImage: "clock")
                    .foregroundColor(.secondary).padding(.vertical, 36)
            }
        }
        ForEach(state.items) { item in
            ScheduleResultCard(store: store, item: item, history: history, open: open, proxy: proxy)
                .id(item.id)
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .stroke(store.focusedOccurrence == item.id ? LobsterTheme.Colors.switchOn : .clear, lineWidth: 1))
        }
        if let failure = state.failure {
            Text(failure).foregroundColor(.secondary)
            Button(L10n.text("common.retry")) { store.loadPage(history: history) }
        } else if state.cursor != nil {
            Button(L10n.text("cloud.schedule.more")) { store.loadPage(history: history, more: true) }
                .frame(minHeight: 44).disabled(state.loading)
        }
    }
}

private struct ScheduleResultCard: View {
    @ObservedObject var store: CloudScheduleStore
    let item: ScheduleOccurrence
    let history: Bool
    let open: (ScheduleOccurrence) -> Void
    let proxy: ScrollViewProxy
    @State private var expanded = false
    @State private var truncated = false
    @State private var text: String?
    @State private var cursor: String?
    @State private var loading = false
    @State private var error: String?
    @State private var removed = false
    @State private var generation = UUID()
    @Environment(\.sizeCategory) private var sizeCategory

    private var stamp: String {
        let time = ScheduleClock.display(item.scheduledAt ?? item.createdAt, zone: item.timeZone, seconds: history)
        if let end = item.missedThrough, end != item.scheduledAt {
            return time + " – " + ScheduleClock.display(end, zone: item.timeZone)
        }
        return time
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !history, let name = item.scheduleTitle {
                Button { store.showDetail(item.scheduleId) } label: {
                    HStack {
                        Text(name).lobsterFont(size: 17, weight: .semibold).multilineTextAlignment(.leading)
                        Spacer()
                        Image(systemName: "chevron.right").foregroundColor(.secondary)
                    }.frame(minHeight: 44).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
            Text((item.kind == "manual" ? L10n.text("cloud.schedule.manual") + " · " : "") + stamp)
                .lobsterFont(size: 13, weight: .medium).foregroundColor(.secondary)
            if history && item.outcome == "accepted" && item.scheduledAt != nil && item.scheduledAt != item.createdAt {
                Text(L10n.text("cloud.schedule.accepted", ScheduleClock.display(item.createdAt, zone: item.timeZone, seconds: true)))
                    .lobsterFont(size: 13).foregroundColor(.secondary)
            }
            if removed || item.resultUnavailable == true {
                Text(L10n.text("cloud.schedule.resultDeleted")).foregroundColor(.secondary)
            } else {
                if let preview = item.visibleText {
                    ScheduleAnswerText(value: expanded ? (text ?? preview) : preview,
                                       expanded: expanded, truncated: $truncated)
                    if let error {
                        Text(error).foregroundColor(.secondary)
                        Button(L10n.text("common.retry")) { read(cursor) }
                    } else if loading {
                        ProgressView()
                    } else if expanded && cursor != nil {
                        Button(L10n.text("cloud.schedule.continueReading")) { read(cursor) }.frame(minHeight: 44)
                    }
                } else {
                    Text(item.statusText(now: store.clock?.now)).lobsterFont(size: 15)
                }
                if sizeCategory.isAccessibilityCategory {
                    VStack(alignment: .leading) { actions }
                } else {
                    HStack(spacing: 10) { actions }
                }
            }
        }
        .scheduleCard()
        .onChange(of: item.resultUnavailable) { deleted in if deleted == true { discard() } }
        .onChange(of: store.redacting) { hidden in if hidden { discard() } }
    }

    @ViewBuilder private var actions: some View {
        if item.visibleText != nil && (truncated || item.resultTruncated == true || expanded) {
            Button(expanded ? L10n.text("cloud.schedule.collapse") : L10n.text("cloud.schedule.expand")) {
                expanded.toggle()
                if expanded && item.resultTruncated == true && text == nil { read(nil) }
                if !expanded { proxy.scrollTo(item.id, anchor: .top) }
            }.frame(minHeight: 44)
        }
        if !sizeCategory.isAccessibilityCategory { Spacer() }
        if item.canOpen {
            Button { open(item) } label: {
                HStack { Text(item.openLabel); Image(systemName: "chevron.right") }
                    .lobsterFont(size: 15, weight: .medium).frame(minHeight: 44)
            }.disabled(!store.online)
        }
    }

    private func discard() {
        generation = UUID()
        expanded = false
        text = nil
        cursor = nil
        loading = false
        error = nil
    }

    private func read(_ next: String?) {
        guard !loading, !removed, item.canOpen else { return }
        loading = true
        error = nil
        let token = UUID()
        generation = token
        store.readText(item.id, cursor: next) { result in
            guard generation == token, !store.redacting else { return }
            loading = false
            switch result {
            case .success(let page):
                text = (next == nil ? "" : text ?? "") + page.text
                cursor = page.nextCursor == next ? nil : page.nextCursor
            case .failure(.server(410,48017,_,let details)) where details?.reason == "CURSOR_EXPIRED" && next != nil:
                cursor = nil
                read(nil)
            case .failure(let failure):
                if failure.requiresReplyContentReconciliation || failure.isUnauthorized {
                    discard()
                    removed = true
                    store.refresh(force: true)
                } else { error = failure.scheduleMessage }
            }
        }
    }
}

/// Measure the rendered four-line excerpt against its unconstrained twin.
/// Result text is never interpreted as Markdown or a remote image URL.
struct ScheduleAnswerText: View {
    let value: String
    let expanded: Bool
    @Binding var truncated: Bool
    @State private var visibleHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0

    var body: some View {
        let body = Text(verbatim: value).lobsterFont(size: 16).lineSpacing(4)
        body.lineLimit(expanded ? nil : 4).fixedSize(horizontal: false, vertical: true)
            .background(measure(full: false))
            .background(body.fixedSize(horizontal: false, vertical: true).background(measure(full: true)).hidden())
            .onChange(of: visibleHeight) { _ in if !expanded { truncated = fullHeight > visibleHeight + 1 } }
            .onChange(of: fullHeight) { _ in if !expanded { truncated = fullHeight > visibleHeight + 1 } }
    }

    private func measure(full: Bool) -> some View {
        GeometryReader { proxy in
            Color.clear.onAppear { update(full, proxy.size.height) }
                .onChange(of: proxy.size.height) { update(full, $0) }
        }
    }
    private func update(_ full: Bool, _ height: CGFloat) {
        if full { fullHeight = height } else { visibleHeight = height }
    }
}
