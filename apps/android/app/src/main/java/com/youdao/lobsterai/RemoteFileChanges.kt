package com.youdao.lobsterai

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

private enum class FileChangeDisplayMode { Unified, Split }

/** Matches the iOS diff viewer: only the selection pill moves, never the code viewport. */
@Composable
internal fun RemoteFileChanges(changes: List<RemoteActivityPresentation.FileChange>) {
    var mode by remember { mutableStateOf(FileChangeDisplayMode.Unified) }
    val dark = isLobsterInDarkTheme()
    val surface = if (dark) LobsterColors.DarkToolContentSurface else LobsterColors.ToolContentSurface
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val secondary = if (dark) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText
    val largeText = LocalDensity.current.fontScale >= 1.5f
    val hasComparison = changes.any { it.before != null }
    val rows = remember(changes) {
        changes.sumOf { diffLineCount(it.before.orEmpty()) + diffLineCount(it.after) }
    }
    val lineHeight = with(LocalDensity.current) { 14.sp.toDp() }
    // The height depends on the payload and font, never on Unified/Split.
    val viewportHeight = (lineHeight * rows +
        (changes.size * 24 + (changes.size - 1).coerceAtLeast(0) * 8 + 2).dp).coerceIn(80.dp, 260.dp)
    val title: @Composable () -> Unit = {
        Text(L10n.source("修改内容"), color = secondary, style = LobsterTypography.Caption)
    }
    val selector: @Composable () -> Unit = {
        FileChangeModeSelector(mode, { mode = it },
            if (largeText) Modifier.fillMaxWidth() else Modifier.width(160.dp))
    }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (largeText) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                title()
                if (hasComparison) selector()
            }
        } else {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                title()
                Spacer(Modifier.weight(1f))
                if (hasComparison) selector()
            }
        }
        Column(Modifier.fillMaxWidth().height(viewportHeight)
            .testTag("remote.tool.diff.viewport")
            .clip(RoundedCornerShape(8.dp)).background(surface)
            .border(0.75.dp, border, RoundedCornerShape(8.dp))
            .verticalScroll(rememberScrollState()).padding(vertical = 1.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Recreate horizontal scroll state when changing layouts, just like SwiftUI's branches.
            key(mode) {
                changes.forEach { change ->
                    if (mode == FileChangeDisplayMode.Split && change.before != null) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(1.dp),
                            verticalAlignment = Alignment.Top) {
                            FileChangeCode(change.before, "−", LobsterColors.Notification, Modifier.weight(1f))
                            FileChangeCode(change.after, "+", LobsterColors.Supporting, Modifier.weight(1f))
                        }
                    } else {
                        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            change.before?.takeIf(String::isNotEmpty)?.let {
                                FileChangeCode(it, "−", LobsterColors.Notification)
                            }
                            if (change.after.isNotEmpty()) {
                                FileChangeCode(change.after, if (change.before == null) "" else "+",
                                    if (change.before == null) {
                                        if (dark) LobsterColors.DarkProcessText else LobsterColors.ProcessText
                                    } else LobsterColors.Supporting)
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun diffLineCount(source: String): Int =
    if (source.isEmpty()) 0 else 1 + source.count { it == '\n' }

@Composable
private fun FileChangeModeSelector(
    mode: FileChangeDisplayMode,
    onSelect: (FileChangeDisplayMode) -> Unit,
    modifier: Modifier,
) {
    val dark = isLobsterInDarkTheme()
    val surface = if (dark) LobsterColors.DarkToolContentSurface else LobsterColors.ToolContentSurface
    val selectedSurface = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val primary = if (dark) LobsterColors.DarkPrimaryText else LobsterColors.PrimaryText
    val secondary = if (dark) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText
    // Compose honors the system animator duration scale, including disabled/reduced animations.
    val selection by animateFloatAsState(if (mode == FileChangeDisplayMode.Split) 1f else 0f,
        animationSpec = tween(180, easing = CubicBezierEasing(0f, 0f, 0.58f, 1f)),
        label = "File change selection")
    val density = LocalDensity.current
    val textMeasurer = rememberTextMeasurer()
    val labelStyle = LobsterTypography.Caption.copy(fontWeight = FontWeight.Medium)
    BoxWithConstraints(modifier) {
        val segmentWidth = ((maxWidth - 6.dp) / 2).coerceAtLeast(0.dp)
        val naturalWidth = textMeasurer.measure("Unified", style = labelStyle, softWrap = false).size.width
        val labelScale = (with(density) { (segmentWidth - 8.dp).toPx() } /
            naturalWidth.coerceAtLeast(1)).coerceIn(0.75f, 1f)
        // Keep the iOS 38/32dp painted track/pill, with Android's 48dp touch target.
        val controlHeight = maxOf(48.dp, with(density) { (16 * labelScale).sp.toDp() } + 16.dp)
        Box(Modifier.fillMaxWidth().height(controlHeight).selectableGroup()) {
            Box(Modifier.matchParentSize().padding(vertical = 5.dp)
                .background(surface, RoundedCornerShape(8.dp)))
            Box(Modifier.padding(start = 3.dp, top = 8.dp)
                .offset { IntOffset((segmentWidth.toPx() * selection).roundToInt(), 0) }
                .width(segmentWidth).height(controlHeight - 16.dp)
                .background(selectedSurface, RoundedCornerShape(6.dp))
                .border(0.5.dp, border, RoundedCornerShape(6.dp)))
            Row(Modifier.fillMaxSize().padding(horizontal = 3.dp)) {
                FileChangeDisplayMode.entries.forEach { option ->
                    val interaction = remember { MutableInteractionSource() }
                    val pressed by interaction.collectIsPressedAsState()
                    Box(Modifier.weight(1f).fillMaxHeight()
                        .testTag("remote.tool.diff.mode.${option.name.lowercase()}")
                        .semantics { contentDescription = option.name }
                        .selectable(selected = mode == option, role = Role.Tab,
                            interactionSource = interaction, indication = null,
                            onClick = { if (mode != option) onSelect(option) }),
                        contentAlignment = Alignment.Center) {
                        Text(option.name, modifier = Modifier.alpha(if (pressed) 0.65f else 1f).clearAndSetSemantics {},
                            color = if (mode == option) primary else secondary,
                            style = labelStyle.copy(fontSize = (12 * labelScale).sp),
                            maxLines = 1, softWrap = false)
                    }
                }
            }
        }
    }
}

@Composable
private fun FileChangeCode(source: String, prefix: String, tint: Color, modifier: Modifier = Modifier) {
    val dark = isLobsterInDarkTheme()
    val style = LobsterTypography.Caption.copy(fontFamily = FontFamily.Monospace, lineHeight = 14.sp)
    val gutterWidth = with(LocalDensity.current) { 12.sp.toDp() }
    Row(modifier.fillMaxWidth().background(tint.copy(alpha = 0.08f))
        .padding(horizontal = 8.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Top) {
        if (prefix.isNotEmpty()) {
            Text(if (source.isEmpty()) " " else prefix, modifier = Modifier.width(gutterWidth),
                color = tint, style = style, softWrap = false)
        }
        SelectionContainer(Modifier.weight(1f).horizontalScroll(rememberScrollState())) {
            Text(source.ifEmpty { " " }, softWrap = false, style = style,
                color = if (dark) LobsterColors.DarkPrimaryText else LobsterColors.PrimaryText)
        }
    }
}
