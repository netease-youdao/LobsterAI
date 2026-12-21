package com.youdao.lobsterai

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.key
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** iOS sidebar metrics only. Do not apply these styles to the global Material theme. */
internal object DrawerVisuals {
    val horizontalPadding = 24.dp
    val itemSpacing = 12.dp
    val recentRowSpacing = 8.dp
    val menuSpacing = 2.dp
    val sectionLabel = LobsterTypography.Caption.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
    val menu = LobsterTypography.CardTitle
    val heading = LobsterTypography.CardTitle
    val title = LobsterTypography.SecondaryBody
    val subtitle = LobsterTypography.Caption
    val hint = LobsterTypography.SecondaryBody
    val error = LobsterTypography.SecondaryBody
    val accountTitle = LobsterTypography.CardTitle
}

@Immutable
internal data class DrawerPalette(
    val primary: Color,
    val secondary: Color,
    val tertiary: Color,
    val separator: Color,
    val iconSurface: Color,
    val accountSurface: Color,
    val accountSurfaceEnd: Color,
    val accountAvatarSurface: Color,
    val accountAccent: Color,
    val accountSecondary: Color,
    val selectedSurface: Color,
    val actionSurface: Color,
)

// Shared primary label tokens; supporting labels retain the iOS semantic colors.
private val LightDrawerPalette = DrawerPalette(LobsterColors.PrimaryText, Color(0x993C3C43), Color(0x4C3C3C43),
    Color(0xFF3C3C43).copy(alpha = 0.12f), LobsterColors.ElevatedSurface, Color(0xFFF0EFFA), LobsterColors.Surface,
    Color(0xFFE2E1F5), Color(0xFF4547D6), Color(0xFF626570), Color(0xFFEAECEF), Color(0xFFEEEFF5))
private val DarkDrawerPalette = DrawerPalette(LobsterColors.DarkPrimaryText, Color(0x99EBEBF5), Color(0x4CEBEBF5),
    Color(0xFF545458).copy(alpha = 0.5f), LobsterColors.DarkElevatedSurface, Color(0xFF272635), LobsterColors.DarkSurface,
    Color(0xFF393750), Color(0xFFB3B5FF), Color(0xFFACAEB8), Color(0xFF1E222E), Color(0xFF292A32))

@Composable
internal fun drawerPalette(): DrawerPalette = if (isLobsterInDarkTheme()) DarkDrawerPalette else LightDrawerPalette

@Composable
internal fun drawerGroupIconSize() = (36f * LocalDensity.current.fontScale).coerceIn(36f, 48f).dp

@Composable
internal fun DrawerGroupTitle(title: String, modifier: Modifier = Modifier) {
    Text(title, modifier, color = drawerPalette().primary, style = DrawerVisuals.heading,
        maxLines = if (LocalDensity.current.fontScale >= 1.5f) Int.MAX_VALUE else 2, overflow = TextOverflow.Ellipsis)
}

@Composable
internal fun DrawerBrandBar(searchLabel: String, search: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 10.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            "LobsterAI",
            modifier = Modifier.weight(1f),
            color = drawerPalette().primary,
            style = LobsterTypography.SectionTitle.copy(fontSize = 21.sp, fontWeight = FontWeight.Bold, letterSpacing = (-0.4).sp),
        )
        androidx.compose.material3.IconButton(onClick = search, modifier = Modifier.size(44.dp)) {
            Box(Modifier.size(36.dp).homeSoftShadow(18.dp, LobsterColors.SurfaceShadow.copy(alpha = .027f), 4.dp, 1.5.dp)
                .background(drawerPalette().iconSurface, CircleShape)
                .border(.5.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.Search, 17.dp, contentDescription = searchLabel)
            }
        }
    }
}

@Composable
internal fun DrawerMenuRow(label: String, icon: LobsterIconName, selected: Boolean = false, status: String? = null, online: Boolean? = null, onClick: () -> Unit) {
    val colors = drawerPalette()
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp)
            .heightIn(min = 44.dp).clip(RoundedCornerShape(11.dp))
            .background(if (selected) colors.selectedSurface else Color.Transparent)
            .semantics { this.selected = selected }
            .homeClickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(11.dp),
    ) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            LobsterIcon(icon, 18.dp, tint = colors.primary)
        }
        Text(label, modifier = Modifier.weight(1f), color = colors.primary, style = DrawerVisuals.menu.copy(fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium))
        if (status != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                if (online != null) Box(Modifier.size(6.dp).background(if (online) RemoteDevicePalette.online else colors.tertiary, CircleShape))
                Text(status, color = if (online == true) colors.secondary else colors.tertiary, style = LobsterTypography.Caption.copy(fontSize = 12.5.sp))
                ProfileDisclosure(colors.tertiary.copy(alpha = colors.tertiary.alpha * .8f), 10.dp)
            }
        }
    }
}

