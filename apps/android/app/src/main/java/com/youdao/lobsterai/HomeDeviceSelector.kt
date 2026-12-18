package com.youdao.lobsterai

import android.graphics.Typeface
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp

/** Mirrors the iOS HomeDeviceButton; the composer uses the task's selected device. */
@Composable
internal fun HomeDeviceSelector(
    device: RemoteDesktop?,
    language: AppLanguage,
    typography: TextStyle,
    color: Color,
    modifier: Modifier = Modifier,
    loading: Boolean = false,
    loadError: String? = null,
    cloud: Boolean = false,
    onClick: () -> Unit,
) {
    val nameColor = MaterialTheme.colorScheme.onSurface
    val presentation = HomeDevicePresentation.from(device, language, loading, loadError)
    val fontPixels = with(LocalDensity.current) { typography.fontSize.toPx() }
    val title = if (cloud) L10n.source("云端运行", language) else presentation.title
    val status = if (cloud) title else presentation.status
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val surface = if (isLobsterInDarkTheme()) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    Box(
        modifier.heightIn(min = 48.dp)
            .semantics(mergeDescendants = true) { contentDescription = title; stateDescription = status }
            .homeClickable(onClickLabel = L10n.source("选择设备", language)) {
                focusManager.clearFocus()
                keyboardController?.hide()
                onClick()
            }
            .padding(vertical = 2.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        Row(
            Modifier.clip(RoundedCornerShape(12.dp))
                .background(surface)
                .heightIn(min = 44.dp)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Box(Modifier.size(18.dp)) {
                LobsterIcon(if (cloud) LobsterIconName.Cloud else LobsterIconName.Computer, 18.dp, tint = color)
                if (!cloud) Box(Modifier.align(Alignment.TopEnd).offset(x = 2.5.dp, y = (-2.5).dp)
                    .size(7.5.dp)
                    .background(surface, CircleShape)
                    .padding(0.75.dp)
                    .background(if (presentation.isOnline) RemoteDevicePalette.online
                        else MaterialTheme.colorScheme.onSurfaceVariant, CircleShape))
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
            LobsterIcon(LobsterIconName.ChevronDown, 13.dp, tint = color)
        }
    }
}
