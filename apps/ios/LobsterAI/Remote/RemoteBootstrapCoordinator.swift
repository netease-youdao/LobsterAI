import Combine
import Foundation
import UIKit
import os.log

enum RemoteBootstrapState {
    case idle
    case authenticating
    case checkingCapabilities
    case registeringDevice
    case ready(RemoteCapabilities, RemoteLocalDeviceIdentity)
    case protocolBlocked(RemoteProtocolBlockReason)
    case unavailable(String)
    case failed(String)
}

final class RemoteBootstrapCoordinator: ObservableObject {
    static let shared = RemoteBootstrapCoordinator()

    @Published private(set) var state: RemoteBootstrapState = .idle {
        didSet {
            let now = ProcessInfo.processInfo.systemUptime
            let stage: String
            switch state {
            case .idle: stage = "idle"
            case .authenticating: stage = "authenticating"
            case .checkingCapabilities: stage = "checking_capabilities"
            case .registeringDevice: stage = "registering_device"
            case .ready: stage = "ready"
            case .protocolBlocked: stage = "protocol_blocked"
            case .unavailable: stage = "unavailable"
            case .failed: stage = "failed"
            }
            RemoteSyncDiagnostics.record("bootstrap generation=\(generation) stage=\(stage) previous_stage_ms=\(RemoteSyncDiagnostics.elapsed(since: stageStartedAt)) total_ms=\(RemoteSyncDiagnostics.elapsed(since: bootstrapStartedAt))")
            stageStartedAt = now
        }
    }
    private var bootstrapStartedAt = ProcessInfo.processInfo.systemUptime
    private var stageStartedAt = ProcessInfo.processInfo.systemUptime

    private let api: RemoteAPIClient
    private let auth: RemoteAuthService
    private let credentials: RemoteCredentialStore
    private let projectionStore: RemoteProjectionCacheStoring
    private var generation = 0
    private var activeOwnerKey: String?
    private var blockedOwnerKeys = Set<String>()

    func requiresRegistration(for user: LoginUser) -> Bool {
        blockedOwnerKeys.contains(RemoteAuthService.ownerKey(for: user))
    }

    func registerAgain(for user: LoginUser) {
        let owner = RemoteAuthService.ownerKey(for: user)
        guard activeOwnerKey == owner, blockedOwnerKeys.contains(owner) else { return }
        do {
            try credentials.resetLocalDevice(for: owner)
            blockedOwnerKeys.remove(owner)
            synchronize(for: user, force: true)
        } catch { fail(error) }
    }

    init(
        api: RemoteAPIClient = .shared,
        auth: RemoteAuthService = .shared,
        credentials: RemoteCredentialStore = .shared,
        projectionStore: RemoteProjectionCacheStoring = RemoteStore.shared
    ) {
        self.api = api
        self.auth = auth
        self.credentials = credentials
        self.projectionStore = projectionStore
    }

    func synchronize(for user: LoginUser, force: Bool = false) {
        let ownerKey = RemoteAuthService.ownerKey(for: user)
        if activeOwnerKey == ownerKey {
            switch state {
            case .authenticating, .checkingCapabilities, .registeringDevice:
                return
            case .ready where !force:
                return
            case .protocolBlocked where !force:
                return
            case .idle, .ready, .protocolBlocked, .unavailable, .failed:
                break
            }
        }
        generation += 1
        let currentGeneration = generation
        activeOwnerKey = ownerKey
        if blockedOwnerKeys.contains(ownerKey) {
            state = .failed(L10n.text("remote.identity.review"))
            return
        }
        bootstrapStartedAt = ProcessInfo.processInfo.systemUptime
        stageStartedAt = bootstrapStartedAt
        RemoteSyncDiagnostics.record("bootstrap_start generation=\(currentGeneration) force=\(force)")
        state = .authenticating
        os_log("Remote bootstrap started", log: AppLog.remote, type: .info)

        auth.accessToken(for: user) { [weak self] result in
            guard let self = self, self.isCurrent(currentGeneration, ownerKey: ownerKey) else { return }
            switch result {
            case .success(let token):
                self.fetchCapabilities(token: token, user: user, ownerKey: ownerKey, generation: currentGeneration, mayRefresh: true)
            case .failure(let error):
                self.fail(error)
            }
        }
    }

    func stopAndClearAuthentication() {
        generation += 1
        activeOwnerKey = nil
        state = .idle
        auth.clearLocalSession()
        os_log("Remote bootstrap stopped after logout", log: AppLog.remote, type: .info)
    }

    func markProtocolBlocked(_ reason: RemoteProtocolBlockReason) {
        guard activeOwnerKey != nil else { return }
        state = .protocolBlocked(reason)
    }

