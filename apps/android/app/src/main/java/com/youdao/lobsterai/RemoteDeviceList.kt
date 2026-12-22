package com.youdao.lobsterai

import androidx.compose.runtime.Composable
import androidx.compose.runtime.key

internal enum class RemoteDesktopVisualState(val title: String) {
    AVAILABLE("在线可用"),
    SYNCING("在线 · 同步中…"),
    STALE("在线 · 同步延迟"),
    SYNC_ERROR("在线 · 同步异常"),
    NEEDS_ACCESS("在线 · 待授权连接"),
    OFFLINE("电脑离线"),
    OFFLINE_AUTHORIZED("电脑离线 · 已授权"),
    REMOTE_DISABLED("远控已关闭"),
    ONLINE_LIMIT("远控在线数量已达上限"),
    REMOVED("连接已断开，需在电脑端恢复"),
    BLOCKED("当前不可连接"),
    UNAVAILABLE("状态未知");

    val isOnlineConnected: Boolean get() = when (this) {
        AVAILABLE, SYNCING, STALE, SYNC_ERROR -> true
        else -> false
    }
}

internal data class RemoteDeviceListItem(
    val device: RemoteDesktop,
    val presentation: RemoteDesktopVisualState,
    val isCurrent: Boolean,
) {
    // Match the displayed presence during offline confirmation without changing task eligibility.
    val sortRank: Int = when {
        isCurrent -> -1
        presentation.isOnlineConnected -> if (device.availableForHomeTask) 0 else 1
        presentation == RemoteDesktopVisualState.NEEDS_ACCESS -> 2
        device.hasReadAccess -> 3
        else -> 4
    }
}

internal fun orderedDeviceList(
    devices: List<RemoteDesktop>,
    currentDeviceId: String? = null,
    presentationFor: (RemoteDesktop) -> RemoteDesktopVisualState,
): List<RemoteDeviceListItem> = devices.map { device ->
    RemoteDeviceListItem(device, presentationFor(device), device.id == currentDeviceId && device.hasReadAccess)
}.sortedBy { it.sortRank }

@Composable
internal fun RemoteDeviceRows(
    devices: List<RemoteDesktop>,
    currentDeviceId: String?,
    presentationFor: (RemoteDesktop) -> RemoteDesktopVisualState,
    content: @Composable (RemoteDeviceListItem) -> Unit,
) {
    orderedDeviceList(devices, currentDeviceId, presentationFor).forEach { item ->
        key(item.device.id) { content(item) }
    }
}
