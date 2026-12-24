package com.youdao.lobsterai

import org.json.JSONObject

internal data class WorkspaceTeam(val id: Long, val name: String, val administrator: Boolean) {
    companion object {
        fun parse(data: JSONObject): WorkspaceTeam {
            val id = data.get("enterpriseId").toString().toLong()
            require(id > 0)
            val name = (data.opt("enterpriseName") as? String)?.trim()?.takeIf { it.isNotEmpty() }
                ?: (data.opt("enterpriseCode") as? String)?.takeIf { it.isNotBlank() } ?: id.toString()
            return WorkspaceTeam(id, name, data.getString("role") == "super_admin")
        }
    }
}

internal fun matchesWorkspace(data: JSONObject, team: Long?): Boolean =
    if (team == null) data.optString("accountMode") == "personal" && data.isNull("enterpriseId")
    else data.optString("accountMode") == "enterprise" && data.opt("enterpriseId")?.toString() == team.toString()

// Authorization codes are single use and never included in saved UI state or logs.
internal class WorkspaceOffer(val code: String, val userId: String, val teams: List<WorkspaceTeam>) {
    companion object {
        fun parse(code: String, data: JSONObject): WorkspaceOffer {
            val user = data.getJSONObject("personal").get("userId").toString().toLong()
            val list = data.getJSONArray("enterprises")
            val teams = List(list.length()) { WorkspaceTeam.parse(list.getJSONObject(it)) }
            require(user > 0 && teams.distinctBy { it.id }.size == teams.size)
            return WorkspaceOffer(code, user.toString(), teams)
        }
    }
}

internal enum class WorkspaceStage { LOADING, CHOOSING, ENTERING, FAILED }
