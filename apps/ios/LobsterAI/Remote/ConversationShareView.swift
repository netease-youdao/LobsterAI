import SwiftUI
import Combine
import ImageIO
import Toaster
import UniformTypeIdentifiers

enum ConversationShareSource {
    case computer(RemoteSessionsViewModel)
    case cloud(CloudWorkspace)

    var computer: RemoteSessionsViewModel? {
        if case .computer(let model) = self { return model }
        return nil
    }

    private func computerRows(_ cache: RemoteSessionCache?, model: RemoteSessionsViewModel,
                              sessionID: String) -> [ConversationShareSelection]? {
        guard let cache, cache.session.sessionId == sessionID else { return nil }
        return ConversationShareSelection.make(messages: cache.messages, run: cache.session.run,
            hasEarlierMessages: cache.messagesBeforeCursor?.isEmpty == false, isPartial: model.isShowingPartialData)
    }

    func rows(for id: String) -> [ConversationShareSelection]? {
        switch self {
        case .computer(let model):
            return computerRows(model.detail, model: model, sessionID: id)
        case .cloud(let cloud):
            guard let snapshot = cloud.snapshot, snapshot.task.id == id, cloud.openedTask?.id == id else { return nil }
            return cloud.shareRows(snapshot)
        }
    }

    func updates(for id: String) -> AnyPublisher<[ConversationShareSelection]?, Never> {
        switch self {
        case .computer(let model):
            return model.$detail.map { computerRows($0, model: model, sessionID: id) }.eraseToAnyPublisher()
        case .cloud(let cloud):
            return Publishers.CombineLatest3(cloud.$snapshot, cloud.$originalFiles, cloud.$previousRuns)
                .receive(on: RunLoop.main).map { _ in rows(for: id) }.eraseToAnyPublisher()
        }
    }

    func openImage(_ block: RemoteContentBlock, session: String, message: String,
                   completion: @escaping (Result<URL, Error>) -> Void) {
        switch self {
        case .computer(let model):
            if block.type == "artifact" {
                model.openArtifact(block, sessionId: session) { completion($0.map(\.url)) }
            }
            else { model.openInputAttachment(block, sessionId: session, messageId: message, completion: completion) }
        case .cloud(let cloud):
            let input = block.type == "attachment"
            let files = input ? cloud.originalFiles[message] : cloud.snapshot?.artifacts.items
            guard cloud.openedTask?.id == session, let file = files?.first(where: { $0.artifactVersionID == block.blockId }) else {
                completion(.failure(ConversationShareError.changed)); return
            }
            cloud.fetchFile(file, messageID: input ? message : nil, completion: completion)
        }
    }
}

@MainActor
final class ConversationShareJob: ObservableObject {
    @Published var progress: String?
    @Published var error: String?
    @Published var output: URL?
    @Published var renderer: ConversationShareRenderer?
    private var analyticsGeneration: AnalyticsUserAction?
    private var task: Task<Void, Never>?
    private var generation = UUID()
    private var directory: URL?

    func cancel() {
        analyticsGeneration?.finish(outcome: "cancelled")
        analyticsGeneration = nil
        generation = UUID(); task?.cancel(); task = nil
        renderer?.stop(); renderer = nil; progress = nil; error = nil
    }
    func clearOutput() {
        output = nil
        if let directory { try? FileManager.default.removeItem(at: directory) }
        directory = nil
    }
    func close() { cancel(); clearOutput() }

    static func validate(_ rows: [ConversationShareSelection], sessionID: String,
                         source: ConversationShareSource) throws {
        guard let current = source.rows(for: sessionID) else { throw ConversationShareError.changed }
        for row in rows {
            guard let matching = current.first(where: { $0.id == row.id }), matching.eligible,
                  matching.messages.map(\.id) == row.messages.map(\.id),
                  zip(matching.messages, row.messages).allSatisfy({
                      $0.revision == $1.revision && $0.blocks == $1.blocks
                  }) else { throw ConversationShareError.changed }
        }
    }

