package com.youdao.lobsterai

import android.util.Log
import androidx.annotation.DrawableRes
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Presentation only; account loading, retries and navigation stay with the caller. */
internal object ProfileVisuals {
    val sectionSpacing = 16.dp
    val identity = LobsterTypography.PageTitle
    val balance = LobsterTypography.SecondaryBody
    val caption = LobsterTypography.SecondaryBody
    val entry = LobsterTypography.Emphasis
    val menu = LobsterTypography.CardTitle
    val language = LobsterTypography.SecondaryBody

    // UIKit segmented-control surfaces: neutral system fill and a raised selection.
    val themeTrackLight = Color(0x1F767680)
    val themeTrackDark = Color(0x3D767680)
    val themeSelectionLight = Color.White
    val themeSelectionDark = Color(0xFF636366)
}

@Composable
internal fun profileCanvas() = if (isLobsterInDarkTheme()) LobsterColors.DarkSurface else LobsterColors.Surface

@Composable
internal fun Modifier.profileCard(radius: Int = 18): Modifier {
    val shape = RoundedCornerShape(radius.dp)
    val color = if (isLobsterInDarkTheme()) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val borderColor = if (isLobsterInDarkTheme()) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    return clip(shape).background(color).border(0.5.dp, borderColor, shape)
}

@Composable
internal fun ProfileNavigationIcon(icon: LobsterIconName, label: String, modifier: Modifier = Modifier) {
    Box(modifier.size(40.dp).glassControl(navigationControl = true), contentAlignment = Alignment.Center) {
        val isBack = icon == LobsterIconName.ChevronLeft
        Icon(painterResource(if (isBack) R.drawable.profile_navigation_back else icon.drawable), label,
            modifier = Modifier.size(if (isBack) 16.5.dp else 17.dp), tint = drawerPalette().primary)
    }
}

@Composable
private fun ProfileRowSymbol(icon: LobsterIconName, tint: Color, language: AppLanguage) {
    val resource = when (icon) {
        LobsterIconName.DocumentText -> R.drawable.profile_bill_document
        LobsterIconName.Lock -> R.drawable.profile_privacy_lock
        LobsterIconName.Trash -> R.drawable.profile_cache_trash
        LobsterIconName.InfoCircle -> R.drawable.profile_about_circle
        LobsterIconName.FeedbackCircle -> R.drawable.profile_help_circle
        LobsterIconName.Photo -> R.drawable.profile_photo
        LobsterIconName.TextSize -> if (language == AppLanguage.SIMPLIFIED_CHINESE)
            R.drawable.profile_font_zh else R.drawable.profile_font_latin
        else -> icon.drawable
    }
    Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
        // The two localized letters span a wider baseline than the other symbols.
        if (icon == LobsterIconName.Logout) LobsterIcon(icon, 19.dp, tint = tint)
        else Icon(painterResource(resource), null,
            modifier = Modifier.requiredSize(if (icon == LobsterIconName.TextSize) 23.dp else 19.dp), tint = tint)
    }
}

@Composable
internal fun ProfileSymbol(@DrawableRes resource: Int, size: Dp, tint: Color, modifier: Modifier = Modifier) {
    Icon(painterResource(resource), null, modifier.size(size), tint = tint)
}

@Composable
internal fun ProfileDisclosure(tint: Color, size: Dp = 12.dp) {
    ProfileSymbol(R.drawable.profile_disclosure, size, tint)
}

