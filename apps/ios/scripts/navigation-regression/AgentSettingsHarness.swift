import SwiftUI

// The drawer can host agent settings through the session model. Keep that service boundary offline.
final class RemoteSessionsViewModel: ObservableObject {
    let devices: [RemoteDesktopDevice] = []
    let agentCatalogs: [String: RemoteAgentCatalog] = [:]
    let settingsConversation = RemoteSettingsConversation()
    func modelPickerItems(on device: RemoteDesktopDevice) -> [RemoteModelCatalogItem] { [] }
    func settingsReader(deviceID: String, agentID: String) -> RemoteAgentSettingsReader? { nil }
    func refreshInputMetadata(on device: RemoteDesktopDevice) {}
    func observeSettingsConversation(deviceID: String, agentID: String, section: RemoteAgentSettingsSection, sourceSessionID: String?) {}
}

enum RemoteSyncDiagnostics {
    static func record(_ message: String) {}
}

/// Uses the production settings view and asynchronous reader with deterministic wire data.
struct AgentSettingsBackHarness: View {
    @State private var presented = false
    @State private var savedValues: [RemoteAgentSettingsSection: [String: Any]] = [:]
    @State private var pendingReceipt: (() -> Void)?
    @State private var readbackTimeouts = 0
    @State private var capabilityChecks = 0
    @StateObject private var conversation = RemoteSettingsConversation()
    @State private var defaultsRevision = 0
    @State private var seededLegacyDraft = false
    private var catalog: [RemoteAgentCatalogItem] {
        var items: [RemoteAgentCatalogItem] = [
            ("helper", "协作助手", "2", "briefcase"),
            ("research", "研究助手", "1", "brain"),
            ("writing", "写作助手", "1", "creation")
        ].map { id, name, version, icon in
            .init(agentId: id, name: name, icon: "agent-avatar-svg:" + icon, kind: "custom", version: version,
                  enabled: true, defaultWorkspaceId: nil, workspaceAvailable: true,
                  unavailableReason: nil, defaultModelLabel: nil, defaultInput: nil)
        }
        if ProcessInfo.processInfo.arguments.contains("--settings-model-update") {
            items.insert(
                .init(agentId: "main", name: "主 Agent", icon: nil, kind: "main", version: "1",
                      enabled: true, defaultWorkspaceId: "ws-main", workspaceAvailable: true,
                      unavailableReason: nil, defaultModelLabel: "当前模型",
                      defaultInput: .init(modelRef: "current-model", modelVersion: "1", thinkingLevel: "low")),
                at: 0
            )
        }
        return items
    }
    private var models: [RemoteModelCatalogItem] {
        guard ProcessInfo.processInfo.arguments.contains("--settings-model-update") else { return [] }
        return [("current-model", "当前模型"), ("fixture-model", "测试模型")].map { ref, name in
            .init(modelRef: ref, version: "1", source: .subscription,
                displayName: name, providerLabel: nil,
                available: !(ProcessInfo.processInfo.arguments.contains("--locked-models") && ref == "fixture-model"),
                unavailableReason: ProcessInfo.processInfo.arguments.contains("--locked-models") && ref == "fixture-model" ? "PERMISSION_DENIED" : nil,
                inputCapabilities: .init(text: true, image: false, toolCalling: false),
                thinking: .init(options: ["off", "low", "high"], default: "low"))
        }
    }
    private var reader: RemoteAgentSettingsReader {
        let allowsUpdates = ProcessInfo.processInfo.arguments.contains("--settings-update")
        let allowsModelUpdate = !models.isEmpty
        var reader = RemoteAgentSettingsReader(capabilities: { reply in
            if ProcessInfo.processInfo.arguments.contains("--settings-service-unavailable") {
                reply(.failure(RemoteAgentSettingsFailure(reason: "SERVER_SETTINGS_UNAVAILABLE")))
                return
            }
            capabilityChecks += 1
            let denied = ProcessInfo.processInfo.arguments.contains("--settings-denied") ||
                (ProcessInfo.processInfo.arguments.contains("--settings-auto-binding") && capabilityChecks < 3)
            let payload = """
            {"deviceId":"test","agentId":"main","schemaVersion":1,"supported":true,"online":true,"sharedOnDevice":true,
             "binding":{"id":"b","version":"1","accountEpoch":"1"},
             "sections":{
               "model":{"readable":\(!denied),"directEditable":true,"conversationEditable":false},
               "collaboration":{"readable":\(!denied),"directEditable":\(allowsUpdates),"conversationEditable":false},
               "identity":{"readable":\(!denied),"directEditable":false,"conversationEditable":true},
               "memory":{"readable":\(!denied),"directEditable":false,"conversationEditable":false},
               "userProfile":{"readable":\(!denied),"directEditable":false,"conversationEditable":false}
             },
             "serverTime":"2026-11-06T09:00:00Z"}
            """
            reply(Result { try JSONDecoder().decode(RemoteAgentSettingsCapabilities.self, from: Data(payload.utf8)) })
        }, read: { request, reply in
            if savedValues[request.section] != nil, readbackTimeouts > 0 {
                readbackTimeouts -= 1
                if let status = ProcessInfo.processInfo.environment["SETTINGS_READBACK_HTTP"].flatMap(Int.init) {
                    reply(.failure(RemoteAgentSettingsFailure(reason: "UNKNOWN", httpStatus: status)))
                } else {
                    reply(.failure(RemoteAgentSettingsFailure(reason: "TIMEOUT")))
                }
                return
            }
            var value: [String: Any]
            switch request.section {
            case .model:
                value = allowsModelUpdate
                    ? ["selectionState": "available", "modelRef": "current-model", "modelVersion": "1", "thinkingLevel": "low"]
                    : ["selectionState": "unconfigured", "inherited": true]
            case .collaboration: value = ["selected": [["agentId": "research", "agentVersion": "1"],
                                                        ["agentId": "writing", "agentVersion": "1"]], "candidates": [
                ["agentId": "helper", "agentVersion": "2", "name": "协作助手"],
                ["agentId": "research", "agentVersion": "1", "name": "研究助手"],
                ["agentId": "writing", "agentVersion": "1", "name": "写作助手"]
            ], "requiresLocalCleanup": false]
            case .identity:
                value = ["text": """
                # 角色定位

                你是 **LobsterAI** 的全场景个人助理 Agent，7×24 小时在线协助处理工作与日常任务。

                ## 核心工作原则
                - **结论先行**：直接给出清晰答案，减少客套废话
                - 遇到高风险操作先向用户确认，再执行 `shell` 或文件写入
                - [x] 保持与工作目录 `Obsidian Vault` 同步
                - [ ] 定期整理每周任务复盘

                > 输出风格：专业、简洁、有条理，必要时用表格对比关键方案。

                | 场景 | 默认策略 |
                | --- | --- |
                | 信息整理 | 分点摘要 + 行动项 |
                | 代码调试 | 定位根因 + 最小改动 |
                """]
            default: value = ["text": String(repeating: "你是一位简洁、可靠的工作助手。帮助用户梳理信息，清晰表达，并尊重用户的选择。\n\n", count: 12)]
            }
            if request.section == .collaboration {
                if ProcessInfo.processInfo.arguments.contains("--settings-collaboration-partial") {
                    value["requiresLocalCleanup"] = true
                }
                let cleanup = ProcessInfo.processInfo.arguments.contains("--settings-collaboration-cleanup")
                if cleanup || ProcessInfo.processInfo.arguments.contains("--settings-collaboration-empty") {
                    value["selected"] = [] as [[String: Any]]
                    value["requiresLocalCleanup"] = cleanup
                }
                if ProcessInfo.processInfo.arguments.contains("--settings-collaboration-legacy") {
                    value.removeValue(forKey: "requiresLocalCleanup")
                }
            }
            var revision = conversation.revision(for: request.section) ?? "r1"
            if let saved = savedValues[request.section] {
                value.merge(saved) { _, new in new }
                revision = "r2"
            } else if revision == "r2" { value = ["text": "这是本次对话修改后保存的助手身份。"] }
            var result: [String: Any] = ["revision": revision, "value": value, "documentState": "present", "readAt": "2026-11-06T09:00:00Z"]
            if ProcessInfo.processInfo.arguments.contains("--settings-expired-result") {
                result["expiresAt"] = "2026-11-06T08:59:59Z"
            }
            let object: [String: Any] = ["operationId": request.operationId, "type": "read", "section": request.section.rawValue,
                "status": "succeeded", "result": result]
            let delay = ProcessInfo.processInfo.arguments.contains("--settings-slow-read") ? 2.5 : 0.2
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                reply(Result { try JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: JSONSerialization.data(withJSONObject: object)) })
            }
        }, operation: { _, reply in reply(.failure(RemoteAgentSettingsFailure(reason: "UNKNOWN"))) })
        if allowsUpdates || allowsModelUpdate {
            reader.update = { request, reply in
                let valid: Bool
                switch request.value {
                case .model(let ref, let version, let thinking):
                    valid = allowsModelUpdate && ref == "fixture-model" && version == "1" && thinking == nil
                case .collaboration(let selected):
                    valid = allowsUpdates && selected.first?.agentId == "helper"
                }
                guard request.expectedRevision == "r1", valid else {
                    reply(.failure(RemoteAgentSettingsFailure(reason: "INVALID_TEST_UPDATE", httpStatus: 400)))
                    return
                }
                if ProcessInfo.processInfo.arguments.contains("--settings-reject-update") {
                    reply(.failure(RemoteAgentSettingsFailure(reason: "SETTINGS_REVISION_CONFLICT", httpStatus: 409)))
                    return
                }
                switch request.value {
                case let .model(ref, version, thinking):
                    savedValues[.model] = ["modelRef": ref, "modelVersion": version, "thinkingLevel": thinking as Any? ?? NSNull()]
                case let .collaboration(selected):
                    savedValues[.collaboration] = ["selected": selected.map { ["agentId": $0.agentId, "agentVersion": $0.agentVersion] }]
                }
                readbackTimeouts = Int(ProcessInfo.processInfo.environment["SETTINGS_READBACK_TIMEOUTS"] ?? "") ?? 0
                let operation: [String: Any] = ["operationId": request.operationId, "type": "update",
                    "section": request.section.rawValue, "status": "applied",
                    "result": ["revision": "r2", "effect": "future_safe_boundary"]]
                let receipt = { reply(Result { try JSONDecoder().decode(RemoteAgentSettingsOperation.self, from: JSONSerialization.data(withJSONObject: operation)) }) }
                if ProcessInfo.processInfo.arguments.contains("--settings-receipt-after-navigation") {
                    pendingReceipt = receipt
                } else {
                    receipt()
                }
            }
        }
        return reader
    }
    var body: some View {
        ZStack {
            VStack {
                Button("主 Agent") { presented = true }.accessibilityIdentifier("home.currentAgent")
                Text("Home retained").accessibilityIdentifier("home.retained")
                Text("原有未发送内容").accessibilityIdentifier("fixture.existingDraft")
                Spacer()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(LobsterTheme.Colors.surface.ignoresSafeArea())
            .allowsHitTesting(!presented).accessibilityHidden(presented)
            if presented {
                AgentSettingsView(context: AgentSettingsContext(deviceID: "test", agentID: "main", name: "主 Agent", icon: nil),
                                  owner: "navigation-regression", candidates: catalog, models: models,
                                  deviceName: "MacBook Pro", deviceOnline: true,
                                  reader: reader, conversation: conversation,
                                  observeConversation: { _ in }, onDetailPresentationChanged: { visible in
                                      if visible, let receipt = pendingReceipt {
                                          pendingReceipt = nil
                                          receipt()
                                      }
                                  }) { withAnimation(.easeOut(duration: 0.22)) { presented = false } }
                    // Reproduce the stale SwiftUI phase seen under the production UIKit host.
                    .environment(\.scenePhase, .background)
                    .transition(.lobsterPage)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if ProcessInfo.processInfo.arguments.contains("--settings-defaults-observer") {
                Text(String(defaultsRevision)).accessibilityIdentifier("settings.defaultsRevision")
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UserDefaults.didChangeNotification)) { _ in
            if ProcessInfo.processInfo.arguments.contains("--settings-defaults-observer") {
                defaultsRevision += 1
            }
        }
        .frame(maxWidth: ProcessInfo.processInfo.arguments.contains("--settings-compact") ? 375 : .infinity)
        .onAppear {
            if ProcessInfo.processInfo.arguments.contains("--settings-defaults-observer"), !seededLegacyDraft {
                seededLegacyDraft = true
                let scope = try! JSONEncoder().encode(["navigation-regression", "test", "main"])
                UserDefaults.standard.set(Data("legacy private draft".utf8),
                    forKey: "agentSettings.localDraft.v1." + scope.base64EncodedString())
            }
            if ProcessInfo.processInfo.arguments.contains("--landscape"), #available(iOS 16.0, *),
               let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: .landscapeLeft))
            }
        }
        .environment(\.sizeCategory, ProcessInfo.processInfo.arguments.contains("--settings-large") ? .accessibilityExtraExtraExtraLarge : .large)
        .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("--settings-dark") ? .dark : .light)
    }
}
