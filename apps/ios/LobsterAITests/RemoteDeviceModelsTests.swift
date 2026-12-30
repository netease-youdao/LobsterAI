import XCTest

final class RemoteDeviceModelsTests: XCTestCase {
    func testHomeExecutionTargetRejectsLateSendAfterLocationOrAccountChange() {
        let identity = UUID()
        let cloud = HomeExecutionTarget(identity: identity, isCloud: true, deviceID: "a")
        let computer = HomeExecutionTarget(identity: identity, isCloud: false, deviceID: "a")
        let other = HomeExecutionTarget(identity: identity, isCloud: false, deviceID: "b")
        let unselected = HomeExecutionTarget(identity: identity, isCloud: false, deviceID: nil)
        let nextAccount = HomeExecutionTarget(identity: UUID(), isCloud: false, deviceID: "a")
        XCTAssertFalse(cloud.accepts(computer, desktop: .ready))
        XCTAssertFalse(computer.accepts(cloud, desktop: .ready))
        XCTAssertFalse(computer.accepts(other, desktop: .ready))
        XCTAssertFalse(computer.accepts(nextAccount, desktop: .ready))
        XCTAssertFalse(unselected.accepts(unselected, desktop: .ready))
        for status in [RemoteDesktopHomeAvailability.networkOffline, .syncOnly, .deviceOffline(lastSeenAt: nil),
                       .blocked("ACCESS_DENIED"), .unsupportedControl, .remoteDisabled, .loading] {
            XCTAssertFalse(computer.accepts(computer, desktop: status))
            XCTAssertTrue(cloud.accepts(cloud, desktop: status))
        }
        XCTAssertTrue(computer.accepts(computer, desktop: .ready))
        XCTAssertEqual(cloud, HomeExecutionTarget(identity: identity, isCloud: true, deviceID: "b"))
    }

    func testSyncTargetValidationPreservesDecimalGeneration() {
        XCTAssertTrue(RemoteSyncTarget(
            version: 1,
            dataSpaceId: "449157c2-49d8-4ea7-b8f4-c4c6e4ecbe56",
            dataGeneration: "9007199254740993"
        ).isValid)
        XCTAssertFalse(RemoteSyncTarget(
            version: 1, dataSpaceId: "space", dataGeneration: "01"
        ).isValid)
        XCTAssertFalse(RemoteSyncTarget(
            version: 2, dataSpaceId: "space", dataGeneration: "1"
        ).isValid)
        XCTAssertFalse(RemoteSyncTarget(
            version: 1, dataSpaceId: "invalid space", dataGeneration: "1"
        ).isValid)
        XCTAssertFalse(RemoteSyncTarget(
            version: 1, dataSpaceId: "同步空间", dataGeneration: "1"
        ).isValid)
        XCTAssertFalse(RemoteSyncTarget(
            version: 1, dataSpaceId: "space", dataGeneration: "１"
        ).isValid)
    }

    func testBootstrapRequiresCapabilitiesAndRegistrationToConfirmSameSyncTarget() {
        let target = RemoteSyncTarget(version: 1, dataSpaceId: "space", dataGeneration: "1")
        let capabilities = RemoteTestFixture.capabilities(
            capabilityNames: ["reply_content_v1", "sync_target_v1"],
            syncTarget: target
        )
        let registration = RemoteDeviceRegistration(
            deviceId: "mobile", userId: "owner", scopeKey: "personal",
            metadataVersion: "1", registeredAt: "2026-09-24T00:00:00Z",
            syncTarget: target
        )
        XCTAssertNoThrow(try RemoteSyncTargetPolicy.validate(
            capabilities: capabilities, registration: registration
        ))

        let changed = RemoteDeviceRegistration(
            deviceId: "mobile", userId: "owner", scopeKey: "personal",
            metadataVersion: "1", registeredAt: "2026-09-24T00:00:00Z",
            syncTarget: .init(version: 1, dataSpaceId: "space", dataGeneration: "2")
        )
        XCTAssertThrowsError(try RemoteSyncTargetPolicy.validate(
            capabilities: capabilities, registration: changed
        ))

        XCTAssertNoThrow(try RemoteSyncTargetPolicy.validate(
            capabilities: RemoteTestFixture.capabilities(),
            registration: RemoteTestFixture.localDevice.registration!
        ))

        XCTAssertThrowsError(try RemoteSyncTargetPolicy.validate(
            capabilities: RemoteTestFixture.capabilities(
                syncTarget: nil,
                advertisesSyncTarget: false
            ),
            registration: RemoteDeviceRegistration(
                deviceId: "mobile", userId: "owner", scopeKey: "personal",
                metadataVersion: "1", registeredAt: "2026-09-24T00:00:00Z",
                syncTarget: nil
            )
        ))
        XCTAssertThrowsError(try RemoteSyncTargetPolicy.validate(
            capabilities: RemoteTestFixture.capabilities(
                syncTarget: nil,
                advertisesSyncTarget: false
            )
        ))
    }

    func testSelectedDevicePreferenceIsScopedByOwner() {
        let suiteName = "RemoteDevicePreferenceStoreTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defaults.removePersistentDomain(forName: suiteName)
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let store = RemoteDevicePreferenceStore(defaults: defaults)

        store.saveSelectedDeviceId("device-a", ownerKey: "owner-a")
        store.saveSelectedDeviceId("device-b", ownerKey: "owner-b")

        XCTAssertEqual(store.selectedDeviceId(ownerKey: "owner-a"), "device-a")
        XCTAssertEqual(store.selectedDeviceId(ownerKey: "owner-b"), "device-b")

        store.saveSelectedDeviceId(nil, ownerKey: "owner-a")

        XCTAssertNil(store.selectedDeviceId(ownerKey: "owner-a"))
        XCTAssertEqual(store.selectedDeviceId(ownerKey: "owner-b"), "device-b")
    }

