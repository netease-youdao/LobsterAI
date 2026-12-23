package com.youdao.lobsterai

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun AccountProgress(label: String) {
    BackHandler {}
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = if (isLobsterInDarkTheme()) .25f else .14f))
        .pointerInput(Unit) { detectTapGestures {} }, contentAlignment = Alignment.Center) {
        Surface(shape = CircleShape, shadowElevation = 3.dp, color = modalSurfaceColor().copy(alpha = .96f)) {
            Row(Modifier.padding(horizontal = 20.dp, vertical = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                LobsterActivityIndicator(Modifier.size(18.dp))
                Text(label, style = LobsterTypography.SecondaryBody, color = titleTextColor())
            }
        }
    }
}

@Composable
internal fun WorkspacePicker(stage: WorkspaceStage, teams: List<WorkspaceTeam>, language: AppLanguage,
                             choose: (Long?) -> Unit, retry: () -> Unit, leave: () -> Unit) {
    BackHandler {}
    val loading = stage == WorkspaceStage.LOADING || stage == WorkspaceStage.ENTERING
    BoxWithConstraints(Modifier.fillMaxSize().loginBackground(welcome = true).safeDrawingPadding()) {
        val large = androidx.compose.ui.platform.LocalDensity.current.fontScale >= 1.6f
        val height = maxHeight
        Column(Modifier.fillMaxSize().padding(horizontal = 16.dp, vertical = 12.dp)
            .then(if (loading) Modifier.clearAndSetSemantics {} else Modifier), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.weight(1f).verticalScroll(rememberScrollState()), contentAlignment = Alignment.Center) {
                LoginWelcome(language, height, height < 700.dp || large, large, false)
            }
            if (stage == WorkspaceStage.LOADING) Spacer(Modifier.height(height * .44f))
            else {
                val panel = RoundedCornerShape(34.dp)
                val color = if (isLobsterInDarkTheme()) Color(0xEE242733) else Color(0xEEE6E8EE)
                Column(Modifier.widthIn(max = 500.dp).fillMaxWidth().heightIn(max = height * .55f)
                    .clip(panel).background(color).border(.5.dp, drawerPalette().separator, panel).padding(16.dp)) {
                    val failed = stage == WorkspaceStage.FAILED
                    Text(L10n.text(if (failed) "team.failed" else "team.choose", language), fontSize = 21.sp,
                        fontWeight = FontWeight.SemiBold, color = titleTextColor(), modifier = Modifier.padding(4.dp, 4.dp, 4.dp, 16.dp))
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        if (failed) {
                            TextButton(retry, Modifier.fillMaxWidth()) { Text(L10n.source("重试", language)) }
                            TextButton(leave, Modifier.fillMaxWidth()) { Text(L10n.source("退出登录", language), color = MaterialTheme.colorScheme.error) }
                        } else {
                            val card = Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(modalSurfaceColor())
                            Box(card) { WorkspaceRow(null, language, !loading, choose) }
                            Text(L10n.text("team.enterprise", language), color = MaterialTheme.colorScheme.onSurfaceVariant,
                                fontSize = 13.sp, modifier = Modifier.padding(horizontal = 4.dp, vertical = 10.dp))
                            Column(card) {
                                teams.forEachIndexed { index, team ->
                                    if (index > 0) HorizontalDivider(Modifier.padding(start = 66.dp), color = drawerPalette().separator)
                                    WorkspaceRow(team, language, !loading, choose)
                                }
                            }
                        }
                    }
                }
            }
        }
        if (loading) AccountProgress(L10n.text(if (stage == WorkspaceStage.LOADING) "team.loading" else "team.entering", language))
    }
}

@Composable
private fun WorkspaceRow(team: WorkspaceTeam?, language: AppLanguage, enabled: Boolean, choose: (Long?) -> Unit) {
    val ink = if (team == null) Color(0xFFEE654C) else if (isLobsterInDarkTheme()) Color(0xFFA7B8FF) else Color(0xFF405BB0)
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { choose(team?.id) }.padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(40.dp).background(ink.copy(alpha = .14f), if (team == null) CircleShape else RoundedCornerShape(12.dp)),
            contentAlignment = Alignment.Center) {
            if (team == null) LobsterIcon(LobsterIconName.UserFilled, 20.dp, tint = ink)
            else Text(team.name.substring(0, team.name.offsetByCodePoints(0, 1)), color = ink, fontWeight = FontWeight.Bold)
        }
        Column(Modifier.weight(1f)) {
            Text(team?.name ?: L10n.text("team.personal", language), color = titleTextColor(), fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            if (team != null) Text(L10n.text(if (team.administrator) "team.admin" else "team.member", language),
                color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
        }
        ProfileDisclosure(drawerPalette().tertiary)
    }
}
