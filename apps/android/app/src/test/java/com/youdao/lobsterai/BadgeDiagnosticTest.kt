package com.youdao.lobsterai

import org.junit.Test
import org.junit.Rule
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder
import java.util.zip.ZipFile

class BadgeDiagnosticTest {
    @get:Rule val temporary = TemporaryFolder()
    @Test fun persistedEventsKeepOccurrenceTimeCorrelationAndAreExported() {
        val store = FeedbackLogStore(temporary.newFolder("logs"), temporary.newFolder("exports"), now = { 999 })
        store.configure("private-owner")
        store.record(BadgeDiagnostic(BadgeDiagnostic.Event.NOTIFICATION_REQUEST, 2,
            BadgeDiagnostic.Reason.FOREGROUND_UNREAD, request = 7, occurredAt = 123, elapsedNanos = 456))
        store.record(BadgeDiagnostic(BadgeDiagnostic.Event.HONOR_PROVIDER_COMPLETED, 2, request = 7, occurredAt = 124))
        ZipFile(store.export("1", 36)).use { zip ->
            val lines = zip.getInputStream(zip.getEntry("events-0.log")).bufferedReader().readText()
            assertTrue(lines.startsWith("123 event=badge_notification_request"))
            assertTrue(lines.contains("request=7 elapsed_ns=456"))
            assertTrue(lines.contains("124 event=badge_honor_provider_completed"))
            assertFalse(lines.contains("private-owner"))
        }
    }
    @Test fun loggingRemainsBoundedAndAccountSwitchDeletesOldEvents() {
        val directory = temporary.newFolder("logs")
        val store = FeedbackLogStore(directory, temporary.newFolder("exports"), fileBytes = 1024)
        store.configure("first")
        repeat(100) { store.record(BadgeDiagnostic(BadgeDiagnostic.Event.HONOR_FAILED, it,
            failure = BadgeDiagnostic.Failure.from(SecurityException("private payload")))) }
        assertTrue(directory.listFiles()!!.filter { it.name.endsWith(".log") }.size <= 4)
        assertTrue(directory.listFiles()!!.filter { it.name.endsWith(".log") }.all { it.length() <= 1024 && !it.readText().contains("private payload") })
        store.configure("second")
        assertTrue(directory.listFiles()!!.none { it.name.endsWith(".log") })
        store.configure(null)
        store.record(BadgeDiagnostic(BadgeDiagnostic.Event.HONOR_STARTED, 3))
        assertTrue(directory.listFiles()!!.none { it.name.endsWith(".log") })
    }
}