@Composable
internal fun ProfileAboutRow(title: String, detail: String? = null, subtitle: String? = null, onClick: () -> Unit) {
    val colors = drawerPalette()
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick)
        .heightIn(min = 54.dp).padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, color = colors.primary, style = LobsterTypography.Body.copy(fontSize = 15.sp))
            if (subtitle != null) Text(subtitle, color = colors.secondary, style = LobsterTypography.Caption)
        }
        if (detail != null) {
            Text(detail, Modifier.weight(1f), textAlign = TextAlign.End,
                color = colors.secondary, style = LobsterTypography.SecondaryBody)
        }
        ProfileDisclosure(colors.tertiary)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProfileOpenSourceCard(language: AppLanguage, openLink: (String) -> Unit) {
    val colors = drawerPalette()
    Column(Modifier.fillMaxWidth().profileCard().padding(horizontal = 18.dp, vertical = 16.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ProfileSymbol(R.drawable.profile_github_mark, 24.dp, colors.primary)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(L10n.text("profile.about.open_source.title", language),
                    color = colors.primary, style = LobsterTypography.CardTitle)
                Text(L10n.text("profile.about.open_source.prompt", language),
                    color = colors.secondary, style = LobsterTypography.SecondaryBody)
            }
        }
        FlowRow(Modifier.fillMaxWidth(), maxItemsInEachRow = if (LocalDensity.current.fontScale >= 1.4f) 1 else 2,
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            OpenSourceButton(L10n.text("profile.about.open_source.star", language),
                R.drawable.profile_star, Color(0xFFFBBF24), Modifier.weight(1f)) {
                openLink(AppConfiguration.REPOSITORY_URL)
            }
            OpenSourceButton(L10n.text("profile.about.open_source.fork", language),
                R.drawable.profile_repo_forked, colors.primary, Modifier.weight(1f)) {
                openLink(AppConfiguration.FORK_URL)
            }
        }
    }
}

@Composable
private fun OpenSourceButton(title: String, @DrawableRes icon: Int, tint: Color, modifier: Modifier, onClick: () -> Unit) {
    val background = if (isLobsterInDarkTheme()) profileCanvas() else LobsterColors.SwitchOn.copy(alpha = .12f)
    Row(modifier.clip(RoundedCornerShape(12.dp)).background(background)
        .clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically) {
        ProfileSymbol(icon, 16.dp, tint)
        Text(title, style = LobsterTypography.Emphasis, color = drawerPalette().primary)
    }
}

internal fun ProfileSubscription?.planActionLabel(language: AppLanguage): String =
    this?.employeeDiscountLabel(language) ?: if (this?.isTrial == true) {
        storageText("升级", "Upgrade", language)
    } else {
        storageText("查看套餐", "View plans", language)
    }

