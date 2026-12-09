package com.youdao.lobsterai

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** Reserves space for the desktop-only hint; the variable filename yields first. */
@Composable
internal fun RemoteDesktopAttachmentLabel(
    name: String,
    imageAttachment: Boolean,
    desktopHint: String,
    modifier: Modifier = Modifier,
) {
    val largeText = LocalDensity.current.fontScale >= 1.5f
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LobsterIcon(if (imageAttachment) LobsterIconName.Photo else LobsterIconName.Document,
                14.dp, tint = secondary)
            Text(name,
                modifier = Modifier.weight(1f, fill = false),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = if (largeText) 2 else 1,
                overflow = TextOverflow.Ellipsis,
                style = LobsterTypography.SecondaryBody)
            if (!largeText) {
                Text(desktopHint,
                    color = secondary,
                    maxLines = 1,
                    softWrap = false,
                    style = LobsterTypography.Caption)
            }
        }
        if (largeText) {
            Text(desktopHint,
                modifier = Modifier.padding(start = 22.dp),
                color = secondary,
                maxLines = 1,
                softWrap = false,
                style = LobsterTypography.Caption)
        }
    }
}
