import SwiftUI
import os.log
import Toaster

struct UsageDetailSelection: Identifiable {
    let group: UsageGroup
    let snapshot: String
    let query: [URLQueryItem]
    var id: String { group.id + snapshot }
    var parameters: [URLQueryItem] {
        query + [.init(name: "snapshotId", value: snapshot), .init(name: "sessionId", value: group.sessionId)]
    }
}
struct UsageConversationRow: View {
    let service: UsageService
    let selection: UsageDetailSelection
    let hideTitles: Bool
    @Binding var expanded: Bool
    @ScaledMetric(relativeTo: .subheadline) private var hiddenTitleOffset: CGFloat = 3
    @State private var turns: [UsageGroup] = []
    @State private var page = 0
    @State private var hasMore = true
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                if !expanded { error = nil }
                expanded.toggle()
                AppAnalytics.record(.usage, [.operation: "expand_record", .outcome: expanded ? "expanded" : "collapsed"])
                os_log("Usage conversation disclosure; expanded=%{public}@", log: AppLog.renderer, type: .debug, expanded ? "true" : "false")
            } label: {
                UsageRecordRow(title: hideTitles ? L10n.text("usage.hidden") : selection.group.title,
                    subtitle: UsageFormat.time(selection.group.lastRequestAt) + " · " + L10n.text("usage.calls", selection.group.requestCount),
                    credits: selection.group.displayCreditsUsed, source: selection.group.sourceLabel,
                    disclosure: true, expanded: expanded)
            }
            .buttonStyle(UsageRowButtonStyle())
            .accessibilityValue(L10n.text(expanded ? "usage.expanded" : "usage.collapsed"))
            // Keep loaded content at its natural height while the visible region collapses.
            // Removing it immediately makes the following row jump and can overlap its header.
            Group {
                VStack(alignment: .leading, spacing: 12) {
                    if page == 0 && hasMore && error == nil {
                        LobsterActivityIndicator(color: UIColor(LobsterTheme.Colors.secondaryText))
                            .frame(maxWidth: .infinity, minHeight: 24)
                            .accessibilityLabel(L10n.text("usage.loading_more"))
                    }
                    ForEach(Array(turns.enumerated()), id: \.element.id) { index, turn in
                        VStack(alignment: .leading, spacing: 7) {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(L10n.text("usage.turn_number", index + 1))
                                    .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.secondaryText)
                                    .fixedSize(horizontal: true, vertical: false)
                                Text(hideTitles ? L10n.text("usage.hidden") : turn.turnTitle)
                                    .lobsterFont(.secondaryBody).lineLimit(2)
                                    .offset(y: hideTitles ? hiddenTitleOffset : 0)
                                Spacer(minLength: 0)
                            }
                            Text(subtitle(for: turn)).lobsterFont(.caption)
                                .foregroundColor(LobsterTheme.Colors.secondaryText)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(UsageFormat.credits(turn.displayCreditsUsed) + " " + L10n.text("usage.credits"))
                                .lobsterFont(.secondaryBody).monospacedDigit()
                                .frame(maxWidth: .infinity, alignment: .trailing)
                        }.accessibilityElement(children: .combine)
                        if index < turns.count - 1 { Divider() }
                    }
                }
                .padding(12)
                .background(LobsterTheme.Colors.secondarySurface)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .padding(.bottom, 10)
                .background(alignment: .bottom) {
                    UsagePaginationFooter(requestID: selection.id + String(page), hasMore: hasMore,
                        loading: loading, enabled: expanded, error: error, showsStatus: false) {
                        Task { await load() }
                    }
                    .frame(height: 1)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(height: expanded ? nil : 0, alignment: .top)
            .clipped()
            .allowsHitTesting(expanded)
            .accessibilityHidden(!expanded)
        }
    }
    private func subtitle(for turn: UsageGroup) -> String {
        let models = (turn.models ?? []).joined(separator: "、")
        return [models, UsageFormat.time(turn.lastRequestAt), L10n.text("usage.calls", turn.requestCount)]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    @MainActor private func load() async {
        guard !loading, hasMore else { return }
        loading = true; error = nil
        defer { loading = false }
        do {
            let response: UsagePage<UsageGroup> = try await service.get("/api/user/usage-conversations/turns",
                query: selection.parameters + [.init(name: "page", value: String(page + 1))])
            guard response.isValidNextPage(after: page, existingIDs: Set(turns.map(\.id))) else {
                throw RemoteAPIError.invalidResponse
            }
            var ids = Set(turns.map(\.id))
            turns += response.items.filter { ids.insert($0.id).inserted }
            page = response.page; hasMore = response.hasMore
        } catch {
            let message = ProfileLoadErrorPresentation.localizedMessage(for: error)
            self.error = message
            // Pause automatic paging after failure; reopening the row allows a deliberate retry.
            if expanded { Toast(text: message, duration: 2).show() }
        }
    }
}
