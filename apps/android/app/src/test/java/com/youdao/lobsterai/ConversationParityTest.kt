package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class ConversationParityTest {
    @Test fun prioritizesReferencedDeliverablesAndKeepsASoleDraftVisible() {
        fun split(names: List<String>, body: String = "") = ConversationDeliverables.partition(names, body) { it }
        val files = listOf("outline.md", "report.pdf", "index.html", "other.html")
        assertEquals(listOf("report.pdf", "index.html") to listOf("outline.md", "other.html"), split(files))
        assertEquals(listOf("other.html") to files.dropLast(1), split(files, "See [page](./other.html)"))
        assertEquals(listOf("outline.md") to emptyList<String>(), split(listOf("outline.md")))
        assertFalse(inlineDeliverable("report.svg", "image/svg+xml", 140))
        assertFalse(inlineDeliverable("a.png", "image/png", 10_485_761))
        assertTrue(inlineDeliverable("a.jpg", null, 10_485_760))
    }

    @Test fun resolvesFilesAndLocalServicesIndependentlyOfExternalLinks() {
        val names = listOf("报告 1.pdf", "a+b.txt")
        assertEquals(ConversationLink.File(0), conversationLink("file:///tmp/%E6%8A%A5%E5%91%8A%201.pdf", names))
        assertEquals(ConversationLink.File(1), conversationLink("C:\\tmp\\a+b.txt", names))
        assertEquals(ConversationLink.Desktop, conversationLink("./missing.csv", names))
        assertEquals(ConversationLink.CopyAddress, conversationLink("https://computer.local:8443/", names))
        assertEquals(ConversationLink.External, conversationLink("https://example.org/a+b.txt", names))
        assertEquals(ConversationLink.Blocked, conversationLink("javascript:alert(1)", names))
    }

    @Test fun duplicateLinesAreHiddenOnlyWhenTheReplyContainsProse() {
        val file = "[report.xlsx](file:///tmp/report.xlsx)"
        val names = listOf("report.xlsx")
        assertEquals("Done.", trimDeliverableLinks("Done.\n\n" + file, names))
        assertEquals(file, trimDeliverableLinks(file, names))
        val fence = "```md\n" + file + "\n```"
        assertEquals(fence, trimDeliverableLinks(fence, names))
    }

    @Test fun mediaConfirmationHandlesBothLanguagesAndPreservesOrdinaryQuestions() {
        val option = RemoteQuestionOption("Generate", null)
        val item = RemoteQuestionItem("media_confirm_video", "", "90 credits\n\nModel: A\nWith audio\n\nDescription: beach\n\nsecond shot", listOf(option), false, false, false)
        val video = requireNotNull(MediaConfirmation.from(listOf(item)))
        assertEquals("90 credits", video.cost)
        assertEquals(listOf("Model: A", "With audio"), video.specs)
        assertEquals("beach\n\nsecond shot", video.prompt)
        val image = requireNotNull(MediaConfirmation.from(listOf(item.copy(id = "media_confirm_image", question = "价格已更新\n\n22 积分"))))
        assertFalse(image.video)
        assertEquals("价格已更新", image.body)
        assertEquals("22 积分", image.cost)
        assertNull(MediaConfirmation.from(listOf(item.copy(id = "q"))))
        assertNull(MediaConfirmation.from(listOf(item, item)))
    }

    @Test fun syncOnlyUsesAdvertisedCommandCapabilities() {
        val desktop = RemoteDesktop("id", "Desktop", null, null, "online", null, true, true, true, capabilities = setOf("session.read"))
        assertNull(desktopReadNotice(desktop, null))
        assertNotNull(desktopReadNotice(desktop.copy(connectionStatus = "offline"), null))
        assertNull(desktopReadNotice(desktop.copy(connectionStatus = "offline"), 47009))
        assertEquals("电脑已移除", desktopReadNotice(desktop.copy(blockReason = "DEVICE_RETIRED"), null)?.first)
        assertTrue(desktop.isSyncOnly)
        assertFalse(desktop.copy(remoteEnabled = false).isSyncOnly)
        for (command in listOf("session.create", "session.continue", "run.cancel", "approval.respond", "question_response_v1")) {
            assertFalse(desktop.copy(capabilities = desktop.capabilities + command).isSyncOnly)
        }
    }
    @Test fun offlineDetailRecoversOnReconnectOnlyWhenTheSelectedSessionNeedsARead() {
        val online = RemoteDesktop("d", "Mac", null, null, "online", null, true, true, true, capabilities = setOf("session.read"))
        val offline = online.copy(connectionStatus = "offline")
        assertTrue(shouldRecoverDesktopRead(offline, online, null, true))
        assertTrue(shouldRecoverDesktopRead(online, online, 47001, true))
        assertFalse(shouldRecoverDesktopRead(offline, online, null, false))
        assertFalse(shouldRecoverDesktopRead(offline, offline, 47001, true))
        assertFalse(shouldRecoverDesktopRead(offline, null, 47001, true))
        assertFalse(shouldRecoverDesktopRead(online, online, null, true))
    }
}
