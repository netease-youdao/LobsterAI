package com.youdao.lobsterai

internal data class HomeActiveAgent(
    val id: String,
    val name: String,
    val icon: String?,
    val isMain: Boolean,
    val canCreate: Boolean,
)

/** Draft selection is independent of temporary catalog availability. */
internal object HomeAgentPolicy {
    private val requiredAgentSelectionCapabilities = setOf(
        "session_agent_v1",
        "agent_catalog_v1",
        "agent_selection_v1",
    )

    fun restored(saved: String?): String? = saved?.takeIf { it.isNotBlank() }
    fun switched(previousDevice: String?, nextDevice: String?): Boolean =
        previousDevice != null && previousDevice != nextDevice

    fun resolveActiveAgent(
        deviceId: String?,
        selectedAgentId: String?,
        catalog: RemoteAgentCatalog?,
        drawerAgents: List<DrawerAgent>,
        sessions: List<RemoteSessionSummary>,
        supportsMultiAgent: Boolean = catalog != null,
    ): HomeActiveAgent {
        if (deviceId == null) {
            return HomeActiveAgent(
                id = "main",
                name = agentDisplayName("main", "", main = true),
                icon = null,
                isMain = true,
                canCreate = true,
            )
        }
        val defaultId = catalog?.defaultAgentId?.takeIf { it.isNotBlank() } ?: "main"
        val agentId = selectedAgentId?.takeIf { it.isNotBlank() } ?: defaultId
        val item = catalog?.items?.firstOrNull { it.id == agentId }
        val rawName = item?.name ?: drawerAgents.firstOrNull { it.id == agentId }?.name.orEmpty()
        val isMain = (item?.isMainAgent == true) || agentId == "main" || agentId == defaultId
        val name = agentDisplayName(agentId, rawName, isMain)
        val icon = AgentAvatarSelection.icon(deviceId, agentId, item, sessions, supportsMultiAgent)
        val canCreate = if (catalog == null || catalog.syncStatus != "ready") {
            true
        } else {
            item?.canCreate == true
        }
        return HomeActiveAgent(
            id = agentId,
            name = name,
            icon = icon,
            isMain = isMain,
            canCreate = canCreate,
        )
    }

    fun supportsAgentSelection(
        device: RemoteDesktop?,
        serverCapabilities: Set<String>,
    ): Boolean = device != null && requiredAgentSelectionCapabilities.all {
        it in device.capabilities && it in serverCapabilities
    }

    fun showsComposerAgentSelector(
        isCloud: Boolean,
        device: RemoteDesktop?,
        serverCapabilities: Set<String>,
        desktopAgent: HomeActiveAgent?,
        catalog: RemoteAgentCatalog?,
        drawerAgentCount: Int,
    ): Boolean {
        if (isCloud || device == null || desktopAgent == null) return false
        if (!supportsAgentSelection(device, serverCapabilities)) return false
        val catalogCount = catalog?.items?.size ?: 0
        return !desktopAgent.isMain || catalogCount > 1 || drawerAgentCount > 1
    }

    fun submissionError(selectedId: String?, catalog: RemoteAgentCatalog?, usesV2: Boolean,
                        selectionSupported: Boolean): String? {
        if (catalog?.syncStatus == "partial") return "Agent 目录尚未同步完成，请稍后重试。"
        val id = selectedId ?: catalog?.defaultAgentId ?: "main"
        if ((usesV2 || id != "main") && !selectionSupported) return "Agent 选择能力暂不可用，请刷新后重试。"
        val ready = catalog?.syncStatus == "ready"
        val agent = catalog?.items?.firstOrNull { it.id == id }
        if ((usesV2 || id != "main") && (!ready || agent == null)) {
            return if (ready) "电脑尚未同步所选 Agent 的新建任务配置。请在电脑端确认该 Agent 可用并完成同步后重试。"
            else "Agent 目录尚未同步完成，请稍后重试。"
        }
        return if (agent != null && !agent.canCreate) "所选 Agent 当前不可用于新任务。" else null
    }
}