@Composable
internal fun ProfileOverview(modifier: Modifier = Modifier, name: String, language: String,
    subscription: ProfileSubscription?,
    balanceLabel: String, planName: String, languageLabel: String, privacyLabel: String,
    logoutLabel: String, onLanguage: () -> Unit,
    onPrivacy: () -> Unit, onAbout: () -> Unit, onVersion: () -> Unit, onLogout: () -> Unit,
    appearance: AppAppearanceStore? = null, languageCode: AppLanguage = AppLanguage.ENGLISH,
    onFeedback: (() -> Unit)? = null, onFontSize: () -> Unit = {}, onAccountClosure: (() -> Unit)? = null, onUsage: (() -> Unit)? = null,
    onPurchase: (() -> Unit)? = null, onBilling: (() -> Unit)? = null,
    beforeClearCache: (() -> Unit)? = null, availableAppVersion: String? = null, onTrial: (() -> Unit)? = null,
    isTeam: Boolean = false, team: TeamProfile? = null, openTeam: (String) -> Unit = {},
    balance: @Composable () -> Unit) {
    val isFreeUser = subscription?.isTrial == true
    val colors = drawerPalette()
    val secondaryText = if (isLobsterInDarkTheme()) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText
    val fontScale = LocalDensity.current.fontScale
    val dark = isLobsterInDarkTheme()
    LaunchedEffect(dark, fontScale) {
        Log.d("LobsterRenderer", "Profile appearance updated dark=$dark font_scale=$fontScale")
    }
    Column(modifier.fillMaxSize().background(profileCanvas()), horizontalAlignment = Alignment.CenterHorizontally) {
        Column(Modifier.weight(1f).widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).navigationContentInset()
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 28.dp)) {
            if (isTeam) {
                TeamProfileCards(name, team, languageCode, openTeam, balance)
            } else Column(Modifier.fillMaxWidth().profileCard()) {
                if (onTrial != null) TrialEntry(languageCode, compact = false, onClick = onTrial)
                Row(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(name, modifier = Modifier.weight(1f, fill = false), maxLines = 1,
                                overflow = TextOverflow.Ellipsis, color = titleTextColor(), style = LobsterTypography.CardTitle)
                            Text(planName, color = if (isFreeUser) secondaryText else purchaseBadgeText(), maxLines = 1,
                                style = LobsterTypography.Caption.copy(fontSize = 11.5.sp, fontWeight = FontWeight.Medium),
                                modifier = Modifier.background(if (isFreeUser) profileCanvas() else purchaseBadgeText().copy(alpha = .12f),
                                    RoundedCornerShape(50)).padding(horizontal = 7.dp, vertical = 3.dp))
                        }
                        if (isFreeUser && onPurchase != null && onTrial == null) Text(storageText("升级解锁更多积分与权益", "Upgrade for more credits and benefits", languageCode),
                            color = colors.secondary, style = LobsterTypography.Caption)
                    }
                    onPurchase?.let { purchase ->
                        Box(Modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = purchase), contentAlignment = Alignment.Center) {
                            Text(subscription.planActionLabel(languageCode),
                                maxLines = 1,
                                style = LobsterTypography.Emphasis, color = if (isFreeUser) primaryActionText() else colors.primary,
                                modifier = Modifier.background(if (isFreeUser) colors.primary else colors.accountSurface,
                                    RoundedCornerShape(50)).padding(horizontal = 14.dp, vertical = 8.dp))
                        }
                    }
                }
                HorizontalDivider(Modifier.padding(horizontal = 18.dp), thickness = 0.5.dp, color = colors.separator)
                Row(Modifier.fillMaxWidth().heightIn(min = 54.dp)
                    .then(if (onUsage != null) Modifier.clickable(role = Role.Button, onClick = onUsage) else Modifier)
                    .padding(horizontal = 18.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    ProfileRowSymbol(LobsterIconName.Sparkles, colors.primary.copy(alpha = .86f), languageCode)
                    Text(balanceLabel, color = colors.primary, modifier = Modifier.weight(1f), style = LobsterTypography.Body.copy(fontSize = 15.sp))
                    balance()
                    if (onUsage != null) ProfileDisclosure(colors.tertiary)
                }
            }
            Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
            Column(Modifier.profileCard()) {
                ProfileMenuRow(languageLabel, LobsterIconName.ProfileLanguageGlobe, language, onLanguage)
                if (appearance != null) {
                    HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                    ProfileThemeRow(appearance, languageCode)
                    HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                    ProfileMenuRow(L10n.text("profile.font_size.title", languageCode), LobsterIconName.TextSize,
                        symbolLanguage = languageCode, value = when {
                            appearance.followsSystemFont -> L10n.text("appearance.theme.system", languageCode)
                            appearance.fontStep == 1 -> L10n.text("appearance.font.standard", languageCode)
                            else -> "${appearance.fontStep + 1} / 5"
                        }, onClick = onFontSize)
                }
                beforeClearCache?.let {
                    HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                    ProfileClearCacheRow(languageCode, it)
                }
            }
            Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
            Column(Modifier.profileCard()) {
                if (onBilling != null) {
                    ProfileMenuRow(billingText("title", languageCode), LobsterIconName.DocumentText,
                        onClick = onBilling, iconTint = colors.primary)
                    HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                }
                ProfileMenuRow(privacyLabel, LobsterIconName.Lock, onClick = onPrivacy)
                if (onFeedback != null) {
                    HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                    ProfileMenuRow(feedbackText("帮助与反馈", "Help & Feedback", languageCode), LobsterIconName.FeedbackCircle, onClick = onFeedback)
                }
            }
            Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
            Column(Modifier.profileCard()) {
                ProfileMenuRow(L10n.text("profile.about.title", languageCode), LobsterIconName.InfoCircle, onClick = onAbout)
                HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = 0.5.dp, color = colors.separator)
                ProfileMenuRow(L10n.text("profile.version.format", languageCode).format(BuildConfig.VERSION_NAME),
                    LobsterIconName.ArrowUpCircle, onClick = onVersion,
                    badgeDescription = availableAppVersion?.let { L10n.text("app.update.message", languageCode).format(it) })
            }
            Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
            Column(Modifier.fillMaxWidth().profileCard()) {
                ProfileMenuRow(logoutLabel, LobsterIconName.Logout, onClick = onLogout, showChevron = false)
            }
            if (onAccountClosure != null) {
                Box(Modifier.align(Alignment.CenterHorizontally).padding(top = 8.dp)
                    .clickable(role = Role.Button, onClick = onAccountClosure)
                    .heightIn(min = 48.dp).padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center) {
                    Text(closureText("closure.entry", languageCode),
                        color = colors.tertiary,
                        textAlign = TextAlign.Center,
                        style = LobsterTypography.Caption)
                }
            }
        }
    }
}