    func start(rows: [ConversationShareSelection], title: String, sessionID: String,
               source: ConversationShareSource) {
        cancel(); clearOutput(); error = nil
        guard !rows.isEmpty else { return }
        let analytics = AppAnalytics.beginUserAction(.conversation, [.operation: "generate_share_image", .page: "conversation_share",
            .entry: source.computer == nil ? "cloud_conversation" : "conversation"])
        analyticsGeneration = analytics
        let token = generation
        progress = L10n.text("conversation.share.preparing")
        task = Task { [weak self] in
            guard let self else { return }
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("artifact-export-\(UUID().uuidString)", isDirectory: true)
            StorageMaintenance.shared.protect(directory)
            var committed = false
            defer { if !committed { try? FileManager.default.removeItem(at: directory) } }
            do {
                try Self.validate(rows, sessionID: sessionID, source: source)
                guard let assets = Bundle.main.url(forResource: "MarkdownAssets", withExtension: nil) else {
                    throw ConversationShareError.rendering
                }
                try await Task.detached(priority: .userInitiated) {
                    try FileManager.default.copyItem(at: assets, to: directory)
                }.value
                var resolved = [ConversationShareMessage]()
                var ordinal = 0
                var textBytes = 0
                var imagePixels = 0
                for row in rows {
                    var blocks = [ConversationShareBlock]()
                    for message in row.messages {
                        for block in ConversationShareSelection.blocks(message) {
                            try Task.checkCancellation()
                            try Self.validate(rows, sessionID: sessionID, source: source)
                            let content: ConversationShareBlock.Content
                            if ["text", "markdown", "error", "notice"].contains(block.type) {
                                let text: String
                                if let reference = block.contentRef {
                                    guard let viewModel = source.computer else { throw ConversationShareError.unavailable }
                                    // Existing loader verifies metadata, every chunk, size and SHA before .loaded.
                                    if case .failed = viewModel.replyContentState(for: reference, sessionId: sessionID) {
                                        viewModel.loadReplyContent(block, sessionId: sessionID, messageId: message.id, retry: true)
                                    } else {
                                        viewModel.loadReplyContent(block, sessionId: sessionID, messageId: message.id)
                                    }
                                    let deadline = Date().addingTimeInterval(45)
                                    var full: String?
                                    while Date() < deadline {
                                        try Task.checkCancellation()
                                        try Self.validate(rows, sessionID: sessionID, source: source)
                                        switch viewModel.replyContentState(for: reference, sessionId: sessionID) {
                                        case .loaded(let value): full = value
                                        case .failed: throw ConversationShareError.unavailable
                                        default: break
                                        }
                                        if full != nil { break }
                                        try await Task.sleep(nanoseconds: 150_000_000)
                                    }
                                    guard let full else { throw ConversationShareError.timeout }
                                    text = full
                                } else if let value = block.text { text = value }
                                else { throw ConversationShareError.unavailable }
                                textBytes += text.utf8.count
                                guard textBytes <= 2_000_000 else { throw ConversationShareError.tooLarge }
                                content = .text(text, markdown: block.type == "markdown")
                            } else if block.mimeType?.hasPrefix("image/") == true {
                                let original = try await Self.download { completion in
                                    source.openImage(block, session: sessionID, message: message.id, completion: completion)
                                }
                                let image = directory.appendingPathComponent("image-\(ordinal).png")
                                imagePixels += try await Task.detached(priority: .userInitiated) {
                                    try Self.prepareImage(original, destination: image)
                                }.value
                                guard imagePixels <= 12_000_000 else { throw ConversationShareError.tooLarge }
                                content = .image(image)
                            } else { content = .file(block.name ?? L10n.source("文件")) }
                            blocks.append(.init(id: "block-\(ordinal)", content: content)); ordinal += 1
                        }
                    }
                    resolved.append(.init(isUser: row.isUser, blocks: blocks))
                }
                try Task.checkCancellation()
                try Self.validate(rows, sessionID: sessionID, source: source)
                let payload = resolved
                let html = try await Task.detached(priority: .userInitiated) {
                    try ConversationShareDocument.html(title: title, messages: payload, jobID: token.uuidString)
                }.value
                try Task.checkCancellation()
                let file = directory.appendingPathComponent("index.html")
                try html.write(to: file, atomically: true, encoding: .utf8)
                let renderer = ConversationShareRenderer()
                self.renderer = renderer
                self.progress = L10n.text("conversation.share.rendering")
                // Wait for SwiftUI to attach the capture surface; a detached WKWebView may snapshot blank.
                let deadline = Date().addingTimeInterval(5)
                while renderer.webView.window == nil && Date() < deadline {
                    try Task.checkCancellation()
                    try await Task.sleep(nanoseconds: 50_000_000)
                }
                guard renderer.webView.window != nil else { throw ConversationShareError.rendering }
                let url = try await renderer.render(file: file, jobID: token.uuidString, blockCount: ordinal) { [weak self] text in
                    guard self?.generation == token else { return }; self?.progress = text
                }
                try Task.checkCancellation()
                try Self.validate(rows, sessionID: sessionID, source: source)
                guard self.generation == token else { return }
                self.directory = directory; committed = true
                self.output = url; self.progress = nil; self.renderer = nil
                analytics.finish(outcome: "success")
                self.analyticsGeneration = nil
            } catch {
                guard self.generation == token, !Task.isCancelled else { return }
                // Keep the last stage visible until the user returns to selection.
                self.renderer?.stop(); self.renderer = nil
                let reason: String
                switch error as? ConversationShareError {
                case .unavailable: reason = "unavailable"
                case .changed: reason = "changed"
                case .timeout: reason = "timeout"
                case .rendering: reason = "rendering"
                case .tooLarge: reason = "too_large"
                case .image: reason = "image"
                case nil: reason = "failed"
                }
                analytics.finish(outcome: "failed", reason: reason)
                self.analyticsGeneration = nil
                self.error = (error as? ConversationShareError)?.localizedDescription
                    ?? L10n.text("conversation.share.failed")
            }
        }
    }

