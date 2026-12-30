import Foundation
import SQLite3
import os.log

enum RemoteStoreError: LocalizedError {
    case unavailable
    case cacheCleared
    case staleSnapshot
    case incompatibleSchema(Int32)
    case sqlite(Int32)
    case encoding
    case commandConflict
    case deletionConflict
    case mobileConnectionConflict
    case deviceConnectionConflict

    var errorDescription: String? {
        switch self {
        case .unavailable, .sqlite, .encoding, .cacheCleared, .staleSnapshot:
            return L10n.source("远程缓存暂不可用。")
        case .incompatibleSchema:
            return L10n.source("远程缓存版本暂不兼容。")
        case .commandConflict:
            return L10n.source("命令标识与已保存请求不一致。")
        case .deletionConflict:
            return L10n.source("删除请求标识与已保存内容不一致。")
        case .mobileConnectionConflict:
            return L10n.source("连接操作标识与已保存内容不一致。")
        case .deviceConnectionConflict:
            return L10n.source("电脑连接操作标识与已保存内容不一致。")
        }
    }
}

protocol RemoteSessionCacheStoring: AnyObject {
    var conversationCacheEpoch: Int { get }
    func saveSessionSummaries(
        _ items: [RemoteSessionSummary], scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func replaceSessionCatalog(
        _ items: [RemoteSessionSummary], scope: RemoteOwnerScope,
        replacingFirstPage: Bool, startingRank: Int,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadSessionCatalog(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteSessionSummary], RemoteStoreError>) -> Void
    )
    func replaceSessionSnapshot(
        _ snapshot: RemoteSessionSnapshot, scope: RemoteOwnerScope,
        preservingHistoryFrom: RemoteSessionCache?,
        completion: @escaping (Result<RemoteSessionCache, RemoteStoreError>) -> Void
    )
    func loadSessionCache(
        sessionId: String, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteSessionCache?, RemoteStoreError>) -> Void
    )
    func persistSessionCache(
        _ cache: RemoteSessionCache, scope: RemoteOwnerScope,
        completion: @escaping (Result<Void, RemoteStoreError>) -> Void
    )
    func persistSessionEvent(
        _ event: RemoteSessionEvent, resultingCache: RemoteSessionCache, scope: RemoteOwnerScope,
        completion: @escaping (Result<Void, RemoteStoreError>) -> Void
    )
    func deleteSession(sessionId: String, scope: RemoteOwnerScope, confirmed: Bool)
    func deleteSessions(deviceId: String, scope: RemoteOwnerScope)
}

extension RemoteSessionCacheStoring {
    var conversationCacheEpoch: Int { 0 }
    func replaceSessionSnapshot(
        _ snapshot: RemoteSessionSnapshot, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteSessionCache, RemoteStoreError>) -> Void
    ) {
        replaceSessionSnapshot(snapshot, scope: scope, preservingHistoryFrom: nil, completion: completion)
    }
}

protocol RemoteProjectionCacheStoring: AnyObject {
    func prepareProjection(
        _ version: RemoteProjectionVersion,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<Bool, RemoteStoreError>) -> Void
    )
}

protocol RemoteAgentCatalogStoring: AnyObject {
    func saveAgentCatalog(_ catalog: RemoteAgentCatalog, scope: RemoteOwnerScope)
    func loadAgentCatalog(deviceId: String, scope: RemoteOwnerScope,
                          completion: @escaping (Result<RemoteAgentCatalog?, RemoteStoreError>) -> Void)
    func deleteAgentCatalog(deviceId: String, scope: RemoteOwnerScope)
    func saveSelectedAgentId(_ agentId: String, deviceId: String, scope: RemoteOwnerScope)
    func loadSelectedAgentId(deviceId: String, scope: RemoteOwnerScope,
                             completion: @escaping (Result<String?, RemoteStoreError>) -> Void)
}

protocol RemoteCommandStoring: AnyObject {
    func persistCommand(
        _ command: RemotePendingCommand, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand, RemoteStoreError>) -> Void
    )
    func updateCommand(
        _ command: RemotePendingCommand, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand, RemoteStoreError>) -> Void
    )
    func loadCommand(
        commandId: String, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand?, RemoteStoreError>) -> Void
    )
    func loadUnresolvedCommands(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingCommand], RemoteStoreError>) -> Void
    )
    func saveDraft(
        _ draft: RemoteDraft, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadDraft(
        deviceId: String, sessionKey: String, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteDraft?, RemoteStoreError>) -> Void
    )
    func deleteSubmittedDraft(for command: RemotePendingCommand, text: String, scope: RemoteOwnerScope)
}

protocol RemoteInputRecoveryStoring: AnyObject {
    func saveInputRecovery(
        _ record: RemoteInputRecoveryRecord, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadInputRecoveries(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteInputRecoveryRecord], RemoteStoreError>) -> Void
    )
    func deleteInputRecovery(draftId: String, scope: RemoteOwnerScope, cleanupFiles: Bool)
    func deleteInputRecoveries(deviceId: String, scope: RemoteOwnerScope, cleanupFiles: Bool)
    func deleteAllInputRecoveries(scope: RemoteOwnerScope, cleanupFiles: Bool)
}

protocol RemoteSessionDeletionStoring: AnyObject {
    func persistSessionDeletion(
        _ deletion: RemotePendingSessionDeletion, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingSessionDeletion, RemoteStoreError>) -> Void
    )
    func updateSessionDeletion(
        _ deletion: RemotePendingSessionDeletion, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadUnresolvedSessionDeletions(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingSessionDeletion], RemoteStoreError>) -> Void
    )
    func deleteSessionDeletion(requestId: String, scope: RemoteOwnerScope)
}

protocol RemoteMobileConnectionOperationStoring: AnyObject {
    func persistMobileConnectionOperation(
        _ operation: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingMobileConnectionOperation, RemoteStoreError>) -> Void
    )
    func updateMobileConnectionOperation(
        _ operation: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadMobileConnectionOperations(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingMobileConnectionOperation], RemoteStoreError>) -> Void
    )
    func deleteMobileConnectionOperation(requestId: String, scope: RemoteOwnerScope)
}

protocol RemoteDeviceConnectionOperationStoring: AnyObject {
    func persistDeviceConnectionOperation(
        _ operation: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingDeviceConnectionOperation, RemoteStoreError>) -> Void
    )
    func updateDeviceConnectionOperation(
        _ operation: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    )
    func loadDeviceConnectionOperations(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingDeviceConnectionOperation], RemoteStoreError>) -> Void
    )
    func deleteDeviceConnectionOperation(requestId: String, scope: RemoteOwnerScope)
}

final class RemoteStore: RemoteSessionReadStoring, RemoteDeviceSnapshotStoring, RemoteRestrictedCacheClearing, RemoteSessionCacheStoring, RemoteCommandStoring, RemoteAgentCatalogStoring, RemoteProjectionCacheStoring, RemoteInputRecoveryStoring, RemoteSessionDeletionStoring, RemoteMobileConnectionOperationStoring, RemoteDeviceConnectionOperationStoring {
    static let shared = RemoteStore(databaseURL: RemoteStore.defaultDatabaseURL())

    private enum Schema {
        static let version: Int32 = 11
    }

    private let queue = DispatchQueue(label: "org.lobsterai.remote-store", qos: .utility)
    private let maintenanceLock = NSLock()
    private var cacheEpoch = 0
    var conversationCacheEpoch: Int {
        maintenanceLock.lock(); defer { maintenanceLock.unlock() }
        return cacheEpoch
    }

    private let databaseURL: URL
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private var database: OpaquePointer?
    private var startupError: RemoteStoreError?

    init(databaseURL: URL) {
        self.databaseURL = databaseURL
        decoder.userInfo[RemoteApprovalResolution.allowsOmittedNilFieldsKey] = true
        queue.async { [weak self] in
            self?.initializeDatabase()
        }
    }

