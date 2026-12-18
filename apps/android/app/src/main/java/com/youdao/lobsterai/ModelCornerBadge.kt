package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp

/** The top/right-aligned overlay never changes the model button's measured size
 * or owns a click action. The full source/name remain available to TalkBack. */
@Composable
internal fun ModelCornerBadge(title: String, isCustomModel: Boolean,
    content: @Composable () -> Unit) {
    val description = "${L10n.source("自定义模型")}，$title"
    Box((if (isCustomModel) Modifier.clearAndSetSemantics { contentDescription = description } else Modifier)
        .clip(RoundedCornerShape(12.dp))) {
        content()
        if (isCustomModel) {
            // matchParentSize excludes the corner badge from the button's width measurement.
            Box(Modifier.matchParentSize(), contentAlignment = Alignment.TopEnd) {
                // Keep this small annotation fixed while the model name follows font scaling.
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, 1f)) {
                    CustomModelBadge()
                }
            }
        }
    }
}

@Composable
private fun CustomModelBadge() {
    val dark = isLobsterInDarkTheme()
    Text(L10n.source("自定义"),
        modifier = Modifier.background(
            if (dark) LobsterColors.DarkModelCustomTagSurface else LobsterColors.ModelCustomTagSurface,
            RoundedCornerShape(topStart = 0.dp, topEnd = 0.dp, bottomEnd = 0.dp, bottomStart = 6.dp),
        ).padding(horizontal = 6.dp, vertical = 1.dp),
        style = LobsterTypography.CompactBadge,
        color = if (dark) LobsterColors.DarkModelCustomTagText else LobsterColors.ModelCustomTagText,
        maxLines = 1, softWrap = false,
    )
}
