package com.youdao.lobsterai

import androidx.compose.ui.unit.*
import com.youdao.lobsterai.RemoteDeviceMenuAction.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteDeviceMenuTest {
    private val desktop = RemoteDesktop("mac", "Mac", null, null, "online", null, true, true,
        hasReadAccess = true, grantId = "grant", capabilities = emptySet())

    @Test fun offlineAuthorizedComputerOffersSwitchBeforeRecovery() {
        assertEquals(listOf(SWITCH, HELP, RETIRE), remoteDeviceMenuActions(
            desktop.copy(connectionStatus = "offline"), selected = false, needsAccess = false, needsHelp = true))
    }

    @Test fun currentConnectedComputerOffersWorkspaceAndRetirement() {
        assertEquals(listOf(OPEN, RETIRE), remoteDeviceMenuActions(
            desktop, selected = true, needsAccess = false, needsHelp = false))
    }

    @Test fun recoveryCardAndMenuKeepTheirOwnLabelsEvenIfDeviceStillSupportsTasks() {
        val online = desktop.copy(protocolVersion = 1, hasControlAccess = true, capabilities = setOf("session.create"))
        assertEquals("查看历史任务", online.cardActionLabel(selected = true, needsRecovery = true))
        assertEquals("切换到此电脑 · 查看历史", online.cardActionLabel(selected = false, needsRecovery = true))
        assertEquals("向此电脑发任务", remoteDeviceMenuActions(online, true, false, true).first().label)
        assertEquals("切换到此电脑", remoteDeviceMenuActions(online, false, false, true).first().label)
        assertTrue(online.availableForHomeTask)
    }

    @Test fun currentReadableComputerKeepsMenuLabelAcrossDifferentCapabilities() {
        val syncOnly = desktop.copy(capabilities = setOf("session.read"))
        assertEquals("查看同步任务", syncOnly.cardActionLabel(selected = true, needsRecovery = false))
        assertEquals("切换到此电脑", syncOnly.cardActionLabel(selected = false, needsRecovery = false))
        assertEquals("向此电脑发任务", desktop.cardActionLabel(selected = true, needsRecovery = false))
        for (device in listOf(syncOnly, desktop)) {
            assertEquals("向此电脑发任务", remoteDeviceMenuActions(device, true, false, false).first().label)
            assertFalse(device.availableForHomeTask)
        }
    }

    @Test fun accessAndRecoveryDependOnDeviceAvailability() {
        val unauthorized = desktop.copy(hasReadAccess = false, grantId = null)
        assertEquals(listOf(REQUEST, RETIRE), remoteDeviceMenuActions(unauthorized, false, true, false))
        assertEquals(listOf(HELP, RETIRE), remoteDeviceMenuActions(unauthorized, false, false, true))
        assertEquals(listOf(SWITCH, RETIRE), remoteDeviceMenuActions(desktop.copy(grantId = null), false, false, false))
    }

    @Test fun menuPlacementUsesMeasuredHeightForMiddleAnchorsAndMirrorsTrailingEdge() {
        val position = DeviceMenuPosition(circleInset = 5, margin = 16)
        val anchor = IntRect(240, 400, 284, 444)
        val window = IntSize(500, 800)
        fun place(height: Int, direction: LayoutDirection) = position.calculatePosition(
            anchor, window, direction, IntSize(200, height))
        assertEquals(IntOffset(84, 405), place(379, LayoutDirection.Ltr))
        assertEquals(IntOffset(84, 59), place(380, LayoutDirection.Ltr))
        assertEquals(IntOffset(240, 59), place(380, LayoutDirection.Rtl))
        assertEquals(16, place(768, LayoutDirection.Ltr).y)
    }

    @Test fun thinkingOptionsAlignSelectionWithRowAndStayInsideWindow() {
        fun place(center: Int, rowTop: Int = 680, direction: LayoutDirection = LayoutDirection.Ltr) =
            DeviceMenuPosition(circleInset = 5, margin = 16, selectionCenter = center).calculatePosition(
                IntRect(20, rowTop, 370, rowTop + 56), IntSize(390, 844), direction, IntSize(240, 120))
        assertEquals(IntOffset(130, 674), place(34))
        assertEquals(IntOffset(130, 622), place(86))
        assertEquals(IntOffset(20, 622), place(86, direction = LayoutDirection.Rtl))
        assertEquals(708, place(34, rowTop = 775).y)
        assertEquals(16, place(86, rowTop = 10).y)
    }

    @Test fun insetWindowUsesActualSafeFrameOriginForBottomAnchor() {
        val placement = DeviceMenuPosition(13, 42) { IntRect(0, 132, 1080, 2274) }
        assertEquals(IntOffset(408, 1693), placement.calculatePosition(IntRect(922, 2116, 1038, 2232),
            IntSize(1080, 2142), LayoutDirection.Ltr, IntSize(630, 526)))
    }
}
