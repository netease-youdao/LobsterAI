package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionPermissionControl(
    selected: String?, busy: Boolean, t: (String) -> String, creating: Boolean = false, submit: (String) -> Unit,
) {
    val label = sessionPermissionLabels[selected] ?: if (creating) "跟随桌面" else return
    val colors = MaterialTheme.colorScheme
    val danger = if (isLobsterInDarkTheme()) LobsterColors.DarkAccountDeletionDanger else LobsterColors.AccountDeletionDanger
    val focus = LocalFocusManager.current
    var open by remember(selected) { mutableStateOf(false) }
    var confirm by remember(selected) { mutableStateOf(false) }
    val icon = when (selected) {
        "read-only" -> LobsterIconName.PermissionEye
        "workspace-write", null -> LobsterIconName.PermissionShieldCheck
        else -> LobsterIconName.PermissionShieldExclamation
    }
    val warning = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
    val tint = if (selected == "danger-full-access") warning else colors.onSurface
    IconButton(onClick = { focus.clearFocus(); confirm = false; open = true }, enabled = !busy,
        modifier = Modifier.size(40.dp, 44.dp)) {
        if (busy) LobsterActivityIndicator(Modifier.size(16.dp))
        else LobsterIcon(icon, 22.dp, tint = tint, contentDescription = t("权限模式") + " · " + t(label))
    }
    if (!open) return
    LobsterBottomSheet(onDismissRequest = { open = false },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), dragHandle = {
            Box(Modifier.fillMaxWidth().height(14.dp), contentAlignment = Alignment.Center) {
                Spacer(Modifier.size(40.dp, 4.dp).background(modalBorderColor(), CircleShape))
            }
        }) {
        Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
            Text(t(if (confirm) "确认启用完全权限？" else "权限模式"), modifier = Modifier.padding(horizontal = 44.dp),
                style = LobsterTypography.NavigationTitle)
            LobsterSheetCloseButton(t("关闭"), { open = false }, Modifier.align(Alignment.CenterStart))
        }
        key(confirm) {
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(horizontal = if (confirm) 20.dp else 0.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(if (confirm) 14.dp else 0.dp)) {
                if (confirm) {
                    Text(t("启用完全权限后，智能体将在未经逐项确认的情况下，在此计算机上直接执行命令、访问网络以及创建和编辑文件。这包括但不限于："), fontSize = 15.sp, lineHeight = 22.sp)
                    PermissionRow(LobsterIconName.PermissionFolder, t("文件和文件夹"), t("读取、创建、修改、上传或删除此计算机上任意位置的文件"))
                    PermissionRow(LobsterIconName.PermissionCommandLine, t("终端命令"), t("运行命令、安装软件和更改系统设置"))
                    PermissionRow(LobsterIconName.PermissionGlobeAlt, t("互联网和已连接的应用"), t("访问网站、发送数据并使用已启用的技能或插件"))
                    Text(t("这会带来敏感数据丢失或泄露、提示注入等风险。仅建议在你信任当前任务时使用，随时可在权限模式中切回。"), Modifier.background(danger.copy(alpha = .08f),
                        RoundedCornerShape(14.dp)).padding(12.dp), color = danger, fontSize = 14.sp, lineHeight = 20.sp)
                } else {
                    if (creating) {
                        PermissionRow(LobsterIconName.PermissionShieldCheck, t("跟随桌面"), "", selected == null) {
                            open = false
                            submit("")
                        }
                        HorizontalDivider(Modifier.padding(horizontal = 20.dp), color = colors.onSurface.copy(alpha = .16f))
                    }
                    sessionPermissionLabels.entries.forEachIndexed { index, (preset, name) ->
                        if (index > 0) HorizontalDivider(Modifier.padding(horizontal = 20.dp),
                            thickness = 1.dp, color = colors.onSurface.copy(alpha = .16f))
                        val (rowIcon, detail) = when (preset) {
                            "read-only" -> LobsterIconName.PermissionEye to "仅读取和分析内容，不直接修改文件；涉及写入或命令时需确认"
                            "workspace-write" -> LobsterIconName.PermissionShieldCheck to "工作区内自动读写和执行常规命令；越界或敏感操作时再确认"
                            else -> LobsterIconName.PermissionShieldExclamation to "自动执行所有操作，不再反复弹窗确认（仅建议在信任任务时开启）"
                        }
                        PermissionRow(rowIcon, t(name), t(detail), preset == selected) {
                            when (preset) {
                                selected -> open = false
                                "danger-full-access" -> confirm = true
                                else -> { open = false; submit(preset) }
                            }
                        }
                    }
                }
            }
        }
        if (confirm) Row(Modifier.fillMaxWidth().padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button({ confirm = false }, Modifier.weight(1f).heightIn(min = 48.dp),
                colors = ButtonDefaults.buttonColors(contentColor = colors.onSurface,
                    containerColor = if (isLobsterInDarkTheme()) LobsterColors.DarkModalButtonSurface else LobsterColors.ModalButtonSurface)) { Text(t("取消")) }
            Button({ open = false; submit("danger-full-access") }, Modifier.weight(1f).heightIn(min = 48.dp),
                colors = ButtonDefaults.buttonColors(containerColor = danger, contentColor = modalSurfaceColor())) { Text(t("启用完全权限")) }
        }
    }
}

@Composable
private fun PermissionRow(icon: LobsterIconName, title: String, detail: String,
    active: Boolean = false, action: (() -> Unit)? = null) {
    val colors = MaterialTheme.colorScheme
    val tint = when {
        icon == LobsterIconName.PermissionShieldExclamation -> if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
        else -> colors.onSurface
    }
    val modifier = if (action == null) Modifier else Modifier
        .semantics { selected = active }.clickable(onClick = action).padding(horizontal = 20.dp, vertical = 14.dp)
    Row(Modifier.fillMaxWidth().then(modifier), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        LobsterIcon(icon, 22.dp, tint = tint)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = LobsterTypography.Body, color = colors.onSurface)
            if (detail.isNotEmpty()) Text(detail, color = colors.onSurfaceVariant, fontSize = 14.sp, lineHeight = 20.sp)
        }
        if (active) LobsterIcon(LobsterIconName.PermissionCheck, 20.dp, tint = colors.onSurface)
    }
}
