package com.youdao.lobsterai

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class WorkspaceLoginTest {
    private fun offer(teams: String) = WorkspaceOffer.parse("temporary",
        JSONObject("""{"personal":{"userId":7},"enterprises":[$teams]}"""))

    @Test fun personalOnlyHasNoChoicesAndRejectsTeamResponses() {
        assertTrue(offer("").teams.isEmpty())
        assertTrue(matchesWorkspace(JSONObject("""{"accountMode":"personal","enterpriseId":null}"""), null))
        assertFalse(matchesWorkspace(JSONObject("""{"accountMode":"enterprise","enterpriseId":9}"""), null))
    }

    @Test fun identityMustMatchSelectionAndIdsStayExact() {
        val id = 9007199254740993L
        val row = """{"enterpriseId":$id,"enterpriseName":"QA","role":"member"}"""
        val team = offer(row).teams.single()
        assertEquals(id, team.id)
        assertFalse(team.administrator)
        assertTrue(runCatching { offer("$row,$row") }.isFailure)
        val result = JSONObject(row).put("accountMode", "enterprise")
        assertTrue(matchesWorkspace(result, id))
        assertFalse(matchesWorkspace(result, id - 1))
        assertFalse(matchesWorkspace(result.put("accountMode", "personal"), id))
    }

    @Test fun bothLoginMethodsPartitionByTeam() {
        for (origin in listOf(null, "https://example.org")) {
            val personal = LoginUser("7", "account", null, null, browserOrigin = origin)
            val team = personal.copy(enterpriseId = 20)
            assertEquals(personal.ownerId + ":enterprise:20", team.ownerId)
            assertNotEquals(team.ownerId, team.copy(enterpriseId = 21).ownerId)
            assertEquals(personal.accountOwner, team.accountOwner)
        }
    }
}
