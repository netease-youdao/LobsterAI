package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/** Matches the iOS reply error card, keeping diagnostics collapsed by default. */
@Composable
internal fun RemoteReplyErrorCard(text: String, isHistoricalTurn: Boolean = false, onPurchase: () -> Unit) {
    if (remember(text) { RemoteCreditExhaustion.matches(text) }) {
        RemoteCreditsExhaustedCard(isHistorical = isHistoricalTurn, onPurchase = onPurchase.takeIf { BuildConfig.SUBSCRIPTIONS_ENABLED })
        return
    }
    var expanded by rememberSaveable { mutableStateOf(false) }
    val lines = remember(text) { text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toList() }
    fun field(name: String): String? = lines.firstOrNull { it.startsWith("$name:") }
        ?.substringAfter(":")?.trim()?.takeIf { it.isNotEmpty() }
    val keys = listOf("provider", "model", "modelSource", "failoverReason",
        "providerRuntimeFailureKind", "stopReason", "rawErrorMessage", "rawErrorPreview")
    val first = lines.firstOrNull()
    val title = first?.takeUnless { line -> keys.any { line.startsWith("$it:") } }
        ?: L10n.source("执行出错")
    val modelSource = field("modelSource")?.let {
        if (it == "lobsterai-plan") L10n.source("LobsterAI 套餐") else it
    }
    val model = listOfNotNull(field("model"), modelSource).joinToString(" · ")
    val details = (if (first == title) lines.drop(1) else lines).joinToString("\n")
    val dark = isLobsterInDarkTheme()
    val supporting = processTextColor()
    val stateLabel = L10n.source(if (expanded) "已展开" else "已收起")

    Surface(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(8.dp),
        color = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface,
        border = BorderStroke(1.dp, if (dark) LobsterColors.DarkComposerBorder else LobsterColors.ComposerBorder),
    ) {
        Row(Modifier.padding(12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LobsterIcon(LobsterIconName.AlertCircle, 16.dp, Modifier.padding(top = 2.dp), tint = supporting)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(title,
                    color = conversationTextColor(),
                    style = LobsterTypography.CardTitle)
                if (model.isNotEmpty()) {
                    Text(L10n.source("模型：%@").replace("%@", model),
                        color = supporting,
                        style = LobsterTypography.SecondaryBody)
                }
                if (details.isNotEmpty()) {
                    Row(
                        Modifier.fillMaxWidth()
                            .semantics { stateDescription = stateLabel }
                            .clickable(role = Role.Button) { expanded = !expanded }
                            .heightIn(min = 48.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        LobsterIcon(LobsterIconName.ChevronRight, 14.dp,
                            Modifier.graphicsLayer(rotationZ = if (expanded) 90f else 0f), tint = supporting)
                        Text(L10n.source("技术详情"), color = supporting, style = LobsterTypography.SecondaryBody)
                    }
                    if (expanded) {
                        Text(details, style = LobsterContentTypography.bodySmall,
                            fontFamily = FontFamily.Monospace, color = supporting,
                            modifier = Modifier.fillMaxWidth().background(
                                if (dark) LobsterColors.DarkSurface else LobsterColors.Surface,
                                RoundedCornerShape(8.dp),
                            ).padding(12.dp))
                    }
                }
            }
        }
    }
}
