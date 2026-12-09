import SwiftUI

// These substitutes isolate rendering from the live service and login SDKs.
struct RemoteReplyContentReference: Codable, Equatable { let key: String }
struct RemoteCommonError: Codable, Equatable { let message: String }
struct RemoteMessage: Decodable { let messageId: String; let blocks: [RemoteContentBlock]; let contentState: String; let status: String; var preview: String = "" }
enum RemoteMessageItem {
    case message(RemoteMessage)
    var id: String { switch self { case .message(let m): return m.messageId } }
}
struct RemoteSession {}
struct RemoteSessionCache { var session = RemoteSession(); var messages: [RemoteMessageItem] = [] }
struct RemoteArtifactManifest {
    struct Latest { let fileName: String? }
    let artifactId: String
    let sessionId: String
    let name: String
    let availability: String
    let reason: String?
    let syncState: String?
    let latest: Latest?
}
struct RemoteMarkdownArtifactLinkContext {
    enum Availability {
        case ready, desktopOnly, syncing, notSynced, unavailable

        static func remoteFile(_ availability: String?, reason: String?, syncState: String? = nil) -> Self {
            if availability == "ready" { return .ready }
            if availability == "missing" || availability == "deleted" { return .unavailable }
            if reason == "upload_pending" || reason == "sync_pending" { return .syncing }
            if reason == nil, ["pending", "uploading", "validating"].contains(syncState ?? "") { return .syncing }
            if availability == "desktop_only" { return reason == nil && syncState == nil ? .notSynced : .desktopOnly }
            return .unavailable
        }
    }
    struct Entry { let id: String; let fileName: String; let availability: Availability; let canOpen: Bool }
    let entries: [Entry]
}
enum RemoteReplyContentLoadState { case loading(String), loaded(String), failed(String) }
final class RemoteSessionsViewModel: ObservableObject {
    var detail: RemoteSessionCache? = nil
    var artifacts: [RemoteArtifactManifest] = []
    @Published var states: [String: RemoteReplyContentLoadState] = [:]
    func supportsArtifactDownload(for session: RemoteSession) -> Bool { false }
    func loadReplyContent(_ block: RemoteContentBlock, sessionId: String, messageId: String, retry: Bool = false) {
        guard let key = block.contentRef?.key else { return }
        DispatchQueue.main.async { [self] in
            if key == "remote-input" {
                states[key] = .loaded(#"{"description":"加载后的命令描述","command":"remote command"}"#)
            } else if messageId == "output-message" {
                states[key] = retry ? .loaded("remote output") : .failed("重试加载结果")
            } else {
                states[key] = .failed("wrong output message")
            }
        }
    }
    func replyContentState(for reference: RemoteReplyContentReference, sessionId: String) -> RemoteReplyContentLoadState? {
        states[reference.key]
    }
}
enum RemoteGeneratedImagePresentation {
    static func text(_ text: String, type: String, artifacts: [RemoteContentBlock]) -> String { text }
}
enum RemoteCreditExhaustion { static func matches(_ text: String) -> Bool { false } }
struct RemoteCreditsExhaustedCard: View {
    var isHistorical = false
    var body: some View { EmptyView() }
}
enum Tone { case primary, process }
struct RemoteMarkdownView: View {
    let source: String
    var tone: Tone? = nil
    var isStreaming: Bool = false
    var prefersSmoothReveal: Bool = false
    var revealID: String? = nil
    var artifactLinks: RemoteMarkdownArtifactLinkContext = .init(entries: [])
    var onOpenArtifactLink: ((String) -> Void)? = nil
    var body: some View { Text(source) }
}
struct RemoteReadableText: View {
    let source: String
    let markdown: Bool
    var foregroundColor: Color = .primary
    var typography: LobsterTypography = .body
    var isStreaming: Bool = false
    var prefersSmoothReveal: Bool = false
    var revealID: String? = nil
    var body: some View { Text(source).lobsterFont(typography).foregroundColor(foregroundColor) }
}
enum RemoteISO8601 {
    static func date(from text: String) -> Date? { ISO8601DateFormatter().date(from: text) }
}
enum RemoteSessionTimeFormatter {
    static func string(from date: Date) -> String { date.description }
}

struct ActivityHarness: View {
    @StateObject private var model = RemoteSessionsViewModel()
    @State private var completed = false
    @State private var revision = 0
    let remote = ProcessInfo.processInfo.arguments.contains("--remote")
    private var desktopLabels: [(String, String)] {
        if ProcessInfo.processInfo.arguments.contains("--basic-labels") {
            return [("Bash", "{}"), ("Read", "{}"), ("Write", "{}"), ("Edit", "{}"),
                    ("Edit", #"{"path":"/tmp/app.swift"}"#), ("sessions_spawn", "{}")]
        }
        return [
        ("web_search", #"{"query":"SwiftUI"}"#),
        ("tavily__tavily_search", #"{"query":"LobsterAI"}"#),
        ("progress_card", #"{"plan":[{"step":"Research","status":"completed"},{"step":"Build","status":"pending"}]}"#),
        ("process", #"{"action":"poll"}"#),
        ("view_image", #"{"paths":["/tmp/cover.png"]}"#),
        ("sessions_yield", "{}"),
        ("lobsterai_image_generate", #"{"action":"status","taskId":"image"}"#),
        ("lobster-excel__excel_read", "{}")
        ]
    }

    private func block(_ value: [String: Any]) -> RemoteContentBlock {
        try! JSONDecoder().decode(RemoteContentBlock.self, from: JSONSerialization.data(withJSONObject: value))
    }
    private var input: RemoteContentBlock {
        remote ? block(["type": "tool_input", "toolName": "Bash", "toolCallId": "call", "contentRef": ["key": "remote-input"]])
        : block(["type": "tool_input", "toolName": "Bash", "toolCallId": "call",
                 "text": #"{"description":"检查 python-pptx 是否可用","command":"python -c import_pptx"}"#])
    }
    private var output: RemoteResponseBlock? {
        if remote {
            return RemoteResponseBlock(block: block(["type": "tool_output", "toolCallId": "call",
                "contentRef": ["key": "remote-output"]]), messageId: "output-message")
        }
        return completed ? RemoteResponseBlock(block: block(["type": "tool_output", "toolCallId": "call",
            "text": "pptx available"]), messageId: "output-message") : nil
    }
    private func row(_ block: RemoteContentBlock, output: RemoteResponseBlock? = nil,
                     tool: RemoteToolState? = nil, active: Bool = false) -> some View {
        RemoteReplyBlockView(viewModel: model, block: block, responseArtifacts: [], pairedToolOutput: output,
            toolState: tool, allowsToolActivity: active, sessionId: "session", messageId: "input-message",
            isThinkingActive: false, isNestedThinking: true)
    }
    var body: some View {
        VStack {
            HStack {
                Button("Update") { revision += 1 }.accessibilityIdentifier("update")
                Button("Complete") { completed = true }.accessibilityIdentifier("complete")
            }
            .font(.system(size: 14))
            Text("revision \(revision)").font(.system(size: 12)).accessibilityIdentifier("revision")
            ScrollView {
                RemoteResponseActivityView(header: "执行过程", isLive: false) {
                    VStack(alignment: .leading, spacing: 0) {
                        if ProcessInfo.processInfo.arguments.contains("--desktop-labels") {
                            ForEach(desktopLabels.indices, id: \.self) { index in
                                row(block(["type": "tool_input", "toolName": desktopLabels[index].0,
                                    "text": desktopLabels[index].1]), active: !completed)
                            }
                        } else if ProcessInfo.processInfo.arguments.contains("--file-edit") {
                            row(block(["type": "tool_input", "toolName": "Edit", "text": #"{"path":"/tmp/build.js","edits":[{"oldText":"const value = 1;","newText":"const value = 2;"},{"oldText":"remove me","newText":""},{"oldText":"","newText":"insert me"}]}"#]), output: completed ? RemoteResponseBlock(
                                block: block(["type": "tool_output", "text": "Successfully replaced 1 block"]),
                                messageId: "output-message") : nil, active: !completed)
                        } else if ProcessInfo.processInfo.arguments.contains("--web-fetch") {
                            ForEach(["wttr.in", "wttr.is"], id: \.self) { host in
                                row(block(["type": "tool_input", "toolName": "web_fetch", "toolCallId": host,
                                    "text": "{\"url\":\"https://\(host)/Beijing?format=3\"}"]),
                                    tool: RemoteToolState(toolCallId: host, runId: nil, revision: "1", name: "web_fetch",
                                        status: "failed", summary: "", startedAt: nil, finishedAt: nil,
                                        error: .init(message: "Request failed"), summaryTruncated: nil))
                            }
                            row(block(["type": "tool_input", "toolName": "web_fetch", "toolCallId": "ipinfo",
                                "text": #"{"url":"https://ipinfo.io/json"}"#]), output: completed ? RemoteResponseBlock(
                                    block: block(["type": "tool_output", "text": "Location loaded"]), messageId: "output-message") : nil,
                                active: !completed)
                        } else if ProcessInfo.processInfo.arguments.contains("--icon-types") {
                            ForEach(["exec", "Read", "apply_patch", "grep", "web_search", "view_image", "sessions_spawn", "progress_card", "cron", "unknown_tool"], id: \.self) { name in
                                row(block(["type": "tool_input", "toolName": name, "text": "{\"description\":\"检查命令执行结果\"}"]))
                            }
                            row(block(["type": "notice", "text": "", "display": ["kind": "context_compaction", "status": "completed"]]))
                        } else {
                            row(block(["type": "thinking", "text": "分析测试内容\n第二行详细推理"])).accessibilityIdentifier("thinking")
                            row(input, output: output, active: !completed).accessibilityIdentifier("command")
                            row(block(["type": "tool_input", "toolName": "Read", "text": #"{"file_path":"C:\\skills\\SKILL.md"}"#]))
                                .accessibilityIdentifier("history")
                            row(block(["type": "tool_input", "toolName": "Bash", "text": #"{"command":"exit 1","description":"失败步骤"}"#]),
                                tool: RemoteToolState(toolCallId: "failed", runId: nil, revision: "1", name: "Bash", status: "failed",
                                    summary: "", startedAt: nil, finishedAt: nil, error: .init(message: "command failed"), summaryTruncated: nil))
                            row(block(["type": "tool_input", "toolName": "Bash", "text": #"{"description":"取消步骤"}"#]),
                                tool: RemoteToolState(toolCallId: "cancelled", runId: nil, revision: "1", name: "Bash", status: "cancelled",
                                    summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil))
                        }
                    }
                }
            }
        }
        .padding(16)
        .frame(maxWidth: 375)
        .background(LobsterTheme.Colors.canvas)
    }
}

struct WindowActivityHarness: View {
    @StateObject private var model = RemoteSessionsViewModel()
    @State private var updated = false
    @State private var thinkingRevision = 0
    private var thinkingText: String {
        guard ProcessInfo.processInfo.arguments.contains("--stream-thinking") else {
            return "正在核对文本布局和字号，接下来调整标题与指标的对齐方式。这里是完整的思考内容，用来验证手机上的两行预览，以及点开之后查看完整内容的交互。"
        }
        let values = [
            "检查布局",
            "",
            String(repeating: "持续分析页面与文字布局。", count: 35),
            String(repeating: "继续细化交互与排版细节。", count: 40),
            "<signature>sig-only</signature>\n   ",
            "结束这一段\n\n下一段"
        ]
        return values[thinkingRevision % values.count]
    }
    @State private var completed = ProcessInfo.processInfo.arguments.contains("--completed-history")
    private var blocks: [RemoteResponseBlock] {
        if ProcessInfo.processInfo.arguments.contains("--long-rows") {
            let names = ["Bash", "Read", "Edit", "unknown_tool"]
            return names.enumerated().map { index, name in
                let argument = index == 0 ? ["description": String(repeating: "检查桌面与演示文稿相关依赖并生成预览", count: 5), "command": "full-command-details"]
                    : ["file_path": "/tmp/" + String(repeating: "布局与交互检查文件", count: 8) + ".md"]
                let json: [String: Any] = ["blockId": "long-\(index)", "type": "tool_input", "toolName": name,
                    "toolCallId": "long-\(index)", "text": String(data: try! JSONSerialization.data(withJSONObject: argument), encoding: .utf8)!]
                return RemoteResponseBlock(block: try! JSONDecoder().decode(RemoteContentBlock.self,
                    from: JSONSerialization.data(withJSONObject: json)), messageId: "long-message")
            }
        }
        return (1...(updated ? 8 : 7)).map { index in
            let json: [String: Any] = ["blockId": "step-\(index)", "type": "tool_input", "toolName": "Bash",
                "toolCallId": "call-\(index)", "text": "{\"description\":\"步骤 \(index)\",\"command\":\"command-\(index)\"}"]
            return RemoteResponseBlock(block: try! JSONDecoder().decode(RemoteContentBlock.self,
                from: JSONSerialization.data(withJSONObject: json)), messageId: "message")
        } + [RemoteResponseBlock(block: try! JSONDecoder().decode(RemoteContentBlock.self,
            from: JSONSerialization.data(withJSONObject: ["blockId": "thinking", "type": "thinking", "text": thinkingText])), messageId: "message")]
    }
    private var weatherMessages: [RemoteMessage] {
        guard ProcessInfo.processInfo.arguments.contains("--weather") else { return [] }
        return try! JSONDecoder().decode([RemoteMessage].self, from: Data(RemoteWeatherProjectionFixture.json.utf8))
    }
    private var tools: [RemoteToolState] {
        guard ProcessInfo.processInfo.arguments.contains("--failed-history") else { return [] }
        return [RemoteToolState(toolCallId: "call-2", runId: nil, revision: "1", name: "Bash",
            status: ProcessInfo.processInfo.arguments.contains("--cancelled") ? "cancelled" : "failed",
            summary: "", startedAt: nil, finishedAt: nil, error: nil, summaryTruncated: nil)]
    }
    private var sections: [RemoteResponseSection] {
        if !weatherMessages.isEmpty {
            return RemoteResponseLayout.sections(weatherMessages.map(RemoteMessageItem.message))
        }
        // Real projection shape: separate messages with blank streamed text between
        // work items. The production section builder and completion gate choose the UI.
        var items = blocks.enumerated().flatMap { index, row -> [RemoteMessageItem] in
            let blank = try! JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
            {"blockId":"blank-\(index)","type":"markdown","text":" "}
            """.utf8))
            return [.message(RemoteMessage(messageId: "message-\(index)", blocks: [row.block, blank],
                                           contentState: "complete", status: completed ? "complete" : "streaming")),
                    .message(RemoteMessage(messageId: "empty-\(index)", blocks: [], contentState: "complete", status: "streaming"))]
        }
        if completed && !ProcessInfo.processInfo.arguments.contains("--file-only") {
            let answer = try! JSONDecoder().decode(RemoteContentBlock.self, from: Data("""
            {"blockId":"answer","type":"markdown","text":"任务已完成"}
            """.utf8))
            items.append(.message(RemoteMessage(messageId: "answer", blocks: [answer], contentState: "complete", status: "complete")))
        }
        return RemoteResponseLayout.sections(items)
    }
    private func steps(_ section: RemoteResponseSection, live: Bool, expanded: Bool) -> some View {
        RemoteActivityWindowView(blocks: section.blocks, tools: tools, isLive: live, blockForEntry: \.block) { row, expansionChanged in
            RemoteReplyBlockView(viewModel: model, block: row.block, responseArtifacts: [], pairedToolOutput: weatherMessages.compactMap { message in
                                     message.blocks.first { $0.type == "tool_output" && $0.toolCallId == row.block.toolCallId }
                                         .map { RemoteResponseBlock(block: $0, messageId: message.messageId) }
                                 }.first,
                                 toolState: tools.first { $0.toolCallId == row.block.toolCallId },
                                 allowsToolActivity: false, sessionId: "session", messageId: row.messageId,
                                 isThinkingActive: live && row.block.type == "thinking", isNestedThinking: true,
                                 onExpansionChanged: expansionChanged)
        }
        .environment(\.compactCloudActivity, ProcessInfo.processInfo.arguments.contains("--cloud-activity"))
    }
    var body: some View {
        VStack {
            HStack {
                Button("Update") { if ProcessInfo.processInfo.arguments.contains("--stream-thinking") { thinkingRevision += 1 } else { updated = true } }.accessibilityIdentifier("update")
                Button("Complete") { completed = true }.accessibilityIdentifier("complete")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    let presentation = RemoteResponseLayout.processPresentation(in: sections, isInProgress: !completed, tools: tools)
                    RemoteResponseProcessView(presentation: presentation) { displayed, expanded in
                        ForEach(displayed) { section in
                            if section.isActivity {
                                steps(section, live: !completed && section.id == displayed.last?.id, expanded: expanded)
                            } else {
                                ForEach(section.blocks) { Text($0.block.text ?? "") }
                            }
                        }
                    }
                    if !completed { RemoteActiveProcessIndicator(label: L10n.text("remote.activity.thinking")) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(16)
        .frame(maxWidth: ProcessInfo.processInfo.arguments.contains("--wide") ? .infinity : (ProcessInfo.processInfo.arguments.contains("--long-rows") ? 320 : (ProcessInfo.processInfo.arguments.contains("--landscape") ? .infinity : 375)))
        .background(LobsterTheme.Colors.canvas)
    }
}

struct TableActivityHarness: View {
    @StateObject private var model = RemoteSessionsViewModel()
    @State private var updated = false
    private let table = """
    Name                                      Length LastWriteTime
    ----                                      ------ -------------
    .cowork-temp                                      2026/10/22 14:40:49
    Hardware_TestTools_V3.3.2.exe_extracted       1234 2026/6/10 18:37:23
    """
    private func block(_ value: [String: Any]) -> RemoteContentBlock {
        try! JSONDecoder().decode(RemoteContentBlock.self, from: JSONSerialization.data(withJSONObject: value))
    }
    var body: some View {
        VStack {
            Button("Update") { updated = true }.accessibilityIdentifier("update")
            List {
                RemoteReplyBlockView(viewModel: model,
                    block: block(["type": "tool_input", "toolName": "Bash", "text": #"{"command":"ls","description":"查看文件清单"}"#]),
                    responseArtifacts: [],
                    pairedToolOutput: RemoteResponseBlock(block: block(["type": "tool_output", "text": table + (updated ? "\nnew-file                                    5678 2026/10/28 15:00:00" : "")]), messageId: "output"),
                    toolState: nil, allowsToolActivity: false, sessionId: "session", messageId: "input",
                    isThinkingActive: false, isNestedThinking: true)
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                    .listRowBackground(LobsterTheme.Colors.canvas)
                Text("列表结束").padding(.top, 20)
            }
            .listStyle(PlainListStyle())
        }
        .padding(16)
        .frame(maxWidth: ProcessInfo.processInfo.arguments.contains("--wide") ? .infinity : (ProcessInfo.processInfo.arguments.contains("--long-rows") ? 320 : (ProcessInfo.processInfo.arguments.contains("--landscape") ? .infinity : 375)))
        .background(LobsterTheme.Colors.canvas)
    }
}

struct OfflineActivityHarness: View {
    @StateObject private var model = RemoteSessionsViewModel()
    @State private var offline = false
    private var notice: String? {
        RemoteActivityPresentation.interruptionMessage(networkAvailable: true, syncInterrupted: false,
            runStatus: "running", noProgressSeconds: 0, desktopOffline: offline)
    }
    private var thinking: RemoteContentBlock {
        try! JSONDecoder().decode(RemoteContentBlock.self, from: Data(#"{"type":"thinking","text":"已有思考内容"}"#.utf8))
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Button(offline ? "Reconnect" : "Disconnect") { offline.toggle() }
                .accessibilityIdentifier("presence-toggle")
            Text("running").accessibilityIdentifier("actual-run-status")
            if let notice = notice { Text(L10n.source(notice)) }
            RemoteReplyBlockView(viewModel: model, block: thinking, responseArtifacts: [],
                pairedToolOutput: nil, toolState: nil, allowsToolActivity: false,
                sessionId: "session", messageId: "reply", isThinkingActive: notice == nil)
        }
        .padding(16)
        .frame(maxWidth: 375)
        .background(LobsterTheme.Colors.canvas)
    }
}
struct ErrorDetailsHarness: View {
    var body: some View {
        List {
            VStack(alignment: .leading, spacing: 16) {
                Text("执行过程")
                RemoteReplyErrorCard(text: """
                模型响应超时，请稍后重试。
                provider: lobsterai-server
                model: glm-5.3-flash
                modelSource: lobsterai-plan
                failoverReason: timeout
                providerRuntimeFailureKind: timeout
                rawErrorMessage: LLM request timed out.
                rawErrorPreview: terminated
                """)
                Text("后续内容").accessibilityIdentifier("after-error")
            }
            .listRowBackground(LobsterTheme.Colors.canvas)
        }
        .listStyle(PlainListStyle())
        .frame(maxWidth: 375)
    }
}

final class HarnessAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        ProcessInfo.processInfo.arguments.contains("--landscape") ? .landscapeLeft : .allButUpsideDown
    }
}
@main struct ActivityDisplayApp: App {
    @UIApplicationDelegateAdaptor(HarnessAppDelegate.self) private var appDelegate
    init() { L10n.configure(language: ProcessInfo.processInfo.arguments.contains("--english") ? .english : .simplifiedChinese) }
    var body: some Scene {
        WindowGroup {
            Group {
                if ProcessInfo.processInfo.arguments.contains("--window-test") {
                    WindowActivityHarness()
                } else if ProcessInfo.processInfo.arguments.contains("--table-test") {
                    TableActivityHarness()
                } else if ProcessInfo.processInfo.arguments.contains("--error-details") {
                    ErrorDetailsHarness()
                } else if ProcessInfo.processInfo.arguments.contains("--offline-test") {
                    OfflineActivityHarness()
                } else {
                    ActivityHarness()
                }
            }
                .onAppear {
                    if ProcessInfo.processInfo.arguments.contains("--landscape") {
                        DispatchQueue.main.async {
                            if #available(iOS 16.0, *), let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft))
                            }
                        }
                    }
                }
                .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--dark") ? .dark : .light)
                .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--large") ? .accessibilityExtraExtraExtraLarge : .large)
        }
    }
}
