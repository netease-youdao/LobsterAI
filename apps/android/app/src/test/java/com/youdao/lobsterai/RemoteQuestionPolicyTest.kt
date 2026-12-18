package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class RemoteQuestionPolicyTest {
    private fun question(version: String = "1", status: String = "pending") = RemoteQuestion(
        id = "form", runId = "run", version = version, operationDigest = "a".repeat(64),
        title = "Choose", status = status, expiresAt = "2099-01-01T00:00:00Z",
        remoteAllowed = true, requiresLocalAction = false, allowCancel = true,
        items = listOf(RemoteQuestionItem(
            "q0", "Task", "What next?",
            listOf(RemoteQuestionOption("A", null), RemoteQuestionOption("B", "second")),
            multiSelect = false, isOther = true, allowSkip = false,
        )),
        resolution = RemoteQuestionResolution("idle", null, null, null),
    )

    private val desktop = RemoteDesktop(
        "desktop", "Mac", null, null, "online", null, true, true, true, true,
        capabilities = setOf("question_response_v1"),
    )

    @Test fun validatesAnswersUsingQuestionIdsAndOriginalLabels() {
        assertTrue(question().accepts("answer", mapOf("q0" to listOf("A"))))
        assertTrue(question().accepts("answer", mapOf("q0" to listOf("custom"))))
        assertFalse(question().accepts("answer", mapOf("What next?" to listOf("A"))))
        assertFalse(question().accepts("answer", mapOf("q0" to listOf("A", "B"))))
        assertTrue(question().accepts("cancel", emptyMap()))
    }

    @Test fun eightOptionsAndOtherRoundTripWithoutTruncation() {
        val labels = ('A'..'H').map { it.toString() }
        val item = question().items.single().copy(
            options = labels.map { RemoteQuestionOption(it, null) }, multiSelect = true)
        val form = question().copy(items = listOf(item))
        val answers = item.answerValues(labels.reversed().toSet(), "custom")
        assertEquals(labels + "custom", answers)
        assertTrue(form.accepts("answer", mapOf(item.id to answers)))
        assertFalse(item.accepts(answers + "another custom"))
        val single = item.copy(multiSelect = false)
        assertEquals(listOf("H"), single.answerValues(setOf("H"), null))
        assertFalse(single.accepts(listOf("A", "H")))
    }

    @Test fun responseRequiresProjectionCapabilityRunAndLiveDesktop() {
        assertTrue(RemoteQuestionPolicy.canRespond(
            question(), setOf("question_response_v1"), 5, desktop, "run", "waiting_local", false,
            Instant.parse("2026-01-01T00:00:00Z"),
        ))
        assertFalse(RemoteQuestionPolicy.canRespond(
            question(), setOf("question_response_v1"), 4, desktop, "run", "waiting_local", false,
        ))
        assertFalse(RemoteQuestionPolicy.canRespond(
            question(), setOf("question_response_v1"), 5, desktop.copy(connectionStatus = "offline"),
            "run", "waiting_local", false,
        ))
        assertFalse(RemoteQuestionPolicy.canRespond(
            question(), setOf("question_response_v1"), 5, desktop, "run", "succeeded", false,
        ))
    }

    @Test fun incompleteDecisionsAndSubmittedAnswersHaveDistinctLabels() {
        val capabilities = RemoteControlCapabilities(true, 4000, 5, setOf("question_response_v1"))
        val now = Instant.parse("2026-12-04T10:00:00Z")
        assertEquals("问题状态正在同步，可在电脑上回答",
            RemoteQuestionPolicy.statusLabel(question(), false, now, capabilities, desktop, false))
        assertEquals("正在核对处理结果",
            RemoteQuestionPolicy.statusLabel(question(), true, now, capabilities, desktop, false))
    }

    @Test fun terminalQuestionCannotBeReplacedByNewerPendingState() {
        val terminal = question(version = "2", status = "answered").copy(
            resolution = RemoteQuestionResolution("finished", "mobile", "2026-01-01T00:00:00Z",
                mapOf("q0" to listOf("A"))),
        )
        assertTrue(RemoteQuestionPolicy.merge(listOf(terminal), listOf(question(version = "3")))
            .single().status == "answered")
    }
}
