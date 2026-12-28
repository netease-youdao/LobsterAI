import CryptoKit
import Foundation

enum CloudFileError: LocalizedError {
    case limitExceeded, unusable, taskChanged, sharingPermissionRequired
    case fileTooLarge(String, Int64), totalTooLarge(Int64)

    var errorDescription: String? {
        switch self {
        case .sharingPermissionRequired: return L10n.text("cloud.sharing.required")
        case .limitExceeded: return L10n.source("附件数量、大小或上传额度超过当前限制。")
        case .unusable: return L10n.text("cloud.files.unusable")
        case .taskChanged: return L10n.text("cloud.turn.changed")
        case .fileTooLarge(let name, let limit):
            return L10n.text("cloud.files.tooLarge", name, ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))
        case .totalTooLarge(let limit):
            return L10n.text("cloud.files.totalTooLarge", ByteCountFormatter.string(fromByteCount: limit, countStyle: .file))
        }
    }
}

private struct CloudUploadIntent: Codable {
    let target: [String: String]?
    let requestId, draftId, fileName, mimeType, sizeBytes, sha256: String
}

private struct CloudUploadState: Decodable {
    let uploadId, uploadStatus: String
    let partBytes, partCount: Int?
    let missingParts: [Int]?
    let asset: CloudInput.Asset?
}

private struct CloudPartReceipt: Decodable {
    let uploadId, sha256: String
    let partNo: Int
    let received: Bool
}

private final class CloudStagedFiles {
    let files: [RemoteUploadAttachment]
    init(_ files: [RemoteUploadAttachment]) { self.files = files }
    deinit { for file in files { file.cleanup() } }
}

final class CloudUploadDraft {
    struct Entry {
        let create = UUID(), complete = UUID()
        var uploadID: String?
        var assetID: String?
    }
    var entries: [String: Entry] = [:]
    var abandoned = false
    var aborted = Set<String>()
}

extension CloudWorkspace {
    func abandonUploads(_ draftID: UUID) {
        guard let draft = uploadDrafts.removeValue(forKey: draftID) else { return }
        draft.abandoned = true
        // A lost turn response may already have bound these assets.
        var protected = Set<String>()
        if hasPendingTurn {
            guard let url = try? journalURL(), let data = try? Data(contentsOf: url),
                  let pending = try? JSONDecoder().decode(CloudPendingTurn.self, from: data) else { return }
            protected = Set(pending.request.input.assets.map(\.assetId))
        }
        for entry in draft.entries.values {
            if let asset = entry.assetID, protected.contains(asset) { continue }
            if let id = entry.uploadID { abortUpload(id, draft: draft) }
        }
    }

    private func abortUpload(_ id: String, draft: CloudUploadDraft) {
        guard draft.aborted.insert(id).inserted else { return }
        let request = ["requestId": UUID().uuidString.lowercased()]
        authorized({ api, token, headers, reply in
            api.post(path: "/api/cloud/v1/assets/uploads/" + id + "/abort", body: request,
                     accessToken: token, additionalHeaders: headers, completion: reply)
        }) { (_: Result<CloudUploadState, RemoteAPIError>) in }
    }

    func releaseUploads(_ assets: [CloudInput.Asset], abort: Bool = false) {
        let ids = Set(assets.map(\.assetId))
        for draft in uploadDrafts.values {
            for (key, entry) in draft.entries where entry.assetID.map(ids.contains) == true {
                if abort, let id = entry.uploadID { abortUpload(id, draft: draft) }
                draft.entries.removeValue(forKey: key)
            }
        }
    }

