package com.youdao.lobsterai

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.ui.Alignment
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
internal fun RemoteDeviceDownloadCard(language: AppLanguage, compact: Boolean = false, loading: Boolean = false,
    checkEnabled: Boolean = true, onCheck: (() -> Unit)? = null) {
    fun t(value: String) = L10n.source(value, language)
    val context = LocalContext.current
    val view = LocalView.current
    val website = "https://lobsterai.youdao.com/"
    var expanded by rememberSaveable(compact) { mutableStateOf(!compact) }
    var copyCount by remember { mutableIntStateOf(0) }
    LaunchedEffect(copyCount) {
        if (copyCount > 0) { delay(2000); copyCount = 0 }
    }
    val showcase: @Composable () -> Unit = {
        DeviceSetupCard(compact) {
            if (compact) {
                Row(Modifier.fillMaxWidth().homeClickable { expanded = !expanded }.heightIn(min = 44.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Box(Modifier.size(38.dp).background(RemoteDevicePalette.homeAuxiliarySurface, RoundedCornerShape(11.dp)),
                        contentAlignment = Alignment.Center) { LobsterIcon(LobsterIconName.ComposerAdd, 16.dp) }
                    Column(Modifier.weight(1f)) {
                        Text(t("连接另一台电脑"), style = LobsterTypography.CardTitle)
                        Text(t("在公司或家里电脑安装，多机统一管理"), color = RemoteDevicePalette.secondary, style = LobsterTypography.Caption)
                    }
                    LobsterDisclosureIcon(expanded, description = t(if (expanded) "收起" else "展开"))
                }
            } else {
                Text(t("电脑远程控制"), style = LobsterTypography.Caption)
                Text(t("把电脑变成你的随身 AI 工作站"), style = LobsterTypography.PageTitle)
                Text(t("手机随时派发任务，直接指挥电脑执行并验收结果。"), style = LobsterTypography.SecondaryBody)
                Image(painterResource(R.drawable.device_management_hero), contentDescription = null,
                    modifier = Modifier.fillMaxWidth().heightIn(max = 184.dp))
                listOf(
                    Triple(LobsterIconName.FolderFilled, "操作本地文件与代码库", "直接读写电脑里的文档、表格与项目目录"),
                    Triple(LobsterIconName.Terminal, "调用本机工具与运行环境", "在你的电脑上执行命令、脚本与本地工作流"),
                    Triple(LobsterIconName.CheckCircleFilled, "后台长时执行，手机随时审批", "离开工位也能实时查看进度并远程确认操作"),
                ).forEach { (icon, title, subtitle) ->
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        LobsterIcon(icon, 18.dp)
                        Column {
                            Text(t(title), style = LobsterTypography.Emphasis)
                            Text(t(subtitle), style = LobsterTypography.Caption, color = RemoteDevicePalette.secondary)
                        }
                    }
                }
            }
            if (expanded) {
                if (compact) HorizontalDivider(thickness = .5.dp, color = MaterialTheme.colorScheme.outlineVariant)
                if (compact) Text(t("在电脑端安装 LobsterAI、登录同一账号并开启“手机控制电脑”，回到此页刷新即可自动关联。"), style = LobsterTypography.Caption)
                RemoteDeviceButton(t("发送下载链接到电脑"), RemoteDeviceButtonStyle.PRIMARY, Modifier.fillMaxWidth(), leadingIcon = LobsterIconName.Share) {
                    val share = Intent(Intent.ACTION_SEND).setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, t("在电脑浏览器打开下载 LobsterAI，即可用手机远程控制电脑执行任务：") + " " + website)
                    context.startActivity(Intent.createChooser(share, t("发送下载链接到电脑")))
                }
                Surface(shape = RoundedCornerShape(12.dp), color = RemoteDevicePalette.homeAuxiliarySurface, onClick = {
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText("LobsterAI", website))
                    LobsterHaptics.play(view, LobsterHaptics.Event.Copied)
                    copyCount++
                }) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 12.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text("lobsterai.youdao.com", Modifier.weight(1f), style = LobsterTypography.SecondaryBody)
                        LobsterIcon(if (copyCount > 0) LobsterIconName.Check else LobsterIconName.Copy, 15.dp)
                        Text(t(if (copyCount > 0) "已复制" else "复制链接"), style = LobsterTypography.Caption)
                    }
                }
            }
        }
    }
    val steps: @Composable () -> Unit = {
        DeviceSetupCard {
            Text(t("3 步连接你的电脑"), style = LobsterTypography.CardTitle)
            listOf(
                "电脑安装 LobsterAI 桌面版" to "在电脑浏览器打开 lobsterai.youdao.com 下载安装",
                "登录同一账号并开启远控" to "在电脑端设置中开启“手机控制电脑”",
                "回到 App 立即开始遥控" to "同账号电脑会自动关联，随时切过去发任务",
            ).forEachIndexed { index, (title, detail) ->
                Column {
                    Text("${index + 1}.  ${t(title)}", style = LobsterTypography.Emphasis)
                    Text(t(detail), style = LobsterTypography.Caption, color = RemoteDevicePalette.secondary)
                }
            }
            if (onCheck != null) RemoteDeviceButton(t(if (loading) "正在检测电脑…" else "我已开启，检查连接"),
                RemoteDeviceButtonStyle.SECONDARY, Modifier.fillMaxWidth(), enabled = !loading && checkEnabled, onClick = onCheck)
        }
    }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        if (compact) showcase()
        else if (maxWidth >= 640.dp) Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            Box(Modifier.weight(1f)) { showcase() }
            Box(Modifier.weight(1f)) { steps() }
        } else Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
            showcase()
            steps()
        }
    }
}

@Composable
private fun DeviceSetupCard(compact: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    Surface(shape = RoundedCornerShape(18.dp), border = BorderStroke(0.5.dp, MaterialTheme.colorScheme.outline),
        modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.padding(horizontal = if (compact) 16.dp else 18.dp, vertical = if (compact) 14.dp else 18.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }
}
