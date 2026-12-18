package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Slider
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProfileFontSizeContent(
    modifier: Modifier = Modifier,
    language: AppLanguage,
    followsSystem: Boolean,
    step: Int,
    onFollowSystem: (Boolean) -> Unit,
    onStep: (Int) -> Unit,
) {
    val colors = drawerPalette()
    val density = LocalDensity.current
    val previewScale = AppFontSize.scale(followsSystem, step, LocalSystemFontScale.current)
    fun text(key: String) = L10n.text(key, language)
    Box(modifier.background(profileCanvas()), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).navigationContentInset()
            .padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            CompositionLocalProvider(LocalDensity provides Density(density.density, previewScale)) {
                Column(Modifier.fillMaxWidth().heightIn(min = 280.dp).profileCard().padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(24.dp)) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
                        Text(text("appearance.font.preview_prompt"),
                            color = colors.primary,
                            modifier = Modifier.widthIn(max = 500.dp).clip(RoundedCornerShape(18.dp))
                                .background(colors.accountSurface).padding(14.dp),
                            style = LobsterTypography.CardTitle)
                    }
                    Text(text("appearance.font.preview_body"),
                        color = colors.primary,
                        style = LobsterTypography.Body)
                }
            }
            Column(Modifier.fillMaxWidth().profileCard().padding(18.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(text("appearance.font.follow_system"),
                            color = colors.primary,
                            style = LobsterTypography.CardTitle)
                        Text(text("appearance.font.follow_system_hint"), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                    }
                    LobsterSwitch(followsSystem, onCheckedChange = onFollowSystem,
                        contentDescription = text("appearance.font.follow_system"))
                }
                HorizontalDivider(color = colors.separator)
                val activeTrack = if (isLobsterInDarkTheme()) LobsterColors.DarkSwitchOn else LobsterColors.SwitchOn
                Slider(value = step.toFloat(), onValueChange = { onStep(it.roundToInt()) }, valueRange = 0f..4f,
                    steps = 3, modifier = Modifier.alpha(if (followsSystem) .5f else 1f).semantics { contentDescription = text("profile.font_size.title") },
                    thumb = {
                        Box(Modifier.size(28.dp).shadow(3.dp, CircleShape).background(Color.White, CircleShape))
                    },
                    track = { state ->
                        Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(colors.separator)) {
                            Spacer(Modifier.fillMaxHeight().fillMaxWidth(state.value / 4f).background(activeTrack))
                        }
                    })
                Layout(modifier = Modifier.fillMaxWidth(), content = {
                    Text("A", color = colors.secondary, style = LobsterTypography.Caption)
                    Text(text("appearance.font.standard"), color = colors.secondary, style = LobsterTypography.SecondaryBody)
                    Text("A", color = colors.secondary, style = LobsterTypography.PageTitle)
                }) { measurables, constraints ->
                    val labels = measurables.map { it.measure(constraints.copy(minWidth = 0, minHeight = 0)) }
                    val width = constraints.maxWidth
                    val height = labels.maxOf { it.height }
                    val thumbInset = 14.dp.toPx()
                    val standardCenter = thumbInset + (width - thumbInset * 2) / 4
                    layout(width, height) {
                        labels[0].placeRelative(0, (height - labels[0].height) / 2)
                        labels[1].placeRelative(
                            (standardCenter - labels[1].width / 2f).roundToInt(),
                            (height - labels[1].height) / 2,
                        )
                        labels[2].placeRelative(width - labels[2].width, (height - labels[2].height) / 2)
                    }
                }
            }
        }
    }
}