    func upload(_ staged: [RemoteUploadAttachment], draftID: UUID, policy: CloudCatalog.InputPolicy, taskID: String? = nil,
                progress: @escaping (Int, Int) -> Void = { _, _ in },
                completion: @escaping (Result<[CloudInput.Asset], Error>) -> Void) {
        let files = CloudStagedFiles(staged)
        guard permitsAISharing else { completion(.failure(CloudFileError.sharingPermissionRequired)); return }
        func recordValidation(_ reason: String? = nil) {
            var fields: [RLogField: String] = [.operation: "validate", .page: taskID == nil ? "cloud_new" : "cloud_followup",
                .attachmentCount: String(staged.count), .outcome: reason == nil ? "accepted" : "blocked"]
            if let reason { fields[.reasonCode] = reason }
            AppAnalytics.record(.file, fields)
        }
        guard !transferring, !staged.isEmpty, staged.count <= policy.maxInputFiles,
              let totalLimit = Int64(policy.maxInputBytes),
              staged.allSatisfy({ $0.sizeBytes > 0 }) else {
            recordValidation(transferring ? "busy" : (staged.count > policy.maxInputFiles ? "count_limit" : "invalid_input"))
            completion(.failure(CloudFileError.limitExceeded)); return
        }
        do {
            for file in staged { try policy.validate(name: file.fileName, bytes: file.sizeBytes) }
        } catch {
            switch error {
            case RemoteSessionServiceError.fileTypeNotAllowed: recordValidation("file_type")
            case CloudFileError.fileTooLarge: recordValidation("file_size")
            default: recordValidation("invalid_policy")
            }
            completion(.failure(error)); return
        }
        guard staged.reduce(Int64(0), { $0 + $1.sizeBytes }) <= totalLimit else {
            recordValidation("total_size")
            completion(.failure(CloudFileError.totalTooLarge(totalLimit))); return
        }
        var target: [String: String]?
        if capabilities?.features.uploadTargetPolicy == true {
            if let taskID { target = ["taskId": taskID] }
            else if let catalog { target = ["catalogVersion": catalog.catalogVersion, "executionMode": creationMode] }
            else { recordValidation("target_changed"); completion(.failure(CloudFileError.taskChanged)); return }
        }
        recordValidation()
        let draft = uploadDrafts[draftID] ?? CloudUploadDraft()
        uploadDrafts[draftID] = draft
        transferring = true
        let stamp = identityGeneration
        var assets: [CloudInput.Asset] = []
        func finish(_ result: Result<[CloudInput.Asset], Error>) {
            guard identityGeneration == stamp else { return }
            transferring = false
            completion(result)
        }
        func next(_ index: Int) {
            if index == files.files.count { finish(.success(assets)); return }
            progress(index + 1, files.files.count)
            let file = files.files[index]
            // Recover the same upload when the caller retries this draft and these exact bytes.
            let key = Self.digest(Data([draftID.uuidString, target?["taskId"] ?? "", target?["catalogVersion"] ?? "", target?["executionMode"] ?? "", String(index), file.fileName, file.mimeType, file.sha256].joined(separator: "|").utf8))
            let entry = draft.entries[key] ?? CloudUploadDraft.Entry()
            draft.entries[key] = entry
            let body = CloudUploadIntent(target: target, requestId: entry.create.uuidString.lowercased(), draftId: draftID.uuidString.lowercased(),
                fileName: file.fileName, mimeType: file.mimeType, sizeBytes: String(file.sizeBytes), sha256: file.sha256)
            func failed(_ error: RemoteAPIError) {
                if case .server(422, 48023, _, _) = error {
                    if let id = draft.entries.removeValue(forKey: key)?.uploadID { abortUpload(id, draft: draft) }
                }
                finish(.failure(error))
            }
            func process(_ state: CloudUploadState, checks: Int) {
                guard Self.validID(state.uploadId) else { finish(.failure(RemoteAPIError.invalidResponse)); return }
                draft.entries[key]?.uploadID = state.uploadId
                if draft.abandoned {
                    abortUpload(state.uploadId, draft: draft)
                    finish(.failure(CloudFileError.taskChanged))
                    return
                }
                let path = "assets/uploads/" + state.uploadId
                func reload(_ delay: TimeInterval) {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                        guard self.identityGeneration == stamp, self.transferring else { return }
                        self.read(path) { (result: Result<CloudUploadState, RemoteAPIError>) in
                            switch result {
                            case .success(let newState): process(newState, checks: checks + 1)
                            case .failure(let error): failed(error)
                            }
                        }
                    }
                }
                switch state.uploadStatus {
                case "ready":
                    guard let asset = state.asset, asset.sha256 == file.sha256 else { finish(.failure(RemoteAPIError.invalidResponse)); return }
                    draft.entries[key]?.assetID = asset.assetId
                    assets.append(asset)
                    next(index + 1)
                case "verifying":
                    if checks < 120 { reload(1) } else { finish(.failure(URLError(.timedOut))) }
                case "uploading":
                    guard let missing = state.missingParts else {
                        if checks < 120 { reload(0.3) } else { finish(.failure(URLError(.timedOut))) }
                        return
                    }
                    guard let bytes = state.partBytes, bytes > 0, bytes <= 16 * 1024 * 1024,
                          let count = state.partCount, count == (Int(file.sizeBytes) - 1) / bytes + 1,
                          missing.allSatisfy({ (1...count).contains($0) }) else {
                        finish(.failure(RemoteAPIError.invalidResponse)); return
                    }
                    func part(_ position: Int) {
                        guard !draft.abandoned else { finish(.failure(CloudFileError.taskChanged)); return }
                        guard position < missing.count else {
                            self.authorized({ api, token, headers, reply in
                                api.post(path: "/api/cloud/v1/" + path + "/complete",
                                         body: ["requestId": entry.complete.uuidString.lowercased(), "sha256": file.sha256],
                                         accessToken: token, additionalHeaders: headers, completion: reply)
                            }) { (result: Result<CloudUploadState, RemoteAPIError>) in
                                switch result {
                                case .success: reload(0.3)
                                case .failure(let error): failed(error)
                                }
                            }
                            return
                        }
                        let number = missing[position]
                        let offset = Int64(number - 1) * Int64(bytes)
                        DispatchQueue.global(qos: .utility).async {
                            let data = Result { try file.read(offset: offset, count: bytes) }
                            let checksum = try? data.map(Self.digest).get()
                            DispatchQueue.main.async {
                                guard self.identityGeneration == stamp, self.transferring else { return }
                                guard !draft.abandoned else { finish(.failure(CloudFileError.taskChanged)); return }
                                guard case .success(let chunk) = data, let checksum,
                                      chunk.count == min(Int(file.sizeBytes - offset), bytes) else {
                                    finish(.failure(RemoteAPIError.requestEncoding)); return
                                }
                                self.authorized({ api, token, headers, reply in
                                    var headers = headers
                                    headers["X-Content-SHA256"] = checksum
                                    headers["Content-Length"] = String(chunk.count)
                                    api.put(path: "/api/cloud/v1/" + path + "/parts/" + String(number),
                                            bodyData: chunk, accessToken: token, additionalHeaders: headers, completion: reply)
                                }) { (result: Result<CloudPartReceipt, RemoteAPIError>) in
                                    switch result {
                                    case .success(let receipt) where receipt.received && receipt.sha256 == checksum && receipt.partNo == number && receipt.uploadId == state.uploadId:
                                        part(position + 1)
                                    case .success: finish(.failure(RemoteAPIError.invalidResponse))
                                    case .failure(let error): failed(error)
                                    }
                                }
                            }
                        }
                    }
                    part(0)
                case "expired", "aborted", "rejected", "failed":
                    draft.entries[key] = nil
                    finish(.failure(CloudFileError.unusable))
                default: finish(.failure(RemoteAPIError.invalidResponse))
                }
            }
            authorized({ api, token, headers, reply in
                api.post(path: "/api/cloud/v1/assets/uploads", body: body, accessToken: token,
                         additionalHeaders: headers, completion: reply)
            }) { (result: Result<CloudUploadState, RemoteAPIError>) in
                switch result {
                case .success(let state): process(state, checks: 0)
                case .failure(let error): failed(error)
                }
            }
        }
        next(0)
    }

    func loadOriginals(message: String, reportError: Bool = true, completion: (([CloudTaskSnapshot.Item]?) -> Void)? = nil) {
        struct List: Decodable { let items: [CloudTaskSnapshot.Item] }
        guard capabilities?.features.inputAttachmentHistory == true, Self.validID(message), let task = openedTask else { completion?(nil); return }
        read("tasks/" + task.id + "/messages/" + message + "/attachments") { (result: Result<List, RemoteAPIError>) in
            guard self.openedTask?.id == task.id else { return }
            switch result {
            case .success(let list): self.originalFiles[message] = list.items; completion?(list.items)
            case .failure(let error):
                if reportError { self.writeError = cloudUserMessage(error) }
                completion?(nil)
            }
        }
    }

    func clearPreview() {
        if let partial = partialDownload, !partial.isCachedStore {
            try? FileManager.default.removeItem(at: partial.url.deletingLastPathComponent())
        } else if partialDownload == nil, let url = previewFile, !artifactStore.owns(url) {
            try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
        }
        if downloadInProgress { transferring = false; downloadInProgress = false }
        partialDownload = nil
        previewTarget = nil
    }

    func download(_ item: CloudTaskSnapshot.Item, messageID: String? = nil, entry: String = "message") {
        let analytics = AppAnalytics.beginUserAction(.file, [.operation: "preview", .page: "cloud_conversation",
            .entry: entry, .resourceSource: messageID == nil ? "artifact" : "input_attachment"])
        fetchFile(item, messageID: messageID) { result in
            analytics.finish(result, success: "ready")
            switch result {
            case .success(let url):
                self.previewTarget = item.previewItem(url: url, namespace: self.preferenceKey)
            case .failure(let error):
                self.writeError = cloudUserMessage(error)
            }
        }
    }

    func fetchFile(_ item: CloudTaskSnapshot.Item, messageID: String? = nil,
                   completion: @escaping (Result<URL, Error>) -> Void) {
        guard let task = openedTask, let asset = messageID == nil ? item.artifactId : item.assetId,
              Self.validID(asset), let version = item.version, let bytes = item.downloadSize,
              let hash = item.sha256 else { completion(.failure(RemoteArtifactFileError.invalidMetadata)); return }
        let name = item.resolvedFileName ?? asset
        let stateKey = item.artifactVersionID

        // Fast-path: already verified and persisted in ArtifactCache for this task artifact.
        if messageID == nil, let namespace = preferenceKey,
           let cached = artifactStore.cachedCloudArtifactURL(
               namespace: namespace, taskId: task.id, artifactId: asset,
               version: version, fileName: name, sizeBytes: Int64(bytes), sha256: hash
           ) {
            artifactDownloadStates[stateKey] = .ready(cached)
            completion(.success(cached))
            return
        }

        guard !transferring else { completion(.failure(RemoteArtifactFileError.unavailable)); return }

        var route = "/api/cloud/v1/tasks/" + task.id
        if let messageID {
            guard Self.validID(messageID), capabilities?.features.inputAttachmentHistory == true else {
                completion(.failure(RemoteArtifactFileError.unavailable)); return
            }
            route += "/messages/" + messageID + "/attachments/" + asset
        } else { route += "/artifacts/" + asset }
        route += "/versions/" + version + "/content"

        var cachedPrep: (partURL: URL, finalURL: URL, metadataURL: URL, metadata: RemoteArtifactFileMetadata)?
        if messageID == nil, let namespace = preferenceKey {
            do {
                let prepared = try artifactStore.prepareCloudArtifact(
                    namespace: namespace, taskId: task.id, artifactId: asset, version: version,
                    fileName: name, mimeType: item.mimeType ?? "application/octet-stream",
                    sizeBytes: Int64(bytes), sha256: hash
                )
                if let cached = prepared.cachedURL {
                    artifactDownloadStates[stateKey] = .ready(cached)
                    completion(.success(cached))
                    return
                }
                cachedPrep = (prepared.partURL, prepared.finalURL, prepared.metadataURL, prepared.metadata)
                partialDownload = (route, hash, prepared.partURL, true)
            } catch {
                completion(.failure(error))
                return
            }
        } else if partialDownload?.route != route || partialDownload?.hash != hash {
            clearPreview()
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let url = directory.appendingPathComponent(name)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
                try Data().write(to: url, options: [.atomic, .completeFileProtection])
                partialDownload = (route, hash, url, false)
            } catch { completion(.failure(error)); return }
        }

        guard let url = partialDownload?.url else { completion(.failure(RemoteArtifactFileError.unavailable)); return }
        downloadInProgress = true
        transferring = true
        writeError = nil
        artifactDownloadStates[stateKey] = .downloading(receivedBytes: 0, totalBytes: Int64(bytes))

        func finish(_ result: Result<URL, Error>) {
            transferring = false
            downloadInProgress = false
            switch result {
            case .success(let finalURL):
                artifactDownloadStates[stateKey] = .ready(finalURL)
            case .failure(let error):
                artifactDownloadStates[stateKey] = .failed(cloudUserMessage(error))
            }
            completion(result)
        }
        func verify() throws {
            if var prep = cachedPrep {
                let finalURL = try artifactStore.finishCloudArtifact(
                    metadata: &prep.metadata, partURL: prep.partURL,
                    finalURL: prep.finalURL, metadataURL: prep.metadataURL
                )
                partialDownload = nil
                finish(.success(finalURL))
                return
            }
            let saved = try Data(contentsOf: url, options: .mappedIfSafe)
            guard saved.count == bytes, Self.digest(saved) == hash else {
                clearPreview()
                throw RemoteArtifactFileError.checksumMismatch
            }
            finish(.success(url))
        }
        func part() {
            do {
                guard partialDownload?.url == url, openedTask?.id == task.id else { return }
                let offset = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                guard offset <= bytes else { throw RemoteAPIError.invalidResponse }
                if offset == bytes && bytes > 0 { try verify(); return }
                let end = min(bytes, offset + 1_048_576) - 1
                let range = bytes > 0 ? "bytes=\(offset)-\(end)" : nil
                let etag = "\"" + hash + "\""
                authorized({ api, token, headers, reply in
                    api.getBinary(path: route, accessToken: token, cloudEnvironment: headers["X-Cloud-Environment-Id"],
                                  ifRange: offset > 0 ? etag : nil, range: range,
                                  maximumBytes: max(bytes, 1), completion: reply)
                }) { (result: Result<RemoteBinaryResponse, RemoteAPIError>) in
                    guard self.partialDownload?.url == url, self.openedTask?.id == task.id else {
                        return
                    }
                    do {
                        let response = try result.get()
                        guard response.header("ETag") == etag else { throw RemoteAPIError.invalidResponse }
                        if response.statusCode == 200 {
                            guard response.data.count == bytes else { throw RemoteAPIError.invalidResponse }
                            try response.data.write(to: url, options: [.atomic, .completeFileProtection])
                            self.artifactDownloadStates[stateKey] = .downloading(
                                receivedBytes: Int64(bytes), totalBytes: Int64(bytes)
                            )
                        } else {
                            guard response.header("Content-Range") == "bytes \(offset)-\(end)/\(bytes)",
                                  response.data.count == end - offset + 1 else { throw RemoteAPIError.invalidResponse }
                            let file = try FileHandle(forWritingTo: url)
                            defer { try? file.close() }
                            try file.seek(toOffset: UInt64(offset))
                            try file.write(contentsOf: response.data)
                            self.artifactDownloadStates[stateKey] = .downloading(
                                receivedBytes: Int64(end + 1), totalBytes: Int64(bytes)
                            )
                            if end + 1 < bytes { part(); return }
                        }
                        try verify()
                    } catch { finish(.failure(error)) }
                }
            } catch { finish(.failure(error)) }
        }
        part()
    }

    /// Only generated files belong in ArtifactCache. Fetch input thumbnails in memory
    /// without blocking interactive card downloads (`transferring`).
    func fetchInlineImageData(
        for item: CloudTaskSnapshot.Item, messageID: String? = nil,
        completion: @escaping (Data?) -> Void
    ) {
        guard !item.isDownloadOnly, let task = openedTask,
              let asset = messageID == nil ? item.artifactId : item.assetId, Self.validID(asset),
              let version = item.version, let bytes = item.downloadSize,
              bytes > 0, Int64(bytes) <= ConversationArtifactDescriptor.maxInlineImageBytes,
              let hash = item.sha256, let namespace = preferenceKey else {
            completion(nil)
            return
        }
        let name = item.resolvedFileName ?? asset
        var route = "/api/cloud/v1/tasks/" + task.id
        if let messageID {
            guard Self.validID(messageID), capabilities?.features.inputAttachmentHistory == true else {
                completion(nil)
                return
            }
            route += "/messages/" + messageID + "/attachments/" + asset
        } else {
            route += "/artifacts/" + asset
        }
        route += "/versions/" + version + "/content"
        if messageID == nil, let cached = artifactStore.cachedCloudArtifactURL(
            namespace: namespace, taskId: task.id, artifactId: asset,
            version: version, fileName: name, sizeBytes: Int64(bytes), sha256: hash
        ) {
            DispatchQueue.global(qos: .userInitiated).async {
                let data = try? Data(contentsOf: cached)
                DispatchQueue.main.async { completion(data) }
            }
            return
        }
        // A recycled cell can request the same thumbnail before the first load completes.
        let downloadKey = route + "/" + hash
        if activeThumbnailDownloads[downloadKey] != nil {
            activeThumbnailDownloads[downloadKey]?.completions.append(completion)
            return
        }
        let download = ThumbnailDownload(completions: [completion])
        activeThumbnailDownloads[downloadKey] = download
        let downloadID = download.id
        let stamp = identityGeneration
        let etag = "\"" + hash + "\""
        var accumulated = Data()
        accumulated.reserveCapacity(bytes)

        func finish(_ data: Data?) {
            guard activeThumbnailDownloads[downloadKey]?.id == downloadID,
                  let current = activeThumbnailDownloads.removeValue(forKey: downloadKey) else { return }
            for callback in current.completions { callback(data) }
        }

        func fetchChunk(offset: Int) {
            guard identityGeneration == stamp, openedTask?.id == task.id else { finish(nil); return }
            let end = min(bytes, offset + 1_048_576) - 1
            let range = "bytes=\(offset)-\(end)"
            authorized({ api, token, headers, reply in
                api.getBinary(path: route, accessToken: token, cloudEnvironment: headers["X-Cloud-Environment-Id"],
                              ifRange: offset > 0 ? etag : nil, range: range,
                              maximumBytes: max(bytes, 1), completion: reply)
            }) { (result: Result<RemoteBinaryResponse, RemoteAPIError>) in
                guard self.identityGeneration == stamp, self.openedTask?.id == task.id else {
                    finish(nil)
                    return
                }
                guard case .success(let response) = result, response.header("ETag") == etag else {
                    finish(nil)
                    return
                }
                if response.statusCode == 200 {
                    guard response.data.count == bytes else { finish(nil); return }
                    accumulated = response.data
                } else {
                    guard response.header("Content-Range") == "bytes \(offset)-\(end)/\(bytes)",
                          response.data.count == end - offset + 1 else { finish(nil); return }
                    accumulated.append(response.data)
                    if end + 1 < bytes {
                        fetchChunk(offset: end + 1)
                        return
                    }
                }
                guard accumulated.count == bytes, Self.digest(accumulated) == hash else {
                    finish(nil)
                    return
                }
                if messageID != nil {
                    finish(accumulated)
                    return
                }
                let verifiedData = accumulated
                DispatchQueue.global(qos: .utility).async {
                    if var prep = try? self.artifactStore.prepareCloudArtifact(
                        namespace: namespace, taskId: task.id, artifactId: asset, version: version,
                        fileName: name, mimeType: item.mimeType ?? "application/octet-stream",
                        sizeBytes: Int64(bytes), sha256: hash
                    ), prep.cachedURL == nil {
                        try? verifiedData.write(to: prep.partURL, options: [.atomic, .completeFileProtection])
                        _ = try? self.artifactStore.finishCloudArtifact(
                            metadata: &prep.metadata, partURL: prep.partURL,
                            finalURL: prep.finalURL, metadataURL: prep.metadataURL
                        )
                    }
                    DispatchQueue.main.async { finish(verifiedData) }
                }
            }
        }
        fetchChunk(offset: 0)
    }
}


