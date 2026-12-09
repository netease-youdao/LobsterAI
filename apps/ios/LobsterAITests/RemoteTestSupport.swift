import Foundation
import os.log
import SwiftUI

// The lightweight test target includes LobsterIcon but not the full theme/UI.
extension Color {
    init(dynamicLight lightHex: UInt, dark darkHex: UInt) {
        self.init(UIColor { traits in
            let hex = traits.userInterfaceStyle == .dark ? darkHex : lightHex
            return UIColor(red: CGFloat((hex >> 16) & 0xFF) / 255,
                           green: CGFloat((hex >> 8) & 0xFF) / 255,
                           blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
        })
    }
}

enum AppLog {
    static let profile = OSLog(subsystem: "com.youdao.lobsterai.tests", category: "profile")
    static let renderer = OSLog(subsystem: "com.youdao.lobsterai.tests", category: "renderer")
    static let account = OSLog(subsystem: "com.youdao.lobsterai.tests", category: "account")
    static let network = OSLog(subsystem: "com.youdao.lobsterai.tests", category: "network")
    static let remote = OSLog(subsystem: "com.youdao.lobsterai.tests", category: "remote")
}

final class RemoteURLProtocolStub: URLProtocol {
    struct Stub {
        let statusCode: Int
        let data: Data
        var delay: TimeInterval = 0
        var headers: [String: String] = ["Content-Type": "application/json"]
    }

    typealias Handler = (URLRequest) throws -> Stub

    private static let lock = NSLock()
    private static var handler: Handler?
    private var stopped = false

    static func install(_ handler: @escaping Handler) {
        lock.lock()
        self.handler = handler
        lock.unlock()
    }

    static func reset() {
        lock.lock()
        handler = nil
        lock.unlock()
    }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RemoteURLProtocolStub.self]
        return URLSession(configuration: configuration)
    }

    static func bodyData(for request: URLRequest) throws -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { throw URLError(.cannotDecodeContentData) }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1_024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 { throw stream.streamError ?? URLError(.cannotDecodeContentData) }
            if count == 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }

    override class func canInit(with request: URLRequest) -> Bool { true }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        let handler = Self.handler
        Self.lock.unlock()

        guard let handler = handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.resourceUnavailable))
            return
        }

        do {
            let stub = try handler(request)
            let deliver = { [weak self] in
                guard let self = self, !self.stopped, let url = self.request.url else { return }
                let response = HTTPURLResponse(
                    url: url,
                    statusCode: stub.statusCode,
                    httpVersion: "HTTP/1.1",
                    headerFields: stub.headers
                )!
                self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
                self.client?.urlProtocol(self, didLoad: stub.data)
                self.client?.urlProtocolDidFinishLoading(self)
            }
            if stub.delay > 0 {
                DispatchQueue.global().asyncAfter(deadline: .now() + stub.delay, execute: deliver)
            } else {
                deliver()
            }
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {
        stopped = true
    }
}

final class RemoteAuthStub: RemoteAuthenticating {
    var accessTokens: [Result<String, Error>] = [.success("access-token")]
    var refreshedTokens: [Result<String, Error>] = [.success("refreshed-token")]
    private(set) var accessTokenCallCount = 0
    private(set) var refreshCallCount = 0

    func accessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        let index = min(accessTokenCallCount, accessTokens.count - 1)
        accessTokenCallCount += 1
        completion(accessTokens[index])
    }

    func refreshAccessToken(for user: LoginUser, completion: @escaping (Result<String, Error>) -> Void) {
        let index = min(refreshCallCount, refreshedTokens.count - 1)
        refreshCallCount += 1
        completion(refreshedTokens[index])
    }
}

final class RemoteNetworkObserverStub: RemoteNetworkObserving {
    var updateHandler: ((Bool) -> Void)?
    private(set) var didStart = false
    private(set) var didCancel = false

    func start() { didStart = true }
    func cancel() { didCancel = true }
    func send(_ available: Bool) { updateHandler?(available) }
}

final class RemoteRestrictedCacheStub: RemoteRestrictedCacheClearing {
    var onClear: ((RemoteOwnerScope) -> Void)?

    func clearRemoteData(scope: RemoteOwnerScope) {
        onClear?(scope)
    }
}

final class RemoteDeviceSnapshotStoreStub: RemoteDeviceSnapshotStoring {
    var onReplace: ((RemoteDesktopList, RemoteOwnerScope) -> Void)?

    func replaceDeviceSnapshot(_ list: RemoteDesktopList, scope: RemoteOwnerScope) {
        onReplace?(list, scope)
    }
}

final class RemoteWebSocketConnectionStub: RemoteWebSocketConnection {
    var onResume: (() -> Void)?
    var onSend: ((URLSessionWebSocketTask.Message) -> Void)?
    var closeCode: URLSessionWebSocketTask.CloseCode = .invalid
    var closeReason: Data?
    private(set) var didResume = false
    private(set) var cancellationCodes: [URLSessionWebSocketTask.CloseCode] = []
    private(set) var sentMessages: [URLSessionWebSocketTask.Message] = []
    private var receiveCompletion: ((Result<URLSessionWebSocketTask.Message, Error>) -> Void)?
    private var pendingResults: [Result<URLSessionWebSocketTask.Message, Error>] = []
    private let lock = NSLock()

    func resume() {
        didResume = true
        onResume?()
    }

    func receive(completion: @escaping (Result<URLSessionWebSocketTask.Message, Error>) -> Void) {
        lock.lock()
        if !pendingResults.isEmpty {
            let result = pendingResults.removeFirst()
            lock.unlock()
            completion(result)
            return
        }
        receiveCompletion = completion
        lock.unlock()
    }

