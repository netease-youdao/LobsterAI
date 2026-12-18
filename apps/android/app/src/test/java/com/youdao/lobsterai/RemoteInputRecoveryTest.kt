package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Test

class RemoteInputRecoveryTest {
    private val input = RemoteUploadInput("a.txt", "text/plain", "hello".toByteArray(), false)

    @Test fun uploadIdentityIsStableAcrossCheckpoints() {
        val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
            "hello", listOf(input), listOf("upload-fixed"))
        val created = RemoteInputRecoveryReducer.asset(staged, 0, "asset-a", "1", 3)
        val checkpoint = RemoteInputRecoveryReducer.completedPart(created, 0, 1)

        assertEquals("upload-fixed", checkpoint.attachments.single().uploadRequestId)
        assertEquals(setOf(1), checkpoint.attachments.single().completedParts)
        assertEquals(setOf(2, 3), RemoteInputRecoveryReducer.partsMissingOnServer(checkpoint, 0, setOf(1)))
    }

    @Test fun readyRecoveryNeverAutomaticallyStartsATask() {
        val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "send_message", "session-a",
            "hello", emptyList())
        val ready = RemoteInputRecoveryReducer.preparation(staged,
            RemotePreparationReceipt("prep-a", "ready", "2", "digest", null, "2099-01-01T00:00:00Z"))

        assertEquals(RemoteInputRecoveryStage.READY, ready.stage)
        assertFalse(RemoteInputRecoveryReducer.mayAutomaticallySubmit(ready))
    }

    @Test fun preparationIdentityIsSavedBeforeTheNetworkResult() {
        val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
            "hello", emptyList())
        val preparing = RemoteInputRecoveryReducer.preparing(staged, "preparation-fixed")

        assertEquals("preparation-fixed", preparing.preparationId)
        assertEquals(RemoteInputRecoveryStage.PREPARING, preparing.stage)
    }

    @Test fun recordsRemainOwnerAndScopeIsolated() {
        val first = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
            "hello", listOf(input), listOf("upload-a"))
        val second = RemoteInputRecoveryReducer.staged("owner-b", "device-a", "draft-a", "create_session", null,
            "hello", listOf(input), listOf("upload-a"))

        assertNotEquals(first.owner, second.owner)
        assertEquals(first.draftId, second.draftId)
    }

    private fun savedCommand(): RemoteInputRecoveryRecord {
        val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
            "hello", emptyList())
        val ready = RemoteInputRecoveryReducer.preparation(staged,
            RemotePreparationReceipt("prep-a", "ready", "2", "digest", null, "2099-01-01T00:00:00Z"))
        return RemoteInputRecoveryReducer.commandSaved(ready, "command-a", "original-request")
    }

    @Test fun latePreparationReceiptsCannotReopenSavedCommand() {
        val saved = savedCommand()
        for (status in listOf("preparing", "ready", "bound", "failed", "cancelled", "expired", "invalidated")) {
            val receipt = RemotePreparationReceipt("prep-a", status, "3", "digest", null, "2099-01-01T00:00:00Z")
            assertEquals(saved, RemoteInputRecoveryReducer.preparation(saved, receipt))
        }
    }

    @Test fun identicalCommandCheckpointIsRetrySafe() {
        val saved = savedCommand()
        assertEquals(saved, RemoteInputRecoveryReducer.commandSaved(saved, "command-a", "original-request"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun lateReadyCannotBindAnotherCommand() {
        val lateReady = RemoteInputRecoveryReducer.preparation(savedCommand(),
            RemotePreparationReceipt("prep-a", "ready", "2", "digest", null, "2099-01-01T00:00:00Z"))
        RemoteInputRecoveryReducer.commandSaved(lateReady, "command-b", "another-request")
    }

    @Test(expected = IllegalArgumentException::class)
    fun retryCannotChangeOriginalCommandBody() {
        RemoteInputRecoveryReducer.commandSaved(savedCommand(), "command-a", "changed-request")
    }

    @Test(expected = IllegalArgumentException::class)
    fun savedCommandCannotRestartPreparation() {
        RemoteInputRecoveryReducer.preparing(savedCommand(), "prep-a")
    }

    @Test fun preparationRetryBeforeCommandPreservesDraftAndAttachments() {
        for (purpose in listOf("create_session", "send_message")) {
            val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", purpose,
                if (purpose == "send_message") "session-a" else null, "hello", listOf(input), listOf("upload-a"))
            val uploading = RemoteInputRecoveryReducer.completedPart(
                RemoteInputRecoveryReducer.asset(staged, 0, "asset-a", "1", 1), 0, 1)
            val first = RemoteInputRecoveryReducer.preparing(uploading, "prep-a")
            val retry = RemoteInputRecoveryReducer.preparing(first, "prep-a")
            assertEquals(first, retry)
            val ready = RemoteInputRecoveryReducer.preparation(retry,
                RemotePreparationReceipt("prep-a", "ready", "2", "digest", null, "2099-01-01T00:00:00Z"))
            val saved = RemoteInputRecoveryReducer.commandSaved(ready, "command-a", "original-request")
            assertEquals(staged.fixedText, saved.fixedText)
            assertEquals(staged.sessionId, saved.sessionId)
            assertEquals(uploading.attachments, saved.attachments)
            assertEquals(RemoteInputRecoveryStage.COMMAND_SAVED, saved.stage)
        }
    }

    @Test fun preparationFailureBeforeCommandStillBecomesTerminal() {
        for (status in listOf("failed", "cancelled", "expired", "invalidated")) {
            val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
                "hello", emptyList())
            val failed = RemoteInputRecoveryReducer.preparation(staged,
                RemotePreparationReceipt("prep-a", status, "2", null, null, "2099-01-01T00:00:00Z"))
            assertEquals(RemoteInputRecoveryStage.TERMINAL, failed.stage)
            assertEquals("hello", failed.fixedText)
        }
    }

    @Test(expected = IllegalArgumentException::class)
    fun invalidPartCheckpointIsRejected() {
        val staged = RemoteInputRecoveryReducer.staged("owner-a", "device-a", "draft-a", "create_session", null,
            "hello", listOf(input), listOf("upload-a"))
        val created = RemoteInputRecoveryReducer.asset(staged, 0, "asset-a", null, 2)
        RemoteInputRecoveryReducer.completedPart(created, 0, 3)
    }
}