extension CloudTaskSnapshot.Item {
    var canShowInputThumbnail: Bool {
        guard !isDownloadOnly, let bytes = downloadSize, bytes > 0 else { return false }
        return ConversationArtifactDescriptor.isInlinePreviewableImage(
            fileName: resolvedFileName ?? "", mimeType: mimeType, sizeBytes: Int64(bytes)
        )
    }

    var isDownloadOnly: Bool { previewMode == "downloadOnly" }

    var resolvedFileName: String? {
        if let original = originalFileName?.trimmingCharacters(in: .whitespacesAndNewlines),
           Self.isValidFileName(original) {
            return original
        }
        // Older cloud artifacts may only carry the transport name. Limit inference to archives.
        let suffix = ".download.txt"
        if artifactId != nil, previewMode == nil || isDownloadOnly,
           let fileName, fileName.lowercased().hasSuffix(suffix) {
            let candidate = String(fileName.dropLast(suffix.count))
            if Self.isValidFileName(candidate), ConversationArtifactDescriptor.describe(fileName: candidate).iconStyle == .archive {
                return candidate
            }
        }
        return fileName
    }

    var artifactLinkNames: [String] {
        guard let name = resolvedFileName ?? artifactId, !name.isEmpty else { return [] }
        guard let fileName, !fileName.isEmpty, fileName.lowercased() != name.lowercased() else { return [name] }
        return [name, fileName]
    }

    private static func isValidFileName(_ name: String) -> Bool {
        !["", ".", ".."].contains(name) && name == (name as NSString).lastPathComponent
            && !name.contains("\\") && !name.contains("\0")
    }

    func previewItem(url: URL, namespace: String?) -> ConversationArtifactPreviewItem {
        var item = ConversationArtifactPreviewItem(
            url: url, name: resolvedFileName ?? artifactId ?? assetId ?? L10n.source("文件"),
            mimeType: mimeType, sizeBytes: sizeBytes.flatMap(Int64.init),
            videoHistoryKey: WrappedVideoFile.historyKey(["cloud", namespace, sha256])
        )
        item.isDownloadOnly = isDownloadOnly
        return item
    }

    var downloadSize: Int? {
        let name = resolvedFileName ?? artifactId ?? assetId ?? ""
        guard let version, UInt64(version) != nil, let bytes = sizeBytes.flatMap(Int.init),
              (0...52_428_800).contains(bytes), let sha256, sha256.count == 64,
              sha256.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              Self.isValidFileName(name) else { return nil }
        return bytes
    }
}
