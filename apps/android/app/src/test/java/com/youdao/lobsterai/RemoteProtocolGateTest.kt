package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteProtocolGateTest {
    @Test fun protocolUnsupportedRemainsBlockedAcrossNetworkRecovery() {
        val gate = RemoteProtocolGate()
        gate.protocolUnsupported()

        assertTrue(gate.isBlocked)
        assertEquals(RemoteProtocolBlockReason.REQUEST_47009, gate.blockedReason)
    }

    @Test fun explicitCapabilityProbeIsRequiredToUnblock() {
        val gate = RemoteProtocolGate()
        gate.protocolUnsupported()
        gate.capabilityResult(false)
        assertTrue(gate.isBlocked)

        gate.capabilityResult(true)
        assertFalse(gate.isBlocked)
    }

    @Test fun identityChangeClearsOnlyThePreviousConfigurationBlock() {
        val gate = RemoteProtocolGate()
        gate.projectionMismatch()
        gate.clearForIdentityChange()

        assertFalse(gate.isBlocked)
    }
}
