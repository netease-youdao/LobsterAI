import SwiftUI

private enum StorageAction: String, Identifiable {
    case conversations, files, temporary, caches, logs
    var id: String { rawValue }
    var title: String {
        L10n.text(self == .logs ? "storage.logs.clear" : self == .conversations ? "storage.conversations.clear" : self == .caches ? "storage.all.clear" : "storage.cache.clear")
    }
    var buttonTitle: String { L10n.text(self == .logs ? "storage.logs.action" : "storage.clear") }
    var messageKey: String {
        switch self {
        case .logs: return "storage.logs.confirm"
        case .temporary: return "storage.temporary.confirm"
        case .files: return "storage.cache.confirm"
        case .conversations: return "storage.conversations.confirm"
        case .caches: return "storage.all.confirm"
        }
    }
}

private final class StorageSpaceModel: ObservableObject {
    @Published var conversations: Int64?
    @Published var files: Int64?
    @Published var temporary: Int64?
    @Published var logs: Int64?
    @Published var busy = false
    @Published var message: String?

    func refresh() {
        guard !busy else { return }
        busy = true
        scan()
    }

    private func scan() {
        DispatchQueue.global(qos: .utility).async {
            let files = StorageMaintenance.shared.perform(.files, remove: false)
            let temporary = StorageMaintenance.shared.perform(.temporary, remove: false)
            DiagnosticLog.store.maintain(remove: false) { logs in
                DispatchQueue.main.async {
                    self.files = files.failures == 0 ? files.bytes : nil
                    self.temporary = temporary.failures == 0 ? temporary.bytes : nil
                    self.logs = try? logs.get()
                    RemoteStore.shared.maintainConversationCache(remove: false) { result in
                        self.conversations = (try? result.get())?.bytes
                        self.busy = false
                    }
                }
            }
        }
    }

    func clear(_ action: StorageAction) {
        guard !busy else { return }
        let analytics = AppAnalytics.beginUserAction(.storage, [.operation: "clear", .category: action.rawValue])
        busy = true
        message = nil
        if action == .logs {
            DiagnosticLog.store.maintain(remove: true) { result in
                DispatchQueue.main.async {
                    switch result {
                    case .success(let bytes):
                        analytics.finish(outcome: "success")
                        self.message = self.freed(bytes)
                    case .failure(DiagnosticExportError.busy):
                        analytics.finish(outcome: "busy")
                        self.message = L10n.text("storage.logs.busy")
                    case .failure:
                        analytics.finish(outcome: "failed")
                        self.message = L10n.text("storage.clear.failed")
                    }
                    self.scan()
                }
            }
        } else if action == .conversations || action == .caches {
            RemoteStore.shared.maintainConversationCache(remove: true) { result in
                switch result {
                case .success(let report):
                    let note = report.compacted ? nil : L10n.text("storage.conversations.compaction")
                    if action == .caches {
                        self.clearFiles(action, additionalBytes: report.bytes, note: note, analytics: analytics)
                    } else {
                        analytics.finish(outcome: report.compacted ? "success" : "partial")
                        self.message = self.freed(report.bytes) + (note.map { "\n" + $0 } ?? "")
                        self.scan()
                    }
                case .failure:
                    analytics.finish(outcome: "failed")
                    self.message = L10n.text("storage.conversations.failed")
                    self.scan()
                }
            }
        } else {
            clearFiles(action, analytics: analytics)
        }
    }

    private func clearFiles(_ action: StorageAction, additionalBytes: Int64 = 0, note: String? = nil, analytics: AnalyticsUserAction) {
        DispatchQueue.global(qos: .utility).async {
            let kind: StorageMaintenance.Kind = action == .files ? .files : action == .temporary ? .temporary : .caches
            let report = StorageMaintenance.shared.perform(kind, remove: true)
            DispatchQueue.main.async {
                self.message = self.freed(report.bytes + additionalBytes)
                if let note { self.message! += "\n" + note }
                if report.failures > 0 { self.message! += "\n" + L10n.text("storage.clear.partial") }
                analytics.finish(outcome: report.failures > 0 || note != nil ? "partial" : "success")
                self.scan()
            }
        }
    }

