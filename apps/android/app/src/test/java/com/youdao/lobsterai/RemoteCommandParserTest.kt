package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class RemoteCommandParserTest {
    @Test fun partialExecutionTargetIsAcceptedForLegacyReceipts() {
        val target = RemoteCommandParser.executionTarget(null, null, null)

        assertNotNull(target)
        assertNull(target.agentId)
        assertNull(target.agentVersion)
        assertNull(target.workspaceId)
    }

    @Test fun completeExecutionTargetIsPreserved() {
        val target = RemoteCommandParser.executionTarget("main", "7", "w1")

        assertEquals("main", target.agentId)
        assertEquals("7", target.agentVersion)
        assertEquals("w1", target.workspaceId)
    }
}
