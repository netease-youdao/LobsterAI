package com.youdao.lobsterai

import org.json.JSONArray
import org.json.JSONObject

/** Bad optional metadata on one row must not erase the other agents or the server cursor. */
internal object RemoteCatalogRows {
    // Incomplete data can display readable rows, but it cannot prove removal or
    // authorize new tasks. Never reconcile it as a complete directory.
    fun agents(data: JSONObject, parse: (JSONObject) -> RemoteAgentCatalogItem): RemoteAgentCatalog {
        val rows = data.optJSONArray("items")
        val items = (0 until (rows?.length() ?: 0)).mapNotNull { index ->
            val row = rows?.optJSONObject(index) ?: return@mapNotNull null
            if (row.opt("agentId") !is String) return@mapNotNull null
            runCatching { parse(row) }.getOrNull()
        }.distinctBy { it.id }
        val complete = rows != null && items.size == rows.length()
        return RemoteAgentCatalog(
            (data.opt("defaultAgentId") as? String)?.takeIf(String::isNotBlank) ?: "main",
            if (complete) data.optString("syncStatus", "pending") else "partial", items)
    }

    fun visible(items: List<RemoteSessionSummary>, hidden: Set<String>, devices: List<RemoteDesktop>?): List<RemoteSessionSummary> {
        val readable = devices?.filter { it.hasReadAccess }?.mapTo(mutableSetOf()) { it.id }
        return items.filter { it.id !in hidden && (readable == null || it.deviceId in readable) }
    }

    fun decode(rows: JSONArray, device: String?, agent: String?,
               accepted: JSONArray? = null, parse: (JSONObject) -> RemoteSessionSummary): List<RemoteSessionSummary> =
        (0 until rows.length()).mapNotNull { index ->
            val row = rows.optJSONObject(index) ?: return@mapNotNull null
            if (row.opt("sessionId") !is String || row.opt("deviceId") !is String) return@mapNotNull null
            val session = runCatching { parse(row) }.getOrNull() ?: return@mapNotNull null
            session.takeIf { (device == null || device == it.deviceId) &&
                (agent == null || agent == (it.agentId ?: "main")) }?.also { accepted?.put(row) }
        }
}
