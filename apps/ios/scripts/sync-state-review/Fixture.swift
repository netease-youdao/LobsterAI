
// Appended to a temporary copy only, for access to production ViewModel state.
extension RemoteSessionsViewModel {
    func seedSyncReview(failed: Bool, defaultArrived: Bool = false) {
        let args = ProcessInfo.processInfo.arguments
        var agentCapabilities = args.contains("--agent-management")
            ? ["agent_catalog_v1", "session_agent_v1", "agent_selection_v1"] : []
        if args.contains("--permissions") { agentCapabilities += ["session.permission_preset", "session.create_permission_preset"] }
        let agentCapabilityJSON = agentCapabilities.map { ",\"\($0)\"" }.joined()
        // Match the supported protocol and control capabilities so the review
        // does not accidentally show unrelated compatibility/offline warnings.
        capabilities = try! JSONDecoder().decode(RemoteCapabilities.self, from: Data("""
        {"enabled":true,"protocolVersions":[1],"projectionVersions":[5],
         "capabilities":["reply_content_v1","question_response_v1","input_schema_v2","model_selection_v1"\(agentCapabilityJSON)],
         "features":{"sessionRead":true,"sessionControl":true,"remoteApproval":true,"textInput":true,
           "fileUpload":false,"artifactDownload":false,"modelSelection":true,"cloudExecution":false},
         "limits":{"desktopLimitScope":"owner","maxRegisteredDesktops":10,"maxOnlineDesktops":5,
           "reconnectSlotRetentionSeconds":60,"maxSessionSubscriptions":10,"maxTextBytes":32768,
           "maxWsFrameBytes":1048576,"maxRemoteMessageBytes":1048576,"maxHttpResponseBytes":1048576,
           "maxPageSize":100,"heartbeatIntervalSeconds":15,"heartbeatTimeoutSeconds":45,
           "reconcileIntervalSeconds":30,"eventRetentionDays":30},"serverTime":"2026-10-28T12:25:36Z"}
        """.utf8))
        inputCapabilitiesByDevice["review-computer"] = RemoteInputCapabilities(
            deviceId: "review-computer", inputSchemaVersions: [2], modelCatalogVersion: "1", capabilities: [],
            purposes: RemoteInputPurposes(createSession: .init(supported: true, available: true),
                sendMessage: .init(supported: true, available: true)),
            features: RemoteInputFeatures(textInput: true, fileUpload: false, agentSelection: false,
                modelSelection: true, workspaceSelection: false, expertSuiteSelection: false, generationModelSelection: false),
            limits: RemoteInputLimits(maxTextBytes: 32768, maxAttachments: 0, preparationLifetimeSeconds: 60,
                readyLifetimeSeconds: 60, claimLeaseSeconds: 60, attachments: nil), models: [], serverTime: "2026-10-28T12:25:36Z")
        let historical = args.contains("--historical") || args.contains("--catalog")
        let session = RemoteSessionSummary(
            sessionId: "review-session", deviceId: "review-computer", deviceName: "我的电脑",
            deviceHostName: "MacBook Pro", deviceInstanceLabel: nil, devicePlatform: "macos",
            deviceAppVersion: "2026.10.28", deviceMetadataVersion: "1",
            title: failed ? "新任务" : "整理本周的项目进展", origin: "mobile", workspaceId: nil,
            preview: "", createdAt: "2026-10-28T12:25:36Z", updatedAt: "2026-10-28T12:25:36Z",
            localStatus: historical ? "completed" : failed ? "error" : "syncing", controlVersion: "0", inputVersion: nil,
            inputModel: nil, latestSeq: failed ? "6" : "0", syncStatus: failed ? "synced" : "syncing",
            syncedAt: nil, run: nil, summaryTruncated: false, agent: nil, deletionGuard: nil, hasExplicitNullRun: failed || historical)
        devices = [RemoteDesktopDevice(deviceId: session.deviceId, name: session.deviceName,
            hostName: "MacBook Pro", instanceLabel: "默认配置", platform: "macos", appVersion: "2026.10.28",
            metadataVersion: "1", protocolVersion: 1, connectionStatus: "online", connectionBlockReason: nil,
            lastSeenAt: nil, remoteEnabled: true, syncStatus: "synced",
            capabilities: ["session.create", "session.continue", "input_schema_v2", "model_selection_v1"] + agentCapabilities
                + (defaultArrived || args.contains("--desktop-read-only") ? ["permission.default.read-only"] : []),
            grant: RemoteDeviceGrant(grantId: "review-grant", status: "active", permissions: ["sessions:read", "sessions:control"]))]
        if args.contains("--agent-management") {
            var agents = [RemoteAgentCatalogItem(agentId: "main", name: "主 Agent", icon: nil, kind: "default",
                version: "1", enabled: true, defaultWorkspaceId: "review-workspace", workspaceAvailable: true,
                unavailableReason: nil, defaultModelLabel: "快速", defaultInput: nil)]
            if args.contains("--multiple-agents") || args.contains("--many-agents") {
                agents.append(RemoteAgentCatalogItem(agentId: "research", name: "内容创作", icon: "agent-avatar-svg:document", kind: "custom",
                    version: "1", enabled: true, defaultWorkspaceId: "review-workspace", workspaceAvailable: true,
                    unavailableReason: nil, defaultModelLabel: "Kimi K2.6", defaultInput: nil))
            }
            if args.contains("--many-agents") {
                let extra: [(String, String, String)] = [
                    ("files", "文件整理管家", "agent-avatar-svg:folder"),
                    ("custom-1", "自定义 1", "agent-avatar-svg:lobster"),
                    ("custom-2", "自定义 2", "agent-avatar-svg:headphones")
                ]
                for (id, name, icon) in extra {
                    agents.append(RemoteAgentCatalogItem(agentId: id, name: name, icon: icon, kind: "custom",
                        version: "1", enabled: true, defaultWorkspaceId: "review-workspace", workspaceAvailable: true,
                        unavailableReason: nil, defaultModelLabel: "Kimi K2.6", defaultInput: nil))
                }
            }
            agentCatalogs[session.deviceId] = RemoteAgentCatalog(deviceId: session.deviceId, catalogVersion: "1",
                defaultAgentId: "main", syncStatus: "ready", syncedAt: nil, items: agents)
        }
        if args.contains("--permissions") { activeSessionId = session.sessionId }
        sessions = [session]
        detail = RemoteSessionCache(session: session, messages: [], tools: [], approvals: [],
            messageTombstones: [:], messagesBeforeCursor: nil, toolsNextCursor: nil,
            approvalsNextCursor: nil, lastAppliedSeq: session.latestSeq, cacheGeneration: 1)
        detailSynchronizationState = (failed || historical) ? .ready : .afterReadFailure(code: 47014, reason: "SYNC_IN_PROGRESS", reasonDetail: "INITIAL_IMPORT")
        isCurrentControlReady = failed
        if !failed && !historical && !ProcessInfo.processInfo.arguments.contains("--history") {
            optimisticCreate = OptimisticCreateState(sessionId: session.sessionId, deviceId: session.deviceId,
                text: "帮我整理一下本周的项目进展", attachmentCount: 0, commandId: "review-command")
        }
        if args.contains("--cached-user-message") {
            setReplyFooterReview(completed: false)
            detail?.messages = Array(detail?.messages.prefix(1) ?? [])
        }
        if args.contains("--partial") {
            isShowingPartialData = true
            detailSynchronizationState = .syncing
        }
        if args.contains("--read-error") {
            detailSynchronizationState = .interrupted
            errorMessage = "读取失败，请重试"
        }
        if args.contains("--repair") || args.contains("--checking") {
            let reason = args.contains("--repair") ? "DISPLAY_REPAIR_DEFERRED" : "INPUT_CONTEXT_UNAVAILABLE"
            let details = try! JSONDecoder().decode(RemoteErrorDetails.self,
                from: Data("{\"reason\":\"SYNC_IN_PROGRESS\",\"reasonDetail\":\"\(reason)\",\"retryAfterMs\":2000}".utf8))
            handleDetailFailure(RemoteAPIError.server(status: 409, code: 47014, message: "test", details: details),
                                sessionId: session.sessionId, preservingHistory: true)
        }
        if args.contains("--catalog") {
            let data = try! JSONEncoder().encode(session)
            sessions = ["completed", "error", "idle", "running"].enumerated().map { index, status in
                var json = try! JSONSerialization.jsonObject(with: data) as! [String: Any]
                json["sessionId"] = "review-\(index)"
                json["title"] = ["历史任务已完成", "启动失败的任务", "尚未执行的任务", "需要核对的旧任务"][index]
                json["localStatus"] = status
                return try! JSONDecoder().decode(RemoteSessionSummary.self,
                    from: JSONSerialization.data(withJSONObject: json))
            }
        }
        if let flag = args.first(where: { $0.hasPrefix("--body-status=") }) {
            setBodyStatusReview(String(flag.dropFirst("--body-status=".count)))
        }
        if args.contains("--reply-footer") {
            setReplyFooterReview(completed: args.contains("--footer-completed"))
        }
        if args.contains("--refresh-limited") || args.contains("--refresh-failed") {
            setReplyFooterReview(completed: true)
            let error: RemoteAPIError = args.contains("--refresh-limited")
                ? .server(status: 429, code: 47011, message: "busy", details: nil)
                : .server(status: 503, code: 47003, message: "读取失败，请重试", details: nil)
            handleDetailFailure(error, sessionId: session.sessionId, preservingHistory: true, resubscribe: false)
        }
        // No user/context/bootstrap is set. Network requests and task execution remain unavailable.
    }
}

