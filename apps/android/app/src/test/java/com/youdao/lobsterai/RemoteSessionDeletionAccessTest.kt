package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class RemoteSessionDeletionAccessTest {
    @get:Rule val temporary = TemporaryFolder()

    private val capabilities = RemoteControlCapabilities(
        canSendText = true, maxTextBytes = 1000, projectionVersion = 5,
        capabilities = setOf("session_delete_v1", "live_projections_v3"),
        sessionDeletion = RemoteSessionDeletionAvailability(true, null),
    )
    private val device = RemoteDesktop(
        id = "private-device", name = "Private computer", hostName = null, instanceLabel = null,
        connectionStatus = "online", blockReason = null, remoteEnabled = true,
        grantActive = true, hasReadAccess = true, hasControlAccess = true,
        capabilities = setOf("session_delete_v1"),
    )
    private val session = RemoteSessionSummary(
        id = "private-session", deviceId = device.id, deviceName = device.name,
        title = "Private title", preview = "Private content", updatedAt = "", runStatus = "succeeded",
        controlVersion = "9007199254740993", deletionGuard = RemoteSessionDeletionGuard("12", "private-run"),
    )
    private fun check(
        network: Boolean = true, server: RemoteControlCapabilities? = capabilities,
        desktop: RemoteDesktop? = device, task: RemoteSessionSummary = session,
    ) = RemoteSessionDeletionCheck.evaluate(network, server, desktop, task)

    @Test fun missingBaselineRemainsBlockedWithCurrentProtocolAndRecoversWhenBaselineArrives() {
        assertEquals(RemoteSessionDeletionAccess.BASELINE_UNAVAILABLE, check(task = session.copy(deletionGuard = null)).access)
        assertTrue(check().isAvailable)
        assertNull(check().access.unavailableMessage)
        assertEquals("12", session.deletionGuard?.version)
    }

    @Test fun nullableAndroidControlVersionStillBlocksDeletion() {
        assertEquals(RemoteSessionDeletionAccess.CONTROL_VERSION_UNAVAILABLE, check(task = session.copy(controlVersion = null)).access)
        assertFalse(check(task = session.copy(controlVersion = null)).isAvailable)
    }

    @Test fun eachBlockingConditionHasItsOwnReason() {
        val cases = listOf(
            check(network = false) to RemoteSessionDeletionAccess.NETWORK_UNAVAILABLE,
            check(server = null) to RemoteSessionDeletionAccess.SERVICE_LOADING,
            check(server = capabilities.copy(capabilities = emptySet())) to RemoteSessionDeletionAccess.SERVICE_UNSUPPORTED,
            check(server = capabilities.copy(sessionDeletion = null)) to RemoteSessionDeletionAccess.SERVICE_DISABLED,
            check(server = capabilities.copy(sessionDeletion = RemoteSessionDeletionAvailability(false, "DELETION_DISABLED"))) to RemoteSessionDeletionAccess.SERVICE_DISABLED,
            check(desktop = null) to RemoteSessionDeletionAccess.DEVICE_UNAVAILABLE,
            check(desktop = device.copy(id = "other")) to RemoteSessionDeletionAccess.DEVICE_UNAVAILABLE,
            check(desktop = device.copy(grantActive = false)) to RemoteSessionDeletionAccess.CONTROL_DENIED,
            check(desktop = device.copy(hasReadAccess = false)) to RemoteSessionDeletionAccess.CONTROL_DENIED,
            check(desktop = device.copy(capabilities = emptySet())) to RemoteSessionDeletionAccess.DEVICE_UNSUPPORTED,
            check(desktop = device.copy(hasControlAccess = false)) to RemoteSessionDeletionAccess.CONTROL_DENIED,
        )
        cases.forEach { (result, expected) ->
            assertEquals(expected, result.access)
            assertFalse(result.isAvailable)
            assertNotNull(result.access.unavailableMessage)
        }
    }

    @Test fun gatePreservesPreviousDecisionForEveryCombination() {
        for (mask in 0 until (1 shl 9)) {
            fun enabled(bit: Int) = mask and (1 shl bit) != 0
            val server = if (enabled(1)) capabilities.copy(
                capabilities = if (enabled(2)) setOf("session_delete_v1") else emptySet(),
                sessionDeletion = RemoteSessionDeletionAvailability(enabled(3), null),
            ) else null
            val desktop = if (enabled(4)) device.copy(
                capabilities = if (enabled(5)) setOf("session_delete_v1") else emptySet(),
                hasControlAccess = enabled(6),
            ) else null
            val task = session.copy(
                deletionGuard = if (enabled(7)) session.deletionGuard else null,
                controlVersion = if (enabled(8)) session.controlVersion else null,
            )
            val previous = enabled(0) && task.deletionGuard != null && task.controlVersion != null &&
                server != null && "session_delete_v1" in server.capabilities &&
                server.sessionDeletion?.available == true && desktop?.hasControlAccess == true &&
                "session_delete_v1" in desktop.capabilities
            assertEquals("mask=$mask", previous, check(enabled(0), server, desktop, task).isAvailable)
        }
    }

    @Test fun offlineDesktopAndRunningTaskDoNotBlockAnOtherwiseValidRequest() {
        for (projection in listOf(4, 5)) for (connection in listOf("online", "offline")) {
            for (status in listOf("queued", "running", "cancelling", "succeeded")) {
                assertTrue(check(server = capabilities.copy(projectionVersion = projection),
                    desktop = device.copy(connectionStatus = connection), task = session.copy(runStatus = status)).isAvailable)
            }
        }
    }

    @Test fun diagnosticsContainOnlyReasonsAndFlagsAndPersistTypedEvents() {
        val message = check(task = session.copy(deletionGuard = null)).diagnosticMessage
        assertTrue(message.contains("reason=baseline_unavailable"))
        assertTrue(message.contains("baseline_present=false"))
        assertTrue(message.contains("control_version_present=true"))
        for (sensitive in listOf(session.id, device.id, device.name, session.title, session.preview,
            session.controlVersion!!, session.deletionGuard!!.version, session.deletionGuard.runId!!)) {
            assertFalse(message.contains(sensitive))
        }
        val logs = temporary.newFolder()
        val store = FeedbackLogStore(logs, temporary.newFolder())
        store.configure("private-owner")
        for (access in RemoteSessionDeletionAccess.entries) store.record(access.diagnosticEvent)
        val output = File(logs, "events-0.log").readText()
        for (access in RemoteSessionDeletionAccess.entries) {
            assertTrue(output.contains("event=remote_deletion_${access.reason}"))
        }
        assertFalse(output.contains("private-owner"))
    }

    @Test fun everyUnavailableReasonHasChineseAndEnglishCopy() {
        for (access in RemoteSessionDeletionAccess.entries) {
            val chinese = access.unavailableMessage ?: continue
            assertEquals(chinese, L10n.source(chinese, AppLanguage.SIMPLIFIED_CHINESE))
            val english = L10n.source(chinese, AppLanguage.ENGLISH)
            assertNotEquals(chinese, english)
            assertFalse(english.isBlank())
        }
    }
}
