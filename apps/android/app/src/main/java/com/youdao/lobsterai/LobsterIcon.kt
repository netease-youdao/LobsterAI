package com.youdao.lobsterai

import androidx.annotation.DrawableRes
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/** Semantic names generated from the same Tabler 3.46 manifest used by iOS. */
internal enum class LobsterIconName(@DrawableRes val drawable: Int, val mirrorsInRtl: Boolean = false) {
    // Desktop permission picker, Heroicons 24.
    PermissionEye(R.drawable.permission_eye),
    PermissionShieldCheck(R.drawable.permission_shield_check),
    PermissionShieldExclamation(R.drawable.permission_shield_exclamation),
    PermissionFolder(R.drawable.permission_folder),
    PermissionCommandLine(R.drawable.permission_command_line),
    PermissionGlobeAlt(R.drawable.permission_globe_alt),
    PermissionCheck(R.drawable.permission_check),
    // Same vector paths as iOS and desktop execution steps.
    ForkBranch(R.drawable.fork_branch),
    ActivityCommand(R.drawable.activity_command),
    ActivityRead(R.drawable.activity_read),
    ActivityEdit(R.drawable.activity_edit),
    ActivityThinking(R.drawable.activity_thinking),
    ActivitySearch(R.drawable.activity_search),
    ActivityWeb(R.drawable.activity_web),
    ActivityMedia(R.drawable.activity_media),
    ActivityAgent(R.drawable.activity_agent),
    ActivityTodo(R.drawable.activity_todo),
    ActivitySchedule(R.drawable.activity_schedule),
    ActivityTool(R.drawable.activity_tool),
    AlertCircle(R.drawable.tabler_alert_circle),
    AlertCircleFilled(R.drawable.status_alert_filled),
    DrawerFilter(R.drawable.drawer_filter),
    DrawerFilterActive(R.drawable.drawer_filter_active),
    AlertTriangle(R.drawable.approval_warning_triangle),
    Archive(R.drawable.tabler_archive),
    StorageDrive(R.drawable.storage_drive),
    ArrowDownLeft(R.drawable.tabler_arrow_down_left, true),
    ArrowUp(R.drawable.tabler_arrow_up),
    ArrowUpCircle(R.drawable.profile_version_circle),
    ArrowRight(R.drawable.device_action_arrow, true),
    BillingReceipt(R.drawable.billing_receipt),
    Brain(R.drawable.tabler_brain),
    Briefcase(R.drawable.tabler_briefcase),
    Camera(R.drawable.tabler_camera),
    ChartPie(R.drawable.tabler_chart_pie),
    Check(R.drawable.tabler_check),
    CheckCircleFilled(R.drawable.tabler_check_circle_filled),
    ChevronDown(R.drawable.tabler_chevron_down),
    ChevronLeft(R.drawable.tabler_chevron_left, true),
    ChevronRight(R.drawable.tabler_chevron_right, true),
    Close(R.drawable.tabler_close),
    CloseCircleFilled(R.drawable.tabler_close_circle_filled),
    ComposerAdd(R.drawable.composer_add),
    CreditsConsumed(R.drawable.desktop_credits),
    CirclePlus(R.drawable.tabler_circle_plus),
    Cloud(R.drawable.tabler_cloud),
    CloudFilled(R.drawable.cloud_filled),
    Computer(R.drawable.tabler_computer),
    Laptop(R.drawable.device_laptop),
    MoreHorizontal(R.drawable.more_horizontal),
    OpenAgentSpace(R.drawable.drawer_menu_open_space),
    Pin(R.drawable.drawer_pushpin),
    Unpin(R.drawable.drawer_menu_pin_slash),
    DeviceMenuUse(R.drawable.device_menu_arrow_circle, true),
    Link(R.drawable.device_menu_link),
    RecoveryHelp(R.drawable.profile_help_circle),
    PauseCircle(R.drawable.device_menu_pause),
    LockSlash(R.drawable.device_menu_lock_slash),
    DrawerStack(R.drawable.drawer_stack),
    DrawerStackSelected(R.drawable.drawer_stack_selected),
    ComposerExpand(R.drawable.tabler_composer_expand),
    ComposerCollapse(R.drawable.tabler_composer_collapse),
    ComposerCamera(R.drawable.tabler_composer_camera),
    Copy(R.drawable.tabler_copy),
    UsageClock(R.drawable.usage_clock),
    UsageInfo(R.drawable.usage_info),
    UsageExternal(R.drawable.usage_external),
    Crown(R.drawable.tabler_crown),
    Cpu(R.drawable.tabler_cpu),
    Devices(R.drawable.desktop_desktop_devices),
    Phone(R.drawable.tabler_phone),
    Document(R.drawable.tabler_document),
    DocumentFilled(R.drawable.tabler_document_filled),
    DocumentText(R.drawable.tabler_document_text),
    Download(R.drawable.tabler_download),
    DesktopFolder(R.drawable.desktop_folder),
    FolderFilled(R.drawable.tabler_folder_filled),
    FolderPlus(R.drawable.tabler_folder_plus),
    Gift(R.drawable.tabler_gift),
    GiftFilled(R.drawable.tabler_gift_filled),
    Globe(R.drawable.tabler_globe),
    ProfileLanguageGlobe(R.drawable.profile_language_globe),
    Grid(R.drawable.tabler_grid),
    HelpSquare(R.drawable.tabler_help_square),
    QuestionBubble(R.drawable.conversation_question_bubble),
    History(R.drawable.tabler_history),
    InfoCircle(R.drawable.tabler_info_circle),
    Keyboard(R.drawable.tabler_keyboard),
    Lock(R.drawable.tabler_lock),
    Shield(R.drawable.conversation_shield),
    Logout(R.drawable.profile_logout, true),
    Settings(R.drawable.profile_gear),
    DrawerPersonFilled(R.drawable.drawer_person_filled),
    PersonOutline(R.drawable.profile_person),
    Moon(R.drawable.profile_moon),
    Appearance(R.drawable.profile_appearance),
    Sun(R.drawable.profile_sun),
    ChevronsUpDown(R.drawable.profile_chevrons),
    Sparkles(R.drawable.profile_sparkles),
    UsageChart(R.drawable.profile_usage_chart),
    TeamConsole(R.drawable.profile_team_console),
    TeamUsage(R.drawable.profile_team_usage),
    ModelLock(R.drawable.desktop_model_lock),
    Menu(R.drawable.tabler_menu),
    Microphone(R.drawable.tabler_microphone),
    MessagePlus(R.drawable.tabler_message_plus),
    Messages(R.drawable.tabler_messages),
    Palette(R.drawable.tabler_palette),
    Paperclip(R.drawable.tabler_paperclip),
    Pencil(R.drawable.desktop_edit),
    Compose(R.drawable.desktop_compose),
    PlanSparkle(R.drawable.desktop_plan_sparkle),
    FeedbackCircle(R.drawable.desktop_feedback_circle),
    Model(R.drawable.agent_settings_cube),
    SendArrow(R.drawable.desktop_send_arrow),
    SendPlane(R.drawable.tabler_send),
    Photo(R.drawable.tabler_photo),
    PointsStack(R.drawable.tabler_points_stack),
    Presentation(R.drawable.tabler_presentation),
    Puzzle(R.drawable.tabler_puzzle),
    AttachmentSkill(R.drawable.attachment_skill),
    AttachmentPhoto(R.drawable.profile_photo),
    ProfileDisclosure(R.drawable.profile_disclosure),
    Refresh(R.drawable.tabler_refresh),
    Search(R.drawable.tabler_search),
    Share(R.drawable.tabler_share),
    ShareForward(R.drawable.tabler_share_forward, true),
    StopFilled(R.drawable.tabler_stop_filled),
    Table(R.drawable.tabler_table),
    TableExpand(R.drawable.tabler_table_expand),
    TextSize(R.drawable.tabler_text_size),
    TextWrap(R.drawable.tabler_text_wrap),
    Trash(R.drawable.tabler_trash),
    SystemTrash(R.drawable.profile_cache_trash),
    Terminal(R.drawable.tabler_terminal),
    Users(R.drawable.tabler_users),
    ClipboardList(R.drawable.tabler_clipboard_list),
    Clock(R.drawable.tabler_clock),
    Tool(R.drawable.tabler_tool),
    UserFilled(R.drawable.tabler_user_filled),
    Film(R.drawable.film),
    Video(R.drawable.tabler_video),
    HapticFeedback(R.drawable.haptic_feedback),
    Waveform(R.drawable.tabler_waveform),
    WifiOff(R.drawable.tabler_wifi_off),
}

