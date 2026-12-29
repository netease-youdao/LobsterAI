@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package com.youdao.lobsterai

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import android.view.WindowManager
import androidx.activity.compose.LocalActivity

internal fun RemoteDevicesClient?.scheduleDevices(snapshot: RemoteDesktopSnapshot?): List<RemoteDesktop> {
    if (this == null || !desktopSchedulesSupported && !historyReadable) return emptyList()
    return snapshot?.items.orEmpty().filter { it.hasReadAccess && it.grantActive && it.remoteEnabled && it.blockReason == null }
}

internal class ScheduleLocations(val nav: ScheduleNavigation, val cloud: Boolean, val devices: List<RemoteDesktop>) {
    val selected get() = devices.firstOrNull { it.id == nav.desktopId }
    val multiple get() = devices.size + (if (cloud) 1 else 0) > 1
    var choosing by mutableStateOf(false)
    var creating by mutableStateOf(false)
    val cloudLabel get() = scheduleText("云端", "Cloud")
    val allLabel get() = scheduleText("所有设备", "All devices")

    fun choose(id: String?, all: Boolean = false) {
        nav.locationChosen = true
        nav.allLocations = all
        nav.desktopId = id
        nav.desktopAccess = null
        nav.desktopCanCreate = false
        nav.desktopFilter = DesktopFilter.ALL
        nav.desktopResults = false
        nav.createAtLocation = creating
        creating = false
        choosing = false
    }

    fun requestCreation() {
        creating = true
        choosing = true
    }
}

@Composable
internal fun ScheduleHub(
    cloud: CloudWorkspace, client: RemoteDevicesClient?, snapshot: RemoteDesktopSnapshot?,
    foreground: Boolean, drawerOpen: Boolean, online: Boolean, openDrawer: () -> Unit,
    onHome: () -> Unit, rediscover: suspend () -> Unit, compose: (String) -> Unit,
    openSession: (RemoteSessionSummary) -> Unit, open: (ScheduleOccurrence) -> Unit,
) = key(cloud, cloud.scheduleNavigation) {
    val nav = cloud.scheduleNavigation
    val devices = client.scheduleDevices(snapshot)
    val locations = remember(nav, devices, cloud.caps.offersSchedules) {
        ScheduleLocations(nav, cloud.caps.offersSchedules, devices)
    }
    val device = locations.selected
    val chooseFirst = !nav.locationChosen && !locations.cloud && devices.isNotEmpty()
    LaunchedEffect(chooseFirst, locations, cloud.discovering) {
        if (chooseFirst && !cloud.discovering) {
            if (devices.size == 1) locations.choose(devices.single().id) else locations.choosing = true
        } else if (locations.cloud && !nav.locationChosen) nav.locationChosen = true
        if (!locations.multiple) nav.allLocations = false
    }
    when {
        chooseFirst || (nav.desktopId != null && (device == null || client?.activityTimingNamespace == null)) -> {
            Column(Modifier.fillMaxSize().statusBarsPadding()) {
                ScheduleEditorHeader(scheduleTitle, onHome)
                if (!chooseFirst) Text(scheduleText("该电脑不可用或访问权限已变化。", "Computer unavailable or access changed."),
                    Modifier.padding(16.dp))
                TextButton({ locations.choosing = true }, Modifier.fillMaxWidth()) {
                    Text(scheduleText("选择执行位置", "Choose location"))
                }
            }
        }
        device != null && client != null -> {
            // Keep desktop instructions and results out of Android's recent-apps snapshots.
            val window = LocalActivity.current?.window
            DisposableEffect(window) {
                val flag = WindowManager.LayoutParams.FLAG_SECURE
                val secure = window != null && window.attributes.flags and flag != 0
                if (!secure) window?.addFlags(flag)
                onDispose { if (!secure) window?.clearFlags(flag) }
            }
            if (foreground && !drawerOpen) {
                key(client, client.activityTimingNamespace, client.connectionEpoch, device.id, device.grantId,
                    device.hasControlAccess, client.desktopSchedulesSupported, client.historyReadable) {
                    val memory = remember { DesktopSummaryMemory() }
                    key(device.isOnline, online) {
                        DesktopScheduleScreen(device, client, online, locations, memory, openDrawer, onHome, openSession)
                    }
                }
            }
        }
        else -> CloudScheduleScreen(cloud, foreground, drawerOpen, online, openDrawer, onHome, rediscover,
            compose, open, locations.takeIf { devices.isNotEmpty() })
    }
    if (foreground && locations.choosing) {
        LobsterBottomSheet(onDismissRequest = { locations.choosing = false; locations.creating = false }) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp)) {
                Text(if (locations.creating) scheduleText("选择执行位置", "Choose where to run")
                    else scheduleText("选择查看范围", "Choose a location"),
                    Modifier.semantics { heading() }, style = LobsterTypography.SectionTitle)
                if (!locations.creating && locations.multiple) {
                    PickerOption(locations.allLabel, nav.allLocations) { locations.choose(nav.desktopId, true) }
                }
                if (locations.cloud) {
                    PickerOption(locations.cloudLabel, !nav.allLocations && nav.desktopId == null) {
                        cloud.schedules.results = false
                        locations.choose(null)
                    }
                }
                if (devices.isNotEmpty()) Text(scheduleText("我的电脑", "My computers"), style = LobsterTypography.Emphasis)
                for (target in devices) {
                    val status = if (target.isOnline) scheduleText("在线", "Online") else scheduleText("离线", "Offline")
                    val known = target.id == nav.desktopId && !nav.desktopAccess.isNullOrBlank()
                    val access = when {
                        client?.desktopSchedulesSupported != true -> scheduleText("仅结果", "Results only")
                        known -> nav.desktopAccess
                        else -> scheduleText("权限待确认", "Check access")
                    }
                    DevicePickerRow(target, listOfNotNull(target.metadataSummary.takeIf(String::isNotBlank), status, access)
                        .joinToString(" · "), if (target.isOnline) RemoteDesktopVisualState.AVAILABLE else RemoteDesktopVisualState.OFFLINE,
                        !nav.allLocations && nav.desktopId == target.id, MaterialTheme.colorScheme.primary,
                        LocalConfiguration.current.fontScale >= 1.5f,
                        enabled = !locations.creating || (target.isOnline && target.hasControlAccess &&
                            client?.desktopSchedulesSupported == true && (!known || nav.desktopCanCreate))) {
                        locations.choose(target.id)
                    }
                }
            }
        }
    }
}

@Composable
internal fun ScheduleLocationBar(locations: ScheduleLocations) {
    val nav = locations.nav
    val selected = locations.selected
    val label = selected?.displayName ?: locations.cloudLabel
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        TextButton({ locations.choosing = true }) {
            LobsterIcon(if (selected == null) LobsterIconName.Cloud else LobsterIconName.Computer, 16.dp)
            Text((if (nav.allLocations) locations.allLabel else label) + " ▾", Modifier.padding(start = 6.dp))
        }
    }
    if (nav.allLocations) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val groups = buildList<Pair<String?, String>> {
                if (locations.cloud) add(null to locations.cloudLabel)
                locations.devices.forEach { add(it.id to it.displayName) }
            }
            groups.forEach { (id, name) ->
                val expanded = nav.desktopId == id
                FilterChip(expanded, onClick = { locations.choose(id, !expanded) },
                    label = { Text(name + if (expanded) " ›" else "") })
            }
        }
    }
}
