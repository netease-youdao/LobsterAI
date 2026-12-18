package com.youdao.lobsterai

import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp

private val skillAccent: Color
    @Composable get() = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent

// Put the indicator at the viewport edge, outside the padded rows.
@Composable
private fun Modifier.skillScroll(state: ScrollState): Modifier {
    val tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
    return drawWithContent {
        drawContent()
        if (state.isScrollInProgress && state.maxValue > 0 && size.height > 0f) {
            val height = (size.height * size.height / (size.height + state.maxValue))
                .coerceIn(minOf(24.dp.toPx(), size.height), size.height)
            val top = (size.height - height) * state.value / state.maxValue
            val left = if (layoutDirection == LayoutDirection.Ltr) size.width - 4.dp.toPx() else 2.dp.toPx()
            drawRoundRect(tint, Offset(left, top), Size(2.dp.toPx(), height), CornerRadius(1.dp.toPx()))
        }
    }.verticalScroll(state)
}

@Composable
internal fun CloudSkillList(options: List<CloudSkill>, chosen: Set<CloudSkill>, editable: Boolean, onSelect: (CloudSkill) -> Unit) {
    val dark = isLobsterInDarkTheme()
    val accent = skillAccent
    val neutralBadge = if (dark) Color.White.copy(alpha = .10f) else Color.Black.copy(alpha = .055f)
    val tertiary = if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
    val rowHeight = 46.dp * LocalDensity.current.fontScale
    val maxRows = minOf(5.5f, options.size.toFloat())
    val maxHeight = rowHeight * maxRows + 4.dp * (maxRows - 1).coerceAtLeast(0f)
    Column(Modifier.fillMaxWidth().heightIn(max = maxHeight).skillScroll(rememberScrollState()).padding(horizontal = 10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        options.forEach { skill -> key(skill) {
            val added = skill in chosen
            val rowFill = if (added) accent.copy(alpha = if (dark) .16f else .09f) else Color.Transparent
            Row(Modifier.fillMaxWidth().clip(HomePanelShape(16.dp)).background(rowFill)
                .semantics { selected = added }
                .clickable(enabled = editable, role = Role.Button) { onSelect(skill) }
                .heightIn(min = rowHeight).padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(32.dp).background(if (added) accent.copy(alpha = .14f) else neutralBadge, CircleShape),
                    contentAlignment = Alignment.Center) {
                    LobsterIcon(LobsterIconName.AttachmentSkill, 14.5.dp, tint = if (added) accent else MaterialTheme.colorScheme.onSurface)
                }
                Text(skill.id, Modifier.weight(1f), style = LobsterTypography.SecondaryBody, fontSize = 15.sp,
                    fontWeight = if (added) FontWeight.Medium else FontWeight.Normal, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Box(Modifier.size(20.dp).background(if (added) accent else Color.Transparent, CircleShape)
                    .border(1.5.dp, if (added) accent else tertiary.copy(alpha = tertiary.alpha * .55f), CircleShape),
                    contentAlignment = Alignment.Center) {
                    if (added) LobsterIcon(LobsterIconName.Check, 10.dp, tint = Color.White)
                }
            }
        } }
    }
}

internal val composerSkillRowHeight: Dp
    @Composable get() = maxOf(44.dp, with(LocalDensity.current) { LobsterTypography.SecondaryBody.lineHeight.toDp() } + 14.dp)

@OptIn(ExperimentalLayoutApi::class, androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun SelectedSkillChips(skills: List<CloudSkill>, editable: Boolean, maxHeight: Dp, onRemove: (CloudSkill) -> Unit) {
    val surface = if (isLobsterInDarkTheme()) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    val rowHeight = composerSkillRowHeight
    val previous = remember { mutableStateOf(skills) }
    val added = remember(skills) { (skills - previous.value.toSet()).singleOrNull() }
    val requester = remember { BringIntoViewRequester() }

    BoxWithConstraints(Modifier.fillMaxWidth().heightIn(max = maxHeight).skillScroll(rememberScrollState())
        .padding(horizontal = 12.dp)) {
        // Bound a long name by a whole row. Short chips keep their natural width
        // and a chip that cannot fit beside its neighbor wraps as a single unit.
        val spacing = 6.dp
        val inset = 10.dp
        val icon = 16.dp
        val close = 14.dp
        val nameLimit = (maxWidth - inset * 2 - spacing * 2 - icon - close).coerceAtLeast(0.dp)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(spacing)) {
            skills.forEach { skill -> key(skill) {
                val remove = L10n.source("移除技能") + " " + skill.id
                Box(Modifier.heightIn(min = rowHeight)
                    .then(if (added == skill) Modifier.bringIntoViewRequester(requester) else Modifier)
                    .clickable(enabled = editable, role = Role.Button) { onRemove(skill) }
                    .semantics { contentDescription = remove }, contentAlignment = Alignment.CenterStart) {
                    Row(Modifier.background(surface, RoundedCornerShape(50))
                        .padding(horizontal = inset, vertical = 7.dp),
                        horizontalArrangement = Arrangement.spacedBy(spacing), verticalAlignment = Alignment.CenterVertically) {
                        LobsterIcon(LobsterIconName.Puzzle, icon, tint = skillAccent)
                        Text(skill.id, Modifier.widthIn(max = nameLimit), style = LobsterTypography.SecondaryBody,
                            color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        LobsterIcon(LobsterIconName.Close, close, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            } }
        }
        LaunchedEffect(skills) {
            previous.value = skills
            if (added != null) requester.bringIntoView()
        }
    }
}
