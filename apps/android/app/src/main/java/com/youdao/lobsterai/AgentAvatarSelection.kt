package com.youdao.lobsterai

/** Presentation only. A null icon on the newest Agent is an explicit default avatar. */
internal object AgentAvatarSelection {
    fun icon(deviceId: String, agentId: String, catalog: RemoteAgentCatalogItem?,
             sessions: List<RemoteSessionSummary>, supportsMultiAgent: Boolean = catalog != null): String? {
        val item = catalog?.takeIf { it.id == agentId }
        var version = item?.version
        var icon = item?.icon
        var selected = item != null
        sessions.filter {
            it.deviceId == deviceId && DrawerAgentPolicy.attributedAgentId(it, supportsMultiAgent = supportsMultiAgent) == agentId
        }.forEach { session ->
            val order = RemoteSessionReadState.compare(session.agentVersion, version)
            val upgradesLegacy = version == null && RemoteSessionReadState.decimal(session.agentVersion) != null
            if (selected && !upgradesLegacy && (order ?: 0) <= 0) return@forEach
            version = session.agentVersion
            icon = session.agentIcon
            selected = true
        }
        return icon
    }
}