    private func fetchCapabilities(
        token: String,
        user: LoginUser,
        ownerKey: String,
        generation: Int,
        mayRefresh: Bool,
        mayRetrySyncTarget: Bool = true
    ) {
        state = .checkingCapabilities
        var headers = RemoteReadReceipt.headers
        headers["X-Remote-Automation-History"] = "automation_history_v1"
        api.get(path: "/api/remote/v1/capabilities", accessToken: token, additionalHeaders: headers) { [weak self] (result: Result<RemoteCapabilities, RemoteAPIError>) in
            guard let self = self, self.isCurrent(generation, ownerKey: ownerKey) else { return }
            switch result {
            case .success(let capabilities):
                guard capabilities.negotiatedProjectionVersion != nil else {
                    self.state = .protocolBlocked(.capabilityMissing)
                    NotificationCenter.default.post(
                        name: .remoteProtocolBlocked,
                        object: RemoteProtocolBlockReason.capabilityMissing
                    )
                    os_log("Remote protocol blocked; reason=%{public}@",
                           log: AppLog.remote, type: .info,
                           RemoteProtocolBlockReason.capabilityMissing.rawValue)
                    return
                }
                do {
                    try RemoteSyncTargetPolicy.validate(capabilities: capabilities)
                } catch {
                    self.fail(error)
                    return
                }
                self.registerDevice(
                    token: token,
                    user: user,
                    capabilities: capabilities,
                    ownerKey: ownerKey,
                    generation: generation,
                    mayRetrySyncTarget: mayRetrySyncTarget
                )
            case .failure(let error) where mayRefresh && error.isUnauthorized:
                os_log("Remote access token rejected; refreshing", log: AppLog.remote, type: .info)
                self.auth.refreshAccessToken(for: user) { [weak self] refreshResult in
                    guard let self = self, self.isCurrent(generation, ownerKey: ownerKey) else { return }
                    switch refreshResult {
                    case .success(let refreshedToken):
                        self.fetchCapabilities(
                            token: refreshedToken,
                            user: user,
                            ownerKey: ownerKey,
                            generation: generation,
                            mayRefresh: false,
                            mayRetrySyncTarget: mayRetrySyncTarget
                        )
                    case .failure(let refreshError):
                        self.fail(refreshError)
                    }
                }
            case .failure(let error):
                self.fail(error)
            }
        }
    }

    private func registerDevice(
        token: String,
        user: LoginUser,
        capabilities: RemoteCapabilities,
        ownerKey: String,
        generation: Int,
        mayRetrySyncTarget: Bool
    ) {
        let localDevice: RemoteLocalDeviceIdentity
        do {
            localDevice = try credentials.localDevice(for: ownerKey)
        } catch {
            fail(error)
            return
        }

        state = .registeringDevice
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let request = RemoteDeviceRegistrationRequest(
            installationId: localDevice.installationId,
            deviceKey: localDevice.deviceKey,
            name: String(UIDevice.current.name.prefix(100)),
            appVersion: version
        )
        api.post(
            path: capabilities.capabilities.contains("device_connection_management_v2")
                && capabilities.deviceConnectionPolicy?.isAvailable == true
                ? "/api/remote/v2/devices/register"
                : "/api/remote/v1/devices/register",
            body: request,
            accessToken: token
        ) { [weak self] (result: Result<RemoteDeviceRegistration, RemoteAPIError>) in
            guard let self = self, self.isCurrent(generation, ownerKey: ownerKey) else { return }
            switch result {
            case .success(let registration):
                do {
                    try RemoteSyncTargetPolicy.validate(
                        capabilities: capabilities,
                        registration: registration
                    )
                } catch {
                    guard mayRetrySyncTarget else {
                        self.fail(error)
                        return
                    }
                    os_log(
                        "Remote synchronization target mismatch; rediscovering once",
                        log: AppLog.remote,
                        type: .error
                    )
                    self.fetchCapabilities(
                        token: token,
                        user: user,
                        ownerKey: ownerKey,
                        generation: generation,
                        mayRefresh: false,
                        mayRetrySyncTarget: false
                    )
                    return
                }
                var registeredDevice = localDevice
                registeredDevice.registration = registration
                do {
                    try self.credentials.save(localDevice: registeredDevice, ownerKey: ownerKey)
                    guard let projectionVersion = capabilities.negotiatedProjectionVersion else {
                        self.state = .protocolBlocked(.capabilityMissing)
                        return
                    }
                    let scope = RemoteOwnerScope(
                        userId: registration.userId,
                        scopeKey: registration.scopeKey,
                        mobileDeviceId: registration.deviceId,
                        syncTarget: registration.syncTarget
                    )
                    RemoteSyncDiagnostics.record("bootstrap_cache_prepare generation=\(generation)")
                    self.projectionStore.prepareProjection(
                        projectionVersion,
                        scope: scope
                    ) { [weak self] projectionResult in
                        guard let self = self,
                              self.isCurrent(generation, ownerKey: ownerKey) else { return }
                        switch projectionResult {
                        case .success:
                            self.state = .ready(capabilities, registeredDevice)
                            os_log(
                                "Remote mobile device registered; projection=%{public}d",
                                log: AppLog.remote,
                                type: .info,
                                projectionVersion.rawValue
                            )
                        case .failure(let error):
                            self.fail(error)
                        }
                    }
                } catch {
                    self.fail(error)
                }
            case .failure(let error) where error.requiresNewDeviceIdentity:
                self.fail(RemoteCredentialError.identityMismatch)
            case .failure(let error):
                self.fail(error)
            }
        }
    }

    private func isCurrent(_ expectedGeneration: Int, ownerKey: String) -> Bool {
        generation == expectedGeneration && activeOwnerKey == ownerKey
    }

    private func fail(_ error: Error) {
        if case RemoteCredentialError.identityMismatch = error, let owner = activeOwnerKey {
            blockedOwnerKeys.insert(owner)
        }
        state = .failed(
            (error as? LocalizedError)?.errorDescription
                ?? L10n.source("服务尚未就绪，请稍后重试。")
        )
        os_log("Remote bootstrap failed; type=%{public}@", log: AppLog.remote, type: .error, String(describing: type(of: error)))
    }
}
