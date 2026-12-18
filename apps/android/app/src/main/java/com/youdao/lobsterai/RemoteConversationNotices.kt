package com.youdao.lobsterai

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class RemoteConversationOperationNotice(val sessionId: String, val title: String, val message: String)

internal object RemoteConversationNoticePolicy {
    fun showsSendFailure(pending: RemotePendingSend, session: RemoteSessionSummary,
                         messages: List<RemoteMessageItem>, serverNow: java.time.Instant): Boolean {
        if (!pending.isFailure || pending.sessionId != session.id) return false
        if (pending.runId != null && pending.runId == session.runId) return false
        if (messages.any { !it.isReference && (it.commandId == pending.id ||
                (pending.runId != null && it.role == "user" && it.runId == pending.runId)) }) return false

        // Prepared requests carry a server-clock deadline even after process restart.
        val submitted = pending.preparedSubmissionTime() ?: return true
        if (serverNow.isAfter(submitted.plusSeconds(120))) return false
        return messages.none { message ->
            if (message.isReference || message.role != "user" || message.commandId != null) return@none false
            val created = runCatching { java.time.Instant.parse(message.createdAt) }.getOrNull() ?: return@none false
            !created.isBefore(submitted.minusSeconds(5)) && !created.isAfter(submitted.plusSeconds(90))
        }
    }

    fun isNewFailure(previous: RemotePendingSend, current: RemotePendingSend): Boolean =
        current.isFailure && (previous.status != current.status || previous.statusVersion != current.statusVersion)
}

@Composable
internal fun RemoteReadRetryNotice(message: String, enabled: Boolean, retry: () -> Unit) {
    val dark = isLobsterInDarkTheme()
    val secondary = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val surface = if (dark) LobsterColors.DarkToolContentSurface else LobsterColors.ToolContentSurface
    Row(Modifier.padding(bottom = 8.dp).background(surface, RoundedCornerShape(12.dp))
        .padding(start = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        LobsterIcon(LobsterIconName.AlertCircle, 14.dp, tint = secondary)
        Text(L10n.source(message), style = LobsterTypography.SecondaryBody, color = secondary,
            modifier = Modifier.weight(1f, fill = false).padding(start = 7.dp, end = 2.dp, top = 8.dp, bottom = 8.dp))
        IconButton(onClick = retry, enabled = enabled, modifier = Modifier.size(48.dp)) {
            LobsterIcon(LobsterIconName.Refresh, 16.dp, contentDescription = L10n.source("重新加载"),
                tint = if (enabled) MaterialTheme.colorScheme.onSurface else secondary)
        }
    }
}

/** Match iOS pendingCommand: a leading card, orange failures and retained draft text. */
@Composable
internal fun RemotePendingSendNotice(pending: RemotePendingSend, statusText: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)
        .background(MaterialTheme.colorScheme.surface, RoundedCornerShape(14.dp)).padding(12.dp),
        verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (pending.text.isNotEmpty()) Text(pending.text, style = LobsterContentTypography.bodyLarge.copy(fontSize = 17.sp, lineHeight = 26.sp))
            Text(L10n.source(statusText),
                color = if (pending.isFailure) LobsterColors.CommandFailure else MaterialTheme.colorScheme.onSurfaceVariant,
                style = LobsterTypography.SecondaryBody)
        }
    }
}

/** Conversation notices use the same layout as camera and microphone permission notices. */
@Composable
internal fun RemoteConversationOperationAlert(notice: RemoteConversationOperationNotice, dismiss: () -> Unit) {
    LobsterNoticeDialog(notice.title, notice.message, dismiss)
}

/** Compact production notice shared by task-control and run-failure states. */
@Composable
internal fun RemoteConversationStatusNotice(
    title: String,
    detail: String,
    actionTitle: String? = null,
    action: (() -> Unit)? = null,
    informational: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val dark = isLobsterInDarkTheme()
    val warning = if (dark) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
    val secondary = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val accent = if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
    val tint = if (informational) secondary else warning
    val density = LocalDensity.current
    val largeText = density.fontScale >= 1.5f
    val shape = RoundedCornerShape(10.dp)
    val retry: @Composable () -> Unit = {
        if (actionTitle != null && action != null) {
            TextButton(onClick = action, modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                contentPadding = PaddingValues(horizontal = 4.dp),
                colors = ButtonDefaults.textButtonColors(contentColor = accent)) {
                Text(actionTitle, style = LobsterTypography.Emphasis)
            }
        }
    }
    Row(modifier.fillMaxWidth().background(tint.copy(alpha = 0.035f), shape)
        .border(0.5.dp, tint.copy(alpha = 0.12f), shape)
        .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        // Align the icon's optical center to the first title line, not the whole card.
        LobsterIcon(if (informational) LobsterIconName.InfoCircle else LobsterIconName.AlertCircle, 16.dp, tint = tint,
            modifier = Modifier.alignBy { it.measuredHeight / 2 + with(density) { 5.sp.roundToPx() } })
        Column(Modifier.weight(1f).alignBy(FirstBaseline), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(title, color = MaterialTheme.colorScheme.onSurface, style = LobsterTypography.Emphasis)
            if (detail.isNotEmpty()) Text(detail, color = secondary, style = LobsterTypography.SecondaryBody)
            if (largeText) retry()
        }
        if (!largeText) Box(Modifier.align(Alignment.CenterVertically)) { retry() }
    }
}

@Composable
internal fun RemoteConnectionNoticeBadge(title: String, onClick: () -> Unit) {
    val warning = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
    Box(Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
        .clickable(role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        Row(Modifier.background(warning.copy(alpha = 0.10f), RoundedCornerShape(50))
            .padding(horizontal = 7.dp, vertical = 3.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            LobsterIcon(LobsterIconName.AlertCircle, 12.dp, tint = warning)
            Text(title, color = warning, style = LobsterTypography.Badge)
        }
    }
}
