package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp

@Composable
internal fun DecisionStepper(index: Int, total: Int, previous: String, next: String, change: (Int) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        IconButton(onClick = { change(index - 1) }, enabled = index > 0, modifier = Modifier.size(36.dp)) {
            LobsterIcon(LobsterIconName.ChevronLeft, 14.dp, contentDescription = previous)
        }
        Text("${index + 1} / $total", style = LobsterTypography.SecondaryBody)
        IconButton(onClick = { change(index + 1) }, enabled = index + 1 < total, modifier = Modifier.size(36.dp)) {
            LobsterIcon(LobsterIconName.ChevronRight, 14.dp, contentDescription = next)
        }
    }
}

@Composable
internal fun ApprovalCardDetails(details: ApprovalDetails, truncated: Boolean) {
    val dark = isLobsterInDarkTheme()
    val neutral = MaterialTheme.colorScheme.onSurfaceVariant
    Text(details.title, style = LobsterTypography.CardTitle)
    if (details.subtitle.isNotBlank()) Text(details.subtitle, style = LobsterTypography.SecondaryBody, color = neutral)
    details.note?.let { ApprovalField("modelNoteLabel", it, false) }
    for ((label, value) in details.metadata) ApprovalField(label, value, label != "targetSection")
    details.preview?.let { command ->
        var expanded by remember(details.preview) { mutableStateOf(false) }
        val lines = command.lines()
        val long = lines.size > 6 || command.length > 360
        Text(approvalText(details.previewLabel), style = LobsterTypography.Badge, color = neutral)
        Surface(shape = RoundedCornerShape(12.dp), color = neutral.copy(alpha = .065f)) {
            Column(Modifier.fillMaxWidth().padding(10.dp)) {
                val shown = if (expanded || !long) command else lines.take(6).joinToString("\n").take(360)
                shown.lineSequence().forEachIndexed { index, line ->
                    val ink = when {
                        details.diff && line.startsWith('+') -> if (dark) Color(0xFF6EE7B7) else Color(0xFF047857)
                        details.diff && (line.startsWith('-') || line.startsWith('−')) -> if (dark) Color(0xFFFCA5A5) else Color(0xFFB91C1C)
                        details.finding?.line == index + 1 -> if (dark) Color(0xFFFDE68A) else Color(0xFF92400E)
                        else -> MaterialTheme.colorScheme.onSurface
                    }
                    Text(line, style = LobsterTypography.Caption.copy(fontFamily = FontFamily.Monospace), color = ink)
                }
                if (long) TextButton(onClick = { expanded = !expanded }) {
                    Text(if (expanded) approvalText("commandCollapse") else approvalText("commandExpand", lines.size))
                }
            }
        }
    }
    if (truncated) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        LobsterIcon(LobsterIconName.InfoCircle, 13.dp, modifier = Modifier.padding(top = 1.5.dp),
            tint = if (dark) Color(0xFFFBBF24) else Color(0xFFD97706))
        Text(approvalText("truncatedNotice"), style = LobsterTypography.Caption,
            color = if (dark) Color(0xFFFDE68A) else Color(0xFF92400E))
    }
}

@Composable
internal fun ApprovalWarning(details: ApprovalDetails) {
    val dark = isLobsterInDarkTheme()
    val destructive = details.destructive
    val risk = details.risk
    if (risk != null) {
        val ink = if (dark) { if (destructive) Color(0xFFFCA5A5) else Color(0xFFFDE68A) }
            else if (destructive) Color(0xFFB91C1C) else Color(0xFF92400E)
        val surface = if (dark) { if (destructive) Color(0xFF271518) else Color(0xFF241D12) }
            else if (destructive) Color(0xFFFEF2F2) else Color(0xFFFFFBEB)
        Surface(shape = RoundedCornerShape(12.dp), color = surface, border = BorderStroke(.75.dp, ink.copy(alpha = .28f))) {
            Row(Modifier.fillMaxWidth().padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LobsterIcon(LobsterIconName.AlertTriangle, 16.dp, tint = ink)
                Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(approvalText(if (destructive) "whyAsk.destructive" else "whyAsk.caution", approvalText("dangerReason." + risk.key)),
                        style = LobsterTypography.ButtonLabel, color = ink)
                    details.warning?.let { Text(it, style = LobsterTypography.Caption, color = ink) }
                    details.finding?.takeIf { it.embedded || details.preview?.contains('\n') == true }?.let {
                        Text(approvalText("triggeredLineLabel", it.line), style = LobsterTypography.Badge, color = ink)
                        Text(it.snippet, style = LobsterTypography.Caption.copy(fontFamily = FontFamily.Monospace), color = ink)
                    }
                }
            }
        }
    }
}

@Composable
private fun ApprovalField(label: String, value: String, monospace: Boolean) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .065f)) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
            horizontalArrangement = Arrangement.spacedBy(9.dp)) {
            val icon = when (label) {
                "targetDir", "targetWorkspace" -> LobsterIconName.DesktopFolder
                "targetFile" -> LobsterIconName.Document
                "targetHost" -> LobsterIconName.Globe
                "deleteTargets" -> LobsterIconName.SystemTrash
                else -> null
            }
            if (icon != null) LobsterIcon(icon, 15.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Column {
                Text(approvalText(label), style = LobsterTypography.Badge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(value, style = if (monospace) LobsterTypography.Caption.copy(fontFamily = FontFamily.Monospace) else LobsterTypography.SecondaryBody)
            }
        }
    }
}