@Composable
private fun compactProfileLayout(): Boolean =
    LocalConfiguration.current.screenWidthDp < 400 && LocalDensity.current.fontScale <= 1f

@Composable
private fun TeamProfileCards(
    name: String, team: TeamProfile?, language: AppLanguage, openTeam: (String) -> Unit,
    loadingOrRetry: @Composable () -> Unit,
) {
    val colors = drawerPalette()
    val dark = isLobsterInDarkTheme()
    val blue = if (dark) LobsterColors.DarkSwitchOn else LobsterColors.SwitchOn
    val body = LobsterTypography.Body.copy(fontSize = 15.sp, lineHeight = 20.sp)
    val compact = compactProfileLayout()
    val inset = if (compact) 14.dp else 18.dp
    val spacing = Arrangement.spacedBy(if (compact) 10.dp else 12.dp)
    Column(Modifier.fillMaxWidth().profileCard()) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = inset), verticalArrangement = spacing) {
            Text(name, color = titleTextColor(), style = LobsterTypography.CardTitle.copy(fontSize = 17.sp),
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (team == null) loadingOrRetry()
            else Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(L10n.text("team.name", language), color = colors.secondary, style = body)
                Text(team.team.name, Modifier.weight(1f, fill = false), color = colors.primary, style = body,
                    maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(L10n.text(if (team.team.administrator) "team.admin" else "team.member", language),
                    Modifier.background(blue.copy(alpha = .1f), RoundedCornerShape(6.dp))
                        .padding(horizontal = 7.dp, vertical = 4.dp),
                    color = if (dark) LobsterColors.DarkDeviceHelpLink else blue,
                    style = LobsterTypography.Caption.copy(fontSize = 12.sp, lineHeight = 15.sp, fontWeight = FontWeight.Medium))
            }
        }
        if (team != null) {
            HorizontalDivider(Modifier.padding(horizontal = 18.dp), thickness = .5.dp, color = colors.separator)
            Column(Modifier.padding(horizontal = 18.dp, vertical = inset), verticalArrangement = spacing) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(L10n.text("team.quota", language), color = colors.primary, style = body)
                    Text(team.formattedQuota() + " " + L10n.text("team.credits", language),
                        Modifier.weight(1f), textAlign = TextAlign.End, color = colors.primary,
                        style = body.copy(fontWeight = FontWeight.Medium, fontFeatureSettings = "tnum"))
                }
                Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(colors.separator)) {
                    Box(Modifier.fillMaxHeight().fillMaxWidth(team.remainingFraction).background(blue, CircleShape))
                }
            }
        }
    }
    if (team == null) return
    Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
    Column(Modifier.fillMaxWidth().profileCard()) {
        val id = team.team.id
        if (team.canManage) {
            ProfileMenuRow(L10n.text("team.console", language), LobsterIconName.TeamConsole,
                onClick = { openTeam("console/$id/overview") })
            HorizontalDivider(Modifier.padding(start = 52.dp, end = 18.dp), thickness = .5.dp, color = colors.separator)
        }
        ProfileMenuRow(L10n.text("team.usage", language), LobsterIconName.TeamUsage,
            onClick = { openTeam("profile/$id") })
    }
}

@Composable
internal fun ProfileMenuRow(label: String, icon: LobsterIconName, value: String? = null,
    onClick: (() -> Unit)? = null, showChevron: Boolean = true, iconTint: Color? = null,
    trailingIcon: LobsterIconName = LobsterIconName.ChevronRight,
    symbolLanguage: AppLanguage = AppLanguage.ENGLISH, badgeDescription: String? = null) {
    val colors = drawerPalette()
    val compact = compactProfileLayout()
    Row(Modifier.fillMaxWidth().heightIn(min = if (compact) 48.dp else 54.dp)
        .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
        .then(if (badgeDescription != null) Modifier.semantics { stateDescription = badgeDescription } else Modifier)
        .padding(horizontal = 18.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        ProfileRowSymbol(icon, (iconTint ?: colors.primary).copy(alpha = .86f), symbolLanguage)
        Text(label,
            color = colors.primary,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = LobsterTypography.Body.copy(fontSize = 15.sp))
        value?.let {
            Text(it,
                color = if (isLobsterInDarkTheme()) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 140.dp),
                style = LobsterTypography.SecondaryBody.copy(fontSize = 14.5.sp))
        }
        if (badgeDescription != null) {
            Spacer(Modifier.size(7.dp).background(loginCoral, CircleShape))
        }
        if (showChevron && onClick != null) {
            val tint = if (isLobsterInDarkTheme()) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText
            if (trailingIcon == LobsterIconName.ChevronRight) ProfileDisclosure(tint)
            else LobsterIcon(trailingIcon, 11.dp, tint = tint)
        }
    }
}

