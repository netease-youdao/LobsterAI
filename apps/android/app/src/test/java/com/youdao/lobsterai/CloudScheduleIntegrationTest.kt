package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class CloudScheduleIntegrationTest {
    @Test fun oldServersNeverReceiveTimeZoneAndOffsetsAreNotZoneNames() {
        val features = cloudObject("scheduledTasks" to true)
        val policy = cloudObject("supportsDialogInterpretation" to true)
        val caps = cloudObject("features" to features, "schedulePolicy" to policy)
        assertTrue(caps.offersSchedules)
        assertFalse(caps.offersScheduleAgent)
        assertNull(caps.scheduleTimeZone("standard", "Asia/Shanghai"))
        policy.put("supportsAgentTools", true)
        assertEquals("Asia/Shanghai", caps.scheduleTimeZone("standard", "Asia/Shanghai"))
        assertEquals("UTC", caps.scheduleTimeZone("standard", "GMT"))
        assertNull(caps.scheduleTimeZone("standard", "GMT+08:00"))
        assertNull(caps.scheduleTimeZone("standard", "not/a/zone"))
        assertNull(caps.scheduleTimeZone("file_processing", "UTC"))
        features.put("scheduledTasks", false)
        assertFalse(caps.offersSchedules)
        assertNull(caps.scheduleTimeZone("standard", "UTC"))
    }

    @Test fun scheduleOriginSurvivesRenamesAndFollowupsEvenWhenOlderServersOmitFlags() {
        val automatic = cloudObject("id" to "task", "version" to "2", "run" to cloudObject("runId" to "run_sch_first"))
        val later = cloudObject("id" to "task", "title" to "new", "version" to "3", "latestRunId" to "run_normal")
        assertTrue(automatic.isScheduledTask())
        assertFalse(later.isScheduledTask())
        assertTrue(mergeCloudTaskRow(later, automatic).isScheduledTask())
        assertTrue(mergeCloudTaskRow(automatic, later).isScheduledTask())
        assertFalse(later.has("isScheduledTask"))
        later.put("isScheduledTask", false)
        assertFalse(mergeCloudTaskRow(later, automatic).isScheduledTask())
        assertFalse(automatic.put("isScheduledTask", false).isScheduledTask())
        assertTrue(later.put("isScheduledTask", true).isScheduledTask())
    }

    @Test fun resultJumpSeeksTheAnswerForThatOccurrenceOnly() {
        fun row(section: String, run: String, role: String? = null) = CloudTimelineRow(section, run,
            cloudObject("runId" to run, "role" to role))
        val rows = listOf(row("messages", "first", "user"), row("messages", "first", "assistant"),
            row("artifacts", "first"), row("messages", "other", "assistant"), row("questions", "waiting"))
        assertEquals(1, rows.scheduledResultIndex("first"))
        assertEquals(4, rows.scheduledResultIndex("waiting"))
        assertEquals(-1, rows.scheduledResultIndex("absent"))
    }
}
