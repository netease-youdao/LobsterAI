package com.youdao.lobsterai

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties

/** Device-management colors mirror iOS RemoteDevicesView and LobsterTheme. */
internal object RemoteDevicePalette {
    val secondarySurface: Color @Composable get() =
        if (isLobsterInDarkTheme()) Color(0xFF141720) else Color(0xFFF5F6FA)
    val supporting: Color @Composable get() =
        if (isLobsterInDarkTheme()) Color(0x99EBEBF5) else Color(0x993C3C43)
    val tertiary: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkGenerationNoticeText else LobsterColors.GenerationNoticeText
    val secondary: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val online: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkStatusOnline else LobsterColors.StatusOnline
    val waiting: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
    val unconnected: Color @Composable get() =
        secondary
    val actionSurface: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface
    val actionText: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText
    val helpLink: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkDeviceHelpLink else LobsterColors.DeviceHelpLink
    val destructive: Color @Composable get() =
        if (isLobsterInDarkTheme()) Color(0xFFFF8F87) else Color(0xFFBA211F)
    val dialogAction: Color @Composable get() =
        if (isLobsterInDarkTheme()) Color(0xFF3A3B43) else Color(0xFFE6E6E9)
    val homeAuxiliarySurface: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    val badgeSurface: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogFilterSelectedSurface else LobsterColors.CatalogFilterSelectedSurface
    val badgeText: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogFilterSelectedText else LobsterColors.CatalogFilterSelectedText
    val supportingIcon: Color @Composable get() =
        if (isLobsterInDarkTheme()) Color(0xFFA4A8B6) else Color(0xFF777B88)
    val success: Color @Composable get() =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess
}

internal enum class RemoteDeviceButtonStyle { PRIMARY, SECONDARY, DESTRUCTIVE }

@Composable
internal fun RemoteDeviceButton(
    title: String,
    style: RemoteDeviceButtonStyle,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    leadingIcon: LobsterIconName? = null,
    trailingArrow: Boolean = false,
    onClick: () -> Unit,
) {
    val foreground = when (style) {
        RemoteDeviceButtonStyle.PRIMARY -> RemoteDevicePalette.actionText
        RemoteDeviceButtonStyle.SECONDARY -> MaterialTheme.colorScheme.onSurface
        RemoteDeviceButtonStyle.DESTRUCTIVE -> RemoteDevicePalette.destructive
    }
    val background = if (style == RemoteDeviceButtonStyle.PRIMARY) RemoteDevicePalette.actionSurface
        else if (trailingArrow) RemoteDevicePalette.secondarySurface
        else MaterialTheme.colorScheme.background.copy(alpha = 0.6f)
    Surface(onClick = onClick, modifier = modifier, enabled = enabled, shape = RoundedCornerShape(12.dp),
        color = background, contentColor = foreground.copy(alpha = if (enabled) 1f else 0.45f),
        border = BorderStroke(0.75.dp, if (style == RemoteDeviceButtonStyle.PRIMARY) RemoteDevicePalette.actionSurface
            else Color.Transparent)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically) {
            if (leadingIcon != null) LobsterIcon(leadingIcon, 16.dp, tint = foreground)
            Text(title, modifier = if (trailingArrow) Modifier.weight(1f) else Modifier,
                style = if (trailingArrow) LobsterTypography.Emphasis else LobsterTypography.ButtonLabel)
            if (trailingArrow) LobsterIcon(LobsterIconName.ArrowRight, 12.dp, tint = foreground)
        }
    }
}

