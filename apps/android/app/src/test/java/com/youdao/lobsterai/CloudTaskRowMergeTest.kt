package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CloudTaskRowMergeTest {
    private fun row(version: String, runId: String, status: String? = null) =
        JSONObject().put("version", version).put("latestRunId", runId).apply {
            if (status != null) put("run", JSONObject().put("runId", runId).put("status", status))
        }

    @Test fun omittedRunCannotReviveOldLoadingAndExplicitNullClearsTheRun() {
        val legacy = row("3", "r")
        assertFalse(mergeCloudTaskRow(legacy, row("2", "r", "running")).has("run"))
        val none = row("3", "r").put("run", JSONObject.NULL)
        assertTrue(mergeCloudTaskRow(none, row("2", "r", "succeeded")).isNull("run"))
    }

    @Test fun terminalStateSurvivesStaleActivityButNextRunAndListMetadataArePreserved() {
        for (status in listOf("succeeded", "failed", "cancelled")) {
            val terminal = row("5", "first", status)
            val listed = row("5", "first", "running").put("preview", "new preview")
            val merged = mergeCloudTaskRow(listed, terminal)
            assertEquals(status, merged.getJSONObject("run").getString("status"))
            assertEquals("new preview", merged.getString("preview"))
            assertEquals("running", listed.getJSONObject("run").getString("status"))
            assertEquals(status, mergeCloudTaskRow(row("5", "first"), terminal).getJSONObject("run").getString("status"))
            val next = row("6", "second", "queued")
            for (winner in listOf(mergeCloudTaskRow(next, terminal), mergeCloudTaskRow(terminal, next))) {
                assertEquals("second", winner.getJSONObject("run").getString("runId"))
                assertEquals("queued", winner.getJSONObject("run").getString("status"))
            }
        }
    }
}
