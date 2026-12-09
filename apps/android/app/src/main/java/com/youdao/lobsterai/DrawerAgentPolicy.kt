package com.youdao.lobsterai

internal data class DrawerAgent(val id: String, val name: String, val icon: String?, val canCreate: Boolean,
    val isMainAgent: Boolean = id == "main", val restriction: AgentRestriction? = null)

internal enum class AgentRestriction(val label: String, val message: String, val historyOnly: Boolean = false) {
    DISABLED("Agent 已停用", "当前 Agent 已在电脑端停用，请在电脑端启用后创建新任务"),
    WORKSPACE("默认工作区不可用", "默认工作区不可用，请在电脑端检查目录后重试"),
    MISSING("未设置默认工作区", "尚未配置默认工作区，请在电脑端设置后重试"),
    LOCAL("仅电脑本机 · 历史记录", "该 Agent 仅保存在电脑本机，请在电脑端「设置 → 数据与隐私 → 同步历史」中同步后新建任务", true),
    DELETED("已删除 · 历史记录", "该 Agent 已在电脑端删除，仅可查看历史任务", true),
    UNSYNCED("未同步 · 历史记录", "该 Agent 尚未同步到云端，请在电脑端「设置 → 数据与隐私 → 同步历史」中同步后重试", true);

    companion object {
        fun from(item: RemoteAgentCatalogItem): AgentRestriction? = when {
            item.canCreate -> null
            !item.enabled || item.unavailableReason == "AGENT_DISABLED" -> DISABLED
            !item.workspaceAvailable || item.unavailableReason == "WORKSPACE_UNAVAILABLE" -> WORKSPACE
            else -> MISSING
        }
    }
}

internal object DrawerAgentPolicy {
    const val PREVIEW_LIMIT = 5
    fun agentId(session: RemoteSessionSummary): String = session.agentId?.takeIf { it.isNotBlank() } ?: "main"

    /**
     * Resolves which Agent group owns [session] in the drawer.
     *
     * Explicit `agentId` always wins. When `agentId` is null/blank (for example,
     * conversations created on an unsynced/anonymous legacy desktop Agent), only
     * legacy single-agent devices ([supportsMultiAgent] == false) fall back to
     * [defaultAgentId]. On multi-agent devices, such sessions remain unattributed
     * (in "All" only) so they cannot trigger a ghost unread dot on Main Agent.
     */
    fun attributedAgentId(
        session: RemoteSessionSummary,
        defaultAgentId: String = "main",
        supportsMultiAgent: Boolean = false,
    ): String? {
        val explicit = session.agentId?.takeIf { it.isNotBlank() }
        if (explicit != null) return explicit
        return if (supportsMultiAgent) null else defaultAgentId
    }

    fun supportsMultiAgent(catalog: RemoteAgentCatalog?, device: RemoteDesktop?, server: RemoteControlCapabilities?): Boolean =
        catalog != null || (device?.protocolVersion == 1 && device.isOnline && device.remoteEnabled &&
            device.grantActive && device.hasControlAccess && "session.create" in device.capabilities &&
            server?.canSendText == true && HomeAgentPolicy.supportsAgentSelection(device, server.capabilities))

    fun directory(
        deviceId: String, catalog: RemoteAgentCatalog?, historyNames: Map<String, String>,
        sessions: List<RemoteSessionSummary>, online: Boolean, supportsMultiAgent: Boolean = catalog != null,
    ): List<DrawerAgent> {
        val agents = linkedMapOf<String, DrawerAgent>()
        val defaultAgentId = catalog?.defaultAgentId ?: "main"
        fun displayIcon(id: String) = AgentAvatarSelection.icon(deviceId, id,
            catalog?.items?.firstOrNull { it.id == id }, sessions, supportsMultiAgent)
        catalog?.items.orEmpty().forEach { item ->
            if (item.id.isNotBlank()) agents[item.id] = DrawerAgent(item.id, item.name.ifBlank { item.id }, displayIcon(item.id),
                online && catalog?.syncStatus == "ready" && item.canCreate, item.isMainAgent || item.id == catalog?.defaultAgentId)
        }
        historyNames.forEach { (id, name) ->
            if (id.isNotBlank()) agents.putIfAbsent(id, DrawerAgent(id, name.ifBlank { id }, displayIcon(id), false))
        }
        sessions.filter { it.deviceId == deviceId }.forEach { session ->
            val id = attributedAgentId(session, defaultAgentId, supportsMultiAgent) ?: return@forEach
            agents.putIfAbsent(id, DrawerAgent(id, session.agentName?.takeIf { it.isNotBlank() }
                ?: if (id == "main") "Lobster" else id, displayIcon(id), false))
        }
        if (catalog?.syncStatus != "ready") return agents.values.toList()
        val latest = sessions.filter { it.deviceId == deviceId && it.agentId != null }
            .groupBy { it.agentId }.mapValues { (_, rows) -> rows.reduceOrNull { best, next ->
                val newer = RemoteSessionReadState.compare(next.agentVersion, best.agentVersion)?.let { it > 0 }
                    ?: (best.agentVersion == null && RemoteSessionReadState.decimal(next.agentVersion) != null)
                if (newer) next else best
            } }
        return agents.values.map { agent ->
            val item = catalog.items.firstOrNull { it.id == agent.id }
            val reason = when {
                item != null -> AgentRestriction.from(item)
                latest[agent.id]?.agentState == "deleted" -> AgentRestriction.DELETED
                latest[agent.id]?.agentKind == "anonymous" -> AgentRestriction.LOCAL
                else -> AgentRestriction.UNSYNCED
            }
            agent.copy(restriction = reason)
        }
    }

    fun tasks(
        items: List<RemoteSessionSummary>, deviceId: String, agentId: String,
        defaultAgentId: String = "main", supportsMultiAgent: Boolean = false,
    ): List<RemoteSessionSummary> =
        items.filter {
            it.deviceId == deviceId && attributedAgentId(it, defaultAgentId, supportsMultiAgent) == agentId
        }.distinctBy { it.id }
}