// Completed message fragments can arrive while their containing run is still active.
extension RemoteSessionsViewModel {
    func setReplyFooterReview(completed: Bool) {
        setBodyStatusReview(completed ? "succeeded" : "running")
        guard var cache = detail else { return }
        let args = ProcessInfo.processInfo.arguments
        func message(_ id: String, ordinal: Int, role: String = "assistant",
                     text: String, model: String, tool: Bool = false) -> RemoteMessageItem {
            var blocks: [[String: String]] = [["blockId": id + "-text", "type": "text", "text": text]]
            if tool {
                blocks.append(["blockId": id + "-tool", "type": "tool_input",
                               "toolCallId": id + "-call", "toolName": "Read", "text": "{}"])
            }
            let json: [String: Any] = [
                "messageId": id, "ordinal": String(ordinal), "revision": "1", "runId": "review-run",
                "role": role, "status": "complete", "createdAt": "2026-11-10T08:31:00Z",
                "projectionVersion": 5, "blocks": blocks, "contentState": "complete", "preview": "",
                "inputModel": ["modelRef": id, "version": "1", "source": "session", "displayName": model]
            ]
            return .message(try! JSONDecoder().decode(RemoteMessage.self,
                from: JSONSerialization.data(withJSONObject: json)))
        }
        cache.messages = [
            message("user", ordinal: 1, role: "user", text: "帮我整理报告", model: ""),
            message("intro", ordinal: 2, text: "先读取资料。", model: "过程模型甲",
                    tool: !args.contains("--footer-text-only")),
            message("middle", ordinal: 3, text: "继续整理内容。", model: "过程模型乙",
                    tool: !args.contains("--footer-text-only"))
        ]
        if !args.contains("--footer-no-answer") {
            cache.messages.append(message("final", ordinal: 4, text: "最终报告已整理完成。", model: "最终模型"))
        }
        detail = cache
    }
}