@Composable
internal fun RemoteDeviceSummary(
    name: String,
    detail: String?,
    status: String,
    statusColor: Color,
    icon: LobsterIconName,
    mobile: Boolean = false,
    busy: Boolean = false,
    selected: Boolean = false,
    selectedLabel: String = "",
    onSelect: (() -> Unit)? = null,
    isOnline: Boolean = false,
    badgeLabel: String? = null,
    dotColor: Color = statusColor,
) {
    val selection = if (onSelect == null) Modifier else Modifier
        .clickable(role = Role.Button, onClick = onSelect)
        .semantics { this.selected = selected }
    val iconBg = if (!mobile) RemoteDevicePalette.secondarySurface else if (isOnline) RemoteDevicePalette.homeAuxiliarySurface else MaterialTheme.colorScheme.background
    val iconTint = if (isOnline) MaterialTheme.colorScheme.onSurface else RemoteDevicePalette.supportingIcon
    Row(Modifier.fillMaxWidth().then(selection), verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.size(44.dp)) {
            Box(Modifier.fillMaxSize().background(iconBg, RoundedCornerShape(12.dp)),
                contentAlignment = Alignment.Center) {
                LobsterIcon(icon, if (mobile) 22.dp else 19.dp, tint = iconTint)
            }
            Box(Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-2).dp).size(9.dp)
                .background(dotColor, CircleShape)
                .border(2.dp, MaterialTheme.colorScheme.surface, CircleShape))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(name,
                    modifier = Modifier.weight(1f, fill = false),
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    style = LobsterTypography.CardTitle)
                if (!badgeLabel.isNullOrBlank()) {
                    Surface(shape = CircleShape, color = RemoteDevicePalette.badgeSurface) {
                        Text(badgeLabel,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            color = RemoteDevicePalette.badgeText,
                            maxLines = 1,
                            style = LobsterTypography.Badge)
                    }
                }
            }
            if (!detail.isNullOrBlank()) Text(detail,
                color = RemoteDevicePalette.secondary,
                maxLines = if (mobile) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis,
                style = LobsterTypography.Caption)
            Text(status,
                color = statusColor,
                style = LobsterTypography.Caption)
        }
        if (busy) LobsterActivityIndicator()
        else if (selected) LobsterIcon(LobsterIconName.CheckCircleFilled, 20.dp,
            contentDescription = selectedLabel, tint = MaterialTheme.colorScheme.onSurface)
    }
}

@Composable
internal fun RemoteDeviceNotice(summary: String, action: String, refresh: Boolean = false,
    enabled: Boolean = true, onClick: () -> Unit) {
    val label: @Composable (Modifier) -> Unit = { modifier ->
        Text(summary, modifier, color = RemoteDevicePalette.secondary, style = LobsterTypography.Caption)
    }
    val button: @Composable () -> Unit = {
        val color = RemoteDevicePalette.helpLink.copy(alpha = if (enabled) 1f else .45f)
        Row(Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .heightIn(min = 36.dp).widthIn(min = 44.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.End)) {
            if (refresh) LobsterIcon(LobsterIconName.Refresh, 12.dp, tint = color)
            Text(action, color = color, style = LobsterTypography.Caption, fontWeight = FontWeight.Medium)
            if (!refresh) LobsterIcon(LobsterIconName.ChevronRight, 10.dp, tint = color)
        }
    }
    val bar = Modifier.fillMaxWidth().background(RemoteDevicePalette.secondarySurface, RoundedCornerShape(12.dp))
        .padding(horizontal = 12.dp, vertical = 6.dp)
    if (LocalDensity.current.fontScale >= 1.5f) {
        Column(bar, verticalArrangement = Arrangement.spacedBy(4.dp)) { label(Modifier); button() }
    } else {
        Row(bar, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            label(Modifier.weight(1f))
            button()
        }
    }
}

@Composable
internal fun RemoteDeviceAccessActions(
    connectLabel: String,
    retireLabel: String,
    enabled: Boolean,
    onConnect: () -> Unit,
    onRetire: () -> Unit,
) {
    val buttons: @Composable (Modifier) -> Unit = { modifier ->
        RemoteDeviceButton(connectLabel, RemoteDeviceButtonStyle.PRIMARY, modifier, enabled, onClick = onConnect)
        RemoteDeviceButton(retireLabel, RemoteDeviceButtonStyle.DESTRUCTIVE, modifier, enabled, onClick = onRetire)
    }
    if (LocalDensity.current.fontScale >= 1.5f) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            buttons(Modifier.fillMaxWidth())
        }
    } else {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            buttons(Modifier.weight(1f))
        }
    }
}

/** Same centered, compact confirmation hierarchy as the iOS system alert. */
@Composable
internal fun RemoteDeviceConfirmationDialog(
    title: String,
    message: String,
    confirmLabel: String,
    cancelLabel: String,
    onDismissRequest: () -> Unit,
    onConfirm: () -> Unit,
) {
    LobsterConfirmationDialog(title, message, cancelLabel, confirmLabel, onDismissRequest, onConfirm)
}