    private static func download(_ start: (@escaping (Result<URL, Error>) -> Void) -> Void) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            var complete = false
            let timeout = DispatchWorkItem {
                guard !complete else { return }; complete = true
                continuation.resume(throwing: ConversationShareError.timeout)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 45, execute: timeout)
            start { result in
                guard !complete else { return }; complete = true; timeout.cancel()
                continuation.resume(with: result)
            }
        }
    }

    nonisolated private static func prepareImage(_ url: URL, destination: URL) throws -> Int {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = props[kCGImagePropertyPixelWidth] as? Double,
              let height = props[kCGImagePropertyPixelHeight] as? Double, width > 0, height > 0 else {
            throw ConversationShareError.image
        }
        let scale = min(1, 1080 / width, sqrt(4_000_000 / (width * height)))
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(ceil(max(width, height) * scale)))]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
              let output = CGImageDestinationCreateWithURL(destination as CFURL, UTType.png.identifier as CFString, 1, nil) else {
            throw ConversationShareError.image
        }
        CGImageDestinationAddImage(output, image, nil)
        guard CGImageDestinationFinalize(output) else { throw ConversationShareError.image }
        return image.width * image.height
    }
}

struct ConversationShareRequest: Identifiable {
    let id = UUID()
    let messageID: String
}