// Local state transitions for the production conversation status slot.
extension RemoteSessionsViewModel {
    func applyPermissionReceiptForReview() {
        guard var command = pendingCommands.values.first else { return }
        command.status = .applied
        pendingCommands[command.commandId] = command
        reconcilePermissionChange(command)
        // Simulate a successful read returning the old projection.
        if let cache = detail { detail = cache }
    }

    func applyNewPermissionSnapshotForReview() {
        guard var cache = detail else { return }
        var json = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(cache.session)) as! [String: Any]
        json["controlVersion"] = "2"
        json["permissionPreset"] = "read-only"
        cache.session = try! JSONDecoder().decode(RemoteSessionSummary.self, from: JSONSerialization.data(withJSONObject: json))
        detail = cache
    }

    func setBodyStatusReview(_ status: String, withApproval: Bool = false) {
        guard var cache = detail else { return }
        var json = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(cache.session)) as! [String: Any]
        json["run"] = ["runId": "review-run", "status": status, "statusVersion": "1"]
        json["controlVersion"] = "1"
        if ProcessInfo.processInfo.arguments.contains("--permissions") {
            json["permissionPreset"] = "workspace-write"
            json["inputModel"] = ["modelRef": "review-model", "version": "1", "source": "session",
                                  "displayName": "DeepSeek V3.2 Speciale · Thinking"]
        }
        json["syncStatus"] = "synced"
        cache.session = try! JSONDecoder().decode(RemoteSessionSummary.self,
            from: JSONSerialization.data(withJSONObject: json))
        let visibleError = ProcessInfo.processInfo.arguments.contains("--body-visible-error")
        let blockType = visibleError ? "error" : ProcessInfo.processInfo.arguments.contains("--drawer-markdown") ? "markdown" : "text"
        let blockText = visibleError ? "已有错误说明" : "已经整理了当前任务的部分内容。"
        cache.messages = [.message(try! JSONDecoder().decode(RemoteMessage.self, from: Data("""
        {"messageId":"review-answer","ordinal":"1","revision":"1","runId":"review-run",
         "role":"assistant","status":"complete","createdAt":"2026-10-30T00:00:00Z",
         "projectionVersion":5,"blocks":[{"type":"\(blockType)","text":"\(blockText)"}],
         "contentState":"complete","preview":""}
        """.utf8)))]
        cache.approvals = withApproval ? [RemoteApproval(approvalId: "review-approval", runId: "review-run",
            approvalVersion: "1", title: "确认继续操作", summary: "请在电脑确认本次操作的具体内容。",
            operationDigest: "digest", remoteAllowed: false, requiresLocalAction: true,
            expiresAt: "2099-01-01T00:00:00Z", status: "pending", resolvedAt: nil,
            summaryTruncated: nil, resolution: nil)] : []
        detail = cache
        sessions = [cache.session]
        optimisticCreate = nil
        detailSynchronizationState = .ready
        isCurrentControlReady = true
        if ProcessInfo.processInfo.arguments.contains("--status-control-unavailable") { capabilities = nil }
        if ProcessInfo.processInfo.arguments.contains("--permission-loading") {
            let request = RemoteCommandRequest.setPermissionPreset(deviceId: cache.session.deviceId,
                sessionId: cache.session.sessionId, controlVersion: cache.session.controlVersion,
                preset: .readOnly, expiresAt: "2099-01-01T00:00:00Z")
            let body = try! RemoteCommandCodec.encode(request)
            pendingCommands[request.commandId] = RemotePendingCommand(request: request,
                requestBody: body, bodyHash: RemoteCommandCodec.hash(body), status: .accepted,
                response: nil, firstSubmittedAt: Date(), nextReconcileAt: nil, updatedAt: Date())
        }
        if ProcessInfo.processInfo.arguments.contains("--status-pending-receipt") {
            let request = RemoteCommandRequest.sendMessage(deviceId: cache.session.deviceId,
                sessionId: cache.session.sessionId, controlVersion: "1", text: "继续任务",
                expiresAt: "2099-01-01T00:00:00Z")
            let body = try! RemoteCommandCodec.encode(request)
            let receipt = RemoteCommand(commandId: request.commandId, type: .sendMessage,
                deviceId: cache.session.deviceId, sessionId: cache.session.sessionId,
                runId: "review-run", status: "accepted", statusVersion: "1", acceptedAt: nil,
                updatedAt: "2026-10-30T00:00:00Z", expiresAt: request.expiresAt, result: nil, error: nil)
            pendingCommands[request.commandId] = RemotePendingCommand(request: request,
                requestBody: body, bodyHash: RemoteCommandCodec.hash(body), status: .accepted,
                response: receipt, firstSubmittedAt: Date(), nextReconcileAt: nil, updatedAt: Date())
        }
    }
}

// Exercise replacement of the retained conversation host while the drawer closes.
extension RemoteSessionsViewModel {
    func switchDrawerReviewSession() {
        guard var cache = detail else { return }
        var json = try! JSONSerialization.jsonObject(with: JSONEncoder().encode(cache.session)) as! [String: Any]
        json["sessionId"] = cache.session.sessionId == "review-session" ? "review-other" : "review-session"
        cache.session = try! JSONDecoder().decode(RemoteSessionSummary.self,
            from: JSONSerialization.data(withJSONObject: json))
        sessions = [cache.session]
        detail = cache
    }
}