@Composable
internal fun DrawerRecentTaskRow(
    title: String,
    selected: Boolean = false,
    completedUnread: Boolean = false,
    loading: Boolean = false,
    session: RemoteSessionSummary? = null,
    active: Boolean = true,
    failedUnread: Boolean = false,
    needsAttention: Boolean = false,
    source: TaskSource? = null,
    scheduled: Boolean = false,
    onClick: () -> Unit,
) {
    val colors = drawerPalette()
    val border = if (isLobsterInDarkTheme()) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    SessionListActionItem(
        session,
        Modifier.fillMaxWidth().padding(horizontal = 10.dp),
        menuLeadingOffset = 10.dp,
        onClick = onClick,
    ) { interaction, lifted ->
        Row(
            Modifier.fillMaxWidth()
                .heightIn(min = 44.dp).clip(RoundedCornerShape(12.dp))
                .border(0.5.dp, if (selected && !lifted) border else Color.Transparent, RoundedCornerShape(12.dp))
                .background(if (lifted) sessionLiftedColor(isLobsterInDarkTheme()) else if (selected) colors.selectedSurface else Color.Transparent)
                .semantics { this.selected = selected }
                .then(interaction)
                .padding(horizontal = 10.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(if (session?.isForked == true) 6.dp else 12.dp),
        ) {
            if (scheduled) {
                val tint = if (selected) colors.secondary else colors.tertiary
                Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) {
                    if (source != null) LobsterIcon(LobsterIconName.Cloud, 15.dp, tint = tint,
                        modifier = Modifier.align(Alignment.TopStart))
                    LobsterIcon(LobsterIconName.ActivitySchedule, if (source == null) 16.dp else 11.dp, tint = tint,
                        modifier = if (source == null) Modifier else Modifier.align(Alignment.BottomEnd)
                            .background(if (selected) colors.selectedSurface else MaterialTheme.colorScheme.background, CircleShape),
                        contentDescription = scheduleTitle)
                }
            } else if (source != null) LobsterIcon(if (source == TaskSource.CLOUD) LobsterIconName.Cloud else LobsterIconName.Computer,
                12.5.dp, tint = if (selected) colors.secondary else colors.tertiary, contentDescription = L10n.source(source.label))
            if (session?.isForked == true) SessionForkIcon(tint = if (selected || source == null) colors.secondary else colors.tertiary)
            Text(title,
                modifier = Modifier.weight(1f),
                color = colors.primary,
                maxLines = if (LocalDensity.current.fontScale >= 1.5f) Int.MAX_VALUE else 1,
                overflow = TextOverflow.Ellipsis,
                style = DrawerVisuals.title.copy(fontSize = 16.sp))
            when {
                needsAttention -> DrawerPendingBadge()
                loading -> DrawerTaskLoadingIndicator(colors.primary, active = active)
                failedUnread -> DrawerFailureBadge()
                completedUnread -> RemoteCompletedUnreadDot()
            }
        }
    }
}

@Composable
internal fun DrawerViewAllRow(label: String, onClick: () -> Unit) {
    val colors = drawerPalette()
    Row(
        Modifier.fillMaxWidth().padding(horizontal = DrawerVisuals.horizontalPadding)
            .heightIn(min = 48.dp)
            .homeClickable(onClick = onClick)
            .padding(start = 36.dp + DrawerVisuals.itemSpacing),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(label,
            color = colors.secondary,
            modifier = Modifier.weight(1f, fill = false),
            style = LobsterTypography.SecondaryBody)
        LobsterIcon(LobsterIconName.ChevronRight, 14.dp, tint = colors.secondary)
    }
}