struct ConversationShareView<Store: ObservableObject>: View {
    @ObservedObject var store: Store
    let source: ConversationShareSource
    let sessionID: String
    let title: String
    let initialMessageID: String
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .body) private var selectionBodySize = LobsterTypography.body.pointSize
    @StateObject private var job = ConversationShareJob()
    @State private var rows = [ConversationShareSelection]()
    @State private var selected = Set<String>()
    @State private var selectionEdited = false
    @State private var sharing = false
    @State private var initialScrollDone = false
    @State private var firstLineCenters: [String: CGFloat] = [:]

    @State private var updates: AnyPublisher<[ConversationShareSelection]?, Never>

    private init(store: Store, source: ConversationShareSource, sessionID: String, title: String, initialMessageID: String) {
        _store = ObservedObject(wrappedValue: store)
        self.source = source
        self.sessionID = sessionID
        self.title = title
        self.initialMessageID = initialMessageID
        _updates = State(initialValue: source.updates(for: sessionID))
    }

    init(viewModel: RemoteSessionsViewModel, sessionID: String, title: String, initialMessageID: String) where Store == RemoteSessionsViewModel {
        self.init(store: viewModel, source: .computer(viewModel), sessionID: sessionID, title: title, initialMessageID: initialMessageID)
    }

    init(cloud: CloudWorkspace, sessionID: String, title: String, initialMessageID: String) where Store == CloudWorkspace {
        self.init(store: cloud, source: .cloud(cloud), sessionID: sessionID, title: title, initialMessageID: initialMessageID)
    }

    var body: some View {
        ZStack {
            if let renderer = job.renderer {
                ConversationShareRenderSurface(renderer: renderer)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            // Keep the actual selection page (including its scroll position)
            // beneath the export page throughout an interactive back gesture.
            selectionPage
                .allowsHitTesting(isSelecting)
                .accessibilityElement(children: .contain)
                .accessibilityHidden(!isSelecting)
            if !isSelecting {
                exportPage
                    .lobsterEdgeSwipeBack(isEnabled: !sharing, action: goBack)
            }
        }
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .lobsterDuoLayoutScope()
        .sheet(isPresented: $sharing) {
            if let url = job.output { FileShareSheet(item: url) }
        }
        .onAppear {
            guard rows.isEmpty, let current = source.rows(for: sessionID) else { return }
            refresh(current)
            selected = ConversationShareSelection.defaults(in: rows, messageID: initialMessageID)
        }
        .onReceive(updates) { current in
            guard let current else { job.close(); dismiss(); return }
            if job.progress == nil && job.output == nil && !rows.isEmpty { refresh(current) }
        }
        .onChange(of: isSelecting) { selecting in
            if selecting, let current = source.rows(for: sessionID) { refresh(current) }
        }
        .onChange(of: job.error) { error in
            if let error { UIAccessibility.post(notification: .announcement, argument: error) }
        }
        .onDisappear { if !sharing { job.close() } }
    }

    private var exportPage: some View {
        VStack(spacing: 0) {
            navigation(isSelecting: false).fixedSize(horizontal: false, vertical: true)
                .background(LobsterTheme.Colors.surface)
                .zIndex(1)
            if let url = job.output {
                ConversationShareImageView(url: url, inset: 20)
                    .accessibilityIdentifier("conversation.share.preview")
                footer {
                    Button {
                        AppAnalytics.record(.conversation, [.operation: "open_share_sheet", .page: "conversation_share",
                            .entry: source.computer == nil ? "cloud_conversation" : "conversation"])
                        sharing = true
                    } label: {
                        Label(L10n.text("conversation.share.share"), systemImage: "square.and.arrow.up")
                    }.buttonStyle(SharePrimaryButtonStyle())
                        .accessibilityIdentifier("conversation.share.open_system")
                }
            } else if let progress = job.progress {
                preparation(progress)
                footer {
                    Button { job.cancel() } label: {
                        Text(L10n.text("conversation.share.cancel_generation"))
                    }.buttonStyle(SharePrimaryButtonStyle())
                        .accessibilityIdentifier("conversation.share.cancel_generation")
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
    }

    private var selectionPage: some View {
        VStack(spacing: 0) {
            navigation(isSelecting: true).fixedSize(horizontal: false, vertical: true)
                .background(LobsterTheme.Colors.surface)
                .zIndex(1)
            selection
            footer {
                Button(action: generate) {
                    HStack(spacing: 8) {
                        LobsterIcon(.photo, size: 22).accessibilityHidden(true)
                        Text(L10n.text("conversation.share.generate"))
                    }
                }.buttonStyle(SharePrimaryButtonStyle()).disabled(selected.isEmpty)
                    .accessibilityIdentifier("conversation.share.generate")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LobsterTheme.Colors.surface.ignoresSafeArea())
    }

    private var isSelecting: Bool { job.output == nil && job.progress == nil }
    private var eligibleIDs: Set<String> { Set(rows.filter(\.eligible).map(\.id)) }
    private var allSelected: Bool { !eligibleIDs.isEmpty && selected == eligibleIDs }

    private func navigation(isSelecting: Bool) -> some View {
        HStack(spacing: 0) {
            Group {
                if isSelecting {
                    Button {
                        selectionEdited = true
                        selected = allSelected ? [] : eligibleIDs
                    } label: {
                        HStack(spacing: 0) {
                            selectionCheckbox(isSelected: allSelected)
                                .frame(width: 44)
                            Text(L10n.text("conversation.share.select_all"))
                                .lobsterFont(.body).lineLimit(1).minimumScaleFactor(0.3)
                        }
                        .padding(.leading, 2)
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).disabled(eligibleIDs.isEmpty)
                        .accessibilityLabel(L10n.text("conversation.share.select_all"))
                        .accessibilityValue(L10n.text(allSelected ? "conversation.share.selected" : "conversation.share.unselected"))
                        .accessibilityIdentifier("conversation.share.select_all")
                } else {
                    LobsterNavigationBackButton(action: goBack)
                        .accessibilityIdentifier("conversation.share.back")
                }
            }.frame(width: isSelecting ? 106 : 60, alignment: .leading)
            Text(isSelecting ? L10n.text("conversation.share.selected_count", selected.count)
                 : L10n.text(job.output != nil ? "conversation.share.preview_title" : "conversation.share.generate"))
                .lobsterFont(.navigationTitle).lineLimit(1).minimumScaleFactor(0.3)
                .frame(maxWidth: .infinity, minHeight: 44, maxHeight: 44).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("conversation.share.title")
            Group {
                if isSelecting {
                    Button { job.close(); dismiss() } label: {
                        Text(L10n.source("取消")).lobsterFont(.body).lineLimit(1).minimumScaleFactor(0.3)
                            .frame(minWidth: 60, minHeight: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("conversation.share.cancel")
                } else { Color.clear.accessibilityHidden(true) }
            }.frame(width: isSelecting ? 106 : 60, height: 44, alignment: .trailing)
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(maxWidth: 720).frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) { LobsterTheme.Colors.navigationControlBorder.frame(height: 0.5) }
    }

    private func selectionCheckbox(isSelected: Bool) -> some View {
        ZStack {
            Circle().fill(isSelected ? LobsterTheme.Colors.shareAccent : Color.clear)
            if isSelected {
                LobsterIcon(.check, size: 17).foregroundColor(LobsterTheme.Colors.pickerOnAccent)
            } else {
                Circle().stroke(LobsterTheme.Colors.supportingIcon, lineWidth: 1)
            }
        }
        .frame(width: 24, height: 24)
        .accessibilityHidden(true)
    }

    private var selection: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(rows) { row in
                        Button { toggle(row.id) } label: {
                          HStack(alignment: .top, spacing: 0) {
                                selectionCheckbox(isSelected: selected.contains(row.id))
                                .frame(width: 44, height: 24)
                                .offset(y: selectionFirstLineCenter(row) - 12 + (row.isUser ? 16 : 0))
                                .opacity(row.eligible ? 1 : 0.4)
                            VStack(alignment: .leading, spacing: 12) {
                                VStack(alignment: .leading, spacing: 12) {
                                    ForEach(row.messages) { message in
                                        ForEach(Array(ConversationShareSelection.blocks(message).enumerated()), id: \.offset) { index, block in
                                            if block.type == "attachment", block.mimeType?.hasPrefix("image/") == true {
                                                inputImagePreview(block, messageID: message.id)
                                            } else if let text = block.text {
                                                if block.type == "markdown" {
                                                    RemoteMarkdownView(source: text, tone: .share, onFirstLineCenter: { center in
                                                        guard index == 0, message.id == row.messages.first(where: {
                                                            !ConversationShareSelection.blocks($0).isEmpty
                                                        })?.id else { return }
                                                        if abs((firstLineCenters[row.id] ?? -1) - center) > 0.5 {
                                                            firstLineCenters[row.id] = center
                                                        }
                                                    })
                                                }
                                                else { Text(text).lobsterFont(.body).lineSpacing(6) }
                                            } else if block.contentRef != nil {
                                                Text(L10n.text("conversation.share.full_content")).lobsterFont(.secondaryBody)
                                            } else { Label(block.name ?? L10n.source("文件"), systemImage: "doc").lobsterFont(.body) }
                                        }
                                    }
                                }
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(row.isUser ? 16 : 0)
                                .background(row.isUser ? LobsterTheme.Colors.shareQuestionSurface : Color.clear)
                                .clipShape(RoundedRectangle(cornerRadius: 18))
                                .frame(maxWidth: .infinity, alignment: row.isUser ? .trailing : .leading)
                                if !row.eligible {
                                    Text(L10n.text("conversation.share.not_available")).lobsterFont(.caption)
                                        .foregroundColor(LobsterTheme.Colors.processText)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading)
                                .allowsHitTesting(false)
                          }.frame(minHeight: 44, alignment: .top).contentShape(Rectangle())
                        }.buttonStyle(.plain).disabled(!row.eligible)
                            .accessibilityIdentifier("conversation.share.message." + row.id)
                            .accessibilityValue(selected.contains(row.id) ? L10n.text("conversation.share.selected") : L10n.text("conversation.share.unselected"))
                            // Include the gap in the scroll target so initial positioning
                            // keeps the selected message clear of the navigation bar.
                            .padding(.top, 24)
                            .id(row.id)
                    }
                }.padding(.leading, 10).padding(.trailing, 20).padding(.bottom, 12)
                    .frame(maxWidth: 720).frame(maxWidth: .infinity)
            }
            .onAppear { scrollToSelection(reader) }
            .onChange(of: selected) { _ in scrollToSelection(reader) }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
        }
    }

    private func selectionFirstLineCenter(_ row: ConversationShareSelection) -> CGFloat {
        // The entire row handles taps. Align the mark to the first text line,
        // rather than centering it inside an unrelated 44pt button frame.
        let firstBlock = row.messages.flatMap { ConversationShareSelection.blocks($0) }.first
        if firstBlock?.type == "markdown" {
            return firstLineCenters[row.id] ?? RemoteMarkdownTone.share.pointSize * 1.85 / 2
        }
        return LobsterTypography.body.uiFont(at: selectionBodySize).lineHeight / 2
    }

    private func preparation(_ progress: String) -> some View {
        let stage = progress == L10n.text("conversation.share.preparing") ? 0 : progress == L10n.text("conversation.share.rendering") ? 1 : 2
        return GeometryReader { viewport in
            ScrollView {
                preparationContent(stage: stage)
                    .padding(.horizontal, 22)
                    .padding(.vertical, 32)
                    // Balance the group slightly above center within the space
                    // between navigation and footer, while allowing tall text to scroll.
                    .padding(.bottom, min(64, viewport.size.height * 0.1))
                    .frame(maxWidth: 540)
                    .frame(maxWidth: .infinity, minHeight: viewport.size.height)
            }
        }
        .accessibilityIdentifier("conversation.share.preparation")
    }

    private func preparationContent(stage: Int) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(L10n.text("conversation.share.generating")).lobsterFont(.pageTitle).padding(.bottom, 12)
            Text(L10n.text("conversation.share.preparation_hint")).lobsterFont(.secondaryBody)
                .lineSpacing(5).foregroundColor(LobsterTheme.Colors.processText)
            VStack(spacing: 0) {
                ForEach(0..<3) { index in
                    HStack(spacing: 12) {
                        ZStack {
                            Circle().fill(index < stage ? LobsterTheme.Colors.shareSuccess.opacity(0.10) : LobsterTheme.Colors.pickerSelectedSurface)
                            if index < stage { LobsterIcon(.check, size: 15).foregroundColor(LobsterTheme.Colors.shareSuccess) }
                            else if index == stage {
                                if job.error != nil {
                                    LobsterIcon(.alertCircle, size: 20)
                                        .foregroundColor(LobsterTheme.Colors.shareError)
                                } else { ProgressView().scaleEffect(0.7) }
                            }
                            else { Circle().stroke(LobsterTheme.Colors.supportingIcon, lineWidth: 1) }
                        }.frame(width: 24, height: 24).accessibilityHidden(true)
                        Text(L10n.text(["conversation.share.step_content", "conversation.share.step_layout", "conversation.share.step_image"][index]))
                            .lobsterFont(.secondaryBody)
                        Spacer(minLength: 8)
                        Text(L10n.text(index < stage ? "conversation.share.step_done" : index == stage ? (job.error == nil ? "conversation.share.step_active" : "conversation.share.step_failed") : "conversation.share.step_waiting"))
                            .lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.processText)
                    }.padding(.vertical, 17)
                    if index < 2 { LobsterTheme.Colors.navigationControlBorder.frame(height: 0.5) }
                }
            }.padding(.horizontal, 18).padding(.vertical, 10)
                .background(LobsterTheme.Colors.elevatedSurface).cornerRadius(18)
                .overlay(RoundedRectangle(cornerRadius: 18).stroke(LobsterTheme.Colors.navigationControlBorder))
                .padding(.top, 24)
            if let error = job.error {
                Text(error)
                    .lobsterFont(.secondaryBody)
                    .foregroundColor(LobsterTheme.Colors.shareError)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 16)
                    .accessibilityIdentifier("conversation.share.error")
            }
        }
    }

    private func footer<Content: View>(hint: String? = nil, @ViewBuilder content: () -> Content) -> some View {
        VStack(spacing: 14) {
            if let hint { Text(L10n.text(hint)).lobsterFont(.caption).foregroundColor(LobsterTheme.Colors.processText).multilineTextAlignment(.center) }
            content()
        }.padding(.horizontal, 22).padding(.top, 16).padding(.bottom, 16)
            .frame(maxWidth: 720).frame(maxWidth: .infinity)
            .background(LobsterTheme.Colors.surface)
            .overlay(alignment: .top) { LobsterTheme.Colors.navigationControlBorder.frame(height: 0.5) }
            .fixedSize(horizontal: false, vertical: true)
            .zIndex(1)
    }
    private func scrollToSelection(_ reader: ScrollViewProxy) {
        guard !initialScrollDone, let first = rows.first(where: { selected.contains($0.id) }) else { return }
        initialScrollDone = true
        DispatchQueue.main.async { reader.scrollTo(first.id, anchor: .top) }
    }
    @ViewBuilder private func inputImagePreview(_ block: RemoteContentBlock, messageID: String) -> some View {
        if let image = source.computer?.attachmentImage(for: block, messageId: messageID) {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .frame(maxWidth: 240, maxHeight: 260)
                .cornerRadius(10)
                .accessibilityLabel(block.name ?? L10n.source("图片"))
                .accessibilityIdentifier("conversation.share.attachment-preview")
        } else {
            Label(block.name ?? L10n.source("图片"), systemImage: "photo")
                .onAppear {
                    source.computer?.loadAttachmentImage(block, sessionId: sessionID, messageId: messageID)
                }
        }
    }
    private func toggle(_ id: String) {
        selectionEdited = true
        if selected.contains(id) { selected.remove(id) } else { selected.insert(id) }
    }
    private func refresh(_ current: [ConversationShareSelection]) {
        rows = current
        if case .cloud = source, !selectionEdited {
            // The original file metadata can arrive after the selection page opens.
            selected = ConversationShareSelection.defaults(in: rows, messageID: initialMessageID)
        } else {
            selected.formIntersection(rows.filter(\.eligible).map(\.id))
        }
    }
    private func generate() {
        job.start(rows: rows.filter { selected.contains($0.id) }, title: title, sessionID: sessionID, source: source)
    }
    private func goBack() {
        if job.output != nil { job.clearOutput() }
        else { job.cancel() }
    }
}

