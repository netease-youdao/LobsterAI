package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal const val SKIP_MODEL_SWITCH_CONFIRM = "lobsterai.skip-model-switch-confirm"

internal data class PendingModelSwitch(
    val cachedName: String, val target: RemoteModelCatalogItem, val thinking: String?,
)

@Composable
internal fun RemoteModelSwitchDialog(
    change: PendingModelSwitch, onCancel: () -> Unit, onConfirm: (Boolean) -> Unit,
) {
    var skip by remember(change) { mutableStateOf(false) }
    LobsterCompactConfirmationDialog(
        title = L10n.source("切换模型？"), titleAlignment = TextAlign.Start,
        cancelTitle = L10n.source("取消"), confirmTitle = L10n.source("切换模型"),
        onCancel = onCancel, onConfirm = { onConfirm(skip) }, dismissOnClickOutside = false,
    ) {
        Text(
            L10n.source("此会话已为 %1\$s 缓存。切换到 %2\$s 后，LobsterAI 会在您发送下一条消息时重新读取整个会话，这会消耗更多用量。")
                .format(change.cachedName, change.target.displayName),
            Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.onSurfaceVariant,
            fontSize = 13.sp, lineHeight = 20.sp,
        )
        Row(
            Modifier.fillMaxWidth().heightIn(min = 44.dp).toggleable(skip, role = Role.Checkbox) { skip = it },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Checkbox(checked = skip, onCheckedChange = null, colors = CheckboxDefaults.colors(
                checkedColor = MaterialTheme.colorScheme.onSurface,
                checkmarkColor = MaterialTheme.colorScheme.surface,
            ))
            Text(L10n.source("不再询问"), style = LobsterTypography.SecondaryBody)
        }
    }
}

/** Inline tip and divider, matching iOS. Visibility belongs to the screen, not a recycled row. */
@Composable
internal fun RemoteModelChangeNotice(
    previousName: String, nextName: String, showsExplanation: Boolean,
    onDismiss: () -> Unit, modifier: Modifier = Modifier,
) {
    val dark = isLobsterInDarkTheme()
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (showsExplanation) {
            Surface(
                modifier = Modifier.fillMaxWidth().testTag("remote.model.change.tip"),
                shape = RemoteModelTipShape,
                color = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface,
                border = BorderStroke(1.dp, border), shadowElevation = 1.dp,
            ) {
                Row(Modifier.padding(start = 14.dp, end = 4.dp, top = 6.dp, bottom = 14.dp),
                    verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Box(Modifier.padding(top = 8.dp).size(28.dp)
                        .background(LobsterColors.Accent.copy(alpha = 0.08f), CircleShape),
                        contentAlignment = Alignment.Center) {
                        LobsterIcon(LobsterIconName.InfoCircle, 17.dp, tint = LobsterColors.Accent)
                    }
                    Text(L10n.source("在对话中途切换模型可能影响回答效果，并增加积分消耗。"),
                        modifier = Modifier.weight(1f).padding(vertical = 10.dp),
                        style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.onSurface)
                    IconButton(onClick = onDismiss, modifier = Modifier.size(48.dp).testTag("remote.model.change.close")) {
                        LobsterIcon(LobsterIconName.Close, 14.dp, tint = secondary, contentDescription = L10n.source("关闭"))
                    }
                }
            }
        }
        Row(Modifier.fillMaxWidth().heightIn(min = 28.dp).testTag("remote.model.change.divider"),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).widthIn(max = 28.dp).height(1.dp).background(border))
            Text(String.format(L10n.source("模型已从 %1\$s 更改为 %2\$s"), previousName, nextName),
                modifier = Modifier.weight(8f, fill = false), style = LobsterTypography.Caption,
                textAlign = TextAlign.Center, color = secondary)
            val hint = L10n.source("切换模型可能使上下文缓存失效，增加积分消耗；上下文容量变化时，历史信息可能被压缩，影响回答效果。")
            var showsHint by remember { mutableStateOf(false) }
            Box {
                IconButton(onClick = { showsHint = true }, modifier = Modifier.size(28.dp).testTag("remote.model.change.info")) {
                    LobsterIcon(LobsterIconName.InfoCircle, 14.dp, tint = secondary, contentDescription = hint)
                }
                DropdownMenu(expanded = showsHint, onDismissRequest = { showsHint = false },
                    modifier = Modifier.widthIn(max = 280.dp), containerColor = modalSurfaceColor()) {
                    Text(hint, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
                        style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.onSurface)
                }
            }
            Box(Modifier.weight(1f).widthIn(max = 28.dp).height(1.dp).background(border))
        }
    }
}

private object RemoteModelTipShape : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val r = with(density) { 12.dp.toPx() }
        val arrow = with(density) { 7.dp.toPx() }
        val bottom = size.height - arrow
        val mid = size.width / 2
        return Outline.Generic(Path().apply {
            moveTo(r, 0f); lineTo(size.width - r, 0f)
            quadraticTo(size.width, 0f, size.width, r)
            lineTo(size.width, bottom - r); quadraticTo(size.width, bottom, size.width - r, bottom)
            lineTo(mid + arrow, bottom); lineTo(mid, size.height); lineTo(mid - arrow, bottom)
            lineTo(r, bottom); quadraticTo(0f, bottom, 0f, bottom - r)
            lineTo(0f, r); quadraticTo(0f, 0f, r, 0f); close()
        })
    }
}