    private func initializeDatabase() {
        do {
            try FileManager.default.createDirectory(
                at: databaseURL.deletingLastPathComponent(),
                withIntermediateDirectories: true,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
            )
            try open(at: databaseURL)
            try migrateIfNeeded()
            try? FileManager.default.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: databaseURL.path
            )
            os_log("Remote store ready; schema=%{public}d", log: AppLog.remote, type: .info, Schema.version)
        } catch let error as RemoteStoreError {
            startupError = error
            closeDatabase()
            os_log("Remote store initialization failed", log: AppLog.remote, type: .error)
        } catch {
            startupError = .unavailable
            closeDatabase()
            os_log("Remote store initialization failed", log: AppLog.remote, type: .error)
        }
    }

    deinit {
        closeDatabase()
    }

    struct ConversationCacheReport {
        /// Serialized content size; deliberately not the database's total size.
        let bytes: Int64
        let compacted: Bool
    }

    /// Call from main so every renderer invalidates old reads before the delete is queued.
    /// Only reconstructible detail tables are touched; catalog, drafts, command queues,
    /// input recoveries, read state, account and device state remain intact.
    func maintainConversationCache(remove: Bool,
        completion: @escaping (Result<ConversationCacheReport, RemoteStoreError>) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        if remove {
            maintenanceLock.lock(); cacheEpoch += 1; maintenanceLock.unlock()
            NotificationCenter.default.post(name: .remoteConversationCacheWillClear, object: self)
        }
        queue.async {
            let result: Result<ConversationCacheReport, RemoteStoreError>
            do {
                try self.ensureAvailable()
                var bytes: Int64 = 0
                for table in ["remote_messages", "remote_tools", "remote_approvals", "remote_questions"] {
                    let row = try self.queryRow("SELECT CAST(COALESCE(SUM(length(payload)), 0) AS TEXT) FROM \(table)", bindings: [])
                    bytes += Int64((row.first ?? nil) ?? "0") ?? 0
                }
                var compacted = true
                if remove {
                    try self.transactionResult {
                        for table in ["remote_messages", "remote_tools", "remote_approvals", "remote_questions",
                                      "remote_session_waterlines", "remote_session_cursors"] {
                            try self.execute("DELETE FROM \(table)")
                        }
                    }.get()
                    // Reclaim SQLite free pages without ever removing its live files.
                    do {
                        try self.execute("VACUUM")
                        guard let database = self.database,
                              sqlite3_wal_checkpoint_v2(database, nil, SQLITE_CHECKPOINT_TRUNCATE, nil, nil) == SQLITE_OK
                        else { throw RemoteStoreError.unavailable }
                    } catch { compacted = false }
                }
                result = .success(ConversationCacheReport(bytes: bytes, compacted: compacted))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async {
                if remove { NotificationCenter.default.post(name: .remoteConversationCacheDidClear, object: self) }
                completion(result)
            }
        }
    }

    func replaceDeviceSnapshot(_ list: RemoteDesktopList, scope: RemoteOwnerScope) {
        replaceDeviceSnapshot(list, scope: scope, completion: nil)
    }

    func loadDeviceSnapshot(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteDesktopDevice], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<[RemoteDesktopDevice], RemoteStoreError>
            do {
                try self.ensureAvailable()
                let payloads = try self.queryBlobs(
                    "SELECT payload FROM remote_devices WHERE namespace = ? ORDER BY rowid ASC",
                    bindings: [.text(scope.namespaceKey)]
                )
                let devices = payloads.compactMap { try? self.decoder.decode(RemoteDesktopDevice.self, from: $0) }
                result = .success(devices)
            } catch let error as RemoteStoreError {
                result = .failure(error)
            } catch {
                result = .failure(.unavailable)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func clearRemoteData(scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            guard let self = self else { return }
            do {
                try self.ensureAvailable()
                let recoveries = try self.loadInputRecoveryRecords(scope: scope)
                try self.execute("DELETE FROM remote_owners WHERE namespace = ?", bindings: [.text(scope.namespaceKey)])
                recoveries.forEach { $0.cleanupFiles() }
                os_log("Remote restricted cache cleared", log: AppLog.remote, type: .info)
            } catch {
                os_log("Remote restricted cache clear failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func prepareProjection(
        _ version: RemoteProjectionVersion,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<Bool, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<Bool, RemoteStoreError>
            do {
                try self.ensureAvailable()
                try self.execute("BEGIN IMMEDIATE")
                do {
                    try self.upsertOwner(scope)
                    let stored = try self.queryTextValues(
                        "SELECT projection_version FROM remote_projection_state WHERE namespace = ?",
                        bindings: [.text(scope.namespaceKey)]
                    ).first.flatMap(Int.init).flatMap(RemoteProjectionVersion.init(rawValue:))
                    let changed = stored != nil && stored != version
                    let requiresInitialReset = stored == nil && version != .v1
                    if changed || requiresInitialReset {
                        try self.execute(
                            "DELETE FROM remote_sessions WHERE namespace = ?",
                            bindings: [.text(scope.namespaceKey)]
                        )
                        try self.execute(
                            "DELETE FROM remote_tombstones WHERE namespace = ? AND entity_type <> 'session'",
                            bindings: [.text(scope.namespaceKey)]
                        )
                        try self.execute(
                            "DELETE FROM remote_agent_catalogs WHERE namespace = ?",
                            bindings: [.text(scope.namespaceKey)]
                        )
                    }
                    try self.execute(
                        """
                        INSERT INTO remote_projection_state(namespace, projection_version, updated_at)
                        VALUES(?, ?, ?)
                        ON CONFLICT(namespace) DO UPDATE SET
                            projection_version = excluded.projection_version,
                            updated_at = excluded.updated_at
                        """,
                        bindings: [
                            .text(scope.namespaceKey),
                            .int(Int64(version.rawValue)),
                            .double(Date().timeIntervalSince1970)
                        ]
                    )
                    try self.execute("COMMIT")
                    result = .success(changed || requiresInitialReset)
                    os_log(
                        "Remote projection cache prepared; version=%{public}d reset=%{public}@",
                        log: AppLog.remote,
                        type: .info,
                        version.rawValue,
                        changed || requiresInitialReset ? "true" : "false"
                    )
                } catch {
                    try? self.execute("ROLLBACK")
                    throw error
                }
            } catch let error as RemoteStoreError {
                result = .failure(error)
            } catch {
                result = .failure(.unavailable)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func replaceDeviceSnapshot(
        _ list: RemoteDesktopList,
        scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)?
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<Void, RemoteStoreError>
            do {
                try self.ensureAvailable()
                try self.execute("BEGIN IMMEDIATE")
                do {
                    try self.upsertOwner(scope)
                    let previous = try self.queryBlobs(
                        "SELECT payload FROM remote_devices WHERE namespace = ?",
                        bindings: [.text(scope.namespaceKey)]
                    ).compactMap { try? self.decoder.decode(RemoteDesktopDevice.self, from: $0) }
                    try self.execute(
                        "DELETE FROM remote_grants WHERE namespace = ?",
                        bindings: [.text(scope.namespaceKey)]
                    )
                    try self.execute(
                        "DELETE FROM remote_devices WHERE namespace = ?",
                        bindings: [.text(scope.namespaceKey)]
                    )
                    for device in list.preservingMetadata(from: previous).items {
                        try self.insert(device: device, scope: scope)
                    }
                    try self.execute("COMMIT")
                    result = .success(())
                    os_log(
                        "Remote device snapshot stored; count=%{public}ld",
                        log: AppLog.remote,
                        type: .debug,
                        list.items.count
                    )
                } catch {
                    try? self.execute("ROLLBACK")
                    throw error
                }
            } catch let error as RemoteStoreError {
                result = .failure(error)
                os_log("Remote device snapshot storage failed", log: AppLog.remote, type: .error)
            } catch {
                result = .failure(.unavailable)
                os_log("Remote device snapshot storage failed", log: AppLog.remote, type: .error)
            }
            if let completion = completion {
                DispatchQueue.main.async { completion(result) }
            }
        }
    }

    func inspectSchema(completion: @escaping (Result<(Int32, Set<String>), RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<(Int32, Set<String>), RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success((try self.schemaVersion(), try self.tableNames()))
            } catch let error as RemoteStoreError {
                result = .failure(error)
            } catch {
                result = .failure(.unavailable)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func inspectDeviceCount(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<Int, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<Int, RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.scalarInt(
                    "SELECT COUNT(*) FROM remote_devices WHERE namespace = ?",
                    bindings: [.text(scope.namespaceKey)]
                ))
            } catch let error as RemoteStoreError {
                result = .failure(error)
            } catch {
                result = .failure(.unavailable)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func persistCommand(
        _ command: RemotePendingCommand,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemotePendingCommand, RemoteStoreError>
            do {
                try self.ensureAvailable()
                if let existing = try self.loadCommandRecord(commandId: command.commandId, scope: scope) {
                    guard existing.bodyHash == command.bodyHash,
                          existing.requestBody == command.requestBody else {
                        throw RemoteStoreError.commandConflict
                    }
                    result = .success(existing)
                } else {
                    try self.execute("BEGIN IMMEDIATE")
                    do {
                        try self.upsertOwner(scope)
                        try self.insertCommand(command, scope: scope)
                        try self.execute("COMMIT")
                        result = .success(command)
                        os_log("Remote command persisted before submission; type=%{public}@", log: AppLog.remote, type: .info, command.request.type.rawValue)
                    } catch {
                        try? self.execute("ROLLBACK")
                        throw error
                    }
                }
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func updateCommand(
        _ incoming: RemotePendingCommand,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            var command = incoming
            let result = self.transactionResult {
                guard let existing = try self.loadCommandRecord(commandId: command.commandId, scope: scope),
                      existing.bodyHash == command.bodyHash,
                      existing.requestBody == command.requestBody else {
                    throw RemoteStoreError.commandConflict
                }
                // The durable row may already have advanced since the request began.
                // A second submitter cannot acquire the same queued command.
                if incoming.status == .submitting,
                   existing.status != .queuedLocal || existing.firstSubmittedAt != nil || existing.response != nil {
                    throw RemoteStoreError.commandConflict
                }
                command = RemoteCommandReducer.mergeLocal(incoming, into: existing)
                guard command != existing else { return }
                let responseBody: Binding
                if let response = command.response {
                    guard let value = try? self.encoder.encode(response) else { throw RemoteStoreError.encoding }
                    responseBody = .blob(value)
                } else {
                    responseBody = .null
                }
                try self.execute(
                    """
                    UPDATE remote_pending_commands SET status = ?, run_id = ?, status_version = ?,
                      response_body = ?, first_submitted_at = ?, next_reconcile_at = ?, updated_at = ?
                    WHERE namespace = ? AND command_id = ?
                    """,
                    bindings: [
                        .text(command.status.rawValue), command.runId.map(Binding.text) ?? .null,
                        command.response.map { .text($0.statusVersion) } ?? .null, responseBody,
                        command.firstSubmittedAt.map { .double($0.timeIntervalSince1970) } ?? .null,
                        command.nextReconcileAt.map { .double($0.timeIntervalSince1970) } ?? .null,
                        .double(command.updatedAt.timeIntervalSince1970), .text(scope.namespaceKey),
                        .text(command.commandId)
                    ]
                )
            }
            let committed = result.map { command }
            DispatchQueue.main.async { completion(committed) }
        }
    }

    func loadCommand(
        commandId: String,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingCommand?, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemotePendingCommand?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.loadCommandRecord(commandId: commandId, scope: scope))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func loadUnresolvedCommands(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingCommand], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<[RemotePendingCommand], RemoteStoreError>
            do {
                try self.ensureAvailable()
                let now = Date().timeIntervalSince1970
                var commands: [RemotePendingCommand] = []
                var offset = 0
                // The limit is on usable rows. Corrupt records remain on disk, and
                // queued drafts cannot take every slot from commands needing a GET.
                while commands.count < 100 {
                    let ids = try self.queryTextValues("""
                        SELECT command_id FROM remote_pending_commands
                        WHERE namespace = ? AND status NOT IN ('applied','rejected','expired')
                        ORDER BY CASE WHEN status = 'queuedLocal' THEN 2 WHEN next_reconcile_at > ? THEN 1 ELSE 0 END,
                                 updated_at, command_id LIMIT 100 OFFSET ?
                        """, bindings: [.text(scope.namespaceKey), .double(now), .int(Int64(offset))])
                    for id in ids {
                        do {
                            if let command = try self.loadCommandRecord(commandId: id, scope: scope) {
                                commands.append(command)
                                if commands.count == 100 { break }
                            }
                        } catch RemoteStoreError.encoding {
                            os_log("Remote command unreadable; recovery skipped one row", log: AppLog.remote, type: .error)
                        }
                    }
                    if ids.count < 100 { break }
                    offset += ids.count
                }
                result = .success(commands)
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func saveDraft(
        _ draft: RemoteDraft,
        scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                try self.upsertOwner(scope)
                try self.execute(
                    """
                    INSERT INTO remote_drafts(namespace, device_id, session_key, body, updated_at)
                    VALUES(?, ?, ?, ?, ?)
                    ON CONFLICT(namespace, device_id, session_key) DO UPDATE SET
                      body = excluded.body, updated_at = excluded.updated_at
                    """,
                    bindings: [
                        .text(scope.namespaceKey), .text(draft.deviceId), .text(draft.sessionKey),
                        .blob(Data(draft.text.utf8)), .double(draft.updatedAt.timeIntervalSince1970)
                    ]
                )
            }
            if let completion = completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    func loadDraft(
        deviceId: String,
        sessionKey: String,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteDraft?, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemoteDraft?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.loadDraftRecord(deviceId: deviceId, sessionKey: sessionKey, scope: scope))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteSubmittedDraft(for command: RemotePendingCommand, text: String, scope: RemoteOwnerScope) {
        guard let submittedAt = command.firstSubmittedAt else { return }
        let key: String
        switch command.request.type {
        case .createSession: key = "__new__"
        case .sendMessage:
            guard let id = command.request.sessionId else { return }
            key = id
        default: return
        }
        let device = command.request.deviceId
        queue.async { [weak self] in
            // A late projection can arrive after a different draft was saved, or
            // even after the same text was entered again for the next turn.
            guard let self, let draft = try? self.loadDraftRecord(deviceId: device, sessionKey: key, scope: scope),
                  draft.updatedAt <= submittedAt,
                  draft.text.trimmingCharacters(in: .whitespacesAndNewlines) == text.trimmingCharacters(in: .whitespacesAndNewlines)
            else { return }
            try? self.execute(
                "DELETE FROM remote_drafts WHERE namespace = ? AND device_id = ? AND session_key = ? AND updated_at = ? AND body = ?",
                bindings: [.text(scope.namespaceKey), .text(device), .text(key),
                           .double(draft.updatedAt.timeIntervalSince1970), .blob(Data(draft.text.utf8))]
            )
        }
    }

    func saveInputRecovery(
        _ record: RemoteInputRecoveryRecord,
        scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                try self.upsertOwner(scope)
                let payload = try self.encoder.encode(record)
                try self.execute(
                    """
                    INSERT INTO remote_input_recoveries(
                      namespace, draft_id, device_id, session_key, payload, updated_at
                    ) VALUES(?, ?, ?, ?, ?, ?)
                    ON CONFLICT(namespace, draft_id) DO UPDATE SET
                      device_id = excluded.device_id, session_key = excluded.session_key,
                      payload = excluded.payload, updated_at = excluded.updated_at
                    """,
                    bindings: [
                        .text(scope.namespaceKey), .text(record.draftId), .text(record.deviceId),
                        .text(record.sessionKey), .blob(payload),
                        .double(record.updatedAt.timeIntervalSince1970)
                    ]
                )
            }
            if let completion = completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    func loadInputRecoveries(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteInputRecoveryRecord], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<[RemoteInputRecoveryRecord], RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.loadInputRecoveryRecords(scope: scope))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteInputRecovery(
        draftId: String, scope: RemoteOwnerScope, cleanupFiles: Bool = true
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let records = (try? self.loadInputRecoveryRecords(scope: scope)) ?? []
            try? self.execute(
                "DELETE FROM remote_input_recoveries WHERE namespace = ? AND draft_id = ?",
                bindings: [.text(scope.namespaceKey), .text(draftId)]
            )
            if cleanupFiles { records.first(where: { $0.draftId == draftId })?.cleanupFiles() }
        }
    }

    func deleteInputRecoveries(
        deviceId: String, scope: RemoteOwnerScope, cleanupFiles: Bool = true
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let records = ((try? self.loadInputRecoveryRecords(scope: scope)) ?? [])
                .filter { $0.deviceId == deviceId }
            try? self.execute(
                "DELETE FROM remote_input_recoveries WHERE namespace = ? AND device_id = ?",
                bindings: [.text(scope.namespaceKey), .text(deviceId)]
            )
            if cleanupFiles { records.forEach { $0.cleanupFiles() } }
        }
    }

    func deleteAllInputRecoveries(
        scope: RemoteOwnerScope, cleanupFiles: Bool = true
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let records = (try? self.loadInputRecoveryRecords(scope: scope)) ?? []
            try? self.execute(
                "DELETE FROM remote_input_recoveries WHERE namespace = ?",
                bindings: [.text(scope.namespaceKey)]
            )
            if cleanupFiles { records.forEach { $0.cleanupFiles() } }
        }
    }

    func persistSessionDeletion(
        _ deletion: RemotePendingSessionDeletion, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingSessionDeletion, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<RemotePendingSessionDeletion, RemoteStoreError>
            do {
                try self.ensureAvailable()
                if let existing = try self.loadSessionDeletionRecord(
                    requestId: deletion.request.requestId, scope: scope
                ) {
                    guard existing.sessionId == deletion.sessionId,
                          existing.request == deletion.request else {
                        throw RemoteStoreError.deletionConflict
                    }
                    result = .success(existing)
                } else {
                    try self.execute("BEGIN IMMEDIATE")
                    do {
                        try self.upsertOwner(scope)
                        try self.writeSessionDeletion(deletion, scope: scope)
                        try self.execute("COMMIT")
                        result = .success(deletion)
                        os_log(
                            "Remote session deletion persisted; action=%{public}@ has_operation=false",
                            log: AppLog.remote, type: .info, deletion.request.action
                        )
                    } catch {
                        try? self.execute("ROLLBACK")
                        throw error
                    }
                }
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func updateSessionDeletion(
        _ deletion: RemotePendingSessionDeletion, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result = self.transactionResult {
                guard let existing = try self.loadSessionDeletionRecord(
                    requestId: deletion.request.requestId, scope: scope
                ), existing.sessionId == deletion.sessionId,
                   existing.request == deletion.request else {
                    throw RemoteStoreError.deletionConflict
                }
                try self.writeSessionDeletion(deletion, scope: scope)
            }
            if case .failure = result {
                os_log("Remote session deletion persistence update failed", log: AppLog.remote, type: .error)
            }
            if let completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    func loadUnresolvedSessionDeletions(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingSessionDeletion], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<[RemotePendingSessionDeletion], RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.decodeBlobs(
                    "SELECT payload FROM remote_session_deletions WHERE namespace = ? ORDER BY updated_at LIMIT 100",
                    bindings: [.text(scope.namespaceKey)]
                ))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteSessionDeletion(requestId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            do {
                try self?.execute(
                    "DELETE FROM remote_session_deletions WHERE namespace = ? AND request_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(requestId)]
                )
            } catch {
                os_log("Remote session deletion persistence cleanup failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func persistMobileConnectionOperation(
        _ operation: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingMobileConnectionOperation, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<RemotePendingMobileConnectionOperation, RemoteStoreError>
            do {
                try self.ensureAvailable()
                if let existing = try self.loadMobileConnectionOperationRecord(
                    requestId: operation.request.requestId, scope: scope
                ) {
                    guard existing.targetDeviceId == operation.targetDeviceId,
                          existing.request == operation.request else {
                        throw RemoteStoreError.mobileConnectionConflict
                    }
                    result = .success(existing)
                } else {
                    try self.execute("BEGIN IMMEDIATE")
                    do {
                        try self.upsertOwner(scope)
                        try self.writeMobileConnectionOperation(operation, scope: scope)
                        try self.execute("COMMIT")
                        result = .success(operation)
                        os_log(
                            "Remote mobile connection operation persisted; has_receipt=false",
                            log: AppLog.remote, type: .info
                        )
                    } catch {
                        try? self.execute("ROLLBACK")
                        throw error
                    }
                }
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func updateMobileConnectionOperation(
        _ operation: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result = self.transactionResult {
                guard let existing = try self.loadMobileConnectionOperationRecord(
                    requestId: operation.request.requestId, scope: scope
                ), existing.targetDeviceId == operation.targetDeviceId,
                   existing.request == operation.request else {
                    throw RemoteStoreError.mobileConnectionConflict
                }
                try self.writeMobileConnectionOperation(operation, scope: scope)
            }
            if case .failure = result {
                os_log("Remote mobile connection persistence update failed", log: AppLog.remote, type: .error)
            }
            if let completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    func loadMobileConnectionOperations(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingMobileConnectionOperation], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<[RemotePendingMobileConnectionOperation], RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.decodeBlobs(
                    "SELECT payload FROM remote_mobile_connection_operations WHERE namespace = ? ORDER BY updated_at LIMIT 50",
                    bindings: [.text(scope.namespaceKey)]
                ))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteMobileConnectionOperation(requestId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            do {
                try self?.execute(
                    "DELETE FROM remote_mobile_connection_operations WHERE namespace = ? AND request_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(requestId)]
                )
            } catch {
                os_log("Remote mobile connection persistence cleanup failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func persistDeviceConnectionOperation(
        _ operation: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemotePendingDeviceConnectionOperation, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<RemotePendingDeviceConnectionOperation, RemoteStoreError>
            do {
                try self.ensureAvailable()
                if let existing = try self.loadDeviceConnectionOperationRecord(
                    requestId: operation.request.requestId, scope: scope
                ) {
                    guard existing.targetDeviceId == operation.targetDeviceId,
                          existing.request == operation.request else {
                        throw RemoteStoreError.deviceConnectionConflict
                    }
                    result = .success(existing)
                } else {
                    try self.execute("BEGIN IMMEDIATE")
                    do {
                        try self.upsertOwner(scope)
                        try self.writeDeviceConnectionOperation(operation, scope: scope)
                        try self.execute("COMMIT")
                        result = .success(operation)
                        os_log(
                            "Remote desktop connection operation persisted; has_receipt=false",
                            log: AppLog.remote, type: .info
                        )
                    } catch {
                        try? self.execute("ROLLBACK")
                        throw error
                    }
                }
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func updateDeviceConnectionOperation(
        _ operation: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result = self.transactionResult {
                guard let existing = try self.loadDeviceConnectionOperationRecord(
                    requestId: operation.request.requestId, scope: scope
                ), existing.targetDeviceId == operation.targetDeviceId,
                   existing.request == operation.request else {
                    throw RemoteStoreError.deviceConnectionConflict
                }
                try self.writeDeviceConnectionOperation(operation, scope: scope)
            }
            if case .failure = result {
                os_log("Remote desktop connection persistence update failed", log: AppLog.remote, type: .error)
            }
            if let completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    func loadDeviceConnectionOperations(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemotePendingDeviceConnectionOperation], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<[RemotePendingDeviceConnectionOperation], RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.decodeBlobs(
                    "SELECT payload FROM remote_device_connection_operations WHERE namespace = ? ORDER BY updated_at LIMIT 50",
                    bindings: [.text(scope.namespaceKey)]
                ))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteDeviceConnectionOperation(requestId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            do {
                try self?.execute(
                    "DELETE FROM remote_device_connection_operations WHERE namespace = ? AND request_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(requestId)]
                )
            } catch {
                os_log("Remote desktop connection persistence cleanup failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func loadReadState(scope: RemoteOwnerScope,
                       completion: @escaping (Result<RemoteSessionReadState, RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            let result: Result<RemoteSessionReadState, RemoteStoreError>
            do {
                try self.ensureAvailable()
                let bindings: [Binding] = [.text(scope.namespaceKey)]
                let baseline = try self.queryBlobs("SELECT payload FROM remote_read_baselines WHERE namespace = ?", bindings: bindings).first
                let entries = try self.queryBlobs("SELECT payload FROM remote_read_entries WHERE namespace = ?", bindings: bindings)
                    .map { try self.decoder.decode(RemoteSessionReadState.Entry.self, from: $0) }
                guard entries.allSatisfy(\.isValid) else { throw RemoteStoreError.encoding }
                result = .success(RemoteSessionReadState(
                    baseline: try baseline.map { try self.decoder.decode(Date.self, from: $0) },
                    entries: Dictionary(entries.map { ($0.sessionId, $0) }, uniquingKeysWith: { _, newer in newer })))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func saveReadState(baseline: Date, entries: [RemoteSessionReadState.Entry], scope: RemoteOwnerScope,
                       completion: @escaping (Result<Void, RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self else { return }
            let result = self.transactionResult {
                try self.upsertOwner(scope)
                try self.execute("INSERT OR IGNORE INTO remote_read_baselines(namespace, payload) VALUES(?, ?)",
                                 bindings: [.text(scope.namespaceKey), .blob(try self.encoder.encode(baseline))])
                for entry in entries {
                    try self.execute("INSERT INTO remote_read_entries(namespace, session_id, device_id, payload) VALUES(?, ?, ?, ?) ON CONFLICT(namespace, session_id) DO UPDATE SET payload = excluded.payload",
                                     bindings: [.text(scope.namespaceKey), .text(entry.sessionId), .text(entry.deviceId), .blob(try self.encoder.encode(entry))])
                }
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func replaceSessionCatalog(
        _ items: [RemoteSessionSummary],
        scope: RemoteOwnerScope,
        replacingFirstPage: Bool,
        startingRank: Int,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                try self.upsertOwner(scope)
                if replacingFirstPage {
                    try self.execute(
                        "UPDATE remote_sessions SET catalog_rank = NULL WHERE namespace = ?",
                        bindings: [.text(scope.namespaceKey)]
                    )
                }
                for (offset, session) in items.enumerated() {
                    try self.upsert(session: session, scope: scope, catalogRank: startingRank + offset)
                }
            }
            os_log(
                "Remote session catalog stored; first_page=%{public}@ count=%{public}ld",
                log: AppLog.remote, type: result.isSuccess ? .debug : .error,
                replacingFirstPage ? "true" : "false", items.count
            )
            if let completion = completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    /// Persist loaded summaries without changing global catalog membership/order or detail caches.
    func saveSessionSummaries(
        _ items: [RemoteSessionSummary], scope: RemoteOwnerScope,
        completion: ((Result<Void, RemoteStoreError>) -> Void)? = nil
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                try self.upsertOwner(scope)
                for session in items {
                    try self.upsert(session: session, scope: scope, catalogRank: nil)
                }
            }
            if case .failure = result {
                os_log("Remote session summaries persistence failed", log: AppLog.remote, type: .error)
            }
            if let completion = completion { DispatchQueue.main.async { completion(result) } }
        }
    }

    /// A loaded task can be opened before any conversation snapshot has been cached.
    func loadSessionSummary(
        sessionId: String, scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteSessionSummary?, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemoteSessionSummary?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.storedSummary(sessionId, scope: scope))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    /// Searches every locally persisted title, including sessions outside the current catalog page.
    /// Whitespace splits the query into AND-matched tokens; instr treats %, _ and backslashes literally.
    /// JSON is explicitly cast from the stored BLOB.
    func searchLocalSessions(scope: RemoteOwnerScope, query: String, limit: Int, offset: Int,
                             completion: @escaping (Result<[RemoteSessionSummary], RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<[RemoteSessionSummary], RemoteStoreError>
            do {
                try self.ensureAvailable()
                let tokens = query.split(whereSeparator: \.isWhitespace).map(String.init)
                var bindings: [Binding] = [.text(scope.namespaceKey)]
                var conditions = ["document IS NOT NULL"]
                for token in tokens {
                    conditions.append("instr(lower(json_extract(document, '$.title')), lower(?)) > 0")
                    bindings.append(.text(token))
                }
                // Guard JSON extraction inside SQLite. Apply paging only after
                // validation so a bad payload cannot hide a valid later match.
                result = .success(try self.readSummaries("""
                    SELECT session_id, device_id, payload FROM (
                        SELECT namespace, session_id, device_id, payload,
                               CASE WHEN json_valid(CAST(payload AS TEXT)) THEN CAST(payload AS TEXT) END AS document
                        FROM remote_sessions WHERE namespace = ?
                    ) WHERE \(conditions.joined(separator: " AND "))
                    ORDER BY json_extract(document, '$.updatedAt') DESC, session_id ASC
                    """, bindings: bindings, limit: max(1, min(limit, 101)), offset: max(0, offset)))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func loadSessionCatalog(
        scope: RemoteOwnerScope,
        completion: @escaping (Result<[RemoteSessionSummary], RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<[RemoteSessionSummary], RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.readSummaries(
                    "SELECT session_id, device_id, payload FROM remote_sessions WHERE namespace = ? AND catalog_rank IS NOT NULL ORDER BY catalog_rank",
                    bindings: [.text(scope.namespaceKey)]
                ))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func replaceSessionSnapshot(
        _ snapshot: RemoteSessionSnapshot,
        scope: RemoteOwnerScope,
        preservingHistoryFrom history: RemoteSessionCache? = nil,
        completion: @escaping (Result<RemoteSessionCache, RemoteStoreError>) -> Void
    ) {
        let epoch = conversationCacheEpoch
        queue.async { [weak self] in
            guard let self = self else { return }
            var cache = RemoteSessionCache(
                session: snapshot.session,
                messages: RemoteSessionMerge.messages([], incoming: snapshot.messages.items),
                tools: snapshot.tools,
                approvals: snapshot.pendingApprovals,
                questions: snapshot.pendingQuestions ?? [],
                messageTombstones: [:],
                messagesBeforeCursor: snapshot.messages.beforeCursor,
                toolsNextCursor: snapshot.toolsNextCursor,
                approvalsNextCursor: snapshot.approvalsNextCursor,
                questionsNextCursor: snapshot.questionsNextCursor,
                lastAppliedSeq: snapshot.snapshotSeq,
                cacheGeneration: 1
            )
            cache.storageEpoch = epoch
            if let history, history.storageEpoch == epoch { cache.retainEarlierHistory(from: history) }
            let result: Result<RemoteSessionCache, RemoteStoreError>
            do {
                try self.ensureAvailable()
                guard epoch == self.conversationCacheEpoch else { throw RemoteStoreError.cacheCleared }
                if let existing = try self.storedSummary(snapshot.session.sessionId, scope: scope) {
                    cache.session = existing.merged(with: snapshot.session)
                }
                let storedApprovalBlobs = try self.queryBlobs(
                    "SELECT payload FROM remote_approvals WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(snapshot.session.sessionId)]
                )
                var storedApprovals: [RemoteApproval] = []
                var unreadableApprovals = 0
                for blob in storedApprovalBlobs {
                    if let decoded = try? self.decoder.decode(RemoteApproval.self, from: blob) {
                        storedApprovals.append(decoded)
                    } else {
                        unreadableApprovals += 1
                    }
                }
                if unreadableApprovals > 0 {
                    os_log(
                        "Remote stored approval cache contained unreadable rows; count=%{public}d action=overwrite_with_snapshot",
                        log: AppLog.remote, type: .error, unreadableApprovals
                    )
                }
                cache.approvals = RemoteSessionMerge.approvals(
                    storedApprovals, incoming: snapshot.pendingApprovals
                )
                let stored = self.transactionResult {
                    guard epoch == self.conversationCacheEpoch else { throw RemoteStoreError.cacheCleared }
                    cache.cacheGeneration = try self.checkedCacheGeneration(for: cache, scope: scope) + 1
                    try self.upsertOwner(scope)
                    try self.replace(cache: cache, scope: scope, mergeExistingSession: false)
                }
                result = stored.map { cache }
                os_log(
                    "Remote session snapshot transaction finished; success=%{public}@ messages=%{public}ld tools=%{public}ld",
                    log: AppLog.remote, type: stored.isSuccess ? .info : .error,
                    stored.isSuccess ? "true" : "false", cache.messages.count, cache.tools.count
                )
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func loadSessionCache(
        sessionId: String,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<RemoteSessionCache?, RemoteStoreError>) -> Void
    ) {
        // Bind reads to their admission epoch too: cleanup may begin while the
        // database queue is reading rows, before its main-thread callback runs.
        let epoch = conversationCacheEpoch
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemoteSessionCache?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                guard epoch == self.conversationCacheEpoch else { throw RemoteStoreError.cacheCleared }
                guard try !self.queryRow("SELECT cache_generation FROM remote_session_waterlines WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]).isEmpty,
                    let session = try self.storedSummary(sessionId, scope: scope) else {
                    result = .success(nil)
                    DispatchQueue.main.async { completion(result) }
                    return
                }
                let messages: [RemoteMessageItem] = try self.decodeBlobs(
                    "SELECT payload FROM remote_messages WHERE namespace = ? AND session_id = ? AND tombstone = 0 AND payload IS NOT NULL",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let tools: [RemoteToolState] = try self.decodeBlobs(
                    "SELECT payload FROM remote_tools WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let approvals: [RemoteApproval] = try self.decodeBlobs(
                    "SELECT payload FROM remote_approvals WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let questions: [RemoteQuestion] = try self.decodeBlobs(
                    "SELECT payload FROM remote_questions WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let tombstones = try self.queryTextDictionary(
                    "SELECT message_id, revision FROM remote_messages WHERE namespace = ? AND session_id = ? AND tombstone = 1",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let cursor = try self.queryRow(
                    "SELECT messages_before_cursor, tools_next_cursor, approvals_next_cursor, questions_next_cursor FROM remote_session_cursors WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                let waterline = try self.queryRow(
                    "SELECT last_applied_seq, CAST(cache_generation AS TEXT) FROM remote_session_waterlines WHERE namespace = ? AND session_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(sessionId)]
                )
                result = .success(RemoteSessionCache(
                    session: session,
                    messages: RemoteSessionMerge.messages([], incoming: messages),
                    tools: RemoteSessionMerge.tools([], incoming: tools),
                    approvals: RemoteSessionMerge.approvals([], incoming: approvals),
                    questions: RemoteQuestionMerge.merge([], incoming: questions),
                    messageTombstones: tombstones,
                    messagesBeforeCursor: cursor[safe: 0] ?? nil,
                    toolsNextCursor: cursor[safe: 1] ?? nil,
                    approvalsNextCursor: cursor[safe: 2] ?? nil,
                    questionsNextCursor: cursor[safe: 3] ?? nil,
                    lastAppliedSeq: (waterline[safe: 0] ?? nil) ?? "0",
                    cacheGeneration: Int((waterline[safe: 1] ?? nil) ?? "0") ?? 0,
                    storageEpoch: epoch
                ))
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.encoding) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func persistSessionCache(
        _ cache: RemoteSessionCache,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<Void, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                guard cache.storageEpoch == self.conversationCacheEpoch else { throw RemoteStoreError.cacheCleared }
                _ = try self.checkedCacheGeneration(for: cache, scope: scope)
                try self.upsertOwner(scope)
                try self.replace(cache: cache, scope: scope)
            }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func persistSessionEvent(
        _ event: RemoteSessionEvent,
        resultingCache cache: RemoteSessionCache,
        scope: RemoteOwnerScope,
        completion: @escaping (Result<Void, RemoteStoreError>) -> Void
    ) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result = self.transactionResult {
                guard cache.storageEpoch == self.conversationCacheEpoch else { throw RemoteStoreError.cacheCleared }
                _ = try self.checkedCacheGeneration(for: cache, scope: scope)
                try self.upsertOwner(scope)
                try self.upsert(session: cache.session, scope: scope, catalogRank: nil)
                let base: [Binding] = [.text(scope.namespaceKey), .text(cache.session.sessionId)]
                switch event.eventType {
                case "message.upsert", "message.ref", "message.delta":
                    let messageId = event.payload.message?.messageId ?? event.payload.messageId
                    if let id = messageId, let item = cache.messages.first(where: { $0.id == id }) {
                        guard let payload = try? self.encoder.encode(item) else { throw RemoteStoreError.encoding }
                        try self.execute(
                            """
                            INSERT INTO remote_messages(namespace, session_id, message_id, revision, payload, tombstone)
                            VALUES(?, ?, ?, ?, ?, 0)
                            ON CONFLICT(namespace, session_id, message_id) DO UPDATE SET
                              revision = excluded.revision, payload = excluded.payload, tombstone = 0
                            """,
                            bindings: base + [.text(id), .text(item.revision), .blob(payload)]
                        )
                    } else if let id = messageId, let revision = cache.messageTombstones[id] {
                        try self.upsertMessageTombstone(id: id, revision: revision, baseBindings: base)
                    }
                case "message.deleted":
                    if let id = event.payload.messageId, let revision = event.payload.revision {
                        try self.upsertMessageTombstone(id: id, revision: revision, baseBindings: base)
                    }
                case "tool.upsert":
                    if let tool = event.payload.tool, let payload = try? self.encoder.encode(tool) {
                        try self.execute(
                            """
                            INSERT INTO remote_tools(namespace, session_id, tool_call_id, revision, payload)
                            VALUES(?, ?, ?, ?, ?)
                            ON CONFLICT(namespace, session_id, tool_call_id) DO UPDATE SET
                              revision = excluded.revision, payload = excluded.payload
                            """,
                            bindings: base + [.text(tool.toolCallId), .text(tool.revision), .blob(payload)]
                        )
                    }
                case "approval.updated":
                    if let approvalId = event.payload.approval?.approvalId,
                       let approval = cache.approvals.first(where: { $0.approvalId == approvalId }),
                       let payload = try? self.encoder.encode(approval) {
                        try self.execute(
                            """
                            INSERT INTO remote_approvals(namespace, session_id, approval_id, revision, payload)
                            VALUES(?, ?, ?, ?, ?)
                            ON CONFLICT(namespace, session_id, approval_id) DO UPDATE SET
                              revision = excluded.revision, payload = excluded.payload
                            """,
                            bindings: base + [.text(approval.approvalId), .text(approval.approvalVersion), .blob(payload)]
                        )
                    }
                case "question.updated":
                    if let questionId = event.payload.question?.questionId,
                       let question = cache.questions.first(where: { $0.questionId == questionId }),
                       let payload = try? self.encoder.encode(question) {
                        try self.execute(
                            """
                            INSERT INTO remote_questions(namespace, session_id, question_id, revision, payload)
                            VALUES(?, ?, ?, ?, ?)
                            ON CONFLICT(namespace, session_id, question_id) DO UPDATE SET
                              revision = excluded.revision, payload = excluded.payload
                            """,
                            bindings: base + [.text(question.questionId), .text(question.questionVersion), .blob(payload)]
                        )
                    }
                default: break
                }
                try self.execute(
                    """
                    INSERT INTO remote_session_waterlines(namespace, session_id, cache_generation, last_applied_seq)
                    VALUES(?, ?, ?, ?)
                    ON CONFLICT(namespace, session_id) DO UPDATE SET
                      cache_generation = excluded.cache_generation, last_applied_seq = excluded.last_applied_seq
                    """,
                    bindings: base + [.int(Int64(cache.cacheGeneration)), .text(cache.lastAppliedSeq)]
                )
            }
            os_log("Remote session event transaction finished; success=%{public}@ event_type=%{public}@", log: AppLog.remote, type: result.isSuccess ? .debug : .error, result.isSuccess ? "true" : "false", event.eventType)
            DispatchQueue.main.async { completion(result) }
        }
    }

    // Only a completed operation, session.deleted or 47010 is authoritative.
    // Local eviction, a missing page and a pending deletion must remain reversible.
    func deleteSession(sessionId: String, scope: RemoteOwnerScope, confirmed: Bool = false) {
        queue.async { [weak self] in
            guard let self else { return }
            let key: [Binding] = [.text(scope.namespaceKey), .text(sessionId)]
            let result = self.transactionResult {
                if confirmed {
                    try self.upsertOwner(scope)
                    try self.execute(
                        """
                        INSERT OR IGNORE INTO remote_tombstones(namespace, entity_type, entity_id, deleted_at)
                        VALUES(?, 'session', ?, ?)
                        """,
                        bindings: key + [.double(Date().timeIntervalSince1970)]
                    )
                }
                try self.execute("DELETE FROM remote_sessions WHERE namespace = ? AND session_id = ?", bindings: key)
                try self.execute("DELETE FROM remote_read_entries WHERE namespace = ? AND session_id = ?", bindings: key)
            }
            if case .failure = result {
                os_log("Remote session cache delete failed", log: AppLog.remote, type: .error)
            }
        }
    }

    private func isSessionDeleted(_ id: String, scope: RemoteOwnerScope) throws -> Bool {
        try !queryRow(
            "SELECT entity_id FROM remote_tombstones WHERE namespace = ? AND entity_type = 'session' AND entity_id = ?",
            bindings: [.text(scope.namespaceKey), .text(id)]
        ).isEmpty
    }

    func deleteSessions(deviceId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            do {
                try self?.ensureAvailable()
                try self?.execute(
                    "DELETE FROM remote_sessions WHERE namespace = ? AND device_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(deviceId)]
                )
                try self?.execute("DELETE FROM remote_read_entries WHERE namespace = ? AND device_id = ?",
                                  bindings: [.text(scope.namespaceKey), .text(deviceId)])
                os_log("Remote device session cache cleared after access change", log: AppLog.remote, type: .info)
            } catch {
                os_log("Remote device session cache clear failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func saveAgentCatalog(_ catalog: RemoteAgentCatalog, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            guard let self = self else { return }
            do {
                try self.ensureAvailable()
                let payload = try self.encoder.encode(catalog)
                let saved = self.transactionResult {
                    try self.upsertOwner(scope)
                    try self.execute(
                        """
                        INSERT INTO remote_agent_catalogs(namespace, device_id, payload, updated_at)
                        VALUES(?, ?, ?, ?)
                        ON CONFLICT(namespace, device_id) DO UPDATE SET
                          payload = excluded.payload, updated_at = excluded.updated_at
                        """,
                        bindings: [.text(scope.namespaceKey), .text(catalog.deviceId),
                                   .blob(payload), .double(Date().timeIntervalSince1970)]
                    )
                }
                if case .failure = saved {
                    os_log("Remote Agent catalog cache write failed", log: AppLog.remote, type: .error)
                }
            } catch {
                os_log("Remote Agent catalog cache write failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func loadAgentCatalog(deviceId: String, scope: RemoteOwnerScope,
                          completion: @escaping (Result<RemoteAgentCatalog?, RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<RemoteAgentCatalog?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                let payload = try self.queryBlobs(
                    "SELECT payload FROM remote_agent_catalogs WHERE namespace = ? AND device_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(deviceId)]
                ).first
                result = .success(try payload.map { try self.decoder.decode(RemoteAgentCatalog.self, from: $0) })
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    func deleteAgentCatalog(deviceId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            guard let self = self else { return }
            do {
                try self.ensureAvailable()
                try self.execute(
                    "DELETE FROM remote_agent_catalogs WHERE namespace = ? AND device_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(deviceId)]
                )
                try self.execute(
                    "DELETE FROM remote_agent_selections WHERE namespace = ? AND device_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(deviceId)]
                )
            } catch {
                os_log("Remote Agent catalog cache delete failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func saveSelectedAgentId(_ agentId: String, deviceId: String, scope: RemoteOwnerScope) {
        queue.async { [weak self] in
            guard let self = self else { return }
            do {
                try self.ensureAvailable()
                let saved = self.transactionResult {
                    try self.upsertOwner(scope)
                    try self.execute(
                        """
                        INSERT INTO remote_agent_selections(namespace, device_id, agent_id)
                        VALUES(?, ?, ?)
                        ON CONFLICT(namespace, device_id) DO UPDATE SET agent_id = excluded.agent_id
                        """,
                        bindings: [.text(scope.namespaceKey), .text(deviceId), .text(agentId)]
                    )
                }
                if case .failure = saved {
                    os_log("Remote Agent selection write failed", log: AppLog.remote, type: .error)
                }
            } catch {
                os_log("Remote Agent selection write failed", log: AppLog.remote, type: .error)
            }
        }
    }

    func loadSelectedAgentId(deviceId: String, scope: RemoteOwnerScope,
                             completion: @escaping (Result<String?, RemoteStoreError>) -> Void) {
        queue.async { [weak self] in
            guard let self = self else { return }
            let result: Result<String?, RemoteStoreError>
            do {
                try self.ensureAvailable()
                result = .success(try self.queryTextValues(
                    "SELECT agent_id FROM remote_agent_selections WHERE namespace = ? AND device_id = ?",
                    bindings: [.text(scope.namespaceKey), .text(deviceId)]
                ).first)
            } catch let error as RemoteStoreError { result = .failure(error) }
            catch { result = .failure(.unavailable) }
            DispatchQueue.main.async { completion(result) }
        }
    }

    private static func defaultDatabaseURL() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("LobsterAI", isDirectory: true)
            .appendingPathComponent("Remote", isDirectory: true)
            .appendingPathComponent("remote-v1.sqlite", isDirectory: false)
    }

    private func open(at url: URL) throws {
        var handle: OpaquePointer?
        let result = sqlite3_open_v2(
            url.path,
            &handle,
            SQLITE_OPEN_CREATE | SQLITE_OPEN_READWRITE | SQLITE_OPEN_FULLMUTEX,
            nil
        )
        guard result == SQLITE_OK, let handle = handle else {
            if let handle = handle { sqlite3_close(handle) }
            throw RemoteStoreError.sqlite(result)
        }
        database = handle
        sqlite3_busy_timeout(handle, 2_000)
        try execute("PRAGMA foreign_keys = ON")
        try execute("PRAGMA journal_mode = WAL")
    }

    private func migrateIfNeeded() throws {
        let current = try schemaVersion()
        guard current <= Schema.version else { throw RemoteStoreError.incompatibleSchema(current) }
        guard current < Schema.version else { return }

        try execute("BEGIN IMMEDIATE")
        do {
            if current < 1 {
                for statement in Self.schemaV1Statements { try execute(statement) }
            }
            if current < 2 {
                for statement in Self.schemaV2Statements { try execute(statement) }
            }
            if current < 3 {
                for statement in Self.schemaV3Statements { try execute(statement) }
            }
            if current < 4 {
                for statement in Self.schemaV4Statements { try execute(statement) }
            }
            if current < 5 {
                for statement in Self.schemaV5Statements { try execute(statement) }
            }
            if current < 6 {
                for statement in Self.schemaV6Statements { try execute(statement) }
            }
            if current < 7 {
                for statement in Self.schemaV7Statements { try execute(statement) }
            }
            if current < 8 {
                for statement in Self.schemaV8Statements { try execute(statement) }
            }
            if current < 9 {
                for statement in Self.schemaV9Statements { try execute(statement) }
            }
            if current < 10 {
                for statement in Self.schemaV10Statements { try execute(statement) }
            }
            if current < 11 {
                try execute("CREATE TABLE remote_read_baselines(namespace TEXT PRIMARY KEY, payload BLOB NOT NULL, FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)")
                try execute("CREATE TABLE remote_read_entries(namespace TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, session_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)")
                try execute("CREATE INDEX remote_read_entries_device ON remote_read_entries(namespace, device_id)")
            }
            try execute("PRAGMA user_version = \(Schema.version)")
            try execute("COMMIT")
            os_log(
                "Remote store migration completed; from=%{public}d to=%{public}d",
                log: AppLog.remote,
                type: .info,
                current,
                Schema.version
            )
        } catch {
            try? execute("ROLLBACK")
            throw error
        }
    }

    private func ensureAvailable() throws {
        if let startupError = startupError { throw startupError }
        guard database != nil else { throw RemoteStoreError.unavailable }
    }

    private func upsertOwner(_ scope: RemoteOwnerScope) throws {
        try execute(
            """
            INSERT INTO remote_owners(namespace, user_id, scope_key, mobile_device_id, updated_at)
            VALUES(?, ?, ?, ?, ?)
            ON CONFLICT(namespace) DO UPDATE SET updated_at = excluded.updated_at
            """,
            bindings: [
                .text(scope.namespaceKey), .text(scope.userId), .text(scope.scopeKey),
                .text(scope.mobileDeviceId), .double(Date().timeIntervalSince1970)
            ]
        )
    }

    private func insert(device: RemoteDesktopDevice, scope: RemoteOwnerScope) throws {
        guard let payload = try? encoder.encode(device) else { throw RemoteStoreError.encoding }
        try execute(
            """
            INSERT INTO remote_devices(namespace, device_id, connection_status, remote_enabled, sync_status, metadata_version, payload)
            VALUES(?, ?, ?, ?, ?, ?, ?)
            """,
            bindings: [
                .text(scope.namespaceKey), .text(device.deviceId), .text(device.connectionStatus),
                .int(device.remoteEnabled ? 1 : 0), .text(device.syncStatus),
                .text(device.metadataVersion), .blob(payload)
            ]
        )
        if let grant = device.grant {
            guard let grantPayload = try? encoder.encode(grant) else { throw RemoteStoreError.encoding }
            try execute(
                """
                INSERT INTO remote_grants(namespace, grant_id, device_id, status, payload)
                VALUES(?, ?, ?, ?, ?)
                """,
                bindings: [
                    .text(scope.namespaceKey), .text(grant.grantId), .text(device.deviceId),
                    .text(grant.status), .blob(grantPayload)
                ]
            )
        }
    }

    private func storedSummary(_ id: String, scope: RemoteOwnerScope) throws -> RemoteSessionSummary? {
        try readSummaries("SELECT session_id, device_id, payload FROM remote_sessions WHERE namespace = ? AND session_id = ?",
                          bindings: [.text(scope.namespaceKey), .text(id)]).first
    }

    private func readSummaries(_ sql: String, bindings: [Binding], limit: Int = .max,
                               offset: Int = 0) throws -> [RemoteSessionSummary] {
        guard let database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        var rows: [RemoteSessionSummary] = []
        var skipped = 0
        while rows.count < limit {
            let status = sqlite3_step(statement)
            if status == SQLITE_DONE { break }
            guard status == SQLITE_ROW else { throw RemoteStoreError.sqlite(status) }
            guard let session = sqlite3_column_text(statement, 0), let device = sqlite3_column_text(statement, 1),
                  let bytes = sqlite3_column_blob(statement, 2),
                  let value = try? decoder.decode(RemoteSessionSummary.self, from: Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, 2)))),
                  value.sessionId == String(cString: session), value.deviceId == String(cString: device) else { continue }
            if skipped < offset { skipped += 1 } else { rows.append(value) }
        }
        return rows
    }

    private func upsert(
        session: RemoteSessionSummary,
        scope: RemoteOwnerScope,
        catalogRank: Int?,
        mergeExisting: Bool = true
    ) throws {
        guard try !isSessionDeleted(session.sessionId, scope: scope) else { return }
        var effective = session
        if mergeExisting, let existing = try storedSummary(session.sessionId, scope: scope) {
            effective = existing.merged(with: session)
        }
        guard let payload = try? encoder.encode(effective) else { throw RemoteStoreError.encoding }
        try execute(
            """
            INSERT INTO remote_sessions(namespace, session_id, device_id, control_version, payload, updated_at, catalog_rank)
            VALUES(?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, session_id) DO UPDATE SET
              device_id = excluded.device_id,
              control_version = excluded.control_version,
              payload = excluded.payload,
              updated_at = excluded.updated_at,
              catalog_rank = COALESCE(excluded.catalog_rank, remote_sessions.catalog_rank)
            """,
            bindings: [
                .text(scope.namespaceKey), .text(effective.sessionId), .text(effective.deviceId),
                .text(effective.controlVersion), .blob(payload), .double(Date().timeIntervalSince1970),
                catalogRank.map { .int(Int64($0)) } ?? .null
            ]
        )
    }

    private func replace(
        cache: RemoteSessionCache,
        scope: RemoteOwnerScope,
        mergeExistingSession: Bool = true
    ) throws {
        try upsert(session: cache.session, scope: scope, catalogRank: nil, mergeExisting: mergeExistingSession)
        let entityBindings: [Binding] = [.text(scope.namespaceKey), .text(cache.session.sessionId)]
        try execute("DELETE FROM remote_messages WHERE namespace = ? AND session_id = ?", bindings: entityBindings)
        try execute("DELETE FROM remote_tools WHERE namespace = ? AND session_id = ?", bindings: entityBindings)
        try execute("DELETE FROM remote_approvals WHERE namespace = ? AND session_id = ?", bindings: entityBindings)
        try execute("DELETE FROM remote_questions WHERE namespace = ? AND session_id = ?", bindings: entityBindings)

        try insertMessages(cache, keys: entityBindings)
        for tool in cache.tools {
            guard let payload = try? encoder.encode(tool) else { throw RemoteStoreError.encoding }
            try execute(
                "INSERT INTO remote_tools(namespace, session_id, tool_call_id, revision, payload) VALUES(?, ?, ?, ?, ?)",
                bindings: entityBindings + [.text(tool.toolCallId), .text(tool.revision), .blob(payload)]
            )
        }
        for approval in cache.approvals {
            guard let payload = try? encoder.encode(approval) else { throw RemoteStoreError.encoding }
            try execute(
                "INSERT INTO remote_approvals(namespace, session_id, approval_id, revision, payload) VALUES(?, ?, ?, ?, ?)",
                bindings: entityBindings + [.text(approval.approvalId), .text(approval.approvalVersion), .blob(payload)]
            )
        }
        for question in cache.questions {
            guard let payload = try? encoder.encode(question) else { throw RemoteStoreError.encoding }
            try execute(
                "INSERT INTO remote_questions(namespace, session_id, question_id, revision, payload) VALUES(?, ?, ?, ?, ?)",
                bindings: entityBindings + [.text(question.questionId), .text(question.questionVersion), .blob(payload)]
            )
        }
        try execute(
            """
            INSERT INTO remote_session_waterlines(namespace, session_id, cache_generation, last_applied_seq)
            VALUES(?, ?, ?, ?)
            ON CONFLICT(namespace, session_id) DO UPDATE SET
              cache_generation = excluded.cache_generation, last_applied_seq = excluded.last_applied_seq
            """,
            bindings: entityBindings + [.int(Int64(cache.cacheGeneration)), .text(cache.lastAppliedSeq)]
        )
        try execute(
            """
            INSERT INTO remote_session_cursors(namespace, session_id, messages_before_cursor, tools_next_cursor, approvals_next_cursor, questions_next_cursor)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, session_id) DO UPDATE SET
              messages_before_cursor = excluded.messages_before_cursor,
              tools_next_cursor = excluded.tools_next_cursor,
              approvals_next_cursor = excluded.approvals_next_cursor,
              questions_next_cursor = excluded.questions_next_cursor
            """,
            bindings: entityBindings + [
                cache.messagesBeforeCursor.map(Binding.text) ?? .null,
                cache.toolsNextCursor.map(Binding.text) ?? .null,
                cache.approvalsNextCursor.map(Binding.text) ?? .null,
                cache.questionsNextCursor.map(Binding.text) ?? .null
            ]
        )
    }

    // Read inside BEGIN IMMEDIATE. A cached history page or delayed socket event
    // must not undo a newer snapshot committed by another writer.
    private func checkedCacheGeneration(for cache: RemoteSessionCache, scope: RemoteOwnerScope) throws -> Int {
        guard try !isSessionDeleted(cache.session.sessionId, scope: scope) else { throw RemoteStoreError.staleSnapshot }
        let row = try queryRow(
            """
            SELECT CAST(w.cache_generation AS TEXT), w.last_applied_seq, s.device_id
            FROM remote_session_waterlines w
            JOIN remote_sessions s ON s.namespace = w.namespace AND s.session_id = w.session_id
            WHERE w.namespace = ? AND w.session_id = ?
            """,
            bindings: [.text(scope.namespaceKey), .text(cache.session.sessionId)]
        )
        guard row.isEmpty || row[2] == cache.session.deviceId,
              RemoteSessionCache.acceptsRead(cache.lastAppliedSeq, after: row[safe: 1] ?? nil) else {
            throw RemoteStoreError.staleSnapshot
        }
        return Int((row.first ?? nil) ?? "0") ?? 0
    }

    private func upsertMessageTombstone(id: String, revision: String, baseBindings: [Binding]) throws {
        try execute(
            """
            INSERT INTO remote_messages(namespace, session_id, message_id, revision, payload, tombstone)
            VALUES(?, ?, ?, ?, NULL, 1)
            ON CONFLICT(namespace, session_id, message_id) DO UPDATE SET
              revision = excluded.revision, payload = NULL, tombstone = 1
            """,
            bindings: baseBindings + [.text(id), .text(revision)]
        )
    }

    private func transactionResult(_ operation: () throws -> Void) -> Result<Void, RemoteStoreError> {
        do {
            try ensureAvailable()
            try execute("BEGIN IMMEDIATE")
            do {
                try operation()
                try execute("COMMIT")
                return .success(())
            } catch {
                try? execute("ROLLBACK")
                throw error
            }
        } catch let error as RemoteStoreError { return .failure(error) }
        catch { return .failure(.unavailable) }
    }

    private func insertCommand(_ command: RemotePendingCommand, scope: RemoteOwnerScope) throws {
        let responseBody: Binding
        if let response = command.response {
            guard let value = try? encoder.encode(response) else { throw RemoteStoreError.encoding }
            responseBody = .blob(value)
        } else {
            responseBody = .null
        }
        guard let expiration = RemoteCommandDate.date(command.request.expiresAt) else {
            throw RemoteStoreError.encoding
        }
        try execute(
            """
            INSERT INTO remote_pending_commands(
              namespace, command_id, device_id, session_id, request_body, body_hash,
              expires_at, status, updated_at, command_type, run_id, status_version,
              response_body, first_submitted_at, next_reconcile_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            bindings: [
                .text(scope.namespaceKey), .text(command.commandId), .text(command.request.deviceId),
                command.request.sessionId.map(Binding.text) ?? .null, .blob(command.requestBody),
                .text(command.bodyHash), .double(expiration.timeIntervalSince1970),
                .text(command.status.rawValue), .double(command.updatedAt.timeIntervalSince1970),
                .text(command.request.type.rawValue), command.runId.map(Binding.text) ?? .null,
                command.response.map { .text($0.statusVersion) } ?? .null, responseBody,
                command.firstSubmittedAt.map { .double($0.timeIntervalSince1970) } ?? .null,
                command.nextReconcileAt.map { .double($0.timeIntervalSince1970) } ?? .null
            ]
        )
    }

    private func loadCommandRecord(commandId: String, scope: RemoteOwnerScope) throws -> RemotePendingCommand? {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        let sql = """
        SELECT request_body, body_hash, status, response_body, first_submitted_at,
          next_reconcile_at, updated_at, command_type
        FROM remote_pending_commands WHERE namespace = ? AND command_id = ?
        """
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind([.text(scope.namespaceKey), .text(commandId)], to: statement)
        let step = sqlite3_step(statement)
        if step == SQLITE_DONE { return nil }
        guard step == SQLITE_ROW else { throw RemoteStoreError.sqlite(step) }
        guard let requestBytes = sqlite3_column_blob(statement, 0) else { throw RemoteStoreError.encoding }
        let requestData = Data(bytes: requestBytes, count: Int(sqlite3_column_bytes(statement, 0)))
        guard let hashBytes = sqlite3_column_text(statement, 1),
              let statusBytes = sqlite3_column_text(statement, 2),
              let request = try? decoder.decode(RemoteCommandRequest.self, from: requestData),
              request.commandId == commandId else { throw RemoteStoreError.encoding }
        let savedHash = String(cString: hashBytes)
        guard RemoteCommandCodec.hash(requestData) == savedHash else { throw RemoteStoreError.encoding }
        var localStatus = RemoteLocalCommandStatus(rawValue: String(cString: statusBytes)) ?? .reconciling
        var response: RemoteCommand?
        if sqlite3_column_type(statement, 3) != SQLITE_NULL {
            if let responseBytes = sqlite3_column_blob(statement, 3) {
                let data = Data(bytes: responseBytes, count: Int(sqlite3_column_bytes(statement, 3)))
                response = try? decoder.decode(RemoteCommand.self, from: data)
            }
            if let decoded = response, RemoteCommandReducer.matches(decoded, request: request) {
                localStatus = RemoteLocalCommandStatus(rawValue: decoded.status) ?? .reconciling
            } else {
                response = nil
                localStatus = .reconciling
            }
        } else if sqlite3_column_type(statement, 7) == SQLITE_NULL
                    && (localStatus == .accepted || localStatus == .received || localStatus.isTerminal) {
            // Version-two rows did not persist the server response. Treat any claimed
            // remote state as unknown until GET reconstructs the authoritative record.
            localStatus = .reconciling
            try? execute(
                "UPDATE remote_pending_commands SET status = 'reconciling' WHERE namespace = ? AND command_id = ?",
                bindings: [.text(scope.namespaceKey), .text(commandId)]
            )
        }
        return RemotePendingCommand(
            request: request, requestBody: requestData, bodyHash: savedHash,
            status: localStatus, response: response,
            firstSubmittedAt: sqlite3_column_type(statement, 4) == SQLITE_NULL ? nil : Date(timeIntervalSince1970: sqlite3_column_double(statement, 4)),
            nextReconcileAt: sqlite3_column_type(statement, 5) == SQLITE_NULL ? nil : Date(timeIntervalSince1970: sqlite3_column_double(statement, 5)),
            updatedAt: Date(timeIntervalSince1970: sqlite3_column_double(statement, 6))
        )
    }

    private func loadDraftRecord(
        deviceId: String, sessionKey: String, scope: RemoteOwnerScope
    ) throws -> RemoteDraft? {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        let sql = "SELECT body, updated_at FROM remote_drafts WHERE namespace = ? AND device_id = ? AND session_key = ?"
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind([.text(scope.namespaceKey), .text(deviceId), .text(sessionKey)], to: statement)
        guard sqlite3_step(statement) == SQLITE_ROW,
              let bytes = sqlite3_column_blob(statement, 0),
              let text = String(data: Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, 0))), encoding: .utf8) else {
            return nil
        }
        return RemoteDraft(
            deviceId: deviceId, sessionKey: sessionKey, text: text,
            updatedAt: Date(timeIntervalSince1970: sqlite3_column_double(statement, 1))
        )
    }

    private func loadInputRecoveryRecords(
        scope: RemoteOwnerScope
    ) throws -> [RemoteInputRecoveryRecord] {
        let blobs = try queryBlobs(
            "SELECT payload FROM remote_input_recoveries WHERE namespace = ? ORDER BY updated_at DESC LIMIT 20",
            bindings: [.text(scope.namespaceKey)]
        )
        return try blobs.map { try decoder.decode(RemoteInputRecoveryRecord.self, from: $0) }
    }

    private func loadSessionDeletionRecord(
        requestId: String, scope: RemoteOwnerScope
    ) throws -> RemotePendingSessionDeletion? {
        try queryBlobs(
            "SELECT payload FROM remote_session_deletions WHERE namespace = ? AND request_id = ?",
            bindings: [.text(scope.namespaceKey), .text(requestId)]
        ).first.map { try decoder.decode(RemotePendingSessionDeletion.self, from: $0) }
    }

    private func writeSessionDeletion(
        _ deletion: RemotePendingSessionDeletion, scope: RemoteOwnerScope
    ) throws {
        let payload = try encoder.encode(deletion)
        try execute(
            """
            INSERT INTO remote_session_deletions(
              namespace, request_id, session_id, operation_id, state, payload, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, request_id) DO UPDATE SET
              operation_id = excluded.operation_id, state = excluded.state,
              payload = excluded.payload, updated_at = excluded.updated_at
            """,
            bindings: [
                .text(scope.namespaceKey), .text(deletion.request.requestId),
                .text(deletion.sessionId), deletion.operation.map { .text($0.operationId) } ?? .null,
                .text(deletion.operation?.state ?? "submitting"), .blob(payload),
                .double(deletion.updatedAt.timeIntervalSince1970)
            ]
        )
    }

    private func loadMobileConnectionOperationRecord(
        requestId: String, scope: RemoteOwnerScope
    ) throws -> RemotePendingMobileConnectionOperation? {
        try queryBlobs(
            "SELECT payload FROM remote_mobile_connection_operations WHERE namespace = ? AND request_id = ?",
            bindings: [.text(scope.namespaceKey), .text(requestId)]
        ).first.map { try decoder.decode(RemotePendingMobileConnectionOperation.self, from: $0) }
    }

    private func writeMobileConnectionOperation(
        _ operation: RemotePendingMobileConnectionOperation, scope: RemoteOwnerScope
    ) throws {
        let payload = try encoder.encode(operation)
        try execute(
            """
            INSERT INTO remote_mobile_connection_operations(
              namespace, request_id, target_device_id, status, payload, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, request_id) DO UPDATE SET
              status = excluded.status, payload = excluded.payload, updated_at = excluded.updated_at
            """,
            bindings: [
                .text(scope.namespaceKey), .text(operation.request.requestId),
                .text(operation.targetDeviceId), .text(operation.operation?.status ?? "submitting"),
                .blob(payload), .double(operation.updatedAt.timeIntervalSince1970)
            ]
        )
    }

    private func loadDeviceConnectionOperationRecord(
        requestId: String, scope: RemoteOwnerScope
    ) throws -> RemotePendingDeviceConnectionOperation? {
        try queryBlobs(
            "SELECT payload FROM remote_device_connection_operations WHERE namespace = ? AND request_id = ?",
            bindings: [.text(scope.namespaceKey), .text(requestId)]
        ).first.map { try decoder.decode(RemotePendingDeviceConnectionOperation.self, from: $0) }
    }

    private func writeDeviceConnectionOperation(
        _ operation: RemotePendingDeviceConnectionOperation, scope: RemoteOwnerScope
    ) throws {
        let payload = try encoder.encode(operation)
        try execute(
            """
            INSERT INTO remote_device_connection_operations(
              namespace, request_id, target_device_id, release_state, payload, updated_at
            ) VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace, request_id) DO UPDATE SET
              release_state = excluded.release_state, payload = excluded.payload,
              updated_at = excluded.updated_at
            """,
            bindings: [
                .text(scope.namespaceKey), .text(operation.request.requestId),
                .text(operation.targetDeviceId),
                .text(operation.operation?.releaseState ?? "submitting"),
                .blob(payload), .double(operation.updatedAt.timeIntervalSince1970)
            ]
        )
    }

    private func schemaVersion() throws -> Int32 {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, "PRAGMA user_version", -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        guard sqlite3_step(statement) == SQLITE_ROW else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        return sqlite3_column_int(statement, 0)
    }

    private func tableNames() throws -> Set<String> {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        let sql = "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'remote_%'"
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        var names = Set<String>()
        while sqlite3_step(statement) == SQLITE_ROW {
            if let value = sqlite3_column_text(statement, 0) {
                names.insert(String(cString: value))
            }
        }
        return names
    }

    private func scalarInt(_ sql: String, bindings: [Binding]) throws -> Int {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        guard sqlite3_step(statement) == SQLITE_ROW else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        return Int(sqlite3_column_int64(statement, 0))
    }

    private func queryBlobs(_ sql: String, bindings: [Binding], requireComplete: Bool = false) throws -> [Data] {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        var values: [Data] = []
        var status = sqlite3_step(statement)
        while status == SQLITE_ROW {
            if let bytes = sqlite3_column_blob(statement, 0) {
                values.append(Data(bytes: bytes, count: Int(sqlite3_column_bytes(statement, 0))))
            }
            status = sqlite3_step(statement)
        }
        if requireComplete && status != SQLITE_DONE { throw RemoteStoreError.sqlite(status) }
        return values
    }

    private func queryTextValues(_ sql: String, bindings: [Binding]) throws -> [String] {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        var values: [String] = []
        var status = sqlite3_step(statement)
        while status == SQLITE_ROW {
            if let value = sqlite3_column_text(statement, 0) { values.append(String(cString: value)) }
            status = sqlite3_step(statement)
        }
        guard status == SQLITE_DONE else { throw RemoteStoreError.sqlite(status) }
        return values
    }

    private func decodeBlobs<Value: Decodable>(_ sql: String, bindings: [Binding]) throws -> [Value] {
        try queryBlobs(sql, bindings: bindings).map { try decoder.decode(Value.self, from: $0) }
    }

    private func queryRow(_ sql: String, bindings: [Binding]) throws -> [String?] {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        let step = sqlite3_step(statement)
        if step == SQLITE_DONE { return [] }
        guard step == SQLITE_ROW else { throw RemoteStoreError.sqlite(step) }
        return (0..<sqlite3_column_count(statement)).map { index in
            sqlite3_column_text(statement, index).map { String(cString: $0) }
        }
    }

    private func queryTextDictionary(_ sql: String, bindings: [Binding]) throws -> [String: String] {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        var values: [String: String] = [:]
        while sqlite3_step(statement) == SQLITE_ROW {
            guard let key = sqlite3_column_text(statement, 0), let value = sqlite3_column_text(statement, 1) else { continue }
            values[String(cString: key)] = String(cString: value)
        }
        return values
    }

    private func insertMessages(_ cache: RemoteSessionCache, keys: [Binding]) throws {
        guard !cache.messages.isEmpty || !cache.messageTombstones.isEmpty else { return }
        guard let database else { throw RemoteStoreError.unavailable }
        // Prepare once per snapshot. All values, including tombstones, are
        // rebound on every step within the caller's existing transaction.
        let sql = "INSERT INTO remote_messages(namespace, session_id, message_id, revision, payload, tombstone) VALUES(?, ?, ?, ?, ?, ?)"
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        func insert(id: String, revision: String, payload: Data?) throws {
            try bind(keys + [.text(id), .text(revision), payload.map(Binding.blob) ?? .null,
                             .int(payload == nil ? 1 : 0)], to: statement)
            let status = sqlite3_step(statement)
            guard status == SQLITE_DONE else { throw RemoteStoreError.sqlite(status) }
            sqlite3_reset(statement)
        }
        for message in cache.messages {
            guard let payload = try? encoder.encode(message) else { throw RemoteStoreError.encoding }
            try insert(id: message.id, revision: message.revision, payload: payload)
        }
        for (messageId, revision) in cache.messageTombstones {
            try insert(id: messageId, revision: revision, payload: nil)
        }
    }

    private func execute(_ sql: String, bindings: [Binding] = []) throws {
        guard let database = database else { throw RemoteStoreError.unavailable }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(database, sql, -1, &statement, nil) == SQLITE_OK else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
        defer { sqlite3_finalize(statement) }
        try bind(bindings, to: statement)
        let result = sqlite3_step(statement)
        guard result == SQLITE_DONE || result == SQLITE_ROW else {
            throw RemoteStoreError.sqlite(sqlite3_errcode(database))
        }
    }

    private func bind(_ bindings: [Binding], to statement: OpaquePointer?) throws {
        for (offset, binding) in bindings.enumerated() {
            let index = Int32(offset + 1)
            let result: Int32
            switch binding {
            case .null:
                result = sqlite3_bind_null(statement, index)
            case .text(let value):
                result = sqlite3_bind_text(statement, index, value, -1, Self.sqliteTransient)
            case .int(let value):
                result = sqlite3_bind_int64(statement, index, sqlite3_int64(value))
            case .double(let value):
                result = sqlite3_bind_double(statement, index, value)
            case .blob(let data):
                result = data.withUnsafeBytes { bytes in
                    sqlite3_bind_blob(statement, index, bytes.baseAddress, Int32(data.count), Self.sqliteTransient)
                }
            }
            guard result == SQLITE_OK else { throw RemoteStoreError.sqlite(result) }
        }
    }

    private func closeDatabase() {
        if let database = database {
            sqlite3_close(database)
            self.database = nil
        }
    }

    private enum Binding {
        case null
        case text(String)
        case int(Int64)
        case double(Double)
        case blob(Data)
    }

    private static let sqliteTransient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private static let schemaV1Statements = [
        "CREATE TABLE IF NOT EXISTS remote_owners(namespace TEXT PRIMARY KEY, user_id TEXT NOT NULL, scope_key TEXT NOT NULL, mobile_device_id TEXT NOT NULL, updated_at REAL NOT NULL)",
        "CREATE TABLE IF NOT EXISTS remote_devices(namespace TEXT NOT NULL, device_id TEXT NOT NULL, connection_status TEXT NOT NULL, remote_enabled INTEGER NOT NULL, sync_status TEXT NOT NULL, metadata_version TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, device_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_grants(namespace TEXT NOT NULL, grant_id TEXT NOT NULL, device_id TEXT NOT NULL, status TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, grant_id), UNIQUE(namespace, device_id), FOREIGN KEY(namespace, device_id) REFERENCES remote_devices(namespace, device_id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_sessions(namespace TEXT NOT NULL, session_id TEXT NOT NULL, device_id TEXT NOT NULL, control_version TEXT, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, session_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_messages(namespace TEXT NOT NULL, session_id TEXT NOT NULL, message_id TEXT NOT NULL, revision TEXT NOT NULL, payload BLOB, tombstone INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(namespace, session_id, message_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_tools(namespace TEXT NOT NULL, session_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, revision TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, session_id, tool_call_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_approvals(namespace TEXT NOT NULL, session_id TEXT NOT NULL, approval_id TEXT NOT NULL, revision TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, session_id, approval_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_session_waterlines(namespace TEXT NOT NULL, session_id TEXT NOT NULL, cache_generation INTEGER NOT NULL DEFAULT 0, last_applied_seq TEXT NOT NULL DEFAULT '0', PRIMARY KEY(namespace, session_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_pending_commands(namespace TEXT NOT NULL, command_id TEXT NOT NULL, device_id TEXT NOT NULL, session_id TEXT, request_body BLOB NOT NULL, body_hash TEXT NOT NULL, expires_at REAL NOT NULL, status TEXT NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, command_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_drafts(namespace TEXT NOT NULL, device_id TEXT NOT NULL, session_key TEXT NOT NULL, body BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, device_id, session_key), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_tombstones(namespace TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, revision TEXT, deleted_at REAL NOT NULL, PRIMARY KEY(namespace, entity_type, entity_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS remote_sessions_device_idx ON remote_sessions(namespace, device_id, updated_at)",
        "CREATE INDEX IF NOT EXISTS remote_commands_status_idx ON remote_pending_commands(namespace, status, updated_at)"
    ]

    private static let schemaV2Statements = [
        "ALTER TABLE remote_sessions ADD COLUMN catalog_rank INTEGER",
        "CREATE INDEX IF NOT EXISTS remote_sessions_catalog_idx ON remote_sessions(namespace, catalog_rank)",
        "CREATE TABLE IF NOT EXISTS remote_session_cursors(namespace TEXT NOT NULL, session_id TEXT NOT NULL, messages_before_cursor TEXT, tools_next_cursor TEXT, approvals_next_cursor TEXT, PRIMARY KEY(namespace, session_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)"
    ]

    private static let schemaV3Statements = [
        "CREATE TABLE IF NOT EXISTS remote_pending_commands(namespace TEXT NOT NULL, command_id TEXT NOT NULL, device_id TEXT NOT NULL, session_id TEXT, request_body BLOB NOT NULL, body_hash TEXT NOT NULL, expires_at REAL NOT NULL, status TEXT NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, command_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "ALTER TABLE remote_pending_commands ADD COLUMN command_type TEXT",
        "ALTER TABLE remote_pending_commands ADD COLUMN run_id TEXT",
        "ALTER TABLE remote_pending_commands ADD COLUMN status_version TEXT",
        "ALTER TABLE remote_pending_commands ADD COLUMN response_body BLOB",
        "ALTER TABLE remote_pending_commands ADD COLUMN first_submitted_at REAL",
        "ALTER TABLE remote_pending_commands ADD COLUMN next_reconcile_at REAL",
        "CREATE INDEX IF NOT EXISTS remote_commands_reconcile_idx ON remote_pending_commands(namespace, status, next_reconcile_at)"
    ]

    private static let schemaV4Statements = [
        "CREATE TABLE IF NOT EXISTS remote_agent_catalogs(namespace TEXT NOT NULL, device_id TEXT NOT NULL, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, device_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE TABLE IF NOT EXISTS remote_agent_selections(namespace TEXT NOT NULL, device_id TEXT NOT NULL, agent_id TEXT NOT NULL, PRIMARY KEY(namespace, device_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)"
    ]

    private static let schemaV5Statements = [
        "CREATE TABLE IF NOT EXISTS remote_projection_state(namespace TEXT PRIMARY KEY, projection_version INTEGER NOT NULL, updated_at REAL NOT NULL, FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)"
    ]

    private static let schemaV6Statements = [
        "CREATE TABLE IF NOT EXISTS remote_input_recoveries(namespace TEXT NOT NULL, draft_id TEXT NOT NULL, device_id TEXT NOT NULL, session_key TEXT NOT NULL, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, draft_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS remote_input_recoveries_device_idx ON remote_input_recoveries(namespace, device_id, updated_at)"
    ]

    private static let schemaV7Statements = [
        "CREATE TABLE IF NOT EXISTS remote_questions(namespace TEXT NOT NULL, session_id TEXT NOT NULL, question_id TEXT NOT NULL, revision TEXT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY(namespace, session_id, question_id), FOREIGN KEY(namespace, session_id) REFERENCES remote_sessions(namespace, session_id) ON DELETE CASCADE)",
        "ALTER TABLE remote_session_cursors ADD COLUMN questions_next_cursor TEXT"
    ]

    private static let schemaV8Statements = [
        "CREATE TABLE IF NOT EXISTS remote_session_deletions(namespace TEXT NOT NULL, request_id TEXT NOT NULL, session_id TEXT NOT NULL, operation_id TEXT, state TEXT NOT NULL, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, request_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS remote_session_deletions_state_idx ON remote_session_deletions(namespace, state, updated_at)"
    ]

    private static let schemaV9Statements = [
        "CREATE TABLE IF NOT EXISTS remote_mobile_connection_operations(namespace TEXT NOT NULL, request_id TEXT NOT NULL, target_device_id TEXT NOT NULL, status TEXT NOT NULL, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, request_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS remote_mobile_connection_operations_status_idx ON remote_mobile_connection_operations(namespace, status, updated_at)"
    ]

    private static let schemaV10Statements = [
        "CREATE TABLE IF NOT EXISTS remote_device_connection_operations(namespace TEXT NOT NULL, request_id TEXT NOT NULL, target_device_id TEXT NOT NULL, release_state TEXT NOT NULL, payload BLOB NOT NULL, updated_at REAL NOT NULL, PRIMARY KEY(namespace, request_id), FOREIGN KEY(namespace) REFERENCES remote_owners(namespace) ON DELETE CASCADE)",
        "CREATE INDEX IF NOT EXISTS remote_device_connection_operations_state_idx ON remote_device_connection_operations(namespace, release_state, updated_at)"
    ]
}

private extension Result where Success == Void, Failure == RemoteStoreError {
    var isSuccess: Bool {
        if case .success = self { return true }
        return false
    }
}

private extension Array {
    subscript(safe index: Index) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}

extension Notification.Name {
    static let remoteConversationCacheWillClear = Notification.Name("remoteConversationCacheWillClear")
    static let remoteConversationCacheDidClear = Notification.Name("remoteConversationCacheDidClear")
}
