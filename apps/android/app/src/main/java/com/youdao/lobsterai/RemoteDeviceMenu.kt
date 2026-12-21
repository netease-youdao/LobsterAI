package com.youdao.lobsterai

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import android.graphics.Rect
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupPositionProvider

internal class DeviceMenuPosition(
    private val circleInset: Int,
    private val margin: Int,
    private val anchorGap: Int? = null,
    private val selectionCenter: Int? = null,
    private val visibleBoundsInWindow: (() -> IntRect?)? = null,
) : PopupPositionProvider {
    var opensAbove by mutableStateOf(false)
        private set

    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection,
        popupContentSize: IntSize): IntOffset {
        val visible = visibleBoundsInWindow?.invoke() ?: IntRect(IntOffset.Zero, windowSize)
        val width = popupContentSize.width
        val height = popupContentSize.height
        val x = if (layoutDirection == LayoutDirection.Ltr) anchorBounds.right - width else anchorBounds.left
        val below = anchorGap?.let { anchorBounds.bottom + it } ?: (anchorBounds.top + circleInset)
        val above = anchorGap?.let { anchorBounds.top - it - height } ?: (anchorBounds.bottom - circleInset - height)
        val availableBelow = visible.bottom - margin - below
        val availableAbove = above + height - visible.top - margin
        val y = when {
            selectionCenter != null -> anchorBounds.center.y - selectionCenter
            height <= availableBelow -> below
            height <= availableAbove -> above
            availableBelow >= availableAbove -> below
            else -> above
        }
        opensAbove = selectionCenter == null && y == above && above != below
        val minX = visible.left + margin
        val minY = visible.top + margin
        return IntOffset(x.coerceIn(minX, (visible.right - margin - width).coerceAtLeast(minX)),
            y.coerceIn(minY, (visible.bottom - margin - height).coerceAtLeast(minY)))
    }
}

@Composable
internal fun deviceMenuPosition(outsideAnchor: Boolean = false, selectionCenter: Int? = null): DeviceMenuPosition {
    val density = LocalDensity.current
    val host = LocalView.current
    return remember(density, host, outsideAnchor, selectionCenter) {
        val frame = Rect()
        val screen = IntArray(2)
        val window = IntArray(2)
        with(density) {
            DeviceMenuPosition(5.dp.roundToPx(), (if (outsideAnchor) 12.dp else 16.dp).roundToPx(),
                anchorGap = if (outsideAnchor) 6.dp.roundToPx() else null,
                selectionCenter = selectionCenter) {
                // Popup passes the visible frame's size, but its anchor is relative to the
                // whole window. Keep the frame origin for edge-to-edge and split-screen hosts.
                host.getWindowVisibleDisplayFrame(frame)
                host.getLocationOnScreen(screen)
                host.getLocationInWindow(window)
                frame.offset(window[0] - screen[0], window[1] - screen[1])
                if (frame.isEmpty) null else IntRect(frame.left, frame.top, frame.right, frame.bottom)
            }
        }
    }
}

internal enum class RemoteDeviceMenuAction(val label: String, val icon: LobsterIconName, val destructive: Boolean = false) {
    OPEN("向此电脑发任务", LobsterIconName.DeviceMenuUse),
    SWITCH("切换到此电脑", LobsterIconName.DeviceMenuUse),
    REQUEST("申请连接授权", LobsterIconName.Link),
    HELP("查看恢复方法", LobsterIconName.RecoveryHelp),
    SYNC_HELP("查看原因", LobsterIconName.RecoveryHelp),
    RETIRE("从账号移除此电脑", LobsterIconName.SystemTrash, true),
}

internal fun RemoteDesktop.cardActionLabel(selected: Boolean, needsRecovery: Boolean): String = when {
    needsRecovery -> if (selected) "查看历史任务" else "切换到此电脑 · 查看历史"
    !selected -> RemoteDeviceMenuAction.SWITCH.label
    isSyncOnly -> "查看同步任务"
    else -> RemoteDeviceMenuAction.OPEN.label
}

internal fun remoteDeviceMenuActions(
    device: RemoteDesktop,
    selected: Boolean,
    needsAccess: Boolean,
    needsHelp: Boolean,
    syncError: Boolean = false,
): List<RemoteDeviceMenuAction> = buildList {
    if (device.hasReadAccess) add(if (selected) RemoteDeviceMenuAction.OPEN else RemoteDeviceMenuAction.SWITCH)
    if (!device.hasReadAccess && needsAccess) add(RemoteDeviceMenuAction.REQUEST)
    if (needsHelp) add(RemoteDeviceMenuAction.HELP)
    else if (syncError) add(RemoteDeviceMenuAction.SYNC_HELP)
    add(RemoteDeviceMenuAction.RETIRE)
}