    func testDeviceSelectionDefaultsToFirstReadableAndPreservesValidChoice() {
        let unreadable = Self.device(id: "unreadable", readable: false)
        let first = Self.device(id: "first", readable: true)
        let second = Self.device(id: "second", readable: true)
        let devices = [unreadable, first, second]

        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: nil, devices: devices), "first")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: "second", devices: devices), "second")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: "unreadable", devices: devices), "first")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: "removed", devices: devices), "first")
        XCTAssertNil(RemoteDeviceSelection.resolvedDeviceId(current: nil, devices: [unreadable]))
    }

    func testDeviceSelectionKeepsOfflineComputerInsteadOfTreatingItAsUnconnected() {
        let offline = Self.device(id: "offline", readable: true, connectionStatus: "offline")
        let online = Self.device(id: "online", readable: true)
        XCTAssertFalse(offline.isReadyForControl)
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(
            current: nil, devices: [offline]
        ), "offline")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(
            current: "offline", devices: [online, offline]
        ), "offline")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(
            current: "removed", devices: [offline]
        ), "offline")
    }

    func testDeviceSelectionDoesNotRestoreOfflineComputerWithoutAccess() {
        let offline = Self.device(id: "offline", readable: false, connectionStatus: "offline")
        XCTAssertNil(RemoteDeviceSelection.resolvedDeviceId(
            current: "offline", devices: [offline]
        ))
    }

    func testHomeExecutionRequiresOnlineControlAndEnabledRemoteAccess() {
        XCTAssertTrue(Self.device(id: "ready", readable: true, control: true, capabilities: ["session.create"]).isAvailableForHomeTask)
        XCTAssertFalse(Self.device(id: "legacy", readable: true, control: true, capabilities: ["session.continue"]).isAvailableForHomeTask)
        XCTAssertFalse(Self.device(id: "viewer", readable: true).isAvailableForHomeTask)
        XCTAssertFalse(Self.device(id: "disabled", readable: true, remoteEnabled: false, control: true, capabilities: ["session.create"]).isAvailableForHomeTask)
        XCTAssertFalse(Self.device(id: "offline", readable: true, connectionStatus: "offline", control: true, capabilities: ["session.create"]).isAvailableForHomeTask)
        XCTAssertFalse(Self.device(id: "blocked", readable: true, blockReason: "REMOTE_DISABLED", control: true, capabilities: ["session.create"]).isAvailableForHomeTask)
    }

    func testDeviceSelectionPrefersOnlineExecutableOnlyWhenNoCurrentSelection() {
        let offline = Self.device(id: "offline", readable: true, connectionStatus: "offline", control: true, capabilities: ["session.create"])
        let syncOnly = Self.device(id: "sync-only", readable: true, capabilities: ["session.read"])
        let ready = Self.device(id: "ready", readable: true, control: true, capabilities: ["session.create"])

        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: nil, devices: [offline, syncOnly, ready]), "ready")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: nil, devices: [offline, syncOnly]), "sync-only")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: nil, devices: [offline]), "offline")
        // Explicit user selection of an offline or sync-only device must never be overridden.
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: "offline", devices: [ready, syncOnly, offline]), "offline")
        XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: "sync-only", devices: [ready, syncOnly, offline]), "sync-only")
    }

    func testDeviceSwitcherSortingRanksReadyOnlineBeforeSyncOnlyOfflineAndUnreadable() {
        let unreadable = Self.device(id: "unreadable", readable: false)
        let offlineA = Self.device(id: "offline-a", readable: true, connectionStatus: "offline", control: true, capabilities: ["session.create"])
        let syncOnly = Self.device(id: "sync-only", readable: true, capabilities: ["session.read"])
        let readyB = Self.device(id: "ready-b", readable: true, control: true, capabilities: ["session.create"])
        let offlineB = Self.device(id: "offline-b", readable: true, connectionStatus: "offline")
        let readyA = Self.device(id: "ready-a", readable: true, control: true, capabilities: ["session.create"])

        let ordered = RemoteDeviceSelection.sortedForSwitcher([unreadable, offlineA, syncOnly, readyB, offlineB, readyA])
        XCTAssertEqual(ordered.map(\.deviceId), ["ready-b", "ready-a", "sync-only", "offline-a", "offline-b", "unreadable"])
    }

    func testDeviceListShowsOnlineBeforeOfflineAndPreservesOrderWithinGroups() {
        let items: [RemoteDeviceListItem] = [
            .init(device: Self.device(id: "locked", readable: false, connectionStatus: "offline"), state: .offline),
            .init(device: Self.device(id: "offline", readable: true, connectionStatus: "offline"), state: .offline),
            .init(device: Self.device(id: "waiting", readable: false), state: .waitingForApproval),
            .init(device: Self.device(id: "ready-b", readable: true, control: true, capabilities: ["session.create"]), state: .syncing),
            .init(device: Self.device(id: "viewer", readable: true, capabilities: ["session.read"]), state: .available),
            .init(device: Self.device(id: "new", readable: false), state: .needsAccess),
            .init(device: Self.device(id: "ready-a", readable: true, control: true, capabilities: ["session.create"]), state: .available)
        ]

        XCTAssertEqual(RemoteDeviceListItem.ordered(items).map(\.id),
                       ["ready-b", "ready-a", "viewer", "waiting", "new", "offline", "locked"])
    }

    func testDeviceListPinsOnlyTheCurrentReadableComputer() {
        let mac = Self.device(id: "mac", readable: true, control: true, capabilities: ["session.create"])
        let pc = Self.device(id: "pc", readable: true, control: true, capabilities: ["session.create"])
        let offline = Self.device(id: "offline", readable: true, connectionStatus: "offline")
        let locked = Self.device(id: "locked", readable: false)

        func orderedIDs(_ activeID: String?) -> [String] {
            RemoteDeviceListItem.ordered([
                .init(device: offline, state: .offline, activeDeviceID: activeID),
                .init(device: mac, state: .available, activeDeviceID: activeID),
                .init(device: locked, state: .needsAccess, activeDeviceID: activeID),
                .init(device: pc, state: .available, activeDeviceID: activeID)
            ]).map(\.id)
        }

        XCTAssertEqual(orderedIDs("pc"), ["pc", "mac", "locked", "offline"])
        XCTAssertEqual(orderedIDs("mac"), ["mac", "pc", "locked", "offline"])
        XCTAssertEqual(orderedIDs("offline"), ["offline", "mac", "pc", "locked"])
        XCTAssertEqual(orderedIDs("locked"), orderedIDs(nil))
    }

    func testDeviceListUsesDisplayedPresenceUntilOfflineIsConfirmed() {
        let pending = Self.device(id: "pending", readable: true, connectionStatus: "offline")
        let newDevice = RemoteDeviceListItem(device: Self.device(id: "new", readable: false), state: .needsAccess)
        let held = RemoteDeviceListItem(device: pending, state: .available)
        let confirmed = RemoteDeviceListItem(device: pending, state: .offline)

        XCTAssertEqual(RemoteDeviceListItem.ordered([newDevice, held]).map(\.id), ["pending", "new"])
        XCTAssertEqual(RemoteDeviceListItem.ordered([confirmed, newDevice]).map(\.id), ["new", "pending"])
    }

    func testHomeDesktopAvailabilityResolvesPriorityAndReadinessStates() {
        let ready = Self.device(id: "ready", readable: true, control: true, capabilities: ["session.create"])
        let offline = Self.device(id: "offline", readable: true, connectionStatus: "offline", control: true, capabilities: ["session.create"])
        let syncOnly = Self.device(id: "sync", readable: true, capabilities: ["session.read"])
        let disabled = Self.device(id: "disabled", readable: true, remoteEnabled: false, control: true, capabilities: ["session.create"])
        let limitBlocked = Self.device(id: "limit", readable: true, blockReason: "ONLINE_DESKTOP_LIMIT", control: true, capabilities: ["session.create"])
        let unknown = Self.device(id: "unknown", readable: true, connectionStatus: "unknown", control: true, capabilities: ["session.create"])
        let legacy = Self.device(id: "legacy", readable: true, control: true, capabilities: ["session.continue"])
        let unreadable = Self.device(id: "unreadable", readable: false)

        // Phone offline takes highest precedence (even during loading or with offline device).
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: offline, isNetworkAvailable: false, isLoadingDevices: true, serverCanCreateSession: true),
            .networkOffline
        )
        // Initial loading suppresses premature offline banners.
        let loading = RemoteDesktopHomeAvailability.resolve(device: offline, isNetworkAvailable: true, isLoadingDevices: true, serverCanCreateSession: true)
        XCTAssertEqual(loading, .loading)
        XCTAssertFalse(loading.showsStatusBanner)
        XCTAssertFalse(loading.canSendTask)

        // No device vs failed device fetch.
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: nil, isNetworkAvailable: true, isLoadingDevices: false, isDeviceListFailed: false, serverCanCreateSession: true),
            .noDevice
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: nil, isNetworkAvailable: true, isLoadingDevices: false, isDeviceListFailed: true, serverCanCreateSession: true),
            .statusUnknown
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: unreadable, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .noDevice
        )

        // Non-executable readable device states all keep the device selected while showing a banner.
        let offlineState = RemoteDesktopHomeAvailability.resolve(device: offline, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true)
        XCTAssertEqual(offlineState, .deviceOffline(lastSeenAt: nil))
        XCTAssertTrue(offlineState.showsStatusBanner)
        XCTAssertFalse(offlineState.canSendTask)

        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: syncOnly, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .syncOnly
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: disabled, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .remoteDisabled
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: limitBlocked, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .blocked(L10n.source("远控在线数量已达上限"))
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: unknown, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .statusUnknown
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: legacy, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true),
            .unsupportedControl
        )
        XCTAssertEqual(
            RemoteDesktopHomeAvailability.resolve(device: ready, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: false),
            .unsupportedControl
        )

        // Ready state enables sending and hides the status banner.
        let readyState = RemoteDesktopHomeAvailability.resolve(device: ready, isNetworkAvailable: true, isLoadingDevices: false, serverCanCreateSession: true)
        XCTAssertEqual(readyState, .ready)
        XCTAssertTrue(readyState.canSendTask)
        XCTAssertFalse(readyState.showsStatusBanner)
    }

    func testPresenceSuppressesTransientOfflineAndRecoversImmediately() {
        var display = RemoteDesktopPresenceDisplay()
        let online = Self.device(id: "a", readable: true)
        let offline = Self.device(id: "a", readable: true, connectionStatus: "offline")
        display.update([online], now: 0)
        display.update([offline], now: 1)
        XCTAssertEqual(display.status(for: offline), "online")
        XCTAssertEqual(offline.connectionStatus, "offline") // Raw command state is untouched.
        XCTAssertTrue(display.needsConfirmation)
        display.update([online], now: 2)
        XCTAssertEqual(display.status(for: online), "online")
        XCTAssertFalse(display.needsConfirmation)
        display.update([offline], now: 3)
        XCTAssertTrue(display.needsConfirmation)
    }

    func testHomeAndSessionWaitForConfirmationWithoutGrantingControl() {
        let online = Self.device(id: "a", readable: true)
        let offline = Self.device(id: "a", readable: true, connectionStatus: "offline")
        var display = RemoteDesktopPresenceDisplay()
        func home() -> RemoteDesktopHomeAvailability {
            .resolve(device: offline, isNetworkAvailable: true, isLoadingDevices: false,
                     serverCanCreateSession: true, presence: display)
        }

        display.update([online], now: 0)
        display.update([offline], now: 1)
        XCTAssertEqual(home(), .loading)
        XCTAssertFalse(home().canSendTask)
        XCTAssertEqual(display.sessionStatus(for: offline), "unknown")
        XCTAssertFalse(offline.isReadyForControl)
        display.update([online], now: 2)
        XCTAssertEqual(display.sessionStatus(for: online), "online")
        display.update([offline], now: 3)
        display.update([offline], now: 7)
        XCTAssertEqual(home(), .deviceOffline(lastSeenAt: offline.lastSeenAt))
        XCTAssertEqual(display.sessionStatus(for: offline), "offline")
        display.update([online], now: 8)
        display.update([offline], now: 9)
        display.expire(now: 21)
        XCTAssertEqual(home(), .statusUnknown)
        XCTAssertFalse(home().canSendTask)
        XCTAssertEqual(display.sessionStatus(for: offline), "unknown")
    }

    func testPresenceConfirmsPersistentOfflineWithoutExtendingDeadline() {
        var display = RemoteDesktopPresenceDisplay()
        let online = Self.device(id: "a", readable: true)
        let offline = Self.device(id: "a", readable: true, connectionStatus: "offline")
        display.update([online], now: 0)
        display.update([offline], now: 1)
        display.update([offline], now: 4.9)
        XCTAssertEqual(display.status(for: offline), "online")
        display.update([offline], now: 5)
        XCTAssertEqual(display.status(for: offline), "offline")
        XCTAssertFalse(display.needsConfirmation)
        display.update([online], now: 6)
        XCTAssertEqual(display.status(for: online), "online")
    }

    func testPresenceInitialOfflineAndRevokedAccessAreNotBuffered() {
        var display = RemoteDesktopPresenceDisplay()
        let offline = Self.device(id: "a", readable: true, connectionStatus: "offline")
        display.update([offline], now: 0)
        XCTAssertEqual(display.status(for: offline), "offline")
        display.update([Self.device(id: "a", readable: true)], now: 1)
        let revoked = Self.device(id: "a", readable: false, connectionStatus: "offline")
        display.update([revoked], now: 2)
        XCTAssertEqual(display.status(for: revoked), "offline")
        XCTAssertFalse(display.needsConfirmation)
    }

    func testPresenceDoesNotBufferExplicitRemoteDisableOrBlock() {
        let online = Self.device(id: "a", readable: true)
        for device in [
            Self.device(id: "a", readable: true, connectionStatus: "offline", remoteEnabled: false),
            Self.device(id: "a", readable: true, connectionStatus: "offline", blockReason: "DEVICE_RETIRED")
        ] {
            var display = RemoteDesktopPresenceDisplay()
            display.update([online], now: 0)
            display.update([device], now: 1)
            XCTAssertEqual(display.status(for: device), "offline")
            XCTAssertFalse(display.needsConfirmation)
        }
    }

    func testPresenceFailureAndTimeoutDoNotInventOfflineOrKeepOnlineForever() {
        let online = Self.device(id: "a", readable: true)
        let offline = Self.device(id: "a", readable: true, connectionStatus: "offline")
        for failure in [true, false] {
            var display = RemoteDesktopPresenceDisplay()
            display.update([online], now: 0)
            display.update([offline], now: 1)
            if failure {
                display.confirmationFailed()
            } else {
                display.expire(now: 12.9)
                XCTAssertEqual(display.status(for: offline), "online")
                display.expire(now: 13)
            }
            XCTAssertEqual(display.status(for: offline), "unknown")
            XCTAssertFalse(display.needsConfirmation)
            display.update([online], now: 14)
            XCTAssertEqual(display.status(for: online), "online")
        }
    }

    func testPresenceRemovesMissingDevicesAndKeepsDevicesIndependent() {
        var display = RemoteDesktopPresenceDisplay()
        let a = Self.device(id: "a", readable: true)
        let b = Self.device(id: "b", readable: true)
        let offlineA = Self.device(id: "a", readable: true, connectionStatus: "offline")
        display.update([a, b], now: 0)
        display.update([offlineA, b], now: 1)
        XCTAssertEqual(display.status(for: b), "online")
        display.update([b], now: 2)
        XCTAssertFalse(display.needsConfirmation)
        display.update([offlineA, b], now: 3)
        XCTAssertEqual(display.status(for: offlineA), "offline")
        display = RemoteDesktopPresenceDisplay()
        XCTAssertEqual(display.status(for: offlineA), "offline")
    }

    func testSyncOnlyDetectionDistinguishesCloudSyncFromRemoteControl() {
        let syncOnly = Self.device(
            id: "sync-only", readable: true,
            capabilities: ["session.read", "same_account_access", "session_agent_v1", "reply_content_v1"]
        )
        XCTAssertTrue(syncOnly.isSyncOnly)
        XCTAssertFalse(syncOnly.supportsRemoteControlCommands)

        let fullControl = Self.device(
            id: "full", readable: true,
            capabilities: ["session.read", "session.create", "session.continue", "run.cancel", "input_schema_v2", "model_selection_v1"]
        )
        XCTAssertFalse(fullControl.isSyncOnly)
        XCTAssertTrue(fullControl.supportsRemoteControlCommands)

        let continueOnly = Self.device(
            id: "continue-only", readable: true,
            capabilities: ["session.read", "session.continue"]
        )
        XCTAssertFalse(continueOnly.isSyncOnly)
        XCTAssertTrue(continueOnly.supportsRemoteControlCommands)

        let disabled = Self.device(
            id: "disabled", readable: true, remoteEnabled: false,
            capabilities: ["session.read"]
        )
        XCTAssertFalse(disabled.isSyncOnly)

        let emptyCaps = Self.device(id: "empty", readable: true, capabilities: [])
        XCTAssertFalse(emptyCaps.isSyncOnly)
    }

    func testSyncDisplaySuppressesTransientStaleAndRecoversImmediately() {
        var display = RemoteDesktopSyncDisplay()
        let synced = Self.device(id: "a", readable: true, syncStatus: "synced")
        let stale = Self.device(id: "a", readable: true, syncStatus: "stale")
        display.update([synced], now: 0)
        display.update([stale], now: 1)
        XCTAssertEqual(display.status(for: stale), "synced")
        XCTAssertEqual(stale.syncStatus, "stale")
        XCTAssertTrue(display.needsConfirmation)

        display.update([synced], now: 2)
        XCTAssertEqual(display.status(for: synced), "synced")
        XCTAssertFalse(display.needsConfirmation)
    }

    func testSyncDisplayConfirmsPersistentStaleWithoutExtendingDeadline() {
        var display = RemoteDesktopSyncDisplay()
        let synced = Self.device(id: "a", readable: true, syncStatus: "synced")
        let stale = Self.device(id: "a", readable: true, syncStatus: "stale")
        display.update([synced], now: 0)
        display.update([stale], now: 1)
        display.update([stale], now: 4.9)
        XCTAssertEqual(display.status(for: stale), "synced")
        XCTAssertTrue(display.needsConfirmation)

        display.update([stale], now: 5)
        XCTAssertEqual(display.status(for: stale), "stale")
        XCTAssertFalse(display.needsConfirmation)

        display.update([synced], now: 6)
        XCTAssertEqual(display.status(for: synced), "synced")
    }

    func testSyncDisplayDoesNotBufferInitialStaleOrSyncError() {
        var initial = RemoteDesktopSyncDisplay()
        let stale = Self.device(id: "a", readable: true, syncStatus: "stale")
        initial.update([stale], now: 0)
        XCTAssertEqual(initial.status(for: stale), "stale")
        XCTAssertFalse(initial.needsConfirmation)

        var errorDisplay = RemoteDesktopSyncDisplay()
        let synced = Self.device(id: "a", readable: true, syncStatus: "synced")
        let syncError = Self.device(id: "a", readable: true, syncStatus: "error")
        errorDisplay.update([synced], now: 0)
        errorDisplay.update([syncError], now: 1)
        XCTAssertEqual(errorDisplay.status(for: syncError), "error")
        XCTAssertFalse(errorDisplay.needsConfirmation)
    }

    func testSyncDisplayFailureAndTimeoutRevealPersistentStale() {
        let synced = Self.device(id: "a", readable: true, syncStatus: "synced")
        let stale = Self.device(id: "a", readable: true, syncStatus: "stale")
        for failure in [true, false] {
            var display = RemoteDesktopSyncDisplay()
            display.update([synced], now: 0)
            display.update([stale], now: 1)
            if failure {
                display.confirmationFailed()
            } else {
                display.expire(now: 12.9)
                XCTAssertEqual(display.status(for: stale), "synced")
                display.expire(now: 13)
            }
            XCTAssertEqual(display.status(for: stale), "stale")
            XCTAssertFalse(display.needsConfirmation)
        }
    }

    func testSyncDisplayDoesNotBufferOfflineDisabledOrRevokedDevices() {
        let synced = Self.device(id: "a", readable: true, syncStatus: "synced")
        for device in [
            Self.device(id: "a", readable: true, connectionStatus: "offline", syncStatus: "stale"),
            Self.device(id: "a", readable: true, remoteEnabled: false, syncStatus: "stale"),
            Self.device(id: "a", readable: false, syncStatus: "stale"),
            Self.device(id: "a", readable: true, blockReason: "ONLINE_DESKTOP_LIMIT", syncStatus: "stale")
        ] {
            var display = RemoteDesktopSyncDisplay()
            display.update([synced], now: 0)
            display.update([device], now: 1)
            XCTAssertEqual(display.status(for: device), "stale")
            XCTAssertFalse(display.needsConfirmation)
        }
    }

    func testDeviceHistoryCountsNeverGrantAccessOrBlockAnOtherwiseReadyTask() throws {
        let summary = RemoteHistorySummary(syncing: 3, partial: 1, blocked: 1)
        var device = Self.device(id: "ready", readable: true, control: true, syncStatus: "error",
                                 capabilities: ["session.create"])
        XCTAssertNil(device.historyStatusLabel)
        device.historySummary = summary
        let roundTrip = try JSONDecoder().decode(RemoteDesktopDevice.self, from: JSONEncoder().encode(device))
        XCTAssertEqual(roundTrip.historyStatusLabel, L10n.text("history.progress.both", 3, 2))
        XCTAssertTrue(roundTrip.isAvailableForHomeTask)
        var revoked = Self.device(id: "revoked", readable: false)
        revoked.historySummary = summary
        XCTAssertNil(revoked.historyStatusLabel)
        XCTAssertFalse(revoked.isAvailableForHomeTask)
        XCTAssertFalse(revoked.hasHistoryStatus)
        var dto = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(device)) as? [String: Any])
        for invalid: Any in [["partial": 1], "future", ["partial": -1, "blocked": 0, "syncing": 0]] {
            dto["historySummary"] = invalid
            let fallback = try JSONDecoder().decode(RemoteDesktopDevice.self, from: JSONSerialization.data(withJSONObject: dto))
            XCTAssertFalse(fallback.hasHistoryStatus)
            XCTAssertNil(fallback.historyStatusLabel)
            XCTAssertTrue(fallback.isAvailableForHomeTask)
            XCTAssertEqual(fallback.syncStatus, "error")
        }
        XCTAssertEqual(RemoteHistorySummary(syncing: 1, partial: 0, blocked: 0).label, L10n.text("history.progress.syncingOne"))
        XCTAssertNil(RemoteHistorySummary(syncing: -1, partial: 1, blocked: 0).label)
        XCTAssertNil(RemoteHistorySummary(syncing: 0, partial: 0, blocked: 0).label)
    }

    func testBothPresentationSurfacesConfirmOfflineEvenWithALateOfflineError() {
        let online = Self.device(id: "one", readable: true, control: true)
        let offline = Self.device(id: "one", readable: true, connectionStatus: "offline", control: true)
        let unknown = Self.device(id: "one", readable: true, connectionStatus: "unknown", control: true)
        let retired = Self.device(id: "one", readable: true, connectionStatus: "offline", blockReason: "DEVICE_RETIRED")
        var display = RemoteDesktopPresenceDisplay()
        func check(_ device: RemoteDesktopDevice, _ now: TimeInterval, status: String,
                   notice: RemoteSessionDesktopUnavailableReason?) {
            display.update([device], now: now)
            XCTAssertEqual(display.status(for: device), status)
            let card = device.presentationState(connection: display.status(for: device), sync: device.syncStatus)
            switch notice {
            case .retired: XCTAssertEqual(card, .blocked(L10n.source("设备已移除")))
            case .offline: XCTAssertEqual(card, .offline)
            default: XCTAssertEqual(card, status == "online" ? .available : .unavailable)
            }
            let raw = RemoteSessionDesktopUnavailableReason.resolve(
                device: device, connectionStatus: device.connectionStatus, errorCode: 47001)
            XCTAssertEqual(raw?.presented(connectionStatus: display.sessionStatus(for: device)), notice)
            if !device.isOnline { XCTAssertFalse(device.isReadyForControl) }
        }
        check(online, 0, status: "online", notice: nil)
        check(offline, 1, status: "online", notice: nil)
        check(offline, 3, status: "online", notice: nil)
        check(online, 4, status: "online", notice: nil)
        check(offline, 5, status: "online", notice: nil)
        check(offline, 9, status: "offline", notice: .offline)
        check(unknown, 10, status: "unknown", notice: nil)
        check(retired, 11, status: "offline", notice: .retired)
        XCTAssertNil(RemoteSessionDesktopUnavailableReason.offline.presented(connectionStatus: nil))
    }

    func testHistoryCountsCannotSuppressSyncErrorOrChangeControlAuthorization() {
        var device = Self.device(id: "a", readable: true, control: true, capabilities: ["session.create"])
        device.historySummary = .init(syncing: 2, partial: 1, blocked: 0)
        XCTAssertEqual(device.presentationState(connection: "online", sync: "syncing"), .available)
        XCTAssertEqual(device.presentationState(connection: "online", sync: "error"), .syncError)
        XCTAssertEqual(device.presentationState(connection: "offline", sync: "error"), .offline)
        XCTAssertEqual(device.presentationState(connection: "unknown", sync: "synced"), .unavailable)
        XCTAssertTrue(device.isAvailableForHomeTask)
        device.historySummary = .init(syncing: -1, partial: 0, blocked: 0)
        XCTAssertNil(device.historyStatusLabel)
        XCTAssertEqual(device.presentationState(connection: "online", sync: "stale"), .stale)
        let retired = Self.device(id: "b", readable: true, remoteEnabled: false, blockReason: "DEVICE_RETIRED")
        XCTAssertEqual(retired.presentationState(connection: "offline", sync: "error"), .blocked(L10n.source("设备已移除")))
        XCTAssertFalse(retired.isReadyForControl)
    }

    func testOldDesktopMetadataCannotUndoVersionUpgradeOrRestoreControl() throws {
        let original = Self.device(id: "one", readable: true, control: true, capabilities: ["session.create"])
        let newer = try JSONDecoder().decode(RemoteDesktopDevice.self, from: Data(
            RemoteTestFixture.deviceJSON(id: "one").replacingOccurrences(of: "1.0", with: "1.1").utf8
        ))
        let response = RemoteTestFixture.list(items: ["one", "two"])
        let old = Self.device(id: "one", readable: false, connectionStatus: "offline")
        let list = RemoteDesktopList(items: [old, response.items[1]], nextCursor: nil,
                                     quota: response.quota, serverTime: response.serverTime)
            .preservingMetadata(from: [newer])
        let item = try XCTUnwrap(list.items.first)
        XCTAssertEqual(item.appVersion, newer.appVersion)
        XCTAssertEqual(item.metadataVersion, newer.metadataVersion)
        XCTAssertFalse(item.hasReadAccess)
        XCTAssertFalse(item.isReadyForControl)
        XCTAssertEqual(item.connectionStatus, "offline")
        XCTAssertEqual(list.items[1], response.items[1])
        XCTAssertTrue(original.isAvailableForHomeTask)
    }

    func testDeviceSelectionDisambiguatesNamesWithoutUsingOrderOrTrustingHistoryCounts() throws {
        let first = Self.device(id: "a-1234", readable: true, control: true, capabilities: ["session.create"])
        var dto = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(first)) as? [String: Any])
        dto["deviceId"] = "b-1234"
        let second = try JSONDecoder().decode(RemoteDesktopDevice.self, from: JSONSerialization.data(withJSONObject: dto))
        XCTAssertEqual(first.selectionName(in: [first]), first.displayName)
        XCTAssertNotEqual(first.selectionName(in: [first, second]), second.selectionName(in: [first, second]))
        XCTAssertEqual(first.selectionName(in: [first, second]), first.selectionName(in: [second, first]))
        for id in [first.deviceId, second.deviceId, first.deviceId] {
            XCTAssertEqual(RemoteDeviceSelection.resolvedDeviceId(current: id, devices: [second, first]), id)
        }

        var withHistory = first
        withHistory.historySummary = .init(syncing: 1, partial: 2, blocked: 3)
        XCTAssertFalse(first.hasSameInteractiveState(as: withHistory))
        XCTAssertEqual(withHistory.onlineStatusTitle(canStartTask: true), L10n.text("devices.history.ready"))
        XCTAssertEqual(withHistory.onlineStatusTitle(canStartTask: false), L10n.text("devices.status.historyOnly"))
        let readOnly = Self.device(id: "viewer", readable: true, capabilities: ["session.create"])
        let blocked = Self.device(id: "blocked", readable: true, blockReason: "DEVICE_RETIRED", control: true,
                                  capabilities: ["session.create"])
        for item in [readOnly, blocked] {
            XCTAssertFalse(item.isReadyForControl)
            XCTAssertEqual(item.onlineStatusTitle(canStartTask: true), L10n.text("devices.status.historyOnly"))
        }
        let syncOnly = Self.device(id: "sync", readable: true, capabilities: ["session.read"])
        XCTAssertEqual(syncOnly.onlineStatusTitle(canStartTask: true), L10n.text("devices.status.syncOnly"))
    }

    private static func device(id: String, readable: Bool,
                               connectionStatus: String = "online", remoteEnabled: Bool = true,
                               blockReason: String? = nil, control: Bool = false,
                               syncStatus: String = "synced",
                               capabilities: [String] = []) -> RemoteDesktopDevice {
        RemoteDesktopDevice(
            deviceId: id, name: id, hostName: nil, instanceLabel: "默认配置",
            platform: "macos", appVersion: "1.0", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: connectionStatus, connectionBlockReason: blockReason, lastSeenAt: nil,
            remoteEnabled: remoteEnabled, syncStatus: syncStatus, capabilities: capabilities,
            grant: readable
                ? RemoteDeviceGrant(grantId: "grant-\(id)", status: "active", permissions: control ? ["sessions:read", "sessions:control"] : ["sessions:read"])
                : nil
        )
    }

    func testPollingAcceptsFractionalAndStandardFutureDeadlines() {
        let now = Date(timeIntervalSince1970: 1_789_080_000)
        XCTAssertTrue(RemoteAccessPollingPolicy.canPoll(expiresAt: "2026-09-11T01:00:00Z", now: now))
        XCTAssertTrue(RemoteAccessPollingPolicy.canPoll(expiresAt: "2026-09-11T01:00:00.123Z", now: now))
    }

    func testPollingStopsAtExpiredDeadline() {
        let deadline = "2026-09-11T01:00:00Z"
        let expiration = RemoteAccessPollingPolicy.expirationDate(from: deadline)!
        XCTAssertFalse(RemoteAccessPollingPolicy.canPoll(expiresAt: deadline, now: expiration))
    }

    func testPollingStopsForMalformedDeadline() {
        XCTAssertFalse(RemoteAccessPollingPolicy.canPoll(expiresAt: "invalid"))
    }

    func testMobileCapacityDoesNotBlockAnExistingConnection() {
        XCTAssertFalse(mobileSnapshot(used: 3, occupiesSlot: true).isCurrentDeviceBlockedByCapacity)
        XCTAssertFalse(mobileSnapshot(used: 4, occupiesSlot: true).isCurrentDeviceBlockedByCapacity)
        // A recovering connection owns its slot just like an active connection.
        XCTAssertFalse(mobileSnapshot(used: 3, occupiesSlot: true, state: "recovering").isCurrentDeviceBlockedByCapacity)
    }

    func testMobileCapacityBlocksOnlyNewConnectionsAtTheServerLimit() {
        XCTAssertTrue(mobileSnapshot(used: 3).isCurrentDeviceBlockedByCapacity)
        XCTAssertTrue(mobileSnapshot(used: 4).isCurrentDeviceBlockedByCapacity)
        XCTAssertFalse(mobileSnapshot(used: 2).isCurrentDeviceBlockedByCapacity)
        XCTAssertFalse(mobileSnapshot(used: 3, limit: 5).isCurrentDeviceBlockedByCapacity)
        XCTAssertTrue(mobileSnapshot(used: 5, limit: 5).isCurrentDeviceBlockedByCapacity)
    }

    func testUnknownMobilePresenceDoesNotClaimCapacityIsFull() {
        XCTAssertFalse(mobileSnapshot(used: nil).isCurrentDeviceBlockedByCapacity)
        XCTAssertFalse(mobileSnapshot(used: 3, presenceAvailable: false).isCurrentDeviceBlockedByCapacity)
        XCTAssertFalse(mobileSnapshot(used: 3, limit: 0).isCurrentDeviceBlockedByCapacity)
    }

    func testDesktopMetadataSummaryFormatsPlatformVersionAndDetail() {
        let mac = RemoteDesktopDevice(
            deviceId: "mac", name: "Work Mac", hostName: "MacBook-Pro.local", instanceLabel: "默认配置",
            platform: "darwin", appVersion: "1.4.2", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "online", connectionBlockReason: nil, lastSeenAt: nil,
            remoteEnabled: true, syncStatus: "synced", capabilities: [], grant: nil
        )
        XCTAssertEqual(mac.platformDisplayName, "macOS")
        XCTAssertEqual(mac.platformSymbolName, "laptopcomputer")
        XCTAssertEqual(mac.versionDisplayText, "v1.4.2")
        XCTAssertEqual(mac.metadataSummary, "macOS · v1.4.2 · MacBook-Pro.local")

        let win = RemoteDesktopDevice(
            deviceId: "win", name: "Home PC", hostName: "Home PC", instanceLabel: "default",
            platform: "win32", appVersion: "v2.0.0", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "offline", connectionBlockReason: nil, lastSeenAt: nil,
            remoteEnabled: true, syncStatus: "synced", capabilities: [], grant: nil
        )
        XCTAssertEqual(win.platformDisplayName, "Windows")
        XCTAssertEqual(win.platformSymbolName, "desktopcomputer")
        XCTAssertEqual(win.versionDisplayText, "v2.0.0")
        XCTAssertEqual(win.metadataSummary, "Windows · v2.0.0")
    }

    func testDesktopDeviceHasSameInteractiveStateIgnoresOnlineLastSeenHeartbeat() {
        let onlineA = RemoteDesktopDevice(
            deviceId: "mac", name: "Work Mac", hostName: "MacBook-Pro.local", instanceLabel: "default",
            platform: "darwin", appVersion: "1.4.2", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "online", connectionBlockReason: nil, lastSeenAt: "2026-12-09T17:00:00Z",
            remoteEnabled: true, syncStatus: "synced", capabilities: ["session.read", "session.continue"], grant: nil
        )
        let onlineB = RemoteDesktopDevice(
            deviceId: "mac", name: "Work Mac", hostName: "MacBook-Pro.local", instanceLabel: "default",
            platform: "darwin", appVersion: "1.4.2", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "online", connectionBlockReason: nil, lastSeenAt: "2026-12-09T17:00:30Z",
            remoteEnabled: true, syncStatus: "synced", capabilities: ["session.read", "session.continue"], grant: nil
        )
        let offlineA = RemoteDesktopDevice(
            deviceId: "mac", name: "Work Mac", hostName: "MacBook-Pro.local", instanceLabel: "default",
            platform: "darwin", appVersion: "1.4.2", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "offline", connectionBlockReason: nil, lastSeenAt: "2026-12-09T17:00:00Z",
            remoteEnabled: true, syncStatus: "synced", capabilities: ["session.read", "session.continue"], grant: nil
        )
        let offlineB = RemoteDesktopDevice(
            deviceId: "mac", name: "Work Mac", hostName: "MacBook-Pro.local", instanceLabel: "default",
            platform: "darwin", appVersion: "1.4.2", metadataVersion: "1", protocolVersion: 1,
            connectionStatus: "offline", connectionBlockReason: nil, lastSeenAt: "2026-12-09T17:00:30Z",
            remoteEnabled: true, syncStatus: "synced", capabilities: ["session.read", "session.continue"], grant: nil
        )
        XCTAssertTrue(onlineA.hasSameInteractiveState(as: onlineB))
        XCTAssertFalse(onlineA.hasSameInteractiveState(as: offlineA))
        XCTAssertFalse(offlineA.hasSameInteractiveState(as: offlineB))
    }

    private func mobileSnapshot(
        used: Int?, limit: Int = 3, occupiesSlot: Bool = false,
        presenceAvailable: Bool = true, state: String = "not_connected"
    ) -> RemoteMobileConnectionSnapshot {
        RemoteMobileConnectionSnapshot(
            limitScope: "account_scope", limit: limit, used: used, counts: nil,
            presenceAvailable: presenceAvailable, managementAvailable: true,
            serverTime: "2026-10-13T00:00:00Z", revision: "1",
            currentDevice: RemoteMobileConnection(
                deviceId: "current", displayName: "This Device", registeredName: nil, platform: "ios",
                shortLabel: "ABC123", appVersion: nil, state: state,
                connectionToken: nil, connectedAt: nil, lastHeartbeatAt: nil,
                recoveryUntil: nil, occupiesSlot: occupiesSlot, canDisconnect: false
            ), items: [], nextCursor: nil
        )
    }
}
