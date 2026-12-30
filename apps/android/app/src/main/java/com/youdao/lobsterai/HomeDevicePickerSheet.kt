package com.youdao.lobsterai

import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.graphics.Color
import android.os.SystemClock
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.alpha
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
internal fun HomeDeviceModelBar(device: RemoteDesktop?, modelTitle: String, language: AppLanguage,
    loading: Boolean, error: String?, onDevice: () -> Unit, onModel: () -> Unit,
    modelIconIdentity: ModelIconIdentity? = null, isCustomModel: Boolean = false, cloud: Boolean = false) {
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val surface = if (isLobsterInDarkTheme()) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
    Layout(
        modifier = Modifier.fillMaxWidth(),
        content = {
            HomeDeviceSelector(device, language, LobsterTypography.Emphasis,
                MaterialTheme.colorScheme.onSurfaceVariant, Modifier, loading, error, onClick = onDevice, cloud = cloud)
            Box(Modifier.heightIn(min = 48.dp).homeClickable {
                focus.clearFocus()
                keyboard?.hide()
                onModel()
            }.padding(vertical = 2.dp), contentAlignment = Alignment.CenterEnd) {
                ModelCornerBadge(modelTitle, isCustomModel) {
                    Row(Modifier.clip(RoundedCornerShape(12.dp)).background(surface)
                        .heightIn(min = 44.dp)
                        .padding(start = 12.dp, end = 12.dp,
                            top = if (isCustomModel) 11.dp else 8.dp,
                            bottom = if (isCustomModel) 5.dp else 8.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (modelIconIdentity != null) ModelBrandIcon(modelIconIdentity, 16.dp)
                        else LobsterIcon(LobsterIconName.Waveform, 16.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(modelTitle, Modifier.weight(1f, fill = false), style = LobsterTypography.Emphasis,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis)
                        LobsterIcon(LobsterIconName.ChevronDown, 13.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        },
    ) { measurables, constraints ->
        val gap = 10.dp.roundToPx()
        val maxWidth = constraints.maxWidth
        val available = (maxWidth - gap).coerceAtLeast(0)
        val half = available / 2
        val modelIdeal = measurables[1].maxIntrinsicWidth(constraints.maxHeight).coerceIn(0, available)
        val deviceMax = if (modelIdeal < half) (available - modelIdeal).coerceAtLeast(0) else half
        val devicePlaceable = measurables[0].measure(constraints.copy(minWidth = 0, maxWidth = deviceMax))
        val modelMax = (available - devicePlaceable.width).coerceAtLeast(0)
        val modelPlaceable = measurables[1].measure(constraints.copy(minWidth = 0, maxWidth = modelMax))
        val height = maxOf(devicePlaceable.height, modelPlaceable.height)
        layout(maxWidth, height) {
            devicePlaceable.placeRelative(0, (height - devicePlaceable.height) / 2)
            modelPlaceable.placeRelative((maxWidth - modelPlaceable.width).coerceAtLeast(devicePlaceable.width + gap),
                (height - modelPlaceable.height) / 2)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun HomeDevicePickerSheet(
    devices: List<RemoteDesktop>,
    selectedDeviceId: String?,
    loading: Boolean,
    error: String?,
    networkAvailable: Boolean,
    manualRefreshUntil: Long,
    text: (String) -> String,
    statusText: (RemoteDesktop) -> String,
    onDismiss: () -> Unit,
    onRefresh: () -> Unit,
    onManualRefresh: () -> Unit,
    cloudSelected: Boolean = false,
    cloudSubtitle: String? = null,
    onCloud: (() -> Unit)? = null,
    cloudSelectable: Boolean = true,
    cloudRefreshing: Boolean = false,
    onManageComputers: (() -> Unit)? = null,
    presentation: (RemoteDesktop) -> RemoteDesktopVisualState = { if (it.isOnline) RemoteDesktopVisualState.AVAILABLE else RemoteDesktopVisualState.OFFLINE },
    onSelect: (RemoteDesktop) -> Boolean,
) {
    val refresh by rememberUpdatedState(onRefresh)
    val busy by rememberUpdatedState(loading)
    var throttled by remember(manualRefreshUntil) {
        mutableStateOf(SystemClock.elapsedRealtime() < manualRefreshUntil)
    }
    var selectionError by remember { mutableStateOf(false) }
    var wasOffline by remember { mutableStateOf(!networkAvailable) }
    var manualRefresh by remember { mutableStateOf(false) }
    val refreshing = loading || cloudRefreshing
    LaunchedEffect(refreshing) { if (!refreshing) manualRefresh = false }
    LaunchedEffect(networkAvailable) {
        if (networkAvailable && wasOffline && !busy) refresh()
        wasOffline = !networkAvailable
        if (networkAvailable) {
            while (true) {
                delay(15_000)
                if (!busy) refresh()
            }
        }
    }
    LaunchedEffect(manualRefreshUntil) {
        delay((manualRefreshUntil - SystemClock.elapsedRealtime()).coerceAtLeast(0))
        throttled = false
    }

    val configuration = LocalConfiguration.current
    val landscape = configuration.screenWidthDp > configuration.screenHeightDp
    val dark = isLobsterInDarkTheme()
    val border = MaterialTheme.colorScheme.outline
    val divider = if (dark) Color.White.copy(alpha = .08f) else border
    val success = if (dark) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val cardShape = HomePanelShape(18.dp)
    val tertiary = if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
    val skeleton = if (dark) Color(0xFF141720) else LobsterColors.Surface
    LobsterBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.background,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = landscape || configuration.fontScale >= 1.5f),
        modifier = Modifier.padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
        shape = HomePanelShape(36.dp),
        dragHandle = {
            Box(Modifier.fillMaxWidth().height(12.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size(36.dp, 4.dp).background(secondary.copy(alpha = .5f), RoundedCornerShape(2.dp)))
            }
        },
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight()) {
            Row(
                Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 2.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text(if (onCloud != null) "选择运行位置" else "选择设备"),
                    Modifier.weight(1f).semantics { heading() },
                    style = LobsterTypography.SectionTitle, color = titleTextColor(),
                )
                PickerHeaderIconButton(
                    text(if (onCloud != null) "刷新运行位置" else "刷新电脑列表"), LobsterIconName.Refresh, dimmed = !networkAvailable,
                    enabled = networkAvailable && ((!loading && !throttled) || (onCloud != null && !cloudRefreshing)),
                    onClick = { manualRefresh = true; onManualRefresh() }, progressing = manualRefresh && refreshing,
                )
                PickerHeaderIconButton(text("关闭"), LobsterIconName.Close, onClick = onDismiss)
            }
            Column(
                Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 24.dp),
                verticalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                if (onCloud != null) Surface(modifier = Modifier.homePanelBorder(cardShape, .5.dp, border), color = MaterialTheme.colorScheme.surface, shape = cardShape) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).background(devicePickerRowColor(cloudSelected)).alpha(if (cloudSelectable) 1f else .6f).semantics { selected = cloudSelected }
                        .clickable(enabled = cloudSelectable, onClick = onCloud).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (configuration.fontScale < 1.5f) DevicePickerBadge(LobsterIconName.Cloud, cloudSelected, cloudSelectable)
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(text("云端运行"), style = LobsterTypography.CardTitle.copy(fontSize = 15.sp), color = if (cloudSelectable) titleTextColor() else if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText)
                            cloudSubtitle?.let { Text(text(it), style = LobsterTypography.Caption, color = secondary, maxLines = if (configuration.fontScale >= 1.5f) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis) }
                        }
                        DevicePickerSelection(cloudSelected)
                    }
                }
                if (!networkAvailable) DevicePickerHint(text("网络不可用，显示上次同步的电脑状态"))
                val message = if (selectionError) text("设备信息正在同步，请稍后重试") else error
                if (message != null) DevicePickerHint(message)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(text("我的电脑"), Modifier.padding(start = 4.dp).semantics { heading() },
                        style = LobsterTypography.Caption.copy(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = secondary)
                    if (devices.isEmpty() && loading) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 62.dp).clip(cardShape)
                            .background(MaterialTheme.colorScheme.surface).homePanelBorder(cardShape, .5.dp, border)
                            .padding(horizontal = 14.dp, vertical = 12.dp)
                            .semantics { contentDescription = text("正在刷新电脑列表…"); liveRegion = LiveRegionMode.Polite },
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            if (configuration.fontScale < 1.5f) Box(Modifier.size(36.dp).background(skeleton, HomePanelShape(10.dp)))
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Box(Modifier.size(132.dp, 14.dp).background(skeleton, HomePanelShape(4.dp)))
                                Box(Modifier.size(64.dp, 11.dp).background(skeleton, HomePanelShape(3.5.dp)))
                            }
                        }
                    }
                    if (devices.isEmpty() && !loading && onManageComputers == null) {
                        Surface(Modifier.fillMaxWidth().homePanelBorder(cardShape, .5.dp, border), color = MaterialTheme.colorScheme.surface, shape = cardShape) {
                            Text(text("暂无电脑，请先在设备管理中连接电脑"), Modifier.padding(16.dp),
                                color = secondary, style = LobsterTypography.SecondaryBody)
                        }
                    }
                    if (devices.isNotEmpty()) {
                        Column(
                            Modifier.fillMaxWidth()
                                .clip(cardShape)
                                .background(MaterialTheme.colorScheme.surface).homePanelBorder(cardShape, .5.dp, border),
                        ) {
                            RemoteDeviceSelection.sortedForSwitcher(devices).forEachIndexed { index, device ->
                                key(device.id) {
                                    DevicePickerRow(
                                        device = device,
                                        name = RemoteDeviceSelection.label(device, devices),
                                        status = statusText(device),
                                        presentation = presentation(device),
                                        isSelected = device.id == selectedDeviceId,
                                        success = success,
                                        largeText = configuration.fontScale >= 1.5f,
                                    ) {
                                        if (onSelect(device)) onDismiss() else selectionError = true
                                    }
                                    if (index < devices.lastIndex) HorizontalDivider(
                                        Modifier.padding(start = if (configuration.fontScale >= 1.5f) 14.dp else 62.dp),
                                        thickness = .5.dp, color = divider)
                                }
                            }
                        }
                    }
                    if (onManageComputers != null && (devices.isNotEmpty() || !loading)) {
                        val empty = devices.isEmpty()
                        Surface(modifier = Modifier.padding(top = if (empty) 0.dp else 2.dp).homePanelBorder(cardShape, .5.dp, border),
                            shape = cardShape, color = MaterialTheme.colorScheme.surface) {
                            Row(Modifier.fillMaxWidth().heightIn(min = if (empty) 62.dp else 50.dp)
                                .clickable(role = Role.Button, onClick = onManageComputers).padding(horizontal = 14.dp, vertical = if (empty) 12.dp else 13.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                if (configuration.fontScale < 1.5f) {
                                    if (empty) DevicePickerBadge(LobsterIconName.Computer)
                                    else Box(Modifier.width(36.dp), contentAlignment = Alignment.Center) {
                                        LobsterIcon(LobsterIconName.CirclePlus, 17.dp, tint = supportingIconColor())
                                    }
                                }
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                    Text(text(if (empty) "连接你的电脑" else "管理或连接更多电脑"),
                                        style = LobsterTypography.Emphasis.copy(fontSize = if (empty) 15.sp else 14.5.sp, fontWeight = if (empty) FontWeight.SemiBold else FontWeight.Medium),
                                        color = if (empty) titleTextColor() else MaterialTheme.colorScheme.onSurface)
                                    if (empty) Text(text("用手机远程指挥电脑操作本地文件与工具"),
                                        style = LobsterTypography.Caption, color = secondary)
                                }
                                LobsterIcon(LobsterIconName.ChevronRight, 11.5.dp, tint = tertiary)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun devicePickerRowColor(selected: Boolean): Color {
    if (!selected) return MaterialTheme.colorScheme.surface
    return (if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogFilterSelectedSurface
        else LobsterColors.CatalogFilterSelectedSurface).copy(alpha = .62f)
}

@Composable
private fun DevicePickerBadge(icon: LobsterIconName, selected: Boolean = false, available: Boolean = true) {
    val dark = isLobsterInDarkTheme()
    val shape = HomePanelShape(10.dp)
    val fill = if (selected) { if (dark) Color(0xFF2C3144) else Color.White }
        else if (dark) Color(0xFF141720) else LobsterColors.Surface
    Box(Modifier.size(36.dp).background(fill, shape)
        .homePanelBorder(shape, .5.dp, MaterialTheme.colorScheme.outline), contentAlignment = Alignment.Center) {
        LobsterIcon(icon, if (icon == LobsterIconName.Cloud) 16.5.dp else 18.dp,
            tint = if (available) titleTextColor() else supportingIconColor())
    }
}

@Composable
private fun DevicePickerHint(message: String) {
    val shape = HomePanelShape(14.dp)
    Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface, shape)
        .homePanelBorder(shape, .5.dp, MaterialTheme.colorScheme.outline)
        .padding(horizontal = 14.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        LobsterIcon(LobsterIconName.InfoCircle, 15.dp, modifier = Modifier.padding(top = 2.dp),
            tint = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning)
        Text(message, color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
    }
}

@Composable
private fun DevicePickerRow(
    device: RemoteDesktop,
    name: String,
    status: String,
    presentation: RemoteDesktopVisualState,
    isSelected: Boolean,
    success: Color,
    largeText: Boolean,
    onClick: () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 62.dp).background(devicePickerRowColor(isSelected))
            .alpha(if (!device.hasReadAccess) .55f else if (pressed) .65f else 1f)
            .semantics { selected = isSelected; stateDescription = status }
            .clickable(interactionSource = interaction, indication = null,
                enabled = device.hasReadAccess, role = Role.Button, onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        val syncError = device.isOnline && device.hasReadAccess && presentation == RemoteDesktopVisualState.SYNC_ERROR
        val ready = device.availableForHomeTask && presentation.isOnlineConnected && !syncError
        val connected = device.isOnline && device.hasReadAccess && !device.isSyncOnly && presentation != RemoteDesktopVisualState.REMOTE_DISABLED
        val warning = if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
        if (!largeText) DevicePickerBadge(LobsterIconName.Computer, isSelected, ready)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(name, maxLines = if (largeText) Int.MAX_VALUE else 2,
                overflow = TextOverflow.Ellipsis, style = LobsterTypography.CardTitle.copy(fontSize = 15.sp), color = titleTextColor())
            val statusColor = when {
                ready -> success
                syncError -> warning
                else -> MaterialTheme.colorScheme.onSurfaceVariant
            }
            val dotColor = when {
                ready -> if (isLobsterInDarkTheme()) LobsterColors.DarkStatusOnline else LobsterColors.StatusOnline
                syncError || connected -> warning
                else -> if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
            }
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).background(dotColor, androidx.compose.foundation.shape.CircleShape))
                Text(status, style = LobsterTypography.Caption, color = statusColor)
            }
        }
        DevicePickerSelection(isSelected)
    }
}

@Composable
private fun DevicePickerSelection(selected: Boolean) {
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
        if (selected) Box(Modifier.size(20.dp).background(primaryActionSurface(), RoundedCornerShape(50)),
            contentAlignment = Alignment.Center) {
            LobsterIcon(LobsterIconName.Check, 10.5.dp, tint = primaryActionText())
        }
    }
}

@Composable
private fun PickerHeaderIconButton(label: String, icon: LobsterIconName, enabled: Boolean = true, onClick: () -> Unit, dimmed: Boolean = false, progressing: Boolean = false) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Box(
        Modifier.size(44.dp).alpha(if (dimmed) .45f else if (pressed) .65f else 1f)
            .semantics { contentDescription = label }
            .clickable(interactionSource = interaction, indication = null,
                enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(34.dp).background(MaterialTheme.colorScheme.surface, RoundedCornerShape(50))
            .border(.5.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(50)), contentAlignment = Alignment.Center) {
            if (progressing) LobsterActivityIndicator(Modifier.size(15.dp)) else LobsterIcon(icon, 15.dp)
        }
    }
}