@Composable
internal fun ProfileLanguageOptions(modifier: Modifier, options: List<String>, selectedIndex: Int,
    selectedDescription: String, onSelect: (Int) -> Unit) {
    val colors = drawerPalette()
    Box(modifier.background(profileCanvas()), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).navigationContentInset()
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 28.dp)) {
            Column(Modifier.profileCard().selectableGroup()) {
                options.forEachIndexed { index, label ->
                    Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).selectable(selectedIndex == index, role = Role.RadioButton) { onSelect(index) }
                        .semantics { if (selectedIndex == index) stateDescription = selectedDescription }
                        .padding(horizontal = 18.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(label, color = colors.primary, modifier = Modifier.weight(1f), style = LobsterTypography.Body.copy(fontSize = 15.sp))
                        if (selectedIndex == index) LobsterIcon(LobsterIconName.Check, 16.dp,
                            tint = colors.primary)
                    }
                    if (index < options.lastIndex) HorizontalDivider(Modifier.padding(start = 18.dp, end = 18.dp),
                        thickness = 0.5.dp, color = colors.separator)
                }
            }
        }
    }
}

@Composable
internal fun ProfilePermissionOptions(modifier: Modifier, explanation: String, labels: List<String>,
    settingsLabel: String, descriptions: List<String> = emptyList(),
    statuses: List<String> = emptyList(),
    footer: @Composable () -> Unit = {}, onSettings: () -> Unit) {
    val colors = drawerPalette()
    Box(modifier.background(profileCanvas()), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().verticalScroll(rememberScrollState()).navigationContentInset()
            .padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 28.dp)) {
            Text(if (L10n.languageTag.startsWith("en")) "System Permissions" else "系统权限", Modifier.padding(start = 6.dp).semantics { heading() }, color = colors.secondary,
                style = LobsterTypography.Emphasis.copy(fontSize = 13.sp))
            Spacer(Modifier.height(8.dp))
            Column(Modifier.fillMaxWidth().profileCard()) {
                val icons = listOf(LobsterIconName.Photo, LobsterIconName.Camera, LobsterIconName.Microphone)
                labels.forEachIndexed { index, label ->
                    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onSettings)
                        .padding(horizontal = 18.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        icons.getOrNull(index)?.let { ProfileRowSymbol(it, colors.primary.copy(alpha = .86f), AppLanguage.ENGLISH) }
                        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                            Text(label, color = colors.primary, style = LobsterTypography.CardTitle)
                            descriptions.getOrNull(index)?.let { description ->
                                Text(description, color = colors.secondary, style = LobsterTypography.Caption)
                            }
                        }
                        Text(statuses.getOrNull(index) ?: settingsLabel, color = colors.secondary, style = LobsterTypography.SecondaryBody)
                        ProfileDisclosure(colors.tertiary)
                    }
                    if (index < labels.lastIndex) HorizontalDivider(Modifier.padding(start = 52.dp),
                        thickness = 0.5.dp, color = colors.separator)
                }
            }
            Text(explanation, Modifier.padding(start = 6.dp, end = 6.dp, top = 10.dp),
                color = colors.tertiary, style = LobsterTypography.Caption)
            footer()
        }
    }
}

@Composable
internal fun ProfileUsageAnalyticsOption(enabled: Boolean, title: String, description: String,
    onCheckedChange: (Boolean) -> Unit) {
    val colors = drawerPalette()
    Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
    Text(if (L10n.languageTag.startsWith("en")) "Data & Privacy" else "数据与隐私", Modifier.padding(start = 6.dp).semantics { heading() }, color = colors.secondary,
        style = LobsterTypography.Emphasis.copy(fontSize = 13.sp))
    Spacer(Modifier.height(8.dp))
    Column(Modifier.fillMaxWidth().profileCard().padding(horizontal = 18.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, color = colors.primary, style = LobsterTypography.CardTitle, modifier = Modifier.weight(1f))
            LobsterSwitch(enabled, contentDescription = title, onCheckedChange = onCheckedChange)
        }
        Text(description, color = colors.secondary, style = LobsterTypography.SecondaryBody)
    }
}