private struct SharePrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.lobsterFont(.buttonLabel)
            .frame(maxWidth: .infinity, minHeight: 52)
            .foregroundColor(LobsterTheme.Colors.primaryActionText)
            .background(LobsterTheme.Colors.primaryActionSurface.opacity(enabled ? (configuration.isPressed ? 0.8 : 1) : 0.35))
            .cornerRadius(14)
    }
}

struct FileShareSheet: UIViewControllerRepresentable {
    let item: Any
    var done: () -> Void = {}

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [item], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, completed, _, error in
            DispatchQueue.main.async {
                done()
                guard completed, error == nil else { return }
                Toast(text: L10n.text("share.operationSuccess"), duration: 1.8).show()
            }
        }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// One final file, with native pinch-to-zoom; no second HTML render in the preview.
private struct ConversationShareImageView: UIViewRepresentable {
    let url: URL
    let inset: CGFloat
    func makeUIView(context: Context) -> ImageScrollView { ImageScrollView(url: url, inset: inset) }
    func updateUIView(_ view: ImageScrollView, context: Context) {
        if view.paperInset != inset { view.paperInset = inset; view.refit() }
    }
    final class ImageScrollView: UIScrollView, UIScrollViewDelegate {
        private let imageView = UIImageView()
        private var fittedWidth: CGFloat = 0
        var paperInset: CGFloat
        init(url: URL, inset: CGFloat) {
            paperInset = inset
            super.init(frame: .zero)
            delegate = self
            backgroundColor = UIColor(LobsterTheme.Colors.surface)
            imageView.image = UIImage(contentsOfFile: url.path)
            imageView.frame = CGRect(origin: .zero, size: imageView.image?.size ?? .zero)
            imageView.layer.borderColor = UIColor(white: 0.89, alpha: 1).cgColor
            imageView.layer.masksToBounds = true
            contentInsetAdjustmentBehavior = .never
            showsHorizontalScrollIndicator = false
            addSubview(imageView)
            accessibilityLabel = L10n.text("conversation.share.image_preview")
            isAccessibilityElement = true
            accessibilityTraits = [.image, .adjustable]
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
        override func layoutSubviews() {
            super.layoutSubviews()
            guard bounds.width > 0, bounds.width != fittedWidth, let image = imageView.image else { return }
            fittedWidth = bounds.width
            contentInset = UIEdgeInsets(top: 4, left: paperInset, bottom: 20, right: paperInset)
            minimumZoomScale = (bounds.width - 2 * paperInset) / max(image.size.width, 1)
            maximumZoomScale = max(minimumZoomScale * 4, 1)
            zoomScale = minimumZoomScale
            contentSize = CGSize(width: image.size.width * zoomScale, height: image.size.height * zoomScale)
            imageView.layer.cornerRadius = paperInset > 0 ? 16 / zoomScale : 0
            imageView.layer.borderWidth = paperInset > 0 ? 1 / zoomScale : 0
            contentOffset = CGPoint(x: -paperInset, y: -4)
        }
        func refit() { fittedWidth = 0; setNeedsLayout() }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
        override func accessibilityIncrement() { setZoomScale(min(maximumZoomScale, zoomScale * 1.5), animated: false) }
        override func accessibilityDecrement() { setZoomScale(max(minimumZoomScale, zoomScale / 1.5), animated: false) }
    }
}