    func send(_ message: URLSessionWebSocketTask.Message, completion: @escaping (Error?) -> Void) {
        lock.lock()
        sentMessages.append(message)
        lock.unlock()
        onSend?(message)
        completion(nil)
    }

    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode) {
        lock.lock()
        cancellationCodes.append(closeCode)
        receiveCompletion = nil
        lock.unlock()
    }

    func deliver(_ json: String) {
        deliver(.success(.string(json)))
    }

    func fail(closeCode: Int = 1006, closeReason: String? = nil) {
        self.closeCode = URLSessionWebSocketTask.CloseCode(rawValue: closeCode) ?? .abnormalClosure
        self.closeReason = closeReason.map { Data($0.utf8) }
        deliver(.failure(URLError(.networkConnectionLost)))
    }

    func decodedSentObjects() -> [[String: Any]] {
        lock.lock()
        let messages = sentMessages
        lock.unlock()
        return messages.compactMap { message in
            let data: Data
            switch message {
            case .data(let value): data = value
            case .string(let value): data = Data(value.utf8)
            @unknown default: return nil
            }
            return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        }
    }

    private func deliver(_ result: Result<URLSessionWebSocketTask.Message, Error>) {
        lock.lock()
        let completion = receiveCompletion
        if completion == nil {
            pendingResults.append(result)
        } else {
            receiveCompletion = nil
        }
        lock.unlock()
        completion?(result)
    }
}

enum RemoteTestFixture {
    static let user = LoginUser(userID: "user", ydUserID: "owner", phone: nil, nickname: nil, avatarURL: nil)
    static let syncTarget = RemoteSyncTarget(
        version: 1,
        dataSpaceId: "test-space",
        dataGeneration: "1"
    )

    static let localDevice = RemoteLocalDeviceIdentity(
        installationId: "mobile-installation",
        deviceKey: "mobile-key",
        registration: RemoteDeviceRegistration(
            deviceId: "mobile-device",
            userId: "owner",
            scopeKey: "personal",
            metadataVersion: "1",
            registeredAt: "2026-09-11T00:00:00Z",
            syncTarget: syncTarget
        )
    )

    static func capabilities(
        maxRegisteredDesktops: Int = 10,
        projectionVersions: [Int]? = [4],
        capabilityNames: [String] = ["same_account_access", "reply_content_v1"],
        syncTarget: RemoteSyncTarget? = RemoteTestFixture.syncTarget,
        advertisesSyncTarget: Bool = true,
        sessionDeletion: RemoteSessionDeletionAvailability? = nil
    ) -> RemoteCapabilities {
        var advertisedCapabilities = capabilityNames.filter { $0 != "sync_target_v1" }
        if advertisesSyncTarget { advertisedCapabilities.append("sync_target_v1") }
        return RemoteCapabilities(
            enabled: true,
            protocolVersions: [1],
            projectionVersions: projectionVersions,
            sessionSyncPolicy: nil,
            capabilities: advertisedCapabilities,
            features: RemoteFeatures(
                sessionRead: true,
                sessionControl: true,
                remoteApproval: true,
                textInput: true,
                fileUpload: false,
                artifactDownload: false,
                modelSelection: false,
                artifactPublish: false,
                cloudExecution: false
            ),
            limits: RemoteLimits(
                desktopLimitScope: "owner",
                maxRegisteredDesktops: maxRegisteredDesktops,
                maxOnlineDesktops: 5,
                reconnectSlotRetentionSeconds: 30,
                maxSessionSubscriptions: 10,
                maxTextBytes: 1_000,
                maxWsFrameBytes: 65_536,
                maxRemoteMessageBytes: 1_000_000,
                maxHttpResponseBytes: 1_048_576,
                maxPageSize: 100,
                heartbeatIntervalSeconds: 15,
                heartbeatTimeoutSeconds: 45,
                reconcileIntervalSeconds: 30,
                eventRetentionDays: 7,
                maxAgentCatalogItems: 200,
                maxAgentCatalogBytes: 262_144,
                replyContentChunkBytes: 32_768,
                maxReplyContentBytes: 16_777_216
            ),
            serverTime: "2026-09-11T00:00:00Z",
            deviceConnectionPolicy: nil,
            mobileConnectionPolicy: nil,
            sessionDeletion: sessionDeletion,
            syncTarget: syncTarget
        )
    }

    static func deviceJSON(id: String, grantJSON: String = "null") -> String {
        """
        {
          "deviceId":"\(id)","name":"Desktop","hostName":"host.local",
          "instanceLabel":"默认配置","platform":"macos","appVersion":"1.0",
          "metadataVersion":"9007199254740993","protocolVersion":1,
          "connectionStatus":"online","connectionBlockReason":null,
          "lastSeenAt":"2026-09-11T00:00:00Z","remoteEnabled":true,
          "syncStatus":"synced","capabilities":[],"grant":\(grantJSON)
        }
        """
    }

    static func listJSON(items: [String], nextCursor: String? = nil) -> Data {
        let cursorJSON = nextCursor.map { "\"\($0)\"" } ?? "null"
        return Data(
            """
            {"code":0,"message":"ok","data":{"items":[\(items.joined(separator: ","))],"nextCursor":\(cursorJSON),"quota":{"registeredDesktops":\(items.count),"maxRegisteredDesktops":10,"onlineSlotsUsed":1,"maxOnlineDesktops":5},"serverTime":"2026-09-11T00:00:00Z"}}
            """.utf8
        )
    }

    static func list(items: [String]) -> RemoteDesktopList {
        let envelope = try! JSONDecoder().decode(
            RemoteAPIEnvelope<RemoteDesktopList>.self,
            from: listJSON(items: items.map { deviceJSON(id: $0) })
        )
        return envelope.data!
    }
}
