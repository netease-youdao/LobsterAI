package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp

/** Remote decisions live in the conversation. Modal callers reserve space above their composer. */
@Composable
internal fun ConversationPrompt(
    title: String,
    icon: LobsterIconName,
    composerHeight: Dp? = null,
    later: () -> Unit,
    collapseLabel: String? = null,
    stacked: Boolean = false,
    headerTint: Color? = null,
    notice: String? = null,
    header: (@Composable () -> Unit)? = null,
    stepper: @Composable (() -> Unit)? = null,
    reply: @Composable (() -> Unit)? = null,
    callout: @Composable (() -> Unit)? = null,
    actions: @Composable () -> Unit,
    content: @Composable ColumnScope.() -> Unit,
) {
    val card: @Composable (Modifier) -> Unit = { modifier ->
        BoxWithConstraints(modifier, contentAlignment = Alignment.BottomCenter) {
            val calloutLimit = (maxHeight * .28f).coerceIn(68.dp, 280.dp)
            val bodyLimit = if (composerHeight == null) 350.dp else (maxHeight * .44f).coerceIn(108.dp, 350.dp)
            Column(Modifier.widthIn(max = 560.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (collapseLabel != null) Surface(onClick = later, shape = CircleShape, color = modalSurfaceColor(),
                    border = BorderStroke(.75.dp, modalBorderColor()), shadowElevation = 3.dp,
                    modifier = Modifier.semantics { contentDescription = collapseLabel }) {
                    Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        LobsterIcon(LobsterIconName.ChevronDown, 11.dp)
                        Text(L10n.source("收起查看上下文"), style = LobsterTypography.Caption)
                    }
                }
                Box(Modifier.fillMaxWidth().padding(bottom = if (stacked) 7.dp else 0.dp)) {
                    if (stacked) Surface(Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = 8.dp)
                        .height(28.dp).offset(y = 7.dp), shape = RoundedCornerShape(22.dp),
                        color = if (isLobsterInDarkTheme()) Color(0xFF11141C) else Color(0xFFE8EAF0),
                        border = BorderStroke(.75.dp, modalBorderColor())) {}
                    Surface(Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(24.dp), color = modalSurfaceColor(),
                        border = BorderStroke(.75.dp, modalBorderColor()), shadowElevation = 8.dp) {
                        val inset = if (composerHeight == null) 18.dp else 16.dp
                        Column(Modifier.padding(start = inset, end = inset, top = if (collapseLabel == null) 6.dp else 14.dp, bottom = 16.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (header != null) header() else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                LobsterIcon(icon, 16.dp, tint = headerTint ?: MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(title, Modifier.weight(1f), style = if (composerHeight == null) LobsterTypography.Emphasis.copy(fontSize = 15.sp) else LobsterTypography.SecondaryBody,
                                    color = headerTint ?: MaterialTheme.colorScheme.onSurfaceVariant)
                                if (collapseLabel == null) IconButton(onClick = later, modifier = Modifier.size(44.dp)) {
                                    LobsterIcon(LobsterIconName.Close, 23.dp, contentDescription = L10n.source("稍后"),
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                }
                            }
                            notice?.let {
                                Text(it, Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant,
                                    RoundedCornerShape(10.dp)).padding(horizontal = 10.dp, vertical = 8.dp),
                                    style = LobsterTypography.SecondaryBody.copy(fontSize = 13.sp, lineHeight = 18.sp),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            stepper?.invoke()
                            Column(Modifier.weight(1f, fill = false).heightIn(max = bodyLimit).fillMaxWidth().verticalScroll(rememberScrollState()),
                                verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
                            reply?.invoke()
                            if (callout != null) Column(Modifier.fillMaxWidth().heightIn(max = calloutLimit)
                                .verticalScroll(rememberScrollState())) { callout() }
                            if (LocalDensity.current.fontScale >= 1.5f) Column(Modifier.fillMaxWidth(),
                                verticalArrangement = Arrangement.spacedBy(8.dp)) { actions() }
                            else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                                verticalAlignment = Alignment.CenterVertically) { actions() }
                        }
                    }
                }
            }
        }
    }
    if (composerHeight == null) {
        card(Modifier.fillMaxWidth())
    } else {
        LobsterFullScreenDialog(onDismissRequest = later, revealBehind = true) {
            val keyboardOpen = WindowInsets.ime.getBottom(LocalDensity.current) > 0
            card(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)
                .padding(bottom = if (keyboardOpen) 0.dp else composerHeight)
                .padding(horizontal = 16.dp, vertical = 8.dp))
        }
    }

}

@Composable
internal fun PromptAction(label: String, primary: Boolean, enabled: Boolean = true, modifier: Modifier = Modifier,
    borderColor: Color = modalBorderColor(), onClick: () -> Unit) {
    Surface(onClick = onClick, enabled = enabled, modifier = modifier.then(if (LocalDensity.current.fontScale >= 1.5f) Modifier.fillMaxWidth() else Modifier).alpha(if (enabled) 1f else .45f).heightIn(min = 44.dp).widthIn(min = 66.dp),
        shape = CircleShape, color = if (!primary) Color.Transparent else if (enabled) primaryActionSurface() else primaryActionDisabledSurface(),
        border = if (primary) null else BorderStroke(1.dp, borderColor)) {
        Box(Modifier.padding(horizontal = 18.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(label, style = LobsterTypography.ButtonLabel, color = when {
                !enabled -> MaterialTheme.colorScheme.onSurfaceVariant
                primary -> primaryActionText()
                else -> MaterialTheme.colorScheme.onSurface
            })
        }
    }
}

@Composable
internal fun ConversationQuestionOption(label: String, description: String?, multiple: Boolean, checked: Boolean,
    canRespond: Boolean, onToggle: () -> Unit) {
    Row(Modifier.fillMaxWidth().alpha(if (canRespond) 1f else .6f).toggleable(checked, enabled = canRespond,
        role = if (multiple) Role.Checkbox else Role.RadioButton, onValueChange = { onToggle() })
        .heightIn(min = 44.dp).padding(vertical = 11.dp), verticalAlignment = if (description.isNullOrBlank()) Alignment.CenterVertically else Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        val shape = if (multiple) RoundedCornerShape(6.dp) else CircleShape
        val ink = primaryActionSurface()
        val ring = if (isLobsterInDarkTheme()) Color(0xFF404658) else Color(0xFFD5D8E1)
        Box(Modifier.padding(top = 1.dp).size(if (multiple) 22.dp else 24.dp).border(1.5.dp, if (checked) ink else ring, shape)
            .background(if (checked) ink else Color.Transparent, shape), contentAlignment = Alignment.Center) {
            if (checked) LobsterIcon(LobsterIconName.Check, 12.dp, tint = primaryActionText())
        }
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
            RemoteMarkdownNativeLeaf(label, tone = RemoteMarkdownTone.Primary)
            description?.takeIf(String::isNotBlank)?.let {
                RemoteMarkdownNativeLeaf(
                    it,
                    tone = RemoteMarkdownTone.Primary,
                    typography = LobsterTypography.Caption,
                    textColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}
