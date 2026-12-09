package com.youdao.lobsterai

import android.text.TextUtils
import android.util.TypedValue
import android.view.View
import android.widget.TextView
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.unit.dp

/** Read-only computer identity for a conversation; never offers device switching. */
@Composable
internal fun SessionDeviceLabel(
    device: RemoteDesktop?,
    fallbackName: String,
    language: AppLanguage,
    modifier: Modifier = Modifier,
) {
    val typography = LobsterTypography.Emphasis
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    val nameColor = MaterialTheme.colorScheme.onSurface
    val presentation = HomeDevicePresentation.from(device, language)
    val fontPixels = with(LocalDensity.current) { typography.fontSize.toPx() }
    val title = if (device != null) presentation.title
        else fallbackName.trim().ifBlank { L10n.source("未命名电脑", language) }
    val status = if (device != null) presentation.status else L10n.source("连接状态未知", language)
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp)
            .clearAndSetSemantics { contentDescription = title; stateDescription = status },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.size(20.dp)) {
            LobsterIcon(LobsterIconName.Computer, 20.dp, tint = color)
            if (device?.connectionStatus == "offline") {
                val warning = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
                Box(Modifier.align(Alignment.TopEnd).offset(x = 5.dp, y = (-4).dp)
                    .size(12.dp).background(MaterialTheme.colorScheme.background, CircleShape)) {
                    LobsterIcon(LobsterIconName.AlertCircle, 12.dp, tint = warning)
                }
            } else {
                Box(Modifier.align(Alignment.TopEnd).offset(x = 2.75.dp, y = (-2.75).dp)
                    .size(7.5.dp)
                    .background(MaterialTheme.colorScheme.background, CircleShape)
                    .padding(0.75.dp)
                    .background(if (presentation.isOnline) RemoteDevicePalette.online
                        else MaterialTheme.colorScheme.onSurfaceVariant, CircleShape))
            }
        }
        // Compose 1.7 lacks middle ellipsis. Native text keeps the same name
        // truncation as iOS without raising the Compose or Android minimum.
        AndroidView(
            modifier = Modifier.weight(1f, fill = false),
            factory = { context ->
                TextView(context).apply {
                    setSingleLine(true)
                    ellipsize = TextUtils.TruncateAt.MIDDLE
                    includeFontPadding = false
                    typeface = LobsterTypography.typeface(typography)
                    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                }
            },
            update = { view ->
                if (view.text.toString() != title) view.text = title
                view.setTextSize(TypedValue.COMPLEX_UNIT_PX, fontPixels)
                view.typeface = LobsterTypography.typeface(typography)
                view.setTextColor(nameColor.toArgb())
            },
        )
    }
}