@Composable
internal fun ProfilePickerMenuRow(label: String, selected: Boolean, onClick: () -> Unit) {
    val ink = drawerPalette().primary
    Row(Modifier.fillMaxWidth().selectable(selected, role = Role.RadioButton, onClick = onClick)
        .heightIn(min = 46.dp).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
            if (selected) LobsterIcon(LobsterIconName.Check, 15.dp, tint = ink)
        }
        Text(label, color = ink, style = LobsterTypography.Body)
    }
}

@Composable
private fun ProfileThemeRow(appearance: AppAppearanceStore, language: AppLanguage) {
    val hapticView = androidx.compose.ui.platform.LocalView.current
    var expanded by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
        ProfileMenuRow(L10n.text("profile.theme.title", language), LobsterIconName.Moon, trailingIcon = LobsterIconName.ChevronsUpDown,
            value = L10n.text(appearance.theme.titleKey, language), onClick = { expanded = true })
        Box(Modifier.matchParentSize().padding(end = 4.dp).wrapContentWidth(Alignment.End).width(216.dp)) {
            val colors = drawerPalette()
            LobsterActionMenu(expanded, { expanded = false }, Modifier.width(216.dp), offset = DpOffset(0.dp, 8.dp)) {
                AppThemePreference.entries.forEachIndexed { index, theme ->
                    if (index > 0) Spacer(Modifier.height(2.dp))
                    Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp).clip(RoundedCornerShape(14.dp))
                        .selectable(appearance.theme == theme, role = Role.RadioButton) {
                            expanded = false
                            if (appearance.theme != theme) {
                                LobsterHaptics.play(hapticView, LobsterHaptics.Event.SelectionChanged)
                                appearance.selectTheme(theme)
                            }
                        }.heightIn(min = 46.dp).padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
                            if (appearance.theme == theme) LobsterIcon(LobsterIconName.Check, 14.dp, tint = colors.primary)
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                            val icon = when (theme) {
                                AppThemePreference.SYSTEM -> LobsterIconName.Appearance
                                AppThemePreference.LIGHT -> LobsterIconName.Sun
                                AppThemePreference.DARK -> LobsterIconName.Moon
                            }
                            LobsterIcon(icon, if (theme == AppThemePreference.LIGHT) 18.dp else 17.dp, tint = colors.primary)
                        }
                        Spacer(Modifier.width(12.dp))
                        Text(L10n.text(theme.titleKey, language), color = colors.primary, style = LobsterTypography.Body)
                    }
                }
            }
        }
    }
}

@Composable
internal fun <T> LobsterSegmentedControl(
    options: List<T>,
    selected: T?,
    label: (T) -> String,
    modifier: Modifier = Modifier,
    onSelect: (T) -> Unit,
) {
    val dark = isLobsterInDarkTheme()
    val track = if (dark) ProfileVisuals.themeTrackDark else ProfileVisuals.themeTrackLight
    val selection = if (dark) ProfileVisuals.themeSelectionDark else ProfileVisuals.themeSelectionLight
    val pill = RoundedCornerShape(50)
    Box(modifier.selectableGroup(), contentAlignment = Alignment.Center) {
        // Keep the capsule compact inside Android's full-height touch targets.
        Box(Modifier.matchParentSize().padding(vertical = 8.dp).background(track, pill))
        Row(Modifier.fillMaxWidth().padding(horizontal = 2.dp)) {
            options.forEach { option ->
                val isSelected = selected == option
                Box(Modifier.weight(1f).heightIn(min = 48.dp)
                    .selectable(
                        selected = isSelected,
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        role = Role.RadioButton,
                        onClick = { onSelect(option) },
                    )
                    .padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                    if (isSelected) {
                        Box(Modifier.matchParentSize().shadow(2.dp, pill).background(selection, pill))
                    }
                    Text(label(option),
                        color = androidx.compose.material3.MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        modifier = Modifier.padding(vertical = 6.dp),
                        style = LobsterTypography.Emphasis)
                }
            }
        }
    }
}
