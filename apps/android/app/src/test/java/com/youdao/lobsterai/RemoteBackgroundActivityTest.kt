package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteBackgroundActivityTest {
    private fun session(id: String = "s", status: String = "running", version: String = "1") =
        RemoteSessionSummary(id, "d", "Desktop", "Task", "", "", status, runId = "r",
            runStatusVersion = version, controlVersion = "2", latestSeq = "10", runPresence = RemoteRunPresence.PRESENT)
    private fun result(status: String = "applied", runId: String? = "r") =
        RemoteCommandResult("cmd", status, "2", null, "s", runId)

    @Test fun matchingVersionedRunRepairsExplicitNullWithoutAnExtraCommand() {
        val state = RemoteBackgroundActivity()
        val reads = RemoteSessionReadState(java.time.Instant.EPOCH)
        val missing = session().copy(runId = null, runStatus = null, runStatusVersion = null,
            runPresence = RemoteRunPresence.EXPLICIT_NULL, localStatus = "running")
        val done = session(status = "succeeded", version = "2")
        state.submitted("cmd", "d", "s", "2")
        state.command(result())
        state.observe(listOf(missing, done.copy(runId = "unrelated"), done.copy(runStatusVersion = null)))
        assertTrue(state.hasWork.value)
        assertNull(state.drawerActivity.value["s"]?.session?.runId)
        reads.observe(missing)
        repeat(3) {
            state.observe(listOf(done, missing))
            reads.observe(done)
            reads.observe(missing)
            assertFalse(state.hasWork.value)
            assertTrue(state.pendingCommands().isEmpty())
            assertEquals(done, state.drawerActivity.value["s"]?.session)
            assertEquals("r", reads.entries["s"]?.runId)
            assertEquals(setOf("s"), reads.unreadIDs)
        }
    }

    @Test fun repeatedReceiptDoesNotExtendDisplayAndEnrichedReceiptIsAccepted() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", "s", "1")
        val queued = result("queued", runId = null)
        state.command(queued, 1000)
        state.command(queued, 601000)
        assertFalse(RemoteDrawerActivity.isPendingLoading(state.pendingExecutionUpdatedAt.value["s"], 601000))
        state.command(queued.copy(runId = "r"), 601001)
        assertEquals("r", state.pendingCommands().single().result?.runId)
        assertEquals(601001L, state.pendingExecutionUpdatedAt.value["s"])
    }

    @Test fun lateReceiptReleasesOnlyItsCommandAndForgetClearsObservedRuns() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", "s", "1")
        state.observe(listOf(session(status = "succeeded")))
        state.submitted("next", "d", "s", "2")
        state.observe(listOf(session().copy(runId = "r2", controlVersion = "3")))
        state.command(result())
        assertEquals(listOf("next"), state.pendingCommands().map { it.id })
        assertEquals("r2", state.running().single().runId)
        state.forget(deviceId = "d")
        state.submitted("cmd", "d", "s", "1")
        state.observe(listOf(session().copy(runId = "r2")))
        state.command(result())
        assertEquals("cmd", state.pendingCommands().single().id)
    }

    @Test fun appliedReceiptCanAcquireRunIdWithoutVersionChange() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", "s", "2")
        state.observe(listOf(session(status = "timed_out")))
        state.command(result(runId = null))
        assertTrue(state.hasWork.value)
        state.command(result())
        state.observe(listOf(session()))
        assertFalse(state.hasWork.value)
        assertEquals("timed_out", state.drawerActivity.value.getValue("s").session.runStatus)
    }

    @Test fun projectedUserTurnResolvesAcceptedCommandWithoutFinalReceipt() {
        val state = RemoteBackgroundActivity()
        val finished = session(status = "succeeded")
        state.submitted("cmd", "d", "s", "1")
        state.command(result("accepted", runId = null))
        state.submitted("next", "d", "s", "2")
        state.observe(listOf(finished))
        val message = RemoteMessageItem("m", "1", "1", "user", "", false, runId = "r", commandId = "cmd")
        state.observeProjectedCommands(finished, listOf(message.copy(isReference = true), message.copy(runId = "other")))
        assertEquals(2, state.pendingCommands().size)
        state.observeProjectedCommands(finished, listOf(message))
        assertEquals("next", state.pendingCommands().single().id)
        state.command(result("received").copy(id = "next", runId = "r2"))
        state.observe(listOf(finished.copy(runId = "r2", controlVersion = "3")))
        assertFalse(state.hasWork.value)
    }

    @Test fun preparationKeepsWindowUntilCommandOrFailure() {
        val state = RemoteBackgroundActivity()
        state.preparing(true)
        assertTrue(state.hasWork.value)
        state.submitted("cmd", "d", null, null)
        state.preparing(false)
        assertTrue(state.hasWork.value)
        state.abandon("cmd")
        assertFalse(state.hasWork.value)
        state.preparing(true)
        state.forget()
        assertFalse(state.hasWork.value)
    }
    @Test fun equalVersionReceiptCannotRegressAppliedCommand() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", "s", "1")
        state.command(result())
        state.command(result(status = "queued"))
        assertEquals("applied", state.pendingCommands().single().result?.status)
        state.observe(listOf(session(status = "succeeded")))
        assertFalse(state.hasWork.value)
    }
    @Test fun legacyCreateReleasesPendingWhenTerminalSummaryHasNoRun() {
        for (presence in listOf(RemoteRunPresence.EXPLICIT_NULL, RemoteRunPresence.MISSING)) {
            for (status in listOf("completed", "error")) {
                val state = RemoteBackgroundActivity()
                state.submitted("cmd", "d", null, null)
                state.command(result(runId = null))
                val done = session().copy(runId = null, runStatus = null, runStatusVersion = null,
                    localStatus = status, runPresence = presence)
                assertEquals(setOf("s"), state.locallyCreatedSessionIds(listOf(done)))
                assertTrue(state.locallyCreatedSessionIds(listOf(done.copy(deviceId = "other"))).isEmpty())
                state.observe(listOf(done.copy(localStatus = "syncing")))
                assertTrue(state.hasWork.value)
                state.observe(listOf(done))
                assertTrue(state.pendingExecutionUpdatedAt.value.isEmpty())
                assertFalse(state.hasWork.value)
            }
        }
    }

    @Test fun fullRunSupersedesLegacySummaryAtSameWatermark() {
        val activity = RemoteBackgroundActivity()
        val reads = RemoteSessionReadState(java.time.Instant.EPOCH)
        val running = session()
        val legacy = running.copy(runId = null, runStatus = null, runStatusVersion = null,
            localStatus = "completed", runPresence = RemoteRunPresence.MISSING)
        activity.observe(listOf(legacy, running))
        reads.observe(legacy, locallyCreated = true)
        reads.observe(running)
        assertTrue(activity.hasWork.value)
        assertTrue(reads.unreadIDs.isEmpty())

        val incomplete = legacy.copy(latestSeq = "11")
        activity.observe(listOf(incomplete))
        reads.observe(incomplete)
        assertEquals("r", activity.running().single().runId)
        assertTrue(reads.unreadIDs.isEmpty())
    }

    @Test fun legacyCreateReceiptWaitsForObservedRun() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", null, null)
        state.command(result(runId = null))
        assertTrue(state.hasWork.value)
        state.observe(listOf(session(status = "succeeded")))
        assertFalse(state.hasWork.value)
    }
    @Test fun idleAndUnrelatedPagesDoNotKeepOrLoseWork() {
        val state = RemoteBackgroundActivity()
        assertFalse(state.hasWork.value)
        state.observe(listOf(session()))
        state.observe(emptyList())
        state.observe(listOf(session("other", "succeeded")))
        assertEquals(listOf("s"), state.running().map { it.id })
        state.observe(listOf(session(status = "succeeded", version = "2")))
        assertFalse(state.hasWork.value)
    }
    @Test fun allTasksMustFinishIncludingReconcilingAndWaiting() {
        val state = RemoteBackgroundActivity()
        val statuses = listOf("queued", "running", "cancelling", "reconciling", "waiting_approval", "waiting_local")
        state.observe(statuses.map { session(it, it) })
        statuses.forEachIndexed { index, id ->
            state.observe(listOf(session(id, "failed", "2")))
            assertEquals(index != statuses.lastIndex, state.hasWork.value)
        }
    }
    @Test fun staleSnapshotsCannotFinishOrResurrectTasks() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session(version = "3")))
        state.observe(listOf(session(status = "succeeded", version = "2")))
        assertTrue(state.hasWork.value)
        state.observe(listOf(session(status = "succeeded", version = "4")))
        state.observe(listOf(session(version = "4")))
        assertFalse(state.hasWork.value)
        state.observe(listOf(session(version = "5").copy(controlVersion = "3", latestSeq = "11")))
        assertFalse(state.hasWork.value)
        state.observe(listOf(session(version = "5").copy(controlVersion = "1")))
        assertFalse(state.hasWork.value)
    }
    @Test fun missingWatermarksOrOldRunCannotFinishCurrentWork() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session()))
        state.observe(listOf(session(status = "succeeded", version = "2").copy(controlVersion = null)))
        state.observe(listOf(session(status = "succeeded", version = "2").copy(runId = "old")))
        state.observe(listOf(session(status = "succeeded", version = "2").copy(deviceId = "other")))
        assertTrue(state.hasWork.value)
    }
    @Test fun partialObservationsCannotFinishTasks() {
        val state = RemoteBackgroundActivity()
        state.observe(listOf(session()))
        state.observe(listOf(session(status = "succeeded", version = "2").copy(runPresence = RemoteRunPresence.MISSING)))
        assertTrue(state.hasWork.value)
    }
    @Test fun appliedCommandWaitsForActualRunAndThenCompletion() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", null, null)
        state.command(result())
        assertTrue(state.hasWork.value)
        assertEquals(1, state.pendingCommands().size)
        state.observe(listOf(session().copy(runId = "old")))
        assertEquals(1, state.pendingCommands().size)
        state.observe(listOf(session(version = "2").copy(controlVersion = "3")))
        assertTrue(state.pendingCommands().isEmpty())
        assertTrue(state.hasWork.value)
        state.observe(listOf(session(status = "succeeded", version = "3").copy(controlVersion = "3")))
        assertFalse(state.hasWork.value)
    }
    @Test fun failedCommandAndRevocationReleaseWork() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", null, null)
        state.command(result("rejected"))
        assertFalse(state.hasWork.value)
        state.submitted("cmd2", "d", null, null)
        state.observe(listOf(session()))
        state.forget(deviceId = "d")
        assertFalse(state.hasWork.value)
        state.observe(listOf(session()))
        state.forget()
        assertFalse(state.hasWork.value)
    }
    @Test fun legacyAppliedCommandNeedsNewerControlVersion() {
        val state = RemoteBackgroundActivity()
        state.submitted("cmd", "d", "s", "2")
        state.observe(listOf(session(status = "succeeded")))
        state.command(result(runId = null))
        assertTrue(state.hasWork.value)
        state.observe(listOf(session(status = "succeeded", version = "2").copy(controlVersion = "3")))
        assertFalse(state.hasWork.value)
    }
}