@Composable
internal fun LobsterIcon(
    name: LobsterIconName,
    size: Dp = 20.dp,
    modifier: Modifier = Modifier,
    tint: Color = MaterialTheme.colorScheme.onSurface,
    contentDescription: String? = null,
) {
    val rtlMirror = name.mirrorsInRtl && LocalLayoutDirection.current == LayoutDirection.Rtl
    Icon(
        painter = painterResource(name.drawable),
        contentDescription = contentDescription,
        modifier = modifier.size(size).graphicsLayer(
            scaleX = if (rtlMirror) -1.05f else 1.05f,
            scaleY = 1.05f,
        ),
        tint = tint,
    )
}

@Composable
internal fun SessionForkIcon(tint: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    LobsterIcon(LobsterIconName.ForkBranch, 16.dp,
        tint = tint, contentDescription = L10n.source("分叉"))
}

@Composable
internal fun LobsterBackIcon(modifier: Modifier = Modifier) {
    ProfileNavigationIcon(LobsterIconName.ChevronLeft, L10n.source("返回"), modifier)
}

@Composable
internal fun LobsterDisclosureIcon(
    expanded: Boolean,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    description: String? = null,
) {
    LobsterIcon(
        LobsterIconName.ChevronDown,
        16.dp,
        modifier.graphicsLayer(rotationZ = if (expanded) 180f else 0f),
        tint = color,
        contentDescription = description,
    )
}