@Composable
internal fun DrawerAccountRow(name: String, subtitle: String?, signedIn: Boolean = true, avatarUrl: String? = null,
    settingsLabel: String = L10n.source("我的"), onSettings: (() -> Unit)? = null, trailing: (@Composable () -> Unit)? = null, onClick: () -> Unit) {
    val colors = drawerPalette()
    val dark = isLobsterInDarkTheme()
    val canvas = if (dark) LobsterColors.DarkDrawerCanvas else LobsterColors.DrawerCanvas
    Row(Modifier.fillMaxWidth().background(canvas).navigationBarsPadding()
        .padding(start = 18.dp, end = if (signedIn) 6.dp else 18.dp, top = 10.dp, bottom = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.weight(1f).heightIn(min = 48.dp).homeClickable(onClick = onClick),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            key(avatarUrl, signedIn) { DrawerAccountAvatar(avatarUrl.takeIf { signedIn }) }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(name, color = titleTextColor(), maxLines = 1, overflow = TextOverflow.Ellipsis,
                    style = LobsterTypography.CardTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.Medium))
                if (!subtitle.isNullOrBlank()) {
                    Text(subtitle, color = if (dark) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText,
                        maxLines = if (LocalDensity.current.fontScale >= 1.5f) Int.MAX_VALUE else 1,
                        overflow = TextOverflow.Ellipsis, style = DrawerVisuals.subtitle.copy(fontSize = 12.sp))
                }
            }
            if (!signedIn) LobsterIcon(LobsterIconName.ChevronRight, 13.dp, tint = colors.tertiary)
        }
        if (signedIn) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                trailing?.invoke()
                androidx.compose.material3.IconButton(onClick = onSettings ?: onClick, modifier = Modifier.size(48.dp)) {
                    LobsterIcon(LobsterIconName.Settings, 20.dp, tint = supportingIconColor(), contentDescription = settingsLabel)
                }
            }
        }
    }
}

@Composable
internal fun DrawerAccountAvatar(url: String?) {
    val directory = LocalContext.current.applicationContext.cacheDir
    val image by produceState<androidx.compose.ui.graphics.ImageBitmap?>(null, url) {
        if (url != null) value = withContext(Dispatchers.IO) {
            try {
                ExpertAvatarStore.decode(accountAvatarClient(directory).get(url, 2 * 1024 * 1024, image = true))?.asImageBitmap()
            } catch (_: java.io.IOException) { null }
        }
    }
    val base = if (isLobsterInDarkTheme()) Color(0xFFF1F3F8) else Color(0xFF141720)
    val modifier = Modifier.size((28f * LocalDensity.current.fontScale).coerceAtMost(34f).dp)
        .clip(CircleShape).background(base.copy(alpha = .11f))
    val bitmap = image
    if (bitmap != null) androidx.compose.foundation.Image(bitmap, null,
        modifier.border(.5.dp, drawerPalette().tertiary.copy(alpha = .2f), CircleShape), contentScale = ContentScale.Crop)
    else androidx.compose.foundation.Canvas(modifier) {
        val unit = size.minDimension / 32
        val ink = base.copy(alpha = .58f)
        drawCircle(ink, 6 * unit, Offset(16 * unit, 12 * unit))
        drawCircle(ink, 14 * unit, Offset(16 * unit, 35 * unit))
    }
}

private var avatarClient: ExpertAvatarHttpClient? = null
@Synchronized
private fun accountAvatarClient(directory: java.io.File): ExpertAvatarHttpClient =
    avatarClient ?: ExpertAvatarHttpClient(java.io.File(directory, "account-avatars")).also { avatarClient = it }

@Composable
internal fun DrawerLoggedOutGuide(
    title: String,
    subtitle: String,
    actionLabel: String,
    onLogin: () -> Unit,
) {
    val dark = isLobsterInDarkTheme()
    val colors = drawerPalette()
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val cardShape = RoundedCornerShape(14.dp)
    val buttonShape = RoundedCornerShape(10.dp)
    Column(
        modifier = Modifier.fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 16.dp)
            .clip(cardShape)
            .background(colors.actionSurface)
            .border(0.5.dp, border, cardShape)
            .padding(horizontal = 18.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(44.dp)
                .background(colors.iconSurface, CircleShape)
                .border(0.5.dp, border, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            LobsterIcon(LobsterIconName.Computer, 22.dp, tint = supportingIconColor())
        }
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                title,
                color = titleTextColor(),
                textAlign = TextAlign.Center,
                style = LobsterTypography.CardTitle,
            )
            Text(
                subtitle,
                color = colors.accountSecondary,
                textAlign = TextAlign.Center,
                style = LobsterTypography.Caption.copy(lineHeight = 19.sp),
            )
        }
        Box(
            Modifier.heightIn(min = 48.dp)
                .homeClickable(onClick = onLogin)
                .padding(vertical = 2.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.heightIn(min = 44.dp)
                    .clip(buttonShape)
                    .background(primaryActionSurface())
                    .padding(horizontal = 20.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    actionLabel,
                    color = primaryActionText(),
                    style = LobsterTypography.Emphasis,
                )
            }
        }
    }
}
