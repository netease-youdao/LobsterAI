package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.remember
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

@Composable
internal fun AgentSettingsOverview(
    request: AgentSettingsRequest, language: AppLanguage, wide: Boolean,
    agents: Map<String, RemoteAgentCatalogItem>, models: List<RemoteModelCatalogItem>,
    previews: Map<String, JSONObject>, busy: RemoteAgentSettingsSection?, refreshingSavedModel: Boolean, saving: Boolean,
    status: @Composable () -> Unit, open: (RemoteAgentSettingsSection) -> Unit,
) {
    fun t(s: String) = L10n.source(s, language)
    val colors = drawerPalette()
    val large = LocalDensity.current.fontScale >= 1.5f
    val selected = agents[request.agentId]
    val modelDefaults = selected.takeUnless { refreshingSavedModel }
    val model = previews["model"]?.optJSONObject("value")
    val remoteModel = models.firstOrNull { it.ref == model?.optString("modelRef") && it.version == model?.optString("modelVersion") }
    val choice = remoteModel ?: models.firstOrNull { it.ref == modelDefaults?.defaultModelRef && it.version == modelDefaults?.defaultModelVersion }
    val rawIdentity = previews["identity"]?.takeIf { it.optString("documentState") == "present" }?.optJSONObject("value")?.optString("text")
    val identityExcerpt = remember(rawIdentity) { rawIdentity?.let(::agentSettingsExcerpt) }
    val level = if (remoteModel == null) modelDefaults?.defaultThinking else model?.optString("thinkingLevel")?.takeUnless { it.isBlank() || it == "null" }
    val unconfigured = model?.optString("selectionState") == "unconfigured"
    val members = previews["collaboration"]?.optJSONObject("value")?.takeUnless { it.optBoolean("requiresLocalCleanup") }?.optJSONArray("selected")
    val identity: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.fillMaxWidth().profileCard().padding(16.dp)) {
                val info: @Composable () -> Unit = {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(agentDisplayName(request.agentId, request.name, request.isMainAgent), Modifier.weight(1f, fill = false),
                                fontSize = 19.sp, fontWeight = FontWeight.SemiBold, color = colors.primary)
                            if (request.isMainAgent) Text(t("默认"), Modifier.background(MaterialTheme.colorScheme.surfaceVariant, CircleShape)
                                .padding(horizontal = 8.dp, vertical = 3.dp), fontSize = 11.5.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium)
                        }
                        Row(Modifier.background(MaterialTheme.colorScheme.background, CircleShape).padding(horizontal = 9.dp, vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            if (request.deviceOnline == null) LobsterIcon(LobsterIconName.Computer, 12.dp, tint = colors.secondary)
                            else Box(Modifier.size(6.dp).background(if (request.deviceOnline) RemoteDevicePalette.online else colors.tertiary, CircleShape))
                            Text(listOfNotNull(request.deviceName?.takeIf { it.isNotBlank() } ?: t("电脑端助手"),
                                request.deviceOnline?.let { t(if (it) "在线" else "离线") }).joinToString(" · "),
                                fontSize = 12.5.sp, lineHeight = 16.sp, color = colors.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
                if (large) Column(verticalArrangement = Arrangement.spacedBy(12.dp)) { AgentAvatarIcon(request.icon, 52.dp, request.isMainAgent); info() }
                else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    AgentAvatarIcon(request.icon, 52.dp, request.isMainAgent); info()
                }
            }
            status()
        }
    }
    val groups: @Composable () -> Unit = {
        Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
            for ((header, sections) in listOf("角色与规则" to listOf(RemoteAgentSettingsSection.IDENTITY),
                "基础配置" to listOf(RemoteAgentSettingsSection.MODEL, RemoteAgentSettingsSection.COLLABORATION),
                "记忆与画像" to listOf(RemoteAgentSettingsSection.MEMORY, RemoteAgentSettingsSection.USER))) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(t(header), Modifier.padding(start = 6.dp).semantics { heading() }, fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.Medium, color = colors.secondary)
                    Column(Modifier.fillMaxWidth().profileCard()) {
                        sections.forEachIndexed { index, item ->
                            if (index > 0) HorizontalDivider(Modifier.padding(start = 64.dp, end = 16.dp), thickness = .5.dp, color = colors.separator)
                            val subtitle = when (item) {
                                RemoteAgentSettingsSection.IDENTITY -> identityExcerpt ?: t("查看定位、做事方式与输出风格")
                                RemoteAgentSettingsSection.MEMORY -> t("助手在长期协作中记住的内容")
                                RemoteAgentSettingsSection.USER -> t("你的身份背景与偏好设置")
                                RemoteAgentSettingsSection.COLLABORATION -> t("允许参与协作的其他助手")
                                RemoteAgentSettingsSection.MODEL -> when {
                                    unconfigured -> t("尚未配置默认模型")
                                    !level.isNullOrBlank() && level != "off" -> t("思考等级") + " · " + t(remoteThinkingLevelLabel(level))
                                    model?.optBoolean("inherited") == true -> t("继承电脑端默认配置")
                                    else -> t("新建对话时默认使用")
                                }
                            }
                            val trailing: @Composable () -> Unit = {
                                if (item == RemoteAgentSettingsSection.MODEL && unconfigured || item == RemoteAgentSettingsSection.COLLABORATION && members?.length() == 0)
                                    Text(t("未配置"), color = colors.tertiary, fontSize = 13.sp, lineHeight = 17.sp)
                                else if (item == RemoteAgentSettingsSection.MODEL && (choice != null || !modelDefaults?.defaultModelLabel.isNullOrBlank()))
                                    Row(Modifier.widthIn(max = 130.dp).background(MaterialTheme.colorScheme.background, CircleShape)
                                        .padding(horizontal = 9.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                                        if (choice != null) ModelBrandIcon(ModelIconIdentity(choice.displayName, choice.providerLabel, choice.modelId), 14.dp)
                                        Text(choice?.displayName ?: modelDefaults?.defaultModelLabel.orEmpty(), maxLines = 1, overflow = TextOverflow.Ellipsis,
                                            fontSize = 13.sp, lineHeight = 17.sp, fontWeight = FontWeight.Medium, color = colors.primary)
                                    }
                                else if (item == RemoteAgentSettingsSection.COLLABORATION && members != null && members.length() > 0)
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Row(horizontalArrangement = Arrangement.spacedBy((-6).dp)) {
                                            repeat(minOf(3, members.length())) { i -> members.optJSONObject(i)?.let { member ->
                                                val id = member.optString("agentId")
                                                AgentAvatarIcon(agents[id]?.icon ?: member.optString("icon"), 22.dp, agents[id]?.isMainAgent == true || id == "main")
                                            } }
                                        }
                                        Text(if (language == AppLanguage.ENGLISH) "${members.length()} selected" else "${members.length()} 位",
                                            color = colors.secondary, fontSize = 13.sp, lineHeight = 17.sp)
                                    }
                            }
                            Column(Modifier.fillMaxWidth().clickable(enabled = !saving || item !in listOf(RemoteAgentSettingsSection.MODEL, RemoteAgentSettingsSection.COLLABORATION)) { open(item) }
                                .heightIn(min = 62.dp).padding(horizontal = 16.dp, vertical = 13.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    Box(Modifier.size(36.dp).background(MaterialTheme.colorScheme.background, RoundedCornerShape(10.dp)), contentAlignment = Alignment.Center) {
                                        LobsterIcon(item.icon, 18.dp, tint = colors.primary.copy(alpha = .84f))
                                    }
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                        Text(t(item.title), fontSize = 15.5.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, color = colors.primary)
                                        if (!large) Text(subtitle, maxLines = 2, overflow = TextOverflow.Ellipsis, fontSize = 12.5.sp, lineHeight = 16.sp, color = colors.secondary)
                                    }
                                    if (!large && busy != item) trailing()
                                    if (busy == item) LobsterActivityIndicator(modifier = Modifier.size(16.dp))
                                    else LobsterIcon(LobsterIconName.ChevronRight, 12.dp, tint = colors.tertiary)
                                }
                                if (large) { Text(subtitle, fontSize = 14.sp, color = colors.secondary); trailing() }
                            }
                        }
                    }
                }
            }
        }
    }
    if (wide) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(20.dp)) {
        Box(Modifier.weight(1f).widthIn(max = 360.dp)) { identity() }; Box(Modifier.weight(1f)) { groups() }
    } else { identity(); groups() }
}