    private func freed(_ bytes: Int64) -> String {
        String(format: L10n.text("storage.freed"), Self.format(bytes))
    }
    static func format(_ bytes: Int64) -> String {
        bytes == 0 ? "0 B" : ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

struct StorageSpaceView: View {
    @StateObject private var model = StorageSpaceModel()
    @State private var confirmation: StorageAction?
    @Environment(\.sizeCategory) private var sizeCategory

    private var cacheBytes: Int64? {
        guard let conversations = model.conversations, let files = model.files, let temporary = model.temporary else { return nil }
        return conversations + files + temporary
    }
    private var total: Int64? {
        guard let cacheBytes, let logs = model.logs else { return nil }
        return cacheBytes + logs
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L10n.text("storage.available")).lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                    Text(value(total)).lobsterFont(.displayTitle)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .accessibilityIdentifier("storage.total")
                    Text(L10n.text("storage.scope")).lobsterFont(.caption)
                        .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                }
                VStack(spacing: 0) {
                    row("storage.conversations", detail: "storage.conversations.detail", bytes: model.conversations, action: .conversations)
                    Divider().padding(.horizontal, 20)
                    row("storage.files", detail: "storage.files.detail", bytes: model.files, action: .files)
                    Divider().padding(.horizontal, 20)
                    row("storage.temporary", detail: "storage.temporary.detail", bytes: model.temporary, action: .temporary)
                }
                .background(LobsterTheme.Colors.elevatedSurface).cornerRadius(12)
                row("storage.logs", detail: "storage.logs.detail", bytes: model.logs, action: .logs)
                    .background(LobsterTheme.Colors.elevatedSurface).cornerRadius(12)
                VStack(spacing: 12) {
                    Button { confirmation = .caches } label: {
                        Text(L10n.text("storage.all.clear") + (cacheBytes.map { " · " + StorageSpaceModel.format($0) } ?? ""))
                            .lobsterFont(.buttonLabel)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .padding(.horizontal, 16)
                    }
                    .buttonStyle(.borderless)
                    .foregroundColor(model.busy || (cacheBytes ?? 0) == 0
                        ? LobsterTheme.Colors.primaryActionDisabledText : LobsterTheme.Colors.primaryActionText)
                    .background(model.busy || (cacheBytes ?? 0) == 0
                        ? LobsterTheme.Colors.primaryActionDisabledSurface : LobsterTheme.Colors.primaryActionSurface)
                    .cornerRadius(12)
                    .disabled(model.busy || (cacheBytes ?? 0) == 0)
                    .accessibilityIdentifier("storage.clearCaches")
                }
                if model.busy {
                    HStack(spacing: 8) { LobsterActivityIndicator(); Text(L10n.text("storage.working")).lobsterFont(.secondaryBody) }
                }
                if let message = model.message {
                    Text(message).lobsterFont(.secondaryBody)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .accessibilityIdentifier("storage.result")
                }
                if !model.busy && total == nil {
                    Text(L10n.text("storage.scan.failed")).lobsterFont(.secondaryBody)
                    Button(L10n.text("common.reload")) { model.refresh() }.frame(minHeight: 44)
                }
            }
            .padding(20)
            .frame(maxWidth: 720)
            .frame(maxWidth: .infinity)
        }
        .onAppear { model.refresh() }
        .lobsterAlert(item: $confirmation) { action in
            var alert = LobsterAlert(title: Text(action.title),
                         message: Text(L10n.text(action.messageKey)),
                         actions: [.default(Text(action.buttonTitle), isProminent: true) { model.clear(action) },
                                   .cancel()])
            alert.usesCompactLayout = true
            alert.emphasizesPrimaryAction = true
            alert.compactMessageLines = [Text(L10n.text(action.messageKey))]
            return alert
        }
    }

    private func value(_ bytes: Int64?) -> String {
        bytes.map(StorageSpaceModel.format) ?? L10n.text(model.busy ? "storage.calculating" : "storage.unknown")
    }

    private func row(_ title: String, detail: String, bytes: Int64?, action: StorageAction) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if sizeCategory.isAccessibilityCategory {
                rowHeading(title, bytes: bytes)
                clearButton(title, bytes: bytes, action: action)
            } else {
                HStack(spacing: 16) {
                    rowHeading(title, bytes: bytes)
                    Spacer(minLength: 0)
                    clearButton(title, bytes: bytes, action: action)
                }
            }
            Text(L10n.text(detail)).lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.catalogSecondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }.padding(20)
    }

    private func rowHeading(_ title: String, bytes: Int64?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L10n.text(title)).lobsterFont(.body)
            Text(value(bytes)).lobsterFont(.sectionTitle)
        }.foregroundColor(LobsterTheme.Colors.primaryText)
    }

    private func clearButton(_ title: String, bytes: Int64?, action: StorageAction) -> some View {
        Button { confirmation = action } label: {
            Text(action.buttonTitle).lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.primaryText)
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .background(LobsterTheme.Colors.surface)
                .clipShape(Capsule())
                .frame(minWidth: 60, minHeight: 44)
                .contentShape(Rectangle())
                .fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(StorageClearButtonStyle())
        .opacity(model.busy || (bytes ?? 0) == 0 ? 0.4 : 1)
        .disabled(model.busy || (bytes ?? 0) == 0)
        .accessibilityLabel(Text(L10n.text(title) + ", " + action.title))
        .accessibilityIdentifier("storage.clear.\(action.rawValue)")
    }
}

private struct StorageClearButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.6 : 1)
    }
}
