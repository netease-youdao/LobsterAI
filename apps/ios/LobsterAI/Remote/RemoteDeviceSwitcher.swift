import SwiftUI
import Combine

/// Selection is deliberately separate from connection management.
struct RemoteDeviceSwitcher: View {
    @ObservedObject var viewModel: RemoteDevicesViewModel
    @ObservedObject private var connectivity = RemoteConnectivity.shared
    @Environment(\.dismiss) private var dismiss
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.lobsterDuoEnabled) private var duo
    let selectedDeviceID: String?
    var cloudSubtitle: String? = nil
    var cloudSelected = false
    var cloudSelectable = true
    var cloudRefreshing = false
    var refreshCloud: () -> Void = {}
    var selectCloud: () -> Void = {}
    var openConnectComputer: (() -> Void)? = nil
    let select: (RemoteDesktopDevice) -> Bool
    @State private var selectionError: String?
    @State private var isManualRefresh = false
    private let refreshTimer = Timer.publish(every: 15, on: .main, in: .common).autoconnect()

    private var isAnyRefreshing: Bool {
        viewModel.isLoading || (cloudSubtitle != nil && cloudRefreshing)
    }

    var body: some View {
        VStack(spacing: 0) {
            PickerSheetHeader(
                title: L10n.text("cloud.target.picker"),
                refreshLabel: cloudSubtitle == nil ? L10n.source("刷新电脑列表") : L10n.text("cloud.location.refresh"),
                refreshDisabled: !connectivity.isAvailable || ((viewModel.isLoading || viewModel.isRefreshThrottled) && (cloudSubtitle == nil || cloudRefreshing)),
                showsRefreshProgress: isManualRefresh && isAnyRefreshing,
                refreshDimmed: !connectivity.isAvailable,
                refresh: {
                    isManualRefresh = true
                    if !cloudRefreshing { refreshCloud() }
                    if !viewModel.isLoading && !viewModel.isRefreshThrottled {
                        viewModel.refreshManually(entry: "device_switcher")
                    }
                    if !isAnyRefreshing {
                        isManualRefresh = false
                    }
                },
                closeIdentifier: "deviceSwitcher.close",
                close: { dismiss() }
            )
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let cloudSubtitle {
                        cloudOptionCard(subtitle: cloudSubtitle)
                    }
                    if !connectivity.isAvailable {
                        noticeBanner(L10n.source("网络不可用，显示上次同步的电脑状态"))
                    }
                    if let error = selectionError ?? viewModel.errorMessage {
                        noticeBanner(error)
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text(L10n.source("我的电脑"))
                            .lobsterFont(size: 12, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .padding(.horizontal, 4)
                            .accessibilityAddTraits(.isHeader)

                        if viewModel.devices.isEmpty && viewModel.isLoading {
                            loadingDevicePlaceholderCard
                        } else if viewModel.devices.isEmpty {
                            if let openConnectComputer {
                                connectComputerCard(action: openConnectComputer)
                            } else {
                                ModelPickerGroupedCard {
                                    Text(L10n.source("暂无电脑，请先在设备管理中连接电脑"))
                                        .lobsterFont(.secondaryBody)
                                        .foregroundColor(LobsterTheme.Colors.secondaryText)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .padding(.horizontal, 16)
                                        .padding(.vertical, 16)
                                }
                            }
                        } else {
                            let orderedDevices = RemoteDeviceSelection.sortedForSwitcher(viewModel.devices)
                            ModelPickerGroupedCard {
                                ForEach(orderedDevices) { device in
                                    deviceRow(device)
                                    if device.id != orderedDevices.last?.id {
                                        ModelPickerRowSeparator(leadingInset: sizeCategory.isAccessibilityCategory ? 14 : 62)
                                    }
                                }
                            }

                            if let openConnectComputer {
                                manageComputersCard(action: openConnectComputer)
                                    .padding(.top, 2)
                            }
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .padding(.bottom, 24)
            }
        }
        .frame(maxWidth: duo ? LobsterTheme.Metrics.contentWidth : .infinity)
        .frame(maxWidth: .infinity)
        .lobsterDuoPageInset()
        .foregroundColor(LobsterTheme.Colors.primaryText)
        .modelPickerGroupedPresentationSurface()
        .onChange(of: isAnyRefreshing) { refreshing in
            if !refreshing { isManualRefresh = false }
        }
        .onReceive(refreshTimer) { _ in
            if connectivity.isAvailable && !viewModel.isLoading { viewModel.refresh() }
        }
        .onReceive(connectivity.$isAvailable.removeDuplicates().dropFirst()) { online in
            if online { viewModel.refresh() }
        }
    }

    private func cloudOptionCard(subtitle: String) -> some View {
        ModelPickerGroupedCard {
            Button {
                if !cloudSelected { LobsterHaptics.play(.selectionChanged) }
                selectCloud()
                dismiss()
            } label: {
                HStack(spacing: 12) {
                    if !sizeCategory.isAccessibilityCategory {
                        switcherIconBadge(selected: cloudSelected) {
                            Image(systemName: "cloud")
                                .font(.system(size: 16.5, weight: .medium))
                                .foregroundColor(cloudSelectable ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                        }
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(L10n.text("cloud.target.title"))
                            .lobsterFont(size: 15, weight: .semibold)
                            .foregroundColor(cloudSelectable ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.catalogSecondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(subtitle)
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    ModelPickerSelectionCheck(isSelected: cloudSelected)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: 62, alignment: .leading)
                .background(cloudSelected ? LobsterTheme.Colors.catalogFilterSelectedSurface.opacity(0.62) : Color.clear)
                .contentShape(Rectangle())
            }
            .buttonStyle(DeviceSwitcherPressStyle())
            .disabled(!cloudSelectable)
            .opacity(cloudSelectable ? 1 : 0.6)
            .accessibilityIdentifier("deviceSwitcher.cloud")
            .accessibilityAddTraits(cloudSelected ? .isSelected : [])
        }
    }

    private func connectComputerCard(action: @escaping () -> Void) -> some View {
        ModelPickerGroupedCard {
            Button {
                LobsterHaptics.play(.selectionChanged)
                dismiss()
                action()
            } label: {
                HStack(spacing: 12) {
                    if !sizeCategory.isAccessibilityCategory {
                        switcherIconBadge(selected: false) {
                            LobsterIcon(.computer, size: 18)
                                .foregroundColor(LobsterTheme.Colors.titleText)
                        }
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(L10n.text("deviceSwitcher.connect.title"))
                            .lobsterFont(size: 15, weight: .semibold)
                            .foregroundColor(LobsterTheme.Colors.titleText)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(L10n.text("deviceSwitcher.connect.subtitle"))
                            .lobsterFont(.caption)
                            .foregroundColor(LobsterTheme.Colors.secondaryText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, minHeight: 62, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(DeviceSwitcherPressStyle())
            .accessibilityIdentifier("deviceSwitcher.connectComputer")
        }
    }

    private func manageComputersCard(action: @escaping () -> Void) -> some View {
        ModelPickerGroupedCard {
            Button {
                LobsterHaptics.play(.selectionChanged)
                dismiss()
                action()
            } label: {
                HStack(spacing: 12) {
                    if !sizeCategory.isAccessibilityCategory {
                        Image(systemName: "plus.circle")
                            .font(.system(size: 17, weight: .regular))
                            .foregroundColor(LobsterTheme.Colors.supportingIcon)
                            .frame(width: 36, height: 24)
                            .accessibilityHidden(true)
                    }
                    Text(L10n.text("deviceSwitcher.manage.action"))
                        .lobsterFont(size: 14.5, weight: .medium)
                        .foregroundColor(LobsterTheme.Colors.primaryText)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundColor(LobsterTheme.Colors.tertiaryText)
                        .accessibilityHidden(true)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 13)
                .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(DeviceSwitcherPressStyle())
            .accessibilityIdentifier("deviceSwitcher.manageComputers")
        }
    }

    private var loadingDevicePlaceholderCard: some View {
        ModelPickerGroupedCard {
            HStack(spacing: 12) {
                if !sizeCategory.isAccessibilityCategory {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(LobsterTheme.Colors.secondarySurface)
                        .frame(width: 36, height: 36)
                }
                VStack(alignment: .leading, spacing: 6) {
                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                        .fill(LobsterTheme.Colors.secondarySurface)
                        .frame(width: 132, height: 14)
                    RoundedRectangle(cornerRadius: 3.5, style: .continuous)
                        .fill(LobsterTheme.Colors.secondarySurface)
                        .frame(width: 64, height: 11)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 62, alignment: .leading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(L10n.source("正在加载")))
        }
    }

    private func noticeBanner(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            LobsterIcon(.infoCircle, size: 15)
                .foregroundColor(LobsterTheme.Colors.catalogWarning)
                .padding(.top, 2)
                .accessibilityHidden(true)
            Text(text)
                .lobsterFont(.secondaryBody)
                .foregroundColor(LobsterTheme.Colors.secondaryText)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(LobsterTheme.Colors.elevatedSurface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
        )
    }

    private func deviceRow(_ device: RemoteDesktopDevice) -> some View {
        let state = viewModel.presentationState(for: device)
        let isHealthyOnlineState = state == .available || state == .syncing || state == .stale
        let name = device.selectionName(in: viewModel.devices)
        let isOnlineReady = viewModel.canStartTask(on: device) && isHealthyOnlineState
        let isSyncError = device.connectionStatus == "online" && device.hasReadAccess && state == .syncError
        let isOnlineConnected = device.connectionStatus == "online" && device.hasReadAccess && !device.isSyncOnly
            && state != .remoteDisabled
        let status = switcherStatusText(for: device, state: state)
        let selectable = device.hasReadAccess
        let isSelected = device.id == selectedDeviceID
        return Button {
            guard let current = viewModel.devices.first(where: { $0.id == device.id }), current.hasReadAccess else { return }
            let changed = current.id != selectedDeviceID
            if select(current) {
                if changed { LobsterHaptics.play(.selectionChanged) }
                dismiss()
            }
            else { selectionError = L10n.source("设备信息正在同步，请稍后重试") }
        } label: {
            HStack(spacing: 12) {
                if !sizeCategory.isAccessibilityCategory {
                    switcherIconBadge(selected: isSelected) {
                        ExecutionLocationIcon(isCloud: false, size: 18)
                            .foregroundColor(isOnlineReady ? LobsterTheme.Colors.titleText : LobsterTheme.Colors.supportingIcon)
                    }
                }
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: name)
                        .lobsterFont(size: 15, weight: .semibold)
                        .foregroundColor(LobsterTheme.Colors.titleText)
                        .lineLimit(sizeCategory.isAccessibilityCategory ? nil : 2)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        LobsterBreathingDot(
                            color: isOnlineReady
                                ? LobsterTheme.Colors.statusOnline
                                : (isSyncError || isOnlineConnected ? LobsterTheme.Colors.catalogWarning : LobsterTheme.Colors.tertiaryText),
                            size: 6,
                            isPulsing: isOnlineReady
                        )
                        Text(status)
                            .lobsterFont(.caption)
                            .foregroundColor(
                                isOnlineReady
                                    ? LobsterTheme.Colors.catalogSuccess
                                    : (isSyncError ? LobsterTheme.Colors.catalogWarning : LobsterTheme.Colors.secondaryText)
                            )
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                ModelPickerSelectionCheck(isSelected: isSelected)
            }
            .foregroundColor(LobsterTheme.Colors.primaryText)
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 62, alignment: .leading)
            .background(isSelected ? LobsterTheme.Colors.catalogFilterSelectedSurface.opacity(0.62) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(DeviceSwitcherPressStyle())
        .disabled(!selectable)
        .opacity(selectable ? 1 : 0.55)
        .accessibilityLabel(Text(verbatim: name))
        .accessibilityValue(Text(status))
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityIdentifier("deviceSwitcher.device.\(device.id)")
    }

    private func switcherStatusText(for device: RemoteDesktopDevice, state: RemoteDesktopPresentationState) -> String {
        guard device.hasReadAccess else { return state.title }
        if viewModel.canStartTask(on: device) && (state == .available || state == .syncing || state == .stale) {
            return L10n.source("在线")
        }
        if device.connectionStatus == "online" && device.isSyncOnly {
            return state == .syncError
                ? L10n.text("devices.status.syncError")
                : L10n.text("deviceSwitcher.status.syncOnlyHistory")
        }
        switch state {
        case .available, .syncing, .stale:
            return viewModel.canStartTask(on: device)
                ? L10n.source("在线")
                : L10n.text("deviceSwitcher.status.readOnlyHistory")
        case .syncError:
            return L10n.text("devices.status.syncError")
        case .offline:
            return L10n.text("deviceSwitcher.status.offlineHistory")
        case .remoteDisabled:
            return L10n.text("deviceSwitcher.status.remoteDisabledHistory")
        case .blocked, .unavailable:
            return L10n.text("deviceSwitcher.status.unavailableHistory", state.title)
        case .needsAccess, .waitingForApproval:
            return state.title
        }
    }

    private func switcherIconBadge<Icon: View>(
        selected: Bool,
        @ViewBuilder icon: () -> Icon
    ) -> some View {
        ZStack {
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(selected ? LobsterTheme.Colors.drawerDockSelectedIconBadgeSurface : LobsterTheme.Colors.secondarySurface)
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(LobsterTheme.Colors.subtleBorder, lineWidth: 0.5)
                )
            icon()
        }
        .frame(width: 36, height: 36)
        .accessibilityHidden(true)
    }
}

struct PickerSheetHeader: View {
    let title: String
    let refreshLabel: String
    let refreshDisabled: Bool
    var showsRefreshProgress = false
    var refreshDimmed = false
    let refresh: () -> Void
    let closeIdentifier: String
    let close: () -> Void

    var body: some View {
        HStack(alignment: .center, spacing: 8) {
            Text(title)
                .lobsterFont(.sectionTitle)
                .foregroundColor(LobsterTheme.Colors.titleText)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 12)
            ModelPickerHeaderCircleButton(
                icon: .refresh,
                showsProgress: showsRefreshProgress,
                accessibilityLabel: refreshLabel,
                action: refresh
            )
            .disabled(refreshDisabled)
            .opacity(refreshDimmed ? 0.45 : 1)
            ModelPickerHeaderCircleButton(
                icon: .close,
                accessibilityLabel: L10n.source("关闭"),
                accessibilityIdentifier: closeIdentifier,
                action: close
            )
        }
        .padding(.leading, 20)
        .padding(.trailing, 12)
        .padding(.top, 14)
        .padding(.bottom, 10)
    }
}

private struct DeviceSwitcherPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.65 : 1)
    }
}

struct ExecutionLocationIcon: View {
    let isCloud: Bool
    let size: CGFloat
    var body: some View {
        if isCloud { Image(systemName: "cloud").font(.system(size: size)) }
        else { LobsterIcon(.computer, size: size) }
    }
}

/// Unified monochrome location indicator (cloud vs computer) with an optional
/// top-trailing status micro-dot carved cleanly through the icon stroke.
struct ExecutionLocationIndicator: View {
    enum ConnectionBadge: Equatable {
        case none
        case online
        case offline
    }

    let isCloud: Bool
    var badge: ConnectionBadge = .none
    var size: CGFloat = 14
    var iconColor: Color = LobsterTheme.Colors.supportingIcon

    @Environment(\.layoutDirection) private var layoutDirection

    static func badge(isCloud: Bool, device: RemoteDesktopDevice?) -> ConnectionBadge {
        guard !isCloud, let device else { return .none }
        return device.connectionStatus == "online" ? .online : .offline
    }

    private var slotSize: CGFloat { max(size + 2, 16) }
    private var dotSize: CGFloat { max(5, (size * 0.36).rounded()) }
    private var cutoutRing: CGFloat { 1.5 }
    private var resolvedBadgeOffset: CGSize {
        let x = size * 0.11
        return CGSize(
            width: layoutDirection == .rightToLeft ? -x : x,
            height: -(size * 0.04)
        )
    }

    private var badgeColor: Color? {
        guard !isCloud else { return nil }
        switch badge {
        case .none: return nil
        case .online: return LobsterTheme.Colors.statusOnline
        case .offline: return LobsterTheme.Colors.tertiaryText
        }
    }

    var body: some View {
        ZStack {
            if isCloud {
                Image(systemName: "cloud")
                    .font(.system(size: size * 0.92, weight: .medium))
                    .foregroundColor(iconColor)
            } else {
                let badgeOffset = resolvedBadgeOffset
                ZStack(alignment: .topTrailing) {
                    ZStack(alignment: .topTrailing) {
                        LobsterIcon(.computer, size: size)
                            .foregroundColor(iconColor)
                        if badgeColor != nil {
                            Color.clear
                                .frame(width: dotSize, height: dotSize)
                                .overlay(
                                    Circle()
                                        .fill(Color.black)
                                        .frame(
                                            width: dotSize + cutoutRing * 2,
                                            height: dotSize + cutoutRing * 2
                                        )
                                )
                                .offset(badgeOffset)
                                .blendMode(.destinationOut)
                        }
                    }
                    .compositingGroup()

                    if let badgeColor {
                        Circle()
                            .fill(badgeColor)
                            .frame(width: dotSize, height: dotSize)
                            .offset(badgeOffset)
                    }
                }
            }
        }
        .frame(width: slotSize, height: slotSize)
        .fixedSize()
        .accessibilityHidden(true)
    }
}
