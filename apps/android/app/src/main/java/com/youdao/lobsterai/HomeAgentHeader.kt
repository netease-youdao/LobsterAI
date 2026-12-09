package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp

@Composable
internal fun DrawerMenuIcon(description: String, badge: Color? = null) {
    val colors = MaterialTheme.colorScheme
    Box(Modifier.size(40.dp)
        .semantics { contentDescription = description }) {
        Box(Modifier.matchParentSize().glassControl(navigationControl = true), contentAlignment = Alignment.Center) {
            Column(verticalArrangement = Arrangement.spacedBy(5.5.dp)) {
                Box(Modifier.size(17.dp, 2.dp).background(colors.onSurface, CircleShape))
                Box(Modifier.size(11.dp, 2.dp).background(colors.onSurface, CircleShape))
            }
        }
        // The status dot straddles the glass rim. Only the glass surface is clipped.
        if (badge != null) {
            androidx.compose.foundation.Canvas(Modifier.align(Alignment.TopEnd)
                .offset(x = (-1).dp, y = 1.dp).size(8.dp)) {
                drawCircle(badge)
                drawCircle(colors.surface, style = androidx.compose.ui.graphics.drawscope.Stroke(1.5.dp.toPx()))
            }
        }
    }
}

@Composable
internal fun HomeAgentHeader(
    agentName: String, agentIcon: String?, isMainAgent: Boolean = false, menuDescription: String, openDrawer: () -> Unit, openAgent: () -> Unit = {}, showAgent: Boolean = true,
) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Box(Modifier.size(48.dp).homeClickable(onClick = openDrawer), contentAlignment = Alignment.Center) {
            DrawerMenuIcon(menuDescription)
        }
        if (showAgent) Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.Center) {
            val shape = RoundedCornerShape(50)
            Box(Modifier.heightIn(min = 48.dp).homeClickable(onClick = openAgent)
                .padding(vertical = 2.dp), contentAlignment = Alignment.Center) {
                Row(Modifier.heightIn(min = 44.dp)
                    .glassControl(shape)
                    .padding(start = 8.dp, end = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    AgentAvatarIcon(agentIcon, 28.dp, isMainAgent)
                    Text(agentName, style = LobsterTypography.CardTitle, color = colors.onSurface,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    LobsterIcon(LobsterIconName.ChevronRight, 14.dp, tint = colors.onSurfaceVariant)
                }
            }
        }
        Spacer(Modifier.size(48.dp))
    }
}
