package com.youdao.lobsterai

import androidx.compose.runtime.collectAsState

import androidx.lifecycle.withResumed
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.ui.semantics.disabled
import android.icu.text.RelativeDateTimeFormatter
import android.icu.text.RelativeDateTimeFormatter.RelativeUnit
import android.Manifest
import android.content.Intent
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.net.Uri
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.os.CountDownTimer
import android.os.SystemClock
import android.provider.Settings
import android.provider.OpenableColumns
import android.widget.Toast
import android.util.Log
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import androidx.activity.viewModels
import androidx.activity.SystemBarStyle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import androidx.core.content.ContextCompat
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.DragInteraction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.ui.unit.Dp
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.semantics.onLongClick
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CenterAlignedTopAppBar
import androidx.compose.material3.Checkbox
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.snapshotFlow
import androidx.compose.foundation.gestures.stopScroll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.ensureActive
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.pullToRefresh
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.setValue
import kotlinx.coroutines.sync.withLock
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.Lifecycle
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

private val LocalCompactActivityRows = androidx.compose.runtime.staticCompositionLocalOf { false }

/** Compose UI follows the iOS content hierarchy; navigation and input keep Android conventions. */
class MainActivity : AdaptiveOrientationActivity() {
    private val accountClosureModel: AccountClosureModel by viewModels()
    private val accountClosure get() = accountClosureModel.state
    private enum class Screen { AGENT_SETTINGS, ACCOUNT_CLOSURE, HOME, PROFILE, PROFILE_PRICING, PROFILE_USAGE, PROFILE_USAGE_ACTIVITY, PROFILE_BILLING, PROFILE_PURCHASE, PROFILE_TRIAL, PROFILE_LANGUAGE, PROFILE_FONT_SIZE, PROFILE_STORAGE, PROFILE_PRIVACY, PROFILE_HELP, PROFILE_FEEDBACK, PROFILE_ABOUT, LEGAL_DOCUMENT, LOGIN_METHOD, LOGIN_PHONE, LOGIN_CODE, DEVICES, SESSIONS, TASK_SEARCH, SESSION_DETAIL, CLOUD_DETAIL, SCHEDULES }
    private data class LegalDocument(val title: String, val url: String, val returnScreen: Screen)
    private data class HomeAttachment(val id: String, val label: String, val isImage: Boolean,
        val uri: Uri? = null, val previewBitmap: Bitmap? = null, val temporary: Boolean = false,
        val originalMimeType: String? = null, val cloudMetadata: Pair<String, Long>? = null,
        val draftFile: RemoteDraftFile? = null)
    internal data class RemoteOptimisticCreate(
        val sessionId: String,
        val deviceId: String,
        val text: String,
        val attachmentCount: Int,
        val commandStatus: String? = null,
        val commandId: String? = null,
        val runId: String? = null,
    )
    private enum class VoiceTarget { HOME, SESSION_DETAIL }
    private data class VoiceRequest(
        val target: VoiceTarget,
        val ownerId: String,
        val sessionId: String?,
        val baseDraft: String,
        val inputDestination: String?,
        // Re-recording the same draft must not accept an earlier asynchronous result.
        val id: UUID = UUID.randomUUID(),
        val restoreFocus: Boolean = false,
        val recordingStartedAt: Long = SystemClock.elapsedRealtime(),
        val analytics: AnalyticsOperation = AppAnalytics.begin(RLogAction.VOICE, "operation" to "record"),
    )
    private data class RemoteMobileConnectionConfirmation(val connection: RemoteMobileConnection)

    private lateinit var accounts: AccountStore
    private lateinit var languageStore: AppLanguageStore
    private lateinit var appearanceStore: AppAppearanceStore
    private var user by object : androidx.compose.runtime.MutableState<LoginUser?> {
        private val state = mutableStateOf<LoginUser?>(null)
        override var value: LoginUser?
            get() = state.value
            set(value) {
                state.value = value
                AppAnalytics.selectUser(value)
                AndroidAttribution.selectedOwner = value?.ownerId
            }
        override fun component1(): LoginUser? = value
        override fun component2(): (LoginUser?) -> Unit = { value = it }
    }
    private var profileLoginReturn: Pair<String, Screen>? = null
    private var checkInLoginEnvironment: EnvironmentScope? = null
    private var checkInLoginReturnRevision by mutableStateOf(0)
    private val feedbackState: FeedbackState by viewModels()
    private fun createProfileHttp() = HttpProfileService(tokenProvider = { owner, credentials, force, rejected ->
        val accountSession = com.youdao.lobsterai.auth.AuthSession(
            owner.authIdentity(),
            credentials.sessionCookie, credentials.loginCookie)
        LoginGateway.businessAccessToken(applicationContext, owner, accountSession, force, rejected)
    })
    private var profileHttp = createProfileHttp()
    private var profileProvider = ProfileContentProvider(profileHttp, profileHttp, profileHttp)
    private var voiceInputInstance: OnlineVoiceInput? = null
    private val voiceInput: OnlineVoiceInput get() = voiceInputInstance
        ?: OnlineVoiceInput(applicationContext, profileHttp).also { voiceInputInstance = it }
    private var profileContent by mutableStateOf<ProfileContent?>(null)
    private var profileLoading by mutableStateOf(false)
    private var profileError by mutableStateOf<String?>(null)
    private var profileOwnerId: String? = null
    private var usageOwner: Pair<String, EnvironmentScope>? = null
    private val usagePages = mutableMapOf<Boolean, UsageState>()
    private var profileRefreshRequested = false
    private var profileLoadGeneration = 0
    private var showLaunchScreen by mutableStateOf(true)
    private val requiresLogin get() = user == null && LoginGateway.isAvailable && LoginGateway.configurationError(this) == null
    // Reset synchronously on every navigation, even when two changes share a frame.
    private var analyticsNavigationEntry: String? = null
    private var screen by object : androidx.compose.runtime.MutableState<Screen> {
        private val state = mutableStateOf(Screen.HOME)
        override var value: Screen
            get() = state.value
            set(destination) {
                val value = if (requiresLogin && destination !in setOf(Screen.LOGIN_METHOD, Screen.LOGIN_PHONE,
                        Screen.LOGIN_CODE, Screen.LEGAL_DOCUMENT, Screen.ACCOUNT_CLOSURE)) Screen.LOGIN_METHOD
                    else if ((destination == Screen.PROFILE_PURCHASE || destination == Screen.PROFILE_TRIAL) && !BuildConfig.SUBSCRIPTIONS_ENABLED) Screen.PROFILE
                    else destination
                if (state.value != value) {
                    mediaPermissionNotice = null
                    if (value == Screen.SESSIONS && state.value != Screen.CLOUD_DETAIL && state.value != Screen.SESSION_DETAIL) {
                        historyCloud = workspace?.cloud == true
                        historyReturnScreen = if (state.value == Screen.DEVICES) Screen.DEVICES else Screen.PROFILE
                    }
                    if (state.value == Screen.CLOUD_DETAIL) { cancelVoiceInput(); showAttachmentMenu = false }
                    if (state.value == Screen.SESSION_DETAIL) {
                        queuedAppliedRefresh = null
                        pauseInputSync()
                        persistCurrentRemoteDraft("leave_detail")
                        cancelVoiceInput()
                        snapshotRetry.cancel()
                        remoteHistoryContinuation?.cancel()
                        remoteHistoryContinuation = null
                    }
                    Log.i("LobsterRenderer", "Navigation changed from=${state.value} to=$value")
                    resetTestModeUnlock()
                    // Navigation telemetry belongs to committed user entry points, never restoration/back.
                }
                state.value = value
            }
        override fun component1(): Screen = value
        override fun component2(): (Screen) -> Unit = { value = it }
    }
    private var focusUsageRecords = false
    private var usageReturnScreen = Screen.PROFILE
    private var profileReturnScreen = Screen.HOME
    private var remoteHistoryVisited = false
    private var taskSearchState = TaskSearchState()
    private var searchEntry = 0
    private var searchReturnScreen = Screen.HOME
    private var searchReturnCloudTask: String? = null
    private var searchReturnCloudOrigin = Screen.HOME
    private var searchReturnSession: RemoteSessionSummary? = null
    private var searchReturnDetailOrigin = Screen.HOME

    private var testModeEnabled by mutableStateOf(AppConfiguration.environment == AppEnvironment.TEST)
    private var testModeUnlocked by mutableStateOf(false)
    private val testModeGesture = TestModeUnlockGesture()
    private val testModeHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val testModeTimeout = Runnable { resetTestModeUnlock() }
    private var purchaseReturnScreen = Screen.PROFILE
    private var phone by mutableStateOf("")
    private var phoneRegion by mutableStateOf(LoginPhoneRegion.MAINLAND)
    private val loginNumber: String? get() = phoneRegion.loginNumber(phone)
    private val codeCooldowns = LoginCodeCooldowns(SystemClock::elapsedRealtime)
    private var code by mutableStateOf("")
    private var busy by mutableStateOf(false)
    private var loginCodeError by mutableStateOf<String?>(null)
    private var upstreamSms by mutableStateOf<com.youdao.lobsterai.auth.AuthSmsRequired?>(null)
    private var upstreamSmsPhone: String? = null
    private var upstreamSmsError by mutableStateOf<String?>(null)
    private var secondsRemaining by mutableIntStateOf(0)
    private var agreed by mutableStateOf(false)
    private val browserLogin by lazy { BrowserLoginFlow(this, lifecycleScope) }
    private val employeeConsentTarget = mutableStateOf(false)
    private val loginConsentPrompt = mutableStateOf(false)
    private var legalDocument by mutableStateOf<LegalDocument?>(null)
    private var workspace by mutableStateOf<CloudWorkspace?>(null)
    private val inCloud get() = screen == Screen.CLOUD_DETAIL || screen == Screen.HOME && workspace?.cloud == true
    private var historyReturnScreen = Screen.PROFILE
    private var historyCloud by mutableStateOf(false)
    private var cloudOrigin by mutableStateOf(Screen.HOME)
    private var draft by mutableStateOf("")
    private var scheduleAfterLogin = false
    private var cloudDraft by mutableStateOf("")
    private var cloudReply by mutableStateOf("")
    private val scheduleTagged get() = screen == Screen.HOME && workspace?.cloud == true && workspace?.scheduleDraft != null
    private var composerDraft: String
        get() = when {
            !inCloud -> draft
            screen == Screen.CLOUD_DETAIL -> cloudReply
            scheduleTagged -> workspace?.scheduleDraft.orEmpty()
            else -> cloudDraft
        }
        set(value) {
            when {
                !inCloud -> draft = value
                screen == Screen.CLOUD_DETAIL -> cloudReply = value
                scheduleTagged -> workspace?.scheduleDraft = value
                else -> cloudDraft = value
            }
        }
    private val cloudHomeFiles = mutableStateListOf<HomeAttachment>()
    private val cloudReplyFiles = mutableStateListOf<HomeAttachment>()
    private val cloudFiles get() = if (screen == Screen.CLOUD_DETAIL) cloudReplyFiles else cloudHomeFiles
    private var cloudFileGeneration by mutableIntStateOf(0)
    private var cloudFileChecks by mutableIntStateOf(0)
    private val fileCheckLock = kotlinx.coroutines.sync.Mutex()
    private var cloudSubmitting by mutableStateOf(false)
    private val composerSubmitting get() = if (inCloud) cloudFileChecks > 0 || cloudSubmitting || workspace?.writing == true else remoteHomeSubmitting

    /** Capture before handing control to the system picker, permission prompt, or speech recognizer. */
    private fun composerDestination(): String {
        val owner = user?.ownerId
        val environment = AppConfiguration.environment.name
        if (!inCloud) return RemoteHomeSubmissionPolicy.desktopDestination(environment, owner, screen.name,
            remoteHomeSubmissionGeneration, selectedRemoteDeviceId, explicitHistoryRevision)
        val task = if (screen == Screen.CLOUD_DETAIL) workspace?.taskId else null
        return "cloud:$environment:$owner:${workspace?.api?.environment}:${workspace?.api?.identity}:$screen:$task:$cloudFileGeneration"
    }

    private fun discardCloudUploads() {
        val ws = workspace ?: return
        val ids = ws.discardUploads()
        if (ids.isNotEmpty()) lifecycleScope.launch { ws.abort(ids) }
    }
    private fun resetCloudInput(clearHome: Boolean = true) {
        discardCloudUploads()
        workspace?.rejection = null
        cloudFileGeneration++
        cloudReply = ""
        workspace?.followSkills = emptySet()
        cloudReplyFiles.filter { it.temporary }.forEach { it.uri?.let(::deleteTemporaryAttachment) }
        cloudReplyFiles.clear()
        if (clearHome) {
            workspace?.scheduleDraft = null
            cloudDraft = ""
            cloudHomeFiles.filter { it.temporary }.forEach { it.uri?.let(::deleteTemporaryAttachment) }
            cloudHomeFiles.clear()
        }
        if (inCloud) cancelVoiceInput()
    }
    private fun cloudHistoryAction(operation: String, page: String) =
        AppAnalytics.record(RLogAction.HISTORY, "operation" to operation, "page" to page)

    @JvmOverloads
    private fun openCloudTask(id: String, origin: Screen, entry: String? = null) {
        val ws = workspace ?: return
        if (id != ws.taskId || screen != Screen.CLOUD_DETAIL) resetCloudInput(clearHome = false)
        if (entry != null && (id != ws.taskId || screen != Screen.CLOUD_DETAIL || origin != cloudOrigin))
            recordNavigation("cloud_conversation", entry)
        ws.open(id)
        cloudOrigin = origin
        screen = Screen.CLOUD_DETAIL
    }

    private lateinit var composerInputMode: ComposerInputModeStore
    private var homeVoiceEditFocusRequest by mutableIntStateOf(0)
    private var remoteDetailVoiceEditFocusRequest by mutableIntStateOf(0)
    private var voicePhase by mutableStateOf(VoiceInputPhase.IDLE)
    private var voiceEntryGeneration by mutableIntStateOf(0)
    private var voiceRequest: VoiceRequest? = null
    private val attachments = mutableStateListOf<HomeAttachment>()
    private val composerFiles get() = if (inCloud) cloudFiles else attachments
    private var showAttachmentMenu by mutableStateOf(false)
    private var pendingCameraUri: Uri? = null
    private var pendingCameraDestination: String? = null
    private var selectedRecommendation by mutableStateOf<HomeCapability?>(null)
    private var timer: CountDownTimer? = null
    private var workspaceStage by mutableStateOf<WorkspaceStage?>(null)
    private var workspaceOffer by mutableStateOf<WorkspaceOffer?>(null)
    private var workspaceChoice: ((Long?) -> Unit)? = null
    private var signingOut by mutableStateOf(false)
    private var showLogoutConfirmation by mutableStateOf(false)
    private var showLeaveConfirmation by mutableStateOf(false)
    // Login enables same-account synchronization, matching the iOS bootstrap.
    private var revokedLogin by mutableStateOf<Long?>(null)
    private val remoteSyncEnabled: Boolean get() = user != null && revokedLogin != LoginGateway.sessionGeneration()
    // Equal offline snapshots are independent observations even when Compose suppresses an equal value.
    private var remoteDeviceSample by mutableStateOf(0L)
    private fun publishRemoteDevices(snapshot: RemoteDesktopSnapshot) {
        remoteSnapshot = snapshot
        if (snapshot.items.any { it.connectionStatus == "offline" }) remoteDeviceSample++
    }

    private var remoteSnapshot by mutableStateOf<RemoteDesktopSnapshot?>(null, object : androidx.compose.runtime.SnapshotMutationPolicy<RemoteDesktopSnapshot?> {
        override fun equivalent(a: RemoteDesktopSnapshot?, b: RemoteDesktopSnapshot?): Boolean {
            if (a == null || b == null) return a == b
            return a.copy(items = b.items) == b && a.items.size == b.items.size &&
                a.items.zip(b.items).all { (old, new) ->
                    if (old.isOnline && new.isOnline) old.copy(lastSeenAt = new.lastSeenAt) == new else old == new
                }
        }
    })
    private var confirmedDisconnections by mutableStateOf<Map<String, String>>(emptyMap())
    private var remoteConnectionSnapshot by mutableStateOf<RemoteDeviceConnectionSnapshot?>(null)
    private var remoteMobileConnectionSnapshot by mutableStateOf<RemoteMobileConnectionSnapshot?>(null)
    private var remoteMobileConnectionErrorState by mutableStateOf<String?>(null)
    private var remoteMobileConnectionErrorDismissJob: Job? = null
    private var remoteMobileConnectionError: String?
        get() = remoteMobileConnectionErrorState
        set(value) {
            remoteMobileConnectionErrorDismissJob?.cancel()
            remoteMobileConnectionErrorDismissJob = null
            remoteMobileConnectionErrorState = value
        }
    private var remoteBusyMobileDeviceId by mutableStateOf<String?>(null)
    private var remoteMobileConnectionConfirmation by mutableStateOf<RemoteMobileConnectionConfirmation?>(null)
    private var remoteSyncDisplay by mutableStateOf(RemoteDesktopPresenceDisplay.forSync())
    private var remotePresenceDisplay by mutableStateOf(RemoteDesktopPresenceDisplay())
    private var remoteDevicesSnapshotLoaded by mutableStateOf(false)
    private var remotePresenceConfirmationJob: Job? = null
    private var remoteDevicesRefreshPending = false
    private var remoteLoading by mutableStateOf(false)
    private var remoteError by mutableStateOf<String?>(null)
    private var remoteBusyDeviceId by mutableStateOf<String?>(null)
    private var remoteApprovalPendingDeviceId by mutableStateOf<String?>(null)
    private var remoteDeviceConfirmation by mutableStateOf<RemoteDesktop?>(null)
    private val remoteAutoAccessSuppressedDeviceIds = mutableSetOf<String>()
    private var selectedRemoteDeviceId by mutableStateOf<String?>(null)
    private var preferredRemoteDeviceName by mutableStateOf<String?>(null)
    private class HomeDeviceOptions(val deviceId: String? = null) {
        val metadata = mutableStateOf<RemoteHomeMetadata?>(null)
        val agentId = mutableStateOf<String?>(null)
        val modelKey = mutableStateOf("__inherit_agent__")
        val thinking = mutableStateOf<String?>(null)
    }

    private val preferredHomeOptions = HomeDeviceOptions()
    private var fallbackHomeOptions by mutableStateOf<HomeDeviceOptions?>(null)
    private var remoteHomeMetadata by preferredHomeOptions.metadata
    private var remoteHomeLoading by mutableStateOf(false)
    private var remoteHomeError by mutableStateOf<String?>(null)
    private var remoteHomeSubmitting by mutableStateOf(false)
    @Volatile private var remoteHomeSubmissionGeneration = 0
    private var remoteHomeActiveOperationGeneration: Int? = null
    private var remoteHomeSubmissionStatus by mutableStateOf<String?>(null)
    private var remoteOptimisticCreate by mutableStateOf<RemoteOptimisticCreate?>(null)
    private var selectedHomeAgentId by preferredHomeOptions.agentId
    private var agentSettingsRequest by mutableStateOf<AgentSettingsRequest?>(null)
    private var agentSettingsReturnScreen = Screen.HOME

    private fun openAgentSettings(deviceId: String, agentId: String, name: String, icon: String?, metadata: RemoteHomeMetadata?, sourceSessionId: String? = null) {
        currentFocus?.clearFocus()
        val device = remoteSnapshot?.items?.firstOrNull { it.id == deviceId }
        val online = when (device?.let { remotePresenceDisplay.status(it) }) {
            "online" -> true
            "offline" -> false
            else -> null
        }
        agentSettingsRequest = AgentSettingsRequest(user?.ownerId ?: "local", deviceId, agentId, name, icon, metadata, sourceSessionId,
            deviceName = device?.displayName, deviceOnline = online)
        agentSettingsReturnScreen = screen
        recordNavigation("agent_settings", if (screen == Screen.HOME) "home" else "conversation")
        screen = Screen.AGENT_SETTINGS
    }

    private fun closeAgentSettings() {
        agentSettingsRequest = null
        screen = agentSettingsReturnScreen.takeUnless { it == Screen.SESSION_DETAIL && selectedSession == null } ?: Screen.HOME
    }

    private var selectedHomeModelKey by preferredHomeOptions.modelKey
    private var selectedHomeThinking by preferredHomeOptions.thinking
    private var returnToHomeAgentPickerFor: Pair<String, String>? = null
    private var showHomeModelPicker by mutableStateOf(false)
    private var showHomeDevicePicker by mutableStateOf(false)
    private var homeDevicePickerManualRefreshUntil by mutableStateOf(0L)
    private var remoteDeviceMetadataLoading by mutableStateOf(false)
    private var remoteDeviceMetadataJob: Job? = null
    private val remoteDeviceMetadataLoader = RemoteDeviceMetadataLoader()
    private var voiceRecognitionTimeoutJob: Job? = null
    private var voiceErrorMessage by mutableStateOf<String?>(null)
    private var mediaPermissionNotice by mutableStateOf<MediaPermissionNotice?>(null)
    private var homeAlertTitle by mutableStateOf<String?>(null)
    private var homeAlertMessage by mutableStateOf<String?>(null)
    private var remoteSessionDeviceFilterId by mutableStateOf<String?>(null)
    private var remoteHistoryAgentFilters by mutableStateOf(RemoteHistoryAgentFilters())
    private var remoteHistoryFilterGeneration = 0
    private var remoteSessionAgentFilterId by mutableStateOf<String?>(null)
    private var remoteSessionAgentCatalog by mutableStateOf<RemoteAgentCatalog?>(null)
    private var remoteSessionAgentFilterAvailable by mutableStateOf(false)
    private var remoteSessionFilterInitialized = false
    private var explicitHistoryTarget by mutableStateOf<String?>(null)
    private var explicitHistoryRevision by mutableIntStateOf(0)
    // Drawer query is independent of history filters and the new-task agent.
    private var remoteRecentSessions by mutableStateOf<List<RemoteSessionSummary>>(emptyList())
    private var remoteRecentHasMore by mutableStateOf(false)
    private var remoteRecentLoading by mutableStateOf(false)
    private var remoteRecentError by mutableStateOf<String?>(null)
    private var remoteRecentGeneration by mutableStateOf(0)
    private var remoteDrawerFullRevision by mutableStateOf(0)
    private var remoteDrawerChanges by mutableStateOf<Map<String, Map<String, Int>>>(emptyMap())
    private var remoteRecentQueuedAgentRefresh = false
    private var remoteRecentDeviceId: String? = null
    private var remoteRecentClient: RemoteDevicesClient? = null
    private var remoteRecentJob: Job? = null
    private var remoteRecentRefreshQueued = false
    private var lastRemoteRecentRefreshMs = 0L
    private var remoteSessions by mutableStateOf<List<RemoteSessionSummary>>(emptyList())
    private var remoteSessionsCursor by mutableStateOf<String?>(null)
    private val remoteSessionCursors = mutableSetOf<String>()
    private var remoteSessionsLoading by mutableStateOf(false)
    private var remoteSessionsLoaded by mutableStateOf(false)
    private var remoteHistoryCatalogDirty by mutableStateOf(false)
    private var remoteSessionsError by mutableStateOf<String?>(null)
    private var selectedSession by mutableStateOf<RemoteSessionSummary?>(null, object : androidx.compose.runtime.SnapshotMutationPolicy<RemoteSessionSummary?> {
        override fun equivalent(a: RemoteSessionSummary?, b: RemoteSessionSummary?) =
            if (a == null || b == null) a == b else a.copy(syncedAt = b.syncedAt) == b
    })
    private var showRemoteSessionMenu by mutableStateOf(false)
    private var showRemoteDeleteConfirmation by mutableStateOf(false)
    // Confirmed deletions must also disappear from already-mounted Agent pages.
    private var remoteDeletedSessionIds by mutableStateOf<Set<String>>(emptySet())
    private var remoteLocallyCreatedSessionIds by mutableStateOf<Set<String>>(emptySet())
    private var remoteSessionDeleting by mutableStateOf(false)
    private var remoteSessionDeletingId: String? = null
    private var remoteSessionDeletionJob: Job? = null
    private var remoteDeletionInbox by mutableStateOf<RemoteDeletionInbox?>(null)
    private var remoteDetailDraft by mutableStateOf("")
    private val remoteDetailAttachments = mutableStateListOf<HomeAttachment>()
    private val detailDraftSubmission = RemoteDraftSubmission()
    private var showRemoteDetailAttachmentMenu by mutableStateOf(false)
    private var pendingRemoteDetailCameraUri: Uri? = null
    private var remoteDetailMetadata by mutableStateOf<RemoteHomeMetadata?>(null)
    private var remoteDetailMetadataLoading by mutableStateOf(false)
    private var selectedDetailModelKey by mutableStateOf("__keep_session__")
    private var selectedDetailThinking by mutableStateOf<String?>(null)
    private val detailModelDraftSubmission = RemoteSessionModelDraftSubmission()
    private var showDetailModelPicker by mutableStateOf(false)
    private var inputConflict by mutableStateOf<RemoteInputConflict?>(null)
    private var inputSyncJob: Job? = null
    private var inputSyncPaused by mutableStateOf(false)
    private var resendJob by mutableStateOf<Job?>(null)
    private var remoteDetailSubmissionStatus by mutableStateOf<String?>(null)
    private var remoteOptimisticContinuation by mutableStateOf<RemoteOptimisticContinuation?>(null)
    // Survives detail navigation; only the matching request may remove its entry.
    private val remoteStopRequests = mutableStateMapOf<Pair<String, String>, RemoteStopRequest>()
    private lateinit var remoteCommandStore: RemoteCommandStore
    private var remotePendingSend by mutableStateOf<RemotePendingSend?>(null)
    private var remoteCommandBusy by mutableStateOf(false)
    private var remoteCommandGeneration = 0
    private var remoteCommandCheck: Any? = null
    private var remoteCommandStoreBlocked by mutableStateOf(false)
    private var remoteRestoreBlocked by mutableStateOf(false)
    private var remoteCommandError by mutableStateOf<String?>(null)
    private var remoteConversationAlert by mutableStateOf<RemoteConversationOperationNotice?>(null)
    private var sessionDetailBackScreen by mutableStateOf(Screen.HOME)
    private val remoteActivityTiming by lazy { RemoteActivityTimingStore.create(this) }
    private var remoteMessages by mutableStateOf<List<RemoteMessageItem>>(emptyList())
    private val remoteTurnCredits by derivedStateOf { RemoteTaskCredits.byAssistantID(remoteMessages) }
    private var remoteMessagesCursor by mutableStateOf<String?>(null)
    private var remoteHistoryLoaded = false
    private var backgroundMessageGeneration: Int? = null
    private val messageReadInFlight get() = remoteMessagesLoading || backgroundMessageGeneration == remoteMessageGeneration
    private var remoteMessagesLoading by mutableStateOf(false)
    private var remoteHistoryLoading by mutableStateOf(false)
    private var remoteMessagesResolvingShortHistory by mutableStateOf(false)
    private val remoteHistoryPagination = RemoteHistoryPagination()
    private var remoteHistoryContinuation: Job? = null
    private var detailReadErrorCode: Pair<String, Int>? by mutableStateOf(null)
    private var remoteMessagesError by mutableStateOf<String?>(null)
    private var remoteApprovals by mutableStateOf<List<RemoteApproval>>(emptyList())
    private val submittedApprovalCommands = mutableStateMapOf<String, String>()
    private var remoteApprovalBusyId by mutableStateOf<String?>(null)
    private var remoteQuestions by mutableStateOf<List<RemoteQuestion>>(emptyList())
    private var remoteQuestionBusyId by mutableStateOf<String?>(null)
    private var remoteArtifacts by mutableStateOf<List<RemoteArtifact>>(emptyList())
    private var remoteArtifactsCursor by mutableStateOf<String?>(null)
    private var gallerySelection by mutableStateOf<RemoteContentBlock?>(null)
    private var artifactListDirty = true
    private var artifactRetryAt = 0L
    private var artifactSnapshotRevision: String? = null
    private val artifactCursors = mutableSetOf<String>()
    private var queuedArtifactRefresh = false
    private val hydratedArtifactIds = mutableSetOf<String>()
    private var remoteArtifactsLoading by mutableStateOf(false)
    private var showRemoteArtifactsSheet by mutableStateOf(false)
    private var inAppToastMessage by mutableStateOf<String?>(null)
    private var inAppToastToken by mutableIntStateOf(0)
    private val artifactDownloadPercent = kotlinx.coroutines.flow.MutableStateFlow<Int?>(null)
    private var remoteArtifactBusyId by mutableStateOf<String?>(null)
    private var remoteArtifactError by mutableStateOf<String?>(null)
    private val loggedArtifactDiagnostics = mutableSetOf<String>()
    private var remoteTools by mutableStateOf<List<RemoteToolState>>(emptyList())
    private var remoteToolsCursor by mutableStateOf<String?>(null)
    private var remoteToolHistoryLoaded = false
    private var remoteToolsLoading by mutableStateOf(false)
    private var remoteToolsError by mutableStateOf<String?>(null)
    private val expandedToolGroups = mutableStateListOf<String>()
    private val expandedReplyBlocks = mutableStateListOf<String>()
    private var remoteReplyContent by mutableStateOf<Map<String, String>>(emptyMap())
    private var remoteReplyContentLoading by mutableStateOf<Set<String>>(emptySet())
    private var remoteReplyContentErrors by mutableStateOf<Map<String, String>>(emptyMap())
    private var remoteAttachmentImages by mutableStateOf<Map<String, Bitmap>>(emptyMap())
    private var remoteAttachmentImageLoading by mutableStateOf<Set<String>>(emptySet())
    private var remoteAttachmentImageErrors by mutableStateOf<Set<String>>(emptySet())
    private var remoteAttachmentFileBusyKey by mutableStateOf<String?>(null)
    private var remoteAttachmentFileErrors by mutableStateOf<Map<String, String>>(emptyMap())
    private var previewRemoteAttachment by mutableStateOf<Bitmap?>(null)
    private var copiedRemoteMessageId by mutableStateOf<String?>(null)
    private var remoteMessageGeneration = 0
    private var decisionReadySessionId by mutableStateOf<String?>(null)
    private var remoteDetailStaleSessionId by mutableStateOf<String?>(null)
    private var remoteReadBaselineGeneration: Int? = null
    private var remoteMessagesNeedAuthentication = false
    private val conversationShareRows by derivedStateOf {
        selectedSession?.let { session ->
            ConversationShareSelection.rows(remoteMessages, session, remoteMessagesCursor != null,
                remotePartialReadSessionId == session.id)
        }.orEmpty()
    }
    private var conversationShareRequest by mutableStateOf<ConversationShareRequest?>(null)
    private var remotePartialReadSessionId by mutableStateOf<String?>(null)
    private var remoteProjectionWaitingSessionId by mutableStateOf<String?>(null)
    private var remoteProjectionWaitReason by mutableStateOf(RemoteDetailReadWait.VERIFYING_STATE)
    private var remoteControlStateStale by mutableStateOf(false)
    private var remoteDetailEpoch = 0
        set(value) {
            pauseInputSync()
            inputConflict = null
            gallerySelection = null
            field = value
        }
    private var remoteClient by mutableStateOf<RemoteDevicesClient?>(null)
    private var failedUnreadSessionIDs by mutableStateOf<Set<String>>(emptySet())
    private var completedUnreadSessionIDs by mutableStateOf<Set<String>>(emptySet())
    private var readForeground by mutableStateOf(false)
    private var readWindowFocused by mutableStateOf(false)
    private var partialReadReply by mutableStateOf<Pair<RemoteSessionSummary, RemoteMessageItem>?>(null)
    private var displayedReadSeq by mutableStateOf<String?>(null)
    private val remoteRealtime: RemoteRealtime by lazy { RemoteRealtime(this, ::refreshChangedArtifact) { type, sessionId, deviceId, resource ->
        if (user == null || !remoteSyncEnabled) return@RemoteRealtime
        when (type) {
            "access.checking", "access.unavailable" -> {
                gallerySelection = null
                previewRemoteAttachment = null
                decisionReadySessionId = null
                remoteControlStateStale = true
                if (type == "access.unavailable") {
                    remoteError = "暂时无法确认远控授权或连接名额，请刷新设备列表。"
                    remoteHomeError = remoteError
                    remoteSessionsError = remoteError
                }
            }
            "registration.revoked", "access.revoked" -> {
                if (type == "registration.revoked") revokedLogin = LoginGateway.sessionGeneration()
                remoteClient?.clearCachedProjection()
                clearRemoteDevices()
                if (type == "registration.revoked") {
                    remoteError = "本机远控授权已撤销，请重新登录并确认授权。"
                    remoteHomeError = remoteError
                }
                if (screen == Screen.SESSION_DETAIL) screen = Screen.DEVICES
            }
            "deletion.changed" -> remoteDeletionInbox?.refreshSoon()
            "session.deleted" -> {
                // Projection removal can precede desktop completion. The operation owns navigation.
                if (sessionId != null && (sessionId == remoteSessionDeletingId || remoteDeletionInbox?.tracks(sessionId) == true)) {
                    remoteDeletionInbox?.refreshSoon()
                    return@RemoteRealtime
                }
                if (sessionId != null) removeDeletedRemoteSession(sessionId, deviceId)
                scheduleRemoteRealtimeRefresh(sessions = true)
            }
            "auth.required" -> {
                remoteControlStateStale = true
                remoteClient?.clearSession()
                when (screen) {
                    Screen.SESSIONS -> if (!historyCloud) refreshRemoteSessions()
                    Screen.DEVICES -> refreshRemoteDevices()
                    Screen.SESSION_DETAIL -> refreshRemoteSessions()
                    else -> refreshRemoteHome()
                }
            }
            "access.changed" -> {
                deviceId?.let { remoteClient?.deleteCachedDevice(it) }
                scheduleRemoteRealtimeRefresh(devices = true, metadata = true)
            }
            "device.changed", "device.connection.changed" -> scheduleRemoteRealtimeRefresh(devices = true, metadata = true)
            "connection.lost" -> {
                remoteHistoryPagination.requestRecheck()
                artifactListDirty = true
                remoteControlStateStale = true
                scheduleRemoteRealtimeRefresh(
                    devices = screen == Screen.DEVICES,
                    sessions = screen == Screen.SESSIONS || screen == Screen.HOME,
                    detail = screen == Screen.SESSION_DETAIL,
                )
            }
            "protocol.blocked" -> {
                remoteControlStateStale = true
                remoteError = "远控实时协议暂不可用，请更新服务端或客户端后重试"
                remoteSessionsError = remoteError
            }
            "sync.target.changed" -> handleRemoteSyncTargetChanged()
            "catalog.changed" -> {
                val plan = RemoteCatalogRefreshPlan.hint(deviceId, resource, sessionId)
                remoteCatalogPlan = remoteCatalogPlan.merged(plan)
                scheduleRemoteRealtimeRefresh(devices = plan.full, sessions = plan.sessions || plan.full,
                    metadata = plan.full, detail = RemoteDetailRefreshPolicy.catalogHintNeedsDetail(
                        deviceId, resource, selectedSession, sessionId))
            }
            "session.event", "resync.required", "artifact.changed" -> {
                if (sessionId == selectedSession?.id) {
                    snapshotRetry.resetPartial()
                    if (type == "resync.required") remoteHistoryPagination.requestRecheck()
                    if (type == "artifact.changed" || type == "resync.required") artifactListDirty = true
                    val session = selectedSession
                    val client = remoteClient
                    val owner = user?.userId
                    if (type == "artifact.changed" && session != null && client != null && owner != null &&
                        screen == Screen.SESSION_DETAIL && hasCurrentRemoteReadBaseline() && !remoteControlStateStale &&
                        remoteDetailStaleSessionId != session.id) {
                        refreshRemoteArtifacts(session, client, owner)
                    } else scheduleRemoteRealtimeRefresh(detail = true)
                } else {
                    remoteCatalogPlan = remoteCatalogPlan.merged(RemoteCatalogRefreshPlan.hint(deviceId, "sessions", sessionId))
                    scheduleRemoteRealtimeRefresh()
                }
            }
            "command.changed" -> if (selectedSession != null) {
                reconcileRemotePendingSend()
                if (remoteOptimisticCreate?.sessionId == selectedSession?.id) scheduleRemoteRealtimeRefresh(detail = true)
            }
            "reconcile" -> {
                artifactListDirty = true
                scheduleRemoteRealtimeRefresh(
                    devices = true, sessions = true, metadata = true,
                    detail = screen == Screen.SESSION_DETAIL,
                )
            }
        }
    } }
    private val remoteRefreshHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private var remoteRefreshRunnable: Runnable? = null
    private var remoteRefreshPrompt = false
    private var lastCatalogHintRefreshMs = -5_000L
    private var remoteRefreshDevicesPending = false
    private var remoteRefreshSessionsPending = false
    private var remoteRefreshDetailPending = false
    private var queuedAppliedRefresh: (() -> Boolean)? = null
    private var remoteRefreshMetadataPending = false
    private var remoteCatalogPlan = RemoteCatalogRefreshPlan()
    private val remoteMetadataRequests = mutableMapOf<Pair<String, String>, Int>()
    private val snapshotRetry = RemoteSnapshotRetryCoordinator { delay, action ->
        val task = Runnable { action() }
        remoteRefreshHandler.postDelayed(task, delay)
        val cancel: () -> Unit = { remoteRefreshHandler.removeCallbacks(task) }
        cancel
    }
    private var remoteGeneration = 0
    private var remoteHomeLoadingGeneration = 0
    private var remoteDevicesLoadingGeneration = 0
    private var remoteSessionsLoadingGeneration = 0
    private var remoteSyncTargetRefreshScheduled = false
    private var umengIntegrationTestScheduled = false

    private val connectivity by lazy {
        getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    }
    private var networkAvailable by mutableStateOf(true)
    private var connectivityListening = false
    private var connectivityRevision = 0
    private val connectivityCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = updateNetworkAvailability()
        override fun onLost(network: Network) = updateNetworkAvailability()
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = updateNetworkAvailability()
    }

    private fun updateNetworkAvailability(source: String = "callback") {
        runOnUiThread {
            if (isFinishing || isDestroyed || (source == "callback" && !connectivityListening)) return@runOnUiThread
            val available = runCatching {
                connectivity.activeNetwork?.let { network ->
                    connectivity.getNetworkCapabilities(network)?.let { capabilities ->
                        capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                            capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                    }
                } == true
            }.getOrElse { error ->
                Log.w("LobsterNetwork", "Connectivity read failed type=${error.javaClass.simpleName}")
                return@runOnUiThread
            }
            if (networkAvailable == available) return@runOnUiThread
            val recovered = !networkAvailable && available
            connectivityRevision++
            networkAvailable = available
            Log.i("LobsterRenderer", "Connectivity changed available=$available source=$source page=${screen.name} " +
                "cachedSessions=${remoteSessions.size} cachedMessages=${remoteMessages.size}")
            if (!available) {
                remoteControlStateStale = true
                if (voicePhase == VoiceInputPhase.TRANSCRIBING) {
                    Log.i("LobsterRenderer", "Voice recognition cancelled reason=network_unavailable")
                    cancelVoiceInput()
                    showVoiceFailure()
                }
            }
            if (recovered && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) &&
                user != null && remoteSyncEnabled) {
                remoteHistoryPagination.requestRecheck()
                artifactListDirty = true
                Log.i("LobsterNetwork", "Connectivity recovery scheduled page=${screen.name}")
                if (screen == Screen.HOME) {
                    if (showHomeDevicePicker) refreshHomeDevicePicker() else refreshRemoteHome()
                }
                scheduleRemoteRealtimeRefresh(
                    devices = screen == Screen.DEVICES,
                    sessions = screen == Screen.SESSIONS || screen == Screen.HOME || screen == Screen.SESSION_DETAIL,
                    detail = screen == Screen.SESSION_DETAIL,
                )
            }
        }
    }

    private var consentedStartup = false

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(R.style.LobsterTheme)
        super.onCreate(savedInstanceState)
        if (!InstallationConsent.create(this).accepted) {
            startActivity(Intent(this, ConsentActivity::class.java).putExtra("destination", intent))
            finish()
            return
        }
        consentedStartup = true
        (application as LobsterApplication).startConsentedServices()
        updateNetworkAvailability("create")
        runCatching { connectivity.registerDefaultNetworkCallback(connectivityCallback) }
            .onSuccess {
                connectivityListening = true
                Log.d("LobsterNetwork", "Connectivity listener registered")
            }
            .onFailure { Log.w("LobsterNetwork", "Connectivity listener registration failed type=${it.javaClass.simpleName}") }
        Log.i("LobsterRenderer", "Navigation/sync revision=2026-10-27.2 drawer=shared catalog=resource_scoped snapshot_retry=coalesced")
        Log.i("LobsterAI", "App environment=${AppConfiguration.environment.name.lowercase()} api_host=${AppConfiguration.apiBaseUrl.host}")
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.auto(
                android.graphics.Color.TRANSPARENT,
                android.graphics.Color.TRANSPARENT,
            ),
            navigationBarStyle = SystemBarStyle.auto(
                android.graphics.Color.TRANSPARENT,
                if (Build.VERSION.SDK_INT < 26) android.graphics.Color.DKGRAY else android.graphics.Color.TRANSPARENT,
            ),
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
        }
        languageStore = AppLanguageStore.create(this)
        appearanceStore = AppAppearanceStore.create(this)
        composerInputMode = ComposerInputModeStore.create(this)
        accounts = AccountStore(this)
        remoteCommandStore = RemoteCommandStore(this)
        user = accounts.read()?.let {
            if (it.browserOrigin != null) it.takeIf { LoginGateway.browserLogin != null }
            else if (LoginGateway.configurationError(this) != null) null
            else runCatching {
                val session = LoginGateway.currentSession(this)
                // Refresh nickname/phone on every restore; the encrypted store may predate these fields.
                val identity = session.identity
                val owner = com.youdao.lobsterai.auth.accountOwnerId(identity.accountId, identity.ydUserId, identity.browserOrigin)
                require(it.accountOwner == owner)
                accounts.save(identity, it.enterpriseId)
            }.getOrNull()
        }
        if (user == null) {
            accounts.clear()
            if (requiresLogin) screen = Screen.LOGIN_METHOD
        }
        feedbackState.configure(user?.ownerId)
        FeedbackDiagnostics.configure(applicationContext, user?.ownerId)
        FeedbackDiagnostics.record(DiagnosticEvent.APP_STARTED)
        lifecycleScope.launch {
            LoginGateway.sessionExpiry.collect { event ->
                if (event != null && LoginGateway.isCurrentExpiry(event) && user?.ownerId == event.owner) {
                    Log.w("LobsterAuth", "Account session expired; clearing signed-in state")
                    if (screen in setOf(Screen.PROFILE_USAGE, Screen.PROFILE_USAGE_ACTIVITY, Screen.PROFILE_BILLING)) {
                        profileLoginReturn = user?.ownerId?.let { it to screen }
                    }
                    clearSignedInState()
                    screen = Screen.LOGIN_METHOD
                    toast(t("登录状态已失效，请重新登录"))
                }
            }
        }
        user?.let {
            selectedRemoteDeviceId = loadPreferredRemoteDevice(it.userId)
            remoteSessionDeviceFilterId = null
            remoteSessionFilterInitialized = true
            preferredRemoteDeviceName = loadPreferredRemoteDeviceName(it.userId)
        }
        savedInstanceState?.let { state ->
            // Remote detail state is not restored by this Activity; return safely to Home after recreation.
            usageReturnScreen = if (state.getString("usageReturnScreen") in setOf(null, "PROFILE")) Screen.PROFILE else Screen.HOME
            purchaseReturnScreen = when (state.getString("purchaseReturnScreen")) {
                null, "PROFILE" -> Screen.PROFILE
                "PROFILE_USAGE" -> Screen.PROFILE_USAGE
                else -> Screen.HOME
            }
            screen = runCatching { Screen.valueOf(state.getString("screen") ?: "HOME") }.getOrDefault(Screen.HOME)
            if (screen in setOf(Screen.PROFILE, Screen.PROFILE_USAGE, Screen.PROFILE_USAGE_ACTIVITY, Screen.PROFILE_BILLING, Screen.PROFILE_PURCHASE, Screen.PROFILE_TRIAL, Screen.PROFILE_LANGUAGE, Screen.PROFILE_FONT_SIZE, Screen.PROFILE_STORAGE, Screen.PROFILE_PRIVACY, Screen.PROFILE_HELP, Screen.PROFILE_FEEDBACK, Screen.PROFILE_ABOUT) && user == null) screen = Screen.HOME
            if (screen == Screen.ACCOUNT_CLOSURE && accountClosure.owner == null) screen = if (user == null) Screen.HOME else Screen.PROFILE
            if (screen in setOf(Screen.DEVICES, Screen.SESSIONS, Screen.SESSION_DETAIL, Screen.CLOUD_DETAIL) ||
                screen == Screen.SCHEDULES && user == null) screen = Screen.HOME
            phone = state.getString("phone").orEmpty()
            phoneRegion = LoginPhoneRegion.fromPrefix(state.getString("phoneRegion"))
            val numbers = state.getStringArray("codeDestinations").orEmpty()
            val deadlines = state.getLongArray("codeDeadlines")
            numbers.forEachIndexed { index, number ->
                deadlines?.getOrNull(index)?.let { codeCooldowns.record(number, it) }
            }
            // Restore the single mainland deadline saved by earlier versions.
            state.getString("lastCodeSentPhone")?.let { codeCooldowns.record(it, state.getLong("resendDeadlineMs")) }
            draft = state.getString("draft").orEmpty()
            pendingCameraUri = state.getString("pendingCameraUri")?.let(Uri::parse)
            pendingCameraDestination = state.getString("pendingCameraDestination")
                ?: pendingCameraUri?.let { composerDestination() } // Existing computer-only saved state.
            // The legacy "agreed" flag also included automatic consent from the installation gate.
            agreed = state.getBoolean(STATE_LOGIN_CONSENT, false)
            if (!agreed && (screen == Screen.LOGIN_PHONE || screen == Screen.LOGIN_CODE)) {
                screen = Screen.LOGIN_METHOD
            }
            employeeConsentTarget.value = state.getBoolean("employeeConsentTarget")
            loginConsentPrompt.value = state.getBoolean("loginConsentPrompt")
            if (screen == Screen.LEGAL_DOCUMENT) {
                val url = state.getString("legalDocumentUrl").orEmpty()
                val title = state.getString("legalDocumentTitle").orEmpty()
                val returnScreen = runCatching {
                    Screen.valueOf(state.getString("legalDocumentReturnScreen").orEmpty())
                }.getOrDefault(Screen.HOME)
                val safeReturnScreen = returnScreen.takeUnless { it == Screen.LEGAL_DOCUMENT ||
                    (it == Screen.ACCOUNT_CLOSURE && accountClosure.owner == null) }
                    ?.takeUnless { user == null && it in setOf(Screen.PROFILE, Screen.PROFILE_USAGE, Screen.PROFILE_USAGE_ACTIVITY, Screen.PROFILE_BILLING, Screen.PROFILE_PURCHASE, Screen.PROFILE_TRIAL, Screen.PROFILE_LANGUAGE, Screen.PROFILE_FONT_SIZE, Screen.PROFILE_STORAGE, Screen.PROFILE_PRIVACY, Screen.PROFILE_HELP, Screen.PROFILE_FEEDBACK,
                        Screen.PROFILE_ABOUT) }
                    ?: Screen.HOME
                legalDocument = if (title.isNotBlank() && LegalDocumentUrl.isAllowed(url)) {
                    LegalDocument(title, url, safeReturnScreen)
                } else null
                if (legalDocument == null) screen = Screen.HOME
            }
            val remaining = codeCooldowns.remaining(loginNumber)
            if (remaining > 0) startCountdown(remaining)
        }
        setContent {
            languageStore.language
            LobsterTheme(appearance = appearanceStore) {
                Box(Modifier.fillMaxSize()) {
                    if (showLaunchScreen) {
                        LaunchScreen()
                        LaunchedEffect(Unit) { showLaunchScreen = false }
                    } else AppContent()
                    LaunchedEffect(inAppToastToken) {
                        if (inAppToastToken > 0 && inAppToastMessage != null) {
                            kotlinx.coroutines.delay(2_500L)
                            inAppToastMessage = null
                        }
                    }
                    LobsterCenteredToastOverlay(inAppToastMessage)
                }
            }
        }
        if (!receiveBrowserLogin(intent)) handleUmengIntegrationTestIntent(intent, "onCreate")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (!consentedStartup) return
        if (!receiveBrowserLogin(intent)) handleUmengIntegrationTestIntent(intent, "onNewIntent")
    }

    private fun receiveBrowserLogin(incoming: Intent): Boolean {
        val uri = incoming.data ?: return false
        if (incoming.action != Intent.ACTION_VIEW || !browserLogin.receive(uri, user == null)) return false
        setIntent(Intent(incoming).setData(null))
        if (user == null && (browserLogin.waiting || browserLogin.failed)) screen = Screen.LOGIN_METHOD
        return true
    }

    private fun handleUmengIntegrationTestIntent(intent: Intent?, source: String) {
        val uri = intent?.data ?: return
        val debugKey = uri.getQueryParameter("apm_debugkey")
        val sendAgingRaw = uri.getQueryParameter("apm_sendaging")
        val sendAgingHours = sendAgingRaw?.toLongOrNull()
        val schemeMatches = BuildConfig.UMENG_ENABLED &&
            uri.scheme.equals("um.${BuildConfig.UMENG_APP_KEY}", ignoreCase = true)
        if (BuildConfig.DEBUG && schemeMatches) {
            Log.i(
                UmengDiagnostics.TAG,
                "stage=intent_received source=$source action=${intent.action} schemeMatch=true " +
                    "host=${uri.host.orEmpty()} path=${uri.path.orEmpty()} " +
                    "debugKeyPresent=${!debugKey.isNullOrBlank()} " +
                    "marker=${UmengDiagnostics.fingerprint(debugKey)} sendAgingRaw=$sendAgingRaw " +
                    "alreadyScheduled=$umengIntegrationTestScheduled",
            )
        }
        val isIntegrationTest = BuildConfig.DEBUG &&
            schemeMatches &&
            !debugKey.isNullOrBlank() &&
            sendAgingHours != null && sendAgingHours >= 0
        if (!isIntegrationTest) {
            if (BuildConfig.DEBUG && schemeMatches) {
                Log.e(
                    UmengDiagnostics.TAG,
                    "stage=intent_rejected reason=missing_or_invalid_integration_parameters",
                )
            }
            return
        }
        if (umengIntegrationTestScheduled) {
            Log.w(UmengDiagnostics.TAG, "stage=intent_ignored reason=test_already_scheduled")
            return
        }
        umengIntegrationTestScheduled = true

        // U-APM normally consumes these parameters from onActivityCreated. When a
        // browser reuses the existing Activity, Android calls onNewIntent instead,
        // so apply the same marker here as well.
        com.umeng.umcrash.UMCrashUtils.setIntegrationTesingParams(debugKey)
        com.efs.sdk.base.integrationtesting.IntegrationTestingUtil
            .setIntegrationTestingInPeriod(true)
        val expiresAt = UmengDiagnostics.persistIntegrationMarker(this, debugKey, sendAgingHours)
        Log.i(
            UmengDiagnostics.TAG,
            "stage=marker_applied source=$source marker=${UmengDiagnostics.fingerprint(debugKey)} " +
                "sendAgingHours=${sendAgingHours.coerceAtMost(6L)} expiresAt=$expiresAt " +
                "networkProbeScheduled=true",
        )
        UmengDiagnostics.scheduleIntegrationNetworkProbe(this, "after_marker_applied")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("screen", screen.name)
        outState.putString("usageReturnScreen", usageReturnScreen.name)
        outState.putString("purchaseReturnScreen", purchaseReturnScreen.name)
        outState.putString("phone", phone)
        outState.putString("phoneRegion", phoneRegion.prefix)
        val activeCodes = codeCooldowns.active()
        outState.putStringArray("codeDestinations", activeCodes.keys.toTypedArray())
        outState.putLongArray("codeDeadlines", activeCodes.values.toLongArray())
        outState.putString("draft", draft)
        outState.putString("pendingCameraUri", pendingCameraUri?.toString())
        outState.putString("pendingCameraDestination", pendingCameraDestination)
        outState.putBoolean(STATE_LOGIN_CONSENT, agreed)
        outState.putBoolean("employeeConsentTarget", employeeConsentTarget.value)
        outState.putBoolean("loginConsentPrompt", loginConsentPrompt.value)
        legalDocument?.let { document ->
            outState.putString("legalDocumentTitle", document.title)
            outState.putString("legalDocumentUrl", document.url)
            outState.putString("legalDocumentReturnScreen", document.returnScreen.name)
        }
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        attachments.forEach { it.draftFile?.close() }
        remoteDetailAttachments.forEach { it.draftFile?.close() }
        RemoteBackgroundSyncService.cancel(this)
        remoteClient?.sessionReads?.configure(null)
        snapshotRetry.cancel()
        remoteRefreshHandler.removeCallbacksAndMessages(null)
        resetTestModeUnlock()
        if (!consentedStartup) {
            super.onDestroy()
            return
        }
        if (connectivityListening) {
            runCatching { connectivity.unregisterNetworkCallback(connectivityCallback) }
                .onFailure { Log.w("LobsterNetwork", "Connectivity listener removal failed type=${it.javaClass.simpleName}") }
            connectivityListening = false
            Log.d("LobsterNetwork", "Connectivity listener released")
        }
        remoteRefreshRunnable?.let(remoteRefreshHandler::removeCallbacks)
        remoteRefreshRunnable = null
        remoteRecentJob?.cancel()
        remoteRecentJob = null
        cancelVoiceInput()
        remoteRealtime.stop()
        timer?.cancel()
        super.onDestroy()
    }

    override fun onStart() {
        RemoteBackgroundSyncService.cancel(this)
        super.onStart()
        if (!consentedStartup) return
        RemoteSyncTargetEvents.listener = {
            runOnUiThread { handleRemoteSyncTargetChanged() }
        }
        if (remoteSyncEnabled) remoteClient?.takeIf { it.isReady }?.let {
            ensureDeletionInbox(it)
            remoteRealtime.start(it)
            if (remoteControlStateStale) scheduleRemoteRealtimeRefresh(
                devices = screen == Screen.DEVICES || showHomeDevicePicker,
                sessions = screen == Screen.SESSIONS || screen == Screen.HOME,
                detail = screen == Screen.SESSION_DETAIL,
            )
        }
    }

    override fun onPause() {
        remoteClient?.settingsConversation?.setForeground(false)
        if (voicePhase != VoiceInputPhase.IDLE) cancelVoiceInput()
        if (completedUnreadSessionIDs.isNotEmpty()) Log.d("LobsterRenderer", "session_read foreground=false")
        readForeground = false
        workspace?.schedules?.leave(privacy = true)
        // Start while still visible; Android 12+ disallows arbitrary background FGS starts.
        if (consentedStartup && remoteSyncEnabled && !isFinishing && !isChangingConfigurations) {
            remoteClient?.let {
                it.backgroundActivity.preparing(remoteHomeSubmitting || remoteCommandBusy)
                RemoteBackgroundSyncService.begin(this, it)
            }
        }
        flushPendingDraftSave()
        remoteClient?.sessionReads?.retryPersistence()
        resetTestModeUnlock()
        super.onPause()
    }

    override fun onStop() {
        queuedAppliedRefresh = null
        pauseInputSync()
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        snapshotRetry.cancel()
        remoteRefreshRunnable?.let(remoteRefreshHandler::removeCallbacks)
        remoteRefreshRunnable = null
        if (!consentedStartup) {
            super.onStop()
            return
        }
        resetRemotePresenceDisplay()
        cancelVoiceInput()
        RemoteSyncTargetEvents.listener = null
        if (remoteSyncEnabled && remoteClient != null) remoteControlStateStale = true
        remoteRealtime.stop()
        RemoteBackgroundSyncService.enterBackground()
        super.onStop()
    }

    private fun activateRemoteRealtime(client: RemoteDevicesClient) {
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) && remoteSyncEnabled && client.isReady) {
            ensureDeletionInbox(client)
            remoteRealtime.start(client)
            val selected = selectedSession?.id?.takeIf { screen == Screen.SESSION_DETAIL && !it.startsWith("pending:") }
            remoteRealtime.watchSession(selected, selected?.let(client::cachedSeq))
        }
    }

    private fun handleRemoteSyncTargetChanged() {
        remoteHistoryVisited = false
        explicitHistoryTarget = null
        explicitHistoryRevision++
        snapshotRetry.cancel()
        if (remoteSyncTargetRefreshScheduled || user == null || !remoteSyncEnabled) return
        remoteSyncTargetRefreshScheduled = true
        val environmentScope = AppConfiguration.capture()
        remoteRefreshHandler.post {
            remoteSyncTargetRefreshScheduled = false
            if (AppConfiguration.capture() !== environmentScope) return@post
            resetRemotePresenceDisplay()
            resetRemoteHistoryAgentFilters()
            confirmedDisconnections = emptyMap()
            remoteGeneration++
            remoteHomeSubmissionGeneration++
            remoteHomeSubmitting = false
            remoteHomeSubmissionStatus = null
            dismissOptimisticHomeSession()
            remoteMessageGeneration++
            remoteRealtime.stop()
            remoteClient?.clearSession()
            remoteClient = null
            remoteDeletionInbox = null
            invalidateRemoteRecentSessions(clear = true)
            remoteControlStateStale = true
            retryDesktopId = null
            remoteLoading = false
            remoteHomeLoading = false
            remoteSessionsLoading = false
            remoteMessagesLoading = false
            val message = "服务数据已更新，正在重新连接。"
            remoteError = message
            remoteHomeError = message
            remoteSessionsError = message
            when (screen) {
                Screen.DEVICES -> refreshRemoteDevices()
                Screen.SESSIONS, Screen.SESSION_DETAIL -> refreshRemoteSessions()
                else -> refreshRemoteHome()
            }
        }
    }

    private fun scheduleRemoteRealtimeRefresh(devices: Boolean = false, sessions: Boolean = false,
                                              detail: Boolean = false, metadata: Boolean = false) {
        remoteRefreshDevicesPending = remoteRefreshDevicesPending || devices
        remoteRefreshSessionsPending = remoteRefreshSessionsPending || sessions
        remoteRefreshDetailPending = remoteRefreshDetailPending || detail
        remoteRefreshMetadataPending = remoteRefreshMetadataPending || metadata
        val prompt = remoteRefreshDevicesPending || remoteRefreshDetailPending || queuedAppliedRefresh != null ||
            remoteRefreshMetadataPending || remoteCatalogPlan.prompt
        if (remoteRefreshRunnable != null) {
            if (!prompt || remoteRefreshPrompt) return
            remoteRefreshRunnable?.let(remoteRefreshHandler::removeCallbacks)
        }
        remoteRefreshPrompt = prompt
        val task = Runnable {
            remoteRefreshRunnable = null
            val appliedRefresh = queuedAppliedRefresh
            queuedAppliedRefresh = null
            if (!lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) || !remoteSyncEnabled) return@Runnable
            val refreshDevices = remoteRefreshDevicesPending
            val broadSessions = remoteRefreshSessionsPending || remoteCatalogPlan.sessions || remoteCatalogPlan.full
            val refreshSessions = remoteRefreshSessionsPending || remoteCatalogPlan.sessions || remoteCatalogPlan.full || remoteCatalogPlan.sessionIdsByDevice.isNotEmpty()
            val refreshDetail = remoteRefreshDetailPending
            val refreshMetadata = remoteRefreshMetadataPending
            val plan = remoteCatalogPlan
            remoteCatalogPlan = RemoteCatalogRefreshPlan()
            remoteRefreshMetadataPending = false
            remoteRefreshDevicesPending = false
            remoteRefreshSessionsPending = false
            remoteRefreshDetailPending = false
            if (!remoteLoading && !remoteHomeLoading && !remoteSessionsLoading) {
                Log.d("LobsterRenderer", "Refresh batch devices=$refreshDevices sessions=$refreshSessions detail=$refreshDetail metadata=$refreshMetadata agents=${plan.agents.size} models=${plan.models.size}")
            }
            if (refreshDevices) {
                if (remoteLoading || remoteSessionsLoading || remoteHomeLoading)
                    scheduleRemoteRealtimeRefresh(devices = true, metadata = true)
                else if (showHomeDevicePicker) refreshHomeDevicePicker()
                else refreshRemoteDevices(refreshRecent = !refreshSessions)
            }
            if (refreshSessions) {
                val showingComputerHistory = screen == Screen.SESSIONS && !historyCloud
                if (!showingComputerHistory && (broadSessions || RemoteCatalogTargets.affectsHistory(plan,
                        remoteSessionDeviceFilterId, remoteSessionAgentFilterId,
                        remoteSessions + remoteRecentSessions + listOfNotNull(selectedSession)))) {
                    // Defer hidden history reads, but reconcile before showing the list again.
                    remoteHistoryCatalogDirty = true
                }
                if (remoteSessionsLoading || remoteLoading || remoteHomeLoading ||
                    android.os.SystemClock.elapsedRealtime() - lastCatalogHintRefreshMs < 5_000) {
                    remoteCatalogPlan = remoteCatalogPlan.merged(plan.copy(full = false, sessions = plan.sessions || plan.full, agents = emptySet(), models = emptySet()))
                    scheduleRemoteRealtimeRefresh(sessions = broadSessions)
                } else {
                    lastCatalogHintRefreshMs = android.os.SystemClock.elapsedRealtime()
                    val targeted = !broadSessions && plan.sessionIdsByDevice.isNotEmpty()
                    if (targeted) {
                        remoteDrawerChanges = remoteDrawerChanges.toMutableMap().apply {
                            plan.sessionIdsByDevice.forEach { (device, ids) ->
                                put(device, get(device).orEmpty().toMutableMap().apply {
                                    ids.forEach { id -> put(id, (get(id) ?: 0) + 1) }
                                })
                            }
                        }
                    }
                    // Hidden history need not reload on every streaming event. Opening it still refreshes normally.
                    if (showingComputerHistory && (!targeted || RemoteCatalogTargets.affectsHistory(plan,
                            remoteSessionDeviceFilterId, remoteSessionAgentFilterId,
                            remoteSessions + remoteRecentSessions + listOfNotNull(selectedSession))))
                        refreshRemoteSessions(forceAuthentication = false, catalogOnly = true, refreshAgentGroups = !targeted)
                    else if (!targeted || selectedRemoteDeviceId in plan.sessionIdsByDevice)
                        refreshRemoteRecentSessions(refreshAgentGroups = !targeted)
                }
            }
            refreshRemoteCatalogMetadata(plan, refreshMetadata)
            if (screen == Screen.SESSION_DETAIL && (refreshDetail || appliedRefresh?.invoke() == true)) {
                if (messageReadInFlight) {
                    queuedAppliedRefresh = appliedRefresh
                    scheduleRemoteRealtimeRefresh(detail = refreshDetail)
                } else fetchRemoteMessages(silent = true)
            }
        }
        remoteRefreshRunnable = task
        remoteRefreshHandler.postDelayed(task, if (prompt) 250 else 5_000)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        readWindowFocused = hasFocus
    }

    override fun onResume() {
        super.onResume()
        remoteClient?.settingsConversation?.setForeground(true)
        RemoteBackgroundSyncService.cancel(this)
        readForeground = true
        if (completedUnreadSessionIDs.isNotEmpty()) Log.d("LobsterRenderer", "session_read foreground=true")
        remoteClient?.sessionReads?.retryPersistence()
        if (!consentedStartup) return
        // Also reconciles the path when callback registration is unavailable on a device.
        updateNetworkAvailability("resume")
        if (screen == Screen.SESSION_DETAIL && selectedSession != null && remoteSyncEnabled && networkAvailable) {
            remoteHistoryPagination.requestRecheck()
            artifactListDirty = true
            decisionReadySessionId = null
            scheduleRemoteRealtimeRefresh(detail = true)
        }
        if (::languageStore.isInitialized) languageStore.refreshSystemLanguageIfNeeded()
        if (screen == Screen.PROFILE || screen == Screen.PROFILE_PURCHASE) user?.let(::reloadProfile)
    }

    @Composable
    private fun AppContent() {
        val promotions = rememberMobilePromotions(user, testModeEnabled, profileHttp)
        val drawerState = remember { RevealDrawerState() }
        LaunchedEffect(openHistoryDrawer, screen) {
            if (openHistoryDrawer && screen == Screen.HOME) {
                try { drawerState.open() } finally { openHistoryDrawer = false }
            }
        }
        val activityWorkspace = workspace
        val cloudListVisible = activityWorkspace != null && (
            drawerState.isOpenAndSettled && activityWorkspace.canSelectCloud ||
            screen == Screen.SESSIONS && historyCloud ||
            screen == Screen.SCHEDULES && activityWorkspace.caps.offersSchedules ||
            screen == Screen.TASK_SEARCH && activityWorkspace.canSelectCloud && taskSearchState.scope != TaskSource.DESKTOP)
        LaunchedEffect(activityWorkspace, activityWorkspace?.activityScope, cloudListVisible, networkAvailable) {
            if (cloudListVisible && networkAvailable && activityWorkspace?.activityNotifications == true) {
                lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { activityWorkspace.watchActivity() }
            }
        }
        val pageTransitionState = remember(user?.userId) { PageTransitionState() }
        var agentSettingsChildOpen by remember { mutableStateOf(false) }
        val executionDevice = homeExecutionDevice
        val executionAgent = homeOptions(executionDevice)?.agentId?.value
        LaunchedEffect(remoteClient, screen, executionDevice?.id, executionAgent, selectedSession) {
            val tracker = remoteClient?.settingsConversation ?: return@LaunchedEffect
            when (screen) {
                Screen.HOME -> executionDevice?.let { tracker.navigate(it.id, executionAgent ?: "main", null) }
                Screen.SESSION_DETAIL -> selectedSession?.let {
                    if (!it.id.startsWith("pending:")) {
                        tracker.navigate(it.deviceId, it.agentId ?: "main", it.id)
                        tracker.observeRun(it)
                    }
                }
                else -> Unit
            }
        }
        LaunchedEffect(checkInLoginReturnRevision) {
            if (checkInLoginReturnRevision > 0 && screen == Screen.HOME && user != null) drawerState.open()
        }
        var drawerNavigationPending by remember { mutableStateOf(false) }
        val readClient = remoteClient
        LaunchedEffect(Unit) {
            // Keep observing writes even when background composition is not producing frames.
            snapshotFlow { Triple(remoteClient, remoteHomeSubmitting, remoteCommandBusy) }
                .collect { (client, creating, sending) -> client?.backgroundActivity?.preparing(creating || sending) }
        }
        val backgroundHasWork by (readClient?.backgroundActivity?.hasWork
            ?: remember { kotlinx.coroutines.flow.MutableStateFlow(false) }).collectAsState()
        val notificationPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
            RemoteUnreadNotifications.update(this@MainActivity, remoteClient?.sessionReads?.unreadIDs?.value?.size ?: 0, BadgeDiagnostic.Reason.PERMISSION_RESULT)
        }
        LaunchedEffect(completedUnreadSessionIDs.isNotEmpty(), backgroundHasWork, readForeground) {
            if (android.os.Build.VERSION.SDK_INT >= 33 && readForeground && (completedUnreadSessionIDs.isNotEmpty() || backgroundHasWork)) {
                val preferences = getSharedPreferences("task_notifications", MODE_PRIVATE)
                if (androidx.core.content.ContextCompat.checkSelfPermission(this@MainActivity,
                        android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED &&
                    !preferences.getBoolean("permission_requested", false)) {
                    preferences.edit().putBoolean("permission_requested", true).apply()
                    notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
                }
            }
        }
        LaunchedEffect(Unit) {
            snapshotFlow { remoteClient }.collectLatest { client ->
                completedUnreadSessionIDs = emptySet()
                if (client == null) RemoteUnreadNotifications.update(this@MainActivity, 0, BadgeDiagnostic.Reason.CLIENT_CLEARED)
                client?.sessionReads?.unreadIDs?.collect {
                    completedUnreadSessionIDs = it
                    RemoteUnreadNotifications.update(this@MainActivity, it.size, BadgeDiagnostic.Reason.FOREGROUND_UNREAD)
                }
            }
        }
        LaunchedEffect(readClient) {
            failedUnreadSessionIDs = emptySet()
            readClient?.sessionReads?.failedUnreadIDs?.collect { failedUnreadSessionIDs = it }
        }
        fun verifiedReply(session: RemoteSessionSummary) = partialReadReply?.takeIf { (source, _) ->
            remotePartialReadSessionId == session.id && !remoteMessagesLoading && source.id == session.id &&
                source.deviceId == session.deviceId && source.runId == session.runId && source.latestSeq == session.latestSeq &&
                source.controlVersion == session.controlVersion && source.runStatusVersion == session.runStatusVersion
        }?.second
        fun readableSession() = selectedSession?.takeIf { session ->
            val partialReply = verifiedReply(session)
            (session.id in completedUnreadSessionIDs || session.id in failedUnreadSessionIDs) && RemoteSessionReadState.canMarkDisplayed(
                session, remoteMessages, displayedReadSeq ?: partialReply?.let { session.latestSeq },
                visible = screen == Screen.SESSION_DETAIL && drawerState.isClosedAndSettled &&
                    !showRemoteSessionMenu && !showRemoteDeleteConfirmation && !showRemoteArtifactsSheet &&
                    !showHomeDevicePicker && !showDetailModelPicker && !showRemoteDetailAttachmentMenu && previewRemoteAttachment == null &&
                    remoteConversationAlert == null && homeAlertMessage == null && voiceErrorMessage == null && mediaPermissionNotice == null &&
                    !showLogoutConfirmation && !showLeaveConfirmation && voicePhase == VoiceInputPhase.IDLE,
                foreground = readForeground && readWindowFocused,
                // Command connectivity is independent of whether a complete cached reply is visible.
                partial = remotePartialReadSessionId == session.id || remoteMessagesLoading,
                verifiedPartialReply = partialReply,
                contentIsLoaded = { block -> remoteReplyContentKey(session.id, block)?.let(remoteReplyContent::containsKey) == true },
            )
        }
        LaunchedEffect(readClient) {
            if (readClient == null) return@LaunchedEffect
            snapshotFlow { readableSession() }
                .distinctUntilChanged()
                .collectLatest { readSession ->
                    if (readSession != null) {
                        // Wait for the content frame, then recheck live visibility/lifecycle state.
                        androidx.compose.runtime.withFrameNanos { }
                        if (remoteClient === readClient && readableSession() == readSession) {
                            Log.d("LobsterRenderer", "session_read acknowledge source=complete_detail")
                            readClient.markSessionDisplayed(readSession)
                        }
                    }
                }
        }
        val account = user
        val environment = remember(testModeEnabled) { AppConfiguration.capture() }
        val sessionGeneration = LoginGateway.sessionGeneration()
        val availableVersion = rememberAvailableAppVersion(environment)
        var updateDismissed by rememberSaveable(environment) { mutableStateOf(false) }
        val cloudWorkspace = remember(account?.ownerId, environment, sessionGeneration) {
            account?.let { owner ->
                val api = CloudApi(environment, { user?.ownerId == owner.ownerId &&
                    LoginGateway.sessionGeneration() == sessionGeneration }, { force, rejected ->
                    LoginGateway.businessAccessToken(applicationContext, owner, LoginGateway.currentSession(applicationContext), force, rejected)
                }, owner = owner.ownerId)
                CloudWorkspace(api, getSharedPreferences("cloud_workspace", MODE_PRIVATE), owner.ownerId) {
                    AndroidAttribution.taskAttribution(applicationContext, owner.ownerId)
                }
            }
        }
        DisposableEffect(cloudWorkspace) {
            workspace = cloudWorkspace
            onDispose {
                cloudWorkspace?.resetSchedules()
                cloudWorkspace?.close()
                resetCloudInput()
                cloudSubmitting = false
                workspace = null
            }
        }
        LaunchedEffect(cloudWorkspace, networkAvailable) {
            if (networkAvailable && cloudWorkspace != null) {
                cloudWorkspace.discover(account?.let { loadPreferredRemoteDevice(it.userId) } != null)
                if (cloudWorkspace.cloud) runCatching { cloudWorkspace.recover() }
                snapshotFlow { cloudWorkspace.schedules.needsDiscovery && !cloudWorkspace.discovering }.collect { retry ->
                    if (retry) {
                        cloudWorkspace.schedules.needsDiscovery = false
                        cloudWorkspace.discover(account?.let { loadPreferredRemoteDevice(it.userId) } != null)
                    }
                }
            }
        }
        val checkInState = remember(account?.ownerId, environment, sessionGeneration) {
            account?.takeIf { it.enterpriseId == null }?.let { owner ->
                val current = { LoginGateway.sessionGeneration() == sessionGeneration &&
                    user?.ownerId == owner.ownerId && AppConfiguration.capture() === environment }
                DailyCheckInState(DailyCheckInService(token = { force, rejected ->
                    LoginGateway.businessAccessToken(applicationContext, owner,
                        LoginGateway.currentSession(applicationContext), force, rejected)
                }, environment = environment, isCurrent = current), isCurrent = current)
            }
        }
        DisposableEffect(checkInState) { onDispose { checkInState?.invalidate() } }
        HomeDailyCheckInFeedback(checkInState, true, languageStore.language)
        val scope = rememberCoroutineScope()
        val focusManager = LocalFocusManager.current
        val keyboardController = LocalSoftwareKeyboardController.current
        val rootDensity = LocalDensity.current
        val rootImeInsets = WindowInsets.ime
        val imeVisible by remember(rootImeInsets, rootDensity) { derivedStateOf { rootImeInsets.getBottom(rootDensity) > 0 } }
        val hasDrawer = if (screen == Screen.CLOUD_DETAIL) cloudOrigin == Screen.HOME else AppDrawerNavigation.showsMenu(screen.name, sessionDetailBackScreen in setOf(Screen.SESSIONS, Screen.TASK_SEARCH))
        val openDrawer: () -> Unit = remember(scope, focusManager, keyboardController) {
            {
                if (!drawerState.isOpen) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
                focusManager.clearFocus()
                keyboardController?.hide()
                cancelVoiceInput()
                scope.launch { drawerState.open() }
            }
        }
        LaunchedEffect(user?.userId) {
            val ownerId = user?.userId
            if (ownerId != null && selectedRemoteDeviceId == null) {
                selectedRemoteDeviceId = loadPreferredRemoteDevice(ownerId)
                preferredRemoteDeviceName = loadPreferredRemoteDeviceName(ownerId)
            }
            if (ownerId != null && !remoteSessionFilterInitialized) {
                remoteSessionDeviceFilterId = null
                remoteSessionFilterInitialized = true
            }
            if (ownerId != null && draft.isBlank()) {
                val loadedDraft = withContext(Dispatchers.IO) {
                    runCatching { remoteCommandStore.loadDraft(ownerId, "__new__") }.getOrDefault("")
                }
                if (user?.userId == ownerId && draft.isBlank() && loadedDraft.isNotEmpty()) {
                    draft = loadedDraft
                }
            }
            if (ownerId != null && remoteSyncEnabled && remoteSessions.isEmpty()) {
                user?.let {
                    loadPersistedRemoteSessions(it)
                    loadPersistedRemoteRecentSessions(it)
                }
            }
        }
        LaunchedEffect(user?.userId) {
            user?.let { loadProfileIfNeeded(it) }
        }
        LaunchedEffect(screen, user?.userId, historyCloud) {
            if (user == null) clearRemoteDevices()
            else if (screen == Screen.HOME && remoteSyncEnabled && !remoteHomeLoading) refreshRemoteHome()
            else if (screen == Screen.DEVICES && remoteSyncEnabled && !remoteLoading) refreshRemoteDevices()
            else if (screen == Screen.SESSIONS && !historyCloud && remoteSyncEnabled && !remoteSessionsLoading && (!remoteSessionsLoaded || remoteHistoryCatalogDirty)) refreshRemoteSessions()
        }
        val terminalSession = selectedSession?.takeIf { screen == Screen.SESSION_DETAIL &&
            it.runId != null && it.runStatus in setOf("succeeded", "failed", "cancelled", "interrupted", "timed_out") }
        LaunchedEffect(terminalSession?.id, terminalSession?.runId, user?.userId, remoteClient, remoteSyncEnabled) {
            val terminal = terminalSession ?: return@LaunchedEffect
            val client = remoteClient ?: return@LaunchedEffect
            if (!remoteSyncEnabled) return@LaunchedEffect
            val connection = client.connectionEpoch
            val epoch = remoteDetailEpoch
            for (wait in RemoteDetailRefreshPolicy.terminalDelays) {
                delay(wait)
                val current = selectedSession ?: break
                if (remoteDetailEpoch != epoch || current.id != terminal.id || current.runId != terminal.runId ||
                    client.connectionEpoch != connection || client !== remoteClient) break
                if (!networkAvailable || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) continue
                val needsReply = RemoteDetailRefreshPolicy.needsFinalReply(current, remoteMessages)
                val pendingFile = remoteMessages.any { message -> message.blocks.any { block ->
                    RemoteArtifactPolicy.needsManifestRefresh(block, current.id, remoteArtifacts)
                } }
                if (needsReply || pendingFile || wait >= 40_000L && RemoteDetailRefreshPolicy.recentTerminal(current, client.serverNow())) {
                    artifactListDirty = true
                    scheduleRemoteRealtimeRefresh(detail = true)
                }
            }
        }
        LaunchedEffect(screen, user?.userId, selectedSession?.id) {
            val sessionId = selectedSession?.id
            remoteRealtime.watchSession(
                sessionId?.takeIf { screen == Screen.SESSION_DETAIL && !it.startsWith("pending:") },
                sessionId?.takeIf { screen == Screen.SESSION_DETAIL }?.let { remoteClient?.cachedSeq(it) },
            )
            if (screen == Screen.SESSION_DETAIL && sessionId != null) {
                // A drawer selection changes the session without changing the screen. Start
                // its read immediately; polling is recovery, never the initial-load trigger.
                if (remoteSyncEnabled && !remoteMessagesLoading && !sessionId.startsWith("pending:")) {
                    refreshRemoteMessages()
                    reconcileRemotePendingSend()
                }
                if (!sessionId.startsWith("pending:")) lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                    fun refreshInterval(): Long? {
                        val session = selectedSession?.takeIf { it.id == sessionId } ?: return null
                        if (screen != Screen.SESSION_DETAIL || !remoteSyncEnabled || !networkAvailable) return null
                        val awaitingSync = ((remoteRealtime.needsHttpRecovery || !remoteRealtime.hasActiveSubscription(sessionId)) && remoteClient?.isReady == true) ||
                            remoteDetailStaleSessionId == sessionId ||
                            remotePendingSend?.let { it.sessionId == sessionId && !it.isFailure } == true ||
                            remoteOptimisticContinuation?.sessionId == sessionId
                        return RemoteDetailRefreshPolicy.intervalMillis(session, remoteMessages, awaitingSync,
                            awaitingCreate = remoteOptimisticCreate?.sessionId == sessionId)
                    }
                    snapshotFlow { refreshInterval() }.collectLatest { interval ->
                        if (interval == null) return@collectLatest
                        while (true) {
                            delay(interval)
                            if (refreshInterval() != interval) break
                            if (!remoteMessagesLoading) {
                                fetchRemoteMessages(silent = true)
                                reconcileRemotePendingSend()
                            }
                        }
                    }
                }
            }
        }
        LaunchedEffect(screen) {
            // Edit focus is a one-shot intent scoped to the page that requested it.
            if (screen !in setOf(Screen.HOME, Screen.CLOUD_DETAIL)) homeVoiceEditFocusRequest = 0
            if (screen != Screen.SESSION_DETAIL) remoteDetailVoiceEditFocusRequest = 0
            focusManager.clearFocus()
            keyboardController?.hide()
            if (screen != Screen.HOME && !drawerNavigationPending) drawerState.close()
        }
        LaunchedEffect(user?.userId) {
            snapshotFlow { drawerState.isOpen }
                .distinctUntilChanged()
                .collect { isOpen ->
                    if (isOpen) {
                        cancelResend()
                        focusManager.clearFocus()
                        keyboardController?.hide()
                        if (user != null && remoteSyncEnabled && !remoteRecentLoading &&
                            SystemClock.elapsedRealtime() - lastRemoteRecentRefreshMs > 15_000) {
                            Log.i("LobsterRenderer", "Drawer opened; scheduling recent sessions refresh")
                            refreshRemoteRecentSessions()
                        }
                    }
                }
        }
        BackHandler(enabled = screen != Screen.AGENT_SETTINGS && (imeVisible || drawerState.isOpen || screen != Screen.HOME)) {
            if (drawerState.isOpen) scope.launch { drawerState.close() }
            else if (imeVisible) { focusManager.clearFocus(); keyboardController?.hide() }
            else back()
        }
        val deletionScopeKey = listOf(user?.userId, remoteClient, remoteClient?.connectionEpoch, screen, selectedRemoteDeviceId, drawerState.isOpen)
        val deletionActions = remember(deletionScopeKey) {
            val isOpen = drawerState.isOpen
            SessionListDeletionActions(
                scopeKey = deletionScopeKey,
                unavailableReason = { session -> remoteSessionDeletionCheck(session).let {
                    if (it.isAvailable && !remoteSessionDeleting) null
                    else it.access.unavailableMessage ?: "当前无法删除任务"
                } },
                delete = { requestRemoteSessionDeletion(it, if (drawerState.isOpen) "drawer" else "history") },
                analyticsEntry = if (isOpen) "drawer" else "history",
            )
        }
        CompositionLocalProvider(
            LocalSessionListDeletionActions provides deletionActions,
            LocalHomeBannerAllowed provides (screen == Screen.HOME),
            LocalOpenTurnUsage provides {
                if (user?.enterpriseId != null) {
                    profileReturnScreen = screen
                    screen = Screen.PROFILE
                } else {
                    usageReturnScreen = screen
                    focusUsageRecords = true
                    requireLogin(Screen.PROFILE_USAGE)
                }
            },
        ) {
        AppRevealDrawer(
            state = drawerState,
            gesturesEnabled = hasDrawer && (screen != Screen.SCHEDULES ||
                (cloudWorkspace?.scheduleNavigation?.editing != true && cloudWorkspace?.schedules?.detailId == null)) &&
                (screen != Screen.SESSION_DETAIL ||
                (!showRemoteArtifactsSheet && previewRemoteAttachment == null && !showRemoteDeleteConfirmation)),
            onDragStarted = { focusManager.clearFocus(); keyboardController?.hide(); cancelVoiceInput() },
            drawerContent = {
                androidx.compose.runtime.key(user?.ownerId) {
                    DrawerContent(isActive = drawerState.isOpenAndSettled, checkInState = checkInState, claimScope = scope) { captureSearch, destination ->
                        if (drawerState.isOpenAndSettled && !drawerNavigationPending) {
                            drawerNavigationPending = true
                            focusManager.clearFocus()
                            keyboardController?.hide()
                            scope.launch {
                                try {
                                    if (captureSearch) pageTransitionState.captureSearchSource()
                                    destination()
                                    drawerState.close()
                                } finally {
                                    drawerNavigationPending = false
                                }
                            }
                        }
                    }
                }
            },
        ) {
            Surface(
                // The reveal shell moves this complete page without changing its layout.
                modifier = Modifier.fillMaxSize(),
                color = MaterialTheme.colorScheme.background,
            ) {
                Box(Modifier.fillMaxSize()) {
                    Box(
                        Modifier.fillMaxSize().then(if (screen == Screen.LOGIN_PHONE || screen == Screen.LOGIN_CODE) Modifier else Modifier.imePadding())
                            .pointerInput(Unit) { detectTapGestures { focusManager.clearFocus(); keyboardController?.hide() } },
                    ) {
                        PageTransitionHost(route = screen.name, accountKey = user?.userId,
                            animateRouteChange = !(drawerNavigationPending && hasDrawer),
                            state = pageTransitionState,
                            backPreviewKey = backPreviewScreen()?.let(::pageVisualKey),
                            allowBackPreview = when (screen) {
                                Screen.PROFILE_FEEDBACK -> !feedbackState.busy && !feedbackState.confirmDiscard &&
                                    (feedbackState.success || (!feedbackState.hasContent && !feedbackState.importing))
                                Screen.PROFILE_STORAGE -> !storageCleaning
                                Screen.ACCOUNT_CLOSURE -> accountClosure.phase != ClosurePhase.SUBMITTING
                                Screen.LOGIN_CODE -> false
                                else -> true
                            },
                            onSearchBack = if (screen == Screen.TASK_SEARCH) ::back else null,
                            onPageBack = if (!hasDrawer && !drawerState.isOpen &&
                                screen !in setOf(Screen.HOME, Screen.TASK_SEARCH) &&
                                !(screen == Screen.AGENT_SETTINGS && agentSettingsChildOpen)) ::back else null,
                            searchDetail = screen == Screen.SESSION_DETAIL && sessionDetailBackScreen == Screen.TASK_SEARCH ||
                                screen == Screen.CLOUD_DETAIL && cloudOrigin == Screen.TASK_SEARCH,
                            stateKey = pageVisualKey(screen)) {
                            Box(Modifier.fillMaxSize().windowInsetsPadding(
                                when (screen) {
                                    Screen.AGENT_SETTINGS, Screen.LOGIN_METHOD, Screen.LOGIN_PHONE, Screen.LOGIN_CODE -> WindowInsets(0, 0, 0, 0)
                                    // These pages paint through the navigation area. Their footer or
                                    // scroll content applies the remaining bottom inset once.
                                    Screen.HOME, Screen.CLOUD_DETAIL, Screen.SESSION_DETAIL, Screen.TASK_SEARCH,
                                    Screen.PROFILE_USAGE, Screen.PROFILE_USAGE_ACTIVITY ->
                                        WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal)
                                    else -> WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)
                                }
                            )) {
                            when (screen) {
                                Screen.AGENT_SETTINGS -> {
                                    val request = agentSettingsRequest
                                    if (request != null && request.owner == (user?.ownerId ?: "local")) {
                                        AgentSettingsScreen(request, languageStore.language, ::closeAgentSettings, remoteClient,
                                            onDetailVisibilityChanged = { agentSettingsChildOpen = it }, handlesRootBack = false) { editor ->
                                            ModelPickerSheet(
                                                models = editor.models, initialModelKey = editor.key,
                                                initialThinking = editor.thinking, aliasKey = null, aliasTitle = null,
                                                onDismiss = editor.cancel, onCommit = editor.save, agentSettings = true,
                                                allowsInheritedOverride = editor.inherited,
                                            )
                                        }
                                    } else LaunchedEffect(Unit) { agentSettingsRequest = null; screen = Screen.HOME }
                                }
                                Screen.HOME -> HomeScreen(openDrawer, !drawerState.isOpen, checkInState, scope, promotions,
                                    availableVersion?.takeIf { !updateDismissed && drawerState.isClosedAndSettled &&
                                        !openHistoryDrawer && !drawerNavigationPending }) { updateDismissed = true }
                                Screen.SCHEDULES -> if (cloudWorkspace != null) {
                                    CloudScheduleScreen(cloudWorkspace, readForeground, drawerState.isOpen, networkAvailable,
                                        openDrawer, onHome = { screen = Screen.HOME },
                                        rediscover = { cloudWorkspace.discover(selectedRemoteDeviceId != null) },
                                        compose = { beginScheduleChat(cloudWorkspace, it) },
                                        open = { occurrence ->
                                            if (workspace === cloudWorkspace && screen == Screen.SCHEDULES && readForeground &&
                                                !drawerState.isOpen && occurrence.canOpen) {
                                                cloudWorkspace.close()
                                                cloudWorkspace.scheduleNavigation.runTarget = occurrence.runId
                                                openCloudTask(checkNotNull(occurrence.taskId), Screen.SCHEDULES, "schedules")
                                            }
                                        })
                                } else LaunchedEffect(Unit) { screen = Screen.HOME }
                                Screen.ACCOUNT_CLOSURE -> {
                                    LaunchedEffect(accountClosure.phase) {
                                        if (accountClosure.phase == ClosurePhase.SUCCESS && user?.ownerId == accountClosure.owner)
                                            clearSignedInState(logoutProvider = false)
                                    }
                                    PageScaffold(closureText("closure.entry", languageStore.language), onBack = ::back,
                                        centered = true, compactProfileHeader = true) { modifier ->
                                        AccountClosureScreen(accountClosure, languageStore.language, modifier,
                                            openDocument = ::openPolicy, onLogin = { screen = Screen.LOGIN_METHOD },
                                            onFailed = { if (screen == Screen.ACCOUNT_CLOSURE) screen = if (user == null) Screen.HOME else Screen.PROFILE })
                                    }
                                }
                                Screen.PROFILE -> ProfileScreen(availableVersion, promotions)
                                Screen.PROFILE_TRIAL -> Box(Modifier.fillMaxSize().trialBackground()) {
                                    PageScaffold(promotionText("新用户专享", "New user offer"), onBack = ::back,
                                        centered = true, compactProfileHeader = true, containerColor = Color.Transparent,
                                        navigationGlass = false, scrollBehindNavigation = false) { modifier ->
                                        val offer = promotions.trial ?: promotions.openedTrial?.copy(available = false)
                                        TrialActivityPage(modifier, offer, user, testModeEnabled) { owner ->
                                            subscriptionBenefitsChanged(owner, promotions)
                                        }
                                    }
                                }
                                Screen.PROFILE_PRICING -> ProfilePricingScreen()
                                Screen.PROFILE_BILLING -> ProfileBillingScreen()
                                Screen.PROFILE_USAGE -> ProfileUsageScreen(promotions)
                                Screen.PROFILE_USAGE_ACTIVITY -> ProfileUsageScreen(promotions, activityOnly = true)
                                Screen.PROFILE_PURCHASE -> PageScaffold(t("升级套餐"), onBack = ::back, centered = true, compactProfileHeader = true) { modifier ->
                                    androidx.compose.foundation.layout.Box(modifier) {
                                        LaunchedEffect(user?.userId) { user?.let(::reloadProfile) }
                                        var prices by remember(user?.ownerId, testModeEnabled, LoginGateway.sessionGeneration()) {
                                            mutableStateOf<Map<String, SubscriptionPrice>?>(null)
                                        }
                                        val checkout = rememberSubscriptionCheckout(user, testModeEnabled, onPrices = { prices = it }) { owner ->
                                            subscriptionBenefitsChanged(owner, promotions)
                                        }
                                        PurchaseContent(profileContent?.creditsBalance, profilePlanName(),
                                            currentPlanId = profileContent?.subscription?.planId, wechatCheckout = checkout,
                                            checkoutPrices = if (checkout == null) emptyMap() else prices) { title, url ->
                                            openPolicy(title, url)
                                        }
                                    }
                                }
                                Screen.PROFILE_LANGUAGE -> ProfileLanguageScreen()
                                Screen.PROFILE_STORAGE -> ProfileStorageScreen()
                                Screen.PROFILE_FONT_SIZE -> ProfileFontSizeScreen()
                                Screen.PROFILE_PRIVACY -> ProfilePrivacyScreen()
                                Screen.PROFILE_HELP -> ProfileHelpScreen()
                                Screen.PROFILE_FEEDBACK -> ProfileFeedbackScreen()
                                Screen.PROFILE_ABOUT -> ProfileAboutScreen()
                                Screen.LEGAL_DOCUMENT -> LegalDocumentScreen()
                                Screen.LOGIN_METHOD -> workspaceStage?.let { stage ->
                                    WorkspacePicker(stage, workspaceOffer?.teams.orEmpty(), languageStore.language,
                                        choose = { workspaceChoice?.invoke(it) }, retry = ::discoverWorkspaces,
                                        leave = { clearSignedInState(); screen = Screen.LOGIN_METHOD })
                                } ?: LogoutCleanupGate { LoginMethodScreen() }
                                Screen.LOGIN_PHONE -> LoginPhoneScreen()
                                Screen.LOGIN_CODE -> LoginCodeScreen()
                                Screen.DEVICES -> RemoteDevicesScreen(openDrawer)
                                Screen.SESSIONS -> if (historyCloud && workspace != null) CloudHistory() else RemoteSessionsScreen()
                                Screen.CLOUD_DETAIL -> androidx.compose.runtime.key(workspace, workspace?.taskId) {
                                    CloudDetail(openDrawer, drawerState.isOpen)
                                }
                                Screen.TASK_SEARCH -> {
                                    val owner = user?.userId
                                    val searchClient = remoteClient ?: remember(owner) { RemoteDevicesClient(this@MainActivity) }
                                    val hasDesktop = owner != null && (remoteSnapshot?.items.orEmpty().any { it.hasReadAccess } ||
                                        searchClient.hasLocalSearchScope(owner))
                                    if (owner != null) TaskSearchScreen(
                                        owner = owner, language = languageStore.language, state = taskSearchState,
                                        cloud = workspace?.takeIf { it.canSelectCloud || it.tasks.isNotEmpty() },
                                        client = searchClient, hasDesktop = hasDesktop,
                                        onOpenCloud = { if (user?.userId == owner) openCloudTask(it, Screen.TASK_SEARCH, "search") },
                                        onBack = ::back,
                                        onOpen = { session ->
                                            if (user?.userId == owner && screen == Screen.TASK_SEARCH) {
                                                openRemoteSession(session, Screen.TASK_SEARCH)
                                            }
                                        })
                                }
                                Screen.SESSION_DETAIL -> RemoteSessionDetailScreen(openDrawer, drawerState.isOpen)
                            }
                            }
                            if (screen == Screen.PROFILE_PURCHASE) {
                                PurchaseNavigationBarBackground(Modifier.align(Alignment.BottomCenter).fillMaxWidth())
                            }
                        }
                    }

                }
            }
        }
        }
        if (readForeground && !imeVisible && !requiresLogin && !busy &&
            drawerState.isClosedAndSettled && !drawerNavigationPending && !openHistoryDrawer &&
            screen in setOf(Screen.HOME, Screen.CLOUD_DETAIL, Screen.SESSION_DETAIL) &&
            (screen != Screen.HOME || availableVersion == null || updateDismissed) &&
            !remoteSessionDeleting && !showHomeDevicePicker && !showAttachmentMenu &&
            !showRemoteSessionMenu && !showRemoteDeleteConfirmation && !showRemoteArtifactsSheet &&
            !showDetailModelPicker && !showRemoteDetailAttachmentMenu && previewRemoteAttachment == null &&
            selectedRecommendation == null && !showHomeModelPicker && !showLogoutConfirmation && !showLeaveConfirmation &&
            remoteConversationAlert == null && homeAlertMessage == null && voiceErrorMessage == null &&
            mediaPermissionNotice == null && voicePhase == VoiceInputPhase.IDLE) {
            MobilePromotionSheet(promotions) { openPromotion(promotions, it) }
        }
        val deletions = remoteDeletionInbox
        val deletionReady = deletions != null && remoteClient?.connectionEpoch == deletions.epoch &&
            remoteClient?.isReady == true && readForeground && remoteSyncEnabled && networkAvailable && !requiresLogin
        LaunchedEffect(deletions, deletionReady) {
            if (deletionReady) deletions?.watch()
        }
        if (remoteSessionDeleting) {
            ModalLoadingDialog(t("任务正在删除"))
        } else if (deletionReady) {
            RemoteDeletionDialog(deletions, ::t) { op, withdraw ->
                lifecycleScope.launch {
                    try {
                        deletions.decide(op, withdraw)
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        if (remoteDeletionInbox === deletions) toast(RemoteCommandMessages.forError(e))
                    }
                }
            }
        }
        if (screen == Screen.LOGIN_PHONE || screen == Screen.LOGIN_CODE) upstreamSms?.let { challenge ->
            LoginSmsDialog(challenge, busy, upstreamSmsError,
                onCancel = { upstreamSms = null; upstreamSmsPhone = null }, onConfirm = ::verifyUpstreamSms)
        }
        if (showLogoutConfirmation) {
            LobsterConfirmationDialog(title = t("退出登录"),
                message = t("退出后需要重新登录才能同步任务和设备。"),
                cancelTitle = t("取消"), confirmTitle = t("退出登录"),
                confirmDestructive = true,
                onCancel = { showLogoutConfirmation = false },
                onConfirm = {
                    showLogoutConfirmation = false
                    signingOut = true
                })
        }
        if (signingOut) {
            AccountProgress(L10n.text("profile.logout.progress"))
            LaunchedEffect(Unit) {
                androidx.compose.runtime.withFrameNanos { }
                AppAnalytics.measure(RLogAction.AUTH, "operation" to "logout") {
                    clearSignedInState(manualLogout = true)
                }
                screen = Screen.HOME
                signingOut = false
            }
        }
        remoteDeviceConfirmation?.let { device ->
            RemoteDeviceConfirmationDialog(
                onDismissRequest = { remoteDeviceConfirmation = null },
                title = t(if (languageStore.language == AppLanguage.ENGLISH) "Remove This Computer from Your Account?" else "从账号移除此电脑？"),
                message = t("移除后，所有手机对该电脑的授权将失效，需在电脑端重新登记。本地任务不受影响。"),
                confirmLabel = t("从账号移除"),
                cancelLabel = t("取消"),
                onConfirm = {
                    remoteDeviceConfirmation = null
                    retireRemoteDevice(device)
                },
            )
        }
        remoteMobileConnectionConfirmation?.let { confirmation ->
            RemoteDeviceConfirmationDialog(
                onDismissRequest = { remoteMobileConnectionConfirmation = null },
                title = t("断开此 App 连接？"),
                message = t(
                    "将断开“${confirmation.connection.displayName}”（${confirmation.connection.shortLabel}）的实时连接，" +
                        "但不会退出账号、停止电脑任务或删除历史。"
                ),
                confirmLabel = t("断开连接"),
                cancelLabel = t("取消"),
                onConfirm = {
                    remoteMobileConnectionConfirmation = null
                    disconnectRemoteMobileConnection(confirmation.connection)
                },
            )
        }
        mediaPermissionNotice?.let { notice ->
            LobsterNoticeDialog(
                title = t(notice.title),
                message = t(notice.message),
                dismiss = { mediaPermissionNotice = null },
            )
        }
        voiceErrorMessage?.let { message ->
            LobsterAlertDialog(
                onDismissRequest = { voiceErrorMessage = null },
                title = { Text("语音输入不可用", style = LobsterTypography.NavigationTitle) },
                text = { Text(message, style = LobsterTypography.NavigationTitle) },
                confirmButton = { LobsterPrimaryButton(onClick = { voiceErrorMessage = null }) { Text("知道了", style = LobsterTypography.ButtonLabel) } },
            )
        }
        if (showLeaveConfirmation) {
            LobsterConfirmationDialog(
                title = if (languageStore.language == AppLanguage.ENGLISH) "Cancel This Login?" else "放弃本次登录？",
                cancelTitle = if (languageStore.language == AppLanguage.ENGLISH) "Keep Typing" else "继续输入",
                confirmTitle = t("返回"), onCancel = { showLeaveConfirmation = false },
                onConfirm = {
                    showLeaveConfirmation = false
                    timer?.cancel()
                    secondsRemaining = 0
                    code = ""
                    screen = Screen.LOGIN_PHONE
                })
        }
    }

    private var homeTaskGeneration by mutableIntStateOf(0)

    private fun startNewTaskFromDrawer() {
        homeTaskGeneration++
        if (workspace?.cloud == true && screen != Screen.SESSION_DETAIL || screen == Screen.CLOUD_DETAIL) {
            resetCloudInput(); workspace?.skills = emptySet(); workspace?.close(); screen = Screen.HOME; return
        }
        recordNavigation("new_task", analyticsNavigationEntry ?: "drawer")
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
        // A fresh task must not inherit an earlier draft or its attachments. The
        // generation also prevents an in-flight preparation from clearing this draft.
        remoteHomeSubmissionGeneration++
        remoteHomeSubmitting = false
        remoteHomeSubmissionStatus = null
        draft = ""
        selectedRecommendation = null
        clearHomeAttachments()
        showAttachmentMenu = false
        draftSaveJob?.cancel()
        user?.let { account -> runCatching {
            remoteCommandStore.saveDraft(account.userId, "__new__", "")
        } }
        persistCurrentRemoteDraft("new_task")
        remoteOptimisticCreate = null
        selectedSession = null
        screen = Screen.HOME
    }

    @Composable
    private fun DrawerContent(isActive: Boolean, checkInState: DailyCheckInState?,
        claimScope: kotlinx.coroutines.CoroutineScope, navigate: (Boolean, () -> Unit) -> Unit) {
        fun navigateFromDrawer(captureSearch: Boolean = false, action: () -> Unit) = navigate(captureSearch) {
            val previousEntry = analyticsNavigationEntry
            analyticsNavigationEntry = "drawer"
            try { action() } finally { analyticsNavigationEntry = previousEntry }
        }
        val readable = remoteSnapshot?.items.orEmpty().filter { it.hasReadAccess }
        val cloudHistory = workspace?.takeIf { it.canSelectCloud || it.tasks.isNotEmpty() }
        val historyRevision = explicitHistoryRevision
        var filter by remember(user?.userId, historyRevision) {
            mutableStateOf(explicitHistoryTarget?.let { DrawerSourceFilter(TaskSource.DESKTOP, it) } ?: DrawerSourceFilter())
        }
        var agentDeviceId by remember(user?.userId, historyRevision) { mutableStateOf(explicitHistoryTarget) }
        val drawerDevice = readable.firstOrNull { it.id == filter.deviceId }
            ?: readable.firstOrNull { it.id == agentDeviceId }
            ?: readable.firstOrNull { it.id == selectedRemoteDeviceId }
            ?: readable.firstOrNull { it.availableForHomeTask }
            ?: readable.firstOrNull { it.isOnline }
            ?: readable.firstOrNull()
        LaunchedEffect(readable.map { it.id }, cloudHistory, filter) {
            if (filter.deviceId != null && readable.none { it.id == filter.deviceId } ||
                filter.source == TaskSource.CLOUD && cloudHistory == null ||
                filter.source == TaskSource.DESKTOP && readable.isEmpty()) filter = DrawerSourceFilter()
        }
        val drawerClient = remoteClient
        val drawerConnectionEpoch = drawerClient?.connectionEpoch
        var browsingAgent by remember(user?.userId, filter, drawerDevice?.id, drawerClient, drawerConnectionEpoch) {
            mutableStateOf<String?>(null)
        }
        val account = user
        // A response/navigation callback can run before Compose disposes the old device's effects.
        fun drawerContextIsCurrent(): Boolean = historyRevision == explicitHistoryRevision &&
            user?.userId == account?.userId &&
            remoteSnapshot?.items?.any { it.id == drawerDevice?.id && it.hasReadAccess } == true && remoteClient === drawerClient &&
            drawerClient?.connectionEpoch == drawerConnectionEpoch
        fun selectAgentScope(id: String?) {
            if (!drawerContextIsCurrent() || drawerDevice == null || !drawerDevice.hasReadAccess) return
            if (selectedRemoteDeviceId != drawerDevice.id) selectRemoteDevice(drawerDevice.id)
            workspace?.select(false)
            selectedHomeAgentId = id ?: remoteHomeMetadata?.agents?.defaultAgentId ?: "main"
            saveHomeSelections(drawerDevice.id)
            screen = Screen.HOME
        }
        val colors = drawerPalette()
        val dark = isLobsterInDarkTheme()
        val fontScale = LocalDensity.current.fontScale
        LaunchedEffect(dark, fontScale) {
            Log.d("LobsterRenderer", "Drawer appearance updated dark=$dark font_scale=$fontScale")
        }
        DrawerContentLayout(
            hasAgentContent = user != null,
            menu = {
                Column(verticalArrangement = Arrangement.spacedBy(DrawerVisuals.menuSpacing)) {
                    DrawerBrandBar(t("搜索任务"), { navigateFromDrawer(captureSearch = true) {
                            if (screen != Screen.TASK_SEARCH) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
                            searchReturnScreen = screen
                            searchReturnCloudTask = workspace?.taskId?.takeIf { screen == Screen.CLOUD_DETAIL }
                            searchReturnCloudOrigin = cloudOrigin
                            searchReturnSession = selectedSession
                            searchReturnDetailOrigin = sessionDetailBackScreen
                            taskSearchState = TaskSearchState()
                            searchEntry++
                            requireLogin(Screen.TASK_SEARCH)
                        } })
                    DrawerMenuRow(
                        label = t("新建任务"),
                        icon = LobsterIconName.Compose,
                        onClick = { navigateFromDrawer {
                            startNewTaskFromDrawer()
                        } },
                    )
                    if (workspace?.let { it.caps.offersSchedules ||
                            it.caps == null && it.catalogProblem != CloudWorkspace.CatalogProblem.UNSUPPORTED } != false) {
                        DrawerMenuRow(label = scheduleTitle, icon = LobsterIconName.ActivitySchedule,
                            selected = screen == Screen.SCHEDULES,
                            onClick = { navigateFromDrawer {
                                if (screen != Screen.SCHEDULES) {
                                    scheduleAfterLogin = user == null
                                    workspace?.openScheduleList()
                                    requireLogin(Screen.SCHEDULES)
                                }
                            } })
                    }
                    DrawerMenuRow(
                        label = t("连接电脑"),
                        online = remoteSnapshot?.items?.any { it.isOnline },
                        status = remoteSnapshot?.items.orEmpty().let { devices ->
                            val count = devices.count { it.isOnline }
                            when {
                                devices.isEmpty() -> t("未连接")
                                devices.size == 1 -> t(devices.first().let {
                                    when {
                                        !it.remoteEnabled || it.blockReason == "REMOTE_DISABLED" -> "远控已关闭"
                                        it.connectionStatus == "offline" -> "离线"
                                        !it.isOnline -> "连接状态未知"
                                        it.isSyncOnly -> "仅同步"
                                        else -> "在线"
                                    }
                                })
                                count == 0 && devices.all { it.connectionStatus == "offline" } -> t("全部离线")
                                count == 0 -> t("连接状态未知")
                                else -> t("%@ 台在线").replace("%@", count.toString())
                            }
                        },
                        selected = AppDrawerNavigation.selectedMenu(screen.name, sessionDetailBackScreen in setOf(Screen.SESSIONS, Screen.TASK_SEARCH)) == "DEVICES",
                        icon = LobsterIconName.Computer,
                        onClick = { navigateFromDrawer {
                            if (screen != Screen.DEVICES) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
                            openHomeDevices("drawer_menu")
                        } },
                    )
                }
                HorizontalDivider(
                    Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                    thickness = 0.5.dp,
                    color = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder,
                )
            },
            account = {
                DailyCheckInAccountRow(
                    name = profileContent?.takeIf { user != null && profileOwnerId == user?.userId }?.displayName
                        ?: user?.maskedDisplayName ?: t("登录"),
                    subtitle = if (user == null) t("登录后同步任务") else drawerPlanName(),
                    avatarUrl = profileContent?.takeIf { profileOwnerId == account?.userId }?.avatarUrl ?: account?.avatarUrl,
                    state = checkInState, signedIn = account != null, isActive = isActive, language = languageStore.language,
                    ownsState = false, claimScope = claimScope,
                    onLogin = { navigateFromDrawer {
                        checkInLoginEnvironment = AppConfiguration.capture()
                        profileLoginReturn = null
                        screen = Screen.LOGIN_METHOD
                    } },
                    onBalanceChanged = { if (user?.ownerId == account?.ownerId) account?.let(::reloadProfile) },
                    onAccount = { navigateFromDrawer {
                        profileReturnScreen = screen
                        usageReturnScreen = screen
                        val team = user?.enterpriseId != null
                        if (user != null) recordNavigation(if (team) "profile" else "usage", "drawer_account")
                        screen = when {
                            user == null -> Screen.LOGIN_METHOD
                            team -> Screen.PROFILE
                            else -> Screen.PROFILE_USAGE
                        }
                    } },
                    onSettings = { navigateFromDrawer {
                        profileReturnScreen = screen
                        if (user != null) recordNavigation("profile", "drawer")
                        screen = if (user == null) Screen.LOGIN_METHOD else Screen.PROFILE
                    } },
                )
            },
        ) {
            if (account != null) {
                val pendingRows = buildList {
                        val optimistic = remoteOptimisticCreate
                        val current = selectedSession
                        if (optimistic != null && current != null && current.id == optimistic.sessionId) add(current)
                        val activityMap = drawerClient?.backgroundActivity?.drawerActivity?.value.orEmpty()
                        val activeIds = drawerClient?.backgroundActivity?.pendingCommands()?.mapNotNull { it.sessionId }?.toSet().orEmpty()
                        val trackedIds = remoteLocallyCreatedSessionIds + activeIds
                        for (sid in trackedIds) {
                            val freshest = current?.takeIf { it.id == sid }
                                ?: activityMap[sid]?.session
                                ?: remoteSessions.firstOrNull { it.id == sid }
                            if (freshest != null) add(freshest)
                        }
                    }.distinctBy { it.id }.sortedByDescending { it.updatedAt }
                var showsAgentDock by remember(drawerDevice?.id, filter.source) { mutableStateOf(false) }
                val filterHeader: @Composable ((() -> Unit)?) -> Unit = { directory ->
                    SideEffect { showsAgentDock = directory != null }
                    val agentName = browsingAgent?.let { id ->
                        remoteHistoryAgentFilters.names(drawerDevice?.id)[id] ?: remoteHomeMetadata?.agents?.items
                            ?.firstOrNull { it.id == id && drawerDevice?.id == selectedRemoteDeviceId }?.name ?: id
                    }
                    DrawerFilterHeader(filter, readable, cloudHistory != null, agentName, directory) { next ->
                        browsingAgent = null
                        // Keep the chosen computer's Agents when returning to the combined timeline.
                        next.deviceId?.let { agentDeviceId = it }
                        filter = next
                    }
                }
                if (filter.source == TaskSource.CLOUD || drawerDevice == null || drawerClient?.hasDrawerOwner(account.userId) != true) filterHeader(null)
                else RemoteDrawerAgentGroups(
                    ownerId = account.userId,
                    device = drawerDevice,
                    client = drawerClient,
                    catalog = remoteHomeMetadata?.agents.takeIf { drawerDevice?.id == selectedRemoteDeviceId },
                    historyNames = remoteHistoryAgentFilters.names(drawerDevice?.id),
                    recent = remoteRecentSessions,
                    deletedSessionIds = hiddenRemoteSessions,
                    pendingSessions = pendingRows,
                    refreshRevision = remoteDrawerFullRevision,
                    sessionChanges = remoteDrawerChanges[drawerDevice?.id].orEmpty(),
                    networkAvailable = networkAvailable,
                    active = isActive,
                    selectedSessionId = if (screen == Screen.SESSION_DETAIL) selectedSession?.id else null,
                    unreadIds = completedUnreadSessionIDs,
                    failedUnreadIds = failedUnreadSessionIDs,
                    onNewTask = { agent -> navigateFromDrawer {
                        if (drawerContextIsCurrent() && agent.canCreate) {
                            startNewTaskFromDrawer()
                            selectAgentScope(agent.id)
                        }
                    } },
                    selectedAgent = browsingAgent,
                    showUnfilteredTimeline = false,
                    filterHeader = filterHeader,
                    cloudAttention = filter.source == TaskSource.ALL && cloudHistory?.tasks.orEmpty().any { it.cloudSummary().needsDrawerAttention },
                    onScope = { browsingAgent = it },
                    onAllHome = { navigateFromDrawer {
                        browsingAgent = null
                        if (workspace?.cloud != true) {
                            selectedHomeAgentId = remoteHomeMetadata?.agents?.defaultAgentId ?: "main"
                            selectedHomeDevice?.let { saveHomeSelections(it.id) }
                        }
                        screen = Screen.HOME
                    } },
                    onSettings = { agent -> navigateFromDrawer {
                        if (drawerContextIsCurrent() && drawerDevice != null) openAgentSettings(drawerDevice.id, agent.id, agent.name, agent.icon, remoteHomeMetadata.takeIf { drawerDevice.id == selectedRemoteDeviceId })
                    } },
                    text = ::t,
                    onCatalog = { updated ->
                        if (drawerContextIsCurrent()) drawerDevice?.id?.let { deviceId ->
                            reconcileRemovedAgents(
                                deviceId = deviceId,
                                previous = remoteHomeMetadata?.agents.takeIf { selectedRemoteDeviceId == deviceId },
                                updated = updated,
                            )
                        }
                        if (drawerContextIsCurrent() && selectedRemoteDeviceId == drawerDevice?.id) {
                            remoteHomeMetadata = remoteHomeMetadata?.copy(agents = updated)
                                ?: RemoteHomeMetadata(updated, null, emptyList())
                        }
                    },
                    onCreate = { agent -> navigateFromDrawer {
                        // Recheck current authoritative metadata when the drawer transition ends.
                        if (isActive && drawerContextIsCurrent() && drawerDevice?.hasReadAccess == true && agent.id.isNotBlank()) {
                            analyticsNavigationEntry = "drawer_agent"
                            if (selectedHomeAgentId != agent.id) {
                                remoteHomeMetadata?.agents?.items?.firstOrNull { it.id == agent.id }?.let { item ->
                                    AppAnalytics.record(RLogAction.AGENT, "entry" to "drawer_agent", "agent_kind" to RLogContract.agentKind(item.kind))
                                }
                            }
                            selectAgentScope(agent.id)
                        }
                    } },
                    onOpen = { session -> navigateFromDrawer {
                        if (screen != Screen.SESSION_DETAIL || selectedSession?.id != session.id) {
                            LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
                        }
                        if (session.id.startsWith("pending:") && selectedSession?.id == session.id) {
                            screen = Screen.SESSION_DETAIL
                        } else {
                            openRemoteSession(session, Screen.HOME)
                        }
                    } },
                )
                UnifiedDrawerTasks(
                    showsAgentDock = showsAgentDock, owner = account.userId, filter = filter, readable = readable, client = drawerClient, cloud = cloudHistory,
                    localRows = remoteRecentSessions + pendingRows, active = isActive, visible = browsingAgent == null, online = networkAvailable,
                    revision = remoteDrawerFullRevision to remoteDrawerChanges, deleted = hiddenRemoteSessions,
                    unread = completedUnreadSessionIDs, failedUnread = failedUnreadSessionIDs,
                    selectedRemote = selectedSession?.id.takeIf { screen == Screen.SESSION_DETAIL },
                    selectedCloud = workspace?.taskId.takeIf { screen == Screen.CLOUD_DETAIL }, busy = cloudSubmitting,
                    openRemote = { session -> navigateFromDrawer {
                        if (session.id.startsWith("pending:") && selectedSession?.id == session.id) screen = Screen.SESSION_DETAIL
                        else openRemoteSession(session, Screen.HOME)
                    } },
                    openCloud = { id -> navigateFromDrawer { openCloudTask(id, Screen.HOME, "drawer") } },
                    deleteCloud = { row -> cloudHistory?.let { deleteCloudListTask(it, row) } },
                )
            } else {
                DrawerLoggedOutGuide(
                    title = t("登录同步电脑任务"),
                    subtitle = t("同步任务进度，随时远程下发任务"),
                    actionLabel = t("立即登录"),
                    onLogin = {
                        navigateFromDrawer {
                            profileReturnScreen = screen
                            screen = Screen.LOGIN_METHOD
                        }
                    },
                )
            }
        }
    }

    private val selectedHomeDevice: RemoteDesktop?
        get() = remoteSnapshot?.items?.firstOrNull { it.id == selectedRemoteDeviceId }

    private val desktopAvailability get() = DesktopTaskAvailability.resolve(selectedHomeDevice, networkAvailable,
        (remoteLoading || remoteHomeLoading) && remoteSnapshot == null, remoteError != null || remoteHomeError != null,
        remoteClient?.controlCapabilities?.canSendText == true)

    private val awaitingCloudInitialTarget get() = workspace?.let { it.discovering && !it.canSelectCloud } == true

    private var openHistoryDrawer by mutableStateOf(false)
    private var statusHighlightToken by mutableIntStateOf(0)
    private var retryDesktopId by mutableStateOf<String?>(null)

    private fun retryDesktopStatus(device: RemoteDesktop?) {
        if (!networkAvailable) { toast(t("网络不可用，请检查网络连接。")); return }
        if (retryDesktopId != null || user == null) return
        retryDesktopId = device?.id ?: ""
        if (!remoteLoading) refreshRemoteDevices()
    }

    private val keepHomeTarget: Boolean
        get() = (selectedRemoteDeviceId != null && selectedRemoteDeviceId == explicitHistoryTarget) ||
            draft.isNotBlank() || attachments.isNotEmpty() || remoteHomeSubmitting

    private val homeExecutionDevice: RemoteDesktop?
        get() = RemoteDeviceSelection.homeExecutionDevice(selectedRemoteDeviceId, remoteSnapshot?.items.orEmpty())

    private fun homeOptions(device: RemoteDesktop?): HomeDeviceOptions? = when {
        device == null -> null
        device.id == selectedRemoteDeviceId -> preferredHomeOptions
        else -> fallbackHomeOptions?.takeIf { it.deviceId == device.id }
    }

    private fun homeActiveAgent(device: RemoteDesktop?): Pair<HomeActiveAgent, List<DrawerAgent>> {
        val options = homeOptions(device)
        val catalog = options?.metadata?.value?.agents
        val supportsMultiAgent = DrawerAgentPolicy.supportsMultiAgent(catalog, device, remoteClient?.controlCapabilities)
        val sessions = remoteSessions + remoteRecentSessions
        val drawerAgents = device?.let {
            DrawerAgentPolicy.directory(
                it.id,
                catalog,
                remoteHistoryAgentFilters.names(it.id),
                sessions,
                it.isOnline,
                supportsMultiAgent,
            )
        }.orEmpty()
        val active = HomeAgentPolicy.resolveActiveAgent(
            deviceId = device?.id,
            selectedAgentId = options?.agentId?.value,
            catalog = catalog,
            drawerAgents = drawerAgents,
            sessions = sessions,
            supportsMultiAgent = supportsMultiAgent,
        )
        return active to drawerAgents
    }

    private fun refreshExecutionMetadata(device: RemoteDesktop) {
        if (device.id == selectedRemoteDeviceId) refreshSelectedHomeMetadata()
        else refreshRemoteCatalogMetadata(RemoteCatalogRefreshPlan(agents = setOf(device.id), models = setOf(device.id)), false)
    }

    private fun openHomeDevices(source: String) {
        Log.i("LobsterRenderer", "Home device navigation requested; source=$source has_device=${selectedHomeDevice != null}")
        requireLogin(Screen.DEVICES)
        Log.i("LobsterRenderer", "Home device navigation resolved; source=$source destination=${screen.name.lowercase()}")
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun HomeScreen(openDrawer: () -> Unit, isActive: Boolean, checkInState: DailyCheckInState?,
        claimScope: kotlinx.coroutines.CoroutineScope, promotions: MobilePromotions, pendingUpdate: String?, dismissUpdate: () -> Unit) {
        var editing by remember { mutableStateOf(false) }
        val homeDensity = LocalDensity.current
        val homeImeInsets = WindowInsets.ime
        val keyboardVisible by remember(homeImeInsets, homeDensity) { derivedStateOf { homeImeInsets.getBottom(homeDensity) > 0 } }
        val device = selectedHomeDevice
        val availability = desktopAvailability.takeIf { user != null && !inCloud }
        var highlighted by remember { mutableStateOf(false) }
        LaunchedEffect(statusHighlightToken) {
            if (statusHighlightToken > 0) { highlighted = true; delay(550); highlighted = false }
        }
        val (desktopAgent, agentGroups) = homeActiveAgent(device)
        val requestAgentPicker = remember(user?.ownerId, device?.id) { mutableStateOf(false) }
        val customAgent = desktopAgent.takeIf { !inCloud && !it.isMain }
        val showsRecommendations = !keyboardVisible && !scheduleTagged && customAgent == null
        NavigationGlassScaffold(
            constrainReadingWidth = true,
            containerColor = if (isLobsterInDarkTheme()) LobsterColors.DarkCanvas else LobsterColors.Canvas,
            topBar = {
                val activity = remoteClient?.backgroundActivity?.drawerActivity?.collectAsState()?.value.orEmpty()
                val readableIds = remoteSnapshot?.items.orEmpty().filter { it.hasReadAccess }.map { it.id }.toSet()
                val known = (activity.values.map { it.session } + remoteRecentSessions + remoteSessions)
                    .filter { it.deviceId in readableIds }.distinctBy { it.id }
                val pending = remoteClient?.backgroundActivity?.pendingExecutionUpdatedAt?.collectAsState()?.value.orEmpty()
                val clock by drawerTimelineClock(isActive, known, activity, pending)
                val now = clock.toEpochMilli()
                val terminal = known.filter { session ->
                    !session.needsDrawerAttention && !RemoteDrawerActivity.isPendingLoading(pending[session.id], now) &&
                        !(activity[session.id] ?: RemoteDrawerActivity.initial(session)).isLoading(now)
                }
                val dark = isLobsterInDarkTheme()
                val attention = if (dark) Color(0xFFFBBF24) else Color(0xFFF59E0B)
                val badge = when {
                    user == null -> null
                    terminal.any { it.id in failedUnreadSessionIDs } -> if (dark) Color(0xFFF87171) else Color(0xFFDC2626)
                    known.any { it.needsDrawerAttention } || workspace?.tasks.orEmpty().any { it.cloudSummary().needsDrawerAttention } -> attention
                    terminal.any { it.id in completedUnreadSessionIDs } -> if (dark) LobsterColors.DarkCompletedUnread else LobsterColors.CompletedUnread
                    else -> null
                }
                Column {
                Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(48.dp).homeClickable(onClick = openDrawer), contentAlignment = Alignment.Center) {
                        DrawerMenuIcon(t("打开菜单"), badge = badge)
                    }
                }
                    if (showsRecommendations) MobileTopBanner(promotions) { openPromotion(promotions, it) }
                    if (!awaitingCloudInitialTarget && availability?.placeholder != null) {
                        val cloud = workspace?.canSelectCloud == true
                        val other = remoteSnapshot?.items.orEmpty().any { it.id != device?.id && it.availableForHomeTask }
                        HomeDesktopStatusBanner(availability, cloud, other, highlighted, retryDesktopId != null,
                            switch = {
                                LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                showHomeDevicePicker = true
                                refreshHomeDevicePicker()
                            },
                            connect = {
                                LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                openHomeDevices("home")
                            },
                            retry = { retryDesktopStatus(device) })
                    }
                }
            },
            bottomBar = { Composer(requestAgentPicker, onEditingChanged = { editing = it }) },
        ) { padding ->
            HomeWorkspaceLayout(modifier = Modifier.padding(bottom = padding.calculateBottomPadding()),
                navigationInset = padding.calculateTopPadding(), showsRecommendations = showsRecommendations,
                headline = t("我能为你做什么？"), isActive = isActive,
                customAgent = customAgent,
                restrictionMessage = agentGroups.firstOrNull { it.id == desktopAgent.id }?.restriction?.message,
                refreshingAgent = remoteDeviceMetadataLoading,
                refreshAgent = device?.let { { refreshExecutionMetadata(it) } },
                switchAgent = if (availability == DesktopTaskAvailability.READY && HomeAgentPolicy.supportsAgentSelection(device,
                    remoteClient?.controlCapabilities?.capabilities.orEmpty())) ({ requestAgentPicker.value = true }) else null) {
                HomeCapabilityGrid { capability ->
                    LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                    AppAnalytics.record(RLogAction.RECOMMENDATION, "operation" to "open_category", "recommendation_id" to capability.id)
                    selectedRecommendation = capability
                }
                val owner = user
                HomeDailyCheckInBanner(checkInState, isActive, languageStore.language, claimScope,
                    modifier = Modifier.padding(top = 12.dp), ownerId = owner?.ownerId,
                    onLogin = {
                        profileLoginReturn = null
                        screen = Screen.LOGIN_METHOD
                    },
                    onBalanceChanged = { if (owner != null && user?.ownerId == owner.ownerId) reloadProfile(owner) })
            }
        }
        if (pendingUpdate != null && readForeground && LocalPageTransitionReady.current &&
            !editing && !keyboardVisible && homeVoiceEditFocusRequest == 0 && voicePhase == VoiceInputPhase.IDLE &&
            selectedRecommendation == null && !showAttachmentMenu && !showHomeDevicePicker && !showHomeModelPicker &&
            homeAlertMessage == null && mediaPermissionNotice == null && voiceErrorMessage == null &&
            !showLogoutConfirmation && !remoteSessionDeleting && !busy && !requiresLogin) {
            AppUpdatePrompt(pendingUpdate, languageStore.language, readWindowFocused, dismissUpdate, ::openUpdatePage)
        }
        selectedRecommendation?.let { category ->
            HomeCaseSheet(category, changeCategory = { selectedRecommendation = it }, choose = { item ->
                AppAnalytics.record(RLogAction.RECOMMENDATION, "recommendation_id" to category.id,
                    "example_id" to "${category.id}.${category.cases.indexOf(item) + 1}")
                LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                if (user != null && availability != null && availability != DesktopTaskAvailability.READY) {
                    selectedRecommendation = null
                    statusHighlightToken++
                    toast(t(if (workspace?.canSelectCloud == true) "当前电脑暂不可发任务，可先切换至云端运行" else "当前电脑暂不可发任务，请等待上线后重试"))
                    return@HomeCaseSheet
                }
                cancelVoiceInput(exitVoiceMode = true)
                composerDraft = t(item.prompt)
                selectedRecommendation = null
                homeVoiceEditFocusRequest++
            }, close = { selectedRecommendation = null })
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun Composer(requestAgentPicker: androidx.compose.runtime.MutableState<Boolean>? = null,
        onEditingChanged: ((Boolean) -> Unit)? = null) {
        val focusManager = LocalFocusManager.current
        val keyboardController = LocalSoftwareKeyboardController.current
        val cloudDetail = screen == Screen.CLOUD_DETAIL
        val ws = workspace.takeIf { inCloud }
        val fileLimit = ws?.fileLimit(cloudDetail) ?: Int.MAX_VALUE
        val tagged = scheduleTagged
        val offerSchedule = !cloudDetail && !tagged && ws?.caps.offersSchedules
        val canAddFiles = !tagged && composerFiles.size < fileLimit
        val canOpenMenu = canAddFiles || offerSchedule
        var confirmTextOnly by remember(ws, ws?.scheduleNavigation) { mutableStateOf(false) }
        val chosenModel = if (cloudDetail) ws?.selectedFollowModel ?: ws?.takeUnless { it.followModelNeedsReview }?.run?.optJSONObject("selection")?.optJSONObject("model") else ws?.model
        val selectedDevice = homeExecutionDevice
        var initialPermission by remember(user?.userId, selectedDevice?.id, inCloud, screen, homeTaskGeneration) { mutableStateOf<String?>(null) }
        val desktopDefault = selectedDevice?.let { desktopPermissionDefault(it.capabilities) }
        val canChoosePermission = desktopDefault != null && !inCloud && !cloudDetail && selectedDevice != null &&
            selectedDevice.availableForHomeTask && supportsInitialPermission(selectedDevice)
        val options = homeOptions(selectedDevice)
        val metadata = options?.metadata?.value
        val agentId = options?.agentId?.value
        val modelKey = options?.modelKey?.value ?: "__inherit_agent__"
        val agents = metadata?.agents
        val selectedAgent = agents?.takeIf { it.syncStatus == "ready" }?.let { readyCatalog ->
            readyCatalog.items.firstOrNull {
                it.id == (agentId ?: readyCatalog.defaultAgentId)
            }
        }
        val availableModels = metadata?.models.orEmpty().filter { it.available }
        val selectedModel = availableModels.firstOrNull { it.key == modelKey }
        val iconModel = if (modelKey == "__inherit_agent__") availableModels.firstOrNull {
            it.ref == selectedAgent?.defaultModelRef && it.version == selectedAgent.defaultModelVersion
        } else selectedModel
        val modelTitle = when {
            selectedDevice != null && !selectedDevice.isSyncOnly && networkAvailable &&
                (remoteHomeLoading || remoteDeviceMetadataLoading) && (metadata?.input == null ||
                modelKey == "__inherit_agent__" && agents?.syncStatus != "ready") -> "正在加载模型"
            metadata?.input == null -> "模型信息暂不可用"
            modelKey == "__inherit_agent__" -> {
                val defaultModel = availableModels.firstOrNull {
                    it.ref == selectedAgent?.defaultModelRef && it.version == selectedAgent.defaultModelVersion
                }
                defaultModel?.displayName ?: "请选择模型"
            }
            selectedModel != null -> selectedModel.displayName
            else -> "选择模型"
        }
        val inputDestination = composerDestination()
        fun sameInput() = composerDestination() == inputDestination
        fun remainingFileSlots() = ((ws?.fileLimit(cloudDetail) ?: Int.MAX_VALUE) - composerFiles.size).coerceAtLeast(0)
        var requestedAlbumDestination by rememberSaveable { mutableStateOf<String?>(null) }
        val importAlbum = rememberAlbumImporter(inputDestination, cloudInput = ws != null,
            isCurrent = ::sameInput, remainingFileSlots = ::remainingFileSlots,
            imageCount = { composerFiles.count { it.isImage } }, add = { acceptPickedFiles(it, inputDestination) },
            report = { showHomeAlert(t("无法添加部分附件"), it) })
        val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris ->
            val destination = requestedAlbumDestination
            requestedAlbumDestination = null
            if (destination == inputDestination) importAlbum(uris)
        }
        val (importingDocument, importDocument) = rememberDesktopDocumentImport(
            inputDestination, "new_task", ::sameInput, maxFileBytes = metadata?.input?.maxFileBytes,
            add = { attachments.add(it) },
            report = { showHomeAlert(t("无法添加附件"), it) },
        )
        var fileDestination by rememberSaveable { mutableStateOf<String?>(null) }
        val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val expected = fileDestination; fileDestination = null
            if (uri != null && expected == inputDestination && sameInput()) {
                if (remainingFileSlots() == 0) {
                    toast(t("附件数量已达上限，超出的附件未添加。"))
                    return@rememberLauncherForActivityResult
                }
                if (!inCloud) {
                    importDocument(uri)
                    return@rememberLauncherForActivityResult
                }
                runCatching {
                    contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                lifecycleScope.launch {
                    val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "add", "page" to "new_task", "resource_source" to "file")
                    val accepted = acceptPickedFiles(listOf(withContext(Dispatchers.IO) { fileAttachment(uri) }), inputDestination)
                    analytics.record("end", if (accepted > 0) "success" else "failed", "attachment_count" to accepted)
                }
            }
        }
        val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
            val uri = pendingCameraUri
            val matchesInput = pendingCameraDestination == composerDestination()
            pendingCameraUri = null
            pendingCameraDestination = null
            if (!matchesInput) {
                uri?.let(::deleteTemporaryAttachment)
                return@rememberLauncherForActivityResult
            }
            val analytics = if (saved && uri != null) AppAnalytics.begin(RLogAction.FILE, "operation" to "add", "page" to "new_task", "resource_source" to "camera") else null
            if (!saved || uri == null) {
                uri?.let(::deleteTemporaryAttachment)
                if (saved) toast("未获取到相机照片")
            } else if (remainingFileSlots() == 0 || composerFiles.count { it.isImage } >= 10) {
                analytics?.record("end", "failed", "attachment_count" to 0, "reason_code" to "invalid")
                deleteTemporaryAttachment(uri)
                toast(t(if (remainingFileSlots() == 0) "附件数量已达上限，超出的附件未添加。" else "最多可添加 10 张图片"))
            } else {
                val item = HomeAttachment(UUID.randomUUID().toString(), "相机照片", true, uri, loadImagePreview(uri), temporary = true)
                lifecycleScope.launch {
                    val accepted = acceptPickedFiles(listOf(item), inputDestination)
                    if (accepted == 0) deleteTemporaryAttachment(uri)
                    analytics?.record("end", if (accepted > 0) "success" else "failed", "attachment_count" to accepted)
                }
            }
        }
        fun launchCameraAuthorized() {
            if (composerFiles.count { it.isImage } >= 10) {
                toast("最多可添加 10 张图片")
                return
            }
            val uri = runCatching(::createCameraOutputUri).getOrElse {
                toast("无法准备相机照片，请稍后重试")
                return
            }
            pendingCameraUri = uri
            pendingCameraDestination = inputDestination
            runCatching { camera.launch(uri) }.onFailure {
                pendingCameraUri = null
                pendingCameraDestination = null
                deleteTemporaryAttachment(uri)
                toast("当前设备没有可用的相机")
            }
        }
        var cameraPermissionDestination by rememberSaveable { mutableStateOf<String?>(null) }
        val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val destination = cameraPermissionDestination
            cameraPermissionDestination = null
            if (destination != composerDestination() || user == null) return@rememberLauncherForActivityResult
            if (granted) {
                launchCameraAuthorized()
            } else {
                mediaPermissionNotice = MediaPermissionNotice.CAMERA
            }
        }
        fun launchCamera() {
            if (composerFiles.count { it.isImage } >= 10) {
                toast("最多可添加 10 张图片")
                return
            }
            if (ContextCompat.checkSelfPermission(this@MainActivity,
                    Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                launchCameraAuthorized()
            } else {
                cameraPermissionDestination = inputDestination
                cameraPermission.launch(Manifest.permission.CAMERA)
            }
        }
        val homeModelLabel = when {
            ws == null -> t(modelTitle)
            cloudDetail && ws.followModelNeedsReview -> t("选择模型")
            chosenModel != null -> chosenModel.field("displayName") ?: chosenModel.field("modelRef") ?: t("选择模型")
            ws.catalog == null && ws.discovering -> t("正在加载模型")
            ws.creationOptions?.cloudRows("models").isNullOrEmpty() -> t("模型暂不可用")
            else -> t("选择模型")
        }
        val pickerContext = selectedDevice?.id?.let { device -> user?.userId?.let { it to device } }
        var agentPicker by remember(inputDestination, pickerContext) {
            mutableStateOf(pickerContext != null && pickerContext == returnToHomeAgentPickerFor)
        }
        LaunchedEffect(inputDestination, pickerContext) { returnToHomeAgentPickerFor = null }
        val (desktopAgent, drawerAgents) = homeActiveAgent(selectedDevice)
        val customAgent = desktopAgent.takeIf { ws == null && !it.isMain }
        val serverCapabilities = remoteClient?.controlCapabilities?.capabilities.orEmpty()
        val canChooseAgent = HomeAgentPolicy.showsComposerAgentSelector(
            isCloud = ws != null,
            device = selectedDevice,
            serverCapabilities = serverCapabilities,
            desktopAgent = desktopAgent.takeIf { ws == null },
            catalog = agents,
            drawerAgentCount = drawerAgents.size,
        )
        LaunchedEffect(requestAgentPicker?.value) {
            if (requestAgentPicker?.value == true) {
                agentPicker = canChooseAgent
                requestAgentPicker.value = false
            }
        }
        val agentRestriction = drawerAgents.firstOrNull { it.id == desktopAgent.id }?.restriction
        val customUnavailable = ws == null && (agentRestriction != null || customAgent != null && !customAgent.canCreate)
        val homeLocked = if (ws == null && user != null && !awaitingCloudInitialTarget) desktopAvailability.placeholder else null
        val targetReady = ws != null || user == null || desktopAvailability == DesktopTaskAvailability.READY &&
            !(remoteDeviceMetadataLoading && metadata == null)
        val requestVoice = rememberVoiceEntry(
            target = VoiceTarget.HOME, destination = inputDestination, draft = composerDraft,
            available = targetReady && !composerSubmitting && !customUnavailable, onDenied = { mediaPermissionNotice = MediaPermissionNotice.MICROPHONE },
        )
        if (agentPicker && canChooseAgent && selectedDevice != null && options != null) {
            HomeAgentChooser(agents?.items.orEmpty(), desktopAgent.id, agents?.defaultAgentId,
                close = { agentPicker = false }, configure = { item ->
                    returnToHomeAgentPickerFor = pickerContext
                    agentPicker = false
                    openAgentSettings(selectedDevice.id, item.id, item.name, item.icon, metadata)
                }, select = { item ->
                    if (agentId != item.id) {
                        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                        AppAnalytics.record(RLogAction.AGENT, "entry" to "agent_picker", "agent_kind" to RLogContract.agentKind(item.kind))
                    }
                    options.agentId.value = item.id
                    saveHomeSelections(selectedDevice.id, options)
                    agentPicker = false
                })
        }
        val openModel: () -> Unit = {
            focusManager.clearFocus()
            keyboardController?.hide()
            when {
                ws != null -> {
                    recordNavigation("model_picker", if (cloudDetail) "cloud_followup" else "cloud_new")
                    showHomeModelPicker = true
                }
                selectedDevice == null && selectedHomeDevice?.isSyncOnly == true -> showHomeAlert("模型信息暂不可用", t("若要发送任务，请在电脑端开启“允许手机连接此电脑”。"))
                selectedDevice == null -> showHomeAlert("尚未连接电脑", "请先连接并选择一台电脑。")
                metadata?.input?.let { it.schemaVersions.contains(2) && it.modelSelection } == true -> {
                    recordNavigation("model_picker", "new_task")
                    showHomeModelPicker = true
                }
                else -> {
                    refreshExecutionMetadata(selectedDevice)
                    showHomeAlert("模型信息暂不可用", inputMetadataStatus(selectedDevice))
                }
            }
        }
        val openTarget: () -> Unit = {
            if (!composerSubmitting) {
                focusManager.clearFocus()
                keyboardController?.hide()
                if (user == null) screen = Screen.LOGIN_METHOD
                else {
                    resetRemotePresenceDisplay()
                    recordNavigation("device_switcher", "home")
                    showHomeDevicePicker = true
                    refreshHomeDevicePicker()
                }
            }
        }
        val composerCanvas = when {
            cloudDetail -> conversationPageSurface()
            isLobsterInDarkTheme() -> LobsterColors.DarkCanvas
            else -> LobsterColors.Canvas
        }
        Surface(color = composerCanvas) {
            Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                .padding(start = 16.dp, end = 16.dp, top = 4.dp)) {
                val canChooseFollowModel = ws != null && ws.canContinue && !ws.writing && !cloudSubmitting &&
                    (ws.followModelNeedsReview || ws.options.cloudPickerRows().isNotEmpty())
                ws?.rejection?.takeIf { it.taskId == (if (cloudDetail) ws.taskId else null) }?.let { rejected ->
                    rejected.error.failure?.let { CloudFailureNotice(it, listOf(rejected.taskId, rejected.error.diagnosticId)) }
                }
                if (cloudDetail && ws?.followModelNeedsReview == true) {
                    Text(t("模型列表已更新，草稿已保留，请重新选择模型后发送。"), style = LobsterTypography.Caption, color = catalogSecondaryText())
                }
                // A 48dp Android hit row plus 4dp above/below matches the iOS
                // 44pt visual row with 6pt above/below (56 total).
                Spacer(Modifier.height(if (cloudDetail) 8.dp else 4.dp))
                if (tagged) ScheduleSuggestions(composerDraft.isEmpty()) {
                    if (scheduleTagged && composerDraft.isEmpty() && !composerSubmitting) composerDraft = it
                }
                TaskComposerField(
                        compactHomeLayout = !cloudDetail,
                        permissionControl = if (!canChoosePermission) null else {{
                            androidx.compose.runtime.key(selectedDevice?.id, homeTaskGeneration) {
                                SessionPermissionControl(initialPermission ?: desktopDefault, remoteHomeSubmitting, ::t) {
                                    initialPermission = it
                                }
                            }
                        }},
                        onEditingChanged = onEditingChanged,
                        attachmentEnabled = !tagged && !importingDocument && (fileLimit > 0 || offerSchedule),
                        inputLocked = homeLocked != null && composerDraft.isEmpty() && composerFiles.isEmpty(),
                        onLockedTap = { LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged); statusHighlightToken++ },
                        stopControl = if (cloudDetail && ws?.active == true) TaskComposerStopControl(!ws.writing && ws.run?.field("status") != "cancelling", ws.run?.field("status") == "cancelling") { cloudCommand("cancel") } else null,
                        text = composerDraft,
                        onTextChange = {
                            composerInputMode.selectVoiceMode(false)
                            trackDictatedEdit(composerDraft, it)
                            composerDraft = it
                            if (ws == null) user?.let { owner -> scheduleDraftSave(owner.userId, "__new__", it, reportError = false) }
                        },
                        contextHeader = if (cloudDetail) null else if (tagged) {{
                            ScheduleComposerHeader(!composerSubmitting) {
                                cancelVoiceInput()
                                if (cloudDraft.isEmpty() && cloudHomeFiles.isEmpty()) cloudDraft = ws?.scheduleDraft.orEmpty()
                                ws?.scheduleDraft = null
                                cloudFileGeneration++
                            }
                        }} else {{
                            HomeComposerContext(selectedHomeDevice, ws != null, desktopAvailability.takeIf { user != null && ws == null && !awaitingCloudInitialTarget && selectedHomeDevice != null }, canChooseAgent, desktopAgent.name,
                                desktopAgent.icon, desktopAgent.isMain, languageStore.language, openTarget, remoteSnapshot?.items.orEmpty(), openAgent = {
                                    focusManager.clearFocus()
                                    keyboardController?.hide()
                                    LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                    recordNavigation("agent_picker", "home")
                                    if (selectedDevice != null && networkAvailable && agents == null) {
                                        refreshExecutionMetadata(selectedDevice)
                                    }
                                    agentPicker = true
                                })
                        }},
                        inlineModel = if ((ws == null && (selectedDevice == null || desktopAvailability != DesktopTaskAvailability.READY)) || (cloudDetail && chosenModel == null && !canChooseFollowModel)) null else {{
                            HomeInlineModelChip(homeModelLabel,
                                if (ws != null) chosenModel?.let { ModelIconIdentity(it.optString("displayName"), modelId = it.field("modelRef")) }
                                else iconModel?.let { ModelIconIdentity(it.displayName, it.providerLabel, it.modelId) },
                                isCustom = ws == null && iconModel?.source == RemoteModelSource.CUSTOM,
                                enabled = !cloudDetail || canChooseFollowModel, onClick = openModel)
                        }},
                        placeholder = if (tagged) scheduleText("想让云端何时做什么？", "What should run, and when?")
                            else homeLocked ?: if (cloudDetail) "分配一个任务或提问任何问题" else customAgent
                            ?.let { t("向 %@ 发送任务…").replace("%@", it.name) }
                            ?: "分配一个任务或提问任何问题",
                        hasAttachments = !tagged && composerFiles.isNotEmpty(),
                        canSend = if (ws == null) !importingDocument && targetReady && options != null && !remoteHomeSubmitting && !customUnavailable else cloudFileChecks == 0 && !cloudSubmitting && !ws.writing && (if (cloudDetail) ws.canContinue && !ws.followModelNeedsReview else ws.canChooseCreationModel),
                        canStartVoiceInput = targetReady && !composerSubmitting && !customUnavailable,
                        onAttachment = {
                            if (canOpenMenu) {
                                focusManager.clearFocus(); keyboardController?.hide(); showAttachmentMenu = true
                            } else toast(t("附件数量或大小超过限制"))
                        },

                        onVoice = requestVoice,
                        voiceLevel = { voiceInputInstance?.level ?: 0f },
                        voiceStartedAt = voiceRequest?.recordingStartedAt ?: 0L,
                        voicePhase = if (voicePhase != VoiceInputPhase.IDLE && voiceRequest?.target == VoiceTarget.HOME) voicePhase else VoiceInputPhase.IDLE,
                        onVoiceFinish = ::finishVoiceInput,
                        onVoiceCancel = { cancelVoiceInput(userRelease = true) },
                        onVoiceInvalidated = { if (voiceRequest?.target == VoiceTarget.HOME) cancelVoiceInput() },
                        textFocusRequest = homeVoiceEditFocusRequest,
                        onTextFocusRequestConsumed = { request ->
                            if (homeVoiceEditFocusRequest == request) homeVoiceEditFocusRequest = 0
                        },
                        onSend = send@{
                            if (!sameInput()) return@send
                            focusManager.clearFocus(); keyboardController?.hide()
                            submitHomeTask(initialPermission) { initialPermission = null }
                        },
                        attachmentPreview = if (tagged || composerFiles.isEmpty()) null else {{
                            Row(Modifier.horizontalScroll(rememberScrollState())
                                .padding(top = 8.dp, start = 16.dp, end = 16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                composerFiles.forEach { attachment -> AttachmentPreview(attachment) {
                                    if (ws != null) discardCloudUploads()
                                    if (composerFiles.remove(attachment)) AppAnalytics.record(RLogAction.FILE, "operation" to "remove", "page" to "new_task", "attachment_count" to 1)
                                    releaseAttachment(attachment)
                                } }
                            }
                        }},
                    )
                if (ws == null) remoteHomeSubmissionStatus?.let { status ->
                    Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.Center,
                        verticalAlignment = Alignment.CenterVertically) {
                        if (remoteHomeSubmitting) {
                            LobsterActivityIndicator()
                            Spacer(Modifier.width(6.dp))
                        }
                        Text(status,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = LobsterTypography.Caption)
                    }
                }
                if (cloudDetail) ComposerGenerationNotice() else Spacer(Modifier.height(12.dp))
            }
        }
        LaunchedEffect(inputDestination, canOpenMenu) {
            if (!canOpenMenu) showAttachmentMenu = false
        }
        if (confirmTextOnly && offerSchedule && ws != null) {
            LobsterConfirmationDialog(scheduleTitle,
                scheduleText("定时任务只会使用文字，附件不会带入。", "Scheduled tasks use text only. Attachments will stay in your draft."),
                scheduleText("取消", "Cancel"), scheduleText("仅使用文字", "Use text only"),
                { confirmTextOnly = false }, { confirmTextOnly = false; beginScheduleChat(ws, cloudDraft) })
        }
        if (showAttachmentMenu && canOpenMenu) {
            AttachmentMenuSheet(
                showFiles = canAddFiles,
                onSchedule = if (offerSchedule && ws != null) ({
                    showAttachmentMenu = false
                    if (cloudHomeFiles.isEmpty()) beginScheduleChat(ws, cloudDraft) else confirmTextOnly = true
                }) else null,
                onDismiss = { showAttachmentMenu = false },
                onCamera = {
                    showAttachmentMenu = false
                    launchCamera()
                },
                onAlbum = {
                    showAttachmentMenu = false
                    requestedAlbumDestination = inputDestination
                    try {
                        photos.launch(PickVisualMediaRequest(if (composerFiles.count { it.isImage } >= 10)
                            ActivityResultContracts.PickVisualMedia.VideoOnly else ActivityResultContracts.PickVisualMedia.ImageAndVideo))
                    } catch (_: Exception) {
                        requestedAlbumDestination = null
                        showHomeAlert(t("无法打开相册"), t("请稍后重试或从文件入口选择。"))
                    }
                },
                onFile = {
                    showAttachmentMenu = false
                    fileDestination = inputDestination
                    file.launch(arrayOf("*/*"))
                },
            )
        }
        LaunchedEffect(user?.userId, selectedDevice?.id, selectedRemoteDeviceId, remoteClient, networkAvailable, ws) {
            if (screen != Screen.HOME || ws != null) return@LaunchedEffect
            val fallbackId = selectedDevice?.id?.takeUnless { it == selectedRemoteDeviceId }
            if (fallbackHomeOptions?.deviceId != fallbackId) {
                fallbackHomeOptions = fallbackId?.let { HomeDeviceOptions(it) }
            }
            val currentMetadata = selectedDevice?.let { homeOptions(it)?.metadata?.value }
            val needsAgents = selectedDevice != null &&
                "agent_catalog_v1" in selectedDevice.capabilities &&
                "agent_catalog_v1" in remoteClient?.controlCapabilities?.capabilities.orEmpty() &&
                currentMetadata?.agents == null
            if (selectedDevice != null && networkAvailable && !remoteDeviceMetadataLoading &&
                (currentMetadata?.input == null || needsAgents)) {
                refreshExecutionMetadata(selectedDevice)
            }
        }
        LaunchedEffect(selectedDevice?.id) {
            if (ws == null) showHomeModelPicker = false
        }
        val pickerOwner = user?.userId
        if (showHomeDevicePicker && pickerOwner != null) {
            HomeDevicePickerSheet(
                devices = remoteSnapshot?.items.orEmpty(), selectedDeviceId = selectedHomeDevice?.id.takeUnless { ws != null },
                cloudRefreshing = workspace?.discovering == true,
                cloudSelected = ws != null, cloudSelectable = workspace?.canSelectCloud == true, cloudSubtitle = workspace?.locationSubtitle, onCloud = workspace?.let { state -> {
                    if (!cloudSubmitting && !remoteHomeSubmitting) { cancelVoiceInput(); state.select(true); dismissHomeDevicePicker() }
                } },
                loading = remoteLoading, error = remoteError, networkAvailable = networkAvailable,
                text = ::t,
                manualRefreshUntil = homeDevicePickerManualRefreshUntil,
                statusText = { t(homeDevicePickerStatus(it)) },
                presentation = ::remoteDevicePresentation,
                onManageComputers = {
                    dismissHomeDevicePicker()
                    openHomeDevices("device_switcher")
                },
                onDismiss = ::dismissHomeDevicePicker,
                onRefresh = ::refreshHomeDevicePicker,
                onManualRefresh = { refreshHomeDevicePickerManually(); workspace?.let { state -> lifecycleScope.launch { state.discover(selectedHomeDevice != null) } } },
                onSelect = { device ->
                    val current = remoteSnapshot?.items?.firstOrNull { it.id == device.id && it.hasReadAccess }
                    if (user?.userId != pickerOwner || current == null || cloudSubmitting || remoteHomeSubmitting) false
                    else {
                        if (selectedRemoteDeviceId != current.id) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                        cancelVoiceInput(); if (ws != null) discardCloudUploads(); workspace?.select(false)
                        selectRemoteDevice(current.id, "device_switcher")
                        true
                    }
                },
            )
        }
        if (showHomeModelPicker && ws != null) {
            CloudModelSheet(ws, cloudDetail, onDismiss = { showHomeModelPicker = false })
        } else if (showHomeModelPicker && selectedDevice != null && options != null) {
            val defaultModel = availableModels.firstOrNull {
                it.ref == selectedAgent?.defaultModelRef && it.version == selectedAgent.defaultModelVersion
            }
            ModelPickerSheet(
                models = metadata?.models.orEmpty().filter { it.isVisibleInPicker },
                initialModelKey = modelKey,
                initialThinking = if (modelKey == "__inherit_agent__") {
                    selectedAgent?.defaultThinking?.takeIf { it in defaultModel?.thinkingOptions.orEmpty() }
                } else options.thinking.value,
                aliasKey = "__inherit_agent__",
                aliasTitle = if (modelKey == "__inherit_agent__") null else "跟随 Agent 默认配置",
                aliasAvailable = defaultModel != null,
                aliasUnavailableMessage = "当前 Agent 没有可用的默认模型，请选择一个模型。",
                resolvedAliasModel = defaultModel,
                aliasSelectsResolvedModel = true,
                onDismiss = { showHomeModelPicker = false },
                onCommit = commit@{ modelKey, thinking ->
                    if (modelKey == "__inherit_agent__") {
                        if (defaultModel?.available != true) return@commit
                    } else if (metadata?.models.orEmpty().none { it.key == modelKey && it.available }) return@commit
                    options.modelKey.value = modelKey
                    options.thinking.value = thinking
                    saveHomeSelections(selectedDevice.id, options)
                    showHomeModelPicker = false
                },
            )
        }
        if (homeAlertTitle != null && homeAlertMessage != null) {
            LobsterNoticeDialog(
                title = t(homeAlertTitle.orEmpty()),
                message = t(homeAlertMessage.orEmpty()),
                confirmTitle = t("知道了"),
                dismiss = { dismissHomeAlert() },
            )
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    internal fun AgentPickerSheet(
        catalog: RemoteAgentCatalog?,
        models: List<RemoteModelCatalogItem>,
        initialAgentId: String,
        onDismiss: () -> Unit,
        onCommit: (String) -> Unit,
    ) {
        var draftAgentId by remember(initialAgentId) { mutableStateOf(initialAgentId) }
        var query by remember { mutableStateOf("") }
        val agents = catalog?.items.orEmpty().sortedWith(
            compareByDescending<RemoteAgentCatalogItem> { it.id == catalog?.defaultAgentId }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it.name }
                .thenBy { it.id },
        )
        val keyword = query.trim()
        val filteredAgents = if (keyword.isEmpty()) agents else agents.filter {
            it.name.contains(keyword, ignoreCase = true) || it.id.contains(keyword, ignoreCase = true)
        }
        val canCommit = agents.firstOrNull { it.id == draftAgentId }?.canCreate == true
        val darkTheme = isLobsterInDarkTheme()
        val pageSurface = modalSurfaceColor()
        val unselectedSurface = if (darkTheme) {
            LobsterColors.DarkPickerUnselectedSurface
        } else {
            LobsterColors.PickerUnselectedSurface
        }
        val promotionSurface = if (darkTheme) LobsterColors.DarkPickerSelectedSurface else LobsterColors.PickerSelectedSurface
        val accent = if (darkTheme) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
        val auxiliarySurface = if (darkTheme) LobsterColors.DarkHomeAuxiliarySurface else LobsterColors.HomeAuxiliarySurface
        val tertiaryText = if (darkTheme) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText

        LobsterBottomSheet(onDismissRequest = onDismiss) {
            Column(Modifier.fillMaxWidth().imePadding()) {
                Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp).height(48.dp),
                    contentAlignment = Alignment.Center) {
                    Text("选择 Agent", style = LobsterTypography.NavigationTitle)
                    RemotePickerDoneButton(
                        onClick = { if (canCommit) {
                            if (draftAgentId != initialAgentId) {
                                AppAnalytics.record(RLogAction.AGENT, "entry" to "agent_picker", "agent_kind" to
                                    RLogContract.agentKind(agents.firstOrNull { it.id == draftAgentId }?.kind))
                            }
                            onCommit(draftAgentId)
                        } },
                        enabled = canCommit,
                        showPressFeedback = false,
                        modifier = Modifier.align(Alignment.CenterEnd),
                    )
                }
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)
                        .height(38.dp)
                        .background(auxiliarySurface, RoundedCornerShape(10.dp))
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    LobsterIcon(LobsterIconName.Search, 17.dp, tint = tertiaryText,
                        contentDescription = null)
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        modifier = Modifier.weight(1f),
                        singleLine = true,
                        textStyle = LobsterContentTypography.bodyMedium.copy(
                            color = MaterialTheme.colorScheme.onSurface,
                        ),
                        decorationBox = { innerTextField ->
                            Box(contentAlignment = Alignment.CenterStart) {
                                if (query.isEmpty()) {
                                    Text("搜索 Agent", style = LobsterContentTypography.bodyMedium,
                                        color = tertiaryText)
                                }
                                innerTextField()
                            }
                        },
                    )
                    if (query.isNotEmpty()) {
                        LobsterIcon(
                            LobsterIconName.CloseCircleFilled,
                            17.dp,
                            modifier = Modifier.clickable(
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                                role = androidx.compose.ui.semantics.Role.Button,
                            ) { query = "" },
                            tint = tertiaryText,
                            contentDescription = "清空搜索",
                        )
                    }
                }
                Column(
                    Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState())
                        .padding(horizontal = 16.dp).padding(bottom = 24.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    if (filteredAgents.isEmpty()) {
                        Column(
                            Modifier.fillMaxWidth().padding(top = 56.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            LobsterIcon(LobsterIconName.Search, 28.dp, tint = tertiaryText,
                                contentDescription = null)
                            Text("没有匹配的 Agent",
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = LobsterTypography.SecondaryBody)
                        }
                    } else {
                        Text(if (keyword.isEmpty()) "Agent 列表 · ${filteredAgents.size}"
                            else "搜索结果 · ${filteredAgents.size}",
                            modifier = Modifier.padding(horizontal = 4.dp),
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = LobsterTypography.Badge)
                        filteredAgents.forEach { agent ->
                            val selected = draftAgentId == agent.id
                            Row(
                                Modifier.fillMaxWidth()
                                    .background(
                                        if (selected) promotionSurface else unselectedSurface,
                                        RoundedCornerShape(12.dp),
                                    )
                                    .border(
                                        1.dp,
                                        if (selected) accent else Color.Transparent,
                                        RoundedCornerShape(12.dp),
                                    )
                                    .clickable(
                                        enabled = agent.canCreate,
                                        interactionSource = remember { MutableInteractionSource() },
                                        indication = null,
                                        role = androidx.compose.ui.semantics.Role.Button,
                                    ) {
                                        if (draftAgentId != agent.id) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                        draftAgentId = agent.id
                                    }
                                    .semantics { this.selected = selected }
                                    .padding(14.dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                                Box(Modifier.alpha(if (agent.canCreate) 1f else 0.55f)) {
                                    AgentPickerIcon(agent, pageSurface)
                                }
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(7.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(agent.name,
                                            modifier = Modifier.weight(1f, fill = false),
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            color = if (agent.canCreate) MaterialTheme.colorScheme.onSurface
                                                else MaterialTheme.colorScheme.onSurfaceVariant,
                                            style = LobsterTypography.CardTitle)
                                        if (agent.id == catalog?.defaultAgentId) {
                                            RemotePickerTag("默认", RemotePickerTagKind.DefaultAgent)
                                        }
                                    }
                                    Text(if (agent.kind == "default") "主 Agent" else "自定义 Agent",
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        style = LobsterTypography.SecondaryBody)
                                    agentDefaultInputDescription(agent, models)?.let {
                                        Text(it,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            style = LobsterTypography.SecondaryBody)
                                    }
                                    if (!agent.canCreate) {
                                        Row(verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                            val warning = if (darkTheme) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
                                            LobsterIcon(LobsterIconName.InfoCircle, 12.dp, tint = warning,
                                                contentDescription = null)
                                            Text(agentUnavailableDescription(agent),
                                                color = warning,
                                                style = LobsterTypography.Caption)
                                        }
                                    }
                                }
                                RemotePickerSelectionIndicator(selected)
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun AgentPickerIcon(agent: RemoteAgentCatalogItem, background: Color) {
        Box(
            Modifier.size(42.dp),
            contentAlignment = Alignment.Center,
        ) {
            AgentAvatarIcon(agent.icon, 36.dp, agent.isMainAgent)
        }
    }

    private fun agentDefaultInputDescription(
        agent: RemoteAgentCatalogItem,
        models: List<RemoteModelCatalogItem>,
    ): String? {
        val components = mutableListOf<String>()
        val modelName = agent.defaultModelRef?.let { ref ->
            agent.defaultModelVersion?.let { version ->
                models.firstOrNull { it.ref == ref && it.version == version }?.displayName
            }
        } ?: agent.defaultModelLabel?.trim()?.takeIf(String::isNotEmpty)
        modelName?.let { components += "默认模型 · $it" }
        agent.defaultThinking?.takeIf { it.isNotEmpty() && it != "off" }
            ?.let { components += "思考${remoteThinkingLevelLabel(it)}" }
        return components.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }

    private fun agentUnavailableDescription(agent: RemoteAgentCatalogItem): String =
        AgentRestriction.from(agent)?.label ?: "当前不可用"

    @Composable
    private fun rememberPickerPricing(supplied: ModelPickerPricingState? = null): ModelPickerPricingState {
        val environment = remember(testModeEnabled) { AppConfiguration.capture() }
        val account = user
        val sessionGeneration = LoginGateway.sessionGeneration()
        val pricing = supplied ?: remember(environment, account?.ownerId, sessionGeneration) {
            val current = { AppConfiguration.capture() === environment &&
                user?.ownerId == account?.ownerId && LoginGateway.sessionGeneration() == sessionGeneration }
            ModelPickerPricingState(environment, account?.let { owner ->
                ModelPresetPricingService(token = { force, rejected ->
                    LoginGateway.businessAccessToken(applicationContext, owner,
                        LoginGateway.currentSession(applicationContext), force, rejected)
                }, environment = environment, isCurrent = current)
            }, current)
        }
        ModelPickerPricingEffect(pricing)
        return pricing
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    internal fun ModelPickerSheet(
        models: List<RemoteModelCatalogItem>,
        initialModelKey: String,
        initialThinking: String?,
        aliasKey: String?,
        aliasTitle: String?,
        aliasAvailable: Boolean = true,
        aliasUnavailableMessage: String? = null,
        resolvedAliasModel: RemoteModelCatalogItem? = null,
        aliasSelectsResolvedModel: Boolean = false,
        showsThinkingControls: Boolean = true,
        pricingState: ModelPickerPricingState? = null,
        onDismiss: () -> Unit,
        onCommit: (String, String?) -> Unit,
        agentSettings: Boolean = false,
        allowsInheritedOverride: Boolean = false,
        cachedModelForSwitch: ((RemoteModelCatalogItem) -> String?)? = null,
    ) {
        val pricing = rememberPickerPricing(pricingState)
        val initialModel = (if (initialModelKey == aliasKey) resolvedAliasModel
            else models.firstOrNull { it.key == initialModelKey })?.takeIf { it.available }
        var restrictedModelKey by remember { mutableStateOf<String?>(null) }
        var selectedSource by remember(initialModelKey, models, initialModel?.source) {
            mutableStateOf(initialModel?.source ?: if (agentSettings) {
                models.firstOrNull { it.source == RemoteModelSource.SUBSCRIPTION }?.source
                    ?: RemoteModelSource.CUSTOM
            } else RemoteModelSource.SUBSCRIPTION)
        }
        var draftModelKey by remember(initialModelKey) { mutableStateOf(initialModelKey) }
        var confirmedModel by remember(initialModelKey) { mutableStateOf(false) }
        val thinkingKey = if (initialModelKey == aliasKey && aliasSelectsResolvedModel) {
            resolvedAliasModel?.key ?: initialModelKey
        } else {
            initialModelKey
        }
        val draftThinkingLevels = remember(initialModelKey, initialThinking, thinkingKey) {
            mutableStateMapOf<String, String>().apply {
                initialThinking?.let { this[thinkingKey] = it }
            }
        }
        var search by rememberSaveable { mutableStateOf("") }
        var parameterKey by remember { mutableStateOf<String?>(null) }
        LaunchedEffect(models) {
            if (models.none { it.key == parameterKey && it.available }) parameterKey = null
        }
        val configuration = LocalConfiguration.current
        val largeModelText = configuration.fontScale >= 1.5f
        val visibleModels = models.filter { it.isVisibleInPicker }
        val showsSearch = visibleModels.size >= 4 || search.isNotEmpty()
        val hasCustomModels = visibleModels.any { it.source == RemoteModelSource.CUSTOM }
        val tokens = search.trim().split(Regex("\\s+")).filter(String::isNotEmpty)
        val sourceModels = visibleModels.filter { it.source == (if (hasCustomModels) selectedSource else RemoteModelSource.SUBSCRIPTION) }
        var pendingSwitch by remember(initialModelKey) { mutableStateOf<PendingModelSwitch?>(null) }
        val activeKey = if (pendingSwitch != null) initialModel?.key
            else if (draftModelKey == aliasKey && aliasSelectsResolvedModel) resolvedAliasModel?.key else draftModelKey
        val displayedModels = sourceModels.filter { model -> tokens.all { token ->
            listOfNotNull(model.displayName, model.providerLabel, model.modelId).any { it.contains(token, ignoreCase = true) }
        } }.sortedByDescending { tokens.isEmpty() && it.key == activeKey && it.available }
        val canCommit = (aliasKey != null && draftModelKey == aliasKey && aliasAvailable) ||
            models.any { it.key == draftModelKey && it.available }
        fun applySelection(key: String, level: String?) {
            val selected = models.firstOrNull { it.key == key }
            AppAnalytics.record(RLogAction.MODEL,
                "page" to if (aliasKey == "__keep_session__") "conversation" else "new_task",
                "model_source" to (selected?.source?.name?.lowercase(java.util.Locale.ROOT) ?: "unknown"),
                "selection_mode" to if (key == "__keep_session__") "keep" else if (key == aliasKey) "inherit" else "selected")
            onCommit(key, level)
        }
        fun commit(key: String, level: String?) {
            val target = models.firstOrNull { it.key == key && it.available }
            if (target != null && initialModel != null && cachedModelForSwitch != null &&
                !getSharedPreferences("remote_device_preferences_v1", MODE_PRIVATE).getBoolean(SKIP_MODEL_SWITCH_CONFIRM, false)) {
                val cached = cachedModelForSwitch(target)
                if (cached != null) {
                    pendingSwitch = PendingModelSwitch(cached, target, level)
                    return
                }
            }
            applySelection(key, level)
        }
        val tabTrack = if (isLobsterInDarkTheme()) Color(0xFF151821) else Color(0xFFF1F2F7)

        LobsterBottomSheet(onDismissRequest = onDismiss,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), dragHandle = {
                Box(Modifier.fillMaxWidth().height(14.dp), contentAlignment = Alignment.Center) {
                    Spacer(Modifier.size(40.dp, 4.dp).background(modalBorderColor(), CircleShape))
                }
            }) {
            // Read the sheet window's IME insets. Material already subtracts them from its height.
            val compactSearch = showsSearch && !largeModelText && configuration.screenWidthDp >= 600 &&
                configuration.screenWidthDp > configuration.screenHeightDp &&
                WindowInsets.ime.getBottom(LocalDensity.current) > 0
            Column(Modifier.fillMaxWidth().fillMaxHeight(if (compactSearch) 1f else .94f)) {
                if (agentSettings) {
                    val changed = draftModelKey != initialModelKey ||
                        draftThinkingLevels[draftModelKey] != initialThinking || (allowsInheritedOverride && confirmedModel)
                    AgentSettingsEditorHeader(t("模型"), languageStore.language,
                        changed && canCommit, onDismiss, iconCancel = true) {
                        if (canCommit) onCommit(draftModelKey, draftThinkingLevels[draftModelKey])
                    }
                } else if (!compactSearch) {
                    Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp).height(48.dp),
                        contentAlignment = Alignment.Center) {
                        Text(t("模型"), style = LobsterTypography.NavigationTitle)
                        LobsterSheetCloseButton(t("关闭"), onDismiss, Modifier.align(Alignment.CenterStart))
                    }
                }
                val sourceTabs: @Composable (Modifier) -> Unit = { modifier ->
                    Row(
                        modifier.background(tabTrack, CircleShape).padding(horizontal = 3.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        ModelSourceTab("套餐模型", RemoteModelSource.SUBSCRIPTION, selectedSource,
                            Modifier.weight(1f)) { selectedSource = it }
                        ModelSourceTab("自定义模型", RemoteModelSource.CUSTOM, selectedSource,
                            Modifier.weight(1f)) { selectedSource = it }
                    }
                }
                if (showsSearch && !largeModelText) {
                    // Keep the text field in the same composition slot as the keyboard opens.
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        if (compactSearch && !agentSettings) {
                            LobsterSheetCloseButton(t("关闭"), onDismiss, Modifier.padding(start = 8.dp))
                        }
                        Box(Modifier.weight(1f)) { ModelSearchField(search, { search = it }) }
                        if (compactSearch && hasCustomModels) sourceTabs(Modifier.weight(1f).padding(end = 16.dp))
                    }
                }
                if (!compactSearch && hasCustomModels) {
                    sourceTabs(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp))
                }
                Column(
                    Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
                        .padding(top = if (hasCustomModels) 4.dp else 16.dp,
                            bottom = 24.dp),
                ) {
                    if (largeModelText && showsSearch) ModelSearchField(search, { search = it })
                    if (tokens.isNotEmpty() && displayedModels.isEmpty()) ModelSearchEmpty { search = "" }
                    else if (tokens.isNotEmpty()) Text(t("搜索结果"), Modifier.padding(horizontal = 20.dp).semantics { heading() },
                        color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Emphasis)
                    if (models.isEmpty()) Text(t("暂无可用模型，请连接电脑并刷新模型列表。"), Modifier.padding(horizontal = 20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (tokens.isEmpty() && selectedSource == RemoteModelSource.SUBSCRIPTION && aliasKey != null) {
                        if (aliasTitle != null && aliasAvailable) {
                            ModelPickerChoice(
                                title = aliasTitle,
                                selected = draftModelKey == aliasKey,
                                onSelect = { draftModelKey = aliasKey; if (!agentSettings) commit(aliasKey, null) },
                            )
                        } else if (!aliasAvailable && aliasUnavailableMessage != null) {
                            Text(aliasUnavailableMessage, Modifier.padding(horizontal = 20.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = LobsterTypography.SecondaryBody)
                        }
                    }
                    displayedModels.forEachIndexed { index, model ->
                        val selected = model.available && model.key == activeKey
                        val followsSelected = index == 1 && displayedModels.first().let { it.available && it.key == activeKey }
                        if (tokens.isEmpty() && (index == 0 || followsSelected)) {
                            Text(t(if (selected) "当前使用" else if (index != 0) "更多" else if (model.source == RemoteModelSource.CUSTOM) "自定义模型" else "全部模型"),
                                modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = if (index == 0) 0.dp else 18.dp, bottom = 4.dp).semantics { heading() },
                                color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Emphasis)
                        }
                        ModelPickerChoice(
                            title = model.displayName,
                            model = model,
                            pricing = pricing.metadata(model),
                            onConfigure = if (showsThinkingControls && model.available && model.enabledThinkingOptions.isNotEmpty()) ({ parameterKey = model.key }) else null,
                            selected = selected,
                            onSelect = select@{
                                if (!model.available) {
                                    if (model.isSubscriptionLocked) restrictedModelKey = model.key
                                    return@select
                                }
                                if (agentSettings && draftModelKey != model.key) draftThinkingLevels.remove(model.key)
                                draftModelKey = model.key
                                confirmedModel = true
                                if (!agentSettings) commit(model.key, model.effectiveThinkingLevel(draftThinkingLevels[model.key]))
                            },
                        )
                        if (index < displayedModels.lastIndex && (!selected || tokens.isNotEmpty())) {
                            HorizontalDivider(
                                Modifier.padding(horizontal = 20.dp),
                                thickness = 1.dp,
                                color = MaterialTheme.colorScheme.onSurface.copy(alpha = .16f),
                            )
                        }
                    }
                }
            }
        }
        models.firstOrNull { it.key == parameterKey && it.available }?.let { model ->
            var level by remember(model.key, model.thinkingOptions) { mutableStateOf(model.effectiveThinkingLevel(draftThinkingLevels[model.key])) }
            var lastEnabled by remember(model.key) { mutableStateOf(level?.takeUnless { it == "off" } ?: model.preferredEnabledThinkingLevel) }
            var effortOpen by remember(model.key, model.thinkingOptions) { mutableStateOf(false) }
            LobsterBottomSheet(
                onDismissRequest = { parameterKey = null },
                shape = RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp),
                dragHandle = null,
            ) {
                Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 10.dp), contentAlignment = Alignment.Center) {
                    LobsterSheetCloseButton(t("关闭"), { parameterKey = null }, Modifier.align(Alignment.CenterStart))
                    androidx.compose.material3.Text(model.displayName, Modifier.fillMaxWidth().padding(horizontal = 72.dp).semantics { heading() }, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis, style = LobsterTypography.NavigationTitle)
                    RemotePickerDoneButton(modifier = Modifier.align(Alignment.CenterEnd), enabled = true, onClick = {
                        val applied = level
                        if (applied == null) draftThinkingLevels.remove(model.key)
                        else draftThinkingLevels[model.key] = applied
                        draftModelKey = model.key
                        confirmedModel = true
                        parameterKey = null
                        if (!agentSettings) commit(model.key, level)
                    })
                }
                Column(
                    Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
                        .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 64.dp),
                ) {
                    if (model.supportsThinkingToggle) {
                        val enabled = model.effectiveThinkingLevel(level) != "off"
                        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).toggleable(enabled, role = Role.Switch) {
                            level = if (it) lastEnabled ?: model.preferredEnabledThinkingLevel else "off"
                        }, verticalAlignment = Alignment.CenterVertically) {
                            Text(L10n.text("modelPicker.params.thinkingToggle", languageStore.language), Modifier.weight(1f), style = LobsterTypography.Body)
                            LobsterSwitchTrack(enabled)
                        }
                    }
                    if (model.enabledThinkingOptions.isNotEmpty() &&
                        (model.enabledThinkingOptions.size > 1 || !model.supportsThinkingToggle)) {
                        if (model.supportsThinkingToggle) HorizontalDivider(thickness = .5.dp, color = MaterialTheme.colorScheme.outlineVariant)
                        Box {
                            val current = model.effectiveThinkingLevel(level)
                            var openingLevel by remember { mutableStateOf(current) }
                            ThinkingLevelControl(current) {
                                openingLevel = current
                                effortOpen = true
                            }
                            ThinkingLevelMenu(model, openingLevel, effortOpen, { effortOpen = false }) {
                                level = it
                                lastEnabled = it
                            }
                        }
                    }
                    if (agentSettings && model.key == activeKey) {
                        HorizontalDivider(thickness = .5.dp, color = MaterialTheme.colorScheme.outlineVariant)
                        Box(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button) {
                            level = null
                            lastEnabled = model.preferredEnabledThinkingLevel
                        }, contentAlignment = Alignment.CenterStart) { Text(t("恢复默认")) }
                    }
                }
            }
        }
        pendingSwitch?.let { change ->
            RemoteModelSwitchDialog(change, onCancel = onDismiss) { skip ->
                pendingSwitch = null
                val target = change.target
                if (models.none { it.available && it.key == target.key && it.source == target.source }) {
                    onDismiss()
                    return@RemoteModelSwitchDialog
                }
                if (skip) getSharedPreferences("remote_device_preferences_v1", MODE_PRIVATE)
                    .edit().putBoolean(SKIP_MODEL_SWITCH_CONFIRM, true).apply()
                applySelection(target.key, change.thinking)
            }
        }
        models.firstOrNull { it.key == restrictedModelKey && it.isSubscriptionLocked }?.let { model ->
            val subscriptionOnly = pricing.metadata(model)?.priority == true
            val title = t(if (subscriptionOnly) "订阅解锁此模型" else "模型暂不可用")
            val message = when {
                subscriptionOnly -> t("此模型仅限有效订阅用户使用，也可以切换其他可用模型继续。")
                BuildConfig.SUBSCRIPTIONS_ENABLED -> t("当前账号暂时无法使用「%s」。你可以查看订阅套餐，或选择其他可用模型。").format(model.displayName)
                else -> t("当前账号暂时无法使用「%s」。请选择其他可用模型。").format(model.displayName)
            }
            if (BuildConfig.SUBSCRIPTIONS_ENABLED) {
                LobsterConfirmationDialog(
                    title = title, message = message,
                    cancelTitle = t("换个模型"), confirmTitle = t("查看订阅"),
                    onCancel = { restrictedModelKey = null },
                    onConfirm = {
                        purchaseReturnScreen = screen
                        restrictedModelKey = null
                        onDismiss()
                        requireLogin(Screen.PROFILE_PURCHASE)
                    },
                )
            } else {
                LobsterNoticeDialog(title, message, t("确定"), dismiss = { restrictedModelKey = null })
            }
        }
    }

    @Composable
    private fun ModelSourceTab(
        title: String,
        source: RemoteModelSource,
        selectedSource: RemoteModelSource,
        modifier: Modifier = Modifier,
        onSelect: (RemoteModelSource) -> Unit,
    ) {
        val hapticView = androidx.compose.ui.platform.LocalView.current
        val selected = source == selectedSource
        val dark = isLobsterInDarkTheme()
        val activeSurface = if (dark) Color(0xFF262B38) else Color.White
        Surface(
            modifier = modifier.clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = null,
                role = androidx.compose.ui.semantics.Role.Button,
            ) {
                if (!selected) LobsterHaptics.play(hapticView, LobsterHaptics.Event.SelectionChanged)
                onSelect(source)
            }.semantics { this.selected = selected }.padding(vertical = 6.dp),
            shape = CircleShape,
            border = if (selected) BorderStroke(.5.dp, modalBorderColor()) else null,
            color = if (selected) activeSurface else Color.Transparent,
        ) {
            Box(
                modifier = Modifier.fillMaxWidth().heightIn(min = 32.dp).padding(horizontal = 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(title,
                    textAlign = TextAlign.Center,
                    color = if (selected) MaterialTheme.colorScheme.onSurface
                        else MaterialTheme.colorScheme.onSurfaceVariant,
                    style = if (selected) LobsterTypography.Emphasis else LobsterTypography.SecondaryBody)
            }
        }
    }

    @Composable
    @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
    private fun ModelPickerChoice(
        title: String,
        selected: Boolean,
        onSelect: () -> Unit,
        model: RemoteModelCatalogItem? = null,
        pricing: ModelPickerPrice? = null,
        onConfigure: (() -> Unit)? = null,
    ) {
        val hapticView = androidx.compose.ui.platform.LocalView.current
        val locked = model?.isSubscriptionLocked == true
        val selectWithFeedback = {
            if (!selected) LobsterHaptics.play(hapticView,
                if (locked) LobsterHaptics.Event.PrimaryAction else LobsterHaptics.Event.SelectionChanged)
            onSelect()
        }
        val darkTheme = isLobsterInDarkTheme()
        val secondaryText = if (darkTheme) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
        val lockedDescription = t("已锁定")
        val largeText = LocalDensity.current.fontScale >= 1.5f
        val focus = LocalFocusManager.current
        Row(Modifier.fillMaxWidth().alpha(if (locked) .62f else 1f)
            .clickable(role = Role.Button) {
                focus.clearFocus()
                selectWithFeedback()
            }.semantics {
                this.selected = selected
                if (locked) stateDescription = lockedDescription
            }, verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).heightIn(min = 54.dp)
                .padding(start = 20.dp, end = if (onConfigure == null) 18.dp else 4.dp, top = 8.dp, bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(11.dp)) {
                model?.let { ModelBrandIcon(ModelIconIdentity(it.displayName, it.providerLabel, it.modelId), 20.dp) }
                Column(Modifier.weight(1f)) {
                    androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                        androidx.compose.material3.Text(if (model == null) t(title) else title,
                            Modifier.align(Alignment.CenterVertically),
                            style = LobsterTypography.Body, color = if (locked) secondaryText else MaterialTheme.colorScheme.onSurface,
                            maxLines = if (largeText) Int.MAX_VALUE else 1, overflow = TextOverflow.Ellipsis)
                        if (!largeText && pricing?.hasBadges == true) {
                            Box(Modifier.align(Alignment.CenterVertically)) {
                                ModelPickerPriceLabel(pricing, languageStore.language, badgesOnly = true)
                            }
                        }
                    }
                    if (largeText && pricing != null) ModelPickerPriceLabel(pricing, languageStore.language)
                }
                if (!largeText && pricing?.label != null) ModelPickerPriceLabel(pricing, languageStore.language, priceOnly = true)
                if (locked) LobsterIcon(LobsterIconName.ModelLock, 15.dp, tint = secondaryText)
                else if (selected && onConfigure == null) LobsterIcon(LobsterIconName.Check, 18.dp)
            }
            if (onConfigure != null) {
                IconButton(onClick = {
                    focus.clearFocus()
                    LobsterHaptics.play(hapticView, LobsterHaptics.Event.SelectionChanged)
                    onConfigure()
                }) {
                    LobsterIcon(LobsterIconName.MoreHorizontal, 16.dp, contentDescription = t("配置参数") + " · " + title, tint = secondaryText)
                }
                if (selected) LobsterIcon(LobsterIconName.Check, 18.dp)
                Spacer(Modifier.width(if (selected) 18.dp else 8.dp))
            }
        }
    }

    private val thinkingOptionDescriptions = mapOf(
        "off" to "直接回复，响应速度最快",
        "minimal" to "轻量思考，几乎不增加等待时间",
        "low" to "基础推理，兼顾速度与准确度",
        "medium" to "均衡深度推理，适合大多数任务",
        "high" to "深度链式推理，适合复杂编码与分析",
        "xhigh" to "极深推理，消耗更多时间与积分",
        "max" to "最大思考预算，适合高难度复杂问题",
    )

    @Composable
    private fun ThinkingLevelControl(current: String?, onOpen: () -> Unit) {
        val title = L10n.text("modelPicker.params.effort", languageStore.language)
        val value = t(remoteThinkingLevelLabel(current ?: "off"))
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clickable(role = Role.Button, onClick = onOpen)
            .padding(vertical = 8.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(title, Modifier.weight(1f), style = LobsterTypography.Body)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(value, style = LobsterTypography.Body, color = MaterialTheme.colorScheme.onSurfaceVariant)
                LobsterIcon(LobsterIconName.ChevronsUpDown, 11.5.dp, tint = supportingIconColor())
            }
        }
    }

    @Composable
    private fun ThinkingLevelMenu(
        model: RemoteModelCatalogItem,
        current: String?,
        expanded: Boolean,
        onDismiss: () -> Unit,
        onSelect: (String) -> Unit,
    ) {
        val width = if (LocalConfiguration.current.smallestScreenWidthDp >= 600) 250.dp else 240.dp
        val options = model.enabledThinkingOptions
        val heights = remember(options) { mutableStateMapOf<String, Int>() }
        val selectedIndex = options.indexOf(current).coerceAtLeast(0)
        val center = with(LocalDensity.current) {
            fun height(index: Int) = heights[options[index]] ?: 48.dp.roundToPx()
            8.dp.roundToPx() + (0 until selectedIndex).sumOf { height(it) } + height(selectedIndex) / 2
        }
        LobsterActionMenu(expanded, onDismiss, Modifier.width(width),
            positionProvider = deviceMenuPosition(selectionCenter = center)) {
            options.forEach { option ->
                val name = t(remoteThinkingLevelLabel(option))
                val label = if (option == model.defaultThinking) t("%@（默认）").replace("%@", name) else name
                DropdownMenuItem(text = {
                    Column {
                        Text(label, style = LobsterTypography.Body)
                        thinkingOptionDescriptions[option]?.let { Text(t(it), style = LobsterTypography.Caption,
                            color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                }, trailingIcon = { if (current == option) LobsterIcon(LobsterIconName.Check, 16.dp) },
                    modifier = Modifier.onSizeChanged { heights[option] = it.height }
                        .semantics { selected = current == option },
                    onClick = { onSelect(option); onDismiss() })
            }
        }
    }

    @Composable
    private fun AttachmentPreview(attachment: HomeAttachment, remove: () -> Unit) {
        val dark = isLobsterInDarkTheme()
        val shape = RoundedCornerShape(12.dp)
        val bitmap = attachment.previewBitmap?.takeIf { attachment.isImage }
        Box {
            if (bitmap != null) {
                Image(
                    bitmap = bitmap.asImageBitmap(),
                    contentDescription = attachment.label,
                    modifier = Modifier.size(64.dp).clip(shape)
                        .background(MaterialTheme.colorScheme.surfaceVariant),
                    contentScale = ContentScale.Crop,
                )
            } else {
                val extension = attachment.label.substringAfterLast('.', "").lowercase()
                val fileIcon = when (extension) {
                    "xls", "xlsx", "csv" -> LobsterIconName.Table
                    "ppt", "pptx" -> LobsterIconName.Presentation
                    "zip", "rar", "7z" -> LobsterIconName.Archive
                    "mp3", "m4a", "wav" -> LobsterIconName.Waveform
                    "mp4", "mov", "webm", "m4v" -> LobsterIconName.Video
                    else -> LobsterIconName.DocumentFilled
                }
                val fileColor = when (extension) {
                    "pdf" -> if (dark) LobsterColors.DarkFilePdf else LobsterColors.FilePdf
                    "xls", "xlsx", "csv" -> if (dark) LobsterColors.DarkFileTable else LobsterColors.FileTable
                    "ppt", "pptx" -> if (dark) LobsterColors.DarkFilePresentation else LobsterColors.FilePresentation
                    else -> if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
                }
                val fill = if (dark) LobsterColors.DarkComposerAttachmentSurface else LobsterColors.ComposerAttachmentSurface
                Row(
                    Modifier.heightIn(min = 48.dp).background(fill, shape)
                        .padding(start = 12.dp, end = 44.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    LobsterIcon(fileIcon, 20.dp, tint = fileColor)
                    ArtifactTitle(attachment.label, Modifier.widthIn(max = 176.dp), points = 14f)
                }
            }
            IconButton(
                onClick = remove,
                modifier = Modifier.align(if (bitmap != null) Alignment.TopEnd else Alignment.CenterEnd).size(44.dp),
            ) {
                val label = t("删除") + " " + attachment.label
                if (bitmap != null) {
                    Box(Modifier.fillMaxSize().padding(5.dp), contentAlignment = Alignment.TopEnd) {
                        Box(Modifier.size(20.dp).background(Color.Black.copy(alpha = .55f), CircleShape),
                            contentAlignment = Alignment.Center) {
                            LobsterIcon(LobsterIconName.Close, 14.dp, contentDescription = label, tint = Color.White)
                        }
                    }
                } else {
                    LobsterIcon(LobsterIconName.Close, 16.dp, contentDescription = label, tint = supportingIconColor())
                }
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun AttachmentMenuSheet(
        onDismiss: () -> Unit,
        onCamera: () -> Unit,
        onAlbum: () -> Unit,
        onFile: () -> Unit,
        showFiles: Boolean = true,
        onSchedule: (() -> Unit)? = null,
        initialSkills: Boolean = false,
        skillOptions: List<CloudSkill> = emptyList(),
        selectedSkills: Set<CloudSkill> = emptySet(),
        skillsEditable: Boolean = false,
        onSelectSkill: (CloudSkill) -> Unit = {},
    ) {
        var showSkills by remember { mutableStateOf(initialSkills || !showFiles) }
        val inSkillList = showSkills && skillOptions.isNotEmpty()
        val largeText = LocalConfiguration.current.fontScale >= 1.5f
        // Keep the activity window as the backdrop when the menu opens its own dialog window.
        val backdropHost = androidx.compose.ui.platform.LocalView.current
        LobsterFullScreenDialog(onDismissRequest = onDismiss, revealBehind = true) {
            // Anchor the menu to the screen while the composer keyboard closes.
            val menuInsets = WindowInsets.systemBars.union(WindowInsets.displayCutout)
            Box(Modifier.fillMaxSize().windowInsetsPadding(menuInsets), contentAlignment = Alignment.BottomCenter) {
                Box(Modifier.matchParentSize().pointerInput(onDismiss) { detectTapGestures { onDismiss() } }
                    .pointerInput(onDismiss) { detectDragGestures(onDragStart = { onDismiss() }) { _, _ -> } })
                Box(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 14.dp)) {
                    val menuShape = HomePanelShape(28.dp)
                    val dark = isLobsterInDarkTheme()
                    val rim = if (dark) LobsterColors.DarkModalBorder else LobsterColors.ModalBorder
                    Surface(modifier = Modifier.width(if (inSkillList) 292.dp else if (largeText) 300.dp else 252.dp)
                        .homeSoftShadow(28.dp, Color.Black.copy(alpha = if (dark) .34f else .08f), 20.dp, 8.dp)
                        .homePanelBorder(menuShape, .5.dp, rim)
                        .clip(menuShape).menuMaterial(backdropHost, dark),
                        shape = menuShape, color = Color.Transparent) {
                        if (inSkillList) {
                            Column {
                                val showsBack = showFiles && !initialSkills
                                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
                                    horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    if (showsBack) IconButton(onClick = { showSkills = false }, modifier = Modifier.size(32.dp)) {
                                        LobsterIcon(LobsterIconName.ChevronLeft, 14.dp, contentDescription = t("返回"))
                                    }
                                    Text(t("技能"), Modifier.weight(1f).padding(start = if (showsBack) 0.dp else 6.dp)
                                        .semantics { heading() }, style = LobsterTypography.CardTitle)
                                    Text(t("完成"), Modifier.homeClickable(onClick = onDismiss).heightIn(min = 40.dp)
                                        .wrapContentHeight(Alignment.CenterVertically).padding(horizontal = 10.dp),
                                        style = LobsterTypography.SecondaryBody.copy(fontWeight = FontWeight.SemiBold))
                                }
                                HorizontalDivider(Modifier.padding(horizontal = 14.dp), thickness = .5.dp)
                                Spacer(Modifier.height(6.dp))
                                CloudSkillList(skillOptions, selectedSkills, skillsEditable, onSelectSkill)
                                Spacer(Modifier.height(10.dp))
                            }
                        } else {
                            Column(Modifier.padding(horizontal = 10.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (showFiles) {
                                    AttachmentActionRow(t("相机"), LobsterIconName.Camera) { AppAnalytics.record(RLogAction.FILE, "operation" to "pick", "page" to RLogContract.page(screen.name), "resource_source" to "camera"); onCamera() }
                                    AttachmentActionRow(t("照片与视频"), LobsterIconName.AttachmentPhoto) { AppAnalytics.record(RLogAction.FILE, "operation" to "pick", "page" to RLogContract.page(screen.name), "resource_source" to "photo"); onAlbum() }
                                    AttachmentActionRow(t("文件"), LobsterIconName.Paperclip) { AppAnalytics.record(RLogAction.FILE, "operation" to "pick", "page" to RLogContract.page(screen.name), "resource_source" to "file"); onFile() }
                                }
                                if (onSchedule != null) AttachmentActionRow(scheduleTitle, LobsterIconName.ActivitySchedule, onClick = onSchedule)
                                if (skillOptions.isNotEmpty()) AttachmentActionRow(t("技能"), LobsterIconName.AttachmentSkill, skillsEditable, true, selectedSkills.size) { showSkills = true }
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun AttachmentActionRow(title: String, icon: LobsterIconName, enabled: Boolean = true,
        opensList: Boolean = false, count: Int = 0, onClick: () -> Unit) {
        val dark = isLobsterInDarkTheme()
        val accent = MaterialTheme.colorScheme.primary
        val badge = if (count > 0) accent.copy(alpha = .12f) else if (dark) Color.White.copy(alpha = .10f)
            else Color.Black.copy(alpha = .055f)
        Row(Modifier.fillMaxWidth().alpha(if (enabled) 1f else .45f).clip(HomePanelShape(18.dp)).clickable(enabled = enabled, onClick = onClick)
            .heightIn(min = 52.dp).padding(horizontal = 10.dp, vertical = 7.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Box(Modifier.size(38.dp).background(badge, CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(icon, 17.dp, tint = if (count > 0) accent else MaterialTheme.colorScheme.onSurface)
            }
            Text(title, Modifier.weight(1f), style = LobsterTypography.Body,
                maxLines = if (!opensList && LocalConfiguration.current.fontScale >= 1.5f) 2 else 1, overflow = TextOverflow.Ellipsis)
            if (count > 0) Text(count.toString(), Modifier.background(accent.copy(alpha = .12f),
                CircleShape).padding(horizontal = 7.dp, vertical = 2.dp), color = accent, style = LobsterTypography.Caption)
            if (opensList) LobsterIcon(LobsterIconName.ChevronRight, 12.5.dp,
                tint = if (dark) LobsterColors.DarkTertiaryText else LobsterColors.TertiaryText)
        }
    }

    @Composable
    private fun rememberAlbumImporter(
        targetKey: String,
        isCurrent: () -> Boolean,
        imageCount: () -> Int,
        remainingFileSlots: () -> Int = { Int.MAX_VALUE },
        cloudInput: Boolean = false,
        add: suspend (List<HomeAttachment>) -> Int,
        report: (String) -> Unit,
    ): (List<Uri>) -> Unit {
        val scope = rememberCoroutineScope()
        var job by remember(targetKey) { mutableStateOf<Job?>(null) }
        var importing by remember(targetKey) { mutableStateOf(false) }
        var importRequest by remember(targetKey) { mutableStateOf(UUID.randomUUID()) }
        DisposableEffect(targetKey) { onDispose { job?.cancel() } }
        fun cancel() { importRequest = UUID.randomUUID(); job?.cancel(); importing = false }
        if (importing) {
            LobsterAlertDialog(
                onDismissRequest = { cancel() },
                title = { Text(t("正在导入照片与视频"), style = LobsterTypography.NavigationTitle) },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        Text(t("正在读取所选内容，云端内容可能需要下载。可取消后重新选择。"),
                            style = LobsterTypography.SecondaryBody)
                    }
                },
                confirmButton = { LobsterPrimaryButton(onClick = { cancel() }) { Text(t("取消")) } },
            )
        }
        return { uris ->
            if (uris.isNotEmpty() && isCurrent() && !importing) {
                val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "add", "page" to RLogContract.page(screen.name), "resource_source" to "photo")
                importing = true
                val request = UUID.randomUUID()
                importRequest = request
                job = scope.launch {
                    try {
                        val ready = mutableListOf<HomeAttachment>()
                        var failures = 0
                        var imageLimit = false
                        val selection = AlbumMediaPolicy.selection(uris)
                        for (uri in selection.items) {
                            ensureActive()
                            val item = try {
                                kotlinx.coroutines.withTimeoutOrNull(120_000) {
                                    val cancellation = android.os.CancellationSignal()
                                    AlbumReadOperation.read(onCancel = { cancellation.cancel() }) {
                                        albumAttachment(uri, cancellation, cloudInput)
                                    }
                                }
                            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                                throw cancelled
                            } catch (_: Exception) { null }
                            if (item == null) failures++
                            else if (item.isImage && imageCount() + ready.count { it.isImage } >= 10) imageLimit = true
                            else ready.add(item)
                        }
                        ensureActive()
                        if (isCurrent() && importRequest == request) {
                            // Recheck the image limit against the current draft before committing the batch.
                            val batch = AlbumMediaPolicy.selection(ready, remainingFileSlots())
                            var availableImages = (10 - imageCount()).coerceAtLeast(0)
                            val selected = batch.items.filter { item ->
                                when {
                                    !item.isImage -> true
                                    availableImages > 0 -> { availableImages--; true }
                                    else -> { imageLimit = true; false }
                                }
                            }
                            val accepted = add(selected)
                            analytics.record("end", when { accepted == 0 -> "failed"; failures > 0 || imageLimit || selection.truncated || batch.truncated -> "partial"; else -> "success" }, "attachment_count" to accepted)
                            val notices = mutableListOf<String>()
                            if (failures > 0) notices += t(if (cloudInput) "无法读取所选附件，请重新选择。" else if (ready.isEmpty()) "所选内容未能导入，请检查网络、读取权限及单个附件不超过 64 MB 后重试。"
                                else "部分内容未能导入，成功的内容已保留。请检查网络、读取权限及单个附件不超过 64 MB 后重试。")
                            if (batch.truncated) notices += t("附件数量已达上限，超出的附件未添加。")
                            if (imageLimit) notices += t("最多可添加 10 张图片")
                            if (selection.truncated) notices += t("每次最多可选择 10 项，超出部分未添加。")
                            if (notices.isNotEmpty()) report(notices.joinToString("\n"))
                        }
                    } finally { if (importRequest == request) importing = false }
                }
            }
        }
    }

    /** Reads metadata/thumbnail only. Video bytes stay in the provider until existing upload staging. */
    private fun albumAttachment(uri: Uri, cancellation: android.os.CancellationSignal, cloudInput: Boolean): HomeAttachment {
        val metadata = runCatching { contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null, cancellation)?.use { cursor ->
            if (!cursor.moveToFirst()) return@use null
            val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
            val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
            val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else null
            name to size
        } }.getOrNull()
        cancellation.throwIfCanceled()
        val video = DownloadedVideo.verify(this, uri, metadata?.first.orEmpty())
        val name = video ?: metadata?.first.orEmpty()
        val mime = video?.let(DownloadedVideo::mime) ?: AlbumMediaPolicy.mimeType(runCatching { contentResolver.getType(uri) }.getOrNull(), name)
        return when (AlbumMediaPolicy.kind(mime)) {
            AlbumMediaPolicy.Kind.IMAGE -> {
                // A provider may support image decoding but not thumbnails. Keep the original
                // image path: upload still decodes/scales it rather than enforcing raw-video limits.
                check(contentResolver.openAssetFileDescriptor(uri, "r", cancellation)?.use { asset ->
                    asset.createInputStream().use { it.read() >= 0 }
                } == true)
                val preview = loadImagePreview(uri, cancellation)
                cancellation.throwIfCanceled()
                HomeAttachment(UUID.randomUUID().toString(), "图片", true, uri, preview,
                    draftFile = if (cloudInput) null else RemoteDraftFile(cacheDir))
            }
            AlbumMediaPolicy.Kind.VIDEO -> {
                if (!cloudInput) check(AlbumMediaPolicy.validSize(metadata?.second))
                // Validate access without allocating the video in memory during selection.
                check(contentResolver.openAssetFileDescriptor(uri, "r", cancellation)?.use { asset ->
                    asset.createInputStream().use { it.read() >= 0 }
                } == true)
                HomeAttachment(UUID.randomUUID().toString(), AlbumMediaPolicy.videoName(name, mime),
                    false, uri, originalMimeType = mime, cloudMetadata = metadata?.second?.takeIf { it > 0 }?.let { AlbumMediaPolicy.videoName(name, mime) to it },
                    draftFile = if (cloudInput) null else RemoteDraftFile(cacheDir))
            }
            null -> error("Unsupported media")
        }
    }

    private fun loadImagePreview(uri: Uri, cancellation: android.os.CancellationSignal? = null): Bitmap? = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            contentResolver.loadThumbnail(uri, android.util.Size(512, 512), cancellation)
        } else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            var sample = 1
            while (bounds.outWidth / sample > 512 || bounds.outHeight / sample > 512) sample *= 2
            contentResolver.openInputStream(uri)?.use {
                BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
            }
        }
    }.getOrNull()

    private fun createCameraOutputUri(): Uri {
        val directory = File(cacheDir, "camera-attachments").apply { mkdirs() }
        val file = File.createTempFile("camera-", ".jpg", directory)
        return FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
    }

    private fun clearHomeAttachments() {
        attachments.forEach(::releaseAttachment)
        attachments.clear()
    }

    private fun releaseAttachment(attachment: HomeAttachment) {
        attachment.draftFile?.close()
        if (attachment.temporary) attachment.uri?.let(::deleteTemporaryAttachment)
    }

    private fun deleteTemporaryAttachment(uri: Uri) {
        runCatching { contentResolver.delete(uri, null, null) }
    }

    private suspend fun acceptPickedFiles(items: List<HomeAttachment>, destination: String): Int {
        if (items.isEmpty() || composerDestination() != destination) return 0
        val ws = workspace.takeIf { inCloud }
        if (ws == null) {
            composerFiles.addAll(items)
            return items.size
        }
        val followup = screen == Screen.CLOUD_DETAIL
        cloudFileChecks++
        try {
            return fileCheckLock.withLock {
                if (workspace !== ws || composerDestination() != destination) return@withLock 0
                val before = cloudFiles.toList()
                val limit = ws.fileByteLimit(followup)
                val measured = withContext(Dispatchers.IO) {
                    (before + items).associate { item ->
                        item.id to (item.cloudMetadata ?: stageCloudAttachment(item, limit).use { it.fileName to it.size })
                    }
                }
                if (workspace !== ws || composerDestination() != destination) return@withLock 0
                val policy = checkNotNull(ws.inputPolicy(followup)) { "附件数量或大小超过限制" }
                require(cloudFiles.size + items.size <= policy.getInt("maxInputFiles")) { "附件数量或大小超过限制" }
                var total = 0L
                for (item in cloudFiles + items) {
                    val (name, bytes) = measured[item.id] ?: error("当前输入已变化")
                    total = policy.validateCloudFile(name, bytes, total)
                }
                cloudFiles.addAll(items.map { it.copy(cloudMetadata = measured.getValue(it.id)) })
                items.size
            }
        } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
        catch (error: Exception) {
            if (workspace === ws && composerDestination() == destination) {
                val message = error.message ?: "无法读取所选附件，请重新选择。"
                if (followup) toast(message) else showHomeAlert(t("无法添加附件"), t(message))
            }
            return 0
        } finally { cloudFileChecks-- }
    }

    @Composable
    private fun rememberDesktopDocumentImport(
        destination: String, page: String, isCurrent: () -> Boolean, maxFileBytes: Int?,
        add: (HomeAttachment) -> Unit, report: (String) -> Unit,
    ): Pair<Boolean, (Uri) -> Unit> {
        val scope = rememberCoroutineScope()
        var job by remember(destination) { mutableStateOf<Job?>(null) }
        DisposableEffect(destination) { onDispose { job?.cancel() } }
        if (job != null) {
            var showProgress by remember { mutableStateOf(false) }
            LaunchedEffect(job) { delay(350); showProgress = true }
            if (showProgress) LobsterAlertDialog(
                onDismissRequest = { job?.cancel() },
                title = { Text(t("正在读取附件…")) },
                text = { Text(t("正在读取所选内容，云端内容可能需要下载。可取消后重新选择。")) },
                confirmButton = { LobsterPrimaryButton(onClick = { job?.cancel() }) { Text(t("取消")) } },
            )
        }
        return (job != null) to { uri ->
            if (job == null && isCurrent()) {
                val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "add", "page" to page, "resource_source" to "file")
                job = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
                    val draft = RemoteDraftFile(cacheDir)
                    var accepted = false
                    try {
                        val item = kotlinx.coroutines.withTimeoutOrNull(120_000) {
                            val signal = android.os.CancellationSignal()
                            AlbumReadOperation.read(onCancel = { signal.cancel() }) {
                                fileAttachment(uri, draft, signal, maxFileBytes)
                            }
                        } ?: error("Document import timed out")
                        ensureActive()
                        if (!isDestroyed && isCurrent()) {
                            add(item)
                            accepted = true
                        }
                        analytics.record("end", if (accepted) "success" else "cancelled", "attachment_count" to if (accepted) 1 else 0)
                    } catch (cancelled: kotlinx.coroutines.CancellationException) {
                        analytics.record("end", "cancelled", "attachment_count" to 0)
                        throw cancelled
                    } catch (error: Exception) {
                        analytics.record("end", "failed", "attachment_count" to 0)
                        if (!isDestroyed && isCurrent()) report(t(if (error is RemoteDraftFile.TooLarge)
                            "单个附件大小超过当前客户端允许的上限。" else "无法读取所选附件，请重新选择。"))
                    } finally {
                        if (!accepted) draft.close()
                        job = null
                    }
                }
                job?.start()
            }
        }
    }

    private fun fileAttachment(uri: Uri, draft: RemoteDraftFile? = null,
        signal: android.os.CancellationSignal? = null, maxFileBytes: Int? = null): HomeAttachment {
        val metadata = runCatching {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null, signal)?.use { cursor ->
                if (!cursor.moveToFirst()) return@use null
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                val name = if (nameIndex >= 0) cursor.getString(nameIndex) else null
                val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex) else null
                name to size
            }
        }.getOrNull()
        val video = metadata?.first?.let { DownloadedVideo.verify(this, uri, it) }
        if (draft != null) {
            signal?.throwIfCanceled()
            val name = video ?: metadata?.first?.takeIf { it.isNotBlank() }?.take(180) ?: "文件"
            val mime = video?.let(DownloadedVideo::mime) ?: runCatching { contentResolver.getType(uri) }.getOrNull()
                ?: mimeTypeForName(name)
            val asset = checkNotNull(contentResolver.openAssetFileDescriptor(uri, "r", signal))
            asset.use { it.createInputStream().use { input -> draft.importDocument(name, mime, input, maxFileBytes) } }
            return HomeAttachment(UUID.randomUUID().toString(), video ?: name.take(80), false, draftFile = draft)
        }
        if (video != null) return HomeAttachment(UUID.randomUUID().toString(), video, false, uri,
            originalMimeType = DownloadedVideo.mime(video), cloudMetadata = metadata.second?.let { video to it })
        return HomeAttachment(UUID.randomUUID().toString(), metadata?.first?.take(80) ?: "文件", false, uri,
            cloudMetadata = metadata?.first?.take(180)?.let { name -> metadata.second?.takeIf { it > 0 }?.let { name to it } })
    }

    private fun showHomeAlert(title: String, message: String) {
        homeAlertTitle = title
        homeAlertMessage = message
    }

    private fun dismissHomeAlert() {
        homeAlertTitle = null
        homeAlertMessage = null
    }

    private fun inputMetadataStatus(device: RemoteDesktop): String {
        val capabilities = remoteClient?.controlCapabilities
            ?: return "服务端能力仍在同步，请稍后重试。"
        if (capabilities.projectionVersion < 2) return "服务端当前使用 projection 1，暂不支持模型选择。"
        if (capabilities.modelSelection.not() || "input_schema_v2" !in capabilities.capabilities ||
            "model_selection_v1" !in capabilities.capabilities) {
            return "当前服务端环境尚未开启模型选择能力。"
        }
        if ("input_schema_v2" !in device.capabilities || "model_selection_v1" !in device.capabilities) {
            return "当前电脑尚未完成新版输入能力注册，请重启桌面客户端后重试。"
        }
        val input = homeOptions(device)?.metadata?.value?.input ?: return if (remoteHomeError == null) "正在同步模型能力…" else "模型能力同步失败，点击重试。"
        if (2 !in input.schemaVersions || !input.modelSelection) return "模型选择能力尚未生效，请刷新后重试。"
        if (!input.createSupported) return "当前电脑不支持此处选择模型。"
        if (!input.createAvailable) return "模型选择暂不可用，请确认电脑在线、Agent 和模型目录已同步。"
        return "模型目录仍在同步，请稍后重试。"
    }

    private fun refreshRemoteHome() {
        val owner = user ?: return
        val expectedConnectivityRevision = connectivityRevision
        if (!remoteSyncEnabled || remoteHomeLoading || remoteHomeSubmitting) return
        // A home read must not retire the connection used by an in-flight preparation/command.
        val reusableClient = remoteClient?.takeIf { it.isReady && it.hasDrawerOwner(owner.userId) }
        val reusableEpoch = reusableClient?.connectionEpoch
        val generation = ++remoteGeneration
        remoteHomeLoadingGeneration = generation
        val requestedDeviceId = selectedRemoteDeviceId
        val keepTarget = keepHomeTarget
        remoteHomeLoading = true
        remoteHomeError = null
        lifecycleScope.launch {
            val result = runCatching {
                val session = LoginGateway.currentSession(this@MainActivity)
                withContext(Dispatchers.IO) {
                    var client = reusableClient ?: RemoteDevicesClient(this@MainActivity)
                    val snapshot = if (reusableClient != null) {
                        try { client.devicesWithAutoAccess(remoteAutoAccessSuppressedDeviceIds) }
                        catch (error: RemoteApiException) {
                            if (error.httpStatus != 401) throw error
                            // Genuine credential expiry still re-registers, as a fresh home bootstrap did.
                            client = RemoteDevicesClient(this@MainActivity)
                            client.load(owner, session, remoteAutoAccessSuppressedDeviceIds)
                        }
                    } else client.load(owner, session, remoteAutoAccessSuppressedDeviceIds)
                    val deviceId = RemoteDeviceSelection.homeTarget(requestedDeviceId, snapshot.items, keepTarget)
                    Triple(snapshot, client, deviceId)
                }
            }
            if (generation != remoteGeneration || user?.userId != owner.userId ||
                connectivityRevision != expectedConnectivityRevision ||
                (reusableClient != null && (remoteClient !== reusableClient || reusableClient.connectionEpoch != reusableEpoch))) {
                if (remoteHomeLoadingGeneration == generation) remoteHomeLoading = false
                if (connectivityRevision != expectedConnectivityRevision && networkAvailable &&
                    user?.userId == owner.userId && screen == Screen.HOME) {
                    Log.i("LobsterNetwork", "Home read reply ignored reason=connectivity_changed; refreshing")
                    refreshRemoteHome()
                }
                return@launch
            }
            remoteHomeLoading = false
            result.onSuccess { (snapshot, client, requestedTarget) ->
                remoteControlStateStale = false
                // Publish history and presence before optional Agent/model reads complete.
                val deviceId = if (keepHomeTarget && requestedDeviceId != null) requestedDeviceId else requestedTarget
                val target = snapshot.items.firstOrNull { it.id == deviceId && it.hasReadAccess }
                val metadata = remoteHomeMetadata.takeIf {
                    target?.metadataVersion != null && selectedRemoteDeviceId == deviceId && client === remoteClient &&
                        target.metadataVersion == selectedHomeDevice?.metadataVersion
                }
                if (installRemoteClient(client)) activateRemoteRealtime(client)
                else ensureDeletionInbox(client)
                publishRemoteDevices(snapshot)
                resetHomeAgentForComputerSwitch(owner.userId, selectedRemoteDeviceId, deviceId)
                selectedRemoteDeviceId = deviceId
                remoteHomeMetadata = metadata
                if (deviceId != null) restoreHomeSelections(owner.userId, deviceId, metadata)
                if (target != null) refreshSelectedHomeMetadata()
                deviceId?.let { id ->
                    val name = snapshot.items.firstOrNull { it.id == id }?.displayName
                    preferredRemoteDeviceName = name
                    savePreferredRemoteDevice(owner.userId, id, name)
                }
            }.onFailure {
                remoteControlStateStale = true
                remoteHomeError = RemoteCommandMessages.forError(it)
            }
            // Keep catalog refresh independent of optional home model metadata.
            // Both requests share remoteGeneration, so schedule after home finishes.
            Log.i("LobsterRenderer", "Home bootstrap completed success=${result.isSuccess}; scheduling recent sessions")
            scheduleRemoteRealtimeRefresh(sessions = true)
        }
    }

    // Catalogue refreshes use remoteGeneration; only explicit cancellation/account changes
    // invalidate a create operation. Keep this separate throughout preparation and sending.
    private fun isCurrentHomeSubmission(generation: Int, ownerId: String): Boolean =
        generation == remoteHomeSubmissionGeneration && user?.userId == ownerId

    @Composable
    private fun ConversationMenu(canDeleteSession: Boolean, onDismiss: () -> Unit, onFiles: () -> Unit,
        canShowFiles: Boolean = true, onDelete: () -> Unit) {
        val density = LocalDensity.current
        Popup(
            alignment = Alignment.TopEnd,
            offset = with(density) { IntOffset((-4).dp.roundToPx(), 56.dp.roundToPx()) },
            onDismissRequest = onDismiss,
            properties = PopupProperties(focusable = true),
        ) {
            val menuBorder = if (isLobsterInDarkTheme()) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
            RemoteSessionMenuSurface(Modifier.width(188.dp)) {
                    Column {
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 50.dp).alpha(if (canShowFiles) 1f else .38f).clickable(enabled = canShowFiles) {
                                onDismiss(); onFiles()
                            }.padding(horizontal = 17.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Box(Modifier.width(24.dp), contentAlignment = Alignment.Center) {
                                LobsterIcon(LobsterIconName.DesktopFolder, 19.dp)
                            }
                            Text(t("全部产物"), style = LobsterTypography.ButtonLabel)
                        }
                        HorizontalDivider(color = menuBorder)
                        RemoteSessionDeleteMenuRow(canDeleteSession) {
                            onDismiss(); onDelete()
                        }
                    }
            }
        }
    }

    @Composable
    private fun showConversationReturnButton(sessionId: String, list: LazyListState, userScrolled: Boolean, pinned: Boolean,
                                             trailingSpacer: Dp? = null): Boolean {
        val density = LocalDensity.current
        var visible by remember(sessionId) { mutableStateOf(false) }
        LaunchedEffect(sessionId, list, userScrolled, pinned, density) {
            snapshotFlow {
                val layout = list.layoutInfo
                val last = layout.visibleItemsInfo.lastOrNull()
                val threshold = with(density) { (if (visible) 40.dp else 80.dp).roundToPx() }
                val near = RemoteConversationScrollPolicy.isNearBottom(layout.totalItemsCount, last?.index, last?.offset ?: 0,
                    last?.size ?: 0, layout.viewportEndOffset, threshold,
                    trailingSpacer?.let { with(density) { it.roundToPx() } + layout.mainAxisItemSpacing },
                    if (trailingSpacer != null) layout.afterContentPadding else 0)
                RemoteConversationScrollPolicy.showsButton(userScrolled, pinned, near)
            }.collect { visible = it }
        }
        return visible
    }

    @Composable
    private fun ConversationBottomButton(modifier: Modifier, onClick: () -> Unit) {
        val haptic = androidx.compose.ui.platform.LocalView.current
        IconButton(onClick = {
            LobsterHaptics.play(haptic, LobsterHaptics.Event.SelectionChanged)
            onClick()
        }, modifier = modifier.padding(bottom = 4.dp).size(48.dp)) {
            val dark = isLobsterInDarkTheme()
            val fill = if (dark) Color(0xFF1E222E) else Color.White
            val rim = if (dark) Color.White.copy(alpha = .14f) else Color(0xFF0F172A).copy(alpha = .12f)
            Box(Modifier.size(36.dp)
                .background(fill, CircleShape).border(.75.dp, rim, CircleShape),
                contentAlignment = Alignment.Center) {
                LobsterIcon(LobsterIconName.ArrowUp, 21.dp, Modifier.graphicsLayer(rotationZ = 180f),
                    tint = if (dark) LobsterColors.DarkPrimaryText else LobsterColors.PrimaryText,
                    contentDescription = t("滚动到底部"))
            }
        }
    }

    private var dictatedDraft = java.lang.ref.WeakReference<String>(null)
    private var dictatedDestination: String? = null

    private fun inputDestination() = if (screen == Screen.SESSION_DETAIL)
        "${AppConfiguration.environment.name}:${user?.ownerId}:${selectedSession?.id}" else composerDestination()

    private fun trackDictatedEdit(previous: String, value: String) {
        if (dictatedDraft.get() === previous && dictatedDestination == inputDestination()) {
            dictatedDraft = java.lang.ref.WeakReference(value.takeIf { it.isNotEmpty() })
        }
    }

    private fun beginSubmit(page: String, state: String, value: String, count: Int) = AppAnalytics.begin(
        RLogAction.INPUT, "operation" to "submit", "page" to page, "conversation_state" to state,
        "input_mode" to if (dictatedDraft.get() === value && dictatedDestination == inputDestination()) "voice" else "text",
        "attachment_count" to count)

    private fun AnalyticsOperation.blocked(reason: String) = record("local_result", "blocked", "reason_code" to reason)

    private fun beginScheduleChat(ws: CloudWorkspace, text: String) {
        if (workspace !== ws || !readForeground || screen !in setOf(Screen.HOME, Screen.SCHEDULES)) return
        if (cloudSubmitting || remoteHomeSubmitting || cloudFileChecks != 0 || !ws.skillSelectionEditable) {
            toast(scheduleText("请等待当前任务发送完成", "Wait for the current message to finish sending"))
            return
        }
        cancelVoiceInput()
        if (ws.supportsScheduleAgent) {
            if (!ws.beginScheduleChat(text)) {
                toast(scheduleText("暂时无法新建云端任务", "Cloud task creation is unavailable"))
                return
            }
            cloudFileGeneration++
            screen = Screen.HOME
        } else if (ws.caps.offersSchedules) {
            ws.openScheduleList(seed = text)
            screen = Screen.SCHEDULES
        }
    }

    private fun sendCloudInput() {
        val ws = workspace ?: return
        val origin = screen
        val id = if (origin == Screen.CLOUD_DETAIL) ws.taskId ?: return else null
        val tagged = scheduleTagged
        val draftText = composerDraft
        val files = if (tagged) emptyList() else cloudFiles.toList()
        val analytics = beginSubmit(if (id == null) "cloud_new" else "cloud_followup",
            if (id == null) "new" else "continue", draftText, files.size)
        if (tagged && (!ws.supportsScheduleAgent || ws.creationMode != "standard")) return analytics.blocked("unavailable")
        if (cloudFileChecks > 0 || cloudSubmitting || ws.writing) return analytics.blocked("busy")
        if (id == null && !ws.canCreate) {
            analytics.blocked("model_unavailable")
            if (ws.canChooseCreationModel) {
                recordNavigation("model_picker", "cloud_new")
                showHomeModelPicker = true
            }
            return
        }
        if (id != null && !ws.canContinue) return analytics.blocked("unavailable")
        if (draftText.isBlank() && files.isEmpty()) return analytics.blocked("empty_input")
        val text = if (tagged) scheduleTaggedPrompt(draftText) else draftText
        val attribution = AndroidAttribution.taskAttribution(this, user?.ownerId)
        analytics.record("dispatch", "started")
        ws.rejection = null
        val generation = cloudFileGeneration
        cloudSubmitting = true
        lifecycleScope.launch {
            try {
                if (generation != cloudFileGeneration || workspace !== ws || screen != origin ||
                    tagged && (ws.scheduleDraft != draftText || !ws.supportsScheduleAgent)) return@launch analytics.blocked("target_changed")
                val byteLimit = ws.fileByteLimit(id != null)
                val target = ws.send(text, files.size, id, analytics, attribution) { index ->
                    withContext(Dispatchers.IO) { stageCloudAttachment(files[index], byteLimit) }
                }
                if (workspace === ws && screen == origin && cloudFileGeneration == generation) {
                    if (tagged) {
                        if (ws.scheduleDraft == draftText) ws.scheduleDraft = null
                    } else if (composerDraft == draftText) composerDraft = ""
                    for (file in files) if (cloudFiles.remove(file) && file.temporary) file.uri?.let(::deleteTemporaryAttachment)
                    if (id == null) openCloudTask(target, Screen.HOME)
                    else {
                        ws.scheduleNavigation.runTarget = null
                        ws.refresh(target)
                    }
                }
                ws.list()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) {
                if (workspace === ws && screen == origin && cloudFileGeneration == generation && (id == null || ws.taskId == id)) {
                    val modelChanged = e is CloudFailure && e.reason in setOf("CATALOG_CHANGED", "MODEL_NOT_READY", "MODEL_NOT_ALLOWED")
                    val taskChanged = id != null && e is CloudFailure && e.status == 409 && e.code in setOf(48014, 48016, 48021)
                    val admissionChanged = id == null && e is CloudFailure && e.reason in setOf("RELEASE_NOT_READY", "CLOUD_CONFIGURATION_MISSING", "ADMISSION_CLOSED")
                    if (e is CloudFailure && e.failure != null) ws.rejection = CloudWorkspace.Rejection(id, e)
                    else {
                        val hint = when {
                            modelChanged -> t("模型列表已更新，草稿已保留，请重新选择模型后发送。")
                            taskChanged && e is CloudFailure && e.code == 48021 -> t("可查看聊天记录，如需继续请新建任务")
                            admissionChanged || id == null && e is CloudFailure && e.reason == "STORAGE_NOT_READY" -> t("暂时无法新建云端任务")
                            else -> cloudError(e)
                        }
                        toast(hint)
                    }
                    if (modelChanged || taskChanged || admissionChanged) {
                        if (id == null) ws.discover(selectedHomeDevice != null) else try {
                            ws.refresh(id, refreshOptions = true)
                        } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
                        catch (refreshError: Exception) { toast(cloudError(refreshError)) }
                    }
                }
            }
            finally { if (workspace === ws) cloudSubmitting = false }
        }
    }

    private fun cloudError(e: Exception): String = when (e) {
        is CloudFailure -> e.message.orEmpty()
        is java.net.SocketTimeoutException -> "请求超时，请稍后重试"
        is java.net.UnknownHostException -> "网络连接失败，请检查网络"
        is CloudFileLimitException -> e.message.orEmpty()
        else -> e.message?.takeIf { it.firstOrNull()?.code in 0x3400..0x9fff } ?: "暂时无法完成操作，请稍后重试"
    }

    private fun deleteCloudListTask(ws: CloudWorkspace, row: JSONObject) {
        if (workspace !== ws || cloudSubmitting) return
        val id = row.getString("id")
        val environment = ws.api.environment
        val identity = ws.api.identity
        fun current() = workspace === ws && ws.api.environment == environment && ws.api.identity == identity
        lifecycleScope.launch {
            try {
                ws.deleteFromList(row)
                if (!current()) return@launch
                if (searchReturnCloudTask == id) searchReturnCloudTask = null
                if (screen == Screen.CLOUD_DETAIL && ws.taskId == id) back()
                ws.retire(id)
                ws.list()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) {
                if (current()) {
                    toast(if (e is CloudFailure && e.code == 48016) "任务仍在运行，请稍后再试。" else cloudError(e))
                    ws.list()
                }
            }
        }
    }

    private fun cloudCommand(kind: String, question: JSONObject? = null, answer: JSONObject? = null) {
        val ws = workspace ?: return
        val id = ws.taskId ?: return
        val target = (when (kind) { "cancel" -> ws.run; "answer" -> question; else -> ws.task }) ?: return
        if (ws.writing || cloudSubmitting) return
        lifecycleScope.launch {
            try {
                ws.command(kind, target, answer)
                if (workspace !== ws || ws.taskId != id) return@launch
                if (kind == "delete") {
                    if (searchReturnCloudTask == id) searchReturnCloudTask = null
                    if (screen == Screen.CLOUD_DETAIL) back()
                    ws.retire(id)
                } else ws.refresh(id)
                ws.list()
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (e: Exception) { if (workspace === ws && ws.taskId == id) toast(cloudError(e)) }
        }
    }

    @Composable
    private fun SessionHistoryScaffold(
        secondaryHeader: @Composable () -> Unit = {},
        content: @Composable (Modifier) -> Unit,
    ) {
        PageScaffold("会话历史", ::back, centered = true, headerHeight = 56.dp,
            containerColor = conversationPageSurface(), actions = { HistorySourceButton() }, secondaryHeader = secondaryHeader, content = content)
    }

    @Composable
    private fun HistorySourceButton() {
        val dark = isLobsterInDarkTheme()
        val fill = Brush.verticalGradient(if (dark) listOf(Color(0xFF1E222E), Color(0xFF181B25))
            else listOf(Color.White, Color(0xFFF9FAFC)))
        val rim = if (dark) Color.White.copy(alpha = .10f) else Color(0xFF0F172A).copy(alpha = .08f)
        if (workspace != null) IconButton(onClick = {
            if (historyCloud) prepareComputerHistory()
            historyCloud = !historyCloud
        }) {
            Box(Modifier.size(36.dp).background(fill, CircleShape).border(.5.dp, rim, CircleShape), contentAlignment = Alignment.Center) {
                LobsterIcon(if (historyCloud) LobsterIconName.Cloud else LobsterIconName.Computer, 20.dp,
                    contentDescription = t(if (historyCloud) "当前云端，切换到电脑" else "当前电脑，切换到云端"),
                    tint = MaterialTheme.colorScheme.onSurface)
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun CloudHistory() {
        val ws = workspace ?: return
        val scope = rememberCoroutineScope()
        val rows = ws.tasks
        var manual by remember { mutableStateOf(false) }
        val failed = ws.listError || ws.api.environment == null && !ws.discovering
        val retry: () -> Unit = {
            AppAnalytics.record(RLogAction.HISTORY, "operation" to "retry", "page" to "cloud_history")
            scope.launch {
                if (ws.api.environment == null) ws.discover(selectedHomeDevice != null)
                ws.retryList()
            }
        }
        LaunchedEffect(ws, networkAvailable, ws.discovering) { if (!ws.discovering && networkAvailable) ws.list() }
        SessionHistoryScaffold { modifier ->
            Column(modifier.fillMaxSize()) {
                LobsterPullToRefresh(manual, modifier = Modifier.fillMaxSize(), enabled = !ws.listBusy, onRefresh = {
                    scope.launch { manual = true; try { ws.list() } finally { manual = false } }
                }) {
                    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp,
                        top = LocalNavigationContentTop.current + 6.dp, bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        items(rows, key = { it.getString("id") }) { row ->
                            val session = row.cloudSummary()
                            RemoteSessionCard(session, completedUnread = false, cloud = true) {
                                openCloudTask(session.id, Screen.SESSIONS, "history")
                            }
                        }
                        if (rows.isEmpty() && ws.cursor == null) item {
                            Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) {
                                when {
                                    (ws.listBusy || ws.discovering) && !manual -> Row(
                                        horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                                        LobsterActivityIndicator()
                                        Text("正在同步会话…", color = catalogSecondaryText(), style = LobsterTypography.Body)
                                    }
                                    failed -> RemoteReadStateContent("暂时无法加载会话", "暂时无法加载云端任务，请重试",
                                        LobsterIconName.AlertCircle, retry = retry, retryEnabled = !ws.listBusy && !ws.discovering)
                                    else -> RemoteReadStateContent("暂无云端任务", "在首页发起对话后，云端任务会显示在这里", LobsterIconName.Messages)
                                }
                            }
                        } else if (failed) item {
                            TextButton(onClick = retry, enabled = !ws.listBusy, modifier = Modifier.fillMaxWidth()) {
                                LobsterIcon(LobsterIconName.Refresh, 14.dp)
                                Spacer(Modifier.width(7.dp))
                                Text("加载失败，点击重试", style = LobsterTypography.Body)
                            }
                        } else if (ws.cursor != null && !manual) item {
                            LaunchedEffect(ws.cursor, ws.listBusy) { if (!ws.listBusy) scope.launch { ws.list(more = true) } }
                            Box(Modifier.fillMaxWidth().padding(vertical = 10.dp), contentAlignment = Alignment.Center) { LobsterActivityIndicator() }
                        }
                    }
                }
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun ModelSearchEmpty(clear: () -> Unit) {
        Column(Modifier.fillMaxWidth().padding(vertical = 16.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            LobsterIcon(LobsterIconName.Search, 24.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(t("没有找到匹配的模型"), style = LobsterTypography.CardTitle)
            Text(t("试试其他模型名称或厂商关键词"), style = LobsterTypography.SecondaryBody)
            TextButton(onClick = clear) { Text(t("清除搜索")) }
        }
    }

    @Composable
    private fun ModelSearchField(query: String, change: (String) -> Unit) {
        val ink = MaterialTheme.colorScheme.onSurface
        val hint = t("搜索模型…")
        BasicTextField(query, change, singleLine = true,
            textStyle = LobsterTypography.Body.copy(color = ink),
            cursorBrush = androidx.compose.ui.graphics.SolidColor(ink),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp)
                .background(MaterialTheme.colorScheme.surface, CircleShape)
                .border(.5.dp, modalBorderColor(), CircleShape)
                .heightIn(min = 44.dp).semantics { contentDescription = hint },
            decorationBox = { editor ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    LobsterIcon(LobsterIconName.Search, 16.dp)
                    Box(Modifier.weight(1f)) {
                        if (query.isEmpty()) Text(hint, style = LobsterTypography.Body, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        editor()
                    }
                    if (query.isNotEmpty()) IconButton(onClick = { change("") }, modifier = Modifier.size(36.dp)) {
                        LobsterIcon(LobsterIconName.CloseCircleFilled, 16.dp, contentDescription = t("清除搜索"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            })
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun CloudModelSheet(ws: CloudWorkspace, followup: Boolean, onDismiss: () -> Unit) {
        val scope = rememberCoroutineScope()
        val choices = (if (followup) ws.options else ws.creationOptions).cloudPickerRows()
        val selected = if (followup) ws.selectedFollowModel else ws.model
        val pricing = rememberPickerPricing()
        var query by rememberSaveable(ws, followup) { mutableStateOf("") }
        val tokens = query.trim().split(Regex("\\s+")).filter(String::isNotEmpty)
        val selectedKey = selected?.field("modelRef")
        val groupCurrent = choices.none { it.field("presetId") != null }
        val models = choices.filter { model ->
            tokens.all { token -> listOfNotNull(model.field("displayName"), model.field("modelRef")).any { it.contains(token, ignoreCase = true) } }
        }.sortedByDescending { groupCurrent && tokens.isEmpty() && it.field("modelRef") == selectedKey }
        val haptic = androidx.compose.ui.platform.LocalView.current
        val largeModelText = LocalDensity.current.fontScale >= 1.5f
        val compactRows = LocalConfiguration.current.screenWidthDp < 400 && LocalDensity.current.fontScale <= 1.1f
        LobsterBottomSheet(onDismissRequest = onDismiss,
            modifier = Modifier.padding(start = 6.dp, end = 6.dp, bottom = 4.dp),
            shape = HomePanelShape(30.dp),
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = largeModelText),
            dragHandle = { Box(Modifier.fillMaxWidth().height(16.dp), contentAlignment = Alignment.Center) {
                Spacer(Modifier.size(36.dp, 4.dp).background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = .4f), CircleShape))
            } }) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp), contentAlignment = Alignment.Center) {
                Text(t("云端模型"), style = LobsterTypography.NavigationTitle)
                LobsterSheetCloseButton(t("关闭"), onDismiss, Modifier.align(Alignment.CenterStart))
                LobsterSheetIconButton(LobsterIconName.Refresh, t("刷新"), onClick = { scope.launch {
                    if (followup) ws.taskId?.let { runCatching { ws.refresh(it, refreshOptions = true) } } else ws.discover(selectedHomeDevice != null)
                } }, modifier = Modifier.align(Alignment.CenterEnd), enabled = !ws.discovering, progressing = ws.discovering)
            }
            val showsSearch = !followup && (choices.size >= 4 || query.isNotEmpty())
            if (showsSearch && !largeModelText) ModelSearchField(query, { query = it })
            LazyColumn(Modifier.fillMaxWidth().then(if (choices.isEmpty()) Modifier.heightIn(min = 160.dp) else Modifier.fillMaxHeight()), contentPadding = PaddingValues(horizontal = 16.dp, vertical = if (compactRows) 8.dp else 16.dp)) {
                if (!followup && ws.catalog != null && (ws.discoveryError || ws.creationPaused)) item {
                    Text(t(if (ws.discoveryError) "刷新失败，当前显示上次加载的列表" else "暂时无法新建云端任务"),
                        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp))
                            .padding(horizontal = 14.dp, vertical = 10.dp), style = LobsterTypography.SecondaryBody)
                }
                if (showsSearch && largeModelText) item { ModelSearchField(query, { query = it }) }
                if (tokens.isNotEmpty()) item {
                    if (models.isEmpty()) ModelSearchEmpty { query = "" } else Text(t("搜索结果"), style = LobsterTypography.Emphasis)
                }
                items(models, key = { it.field("modelRef")?.let { ref -> ref + ":" + it.getString("version") } ?: ("unavailable/" + it.getString("presetId")) }) { model ->
                    val key = model.field("modelRef")
                    val current = key != null && key == selectedKey && model.field("version") == selected?.field("version")
                    val index = models.indexOf(model)
                    if (tokens.isEmpty() && (index == 0 || groupCurrent && models[index - 1].field("modelRef") == selectedKey)) {
                        Text(t(if (current && groupCurrent) "当前使用" else if (index == 0) "全部模型" else "更多"),
                            modifier = Modifier.padding(top = if (index == 0) 0.dp else if (compactRows) 10.dp else 20.dp, bottom = 4.dp).semantics { heading() },
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = LobsterTypography.Caption.copy(fontSize = 13.5.sp, fontWeight = FontWeight.Medium))
                    }
                    if (key == null) {
                        Column(Modifier.fillMaxWidth().semantics { disabled() }.padding(vertical = 10.dp)) {
                            Text(model.getString("displayName"), style = LobsterTypography.Body, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(model.optString("reason"), style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        return@items
                    }
                    Row(Modifier.fillMaxWidth().clickable(role = Role.Button) {
                        if (!current) LobsterHaptics.play(haptic, LobsterHaptics.Event.SelectionChanged)
                        AppAnalytics.record(RLogAction.MODEL, "page" to if (followup) "cloud_followup" else "cloud_new",
                            "selection_mode" to if (current) "keep" else "selected")
                        if (!followup) ws.model = model else if (!current) ws.followModel = model
                        onDismiss()
                    }.heightIn(min = if (compactRows) 44.dp else 52.dp).semantics { this.selected = current },
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        ModelBrandIcon(ModelIconIdentity(model.getString("displayName"), modelId = key), 20.dp)
                        Text(model.getString("displayName"), Modifier.weight(1f), style = LobsterTypography.Body)
                        val price = if (model.field("presetId") != null) {
                            model.field("costMultiplier")?.toBigDecimalOrNull()?.let { ModelPickerPrice(it, free = false, priority = false) }
                        } else pricing.metadata(key, RemoteModelSource.SUBSCRIPTION)
                        price?.let { ModelPickerPriceLabel(it, languageStore.language) }
                        if (current) LobsterIcon(LobsterIconName.Check, 18.dp)
                    }
                    if (index < models.lastIndex && (!groupCurrent || !current || tokens.isNotEmpty())) HorizontalDivider(thickness = .5.dp, color = modalBorderColor())
                }
                if (choices.isEmpty()) item {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 44.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        val state = if (followup || ws.catalog != null) null else ws.catalogProblem
                        if (!followup && ws.discovering && ws.catalog == null) {
                            LobsterActivityIndicator()
                            Text(t("正在加载云端选项…"), style = LobsterTypography.SecondaryBody)
                        } else {
                            val (title, hint) = when (state) {
                                CloudWorkspace.CatalogProblem.OFFLINE -> "连接失败" to "请检查网络连接后重试"
                                CloudWorkspace.CatalogProblem.SIGN_IN -> "需要验证登录状态" to "请重新登录后再试"
                                CloudWorkspace.CatalogProblem.UNSUPPORTED -> "当前环境暂未开放云端运行" to "请稍后再试"
                                CloudWorkspace.CatalogProblem.SERVICE -> "云端服务暂不可用" to "请稍后再试"
                                null -> "暂无可用模型" to "当前账号还没有可用于云端对话的模型"
                            }
                            LobsterIcon(if (state == null) LobsterIconName.Model else LobsterIconName.AlertCircle, 24.dp)
                            Text(t(title), style = LobsterTypography.CardTitle)
                            Text(t(hint), style = LobsterTypography.SecondaryBody, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                textAlign = TextAlign.Center)
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun ConversationMessageList(
        sessionId: String,
        state: LazyListState,
        topInset: Dp,
        hasHistory: Boolean = true,
        content: LazyListScope.() -> Unit,
    ) {
        val focusManager = LocalFocusManager.current
        var revealed by remember(sessionId) { mutableStateOf(false) }
        var showSpinner by remember(sessionId) { mutableStateOf(false) }
        val settling = hasHistory && !revealed
        LaunchedEffect(sessionId, settling) {
            if (!settling) return@LaunchedEffect
            kotlinx.coroutines.withTimeoutOrNull(900) {
                snapshotFlow {
                    val layout = state.layoutInfo
                    val tail = layout.visibleItemsInfo.lastOrNull()
                    Triple(!state.canScrollForward && tail != null, tail?.offset, tail?.size)
                }.collectLatest { (anchored, _, _) ->
                    if (anchored) {
                        delay(70)
                        revealed = true
                    }
                }
            }
            revealed = true
        }
        LaunchedEffect(settling) {
            if (settling) { delay(160); showSpinner = true } else showSpinner = false
        }
        Box(Modifier.fillMaxSize()) {
            LazyColumn(
                modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp)
                    .then(if (settling) Modifier.clearAndSetSemantics {} else Modifier)
                    .pointerInput(sessionId) {
                        detectTapGestures {
                            val selectedText = currentFocus as? android.widget.TextView
                            if (selectedText?.isTextSelectable != true || !selectedText.hasSelection()) focusManager.clearFocus()
                        }
                    },
                state = state,
                contentPadding = PaddingValues(top = topInset + 12.dp, bottom = 8.dp),
                content = content,
            )
            if (settling) Box(Modifier.matchParentSize().background(conversationPageSurface())
                .pointerInput(sessionId) { awaitPointerEventScope { while (true) awaitPointerEvent() } },
                contentAlignment = Alignment.Center) {
                if (showSpinner) LobsterActivityIndicator()
            }
        }
    }

    private suspend fun cloudHistoryFile(ws: CloudWorkspace, id: String, item: JSONObject, messageId: String?, directory: java.io.File, cacheArtifact: Boolean = false, progress: ((Int) -> Unit)? = null): RemoteDownloadedFile {
        val asset = requireNotNull(item.field(if (messageId == null) "artifactId" else "assetId"))
        val prefix = "tasks/" + cloudId(id) + (if (messageId == null) "/artifacts/" else "/messages/" + cloudId(messageId) + "/attachments/")
        val path = prefix + cloudId(asset) + "/versions/" + cloudId(item.getString("version")) + "/content"
        val name = item.cloudFileName()?.substringAfterLast('/')?.substringAfterLast('\\')
            ?.takeIf { it.isNotBlank() && it != "." && it != ".." } ?: "download"
        val size = item.getLong("sizeBytes")
        val hash = item.getString("sha256")
        val file = if (cacheArtifact) ws.api.cachedArtifact(directory, path, name, size, hash, progress)
            else ws.api.download(path, size, hash, File(directory, name))
        val mime = item.cloudMimeType(name) ?: mimeTypeForName(name)
        val previewKind = item.cloudPreviewKind()
        if (previewKind == CLOUD_DOWNLOAD_ONLY) return RemoteDownloadedFile(file, mime, name, previewKind = previewKind)
        val video = withContext(Dispatchers.IO) { DownloadedVideo.verify(this@MainActivity, Uri.fromFile(file), name) }
        if (DownloadedVideo.candidate(name) != null) ws.recordVideo(hash, video != null)
        if (video != null) {
            return RemoteDownloadedFile(file, DownloadedVideo.mime(video), video)
        }
        return RemoteDownloadedFile(file, mime, name)
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun CloudDetail(openDrawer: () -> Unit, drawerOpen: Boolean) {
        val ws = workspace ?: return
        val id = ws.taskId ?: return
        val scope = rememberCoroutineScope()
        var retry by remember(id) { mutableIntStateOf(0) }
        var error by remember(id) { mutableStateOf<String?>(null) }
        val attachmentErrors = remember(ws, id) { mutableStateMapOf<String, String>() }
        val loadingAttachments = remember(ws, id) { mutableStateMapOf<String, Boolean>() }
        fun readAttachments(messageId: String) {
            if (loadingAttachments.put(messageId, true) == true) return
            scope.launch {
                try {
                    ws.originals(id, messageId)
                    attachmentErrors.remove(messageId)
                } catch (cancel: kotlinx.coroutines.CancellationException) {
                    throw cancel
                } catch (e: Exception) {
                    attachmentErrors[messageId] = cloudError(e)
                } finally {
                    loadingAttachments.remove(messageId)
                }
            }
        }
        var retryRead by remember(id) { mutableStateOf<(() -> Unit)?>(null) }
        fun readContent(read: suspend () -> Unit) {
            retryRead = null
            error = null
            scope.launch {
                try { read() } catch (cancel: kotlinx.coroutines.CancellationException) { throw cancel }
                catch (e: Exception) {
                    error = cloudError(e)
                    retryRead = { readContent(read) }
                }
            }
        }
        var menu by remember(id) { mutableStateOf(false) }
        var files by remember(id) { mutableStateOf(false) }
        var confirmVersion by remember(id) { mutableStateOf<String?>(null) }
        var artifactPageError by remember(id) { mutableStateOf<String?>(null) }
        val fileProgress = remember(id) { kotlinx.coroutines.flow.MutableStateFlow<Int?>(null) }
        var busyFile by remember(id) { mutableStateOf<String?>(null) }
        val list = androidx.compose.runtime.key(id) { androidx.compose.foundation.lazy.rememberLazyListState() }
        val rows = ws.snapshot?.optJSONObject("messages")?.cloudRows("items").orEmpty()
        var questionClock by remember(id) { mutableStateOf(java.time.Instant.now()) }
        val questions = ws.snapshot?.optJSONObject("questions")?.cloudRows("items").orEmpty()
        val now = maxOf(questionClock, java.time.Instant.now())
        val pendingQuestion = questions.firstOrNull { it.cloudQuestionPending(ws.run, now) }
        val questionKey = pendingQuestion?.let { listOf(it.field("runId"), it.field("questionId"), it.field("version")) }
        var deferred by remember(id, questionKey) { mutableStateOf(false) }
        fun deferQuestion() {
            AppAnalytics.record(RLogAction.CONVERSATION, "operation" to "defer_question", "page" to "cloud_conversation")
            deferred = true
        }
        var answerText by remember(id, questionKey) { mutableStateOf("") }
        var answerOptions by remember(id, questionKey) { mutableStateOf(emptySet<String>()) }
        val expiry = pendingQuestion?.cloudQuestionExpiry()
        LaunchedEffect(id, expiry) {
            if (expiry != null) {
                kotlinx.coroutines.delay(java.time.Duration.between(java.time.Instant.now(), expiry).toMillis().coerceAtLeast(0) + 1)
                questionClock = java.time.Instant.now()
            }
        }
        val timeline = remember(ws.snapshot) { ws.snapshot?.cloudTimelineEntries().orEmpty() }
        val snapshotRows = remember(ws.snapshot) { ws.snapshot?.cloudTimeline().orEmpty() }
        val unassignedFiles = remember(snapshotRows) {
            snapshotRows.filter { it.section == "artifacts" && it.runId == null }.map { it.item }
        }
        val lastAssistantKeyByRun = remember(ws.snapshot, timeline) { ws.snapshot?.cloudLastVisibleAssistantKeyByRun(timeline).orEmpty() }
        val runIds = remember(snapshotRows) { snapshotRows.mapNotNull { it.item.field("runId") }.toSet() }
        LaunchedEffect(ws, id, runIds, ws.turnCredits) {
            lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                runCatching { ws.loadRuns(id, runIds, refreshPendingUsage = true) }
            }
        }
        val activeRunId = ws.run?.field("id")
        val activeRunStatus = ws.run?.field("status")
        val imageRuns = remember(snapshotRows) {
            snapshotRows.filter { it.section == "tools" &&
                (it.item.field("mediaOperationId") != null || it.item.field("name") == "cloud_generate_image") }
                .mapNotNull { it.runId }.distinct()
        }
        val imagePanels = imageRuns.associateWith { rid ->
            androidx.compose.runtime.key(ws, id, ws.api.environment, ws.api.identity, rid) {
                val panel = remember { CloudImageRun(ws.api, rid, { ws.refresh(id) }, { t(cloudError(it)) }) }
                val active = activeRunId == rid && ws.active
                LaunchedEffect(panel, active, networkAvailable) {
                    if (networkAvailable) lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                        panel.observe(active)
                    }
                }
                panel
            }
        }
        val imagePanel: @Composable (String) -> Unit = { rid ->
            imagePanels[rid]?.let { panel ->
                CloudImagePanel(panel, activeRunId == rid && ws.active, networkAvailable,
                    submit = { item, action -> scope.launch { panel.submit(item, action) } },
                    retry = { scope.launch { panel.refresh() } })
            }
        }
        LaunchedEffect(ws, id, activeRunId, activeRunStatus, ws.turnCredits) {
            if (ws.turnCredits && activeRunId != null && ws.run?.cloudActive() == false) {
                lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                    if (ws.turnUsage(activeRunId)?.status != "settled") {
                        runCatching { ws.refreshTurnUsage(id, activeRunId) }
                    }
                }
            }
        }
        val scheduledRun = ws.scheduleNavigation.runTarget?.takeIf { cloudOrigin == Screen.SCHEDULES }
        val readingEarlier = scheduledRun != null && activeRunId != scheduledRun
        var pinned by remember(id) { mutableStateOf(!readingEarlier) }
        LaunchedEffect(readingEarlier) { if (!readingEarlier) pinned = true }
        var hasScrolled by remember(id) { mutableStateOf(false) }
        var pageBusy by remember(id) { mutableStateOf(false) }
        var userScrolling by remember(id) { mutableStateOf(false) }
        LaunchedEffect(id, list) {
            list.interactionSource.interactions.collectLatest { interaction ->
                when (interaction) {
                    is DragInteraction.Start -> { pinned = false; hasScrolled = true; userScrolling = true }
                    is DragInteraction.Stop, is DragInteraction.Cancel -> {
                        snapshotFlow { list.isScrollInProgress }.first { !it }
                        pinned = !list.canScrollForward
                        userScrolling = false
                    }
                }
            }
        }
        LaunchedEffect(id, list) {
            // Accessibility and keyboard scroll actions move the list without emitting drag interactions.
            snapshotFlow { Triple(list.isScrollInProgress, list.lastScrolledBackward, list.canScrollForward) }
                .collect { (scrolling, backward, awayFromBottom) ->
                    if (scrolling && backward && awayFromBottom) {
                        hasScrolled = true
                        pinned = false
                    } else if (!scrolling && !awayFromBottom && !userScrolling) pinned = true
                }
        }
        val showCloudBottom = showConversationReturnButton(id, list, hasScrolled, pinned)
        var positionedAtBottom by remember(id) { mutableStateOf(false) }
        fun goToLatest() {
            ws.scheduleNavigation.runTarget = null
            scope.launch {
                list.stopScroll()
                list.animateScrollToItem((list.layoutInfo.totalItemsCount - 1).coerceAtLeast(0))
                pinned = true
            }
        }
        LaunchedEffect(id, list, readingEarlier) {
            if (readingEarlier) return@LaunchedEffect
            snapshotFlow {
                val layout = list.layoutInfo
                val last = layout.visibleItemsInfo.lastOrNull()
                listOf(layout.totalItemsCount, layout.viewportEndOffset, last?.index, last?.offset, last?.size)
            }.conflate().collect {
                if (positionedAtBottom) kotlinx.coroutines.delay(60)
                if (pinned && !userScrolling && !list.isScrollInProgress && list.canScrollForward && list.layoutInfo.totalItemsCount > 0) {
                    val lastIndex = list.layoutInfo.totalItemsCount - 1
                    try {
                        if (positionedAtBottom) list.animateScrollToItem(lastIndex)
                        else list.scrollToItem(lastIndex)
                        positionedAtBottom = true
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        kotlinx.coroutines.currentCoroutineContext().ensureActive()
                    }
                }
            }
        }
        LaunchedEffect(id, networkAvailable, retry) {
            lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
                fun onRemoved() {
                    if (workspace !== ws) return
                    AppDrawerNavigation.cloudTaskRemoved(
                        ws.taskId, id, screen == Screen.CLOUD_DETAIL,
                        closeDetail = ::back, retire = ws::retire,
                    )
                }
                try {
                    ws.refresh(id); if (retryRead == null) error = null
                    ws.watch(id, ::onRemoved)
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) {
                    if (e is CloudFailure && e.status == 404) onRemoved()
                    else { retryRead = null; error = cloudError(e) }
                }
            }
        }
        fun more(section: String) {
            if (pageBusy) return
            pageBusy = true
            scope.launch {
                try {
                    val anchor = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == list.firstVisibleItemIndex }
                    val anchorKey = anchor?.key as? String
                    val anchorOffset = list.firstVisibleItemScrollOffset
                    ws.page(section)
                    if (!pinned && !list.isScrollInProgress && anchorKey != null && ws.taskId == id) {
                        val updated = ws.snapshot?.cloudTimelineEntries().orEmpty()
                        val index = updated.indexOfFirst { entry ->
                            entry.key == anchorKey || entry.folded.any { it.key == anchorKey } ||
                                entry.steps.any { "activity/" + it.key == anchorKey }
                        }
                        if (index >= 0) {
                            list.requestScrollToItem(index, anchorOffset)
                        }
                    }
                    if (section == "artifacts") artifactPageError = null else error = null
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) {
                    if (section == "artifacts") artifactPageError = cloudError(e) else {
                        error = cloudError(e)
                        retryRead = { more(section) }
                    }
                }
                finally { pageBusy = false }
            }
        }
        suspend fun conversationFile(item: JSONObject, messageId: String?, progress: ((Int) -> Unit)? = null): RemoteDownloadedFile {
            val cache = messageId == null || item.isCloudInputThumbnail()
            val dir = if (cache) File(cacheDir, "remote-downloads/cloud")
                else File(cacheDir, "remote-downloads/cloud/" + cloudUuid()).apply { mkdirs() }
            return cloudHistoryFile(ws, id, item, messageId, dir, cacheArtifact = cache, progress = progress)
        }
        fun download(item: JSONObject, share: Boolean, messageId: String? = null, entry: String = "message") {
            if (busyFile != null) return
            val asset = item.field(if (messageId == null) "artifactId" else "assetId") ?: return
            fileProgress.value = null
            busyFile = asset
            val op = AppAnalytics.begin(RLogAction.FILE, "operation" to if (share) "export" else "preview",
                "page" to "cloud_conversation", "entry" to entry, "resource_source" to if (messageId == null) "artifact" else "attachment")
            scope.launch {
                try {
                    val result = conversationFile(item, messageId) { fileProgress.value = it }
                    op.record("end", "ready")
                    if (screen == Screen.CLOUD_DETAIL && ws.taskId == id) {
                        if (share) shareRemoteFile(result) else presentRemoteFile(result, source = "artifact")
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { op.failure(e); throw e }
                catch (e: Exception) { op.failure(e); toast(cloudError(e)) }
                finally { busyFile = null }
            }
        }
        @Composable
        fun GeneratedFiles(items: List<JSONObject>, reply: String) {
            ConversationGeneratedFiles {
                DeliverableRows(items, reply, { it.cloudFileName().orEmpty() },
                    { it.isCloudInlineImage() },
                    { file -> InlineArtifactImage(listOf(ws, id, file.field("artifactId"), file.field("version")), file.cloudFileName().orEmpty(),
                        load = { conversationFile(file, null).file }, open = { download(file, false) }) }) { file ->
                    val busy = busyFile != null && busyFile == file.field("artifactId")
                    CloudArtifactButton(file, busy = busy, percent = if (busy) fileProgress.collectAsState().value else null,
                        onShare = { download(file, true) }) { download(file, false) }
                }
            }
        }
        var shareRequest by remember(id) { mutableStateOf<ConversationShareRequest?>(null) }
        fun share(message: String) {
            scope.launch {
                try {
                    for (row in rows) {
                        val mid = row.getString("messageId")
                        if (ws.inputHistory && row.cloudRows("assets").isNotEmpty() && ws.originalFiles[mid] == null) ws.originals(id, mid)
                    }
                    if (workspace !== ws || ws.taskId != id || screen != Screen.CLOUD_DETAIL) return@launch
                    val choices = ws.shareRows()
                    val selected = ConversationShareSelection.defaults(choices, message)
                    if (selected.isNotEmpty()) {
                        shareRequest = ConversationShareRequest(ws.task!!.cloudSummary(), choices, selected)
                        recordNavigation("conversation_share", "cloud_conversation")
                    }
                } catch (e: kotlinx.coroutines.CancellationException) { throw e }
                catch (e: Exception) { toast(cloudError(e)) }
            }
        }
        shareRequest?.let { request ->
            ConversationShareScreen(request, entry = "cloud_conversation", hydrate = { chosen, folder ->
                ConversationShareHydration.load(chosen, folder, fullText = { _, _ -> error("changed") }, imageFile = { block, mid ->
                    val input = block.type == "attachment"
                    val files = if (input) ws.originalFiles[mid].orEmpty() else ws.snapshot?.optJSONObject("artifacts")?.cloudRows("items").orEmpty()
                    val file = files.first { it.field(if (input) "assetId" else "artifactId") == (if (input) block.assetId else block.artifactId) && it.field("version") == block.version }
                    cloudHistoryFile(ws, id, file, mid.takeIf { input }, java.io.File(folder, cloudUuid()).apply { mkdirs() }).file
                })
            }, validate = { chosen ->
                val current = ws.shareRows()
                workspace === ws && ws.taskId == id && chosen.all { selected -> current.any { it.eligible && it == selected } }
            }, onDismiss = { shareRequest = null })
        }
        NavigationGlassScaffold(constrainReadingWidth = true, containerColor = conversationPageSurface(), floatingControls = true, topBar = {
            Column {
                val showsMenu = cloudOrigin == Screen.HOME
                ConversationNavigationBar(showsMenu, if (showsMenu) openDrawer else ::back,
                    title = {
                        val run = ws.run
                        val status = run?.field("status")
                        val owner = run?.field("id")
                        val tools = ws.snapshot?.optJSONObject("tools")?.cloudRows("items").orEmpty()
                            .filter { it.field("runId") == owner && it.field("outcome") == null }
                        val latest = rows.lastOrNull { it.field("role") == "assistant" && it.field("runId") == owner }
                        val phase = when (status) {
                            "starting_sandbox", "preparing" -> RemoteAgentActivityPhase.QUEUED
                            "persisting" -> RemoteAgentActivityPhase.EXECUTING
                            else -> RemoteAgentActivityPhase.resolve(status, false, !networkAvailable,
                                latest?.cloudRows("blocks")?.lastOrNull()?.field("type"), tools.mapNotNull { it.field("status") },
                                latest?.field("status") == "streaming")
                        }
                        val label = when {
                            phase == RemoteAgentActivityPhase.EXECUTING -> tools.lastOrNull { it.isExecutingCloudTool() }?.liveToolLabel()
                            status == "waiting_user" -> "待回答"
                            else -> null
                        }
                        ConversationAgentTitle((ws.task ?: ws.tasks.firstOrNull { it.field("id") == id })?.field("title").orEmpty().ifBlank { t("未命名会话") },
                            null, false, id, RemoteAgentActivitySnapshot(owner, phase, label), idleSubtitle = t("云端运行"), cloud = true)
                    }, moreEnabled = ws.snapshot != null && busyFile == null && !cloudSubmitting,
                    onMore = { menu = true }) {
                        if (menu) ConversationMenu(ws.deletionVersion != null && !cloudSubmitting, { menu = false },
                            onFiles = { files = true }, onDelete = { confirmVersion = ws.deletionVersion })
                }
            }
        }, bottomBar = {
            Column {
                if (readingEarlier && ws.snapshot != null) {
                    ScheduleRunNavigation(ws, scheduledRun, list, timeline, readForeground && !drawerOpen && !pageBusy,
                        onLocated = { pinned = false; hasScrolled = true }, onLatest = ::goToLatest)
                }
                if (ws.active || ws.canContinue) Composer()
            }
            if (!ws.active && !ws.canContinue && ws.snapshot == null && error == null) {
                val summary = ws.tasks.firstOrNull { it.field("id") == id }
                if (summary != null && (summary.optJSONObject("run")?.cloudActive() == true ||
                    summary.optBoolean("canContinue") && summary.field("recoveryState") in setOf(null, "ready"))) {
                    Box(Modifier.fillMaxWidth().background(conversationPageSurface())
                        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom)).clearAndSetSemantics { }) {
                        Column(Modifier.padding(horizontal = 16.dp).padding(top = 12.dp)) {
                            TaskComposerField(text = "", onTextChange = {}, placeholder = t("输入任务或按住说话"),
                                canSend = false, canStartVoiceInput = false, attachmentEnabled = false,
                                onAttachment = {}, onVoice = {}, onSend = {})
                            ComposerGenerationNotice()
                        }
                        Box(Modifier.matchParentSize().pointerInput(Unit) { detectTapGestures { } })
                    }
                }
            }
        }) { padding ->
            if (!readingEarlier && pendingQuestion != null && !drawerOpen && !deferred && !menu && !files && confirmVersion == null &&
                shareRequest == null && !showAttachmentMenu && !showHomeModelPicker) {
                val choices = pendingQuestion.cloudRows("options")
                val policy = pendingQuestion.optJSONObject("inputPolicy")
                val multiple = policy?.optBoolean("multiple", true) != false
                val busy = !ws.skillSelectionEditable || cloudSubmitting
                val answer = pendingQuestion.cloudAnswer(answerText, answerOptions)
                ConversationPrompt(t("任务提问"), LobsterIconName.QuestionBubble, padding.calculateBottomPadding(), { deferQuestion() }, actions = {
                    PromptAction(t("稍后"), primary = false) { deferQuestion() }
                    PromptAction(t(if (ws.writing) "正在提交回答" else "提交"), primary = true, enabled = !busy && answer != null) {
                        if (answer != null) cloudCommand("answer", pendingQuestion, answer)
                    }
                }) {
                    RemoteMarkdownNativeLeaf(pendingQuestion.field("prompt") ?: t("待回答"), tone = RemoteMarkdownTone.Primary)
                    Column {
                        choices.forEachIndexed { index, option ->
                            if (index > 0) HorizontalDivider()
                            val optionId = option.getString("id")
                            val checked = optionId in answerOptions
                            ConversationQuestionOption(option.field("label") ?: optionId, option.field("description"),
                                multiple, checked, !busy) {
                                answerOptions = if (checked) answerOptions - optionId else if (multiple) answerOptions + optionId else setOf(optionId)
                            }
                        }
                    }
                    if (policy?.optBoolean("allowText", true) != false) OutlinedTextField(
                        answerText, { answerText = it }, enabled = !busy, placeholder = { Text(t("回复...")) },
                        modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(10.dp))
                }
            }
            val pull = rememberPullToRefreshState()
            val historySection = ws.snapshot?.nextCloudHistorySection()
            val currentRun = ws.run
            val lastRowByRun = remember(timeline) { timeline.associateBy { it.runId } }
            val statusRow = timeline.lastOrNull()?.takeIf { row ->
                currentRun?.cloudActive() == true && (row.runId == null || row.runId == currentRun.field("id")) &&
                    (row.section == "activity" || row.section == "artifacts" ||
                        row.section == "messages" && row.item.field("role") == "assistant")
            }
            Box(Modifier.fillMaxSize().padding(bottom = padding.calculateBottomPadding()).pullToRefresh(pageBusy, pull,
                enabled = historySection != null && !pageBusy, onRefresh = { historySection?.let(::more) })) {
            ConversationMessageList(id, list, padding.calculateTopPadding(), hasHistory = timeline.isNotEmpty() || unassignedFiles.isNotEmpty()) {
                if (ws.snapshot == null) item {
                    Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) {
                        val firstLoadError = error
                        if (firstLoadError == null) LobsterActivityIndicator()
                        else RemoteReadStateContent("暂时无法加载消息", firstLoadError, LobsterIconName.AlertCircle,
                            retry = { cloudHistoryAction("retry", "cloud_detail"); error = null; retry++ })
                    }
                }
                itemsIndexed(timeline, key = { _, it -> it.key }) { index, timelineEntry ->
                    val (rowTop, rowBottom) = ConversationMessageSpacing.cloudRowSpacing(timeline, index)
                    val render: @Composable (CloudTimelineRow) -> Unit = { entry ->
                        val row = entry.item
                        when (entry.section) {
                        SCHEDULE_CARD_SECTION -> entry.scheduleCard?.let { card ->
                            CloudScheduleAgentCard(ws, card, visible = !drawerOpen && !menu && !files && !cloudSubmitting &&
                                !pageBusy && readForeground && screen == Screen.CLOUD_DETAIL && ws.caps.offersSchedules &&
                                !readingEarlier && !showAttachmentMenu && !showHomeModelPicker && confirmVersion == null && shareRequest == null) { scheduleId ->
                                if (workspace === ws && ws.taskId == id && screen == Screen.CLOUD_DETAIL) {
                                    ws.openScheduleList(detail = scheduleId)
                                    screen = Screen.SCHEDULES
                                }
                            }
                        }
                        "messages" -> {
                        val mid = row.getString("messageId")
                        val run = ws.run?.takeIf { it.field("id") == row.field("runId") } ?: ws.runs[row.field("runId")]
                        val generatedFiles: @Composable () -> Unit = {
                            if (entry.files.isNotEmpty()) GeneratedFiles(entry.files, row.cloudMessage().body)
                        }
                        val originalAttachments: @Composable () -> Unit = {
                            if (ws.inputHistory && row.cloudRows("assets").isNotEmpty() && ws.originalFiles[mid] == null) {
                                val failure = attachmentErrors[mid]
                                if (failure != null) CloudInlineRetry(failure, enabled = loadingAttachments[mid] != true) { cloudHistoryAction("retry", "cloud_detail"); readAttachments(mid) }
                                else {
                                    LaunchedEffect(ws, id, mid) { readAttachments(mid) }
                                    LobsterActivityIndicator()
                                }
                            }
                            UserAttachmentRows(ws.originalFiles[mid].orEmpty(), { asset ->
                                row.field("role") == "user" && asset.isCloudInputThumbnail()
                            }) { asset, _ ->
                                val busy = busyFile != null && busyFile == asset.field("assetId")
                                val name = ws.attachmentVideoName(asset) ?: asset.cloudFileName() ?: t("文件")
                                val open = { download(asset, false, mid) }
                                val label: @Composable () -> Unit = {
                                    CloudInputFileLabel(name, asset.cloudMimeType(name), busy, open)
                                }
                                if (asset.isCloudInputThumbnail()) {
                                    InlineArtifactImage(
                                        listOf(ws, id, mid, asset.field("assetId"), asset.field("version"), asset.field("sha256")),
                                        name, load = { conversationFile(asset, mid).file }, open = open, fallback = label,
                                    )
                                } else label()
                            }
                        }
                        if (row.optJSONObject("contentRef") != null) {
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                TextButton(onClick = { readContent { ws.fullMessage(id, row) } }) { Text(t("加载完整内容")) }
                                originalAttachments()
                                generatedFiles()
                            }
                        } else {
                            val runFiles = ws.snapshot?.optJSONObject("artifacts")?.cloudRows("items").orEmpty()
                            val links = (entry.files + runFiles).distinctBy { it.field("artifactId") to it.field("version") }
                                .flatMap { file -> file.cloudLinkNames().map { name -> name to file } }
                            ConversationLinks(links, { it.first }, { download(it.second, false, entry = "markdown_link") }) {
                                CompositionLocalProvider(LocalCloudMessageSnapshot provides true) {
                                    val effectiveRunId = entry.runId ?: row.field("runId") ?: currentRun?.field("id")
                                    val runIsTerminal = run?.cloudActive() == false || (run == null && row.field("runId") == null && !ws.active)
                                    val turnCredits = if (runIsTerminal && effectiveRunId != null && lastAssistantKeyByRun[effectiveRunId] == entry.key) {
                                        ws.turnUsage(effectiveRunId)?.display(runIsTerminal = true)
                                    } else null
                                    RemoteConversationMessage(row.cloudMessage(run.cloudReplyModel(row.field("modelLabel"))), id,
                                        showFooter = !entry.isProcessMessage && run?.cloudActive() != true,
                                        activityAvailable = false, desktopActions = false, generatedFiles = generatedFiles, userAttachments = originalAttachments,
                                        responseIsActive = ws.active && row.field("runId") == ws.run?.field("id"),
                                        onCloudShare = if (runIsTerminal) ({ share(mid) }) else null,
                                        cloudCredits = turnCredits)
                                }
                            }
                        }
                        }
                        "activity" -> CloudActivitySteps(ws, entry, live = entry.liveActivity)
                        "questions" -> Column {
                            RemoteMarkdownNativeLeaf(row.field("prompt") ?: t("待回答"), tone = RemoteMarkdownTone.Primary)
                            if (row.field("questionId") != null && row.field("questionId") == pendingQuestion?.field("questionId")) {
                                TextButton(onClick = {
                                    if (deferred) AppAnalytics.record(RLogAction.CONVERSATION,
                                        "operation" to "reopen_question", "page" to "cloud_conversation")
                                    deferred = false
                                }) { Text(t("待回答")) }
                            } else row.cloudQuestionStatus(now)?.let { Text(t(it), style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        }
                        "artifacts" -> GeneratedFiles(listOf(row), "")
                        }
                    }
                    Box(Modifier.fillMaxWidth().padding(top = rowTop, bottom = rowBottom)) {
                        if (timelineEntry.section == "process") {
                            var expanded by rememberSaveable(id, timelineEntry.key) { mutableStateOf(false) }
                            RemoteCompletedProcess(
                                title = RemoteActivityPresentation.completedProcessTitle(timelineEntry.timestamps, languageStore.language),
                                expanded = expanded,
                                onExpansionChanged = { expanded = it },
                            ) {
                                timelineEntry.folded.forEach { child -> androidx.compose.runtime.key(child.key) { render(child) } }
                            }
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(ConversationMessageSpacing.ResponseSectionGap)) {
                                render(timelineEntry)
                                if (timelineEntry == statusRow && currentRun != null) {
                                    CloudRunStatus(currentRun, rows, ws)
                                }
                            }
                        }
                    }
                    timelineEntry.runId?.takeIf { it != activeRunId && lastRowByRun[it]?.key == timelineEntry.key }?.let { imagePanel(it) }
                    if (timelineEntry.runId != null && timelineEntry.runId != currentRun?.field("id") &&
                        timelineEntry.key == lastRowByRun[timelineEntry.runId]?.key) {
                        ws.runs[timelineEntry.runId]?.let { older ->
                            val fallbackCredits = if (lastAssistantKeyByRun[timelineEntry.runId] == null) {
                                ws.turnUsage(timelineEntry.runId)?.display(runIsTerminal = !older.cloudActive())
                            } else null
                            val failure = older.runFailureNotice()
                            if (failure != null || fallbackCredits != null) {
                                Column(
                                    Modifier.fillMaxWidth().padding(
                                        top = ConversationMessageSpacing.DefaultTop,
                                        bottom = ConversationMessageSpacing.DefaultBottom,
                                    ),
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    failure?.let { CloudFailureNotice(it, listOf(id, older.field("id"), older.field("attemptId")), historical = true) }
                                    fallbackCredits?.let { CloudTurnCreditsLabel(it) }
                                }
                            }
                        }
                    }
                }
                val currentRunFallbackCredits = currentRun?.takeIf { !it.cloudActive() }?.field("id")?.let { rid ->
                    if (lastAssistantKeyByRun[rid] == null) ws.turnUsage(rid)?.display(runIsTerminal = true) else null
                }
                val showCurrentRunStatus = currentRun != null && currentRun.field("status") != "succeeded" && statusRow == null
                if (showCurrentRunStatus || currentRunFallbackCredits != null) {
                    item {
                        Column(
                            Modifier.fillMaxWidth().padding(
                                top = ConversationMessageSpacing.DefaultTop,
                                bottom = ConversationMessageSpacing.DefaultBottom,
                            ),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (showCurrentRunStatus) {
                                currentRun?.let { CloudRunStatus(it, rows, ws) }
                            }
                            currentRunFallbackCredits?.let { CloudTurnCreditsLabel(it) }
                        }
                    }
                }
                if (!ws.active && ws.task?.optBoolean("canContinue") == false && (ws.task?.field("recoveryState") == "unavailable" ||
                    currentRun?.field("reason") in setOf("QUEUE_TIMEOUT", "CHECKPOINT_LIMIT_EXCEEDED"))) {
                    item {
                        val hint = when (currentRun?.field("reason")) {
                            "QUEUE_TIMEOUT" -> "任务等待超时，请新建任务重试"
                            "CHECKPOINT_LIMIT_EXCEEDED" -> "任务保存的数据已达上限，如需继续请新建任务"
                            else -> "可查看聊天记录，如需继续请新建任务"
                        }
                        Text(t(hint), Modifier.padding(vertical = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
                            style = LobsterTypography.SecondaryBody)
                    }
                }
                if (activeRunId in imagePanels) item(key = "image/" + activeRunId) { activeRunId?.let { imagePanel(it) } }
                if (unassignedFiles.isNotEmpty()) item(key = "unassignedFiles") {
                    Box(Modifier.padding(top = ConversationMessageSpacing.DefaultTop, bottom = ConversationMessageSpacing.DefaultBottom)) {
                        GeneratedFiles(unassignedFiles, "")
                    }
                }
                if (ws.snapshot != null) error?.let { text -> item {
                    Box(Modifier.padding(top = ConversationMessageSpacing.DefaultTop, bottom = ConversationMessageSpacing.DefaultBottom)) {
                        CloudInlineRetry(text) { cloudHistoryAction("retry", "cloud_detail"); retryRead?.invoke() ?: run { retry++ } }
                    }
                } }
                item(key = "cloud.timeline.bottom") { Spacer(Modifier.height(1.dp)) }
            }
                if (historySection != null) PullToRefreshDefaults.Indicator(state = pull, isRefreshing = pageBusy, modifier = Modifier.align(Alignment.TopCenter).padding(top = padding.calculateTopPadding()))
                if (showCloudBottom) {
                    ConversationBottomButton(Modifier.align(Alignment.BottomCenter)) { goToLatest() }
                }
            }
        }
        if (confirmVersion != null) LobsterConfirmationDialog(t("删除任务？"), message = t("删除后将无法再查看这个云端任务的聊天记录"), cancelTitle = t("取消"), confirmTitle = t("删除"),
            onCancel = { confirmVersion = null }, onConfirm = {
                val expected = confirmVersion; confirmVersion = null
                if (expected != null && expected == ws.deletionVersion && !cloudSubmitting) cloudCommand("delete") else toast("任务状态已变化，请重新确认")
            }, confirmDestructive = true)
        if (files) {
            val page = ws.snapshot?.optJSONObject("artifacts")
            val artifacts = page?.cloudRows("items").orEmpty()
            ArtifactListSheet(artifacts.map { it.cloudArtifact(id) }, busyFile, pageBusy, artifactPageError, page?.field("nextCursor") != null,
                onDismiss = { files = false }, onMore = { cloudHistoryAction("load_more", "cloud_detail"); more("artifacts") }, onDownload = { artifact, share ->
                    artifacts.firstOrNull { it.field("artifactId") == artifact.id && it.field("version") == artifact.latestVersion }
                        ?.let { download(it, share, entry = "cloud_list") }
                })
        }
    }

    @Composable
    private fun CloudInlineRetry(text: String, enabled: Boolean = true, onClick: () -> Unit) {
        Surface(onClick = onClick, enabled = enabled, shape = CircleShape,
            color = MaterialTheme.colorScheme.surface, border = androidx.compose.foundation.BorderStroke(.5.dp, modalBorderColor())) {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LobsterIcon(LobsterIconName.Refresh, 15.dp, contentDescription = t("重试"))
                Text(text, style = LobsterTypography.Caption, color = catalogSecondaryText())
            }
        }
    }

    @Composable
    private fun CloudFailureNotice(failure: CloudRunFailure, identifiers: List<String?>, historical: Boolean = false) {
        val diagnostics = (listOf(failure.code, failure.businessCode?.toString()) + identifiers).filterNotNull().joinToString("\n")
        val runId = failure.runId
        var menu by remember(diagnostics, runId) { mutableStateOf(false) }
        val label = t("复制诊断信息")
        fun copy(title: String, value: String) {
            menu = false
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText(title, value))
            LobsterHaptics.play(window.decorView, LobsterHaptics.Event.Copied)
        }
        Column {
            Box(Modifier.pointerInput(diagnostics, runId) { detectTapGestures(onLongPress = { menu = true }) }
                .semantics { onLongClick(label) { menu = true; true } }) {
                if (failure.personalCredits) RemoteCreditsExhaustedCard(isHistorical = historical, message = failure.message)
                else Text(failure.displayMessage(::t), style = LobsterTypography.SecondaryBody, color = catalogSecondaryText())
            }
            if (runId != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(t("运行 ID：%s").format(runId), modifier = Modifier.weight(1f, fill = false),
                        style = LobsterTypography.Caption, color = catalogSecondaryText())
                    IconButton(onClick = { menu = true }, modifier = Modifier.size(44.dp)) {
                        LobsterIcon(LobsterIconName.MoreHorizontal, 16.dp, contentDescription = t("更多信息"), tint = catalogSecondaryText())
                    }
                }
            }
            LobsterActionMenu(menu, { menu = false }) {
                if (runId != null) {
                    val copyId = t("复制运行 ID")
                    LobsterActionMenuItem(copyId, LobsterIconName.Copy) { copy(copyId, runId) }
                }
                LobsterActionMenuItem(label, LobsterIconName.Copy) { copy(label, diagnostics) }
            }
        }
    }

    @Composable
    private fun CloudRunStatus(run: JSONObject, rows: List<JSONObject>, ws: CloudWorkspace) {
        val status = run.field("status")
        val id = run.field("id")
        run.runFailureNotice()?.let { failure ->
            Box(Modifier.padding(top = if (failure.isExecutionBudgetExceeded) 12.dp else 0.dp)) {
                CloudFailureNotice(failure, listOf(ws.taskId, id, run.field("attemptId")))
            }
            return
        }
        val label = when {
            status == "queued" -> cloudQueueLabel(run.optJSONObject("queueInfo"), ::t)
            status == "running" -> {
                val hasReply = rows.any { message ->
                    message.field("runId") == id && message.field("role") == "assistant" &&
                        message.field("messageId") != null &&
                        (message.field("text") != null || message.cloudRows("blocks").any { it.field("text") != null })
                }
                if (hasReply) "正在处理" else "正在思考"
            }
            status == "succeeded" -> null
            else -> cloudStatus(status)?.title?.let(::t)
        }
        if (label != null) {
            if (status == "running") {
                val tools = ws.snapshot?.optJSONObject("tools")?.cloudRows("items").orEmpty().filter { it.field("runId") == id }
                val waiting = label == "正在思考" && tools.isEmpty()
                val start = run.field("createdAt") ?: rows.firstOrNull {
                    it.field("runId") == id && it.field("role") == "user"
                }?.field("createdAt")
                val executing = tools.lastOrNull { it.isExecutingCloudTool() }
                androidx.compose.runtime.key(id) {
                    RemoteActiveProcessIndicator(
                        executing?.liveToolLabel() ?: label, waiting, remember(start) { start?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() } })
                }
            } else Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (run.cloudActive() && status != "waiting_user") LobsterActivityIndicator()
                    Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.SecondaryBody)
                }
                if (status == "reconciling") {
                    run.cloudRecoveryHint(::t)?.let { hint ->
                        Text(hint, color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Caption)
                    }
                }
            }
        }
    }

    private fun supportsInitialPermission(device: RemoteDesktop): Boolean {
        val capability = "session.create_permission_preset"
        val caps = remoteClient?.controlCapabilities ?: return false
        return caps.sessionControl && capability in device.capabilities && capability in caps.capabilities
    }

    private fun submitHomeTask(initialPermission: String?, consumePermission: () -> Unit) {
        if (inCloud) { sendCloudInput(); return }
        val analytics = beginSubmit("new_task", "new", draft, attachments.size)
        val commandStore = remoteCommandStore
        if (remoteHomeActiveOperationGeneration != null) {
            toast("上一个任务仍在处理中，请稍后重试。")
            return analytics.blocked("busy")
        }
        val owner = user ?: run { screen = Screen.LOGIN_METHOD; return analytics.blocked("login_required") }
        if (!remoteSyncEnabled) { requireLogin(Screen.DEVICES); return analytics.blocked("unavailable") }
        val device = homeExecutionDevice
        if (device == null && networkAvailable && selectedHomeDevice?.isSyncOnly == true) {
            showHomeAlert("任务未提交", t("若要发送任务，请在电脑端开启“允许手机连接此电脑”。"))
            return analytics.blocked("sync_only")
        }
        RemoteHomeSubmissionPolicy.connectionError(
            networkAvailable = networkAvailable,
            hasDevice = device != null,
            deviceOnline = device?.isOnline == true,
            connectionStale = remoteControlStateStale,
        )?.let { message ->
            Log.i("LobsterRenderer", "Home submission blocked locally networkAvailable=$networkAvailable " +
                "hasDevice=${device != null} deviceOnline=${device?.isOnline == true} connectionStale=$remoteControlStateStale")
            showHomeAlert("任务未提交", message)
            return analytics.blocked(when { !networkAvailable -> "network_offline"; device == null -> "no_device"; !device.isOnline -> "device_offline"; else -> "connection_stale" })
        }
        // The connection policy rejects missing devices before this point.
        if (device == null) return analytics.blocked("no_device")
        val text = draft.trim()
        if (text.isEmpty() && attachments.isEmpty()) return analytics.blocked("empty_input")
        val client = remoteClient ?: run {
            refreshRemoteHome()
            showHomeAlert("任务未提交", "服务尚未就绪，请稍后重试。")
            return analytics.blocked("unavailable")
        }
        val capabilities = client.controlCapabilities
        if (initialPermission != null && !supportsInitialPermission(device)) {
            showHomeAlert("任务未提交", t("服务尚未就绪，请稍后重试。"))
            return analytics.blocked("unavailable")
        }
        if (capabilities?.canSendText != true || !device.availableForHomeTask) {
            val message = when {
                !device.isOnline -> "电脑当前离线，请上线后重试。"
                !device.remoteEnabled -> "电脑尚未开启远程控制。"
                !device.hasControlAccess -> "当前手机没有控制权限，请重新连接电脑。"
                else -> "当前电脑暂不支持新建远程任务。"
            }
            showHomeAlert("任务未提交", message)
            return analytics.blocked("no_executable_device")
        }
        val options = homeOptions(device) ?: return analytics.blocked("unavailable")
        val metadata = options.metadata.value
        if (metadata == null && remoteDeviceMetadataLoading) return analytics.blocked("busy")
        val input = metadata?.input
        val usesV2 = RemoteSendPolicy.usesCreateInputV2(capabilities, input)
        if (text.toByteArray().size > (if (usesV2) input?.maxTextBytes ?: 0 else capabilities.maxTextBytes)) {
            showHomeAlert("任务未提交", "输入内容过长，请精简后重试。")
            return analytics.blocked("input_limit")
        }
        val catalog = metadata?.agents
        val selectionSupported = setOf("session_agent_v1", "agent_catalog_v1", "agent_selection_v1").all {
            it in capabilities.capabilities && it in device.capabilities
        }
        HomeAgentPolicy.submissionError(options.agentId.value, catalog, usesV2, selectionSupported)?.let { message ->
            showHomeAlert("任务未提交", message)
            refreshExecutionMetadata(device)
            return analytics.blocked("agent_unavailable")
        }
        val agent = catalog?.takeIf { it.syncStatus == "ready" && selectionSupported }?.items
            ?.firstOrNull { it.id == (options.agentId.value ?: catalog.defaultAgentId) }
        val selection = try {
            RemoteInputModelSelection.preparation(options.modelKey.value, true, options.thinking.value, metadata?.models.orEmpty())
        } catch (error: IllegalArgumentException) {
            showHomeAlert("任务未提交", error.message.orEmpty())
            refreshRemoteHome()
            return analytics.blocked("model_unavailable")
        }
        val selectedModel = selection.model
        val effectiveModel = selectedModel ?: metadata?.models.orEmpty().firstOrNull {
            options.modelKey.value == "__inherit_agent__" && it.available &&
                it.ref == agent?.defaultModelRef && it.version == agent.defaultModelVersion
        }
        if (usesV2 && options.modelKey.value == "__inherit_agent__" && metadata?.models.orEmpty().none {
                it.available && it.ref == agent?.defaultModelRef && it.version == agent.defaultModelVersion
            }) {
            showHomeAlert("任务未提交", "当前 Agent 没有可用的默认模型，请先选择一个模型。")
            return analytics.blocked("model_unavailable")
        }
        if (attachments.any { it.isImage } && effectiveModel != null && !effectiveModel.supportsImage) {
            showHomeAlert("任务未提交", "${effectiveModel.displayName} 不支持图片输入，请更换为标有“可读图”的模型或移除图片。")
            return analytics.blocked("file_type")
        }
        if (attachments.isNotEmpty() && (!usesV2 || !capabilities.fileUpload || input?.fileUpload != true ||
                "input_attachments_v1" !in capabilities.capabilities || "input_attachments_v1" !in device.capabilities ||
                "input_attachments_v1" !in input.capabilities)) {
            showHomeAlert("任务未提交", if (usesV2) "当前环境尚未开启附件上传，请保留附件稍后重试。"
                else "当前电脑仅支持旧版文本输入，无法发送附件。")
            return analytics.blocked("attachments_unavailable")
        }
        if (attachments.isNotEmpty() && input != null && attachments.size > input.maxAttachments) {
            showHomeAlert("附件过多", "当前电脑最多允许选择 ${input.maxAttachments} 个附件。")
            return analytics.blocked("count_limit")
        }
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
        analytics.record("dispatch", "started")
        client.settingsConversation.navigate(device.id, agent?.id ?: "main", null)
        val submittedAttachmentIds = attachments.map { it.id }.toSet()
        val submittedAttachments = attachments.toList()
        val submissionGeneration = ++remoteHomeSubmissionGeneration
        val connection = client.connectionEpoch
        fun checkTarget() {
            check(isCurrentHomeSubmission(submissionGeneration, owner.userId) &&
                remoteClient === client && client.connectionEpoch == connection && workspace?.cloud != true &&
                RemoteHomeSubmissionPolicy.currentTarget(device, selectedHomeDevice, networkAvailable,
                    remoteControlStateStale, client.controlCapabilities?.canSendText == true)) {
                t("任务提交已取消，草稿已保留。")
            }
        }
        val attribution = AndroidAttribution.taskAttribution(this, owner.ownerId)
        consumePermission()
        remoteHomeActiveOperationGeneration = submissionGeneration
        remoteHomeSubmitting = true
        remoteHomeSubmissionStatus = if (submittedAttachments.isEmpty()) "正在创建会话…" else "正在读取附件…"
        if (submittedAttachments.isEmpty()) {
            showOptimisticHomeSession(device, agent, text, 0)
        }
        val submittedThinking = selection.thinking
        Log.i("LobsterRenderer", "Home submission started generation=$submissionGeneration inputV2=$usesV2 attachments=${submittedAttachments.size}")
        val preparationId = UUID.randomUUID().toString().lowercase()
        val preparationStarted = CompletableDeferred<Unit>()
        val preparationFinished = AtomicBoolean(false)
        val preparationWait = RemotePreparationWait(preparationId)
        val preparationTimeoutMessage = L10n.source("电脑准备输入超时，草稿已保留，请稍后重试。")
        val preparationTimeoutJob = if (usesV2) lifecycleScope.launch {
            preparationStarted.await()
            while (true) {
                val remaining = preparationWait.remainingMillis()
                if (remaining <= 0) break
                delay(remaining)
            }
            if (preparationFinished.compareAndSet(false, true) &&
                isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                remoteHomeSubmissionGeneration++
                remoteHomeSubmitting = false
                remoteHomeSubmissionStatus = null
                Log.w("LobsterRemote", "Home preparation timeout generation=$submissionGeneration")
                dismissOptimisticHomeSession()
                showHomeAlert("任务未提交", preparationTimeoutMessage)
                // Local timeout is not a terminal server result. Preserve the
                // original preparation for explicit recovery instead of cancelling it.
            }
        } else null
        lifecycleScope.launch {
            val result = runCatching {
                withContext(Dispatchers.IO) {
                    commandStore.checkPreviousCreate(owner.userId, client)?.let { previous ->
                        withContext(Dispatchers.Main) {
                            if (isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                                previous.sessionId?.let { remoteLocallyCreatedSessionIds = remoteLocallyCreatedSessionIds + it }
                                scheduleRemoteRealtimeRefresh(sessions = true)
                            }
                        }
                        error("已找到上次提交的任务，请查看历史。本次未发送，草稿已保留。")
                    }
                    val draftId = UUID.randomUUID().toString().lowercase()
                    val uploaded = RemoteDraftFile.withUploadFiles(submittedAttachments.mapNotNull { it.draftFile }) {
                        val uploadInputs = submittedAttachments.map(::stageHomeAttachment)
                        check(isCurrentHomeSubmission(submissionGeneration, owner.userId)) { "任务提交已取消。" }
                        withContext(Dispatchers.Main) {
                            checkTarget()
                            if (submittedAttachments.isNotEmpty()) {
                                showOptimisticHomeSession(device, agent, text, submittedAttachments.size)
                                remoteHomeSubmissionStatus = "上传附件 0%"
                            }
                        }
                        if (usesV2) client.uploadInputs(
                            device.id, draftId, uploadInputs, purpose = "create_session", fixedText = text,
                        ) { completed, total ->
                            if (total > 0) runOnUiThread {
                                if (isCurrentHomeSubmission(submissionGeneration, owner.userId) && remoteOptimisticCreate != null) {
                                    remoteHomeSubmissionStatus = "上传附件 ${minOf(100, (completed * 100 / total).toInt())}%"
                                }
                            }
                        } else emptyList()
                    }
                    if (submittedAttachments.isNotEmpty()) withContext(Dispatchers.Main) { checkTarget() }
                    val request = if (usesV2) {
                        preparationWait.start()
                        preparationStarted.complete(Unit)
                        var receipt = client.createPreparation(
                            device.id, text, checkNotNull(agent), selectedModel, submittedThinking,
                            draftId, uploaded, preparationId, onReceipt = preparationWait::update,
                        )
                        withContext(Dispatchers.Main) {
                            if (isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                                remoteHomeSubmissionStatus = "正在创建会话…"
                            }
                        }
                        Log.i("LobsterRemote", "Home preparation created generation=$submissionGeneration status=${receipt.status}")
                        while (receipt.status != "ready" && receipt.status !in setOf("failed", "cancelled", "expired", "invalidated", "bound")) {
                            check(isCurrentHomeSubmission(submissionGeneration, owner.userId)) { "任务提交已取消。" }
                            check(!preparationFinished.get()) { preparationTimeoutMessage }
                            Thread.sleep(1_000)
                            receipt = client.preparation(receipt.id, onReceipt = preparationWait::update)
                        }
                        check(preparationFinished.compareAndSet(false, true)) { preparationTimeoutMessage }
                        if (receipt.status != "ready" && RemoteInputConflict.refreshCatalog(null, receipt.reason))
                            throw RemoteCatalogChanged(RemoteInputPreparationFailure.message(receipt.reason))
                        check(receipt.status == "ready" && !receipt.inputDigest.isNullOrBlank()) {
                            RemoteInputPreparationFailure.message(receipt.reason)
                        }
                        check(isCurrentHomeSubmission(submissionGeneration, owner.userId)) { "任务提交已取消。" }
                        JSONObject().apply {
                            put("commandId", UUID.randomUUID().toString().lowercase())
                            initialPermission?.let { put("initialPermissionPreset", it) }
                            put("type", "create_session"); put("deviceId", device.id); put("inputSchemaVersion", 2)
                            put("expiresAt", client.sendExpiration())
                            put("payload", JSONObject().put("inputPreparationId", receipt.id).put("inputDigest", receipt.inputDigest))
                        }.also { client.checkpointCommand(receipt.id, it) }
                    } else JSONObject().apply {
                        put("commandId", UUID.randomUUID().toString().lowercase())
                        initialPermission?.let { put("initialPermissionPreset", it) }
                        put("type", "create_session"); put("deviceId", device.id); put("expiresAt", client.sendExpiration())
                        put("payload", JSONObject().apply {
                            put("text", text)
                            if (agent != null) { put("agentId", agent.id); put("expectedAgentVersion", agent.version) }
                        })
                    }
                    withContext(Dispatchers.Main) { checkTarget() }
                    val pending = RemotePendingSend(request.getString("commandId"), "__new__", text, request.toString(),
                        scope = checkNotNull(client.commandScope))
                    commandStore.beginCreate(owner.userId, pending)
                    analytics.record("local_result", "accepted", "command_id" to pending.id)
                    client.finishInputRecoveryForCommand(pending.id)
                    // This is the last local boundary before POST. Only an unsent journal is safe to release.
                    try {
                        withContext(Dispatchers.Main) {
                            checkTarget()
                            check(pending.scope == client.commandScope) { t("任务提交已取消，草稿已保留。") }
                            remoteOptimisticCreate = remoteOptimisticCreate?.copy(commandId = pending.id)
                            remoteHomeSubmissionStatus = "正在提交任务…"
                        }
                    } catch (failure: Exception) {
                        commandStore.forgetIfCurrent(owner.userId, pending)
                        throw failure
                    }
                    Log.i("LobsterRemote", "Home command persisted; submitting commandId=${pending.id.takeLast(8)} generation=$submissionGeneration")
                    fun observeCreate(result: RemoteCommandResult?) {
                        val receipt = result?.let {
                            commandStore.recordReceipt(owner.userId, pending, it)?.receipt()
                        }
                        runOnUiThread {
                            if (isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                                remoteOptimisticCreate?.takeIf { it.commandId == pending.id }?.let {
                                    remoteOptimisticCreate = it.copy(commandStatus = receipt?.status ?: "reconciling", runId = receipt?.runId ?: it.runId)
                                }
                            }
                        }
                    }
                    var command = pending.postTracked({ commandStore.recordRejection(owner.userId, pending, it) }) {
                        check(pending.scope == client.commandScope && isCurrentHomeSubmission(submissionGeneration, owner.userId))
                        client.sendMessageReconciled(request, attribution, ::observeCreate)
                    }
                    var pollDelay = 3_000L
                    var failedChecks = 0
                    while (command.sessionId == null && command.status !in setOf("applied", "expired", "rejected")) {
                        delay(pollDelay)
                        if (!withContext(Dispatchers.Main) { isCurrentHomeSubmission(submissionGeneration, owner.userId) }) {
                            throw kotlinx.coroutines.CancellationException("Submission superseded")
                        }
                        val queried = try {
                            client.command(pending.id)
                        } catch (error: Exception) {
                            if (!RemoteCommandSubmissionPolicy.shouldReconcile(error) || ++failedChecks >= 3) {
                                throw IllegalStateException("正在核对上次创建的任务，草稿已保留。", error)
                            }
                            pollDelay = maxOf((pollDelay * 2).coerceAtMost(30_000L),
                                (error as? RemoteApiException)?.retryAfterMs?.toLong() ?: 0L)
                            observeCreate(null)
                            continue
                        }
                        failedChecks = 0
                        pollDelay = 3_000L
                        command = RemoteCommandSubmissionPolicy.merge(command, queried) ?: continue
                        observeCreate(command)
                    }
                    // Freeze the submission result before session refresh or UI reconciliation.
                    analytics.commandResult(Result.success(command))
                    Log.i("LobsterRemote", "Home command response commandId=${pending.id.takeLast(8)} status=${command.status} hasSession=${command.sessionId != null}")
                    if (command.status in setOf("rejected", "expired")) {
                        commandStore.forgetIfCurrent(owner.userId, pending)
                        val reason = command.error ?: "新任务未能执行，请检查电脑状态后重试。"
                        if (command.catalogConflict) throw RemoteCatalogChanged(reason)
                        error(reason)
                    }
                    val sessionId = command.sessionId ?: error("服务端未返回会话信息，请稍后重试。")
                    commandStore.forgetIfCurrent(owner.userId, pending)
                    withContext(Dispatchers.Main) {
                        if (isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                            promoteOptimisticHomeSession(sessionId, command.id, device, agent, command.runId)
                            if (draft.trim() == text) {
                                draft = ""
                                draftSaveJob?.cancel()
                                runCatching { commandStore.saveDraft(owner.userId, "__new__", "") }
                            }
                            attachments.removeAll { it.id in submittedAttachmentIds }
                            submittedAttachments.forEach(::releaseAttachment)
                            remoteHomeSubmitting = false
                            remoteHomeSubmissionStatus = null
                            if (screen == Screen.SESSION_DETAIL && selectedSession?.id == sessionId) {
                                fetchRemoteMessages(silent = true)
                            }
                        }
                    }
                    var session: RemoteSessionSummary? = null
                    repeat(8) {
                        if (session == null) {
                            session = runCatching { client.sessions(device.id).items.firstOrNull { item -> item.id == sessionId } }.getOrNull()
                            if (session == null) Thread.sleep(750)
                        }
                    }
                    command to session
                }
            }
            result.exceptionOrNull()?.let(analytics::failure)
            preparationTimeoutJob?.cancel()
            if (remoteHomeActiveOperationGeneration == submissionGeneration) {
                remoteHomeActiveOperationGeneration = null
            }
            if (submissionGeneration != remoteHomeSubmissionGeneration) {
                submittedAttachments.filter { item -> attachments.none { it.id == item.id } }.forEach(::releaseAttachment)
            }
            if (!isCurrentHomeSubmission(submissionGeneration, owner.userId)) {
                Log.i("LobsterRemote", "Home submission result discarded after cancellation or account change generation=$submissionGeneration")
                return@launch
            }
            remoteHomeSubmitting = false
            result.onSuccess { (_, session) ->
                session?.let { authoritative ->
                    if (selectedSession?.id == authoritative.id && displayedReadSeq == null) {
                        selectedSession = authoritative.copy(
                            deviceHostName = authoritative.deviceHostName ?: device.hostName,
                            agentName = authoritative.agentName ?: agent?.name,
                            agentIcon = if (authoritative.agentId != null) authoritative.agentIcon else agent?.icon,
                            agentVersion = if (authoritative.agentId != null) authoritative.agentVersion else agent?.version,
                        )
                    }
                    remoteSessions = (listOf(authoritative) + remoteSessions).distinctBy { it.id }
                }
                if (screen == Screen.SESSION_DETAIL && selectedSession?.id == remoteOptimisticCreate?.sessionId) {
                    fetchRemoteMessages(silent = true)
                }
            }.onFailure { error ->
                Log.w("LobsterRemote", "Home submission failed generation=$submissionGeneration type=${error.javaClass.simpleName}")
                remoteHomeSubmissionStatus = null
                dismissOptimisticHomeSession()
                if (RemoteInputConflict.refreshCatalog(error)) refreshExecutionMetadata(device)
                val uncertain = runCatching { commandStore.loadPending(owner.userId, "__new__")?.isFailure == false }
                    .getOrDefault(true)
                if (uncertain) showHomeAlert("正在核对提交结果", "正在核对上次创建的任务，草稿已保留。")
                else showHomeAlert("任务未提交", RemoteCommandMessages.forError(error))
            }
        }
    }

    private fun showOptimisticHomeSession(
        device: RemoteDesktop,
        agent: RemoteAgentCatalogItem?,
        text: String,
        attachmentCount: Int,
    ) {
        flushPendingDraftSave()
        remoteDetailDraft = ""
        remotePendingSend = null
        remoteCommandStoreBlocked = false
        remoteRestoreBlocked = false
        detailModelDraftSubmission.selectionChanged()
        selectedDetailModelKey = "__keep_session__"
        selectedDetailThinking = null
        remoteCommandGeneration++
        remoteDetailVoiceEditFocusRequest = 0
        clearRemoteDetailAttachments()
        remoteDetailMetadata = homeOptions(device)?.metadata?.value
        remoteDetailMetadataLoading = false
        remoteDetailSubmissionStatus = null
        remoteOptimisticContinuation = null
        val pendingId = "pending:${UUID.randomUUID().toString().lowercase()}"
        val now = java.time.Instant.now().toString()
        remoteOptimisticCreate = RemoteOptimisticCreate(pendingId, device.id, text, attachmentCount)
        selectedSession = RemoteSessionSummary(
            id = pendingId,
            deviceId = device.id,
            deviceName = device.displayName,
            title = "新任务",
            preview = text,
            updatedAt = now,
            runStatus = null,
            controlVersion = "0",
            deviceHostName = device.hostName,
            agentId = agent?.id,
            agentName = agent?.name,
            agentIcon = agent?.icon,
            syncStatus = "syncing",
        )
        sessionDetailBackScreen = Screen.HOME
        remoteDetailEpoch++
        decisionReadySessionId = null
        remoteReadBaselineGeneration = null
        remoteMessageGeneration++
        remoteMessages = emptyList()
        remoteMessagesCursor = null
        remoteMessagesLoading = false
        remoteMessagesResolvingShortHistory = false
        remoteHistoryLoading = false
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.reset()
        remoteMessagesError = null
        remoteApprovals = emptyList()
        submittedApprovalCommands.clear()
        remoteApprovalBusyId = null
        remoteQuestions = emptyList()
        remoteQuestionBusyId = null
        remoteTools = emptyList()
        remoteToolsCursor = null
        remoteToolsLoading = false
        remoteToolsError = null
        screen = Screen.SESSION_DETAIL
    }

    private fun promoteOptimisticHomeSession(
        sessionId: String,
        commandId: String,
        device: RemoteDesktop,
        agent: RemoteAgentCatalogItem?,
        runId: String?,
    ) {
        val optimistic = remoteOptimisticCreate ?: return
        val wasVisible = screen == Screen.SESSION_DETAIL && selectedSession?.id == optimistic.sessionId
        val localSessionId = optimistic.sessionId
        remoteOptimisticCreate = optimistic.copy(sessionId = sessionId, commandId = commandId, runId = runId)
        val temporary = RemoteSessionSummary(
            id = sessionId,
            deviceId = device.id,
            deviceName = device.displayName,
            title = "新任务",
            preview = optimistic.text,
            updatedAt = java.time.Instant.now().toString(),
            runStatus = null,
            controlVersion = "0",
            deviceHostName = device.hostName,
            agentId = agent?.id,
            agentName = agent?.name,
            agentIcon = agent?.icon,
            syncStatus = "syncing",
        )
        remoteSessions = (listOf(temporary) + remoteSessions).distinctBy { it.id }
        remoteLocallyCreatedSessionIds = remoteLocallyCreatedSessionIds + sessionId
        if (selectedSession?.id == localSessionId) {
            selectedSession = temporary
            if (remoteDetailDraft.isNotEmpty()) persistCurrentRemoteDraft("create_acknowledged")
            remoteMessageGeneration++
            remoteMessagesError = null
            remoteMessagesLoading = false
            if (wasVisible) refreshRemoteDetailMetadata()
        } else {
            if (selectedSession?.id == localSessionId) selectedSession = null
            remoteOptimisticCreate = null
        }
        Log.i("LobsterRenderer", "Home session promoted commandId=${commandId.takeLast(8)} visible=$wasVisible")
    }

    private fun dismissOptimisticHomeSession() {
        val optimistic = remoteOptimisticCreate ?: return
        remoteOptimisticCreate = null
        if (selectedSession?.id != optimistic.sessionId && selectedSession?.id?.startsWith("pending:") != true) return
        selectedSession = null
        remoteMessages = emptyList()
        remoteTools = emptyList()
        remoteMessagesError = null
        remoteMessagesLoading = false
        if (screen == Screen.SESSION_DETAIL) screen = Screen.HOME
    }

    private fun leaveRemoteSessionDetail() {
        remoteConversationAlert = null
        if (remoteOptimisticCreate?.sessionId == selectedSession?.id) {
            Log.i("LobsterRenderer", "Leaving new task detail; submission continues busy=$remoteHomeSubmitting")
            remoteRealtime.watchSession(null, null)
            // Keep the draft and optimistic record until the command succeeds or fails.
            // Navigating back does not cancel a command that may already be accepted.
        }
        screen = sessionDetailBackScreen
    }

    private fun closeUnavailableRemoteSessionDetail() {
        remoteConversationAlert = null
        showRemoteSessionMenu = false
        showRemoteDeleteConfirmation = false
        val target = Screen.valueOf(
            AppDrawerNavigation.sessionDetailClosedRoute(screen.name, sessionDetailBackScreen.name)
        )
        if (screen != target) screen = target
    }

    private fun stageCloudAttachment(file: HomeAttachment, limit: Long): CloudUploadFile {
        val uri = file.uri
        return if (uri != null && (!file.isImage || file.originalMimeType != null)) {
            val name = if (file.originalMimeType != null) file.label else runCatching {
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                    if (it.moveToFirst()) it.getString(0)?.take(180) else null
                }
            }.getOrNull() ?: file.label
            val mime = file.originalMimeType ?: contentResolver.getType(uri) ?: mimeTypeForName(file.label)
            contentResolver.openInputStream(uri)?.use { CloudUploadFile.stage(name, mime, it, cacheDir, limit) }
                ?: error("无法读取所选附件，请重新选择。")
        } else CloudUploadFile(stageHomeAttachment(file))
    }

    private fun stageHomeAttachment(attachment: HomeAttachment): RemoteUploadInput =
        attachment.draftFile?.upload { prepareAttachment(attachment) } ?: prepareAttachment(attachment)

    private fun prepareAttachment(attachment: HomeAttachment): RemoteUploadInput {
        val uri = attachment.uri
        if (uri != null) {
            attachment.originalMimeType?.let { mime ->
                val bytes = contentResolver.openInputStream(uri)?.use(::readAttachmentBytes)
                    ?: error("无法读取所选附件，请重新选择。")
                return RemoteUploadInput(attachment.label, mime, bytes, attachment.isImage)
            }
            var fileName = attachment.label
            runCatching {
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0)?.takeIf(String::isNotBlank)?.let { fileName = it.take(180) }
                }
            }
            if (attachment.isImage) {
                val bitmap = decodeUploadImage(uri)
                    ?: error("无法读取所选图片，请重新选择。")
                try {
                    val output = ByteArrayOutputStream()
                    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output)) {
                        "无法读取所选图片，请重新选择。"
                    }
                    return RemoteUploadInput("image-${attachment.id}.jpg", "image/jpeg", output.toByteArray(), true)
                } finally {
                    bitmap.recycle()
                }
            }
            val mime = contentResolver.getType(uri) ?: mimeTypeForName(fileName)
            val bytes = contentResolver.openInputStream(uri)?.use(::readAttachmentBytes)
                ?: error("无法读取所选附件，请重新选择。")
            return RemoteUploadInput(fileName, mime, bytes, false)
        }
        val bitmap = attachment.previewBitmap ?: error("无法读取所选附件，请重新选择。")
        val output = ByteArrayOutputStream()
        check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, output)) { "无法读取所选附件，请重新选择。" }
        return RemoteUploadInput("camera-${attachment.id}.jpg", "image/jpeg", output.toByteArray(), true)
    }

    private fun decodeUploadImage(uri: Uri): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (bounds.outWidth / sample > 2_048 || bounds.outHeight / sample > 2_048) sample *= 2
        val decoded = contentResolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
        } ?: return null
        val largest = maxOf(decoded.width, decoded.height)
        if (largest <= 2_048) return decoded
        val scale = 2_048f / largest
        return Bitmap.createScaledBitmap(
            decoded,
            maxOf(1, (decoded.width * scale).toInt()),
            maxOf(1, (decoded.height * scale).toInt()),
            true,
        ).also { scaled -> if (scaled !== decoded) decoded.recycle() }
    }

    private fun mimeTypeForName(fileName: String): String = when (fileName.substringAfterLast('.', "").lowercase()) {
        "md" -> "text/markdown"
        "txt", "js", "jsx", "ts", "tsx", "py", "java", "go", "rs", "c", "h", "cpp", "hpp", "css", "sql", "sh" -> "text/plain"
        "csv" -> "text/csv"
        "json" -> "application/json"
        "yaml", "yml" -> "application/yaml"
        "xml" -> "application/xml"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "webp" -> "image/webp"
        "gif" -> "image/gif"
        "pdf" -> "application/pdf"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "mp3" -> "audio/mpeg"
        "wav" -> "audio/wav"
        "m4a" -> "audio/mp4"
        "mp4" -> "video/mp4"
        "mov" -> "video/quicktime"
        "webm" -> "video/webm"
        else -> "application/octet-stream"
    }

    private fun readAttachmentBytes(input: java.io.InputStream): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            check(output.size() + count <= RemoteDraftFile.MAX_BYTES) { "单个附件大小超过当前客户端允许的上限。" }
            output.write(buffer, 0, count)
        }
        check(output.size() > 0) { "无法读取所选附件，请重新选择。" }
        return output.toByteArray()
    }

    private fun openUpdatePage() {
        if (!openAppUpdatePage(this)) toast("无法打开链接")
    }

    private fun subscriptionBenefitsChanged(owner: String, promotions: MobilePromotions) {
        val account = user?.takeIf { it.ownerId == owner } ?: return
        promotions.invalidateTrial()
        reloadProfile(account)
    }

    private fun trialEntry(promotions: MobilePromotions): (() -> Unit)? {
        if (promotions.trial?.visibleInAccount(profileContent?.subscription) != true) return null
        return { openPromotion(promotions, MobileRoute.TRIAL) }
    }

    @Composable
    private fun ProfileScreen(availableVersion: String?, promotions: MobilePromotions) {
        val account = user
        LaunchedEffect(account?.userId) {
            if (account == null) resetProfile() else reloadProfile(account)
        }
        PageScaffold(t("我的"), onBack = ::back, centered = true,
            compactProfileHeader = true) { modifier ->
            ProfileOverview(modifier = modifier,
                name = account?.takeIf { it.enterpriseId != null }?.phone?.let { maskPhoneNumber(it, it) }
                    ?: account?.maskedDisplayName ?: profileContent?.displayName ?: t("未登录"),
                isTeam = account?.enterpriseId != null,
                team = profileContent?.team?.takeIf { it.team.id == account?.enterpriseId },
                openTeam = { path ->
                    LoginGateway.browserLogin?.portalBase(AppConfiguration.apiBaseUrl.toExternalForm())
                        ?.let { openAboutLink("$it#/enterprise/$path") }
                },
                language = languagePreferenceTitle(languageStore.preference),
                balanceLabel = t("可用积分"), planName = profilePlanName(),
                isFreeUser = profileContent?.subscription?.isTrial == true,
                languageLabel = L10n.text("profile.language.title", languageStore.language),
                privacyLabel = t("隐私与权限"), logoutLabel = t("退出登录"),
                onPurchase = if (BuildConfig.SUBSCRIPTIONS_ENABLED) ({
                    purchaseReturnScreen = Screen.PROFILE
                    requireLogin(Screen.PROFILE_PURCHASE)
                }) else null,
                onTrial = if (account?.enterpriseId == null) trialEntry(promotions) else null,
                onBilling = if (account?.enterpriseId == null) ({ requireLogin(Screen.PROFILE_BILLING) }) else null,
                onUsage = { usageReturnScreen = Screen.PROFILE; requireLogin(Screen.PROFILE_USAGE) },
                onLanguage = { recordNavigation(RLogContract.page(Screen.PROFILE_LANGUAGE.name), "profile"); screen = Screen.PROFILE_LANGUAGE },
                appearance = appearanceStore, languageCode = languageStore.language,
                beforeClearCache = ::prepareStorageConversationClear,
                onFontSize = { recordNavigation(RLogContract.page(Screen.PROFILE_FONT_SIZE.name), "profile"); screen = Screen.PROFILE_FONT_SIZE },
                onPrivacy = { recordNavigation(RLogContract.page(Screen.PROFILE_PRIVACY.name), "profile"); screen = Screen.PROFILE_PRIVACY },
                onFeedback = { requireLogin(Screen.PROFILE_HELP) },
                onAbout = { recordNavigation(RLogContract.page(Screen.PROFILE_ABOUT.name), "profile"); screen = Screen.PROFILE_ABOUT },
                onVersion = ::openUpdatePage,
                availableAppVersion = availableVersion,
                onLogout = { showLogoutConfirmation = true },
                onAccountClosure = account?.takeIf { it.browserOrigin == null }?.let { current -> {
                    accountClosure.start(current)
                    recordNavigation("accountClosure", "profile")
                    screen = Screen.ACCOUNT_CLOSURE
                } },
            ) {
                when {
                    profileLoading -> LobsterActivityIndicator()
                    profileError != null -> TextButton(onClick = { account?.let(::reloadProfile) }) {
                        Text(t("重试"), color = MaterialTheme.colorScheme.error, style = LobsterTypography.ButtonLabel)
                    }
                    else -> Text(profileContent?.creditsBalance?.toBigDecimalOrNull()?.let(UsageFormat::credits)
                        ?: profileContent?.creditsBalance ?: "—",
                        color = if (isLobsterInDarkTheme()) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = LobsterTypography.SecondaryBody)
                }
            }
        }
    }

    @Composable
    private fun ProfileStorageScreen() {
        PageScaffold(storageText("存储空间", "Storage", languageStore.language), onBack = ::back,
            centered = true, compactProfileHeader = true, backEnabled = !storageCleaning) { modifier ->
            StorageSpaceScreen(applicationContext, languageStore.language, modifier,
                onBusy = { storageCleaning = it }, onClearConversations = ::prepareStorageConversationClear)
        }
    }

    private fun prepareStorageConversationClear() {
        // Invalidate reads only. Sending/preparation generations and composer state survive.
        storageConversationCleared = true
        storageContentEpoch++
        remoteMessageGeneration++
        snapshotRetry.cancel()
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.resetBaseline()
        decisionReadySessionId = null
        remoteReadBaselineGeneration = null
        partialReadReply = null
        displayedReadSeq = null
        remoteMessagesCursor = null
        remoteToolsCursor = null
        remoteHistoryLoaded = false
        remoteToolHistoryLoaded = false
        remoteMessagesLoading = false
        remoteToolsLoading = false
        remoteHistoryLoading = false
        remoteMessagesResolvingShortHistory = false
        if (selectedSession?.id?.startsWith("pending:") != true) {
            remoteMessages = emptyList()
            remoteTools = emptyList()
            remoteApprovals = emptyList()
            remoteQuestions = emptyList()
            remoteReplyContent = emptyMap()
            remoteReplyContentLoading = emptySet()
            remoteReplyContentErrors = emptyMap()
            remoteAttachmentImages = emptyMap()
            remoteAttachmentImageLoading = emptySet()
            remoteAttachmentImageErrors = emptySet()
            remoteDetailStaleSessionId = selectedSession?.id
        }
    }

    @Composable
    private fun ProfileHelpScreen() {
        PageScaffold(feedbackText("帮助与反馈", "Help & Feedback", languageStore.language), onBack = ::back,
            centered = true, compactProfileHeader = true) { modifier ->
            HelpFeedbackScreen(languageStore.language, modifier, onFeedback = {
                feedbackState.configure(user?.ownerId)
                FeedbackDiagnostics.record(DiagnosticEvent.FEEDBACK_OPENED)
                requireLogin(Screen.PROFILE_FEEDBACK)
            })
        }
    }

    @Composable
    private fun ProfileFeedbackScreen() {
        val account = user ?: return
        val app = applicationContext
        val api = remember(account.ownerId) {
            val stamp = LoginGateway.sessionGeneration()
            FeedbackService(token = { force, rejected ->
                LoginGateway.businessAccessToken(app, account, LoginGateway.currentSession(app), force, rejected)
            }, isCurrent = {
                LoginGateway.sessionGeneration() == stamp &&
                    runCatching { AccountStore(app).read()?.ownerId == account.ownerId }.getOrDefault(false)
            }, exportLogs = { FeedbackDiagnostics.export(account.ownerId) })
        }
        PageScaffold(feedbackText("意见反馈", "Feedback", languageStore.language), onBack = ::back,
            centered = true, compactProfileHeader = true, backEnabled = !feedbackState.busy,
            actions = {
                if (LocalConfiguration.current.screenWidthDp >= 600 && WindowInsets.ime.getBottom(LocalDensity.current) > 0) {
                    val keyboard = LocalSoftwareKeyboardController.current
                    val focus = LocalFocusManager.current
                    val label = feedbackText("收起键盘", "Hide keyboard", languageStore.language)
                    IconButton(onClick = {
                        focus.clearFocus()
                        keyboard?.hide()
                        feedbackState.commitEditor()
                    }, modifier = Modifier.semantics { contentDescription = label }) {
                        ProfileSymbol(R.drawable.profile_hide_keyboard, 21.dp, drawerPalette().primary)
                    }
                }
            }) { modifier ->
            FeedbackScreen(feedbackState, languageStore.language, modifier,
                onSubmit = { feedbackState.submit(api) },
                onPolicy = { openPolicy("个人信息处理规则", BuildConfig.PRIVACY_URL) },
                onDiscard = { feedbackState.reset(); screen = Screen.PROFILE_HELP },
                onLogin = { screen = Screen.LOGIN_METHOD },
                onSuccess = {
                    feedbackState.reset(); screen = Screen.PROFILE_HELP
                })
        }
    }

    @Composable
    private fun ProfilePricingScreen() {
        // Reading the existing observable environment toggle invalidates this scope on a switch.
        val environment = remember(testModeEnabled) { AppConfiguration.capture() }
        ModelPricingScreen(languageStore.language, environment, navigation = {
            Box(Modifier.fillMaxWidth().height(56.dp), contentAlignment = Alignment.Center) {
                Text(pricingText("title", languageStore.language), color = titleTextColor(), style = LobsterTypography.NavigationTitle)
                IconButton(onClick = ::back, modifier = Modifier.align(Alignment.CenterStart).size(48.dp)) {
                    ProfileNavigationIcon(LobsterIconName.ChevronLeft, t("返回"))
                }
            }
        })
    }

    @Composable
    private fun ProfileBillingScreen() {
        val account = user ?: return
        val environment = remember(testModeEnabled) { AppConfiguration.capture() }
        val service = remember(account.ownerId, environment) {
            BillingService(environment, isCurrent = { user?.ownerId == account.ownerId }, token = { force, rejected ->
                val session = LoginGateway.currentSession(applicationContext)
                LoginGateway.businessAccessToken(applicationContext, account, session, force, rejected)
            })
        }
        PageScaffold(billingText("title", languageStore.language), onBack = ::back,
            centered = true, compactProfileHeader = true) { modifier ->
            androidx.compose.runtime.key(service) {
                BillingScreen(service, languageStore.language, modifier) {
                    profileLoginReturn = account.ownerId to Screen.PROFILE_BILLING
                    screen = Screen.LOGIN_METHOD
                }
            }
        }
    }

    @Composable
    private fun ProfileUsageScreen(promotions: MobilePromotions, activityOnly: Boolean = false) {
        val account = user ?: return
        val owner = account.ownerId to AppConfiguration.capture()
        val page = remember(owner, activityOnly) {
            if (usageOwner != owner) {
                usagePages.clear()
                usageOwner = owner
            }
            usagePages.getOrPut(activityOnly) {
                val api = UsageService(token = { force, rejected ->
                    val session = LoginGateway.currentSession(applicationContext)
                    LoginGateway.businessAccessToken(applicationContext, account, session, force, rejected)
                }, log = { Log.i("LobsterUsage", it) })
                UsageState(api, { Log.i("LobsterUsage", it) })
            }
        }
        PageScaffold(usageText(if (activityOnly) "activity" else "title", languageStore.language), onBack = ::back,
            centered = true, compactProfileHeader = true, actions = {
                if (!activityOnly) IconButton(onClick = { screen = Screen.PROFILE_USAGE_ACTIVITY }) {
                    ProfileNavigationIcon(LobsterIconName.UsageChart, usageText("activity", languageStore.language))
                }
            }) { modifier ->
            UsageScreen(page.api, account.maskedDisplayName, languageStore.language, modifier, activityOnly = activityOnly,
                focusRecords = focusUsageRecords, onRecordsFocused = { focusUsageRecords = false },
                state = page, onBalanceChanged = { value ->
                    if (profileOwnerId == account.userId) profileContent = profileContent?.copy(creditsBalance = value)
                },
                initialBalance = profileContent?.creditsBalance,
                onTrial = if (activityOnly) null else trialEntry(promotions),
                onUpgrade = if (BuildConfig.SUBSCRIPTIONS_ENABLED && profileContent?.subscription?.isTrial == true) ({
                    purchaseReturnScreen = Screen.PROFILE_USAGE
                    requireLogin(Screen.PROFILE_PURCHASE)
                }) else null,
                onLogin = {
                    profileLoginReturn = account.ownerId to if (activityOnly) Screen.PROFILE_USAGE_ACTIVITY else Screen.PROFILE_USAGE
                    Log.i("LobsterRenderer", "Usage reauthentication requested")
                    screen = Screen.LOGIN_METHOD
                })
        }
    }

    @Composable
    private fun ProfileLanguageScreen() {
        PageScaffold(L10n.text("profile.language.title", languageStore.language),
            onBack = { screen = Screen.PROFILE }, centered = true, compactProfileHeader = true) { modifier ->
            ProfileLanguageOptions(modifier, AppLanguagePreference.entries.map(::languagePreferenceTitle),
                AppLanguagePreference.entries.indexOf(languageStore.preference),
                L10n.text("language.selection.selected", languageStore.language)) { index ->
                if (languageStore.preference != AppLanguagePreference.entries[index]) LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                languageStore.select(AppLanguagePreference.entries[index])
            }
        }
    }

    @Composable
    private fun ProfileFontSizeScreen() {
        PageScaffold(L10n.text("profile.font_size.title", languageStore.language),
            onBack = { screen = Screen.PROFILE }, centered = true, compactProfileHeader = true) { modifier ->
            ProfileFontSizeContent(modifier, languageStore.language, appearanceStore.followsSystemFont, appearanceStore.fontStep,
                onFollowSystem = { follow ->
                    if (appearanceStore.followsSystemFont != follow) {
                        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                        appearanceStore.saveFont(follow, appearanceStore.fontStep)
                    }
                },
                onStep = { step ->
                    if (appearanceStore.followsSystemFont || appearanceStore.fontStep != step) {
                        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                        appearanceStore.saveFont(false, step)
                    }
                })
        }
    }

    private fun languagePreferenceTitle(preference: AppLanguagePreference): String = when (preference) {
        AppLanguagePreference.SYSTEM -> L10n.text("language.preference.system", languageStore.language)
        AppLanguagePreference.SIMPLIFIED_CHINESE -> L10n.text("language.preference.simplified_chinese", languageStore.language)
        AppLanguagePreference.ENGLISH -> L10n.text("language.preference.english", languageStore.language)
    }

    @Composable
    private fun ProfilePrivacyScreen() {
        val analyticsPreferences = remember { RLogPreferences.create(applicationContext) }
        var analyticsEnabled by remember { mutableStateOf(analyticsPreferences.enabled) }
        val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
        var statuses by remember(languageStore.language) { mutableStateOf(emptyList<String>()) }
        DisposableEffect(owner, languageStore.language) {
            val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
                if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) {
                    val allowed = t("已开启")
                    val off = t("未开启")
                    fun status(permission: String) =
                        if (ContextCompat.checkSelfPermission(this@MainActivity, permission) == PackageManager.PERMISSION_GRANTED) allowed else off
                    statuses = listOf(storageText("系统选取", "System picker", languageStore.language),
                        status(Manifest.permission.CAMERA), status(Manifest.permission.RECORD_AUDIO))
                }
            }
            owner.lifecycle.addObserver(observer)
            onDispose { owner.lifecycle.removeObserver(observer) }
        }
        PageScaffold(t("隐私与权限"), onBack = { screen = Screen.PROFILE }, centered = true,
            compactProfileHeader = true) { modifier ->
            ProfilePermissionOptions(modifier,
                t("前往系统设置可随时开启或关闭各项权限。"),
                listOf(t("相册"), t("相机"), t("麦克风")), t("去设置"), statuses = statuses,
                descriptions = listOf(t("发送图片、视频与反馈截图"), t("拍摄并发送照片"), t("语音输入与转文字")),
                onSettings = ::openAppSettings,
                footer = {
                    ProfileUsageAnalyticsOption(analyticsEnabled, t("帮助改进 LobsterAI"),
                        t("允许发送基础使用统计，帮助我们改进功能体验。不会上传对话内容、文件内容或 API Key。")) { enabled ->
                        AppAnalytics.setUsageAnalyticsEnabled(application, enabled)
                        analyticsEnabled = analyticsPreferences.enabled
                    }
                })
        }
    }

    private fun resetTestModeUnlock() {
        testModeHandler.removeCallbacks(testModeTimeout)
        testModeGesture.reset()
        testModeUnlocked = false
    }

    private fun onAboutLogoTap() {
        if (testModeEnabled || testModeUnlocked || screen != Screen.PROFILE_ABOUT) return
        val now = SystemClock.uptimeMillis()
        if (testModeGesture.tap(now)) {
            testModeHandler.removeCallbacks(testModeTimeout)
            testModeUnlocked = true
        } else {
            testModeHandler.removeCallbacks(testModeTimeout)
            testModeHandler.postAtTime(testModeTimeout, checkNotNull(testModeGesture.deadline))
        }
    }

    private fun setTestMode(enabled: Boolean) {
        if (enabled == testModeEnabled) return
        val next = if (enabled) AppEnvironment.TEST else AppEnvironment.PRODUCTION
        try { if (!AppConfiguration.select(next)) return }
        catch (error: Exception) { toast(error.message ?: "保存服务环境失败"); return }
        browserLogin.cancel()
        LoginGateway.environmentChanged()
        if (user?.enterpriseId != null && user?.browserOrigin == null) {
            clearSignedInState()
            screen = Screen.LOGIN_METHOD
        }
        user?.browserOrigin?.let { previousOrigin ->
            BusinessSessionStore(this, previousOrigin).clear()
            clearSignedInState(logoutProvider = false)
            screen = Screen.LOGIN_METHOD
        }
        AndroidAttribution.observe(this, user?.ownerId)
        checkInLoginEnvironment = null
        resetTestModeUnlock()
        cancelVoiceInput()
        voiceInputInstance = null
        resetProfile()
        clearRemoteDevices()
        feedbackState.reset()
        remoteHomeActiveOperationGeneration = null
        clearHomeAttachments()
        pendingCameraUri?.let(::deleteTemporaryAttachment)
        pendingCameraUri = null
        pendingCameraDestination = null
        showAttachmentMenu = false
        draft = ""
        remoteOptimisticCreate = null
        remoteCommandStore = RemoteCommandStore(this)
        profileHttp = createProfileHttp()
        profileProvider = ProfileContentProvider(profileHttp, profileHttp, profileHttp)
        testModeEnabled = enabled
        user?.let { account ->
            selectedRemoteDeviceId = loadPreferredRemoteDevice(account.userId)
            preferredRemoteDeviceName = loadPreferredRemoteDeviceName(account.userId)
            reloadProfile(account)
            refreshRemoteHome()
        }
        Log.i("LobsterAI", "Environment switched environment=${next.name.lowercase()} api_host=${next.apiBaseUrl.host}")
    }

    @Composable
    private fun ProfileAboutScreen() {
        PageScaffold(L10n.text("profile.about.title", languageStore.language), onBack = { screen = Screen.PROFILE }, centered = true, compactProfileHeader = true) { modifier ->
            Column(modifier.background(profileCanvas()), horizontalAlignment = Alignment.CenterHorizontally) {
                Column(
                    Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationContentInset().padding(horizontal = 16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(16.dp))
                    Image(painterResource(R.drawable.launch_logo), contentDescription = "LobsterAI",
                        modifier = Modifier.size(64.dp).clip(RoundedCornerShape(16.dp)).border(.5.dp, drawerPalette().separator, RoundedCornerShape(16.dp))
                            .clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = ::onAboutLogoTap))
                    Spacer(Modifier.height(8.dp))
                    Text(if (languageStore.language == AppLanguage.ENGLISH) "Version ${BuildConfig.VERSION_NAME}"
                        else "版本 ${BuildConfig.VERSION_NAME}",
                        color = drawerPalette().secondary,
                        style = LobsterTypography.SecondaryBody)
                    Spacer(Modifier.height(16.dp))
                    ProfileAboutMenu(listOf("服务协议", "个人信息处理规则", "个人信息收集清单", "第三方信息共享清单")) { title ->
                        when (title) {
                            "服务协议" -> openPolicy("服务协议", BuildConfig.TERMS_URL)
                            "个人信息处理规则" -> openPolicy(title, BuildConfig.PRIVACY_URL)
                            "个人信息收集清单" -> openPolicy(title, BuildConfig.PERSONAL_INFORMATION_URL)
                            "第三方信息共享清单" -> openPolicy(title, BuildConfig.THIRD_PARTY_SHARING_URL)
                        }
                    }
                    Spacer(Modifier.height(ProfileVisuals.sectionSpacing))
                    ProfileOpenSourceCard(languageStore.language, ::openAboutLink)
                    Spacer(Modifier.height(24.dp))
                }
                Row(
                    modifier = Modifier.padding(bottom = 20.dp)
                        .clickable(role = androidx.compose.ui.semantics.Role.Button) {
                            openAboutLink("https://beian.miit.gov.cn/")
                        }
                        .heightIn(min = 48.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("浙ICP备2023037206号-67A",
                        color = drawerPalette().tertiary,
                        style = LobsterTypography.Caption)
                    ProfileDisclosure(drawerPalette().tertiary, 11.dp)
                }
            }
        }
    }

    @Composable
    private fun ProfileAboutMenu(items: List<String>, onClick: (String) -> Unit) {
        Column(Modifier.fillMaxWidth().profileCard()) {
            if (testModeUnlocked || testModeEnabled) {
                Row(Modifier.fillMaxWidth().heightIn(min = 54.dp)
                    .padding(horizontal = 18.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(t("测试模式"), Modifier.weight(1f), color = drawerPalette().primary, style = LobsterTypography.Body.copy(fontSize = 15.sp))
                    LobsterSwitch(testModeEnabled, contentDescription = t("测试模式"), onCheckedChange = ::setTestMode)
                }
                HorizontalDivider(Modifier.padding(start = 18.dp, end = 18.dp), thickness = .5.dp, color = drawerPalette().separator)
            }
            items.forEach { title ->
                ProfileAboutRow(t(title)) { onClick(title) }
                HorizontalDivider(Modifier.padding(horizontal = 18.dp), thickness = .5.dp, color = drawerPalette().separator)
            }
            ProfileAboutRow(L10n.text("profile.about.source_code", languageStore.language),
                subtitle = AppConfiguration.REPOSITORY_URL) {
                openAboutLink(AppConfiguration.REPOSITORY_URL)
            }
            HorizontalDivider(Modifier.padding(horizontal = 18.dp), thickness = .5.dp, color = drawerPalette().separator)
            ProfileAboutRow(L10n.text("profile.about.license", languageStore.language),
                detail = L10n.text("profile.about.license_mit", languageStore.language)) {
                openAboutLink(AppConfiguration.LICENSE_URL)
            }
        }
    }

    private fun openAboutLink(url: String) {
        runCatching { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
            .onFailure { toast("无法打开链接") }
    }

    @Composable
    private fun LegalDocumentScreen() {
        val document = legalDocument ?: return
        PageScaffold(t(document.title).removeSurrounding("《", "》"), onBack = ::closeLegalDocument, centered = true,
            closeNavigation = document.url == CLOSURE_MANUAL_URL, scrollBehindNavigation = false,
            navigationGlass = false,
            secondaryHeader = { HorizontalDivider(thickness = 0.5.dp, color = drawerPalette().separator) }) { modifier ->
            PolicyWebContent(document.url, modifier, enableScript = document.url == CLOSURE_MANUAL_URL)
        }
    }

    private fun openAppSettings() {
        val analytics = AppAnalytics.begin(RLogAction.HELP, "operation" to "open_system_settings", "page" to "privacy")
        runCatching {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$packageName")))
        }.onSuccess { analytics.record("end", "accepted") }.onFailure { analytics.record("end", "failed"); toast("无法打开应用权限设置") }
    }

    @Composable
    private fun MenuCard(
        items: List<String>,
        icons: Map<String, LobsterIconName> = emptyMap(),
        onClick: (String) -> Unit,
    ) {
        Card(shape = RoundedCornerShape(12.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
            items.forEachIndexed { index, title ->
                Row(Modifier.fillMaxWidth().clickable { onClick(title) }.padding(horizontal = 18.dp, vertical = 16.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    icons[title]?.let {
                        LobsterIcon(it, 20.dp)
                        Spacer(Modifier.width(12.dp))
                    }
                    Text(t(title), modifier = Modifier.weight(1f), style = LobsterTypography.Body)
                    LobsterIcon(LobsterIconName.ChevronRight, 20.dp,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (index < items.lastIndex) HorizontalDivider(Modifier.padding(start = 18.dp), color = MaterialTheme.colorScheme.outline)
            }
        }
    }

    @Composable
    private fun LoginMethodScreen() {
        LoginMethodPage(agreed, LoginGateway.isAvailable,
            validPolicyUrl(BuildConfig.TERMS_URL) && validPolicyUrl(BuildConfig.PRIVACY_URL),
            LoginGateway.configurationError(this@MainActivity),
            onConsent = { agreed = !agreed },
            onPrivacy = { openPolicy("个人信息处理规则", BuildConfig.PRIVACY_URL) },
            onTerms = { openPolicy("服务协议", BuildConfig.TERMS_URL) },
            onContinue = { browserLogin.cancel(); loginCodeError = null; screen = Screen.LOGIN_PHONE },
            onClose = ::closeLogin,
            consentPrompt = loginConsentPrompt, language = languageStore.language, allowsDismissal = !requiresLogin,
            employeeLogo = LoginGateway.browserLogin?.logoResource, waiting = browserLogin.waiting,
            employeeConsentTarget = employeeConsentTarget, onEmployee = browserLogin::start, onCancelEmployee = browserLogin::cancel)
        browserLogin.confirmation?.let { account ->
            LobsterConfirmationDialog(title = L10n.text("login.method.employee"),
                message = L10n.text("login.employee.confirm").format(account),
                cancelTitle = t("取消"), confirmTitle = t("登录"), onCancel = browserLogin::cancel,
                onConfirm = { browserLogin.confirm()?.let { completeLogin(it, AppAnalytics.begin(RLogAction.AUTH, "operation" to "login")) } })
        }
        if (browserLogin.failed) LobsterAlertDialog(onDismissRequest = browserLogin::cancel,
            title = { Text(L10n.text("login.method.employee")) }, text = { Text(L10n.text("login.employee.failed")) },
            confirmButton = { LobsterPrimaryButton(onClick = browserLogin::cancel) { Text(t("知道了")) } })
    }

    private fun closeLogin() {
        browserLogin.cancel()
        if (requiresLogin) {
            finish()
            return
        }
        agreed = false
        loginConsentPrompt.value = false
        profileLoginReturn = null
        scheduleAfterLogin = false
        checkInLoginEnvironment = null
        screen = Screen.HOME
    }

    @Composable
    private fun LoginPhoneScreen() {
        LoginPhonePage(phone, busy, loginCodeError,
            region = phoneRegion,
            onRegion = { phoneRegion = it; code = ""; loginCodeError = null },
            onPhone = { phone = it; code = ""; loginCodeError = null },
            onSend = { requestCode(openCodePage = true) },
            onBack = { if (!busy) { loginCodeError = null; screen = Screen.LOGIN_METHOD } })
    }

    @Composable
    private fun LoginCodeScreen() {
        var showHelp by remember { mutableStateOf(false) }
        LoginCodePage(loginNumber.orEmpty(), code, busy, secondsRemaining, loginCodeError,
            onCode = { code = it; loginCodeError = null; if (code.length == 6 && !busy) verify(code) },
            onResend = { requestCode(openCodePage = false) }, onBack = ::confirmLeaveCode,
            onHelp = { showHelp = true })
        if (showHelp) LobsterConfirmationDialog(title = L10n.source("联系客服"), message = L10n.source("客服邮箱：yddictservice@163.com"),
            cancelTitle = L10n.source("取消"), confirmTitle = L10n.source("复制邮箱"), onCancel = { showHelp = false },
            onConfirm = {
                (getSystemService(CLIPBOARD_SERVICE) as android.content.ClipboardManager)
                    .setPrimaryClip(android.content.ClipData.newPlainText("客服邮箱", "yddictservice@163.com"))
                LobsterHaptics.play(window.decorView, LobsterHaptics.Event.Copied)
                showHelp = false
            })
    }

    @Composable
    private fun RemoteReloadButton(
        modifier: Modifier = Modifier,
        enabled: Boolean = true,
        action: () -> Unit,
    ) {
        val width = if (LocalDensity.current.fontScale >= 1.5f) Modifier.fillMaxWidth()
            else Modifier.widthIn(max = 180.dp).fillMaxWidth()
        RemoteDeviceActionButton("重新加载", RemoteDeviceButtonStyle.PRIMARY,
            modifier.then(width), enabled = enabled, action = action)
    }

    /** Shared layout; the host owns scrolling and the available page height. */
    @Composable
    private fun RemoteReadStateContent(
        title: String,
        message: String,
        icon: LobsterIconName,
        modifier: Modifier = Modifier,
        retry: (() -> Unit)? = null,
        retryEnabled: Boolean = true,
        badge: LobsterIconName? = null,
        deviceLabel: String? = null,
    ) {
        Column(modifier.widthIn(max = 360.dp).fillMaxWidth().padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center) {
            Box(Modifier.size(64.dp)
                .background(catalogSecondaryText().copy(alpha = 0.08f), RoundedCornerShape(20.dp)),
                contentAlignment = Alignment.Center) {
                LobsterIcon(icon, if (badge == null) 32.dp else 30.dp, tint = catalogSecondaryText())
                if (badge != null) Box(Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(22.dp)
                    .background(modalSurfaceColor(), CircleShape).border(.75.dp, drawerPalette().separator, CircleShape),
                    contentAlignment = Alignment.Center) { LobsterIcon(badge, 11.dp, tint = catalogSecondaryText()) }
            }
            Spacer(Modifier.height(16.dp))
            Text(t(title), textAlign = TextAlign.Center, style = LobsterTypography.CardTitle,
                color = MaterialTheme.colorScheme.onSurface)
            if (!deviceLabel.isNullOrBlank()) Row(Modifier.padding(top = 10.dp)
                .background(MaterialTheme.colorScheme.surfaceVariant, CircleShape).border(.5.dp, drawerPalette().separator, CircleShape)
                .padding(horizontal = 10.dp, vertical = 5.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(6.dp).background(catalogSecondaryText(), CircleShape))
                Text(deviceLabel, maxLines = 2, overflow = TextOverflow.Ellipsis, style = LobsterTypography.Caption, color = catalogSecondaryText())
            }
            Spacer(Modifier.height(8.dp))
            Text(t(message), color = catalogSecondaryText(),
                textAlign = TextAlign.Center, style = LobsterTypography.SecondaryBody)
            if (retry != null) {
                Spacer(Modifier.height(24.dp))
                if (badge == null) RemoteReloadButton(enabled = retryEnabled, action = retry)
                else {
                    val width = if (LocalDensity.current.fontScale >= 1.5f) Modifier.fillMaxWidth()
                        else Modifier.widthIn(max = 168.dp).fillMaxWidth()
                    Row(width.alpha(if (retryEnabled) 1f else .72f)
                        .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(12.dp))
                        .border(.75.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(12.dp))
                        .homeClickable(enabled = retryEnabled) {
                            LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                            retry()
                        }.heightIn(min = 44.dp).padding(horizontal = 16.dp, vertical = 10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically) {
                        if (!retryEnabled) LobsterActivityIndicator(Modifier.size(14.dp))
                        Text(t(if (retryEnabled) "重新检查" else "检查中…"), style = LobsterTypography.Emphasis, maxLines = 1)
                    }
                }
            }
        }
    }

    @Composable
    private fun RemoteReadState(
        title: String,
        message: String,
        modifier: Modifier = Modifier,
        retry: (() -> Unit)? = null,
        scrollable: Boolean = true,
        icon: LobsterIconName = LobsterIconName.WifiOff,
        retryEnabled: Boolean = true,
    ) {
        LaunchedEffect(screen, retry != null) {
            Log.i("LobsterRenderer", "Remote empty state displayed page=${screen.name} " +
                "networkAvailable=$networkAvailable retryEnabled=${retry != null}")
        }
        Box(modifier, contentAlignment = Alignment.Center) {
            RemoteReadStateContent(title, message, icon,
                modifier = if (scrollable) Modifier.verticalScroll(rememberScrollState()) else Modifier,
                retry = retry, retryEnabled = retryEnabled)
        }
    }

    @Composable
    private fun RemoteConnectivityBanner(message: String, isInformational: Boolean = false) {
        LaunchedEffect(screen, networkAvailable) {
            Log.i("LobsterRenderer", "Remote status banner displayed page=${screen.name} " +
                "networkAvailable=$networkAvailable")
        }
        val dark = isLobsterInDarkTheme()
        val bannerDensity = LocalDensity.current
        val foreground = if (isInformational) {
            if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
        } else MaterialTheme.colorScheme.onSurfaceVariant
        val background = if (isInformational) {
            if (dark) LobsterColors.DarkPickerSelectedSurface else LobsterColors.PickerSelectedSurface
        } else Color(0xFFFF9500).copy(alpha = 0.08f)
        Row(Modifier.fillMaxWidth()
            .background(background)
            .padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
            LobsterIcon(if (isInformational) LobsterIconName.InfoCircle else LobsterIconName.AlertCircle,
                16.dp, tint = foreground,
                modifier = Modifier.alignBy { it.measuredHeight / 2 + with(bannerDensity) { 4.5.sp.roundToPx() } })
            Text(message,
                modifier = Modifier.weight(1f).alignBy(androidx.compose.ui.layout.FirstBaseline),
                color = foreground,
                style = LobsterTypography.SecondaryBody)
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun RemoteDevicesScreen(openDrawer: () -> Unit) {
        DisposableEffect(Unit) {
            onDispose { resetRemotePresenceDisplay() }
        }
        var pullRequested by remember { mutableStateOf(false) }
        var refreshThrottled by remember { mutableStateOf(false) }
        LaunchedEffect(remoteLoading) { if (!remoteLoading) pullRequested = false }
        LaunchedEffect(refreshThrottled) {
            if (refreshThrottled) { delay(3_000); refreshThrottled = false }
        }
        val canRefresh = networkAvailable && !remoteLoading && !refreshThrottled
        fun refreshManually(entry: String) {
            if (!networkAvailable || remoteLoading || refreshThrottled) return
            refreshThrottled = true
            pullRequested = entry == "devices_pull"
            AppAnalytics.record(RLogAction.DEVICE, "operation" to "refresh", "entry" to entry)
            refreshRemoteDevices()
        }
        var recoveryMessage by remember { mutableStateOf<String?>(null) }
        var syncHelp by remember { mutableStateOf(false) }
        recoveryMessage?.let { message ->
            LobsterNoticeDialog(t(if (syncHelp) "记录同步异常" else "如何恢复"), t(message), t("知道了"),
                dimAmount = if (isLobsterInDarkTheme()) null else .36f) { recoveryMessage = null; syncHelp = false }
        }
        NavigationGlassScaffold(
            containerColor = MaterialTheme.colorScheme.background,
            topBar = {
                CenterAlignedTopAppBar(
                    expandedHeight = 56.dp,
                    title = { Text(t("连接电脑"), color = titleTextColor(), style = LobsterTypography.NavigationTitle) },
                    navigationIcon = { Box(Modifier.padding(start = 8.dp)) { IconButton(onClick = openDrawer, modifier = Modifier.size(48.dp)) {
                        DrawerMenuIcon(t("打开菜单"))
                    } } },
                    actions = { IconButton(onClick = { refreshManually("devices") }, enabled = canRefresh,
                        modifier = Modifier.size(44.dp)) {
                        if (remoteLoading) {
                            LobsterActivityIndicator()
                        } else {
                            LobsterIcon(LobsterIconName.Refresh, 18.dp, contentDescription = t("刷新电脑列表"),
                                tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (canRefresh) 1f else 0.45f))
                        }
                    } },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent),
                )
            },
        ) { padding ->
            val devices = remoteSnapshot?.items.orEmpty()
            LobsterPullToRefresh(
                headerHeight = padding.calculateTopPadding(),
                enabled = canRefresh,
                isRefreshing = pullRequested && remoteLoading,
                onRefresh = { refreshManually("devices_pull") },
                modifier = Modifier.fillMaxSize().padding(bottom = padding.calculateBottomPadding()),
            ) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
                    Column(Modifier.widthIn(max = 720.dp).fillMaxSize().verticalScroll(rememberScrollState())
                        .padding(start = 16.dp, end = 16.dp, top = padding.calculateTopPadding() + 8.dp, bottom = 32.dp),
                        verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        if (!networkAvailable && devices.isEmpty()) RemoteReadState(
                            "暂时无法加载电脑", "网络不可用，请检查网络连接。",
                            Modifier.fillMaxWidth(), scrollable = false,
                        ) else if (remoteLoading && !remoteDevicesSnapshotLoaded) {
                            Column(Modifier.fillMaxWidth().padding(vertical = 32.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                LobsterActivityIndicator()
                                Text(t("设备加载中"), color = RemoteDevicePalette.supporting, style = LobsterTypography.Body)
                            }
                        } else {
                            // App connection management is temporarily hidden by product policy.
                            remoteError?.let { error -> if (devices.isNotEmpty()) {
                                Text(error,
                                    modifier = Modifier.fillMaxWidth()
                                    .background(MaterialTheme.colorScheme.error.copy(alpha = 0.08f), RoundedCornerShape(8.dp))
                                    .padding(12.dp),
                                    color = MaterialTheme.colorScheme.error,
                                    style = LobsterTypography.SecondaryBody)
                            } }
                            if (!remoteLoading && remoteError != null && devices.isEmpty()) {
                                RemoteReadState(
                                    "暂时无法加载电脑", checkNotNull(remoteError),
                                    Modifier.fillMaxWidth(),
                                    retry = { refreshManually("devices") }, retryEnabled = canRefresh,
                                    scrollable = false,
                                    icon = LobsterIconName.WifiOff,
                                )
                            }
                            if (devices.isEmpty() && remoteError == null && remoteDevicesSnapshotLoaded) {
                                RemoteDeviceDownloadCard(languageStore.language, loading = remoteLoading,
                                    checkEnabled = canRefresh, onCheck = { refreshManually("devices_empty_check") })
                            }
                            if (devices.isNotEmpty()) {
                                Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                    val connections = remoteConnectionSnapshot
                                    val onlineSlotUsed = when {
                                        connections != null && connections.presenceAvailable -> connections.onlineSlotsUsed
                                        else -> remoteSnapshot?.onlineSlotsUsed
                                    }
                                    val onlineSlotMax = connections?.takeIf { it.presenceAvailable }?.maxOnlineDesktops ?: remoteSnapshot?.maxOnlineDesktops
                                    val onlineSlotCount = onlineSlotUsed ?: devices.count { it.isOnline }
                                    Row(
                                        modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Text(t("我的电脑"),
                                            modifier = Modifier.weight(1f),
                                            color = titleTextColor(),
                                            style = LobsterTypography.SectionTitle)
                                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surface,
                                            border = BorderStroke(.5.dp, MaterialTheme.colorScheme.outline)) {
                                            Row(
                                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                Box(Modifier.size(6.dp).background(
                                                    if (onlineSlotCount > 0) RemoteDevicePalette.online else supportingIconColor(),
                                                    CircleShape,
                                                ))
                                                Text(listOfNotNull(t("在线"), onlineSlotCount.toString(), onlineSlotMax?.takeIf { it > 0 }?.let { "/ $it" }).joinToString(" "),
                                                    color = RemoteDevicePalette.secondary,
                                                    style = LobsterTypography.Caption)
                                            }
                                        }
                                    }
                                    RemoteDeviceRows(
                                        devices = devices,
                                        currentDeviceId = if (workspace?.cloud == true) null else selectedRemoteDeviceId,
                                        presentationFor = ::remoteDevicePresentation,
                                    ) { (device, presentation, isCurrentSelected) ->
                                        val connection = remoteConnectionSnapshot?.connections?.firstOrNull {
                                            it.deviceId == device.id
                                        }
                                        val presentationColor = remoteDeviceStatusColor(presentation)
                                        val isOnlineConnected = presentation.isOnlineConnected
                                        val managementPosition = deviceMenuPosition()
                                        var managementExpanded by remember(device.id) { mutableStateOf(false) }
                                        val removed = presentation == RemoteDesktopVisualState.REMOVED
                                        val needsHelp = presentation in setOf(RemoteDesktopVisualState.REMOVED,
                                            RemoteDesktopVisualState.OFFLINE, RemoteDesktopVisualState.OFFLINE_AUTHORIZED,
                                            RemoteDesktopVisualState.REMOTE_DISABLED, RemoteDesktopVisualState.ONLINE_LIMIT,
                                            RemoteDesktopVisualState.BLOCKED, RemoteDesktopVisualState.UNAVAILABLE)
                                        val waitingForApproval = remoteApprovalPendingDeviceId == device.id && !device.hasReadAccess
                                        val statusText = when {
                                            waitingForApproval -> t("等待电脑确认")
                                            connection?.releaseState == "pending" -> t("正在断开电脑连接")
                                            presentation == RemoteDesktopVisualState.OFFLINE ||
                                                presentation == RemoteDesktopVisualState.OFFLINE_AUTHORIZED -> {
                                                val base = t(presentation.title)
                                                val lastSeen = formatDeviceLastSeen(device.lastSeenAt, languageStore.language, useCalendarUnits = true)
                                                if (lastSeen != null) "$base · $lastSeen" else base
                                            }
                                            presentation == RemoteDesktopVisualState.AVAILABLE -> t(when {
                                                device.isSyncOnly -> "在线 · 仅云端同步（未开远控）"
                                                !device.hasControlAccess -> "在线 · 仅可查看历史"
                                                else -> "在线可用"
                                            })
                                            presentation == RemoteDesktopVisualState.SYNC_ERROR -> t("在线 · 记录同步异常")
                                            else -> t(presentation.title)
                                        }
                                        fun useDevice() {
                                            LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                            cancelVoiceInput()
                                            if (workspace?.cloud == true) discardCloudUploads()
                                            workspace?.select(false)
                                            selectRemoteDevice(device.id, "devices")
                                            openHistoryDrawer = !device.availableForHomeTask
                                            screen = Screen.HOME
                                        }
                                        val canSendNewTask = device.availableForHomeTask && networkAvailable &&
                                            !remoteControlStateStale && remoteClient?.controlCapabilities?.canSendText == true
                                        fun openSyncErrorHelp() {
                                            syncHelp = true
                                            recoveryMessage = if (canSendNewTask) "电脑当前在线，仍可正常发送新任务，但历史记录同步暂时失败。请检查电脑网络是否稳定、确认桌面版 LobsterAI 正在运行，然后回到 App 点击刷新重试。"
                                                else "电脑当前在线，但历史记录同步暂时失败。请检查电脑网络是否稳定、确认桌面版 LobsterAI 正在运行，然后回到 App 点击刷新重试。"
                                        }
                                        fun openRecoveryHelp() {
                                            recoveryMessage = when {
                                                connection?.resumeRequiresUpgrade == true -> "请先将这台电脑上的 LobsterAI 更新至支持恢复连接的版本，再进入“手机控制电脑”相关设置，恢复远程连接。完成后，回到 App，点击右上角刷新查看连接状态。"
                                                removed -> "请在这台电脑上打开 LobsterAI，进入“手机控制电脑”相关设置，恢复远程连接。完成后，回到 App，点击右上角刷新查看连接状态。App 暂不支持直接重新连接电脑。"
                                                else -> "请确认电脑已联网，并在 LobsterAI 中检查“手机控制电脑”相关设置。如果此前断开过电脑连接，请先在电脑端恢复；若提示需要更新，请先更新电脑版。完成后回到 App，点击右上角刷新。"
                                            }
                                        }
                                        val cardShape = RoundedCornerShape(18.dp)
                                        Surface(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .shadow(2.dp, cardShape, ambientColor = LobsterColors.SurfaceShadow, spotColor = LobsterColors.SurfaceShadow),
                                            shape = cardShape,
                                            color = MaterialTheme.colorScheme.surface,
                                            border = BorderStroke(
                                                if (isCurrentSelected) .75.dp else .5.dp,
                                                if (isCurrentSelected) MaterialTheme.colorScheme.onSurface.copy(alpha = 0.14f)
                                                else MaterialTheme.colorScheme.outline,
                                            ),
                                        ) {
                                            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                                Row(verticalAlignment = Alignment.Top) {
                                                    Box(Modifier.weight(1f)) {
                                                        RemoteDeviceSummary(
                                                            name = RemoteDeviceSelection.label(device, devices), detail = device.metadataSummary,
                                                            status = statusText,
                                                            statusColor = if (waitingForApproval) RemoteDevicePalette.waiting else presentationColor,
                                                            icon = if (device.platformLabel == "macOS") LobsterIconName.Laptop else LobsterIconName.Computer,
                                                            dotColor = if (isOnlineConnected && presentation != RemoteDesktopVisualState.SYNC_ERROR) RemoteDevicePalette.online
                                                                else if (waitingForApproval || presentation == RemoteDesktopVisualState.SYNC_ERROR) RemoteDevicePalette.waiting else RemoteDevicePalette.supporting,
                                                            busy = waitingForApproval || remoteBusyDeviceId == device.id, selected = false,
                                                            selectedLabel = t("已选择"),
                                                            onSelect = null,
                                                            isOnline = isOnlineConnected,
                                                            badgeLabel = if (isCurrentSelected) t("当前使用") else null,
                                                        )
                                                    }
                                                    if (!waitingForApproval && remoteBusyDeviceId != device.id) Box {
                                                        IconButton(modifier = Modifier.size(44.dp), enabled = networkAvailable && remoteBusyDeviceId == null,
                                                            onClick = { managementExpanded = true }) {
                                                            Box(Modifier.size(34.dp).background(RemoteDevicePalette.secondarySurface, CircleShape),
                                                                contentAlignment = Alignment.Center) {
                                                                LobsterIcon(LobsterIconName.MoreHorizontal, 16.dp, tint = RemoteDevicePalette.secondary,
                                                                    contentDescription = t("管理此电脑"))
                                                            }
                                                        }
                                                        LobsterActionMenu(managementExpanded, onDismissRequest = { managementExpanded = false },
                                                            positionProvider = managementPosition) {
                                                            val actions = remoteDeviceMenuActions(device, isCurrentSelected,
                                                                needsAccess = presentation == RemoteDesktopVisualState.NEEDS_ACCESS,
                                                                needsHelp = needsHelp, syncError = presentation == RemoteDesktopVisualState.SYNC_ERROR)
                                                            val ordered = if (managementPosition.opensAbove) actions.asReversed() else actions
                                                            ordered.forEachIndexed { index, action ->
                                                                if (index > 0 && action.destructive != ordered[index - 1].destructive)
                                                                    LobsterActionMenuDivider()
                                                                val opensWorkspace = action == RemoteDeviceMenuAction.SWITCH || action == RemoteDeviceMenuAction.OPEN
                                                                LobsterActionMenuItem(t(action.label), action.icon,
                                                                    enabled = !opensWorkspace || (!cloudSubmitting && !remoteHomeSubmitting),
                                                                    destructive = action.destructive) {
                                                                    if (!managementExpanded) return@LobsterActionMenuItem
                                                                    managementExpanded = false
                                                                    when (action) {
                                                                        RemoteDeviceMenuAction.OPEN, RemoteDeviceMenuAction.SWITCH -> useDevice()
                                                                        RemoteDeviceMenuAction.REQUEST -> requestRemoteAccess(device)
                                                                        RemoteDeviceMenuAction.HELP -> openRecoveryHelp()
                                                                        RemoteDeviceMenuAction.SYNC_HELP -> openSyncErrorHelp()
                                                                        RemoteDeviceMenuAction.RETIRE -> remoteDeviceConfirmation = device
                                                                    }
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                                val history = device.visibleHistorySummary
                                                val review = presentation == RemoteDesktopVisualState.SYNC_ERROR ||
                                                    presentation == RemoteDesktopVisualState.STALE || presentation == RemoteDesktopVisualState.SYNCING
                                                if ((history != null || review) && device.canReviewHistory && !removed) {
                                                    val progress = if (history != null) {
                                                        t("历史记录中 %d 个同步中，%d 个不完整，%d 个受限")
                                                            .format(history.syncing, history.partial, history.blocked)
                                                    } else t("部分历史记录尚未同步，可查看各任务的同步状态。")
                                                    RemoteDeviceNotice(if (canSendNewTask) t("可发送新任务。") + progress else progress,
                                                        t("查看记录"), refresh = false, enabled = networkAvailable) {
                                                        val current = remoteSnapshot?.items?.firstOrNull { it.id == device.id }
                                                        if (current?.canReviewHistory == true && current.grantId == device.grantId &&
                                                            !isRemoteConnectionRemoved(current.id) && networkAvailable &&
                                                            remoteSyncEnabled && remoteClient?.isReady == true) {
                                                            selectRemoteSessionDeviceFilter(device.id, fromHome = true)
                                                            screen = Screen.SESSIONS
                                                            historyCloud = false
                                                            refreshRemoteSessions(forceAuthentication = false, catalogOnly = true)
                                                        }
                                                    }
                                                } else presentation.historyNotice(canSendNewTask)?.let { notice ->
                                                    val refresh = presentation != RemoteDesktopVisualState.SYNC_ERROR
                                                    RemoteDeviceNotice(t(notice), t(if (refresh) "刷新" else "查看原因"), refresh = refresh,
                                                        enabled = !refresh || canRefresh) {
                                                        if (refresh) refreshManually("devices_sync_stale") else openSyncErrorHelp()
                                                    }
                                                }
                                                if (waitingForApproval) {
                                                    Text(t("请在电脑端弹窗中确认授权"), color = RemoteDevicePalette.secondary,
                                                        style = LobsterTypography.SecondaryBody,
                                                        modifier = Modifier.fillMaxWidth()
                                                            .background(RemoteDevicePalette.homeAuxiliarySurface, RoundedCornerShape(12.dp))
                                                            .padding(horizontal = 12.dp, vertical = 9.dp))
                                                } else if (needsHelp || presentation == RemoteDesktopVisualState.NEEDS_ACCESS || !device.hasReadAccess) {
                                                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                                        if (needsHelp) {
                                                            RemoteDeviceNotice(t(if (removed) "远程同步与控制已暂停。请在电脑端恢复后刷新此列表。"
                                                                else "请检查电脑网络与远程连接"), t("恢复帮助")) { openRecoveryHelp() }
                                                        }
                                                        if (presentation == RemoteDesktopVisualState.NEEDS_ACCESS) {
                                                            RemoteDeviceActionButton(if (remoteBusyDeviceId == device.id) "连接中…" else "连接",
                                                                RemoteDeviceButtonStyle.PRIMARY, Modifier.fillMaxWidth(),
                                                                enabled = networkAvailable && remoteBusyDeviceId == null) { requestRemoteAccess(device) }
                                                        }
                                                    }
                                                }
                                                if (!waitingForApproval && device.hasReadAccess && (needsHelp || isOnlineConnected)) {
                                                    if (!needsHelp && device.isSyncOnly) Text(t("若要发送任务，请在电脑端开启“允许手机连接此电脑”。"), style = LobsterTypography.Caption)
                                                    RemoteDeviceButton(t(device.cardActionLabel(isCurrentSelected, needsHelp)),
                                                        if (isCurrentSelected && !needsHelp) RemoteDeviceButtonStyle.PRIMARY else RemoteDeviceButtonStyle.SECONDARY, Modifier.fillMaxWidth(),
                                                        trailingArrow = true, enabled = remoteBusyDeviceId == null && !cloudSubmitting && !remoteHomeSubmitting) {
                                                        useDevice()
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    val atLimit = onlineSlotUsed != null && onlineSlotMax != null && onlineSlotUsed >= onlineSlotMax
                                    val quotaText = when {
                                        connections?.presenceAvailable == false || onlineSlotUsed == null || onlineSlotMax == null -> t("连接名额暂不可用")
                                        atLimit -> t("电脑连接已占用 ${onlineSlotUsed} 台（最多 ${onlineSlotMax} 台，含断线重连保留）")
                                        languageStore.language == AppLanguage.ENGLISH -> "Up to $onlineSlotMax computers can be online at once"
                                        else -> "最多支持 ${onlineSlotMax} 台电脑同时在线"
                                    }
                                    Text(quotaText, Modifier.padding(horizontal = 4.dp),
                                        color = if (atLimit) RemoteDevicePalette.waiting else RemoteDevicePalette.secondary,
                                        style = LobsterTypography.Caption)
                                }
                            }
                        }
                        if (devices.isNotEmpty()) RemoteDeviceDownloadCard(languageStore.language, compact = true)
                        remoteClient?.currentMobileDeviceShortLabel?.let { code ->
                            val name = remoteMobileConnectionSnapshot?.currentDevice
                                ?.takeIf { it.shortLabel == code }?.registeredName ?: Build.MODEL.take(100)
                            CurrentMobileDeviceCard(name, code)
                        }
                    }
                }
            }
        }
    }

    private fun formatDeviceLastSeen(raw: String?, language: AppLanguage, useCalendarUnits: Boolean = false): String? {
        if (raw.isNullOrBlank()) return null
        val instant = runCatching { java.time.Instant.parse(raw) }.getOrNull() ?: return null
        val now = java.time.Instant.now()
        if (instant.isAfter(now)) return null
        val seconds = java.time.Duration.between(instant, now).seconds
        val zh = language == AppLanguage.SIMPLIFIED_CHINESE
        return when {
            seconds < 60 -> if (zh) "刚刚" else "just now"
            seconds < 3600 -> {
                val m = seconds / 60
                if (zh) "${m}分钟前" else "${m}m ago"
            }
            seconds < 86400 -> {
                val h = seconds / 3600
                if (zh) "${h}小时前" else "${h}h ago"
            }
            else -> {
                val days = seconds / 86400
                if (!useCalendarUnits) return if (zh) "${days}天前" else "${days}d ago"
                val (count, unit) = when {
                    days >= 365 -> days / 365 to RelativeUnit.YEARS
                    days >= 30 -> days / 30 to RelativeUnit.MONTHS
                    days >= 7 -> days / 7 to RelativeUnit.WEEKS
                    else -> days to RelativeUnit.DAYS
                }
                RelativeDateTimeFormatter.getInstance(
                    if (zh) java.util.Locale.SIMPLIFIED_CHINESE else java.util.Locale.ENGLISH
                ).format(count.toDouble(), RelativeDateTimeFormatter.Direction.LAST, unit)
            }
        }
    }

    @Composable
    private fun CurrentMobileDeviceCard(name: String, code: String) {
        val context = androidx.compose.ui.platform.LocalContext.current
        val hapticView = androidx.compose.ui.platform.LocalView.current
        var copyCount by remember { mutableIntStateOf(0) }
        var copied by remember { mutableStateOf(false) }
        LaunchedEffect(copyCount) {
            if (copyCount > 0) {
                kotlinx.coroutines.delay(2_000)
                copied = false
            }
        }
        val copyHint = t(if (copied) "设备识别码已复制" else "复制设备识别码")
        val label = if (languageStore.language == AppLanguage.ENGLISH) "This phone: $name · ID $code"
            else "此手机：$name · 识别码 $code"
        Row(Modifier.fillMaxWidth().clickable {
            val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText("LobsterAI", code))
            LobsterHaptics.play(hapticView, LobsterHaptics.Event.Copied)
            copied = true
            copyCount++
        }.semantics { contentDescription = "$label, $copyHint" }.heightIn(min = 44.dp).padding(horizontal = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            LobsterIcon(LobsterIconName.Phone, 14.dp, tint = RemoteDevicePalette.tertiary)
            Text(label, Modifier.weight(1f), style = LobsterTypography.Caption, color = RemoteDevicePalette.secondary)
            LobsterIcon(if (copied) LobsterIconName.Check else LobsterIconName.Copy, 14.dp,
                tint = if (copied) RemoteDevicePalette.success else RemoteDevicePalette.tertiary)
        }
    }

    @Composable
    private fun RemoteMobileConnectionsSection() {
        val snapshot = remoteMobileConnectionSnapshot
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("App 连接管理",
                color = RemoteDevicePalette.supporting,
                style = LobsterTypography.CardTitle)
            remoteMobileConnectionError?.let { error ->
                Text(error,
                    modifier = Modifier.fillMaxWidth(),
                    color = MaterialTheme.colorScheme.error,
                    style = LobsterTypography.SecondaryBody)
            }
            if (snapshot == null && remoteMobileConnectionError == null) {
                Row(verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (remoteLoading) LobsterActivityIndicator()
                    Text(if (remoteLoading) "正在加载 App 连接…" else "App 连接状态暂不可用",
                        color = RemoteDevicePalette.supporting,
                        style = LobsterTypography.SecondaryBody)
                }
            }
            snapshot?.let { connections ->
                val used = connections.used
                Text(if (connections.presenceAvailable && used != null)
                        "当前空间 App 已连接 $used 台（最多 ${connections.limit} 台）"
                    else "App 连接状态暂不可用",
                    color = RemoteDevicePalette.supporting,
                    style = LobsterTypography.SecondaryBody)
                if ((connections.currentDevice.occupiesSlot && connections.currentDevice.state != "active") ||
                    connections.items.any { it.occupiesSlot && it.state != "active" }) {
                    Text("连接中、等待恢复和正在断开的 App 也占用名额。",
                        color = RemoteDevicePalette.secondary,
                        style = LobsterTypography.SecondaryBody)
                }
                // Capacity alone must not warn an App that already owns a slot.
                if (connections.isCurrentDeviceBlockedByCapacity) {
                    Text("当前空间的连接数已满（$used/${connections.limit}）。选择一个设备断开连接后，可在此设备继续使用。",
                        color = MaterialTheme.colorScheme.error,
                        style = LobsterTypography.SecondaryBody)
                }
                RemoteMobileConnectionRow(connections.currentDevice, isCurrent = true)
                connections.items.filter { it.deviceId != connections.currentDevice.deviceId }.forEach { connection ->
                    RemoteMobileConnectionRow(connection, isCurrent = false)
                }
            }
        }
    }

    @Composable
    private fun RemoteMobileConnectionRow(connection: RemoteMobileConnection, isCurrent: Boolean) {
        val status = when (connection.state) {
            "active" -> "在线"
            "pending" -> "正在连接"
            "recovering" -> "暂时断线，等待恢复"
            "closing" -> "正在断开"
            "not_connected" -> "尚未连接，不占名额"
            else -> "状态未知"
        }
        val statusColor = when (connection.state) {
            "active" -> RemoteDevicePalette.online
            "pending", "recovering", "closing" -> RemoteDevicePalette.waiting
            else -> RemoteDevicePalette.secondary
        }
        val busy = remoteBusyMobileDeviceId == connection.deviceId
        val detail = if (isCurrent) {
            val code = t("设备识别码 ${connection.shortLabel}")
            if (connection.registeredName == null) code else "${t("此设备")} · $code"
        } else {
            val platform = if (connection.platform.equals("ios", ignoreCase = true)) "iOS" else connection.platform.uppercase()
            "$platform · ${connection.shortLabel}"
        }
        Surface(Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                RemoteDeviceSummary(
                    name = if (isCurrent) connection.registeredName ?: t("此设备") else t(connection.displayName),
                    detail = detail,
                    status = t(status),
                    statusColor = statusColor, icon = LobsterIconName.Phone, mobile = true, busy = busy,
                    isOnline = connection.state == "active",
                )
                if (!isCurrent && connection.canDisconnect) {
                    RemoteDeviceActionButton(
                        if (connection.state == "closing") "正在断开" else "断开此 App 连接",
                        RemoteDeviceButtonStyle.DESTRUCTIVE, Modifier.fillMaxWidth(),
                        enabled = !busy && connection.state != "closing",
                    ) {
                        remoteMobileConnectionConfirmation = RemoteMobileConnectionConfirmation(connection)
                    }
                }
            }
        }
    }

    private fun isRemoteConnectionRemoved(deviceId: String): Boolean =
        deviceId in confirmedDisconnections || remoteConnectionSnapshot?.connections
            ?.any { it.deviceId == deviceId && it.connectionState == "removed" } == true

    private fun remoteDevicePresentation(device: RemoteDesktop): RemoteDesktopVisualState = when {
        isRemoteConnectionRemoved(device.id) -> RemoteDesktopVisualState.REMOVED
        !device.remoteEnabled || device.blockReason == "REMOTE_DISABLED" ->
            RemoteDesktopVisualState.REMOTE_DISABLED
        device.blockReason == "ONLINE_DESKTOP_LIMIT" -> RemoteDesktopVisualState.ONLINE_LIMIT
        device.blockReason != null -> RemoteDesktopVisualState.BLOCKED
        remotePresenceDisplay.status(device) == "offline" && device.hasReadAccess ->
            RemoteDesktopVisualState.OFFLINE_AUTHORIZED
        remotePresenceDisplay.status(device) == "offline" -> RemoteDesktopVisualState.OFFLINE
        remotePresenceDisplay.status(device) != "online" -> RemoteDesktopVisualState.UNAVAILABLE
        !device.hasReadAccess -> RemoteDesktopVisualState.NEEDS_ACCESS
        device.syncStatus == "syncing" -> RemoteDesktopVisualState.SYNCING
        remoteSyncDisplay.status(device) == "stale" -> RemoteDesktopVisualState.STALE
        remoteSyncDisplay.status(device) == "error" -> RemoteDesktopVisualState.SYNC_ERROR
        remoteSyncDisplay.status(device) == "unknown" -> RemoteDesktopVisualState.SYNC_UNKNOWN
        else -> RemoteDesktopVisualState.AVAILABLE
    }

    @Composable
    private fun RemoteDeviceActionButton(
        title: String,
        style: RemoteDeviceButtonStyle,
        modifier: Modifier = Modifier,
        enabled: Boolean = true,
        action: () -> Unit,
    ) = RemoteDeviceButton(t(title), style, modifier, enabled, onClick = action)

    @Composable
    private fun remoteDeviceStatusColor(state: RemoteDesktopVisualState): Color = when (state) {
        RemoteDesktopVisualState.AVAILABLE, RemoteDesktopVisualState.SYNCING, RemoteDesktopVisualState.STALE -> RemoteDevicePalette.success
        RemoteDesktopVisualState.SYNC_ERROR, RemoteDesktopVisualState.SYNC_UNKNOWN -> RemoteDevicePalette.waiting
        RemoteDesktopVisualState.NEEDS_ACCESS -> RemoteDevicePalette.unconnected
        RemoteDesktopVisualState.OFFLINE, RemoteDesktopVisualState.OFFLINE_AUTHORIZED,
        RemoteDesktopVisualState.REMOTE_DISABLED, RemoteDesktopVisualState.ONLINE_LIMIT,
        RemoteDesktopVisualState.REMOVED, RemoteDesktopVisualState.BLOCKED, RemoteDesktopVisualState.UNAVAILABLE ->
            RemoteDevicePalette.secondary
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun RemoteSessionsScreen() {
        val initiallyLoading = remoteSessionsLoading && !remoteSessionsLoaded && remoteSessions.isEmpty()
        // Preserve the first-entry placeholder before the load effect starts, but
        // never hide cached rows, a known empty result, or an error for a transition.
        val awaitingInitialContent = !LocalPageTransitionReady.current && remoteSessions.isEmpty() &&
            !remoteSessionsLoaded && remoteSessionsError == null
        var manualRefreshFeedback by remember { mutableStateOf(false) }
        val canRefresh = networkAvailable && !remoteSessionsLoading && !manualRefreshFeedback &&
            !awaitingInitialContent
        fun refreshCatalog() {
            if (!canRefresh) return
            manualRefreshFeedback = true
            refreshRemoteSessions()
        }
        LaunchedEffect(manualRefreshFeedback, remoteSessionsLoading) {
            if (!remoteSessionsLoading) manualRefreshFeedback = false
        }
        SessionHistoryScaffold(secondaryHeader = {
                val filters = RemoteDeviceSelection.filterOptions(remoteSnapshot?.items.orEmpty(), remoteSessions)
                Surface(color = Color.Transparent) {
                    Column(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        remoteDeletionInbox?.takeIf { it.pending.isNotEmpty() && it.epoch == remoteClient?.connectionEpoch }?.let { inbox ->
                            TextButton(onClick = { inbox.selectedId = ""; inbox.refreshSoon() }, enabled = networkAvailable) {
                                Text(t("待处理的删除请求") + " (${inbox.pending.size})")
                            }
                        }
                        RemoteSessionFilterRow(LobsterIconName.Computer, "电脑") {
                            RemoteSessionFilterChip("全部", remoteSessionDeviceFilterId == null) {
                                selectRemoteSessionDeviceFilter(null)
                            }
                            filters.forEach { (id, name) ->
                                RemoteSessionFilterChip(name, remoteSessionDeviceFilterId == id) {
                                    selectRemoteSessionDeviceFilter(id)
                                }
                            }
                        }
                        val desktops = remoteSnapshot?.items.orEmpty().filter {
                            it.hasReadAccess && it.remoteEnabled && it.blockReason == null
                        }
                        val historyDevice = if (remoteSessionDeviceFilterId == null) desktops.singleOrNull()
                            else desktops.firstOrNull { it.id == remoteSessionDeviceFilterId }
                        val historyClient = remoteClient
                        if (historyDevice != null && historyClient?.historyReadable == true) {
                            androidx.compose.runtime.key(user?.userId, historyClient, historyClient.activityTimingNamespace, historyDevice.id) {
                                AutomationHistoryButtons(historyDevice, historyClient, networkAvailable) { session ->
                                    openRemoteSession(session, Screen.SESSIONS)
                                }
                            }
                        }
                        if (remoteSessionAgentFilterAvailable) {
                            RemoteSessionFilterRow(LobsterIconName.Brain, "Agent") {
                                RemoteSessionFilterChip("全部", remoteSessionAgentFilterId == null) {
                                    selectRemoteSessionAgentFilter(null)
                                }
                                remoteSessionAgentOptions().forEach { (id, name) ->
                                    RemoteSessionFilterChip(name, remoteSessionAgentFilterId == id) {
                                        selectRemoteSessionAgentFilter(id)
                                    }
                                }
                            }
                        }
                    }
                }
                if (!networkAvailable && remoteSessions.isNotEmpty()) {
                    RemoteConnectivityBanner("网络不可用，请检查网络连接。")
                } else if (networkAvailable && remoteSessions.isNotEmpty()) {
                    remoteSessionsError?.let { RemoteConnectivityBanner(it) }
                }
            }) { modifier ->
            Column(modifier.fillMaxSize()) {
                LobsterPullToRefresh(
                    isRefreshing = manualRefreshFeedback && remoteSessionsLoading,
                    enabled = canRefresh,
                    onRefresh = ::refreshCatalog,
                    modifier = Modifier.fillMaxWidth().weight(1f).semantics {
                        customActions = listOf(CustomAccessibilityAction(t("刷新远程会话")) {
                            if (canRefresh) { refreshCatalog(); true } else false
                        })
                    },
                ) {
                    if (!networkAvailable && remoteSessions.isEmpty()) {
                        RemoteReadState("暂时无法加载会话", "网络不可用，联网后将自动加载。",
                            Modifier.fillMaxSize().navigationContentInset())
                    }
                    // Returning to history must render cached rows from the first frame.
                    if (networkAvailable && ((initiallyLoading && !manualRefreshFeedback) || awaitingInitialContent)) {
                        Row(Modifier.fillMaxSize(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.Center) {
                            LobsterActivityIndicator()
                            Spacer(Modifier.width(12.dp))
                            Text("正在同步会话…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Body)
                        }
                    } else if (networkAvailable && remoteSessions.isEmpty()) {
                        val hasError = remoteSessionsError != null
                        BoxWithConstraints(Modifier.fillMaxSize()) {
                            val availableHeight = (maxHeight - LocalNavigationContentTop.current).coerceAtLeast(0.dp)
                            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationContentInset(),
                                horizontalAlignment = Alignment.CenterHorizontally) {
                                RemoteReadStateContent(
                                    title = if (hasError) "暂时无法加载会话" else "暂无远程会话",
                                    message = remoteSessionsError ?: "电脑端同步的会话会显示在这里",
                                    icon = if (hasError) LobsterIconName.AlertCircle else LobsterIconName.Messages,
                                    modifier = Modifier.heightIn(min = availableHeight),
                                    retry = if (hasError) ::refreshCatalog else null,
                                    retryEnabled = !remoteSessionsLoading && !manualRefreshFeedback,
                                )
                            }
                        }
                    } else if (remoteSessions.isNotEmpty()) {
                        LazyColumn(
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = androidx.compose.foundation.layout.PaddingValues(
                                start = 16.dp, end = 16.dp, top = LocalNavigationContentTop.current + 6.dp, bottom = 16.dp),
                            verticalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            itemsIndexed(remoteSessions, key = { _, session -> session.id }) { index, session ->
                                RemoteSessionCard(session) { openRemoteSession(session, Screen.SESSIONS) }
                                LaunchedEffect(session.id, remoteSessionsCursor) {
                                    if (networkAvailable && index >= (remoteSessions.size - 3).coerceAtLeast(0)) loadMoreRemoteSessions()
                                }
                            }
                            if (networkAvailable && remoteSessionsCursor != null) item(key = "session-page-footer") {
                                if (remoteSessionsError != null && !remoteSessionsLoading) {
                                    TextButton(onClick = { AppAnalytics.record(RLogAction.HISTORY, "operation" to "load_more", "entry" to "history"); loadMoreRemoteSessions() }, modifier = Modifier.fillMaxWidth()) {
                                        LobsterIcon(LobsterIconName.Refresh, 14.dp)
                                        Spacer(Modifier.width(7.dp))
                                        Text("加载失败，点击重试", style = LobsterTypography.Body)
                                    }
                                } else {
                                    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp),
                                        horizontalArrangement = Arrangement.Center,
                                        verticalAlignment = Alignment.CenterVertically) {
                                        LobsterActivityIndicator()
                                        Spacer(Modifier.width(7.dp))
                                        Text("正在加载更多…",
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            style = LobsterTypography.Caption)
                                    }
                                    LaunchedEffect(remoteSessionsCursor) { loadMoreRemoteSessions() }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @Composable
    private fun RemoteSessionFilterRow(
        icon: LobsterIconName,
        label: String,
        tabs: @Composable () -> Unit,
    ) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.widthIn(min = 58.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                LobsterIcon(icon, 14.dp, tint = catalogSecondaryText())
                Text(label,
                    color = catalogSecondaryText(),
                    maxLines = 1,
                    softWrap = false,
                    style = LobsterTypography.Badge)
            }
            Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(end = 16.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                tabs()
            }
        }
    }

    @Composable
    private fun catalogSecondaryText(): Color =
        if (isLobsterInDarkTheme()) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText

    @Composable
    private fun RemoteSessionFilterChip(label: String, selected: Boolean, onClick: () -> Unit) {
        val hapticView = androidx.compose.ui.platform.LocalView.current
        val dark = isLobsterInDarkTheme()
        val selectedSurface = if (dark) LobsterColors.DarkCatalogFilterSelectedSurface else LobsterColors.CatalogFilterSelectedSurface
        val selectedText = if (dark) LobsterColors.DarkCatalogFilterSelectedText else LobsterColors.CatalogFilterSelectedText
        // The outer surface owns the 48dp touch target; only the inner rounded rectangle is painted.
        // Keep the visible button compact without reducing accessibility or clipping scaled text.
        Surface(
            modifier = Modifier
                .semantics { this.selected = selected }
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    role = Role.Button,
                    onClick = {
                        if (!selected) LobsterHaptics.play(hapticView, LobsterHaptics.Event.SelectionChanged)
                        onClick()
                    },
                ),
            shape = RoundedCornerShape(10.dp),
            color = Color.Transparent,
        ) {
            Box(Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).padding(vertical = 6.dp),
                contentAlignment = Alignment.Center) {
                Surface(
                    shape = RoundedCornerShape(10.dp),
                    color = if (selected) selectedSurface else Color.Transparent,
                    contentColor = if (selected) selectedText else catalogSecondaryText(),
                ) {
                    Text(label,
                        maxLines = 1,
                        softWrap = false,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                        style = LobsterTypography.Emphasis)
                }
            }
        }
    }

    @Composable
    internal fun RemoteSessionCard(session: RemoteSessionSummary, completedUnread: Boolean = session.id in completedUnreadSessionIDs, cloud: Boolean = false, onClick: () -> Unit) {
        val largeText = LocalDensity.current.fontScale >= 1.5f
        val titleLineHeight = with(LocalDensity.current) { 22.sp.toDp() }
        val displayPreview = remember(session.preview) {
            session.preview.replace("**", "").replace("__", "")
                .replace(Regex("[\\s\\p{Z}]+"), " ").trim()
        }
        val secondary = catalogSecondaryText()
        val status = if (cloud) cloudStatus(session.runStatus) else session.statusPresentation
        val timestamp: @Composable () -> Unit = {
            Text(remoteSessionTimeLabel(session), color = secondary, style = LobsterTypography.Caption)
        }
        val deviceLabel: @Composable (Modifier) -> Unit = { modifier ->
            Row(modifier, verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(6.dp).background(
                    if (networkAvailable && remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }?.isOnline == true)
                        RemoteDevicePalette.online else secondary, CircleShape))
                Text(session.deviceHostName ?: session.deviceName,
                    maxLines = if (largeText) Int.MAX_VALUE else 1,
                    overflow = TextOverflow.Ellipsis,
                    color = secondary,
                    style = LobsterTypography.Caption)
            }
        }
        SessionListActionItem(session.takeUnless { cloud }, cornerRadius = 16.dp, onClick = onClick) { interaction, lifted ->
        Surface(modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).then(interaction), shape = RoundedCornerShape(16.dp),
            color = if (lifted) sessionLiftedColor(isLobsterInDarkTheme()) else MaterialTheme.colorScheme.surface,
            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.outline)) {
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (session.isForked) SessionForkIcon()
                    Text(session.displayTitle,
                        modifier = Modifier.weight(1f),
                        maxLines = if (largeText) Int.MAX_VALUE else 2,
                        overflow = TextOverflow.Ellipsis,
                        style = LobsterTypography.CardTitle)
                    // Keep accessories centered in the first line when the title wraps.
                    Row(Modifier.height(titleLineHeight), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        if (!cloud && session.id in failedUnreadSessionIDs) RemoteCompletedUnreadDot(failed = true)
                        else if (completedUnread) RemoteCompletedUnreadDot()
                        LobsterIcon(LobsterIconName.ChevronRight, 16.dp, tint = secondary)
                    }
                }
                if (!cloud) session.historyNotice()?.let { Text(t(it), color = secondary, style = LobsterTypography.Caption) }
                if (displayPreview.isNotEmpty()) Text(displayPreview,
                    maxLines = if (largeText) Int.MAX_VALUE else 2,
                    overflow = TextOverflow.Ellipsis,
                    color = secondary,
                    style = LobsterTypography.SecondaryBody)
                if (cloud) { Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { status?.let { RemoteSessionStatusBadge(it) }; Spacer(Modifier.weight(1f)); timestamp() } } else if (largeText) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        deviceLabel(Modifier.fillMaxWidth())
                        Text(session.agentName ?: "Agent 未知", color = secondary, style = LobsterTypography.Caption)
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        status?.let { RemoteSessionStatusBadge(it) }
                        timestamp()
                    }
                } else {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        deviceLabel(Modifier.weight(1f, fill = false))
                        Text("·", color = secondary, style = LobsterTypography.Caption)
                        Text(session.agentName ?: "Agent 未知",
                            modifier = Modifier.weight(1f, fill = false),
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            color = secondary,
                            style = LobsterTypography.Caption)
                    }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween) {
                        status?.let { RemoteSessionStatusBadge(it) }
                        Spacer(Modifier.weight(1f))
                        timestamp()
                    }
                }
            }
        }
        }
    }

    @Composable
    private fun RemoteSessionStatusBadge(status: RemoteSessionStatusPresentation) {
        val dark = isLobsterInDarkTheme()
        val color = when (status.tone) {
            RemoteSessionStatusPresentation.Tone.NEUTRAL -> catalogSecondaryText()
            RemoteSessionStatusPresentation.Tone.ACTIVE -> if (dark) LobsterColors.DarkCatalogAccent else LobsterColors.CatalogAccent
            RemoteSessionStatusPresentation.Tone.SUCCESS -> if (dark) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess
            RemoteSessionStatusPresentation.Tone.WARNING -> if (dark) LobsterColors.DarkCatalogWarning else LobsterColors.CatalogWarning
        }
        Text(status.title,
            color = color,
            modifier = Modifier.background(color.copy(alpha = 0.10f), CircleShape)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            style = LobsterTypography.Badge)
    }

    private fun remoteSessionTimeLabel(session: RemoteSessionSummary): String = runCatching {
        RemoteSessionTimeFormatter.format(java.time.Instant.parse(session.updatedAt))
    }.getOrElse { L10n.source("时间未知") }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun RemoteSessionDetailScreen(openDrawer: () -> Unit, drawerOpen: Boolean) {
        val session = selectedSession ?: return
        conversationShareRequest?.takeIf { it.session.id == session.id }?.let { request ->
            ConversationShareScreen(request,
                hydrate = { rows, folder -> ConversationShareHydration.load(rows, checkNotNull(remoteClient), session.id, folder) },
                validate = { rows ->
                    val current = conversationShareRows
                    selectedSession?.id == request.session.id && rows.all { row ->
                        current.any { it.id == row.id && it.eligible && it.messages == row.messages }
                    }
                },
                onDismiss = { conversationShareRequest = null },
                loadPreview = { block, messageId, folder ->
                    ConversationShareHydration.previewImage(block, checkNotNull(remoteClient), session.id, messageId, folder)
                })
        }

        val focusManager = LocalFocusManager.current
        val keyboardController = LocalSoftwareKeyboardController.current
        LaunchedEffect(session.id) {
            focusManager.clearFocus(force = true)
            keyboardController?.hide()
        }
        val optimistic = remoteOptimisticCreate?.takeIf { it.sessionId == session.id }
        val isOptimisticCreate = optimistic != null
        val isWaitingForProjection = remoteProjectionWaitingSessionId == session.id
        val continuation = matchingRemoteContinuation(session)
        val detailDevice = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }
        val presence = detailDesktopPresence(detailDevice, remoteDeviceSample) {
            if (networkAvailable && screen == Screen.SESSION_DETAIL && selectedSession?.id == session.id &&
                lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) fetchRemoteMessages(silent = true)
        }
        val detailOffline = presence == "offline"
        val holdingOffline = detailDevice?.connectionStatus == "offline" && !detailOffline
        val unavailable = if (!holdingOffline && networkAvailable && !isOptimisticCreate && !remoteMessagesLoading && !hasCurrentRemoteReadBaseline() &&
            remoteMessages.isEmpty() && remoteTools.isEmpty()) desktopReadNotice(detailDevice,
                detailReadErrorCode?.takeIf { remoteMessagesError != null && it.first == session.id }?.second) else null
        val detailInput = remoteDetailMetadata?.input
        val supportsInputV2 = detailDevice?.isSyncOnly != true && remoteClient?.controlCapabilities?.let {
            RemoteSendPolicy.supportsMessageInputV2(it, detailInput)
        } == true
        val supportsAttachments = supportsInputV2 && detailDevice != null && detailInput?.fileUpload == true &&
            remoteClient?.controlCapabilities?.fileUpload == true &&
            "input_attachments_v1" in detailDevice.capabilities &&
            "input_attachments_v1" in detailInput.capabilities &&
            "input_attachments_v1" in remoteClient?.controlCapabilities?.capabilities.orEmpty()
        val availableModels = remoteDetailMetadata?.models.orEmpty().filter { it.available }
        val selectedDetailModel = availableModels.firstOrNull { it.key == selectedDetailModelKey }
        // remember, not rememberSaveable: leaving this screen discards the local timeline.
        var localModelChanges by remember(session.id) { mutableStateOf(RemoteLocalModelChanges()) }
        var modelChangeTipId by remember(session.id) { mutableStateOf<String?>(null) }
        LaunchedEffect(session.id, modelChangeTipId) {
            val id = modelChangeTipId ?: return@LaunchedEffect
            delay(3_000)
            if (modelChangeTipId == id) modelChangeTipId = null
        }
        LaunchedEffect(session.id, remotePendingSend?.id) {
            if (remotePendingSend?.sessionId == session.id) localModelChanges = localModelChanges.seal()
        }
        val displayedTurnMessages = remember(continuation, remoteMessages) {
            continuation?.messagesForDisplay(remoteMessages) ?: remoteMessages
        }
        val placementResponseId = remember(continuation, remoteMessages) { continuation?.placementResponseId(remoteMessages) }
        val entries = remember(remoteMessages, remoteTools, localModelChanges.notices, optimistic, continuation) {
            val pendingUser = when {
                optimistic != null && remoteMessages.none { !it.isReference && it.role == "user" } ->
                    RemoteConversationEntry.PendingUser("optimistic-create", session.id, optimistic.text.trim(), optimistic.attachmentCount, isCreate = true)
                continuation != null && continuation.projectedUser(remoteMessages) == null ->
                    RemoteConversationEntry.PendingUser("optimistic-continuation-${continuation.submissionId}", session.id,
                        continuation.text.trim(), continuation.attachmentIds.size, isCreate = false)
                else -> null
            }
            RemoteConversationTimeline.entries(displayedTurnMessages, remoteTools, localModelChanges.notices, pendingUser, placementResponseId)
        }
        val earlierLongTurns = remember(entries) { RemoteConversationTimeline.earlierLongTurns(entries) }
        gallerySelection?.let { selected ->
            val client = remoteClient
            if (client == null || !canReadRemoteArtifactBlock(session, selected) || !remoteSyncEnabled ||
                screen != Screen.SESSION_DETAIL || !networkAvailable) {
                LaunchedEffect(selected) { gallerySelection = null }
            } else {
                val connection = client.connectionEpoch
                val images = remember(entries, remoteArtifacts, session.id) {
                    RemoteGallery.images(entries, session.id, remoteArtifacts)
                }
                RemoteGalleryViewer(images, selected, load = { image ->
                    check(client.connectionEpoch == connection && client === remoteClient && selectedSession?.id == session.id)
                    downloadConversationBlock(client, session.id, image, ArtifactPurpose.CONTENT).second
                }, select = { gallerySelection = it }, open = { openRemoteArtifactBlock(session, it) })
            }
        }
        val awaitingUserProjection = continuation != null && continuation.projectedUser(remoteMessages) == null &&
            (displayedTurnMessages.size != remoteMessages.size || placementResponseId != null ||
                continuation.hasResponse(remoteMessages) || continuation.hasTerminalRun(session, remoteMessages))
        var refreshedProjectionSeq by remember(continuation?.submissionId) { mutableStateOf<Pair<String, String?>?>(null) }
        LaunchedEffect(session.id, continuation?.submissionId, displayedReadSeq, awaitingUserProjection,
            networkAvailable, remoteSyncEnabled, remoteMessagesLoading) {
            val key = session.id to displayedReadSeq
            if (awaitingUserProjection && networkAvailable && remoteSyncEnabled && !remoteMessagesLoading && refreshedProjectionSeq != key) {
                delay(1_500)
                if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) && !remoteMessagesLoading) {
                    refreshedProjectionSeq = key
                    fetchRemoteMessages(silent = true)
                }
            }
        }
        val latestActivityUser = remember(remoteMessages) {
            RemoteActivityPresentation.latestUserMessage(remoteMessages)
        }
        val activitySignature = remember(
            session.id, session.controlVersion, session.runId, session.runStatus,
            optimistic?.commandId, remoteOptimisticContinuation?.commandId, remoteHomeSubmissionStatus,
            remoteMessages, remoteTools,
        ) {
            listOf(session.id, session.controlVersion, session.runId, session.runStatus,
                optimistic?.commandId, remoteOptimisticContinuation?.commandId, remoteHomeSubmissionStatus,
                remoteMessages.joinToString(";") { "${it.id}:${it.revision}" },
                remoteTools.joinToString(";") { "${it.id}:${it.revision}:${it.status}" }).joinToString(":")
        }
        val deliveryLabel = optimistic?.let { create ->
            RemoteActivityPresentation.createDeliveryLabel(create.commandId, create.commandStatus, create.runId, session, remoteMessages)
        }
        val hasPendingContinuation = continuation?.let {
            !it.hasTerminalRun(session, remoteMessages)
        } == true
        val pendingSend = remotePendingSend?.takeIf { it.sessionId == session.id }
        val pendingInput = pendingSend != null && !pendingSend.isTerminal &&
            !RemoteActivityPresentation.hasTerminalRun(pendingSend.id, pendingSend.runId, session, remoteMessages)
        val pendingCreate = optimistic != null &&
            !RemoteActivityPresentation.hasTerminalRun(optimistic.commandId, optimistic.runId, session, remoteMessages)
        val awaitsActivityUpdate = RemoteActivityPresentation.awaitsUpdate(
            pendingCreate || hasPendingContinuation || pendingInput,
            session.runStatus, remoteMessages.any { RemoteActivityPresentation.showsStreamingIndicator(it, session, latestActivityUser, continuation) })
        val projectionWait = remoteProjectionWaitReason.takeIf { isWaitingForProjection }
        val awaitsActivityOrProjection = awaitsActivityUpdate ||
            (projectionWait != null && projectionWait != RemoteDetailReadWait.DISPLAY_REPAIR)
        var activityWaitExpired by remember(activitySignature, projectionWait, awaitsActivityOrProjection) { mutableStateOf(false) }
        LaunchedEffect(activitySignature, projectionWait, awaitsActivityOrProjection) {
            if (awaitsActivityOrProjection) {
                delay(RemoteActivityPresentation.SYNC_WARNING_DELAY_SECONDS * 1_000)
                activityWaitExpired = true
            }
        }
        val noProgressSeconds = if (activityWaitExpired) RemoteActivityPresentation.SYNC_WARNING_DELAY_SECONDS else 0L
        val projectionWaitingMessage = projectionWait?.message(
            networkAvailable, noProgressSeconds, desktopOffline = detailOffline)
        // Brief initial imports keep normal loading. After the grace period,
        // also cover empty history with no pending command or run.
        val activityInterruption = projectionWaitingMessage ?: if (awaitsActivityUpdate) RemoteActivityPresentation.interruptionMessage(
            networkAvailable, remoteMessagesError != null || remoteControlStateStale || (!holdingOffline && detailDevice?.isOnline == false) || session.syncStatus in setOf("stale", "error"),
            session.runStatus, noProgressSeconds,
            isCreatingSession = isOptimisticCreate && session.id.startsWith("pending:") && optimistic?.commandId == null,
            desktopOffline = detailOffline) else null
        // Repair and verification can leave the last snapshot on screen. Its activity is no longer live.
        val activityPaused = activityInterruption != null || projectionWait == RemoteDetailReadWait.DISPLAY_REPAIR ||
            projectionWait == RemoteDetailReadWait.VERIFYING_STATE
        val awaitingContinuationRun = continuation?.awaitsRunProjection(session, remoteMessages) == true
        val awaitingInputRun = awaitingContinuationRun || remotePendingSend?.takeIf {
            it.sessionId == session.id && !it.isTerminal
        }?.let {
            if (it.id == continuation?.commandId) awaitingContinuationRun
            else RemoteActivityPresentation.inputAwaitsRunProjection(it.id, it.runId, session, remoteMessages)
        } == true
        val statusNotice = RemoteActivityPresentation.conversationStatusNotice(session, remoteMessages,
            remoteApprovals, remoteQuestions, awaitingInputRun, activityPaused)
        val allowsLiveActivity = RemoteActivityPresentation.allowsLiveActivity(session, statusNotice, activityPaused)
        LaunchedEffect(session.id, activityInterruption) {
            Log.i("LobsterRenderer", "Activity presentation changed session=${session.id.take(8)} run=${session.runId?.take(8)} " +
                "interrupted=${activityInterruption != null} desktopOffline=$detailOffline " +
                "network=$networkAvailable liveActivity=$allowsLiveActivity reason=${activityInterruption ?: "none"}")
        }

        val pendingApprovals = remoteApprovals.filter { it.pendingForDisplay && RemoteActivityPresentation.ownsPendingDecision(session, it.runId) }
        val pendingQuestion = remoteQuestions.firstOrNull { it.pendingForDisplay && RemoteActivityPresentation.ownsPendingDecision(session, it.runId) }
        val questionKey = pendingQuestion?.let { it.runId to it.id }
        var questionIndex by remember(session.id, questionKey) { mutableIntStateOf(0) }
        var questionDeferred by remember(session.id, questionKey) { mutableStateOf(false) }
        var questionReplyFocused by remember(session.id, questionKey) { mutableStateOf(false) }
        val selectedAnswers = remember(session.id, questionKey) { mutableStateMapOf<String, Set<String>>() }
        val otherAnswers = remember(session.id, questionKey) { mutableStateMapOf<String, String>() }
        var activeApprovalId by remember(session.id) { mutableStateOf<String?>(null) }
        val activeApproval = pendingApprovals.firstOrNull { it.id == activeApprovalId } ?: pendingApprovals.firstOrNull()
        var approvalsDeferred by remember(session.id, pendingApprovals.isEmpty()) { mutableStateOf(false) }
        val waitKey = session.runId?.takeIf { session.runStatus == "waiting_local" }?.let { it to session.runStatusVersion }
        var waitRepresented by remember(session.id, waitKey) { mutableStateOf(false) }
        var waitDeferred by remember(session.id, waitKey) { mutableStateOf(false) }
        val hasProjectedRequest = pendingApprovals.isNotEmpty() || pendingQuestion != null
        LaunchedEffect(waitKey, hasProjectedRequest) {
            if (waitKey != null && hasProjectedRequest) waitRepresented = true
        }
        val desktopWait = waitKey != null && !hasProjectedRequest && !waitRepresented && pendingQuestion == null
        var preferApproval by remember(session.id, pendingApprovals.isEmpty(), questionKey) { mutableStateOf(false) }
        val visibleQuestion = pendingQuestion?.takeUnless { questionDeferred || preferApproval }
        val openQuestion = {
            preferApproval = false
            questionDeferred = false
        }
        val openApproval = {
            preferApproval = true
            approvalsDeferred = false
        }
        // Re-evaluate gates when a request expires even if the desktop sends no new event.
        var clockTick by remember(session.id) { mutableIntStateOf(0) }
        val now = remember(remoteApprovals, pendingQuestion, clockTick, session, remoteMessagesLoading, decisionReadySessionId) { decisionNow() }
        val nextExpiry = (pendingApprovals.mapNotNull { it.expiresAt } +
            listOfNotNull(pendingQuestion?.expiresAt)).mapNotNull { runCatching { java.time.Instant.parse(it) }.getOrNull() }
            .filter { it > now }.minOrNull()
        LaunchedEffect(nextExpiry) {
            if (nextExpiry != null) {
                delay(java.time.Duration.between(decisionNow(), nextExpiry).toMillis().coerceAtLeast(0) + 1)
                clockTick++
            }
        }
        val visibleApproval = activeApproval?.takeUnless { approvalsDeferred || pendingQuestion != null && !preferApproval }
        val canPresentPrompt = !drawerOpen && LocalPageTransitionReady.current && screen == Screen.SESSION_DETAIL &&
            !showRemoteSessionMenu && !showDetailModelPicker && !showRemoteDetailAttachmentMenu && !showRemoteDeleteConfirmation &&
            !showRemoteArtifactsSheet && previewRemoteAttachment == null && conversationShareRequest == null && remoteConversationAlert == null
        val conversationListState = androidx.compose.foundation.lazy.rememberLazyListState()
        var followingBottom by androidx.compose.runtime.saveable.rememberSaveable(session.id) { mutableStateOf(true) }
        var settlingUserScroll by remember(session.id) { mutableStateOf(false) }
        var userDragging by remember(session.id) { mutableStateOf(false) }
        var dragStartPosition by remember(session.id) { mutableStateOf<Pair<Int, Int>?>(null) }
        var hasUserScrolled by androidx.compose.runtime.saveable.rememberSaveable(session.id) { mutableStateOf(false) }
        var scrollToBottomRequest by remember(session.id) { mutableIntStateOf(0) }
        var preservesProcessExpansionPosition by remember(session.id) { mutableStateOf(false) }
        var processLayoutGeneration by remember(session.id) { mutableIntStateOf(0) }
        var positionedAtBottom by remember(session.id) { mutableStateOf(false) }
        // Local expansion changes geometry, not conversation data. Resume only for
        // new content or an explicit bottom request, retaining user scroll ownership.
        LaunchedEffect(session.id, remoteMessages, remoteTools, remotePendingSend, continuation,
            session.runStatus, scrollToBottomRequest) {
            preservesProcessExpansionPosition = false
        }
        // Diagnostic timing is not UI state: logging must not trigger recomposition.
        val lastBottomLogAt = remember(session.id) { longArrayOf(0L) }
        fun updateFollowingBottom(enabled: Boolean, reason: String) {
            if (enabled) preservesProcessExpansionPosition = false
            if (followingBottom == enabled) return
            followingBottom = enabled
            Log.i("LobsterRenderer", "Conversation scroll follow enabled=$enabled reason=$reason " +
                "first_index=${conversationListState.firstVisibleItemIndex} " +
                "first_offset=${conversationListState.firstVisibleItemScrollOffset} " +
                "can_scroll_forward=${conversationListState.canScrollForward}")
        }
        fun logBottomScroll(reason: String) {
            val now = android.os.SystemClock.uptimeMillis()
            if (now - lastBottomLogAt[0] < 1_000L) return
            lastBottomLogAt[0] = now
            val layout = conversationListState.layoutInfo
            Log.d("LobsterRenderer", "Conversation bottom scroll reason=$reason " +
                "items=${layout.totalItemsCount} viewport=${layout.viewportEndOffset - layout.viewportStartOffset} " +
                "first_index=${conversationListState.firstVisibleItemIndex} " +
                "first_offset=${conversationListState.firstVisibleItemScrollOffset}")
        }
        val historyPullState = rememberPullToRefreshState()
        var historyAnchor by remember(session.id) { mutableStateOf<RemoteConversationScrollAnchor?>(null) }
        val canLoadHistory = networkAvailable && !isOptimisticCreate && !messageReadInFlight &&
            !remoteMessagesResolvingShortHistory && hasCurrentRemoteReadBaseline()
        LaunchedEffect(session.id, conversationListState) {
            conversationListState.interactionSource.interactions.collectLatest { interaction ->
                when (interaction) {
                    is DragInteraction.Start -> {
                        dragStartPosition = conversationListState.firstVisibleItemIndex to
                            conversationListState.firstVisibleItemScrollOffset
                        userDragging = true
                        updateFollowingBottom(false, "drag_started")
                        settlingUserScroll = false
                    }
                    is DragInteraction.Stop, is DragInteraction.Cancel -> {
                        if (dragStartPosition != (conversationListState.firstVisibleItemIndex to
                            conversationListState.firstVisibleItemScrollOffset)) hasUserScrolled = true
                        userDragging = false
                        settlingUserScroll = true
                        if (!conversationListState.isScrollInProgress) {
                            updateFollowingBottom(!conversationListState.canScrollForward, "user_scroll_settled")
                            settlingUserScroll = false
                        }
                    }
                }
            }
        }
        LaunchedEffect(session.id, conversationListState) {
            snapshotFlow { conversationListState.isScrollInProgress to conversationListState.lastScrolledBackward }
                .collectLatest { (scrolling, backward) ->
                if (scrolling && backward && conversationListState.canScrollForward && !userDragging) {
                    hasUserScrolled = true
                    settlingUserScroll = true
                    updateFollowingBottom(false, "scroll_backward")
                }
                if (!scrolling && settlingUserScroll) {
                    updateFollowingBottom(!conversationListState.canScrollForward, "user_scroll_settled")
                    settlingUserScroll = false
                }
            }
        }
        LaunchedEffect(session.id, conversationListState) {
            snapshotFlow {
                conversationListState.firstVisibleItemIndex to conversationListState.firstVisibleItemScrollOffset
            }.collectLatest { position ->
                if ((userDragging || settlingUserScroll) && dragStartPosition != position) {
                    hasUserScrolled = true
                }
            }
        }
        val trailingSpacer = 24.dp
        val showsScrollToBottom = showConversationReturnButton(session.id, conversationListState, hasUserScrolled, followingBottom, trailingSpacer)
        LaunchedEffect(session.id, scrollToBottomRequest) {
            if (scrollToBottomRequest == 0 || preservesProcessExpansionPosition) return@LaunchedEffect
            val last = conversationListState.layoutInfo.totalItemsCount - 1
            if (last >= 0 && followingBottom) {
                logBottomScroll("return_button")
                conversationListState.stopScroll()
                conversationListState.animateScrollToItem(last)
            }
        }
        // Coalesce measurements without restarting the deadline for each token.
        // Compose owns animation cancellation and system motion scaling.
        // Restarting cancels a queued delay or active animation before expansion
        // can drag the viewport; retain initial-position state across restarts.
        LaunchedEffect(session.id, conversationListState, processLayoutGeneration) {
            snapshotFlow {
                val layout = conversationListState.layoutInfo
                val last = layout.visibleItemsInfo.lastOrNull()
                listOf(layout.totalItemsCount, layout.viewportEndOffset,
                    last?.index ?: -1, last?.offset ?: 0, last?.size ?: 0,
                    preservesProcessExpansionPosition)
            }.conflate().collect {
                if (positionedAtBottom) delay(60)
                if (followingBottom && !preservesProcessExpansionPosition &&
                    !remoteHistoryLoading && !conversationListState.isScrollInProgress &&
                    conversationListState.canScrollForward) {
                    val last = conversationListState.layoutInfo.totalItemsCount - 1
                    if (last >= 0) {
                        logBottomScroll("layout_changed")
                        try {
                            if (positionedAtBottom) conversationListState.animateScrollToItem(last)
                            else conversationListState.scrollToItem(last)
                            positionedAtBottom = true
                        } catch (cancelled: kotlinx.coroutines.CancellationException) {
                            // A gesture can interrupt this scroll without disposing the screen.
                            // Leave the collector alive; a later return to bottom resumes follow.
                            kotlinx.coroutines.currentCoroutineContext().ensureActive()
                        }
                    }
                }
            }
        }

        LaunchedEffect(entries.firstOrNull()?.key, historyAnchor) {
            val anchor = historyAnchor
            // LazyColumn preserves existing keys itself. If pagination extends
            // the first response group, its first-message key changes; restore
            // the old response's viewport using its message identity instead.
            if (anchor != null && entries.none { it.key == anchor.entryKey }) {
                val index = entries.indexOfFirst { anchor.messageId in it.messageIds }
                if (index >= 0) conversationListState.scrollToItem(
                    (anchor.listIndex - anchor.entryIndex + index).coerceAtLeast(0), anchor.scrollOffset)
            }
        }
        LaunchedEffect(remoteHistoryLoading) {
            if (!remoteHistoryLoading) {
                val completedAnchor = historyAnchor
                delay(60)
                if (!remoteHistoryLoading && historyAnchor == completedAnchor) historyAnchor = null
            }
        }

        val currentRun = currentRemoteRun(session)
        val canDeleteSession = canDeleteRemoteSession(session, detailDevice)
        val showsStopControl = isOptimisticCreate || RemoteCancellationPolicy.canRequestStop(currentRun?.status) || currentRun?.status == "cancelling"
        val detailLock = if (remoteRestoreBlocked) "本地命令记录无法读取，为避免重复发送，已暂停续聊"
        else conversationLockedMessage(
            if (holdingOffline && presence == "unknown") detailDevice?.copy(connectionStatus = "unknown") else detailDevice,
            networkAvailable, holdingOffline && presence != "unknown")
            .takeUnless { showsStopControl || isOptimisticCreate }
        // Keep the upload sources alive until confirmation. A failed turn exposes them for retry.
        val draftAttachments = remoteDetailAttachments.filterNot { it.id in continuation?.attachmentIds.orEmpty() }
        val lockedEmpty = remoteRestoreBlocked || detailLock != null && remoteDetailDraft.isEmpty() && draftAttachments.isEmpty()
        val hasStopRequest = currentRun?.let {
            remoteStopRequests[session.id to it.id]?.blocksRetry(it.status)
        } == true
        val stopReady = !hasStopRequest && networkAvailable &&
            detailDevice?.hasControlAccess == true && "run.cancel" in detailDevice.capabilities &&
            remoteDetailStaleSessionId != session.id && hasCurrentRemoteReadBaseline() && !remoteControlStateStale &&
            !remoteCommandBusy
        val canStopRun = stopReady && RemoteCancellationPolicy.canRequestStop(currentRun?.status)
        val sendUnavailable = if (!networkAvailable) "网络不可用，草稿已保留" else
            if (holdingOffline) (if (presence == "unknown") "连接状态未知" else "正在确认电脑连接状态") else
            if (detailDevice?.isOnline == false) detailLock ?: "连接状态未知" else
            if (projectionWaitingMessage != null) projectionWaitingMessage else
            if ((remoteDetailStaleSessionId == session.id || !hasCurrentRemoteReadBaseline()) || remoteControlStateStale)
            "正在恢复会话连接，暂时只能查看缓存" else
            if (isOptimisticCreate) "当前任务尚未结束" else
            RemoteSendPolicy.unavailableReason(
                session, remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId },
                remoteClient?.controlCapabilities, remotePendingSend, currentRun?.status)
                ?: if (remoteClient?.hasServerClock != true) "正在同步服务器时间" else null
        val isStoppingRun = hasStopRequest || currentRun?.status == "cancelling"
        val stoppedNotice = statusNotice?.takeIf { session.runStatus == "cancelled" && !isStoppingRun }
        val stoppedAnchor = remember(entries, stoppedNotice, latestActivityUser, remoteTools) {
            stoppedNotice?.let { RemoteActivityLayout.stoppedFooterAnchor(entries, it, latestActivityUser, remoteTools) }
        }
        val lastTranscriptEntry = entries.lastOrNull { it.messageIds.isNotEmpty() }
        val hasConnectionIssue = !networkAvailable || detailDevice?.isOnline != true
        val hasActiveRun = currentRun != null && !RemoteActivityPresentation.isTerminal(currentRun.status)
        val showUnavailableControlNotice = !isOptimisticCreate && (statusNotice == null || detailDevice?.isSyncOnly != true) && activityInterruption == null &&
            sendUnavailable != null && !hasConnectionIssue && !hasActiveRun && !remoteCommandBusy && !remoteMessagesLoading &&
            !remoteControlStateStale && remoteDetailStaleSessionId != session.id && hasCurrentRemoteReadBaseline() &&
            !hasPendingContinuation && remotePendingSend?.let { it.sessionId == session.id && !it.isTerminal } != true
        val inputMetadataStatus = if (supportsInputV2 || isOptimisticCreate || showUnavailableControlNotice && detailDevice?.isSyncOnly == true) null else when {
            detailDevice?.isSyncOnly == true -> t(if (remoteLoading) "检查中…" else "电脑未开启手机远程控制（仅云端同步）· 点击刷新")
            remoteClient?.controlCapabilities?.projectionVersion?.let { it < 2 } == true ->
                "服务端当前使用 projection 1，暂不支持模型选择。"
            remoteClient?.controlCapabilities?.let {
                !it.modelSelection || "input_schema_v2" !in it.capabilities ||
                    "model_selection_v1" !in it.capabilities
            } == true -> "当前服务端环境尚未开启模型选择能力。"
            detailDevice != null && ("input_schema_v2" !in detailDevice.capabilities ||
                "model_selection_v1" !in detailDevice.capabilities) ->
                "当前电脑尚未完成新版输入能力注册，请重启桌面客户端后重试。"
            remoteDetailMetadata?.input == null -> if (remoteDetailMetadataLoading)
                "正在同步模型能力…" else "模型能力同步失败，点击重试。"
            detailInput?.let { 2 !in it.schemaVersions || !it.modelSelection } == true ->
                "模型选择能力尚未生效，请刷新后重试。"
            detailInput?.sendSupported == false -> "当前电脑不支持此处选择模型。"
            detailInput?.sendAvailable == false -> "模型选择暂不可用，请确认电脑在线、Agent 和模型目录已同步。"
            else -> null
        }
        val requestVoice = rememberVoiceEntry(
            target = VoiceTarget.SESSION_DETAIL, destination = "detail:${user?.ownerId}:${session.id}:$screen", draft = remoteDetailDraft,
            available = !lockedEmpty && !remoteCommandBusy && !showsStopControl, onDenied = { showRemoteConversationAlert(MediaPermissionNotice.MICROPHONE.title, MediaPermissionNotice.MICROPHONE.message, expectedSessionId = session.id) },
        )
        fun attachmentFailure(message: String, title: String = "无法添加附件") {
            showRemoteConversationAlert(title, message, expectedSessionId = session.id)
        }
        val albumOwner = user?.ownerId
        val albumDestination = "detail:$albumOwner:${session.id}:$screen"
        var requestedAlbumDestination by rememberSaveable { mutableStateOf<String?>(null) }
        val importAlbum = rememberAlbumImporter(albumDestination,
            isCurrent = { user?.ownerId == albumOwner && screen == Screen.SESSION_DETAIL && selectedSession?.id == session.id },
            imageCount = {
                // Upload failure can restore earlier photos while the album is importing.
                val sendingIds = remoteOptimisticContinuation?.takeIf { it.sessionId == session.id }?.attachmentIds.orEmpty()
                remoteDetailAttachments.count { it.isImage && it.id !in sendingIds }
            },
            add = { remoteDetailAttachments.addAll(it); it.size },
            report = { attachmentFailure(it) })
        val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(10)) { uris ->
            val destination = requestedAlbumDestination
            requestedAlbumDestination = null
            if (destination == albumDestination) importAlbum(uris)
        }
        fun currentDocumentDestination() = "detail:${user?.ownerId}:${selectedSession?.id}:$screen:${AppConfiguration.environment.name}:$remoteDetailEpoch"
        val documentDestination = currentDocumentDestination()
        val (importingDocument, importDocument) = rememberDesktopDocumentImport(
            documentDestination, "conversation", maxFileBytes = detailInput?.maxFileBytes,
            isCurrent = { screen == Screen.SESSION_DETAIL && selectedSession?.id == session.id &&
                currentDocumentDestination() == documentDestination },
            add = { remoteDetailAttachments.add(it) }, report = { attachmentFailure(it) },
        )
        var fileDestination by rememberSaveable { mutableStateOf<String?>(null) }
        val file = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            val expected = fileDestination
            fileDestination = null
            if (uri != null && expected == documentDestination) importDocument(uri)
        }
        val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
            val uri = pendingRemoteDetailCameraUri
            pendingRemoteDetailCameraUri = null
            val analytics = if (saved && uri != null) AppAnalytics.begin(RLogAction.FILE, "operation" to "add", "page" to "conversation", "resource_source" to "camera") else null
            if (!saved || uri == null) {
                uri?.let(::deleteTemporaryAttachment)
                if (saved) attachmentFailure("未获取到相机照片", "无法打开相机")
            } else if (draftAttachments.count { it.isImage } >= 10) {
                analytics?.record("end", "failed", "attachment_count" to 0, "reason_code" to "invalid")
                deleteTemporaryAttachment(uri)
                attachmentFailure("最多可添加 10 张图片", "图片数量已达上限")
            } else {
                remoteDetailAttachments.add(HomeAttachment(
                    UUID.randomUUID().toString(), "相机照片", true, uri, loadImagePreview(uri), temporary = true,
                ))
                analytics?.success("attachment_count" to 1)
            }
        }
        fun launchDetailCameraAuthorized() {
            if (!supportsAttachments) {
                if (!remoteDetailMetadataLoading) refreshRemoteDetailMetadata()
                attachmentFailure(if (remoteDetailMetadataLoading) "正在读取附件能力，请稍后再试"
                    else "当前电脑暂不支持在会话中发送附件")
                return
            }
            if (draftAttachments.count { it.isImage } >= 10) {
                attachmentFailure("最多可添加 10 张图片", "图片数量已达上限")
                return
            }
            val uri = runCatching(::createCameraOutputUri).getOrElse {
                attachmentFailure("无法准备相机照片，请稍后重试", "无法打开相机")
                return
            }
            pendingRemoteDetailCameraUri = uri
            runCatching { camera.launch(uri) }.onFailure {
                pendingRemoteDetailCameraUri = null
                deleteTemporaryAttachment(uri)
                attachmentFailure("当前设备没有可用的相机", "无法打开相机")
            }
        }
        val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted && screen == Screen.SESSION_DETAIL && selectedSession?.id == session.id && user != null) {
                launchDetailCameraAuthorized()
            } else if (!granted) {
                attachmentFailure(MediaPermissionNotice.CAMERA.message, MediaPermissionNotice.CAMERA.title)
            }
        }
        fun launchDetailCamera() {
            if (!supportsAttachments) {
                if (!remoteDetailMetadataLoading) refreshRemoteDetailMetadata()
                attachmentFailure(if (remoteDetailMetadataLoading) "正在读取附件能力，请稍后再试"
                    else "当前电脑暂不支持在会话中发送附件")
                return
            }
            if (draftAttachments.count { it.isImage } >= 10) {
                attachmentFailure("最多可添加 10 张图片", "图片数量已达上限")
                return
            }
            if (ContextCompat.checkSelfPermission(this@MainActivity,
                    Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                launchDetailCameraAuthorized()
            } else {
                cameraPermission.launch(Manifest.permission.CAMERA)
            }
        }
        LaunchedEffect(remoteCommandError) {
            remoteCommandError?.let(::toast)
        }
        val presentedPrompt = when {
            !canPresentPrompt -> null
            visibleQuestion != null -> listOf("question", visibleQuestion.runId, visibleQuestion.id, visibleQuestion.version)
            visibleApproval != null -> listOf("approval", visibleApproval.runId, visibleApproval.id, visibleApproval.version)
            desktopWait && !waitDeferred -> listOf("local", session.runId, session.runStatusVersion)
            else -> null
        }
        LaunchedEffect(presentedPrompt) {
            if (presentedPrompt != null) {
                focusManager.clearFocus()
                keyboardController?.hide()
                cancelVoiceInput()
            }
        }
        if (showRemoteDeleteConfirmation) {
            RemoteSessionDeleteConfirmation(session, remoteSessionDeleting,
                onDismiss = { showRemoteDeleteConfirmation = false },
                onDelete = { requestRemoteSessionDeletion(session) })
        }
        LaunchedEffect(session.id, session.runId, session.runStatus, remoteMessages, continuation) {
            reconcileRemoteContinuation(session)
        }
        BoxWithConstraints(Modifier.fillMaxSize()) {
        val bottomBarLimit = (maxHeight - 96.dp).coerceAtLeast(maxHeight / 2)
        NavigationGlassScaffold(constrainReadingWidth = true, containerColor = conversationPageSurface(), floatingControls = true, topBar = {
            Column {
                val showsMenu = AppDrawerNavigation.showsMenu(Screen.SESSION_DETAIL.name, sessionDetailBackScreen in setOf(Screen.SESSIONS, Screen.TASK_SEARCH))
                ConversationNavigationBar(showsMenu, if (showsMenu) openDrawer else ::leaveRemoteSessionDetail,
                    title = {
                        val agentCatalog = remoteDetailMetadata?.agents
                        val defaultId = agentCatalog?.defaultAgentId ?: "main"
                        val headerId = session.agentId ?: defaultId
                        val headerAgent = agentCatalog?.items?.firstOrNull { it.id == headerId }
                        val headerIcon = if (session.agentId == null && session.agentIcon != null) session.agentIcon else
                            AgentAvatarSelection.icon(session.deviceId, headerId, headerAgent, listOf(session), supportsMultiAgent = agentCatalog != null)
                        ConversationAgentTitle(session.displayTitle,
                            headerIcon, headerId == defaultId || headerId == "main" || headerAgent?.isMainAgent == true,
                            sessionId = session.id, isForked = session.isForked,
                            activity = remoteAgentActivitySnapshot(session, remoteMessages, remoteTools, continuation,
                                pendingProjection = awaitingInputRun || optimistic != null && (optimistic.commandId == null || deliveryLabel != null),
                                interrupted = !networkAvailable || detailOffline ||
                                    !allowsLiveActivity || remoteMessagesError != null || remoteControlStateStale,
                                stopping = isStoppingRun, deliveryLabel = deliveryLabel),
                            idleSubtitle = detailDevice?.let { RemoteDeviceSelection.label(it, remoteSnapshot?.items.orEmpty()) } ?: session.deviceName.ifBlank { headerAgent?.name ?: session.agentName.orEmpty() })
                    }, onMore = {
                        focusManager.clearFocus()
                        keyboardController?.hide()
                        if (!isOptimisticCreate) recordRemoteSessionDeletionAccess(remoteSessionDeletionCheck(session, detailDevice))
                        showRemoteSessionMenu = true
                    }) {
                        if (showRemoteSessionMenu) ConversationMenu(!isOptimisticCreate && canDeleteSession, { showRemoteSessionMenu = false },
                            canShowFiles = !isOptimisticCreate,
                            onFiles = {
                                                    recordNavigation("artifacts", "conversation")
                                                    showRemoteArtifactsSheet = true
                                                    if (remoteArtifacts.isEmpty() && !remoteArtifactsLoading) {
                                                        val client = remoteClient
                                                        val ownerId = user?.userId
                                                        if (client != null && ownerId != null)
                                                            refreshRemoteArtifacts(session, client, ownerId)
                                                    }
                            }, onDelete = { showRemoteDeleteConfirmation = true })
                }
            }
        }, bottomBar = {
            val hasDecision = pendingQuestion != null || activeApproval != null
            Column(Modifier.fillMaxWidth().then(if (hasDecision) Modifier.heightIn(max = bottomBarLimit) else Modifier)
                .background(conversationPageSurface())
                .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                .padding(top = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                if (hasDecision) {
                    BoxWithConstraints(Modifier.weight(1f, fill = false).padding(horizontal = 14.dp)
                        .widthIn(max = 560.dp).fillMaxWidth().padding(bottom = if (questionReplyFocused) 8.dp else 4.dp)) {
                        // On short viewports the whole dock can scroll, including its actions.
                        val dockModifier = if (maxHeight < 280.dp * LocalDensity.current.fontScale)
                            Modifier.verticalScroll(rememberScrollState()) else Modifier
                        Column(dockModifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (pendingQuestion != null && visibleQuestion == null) {
                                val media = MediaConfirmation.from(pendingQuestion.items)
                                DecisionReopenRow(media?.title(pendingQuestion) ?: questionTitle(pendingQuestion), media?.icon ?: LobsterIconName.QuestionBubble,
                                    questionIndex, pendingQuestion.items.size, t(if (media == null) "展开回答" else "展开确认"), openQuestion)
                            }
                            if (activeApproval != null && visibleApproval == null) {
                                DecisionReopenRow(activeApproval.title.ifBlank { t("需要确认") }, LobsterIconName.Shield,
                                    pendingApprovals.indexOf(activeApproval), pendingApprovals.size, t("展开确认"), openApproval)
                            }
                            if (visibleQuestion != null) {
                                RemoteQuestionCard(session, visibleQuestion, selectedAnswers, otherAnswers,
                                    now, questionIndex, { questionIndex = it }, { questionReplyFocused = it },
                                    stopReady = stopReady && currentRun?.id == visibleQuestion.runId &&
                                        RemoteCancellationPolicy.canRequestStop(currentRun.status, hasExpiredQuestion = true),
                                    stopping = isStoppingRun,
                                    later = { focusManager.clearFocus(); questionDeferred = true })
                            } else if (visibleApproval != null) {
                                RemoteApprovalPrompt(session, visibleApproval, now, pendingApprovals,
                                    { activeApprovalId = it }, later = { approvalsDeferred = true })
                            }
                        }
                    }
                }
                if ((!questionReplyFocused || visibleQuestion == null) && (unavailable == null || remoteDetailDraft.isNotBlank() || draftAttachments.isNotEmpty())) {
                    if (unavailable != null) {
                        if (unavailable.first == "电脑已离线") {
                            Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                LobsterIcon(LobsterIconName.InfoCircle, 13.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                Text(t("电脑离线，草稿会保留"), style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    } else if (detailDevice != null && detailOffline && !isOptimisticCreate && !showsStopControl && networkAvailable) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            LobsterIcon(LobsterIconName.AlertCircleFilled, 13.5.dp,
                                tint = if (isLobsterInDarkTheme()) Color(0xFFFBBF24) else Color(0xFFF59E0B))
                            val status = if (remoteDetailDraft.isNotEmpty() || draftAttachments.isNotEmpty())
                                "电脑离线，草稿会保留" else "电脑离线"
                            Text(session.deviceName + " · " + t(status), Modifier.weight(1f), style = LobsterTypography.Caption,
                                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            StatusAction("重试", primary = false, busy = retryDesktopId != null, compact = true) {
                                LobsterHaptics.play(window.decorView, LobsterHaptics.Event.SelectionChanged)
                                retryDesktopStatus(detailDevice)
                            }
                        }
                    } else if (inputConflict?.matches(session) == true) {
                        InputSyncNotice()
                    } else if (supportsInputV2) {
                        remoteDetailSubmissionStatus?.let { status ->
                            Text(status,
                                modifier = Modifier.padding(horizontal = 16.dp).padding(top = 7.dp),
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = LobsterTypography.Caption)
                        }
                    } else if (inputMetadataStatus != null) {
                        Row(Modifier.fillMaxWidth().clickable { if (detailDevice?.isSyncOnly == true) refreshRemoteDevices() else refreshRemoteDetailMetadata() }
                            .padding(horizontal = 16.dp, vertical = 7.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            LobsterIcon(LobsterIconName.InfoCircle, 14.dp,
                                tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(inputMetadataStatus,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                style = LobsterTypography.Caption)
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    TaskComposerField(
                        modifier = Modifier.padding(horizontal = 16.dp),
                        text = remoteDetailDraft,
                        onTextChange = {
                            composerInputMode.selectVoiceMode(false)
                            trackDictatedEdit(remoteDetailDraft, it)
                            updateRemoteDetailDraft(it)
                        },
                        placeholder = detailLock ?: "分配一个任务或提问任何问题",
                        inputLocked = lockedEmpty,
                        onLockedTap = { detailLock?.let { toast(t(it)) } },
                        attachmentEnabled = !importingDocument && !session.id.startsWith("pending:"),
                        permissionControl = if (lockedEmpty || (permissionBusy != session.id && !permissionAvailable(session))) null else {{
                            androidx.compose.runtime.key(session.id, session.controlVersion) {
                                SessionPermissionControl(session.permissionPreset, permissionBusy == session.id, ::t) { submitPermission(session, it) }
                            }
                        }},
                        inlineModel = if (lockedEmpty || session.id.startsWith("pending:") || !supportsInputV2) null else {{
                            val label = when {
                                selectedDetailModel != null -> listOfNotNull(selectedDetailModel.displayName,
                                    selectedDetailThinking?.takeIf(String::isNotBlank)).joinToString(" · ")
                                session.inputModel != null -> listOfNotNull(session.inputModel.displayName,
                                    session.inputModel.thinkingLevel?.takeIf(String::isNotBlank)).joinToString(" · ")
                                else -> t("选择模型")
                            }
                            HomeInlineModelChip(label,
                                selectedDetailModel?.let { ModelIconIdentity(it.displayName, it.providerLabel, it.modelId) }
                                    ?: session.inputModel?.let { ModelIconIdentity(it.displayName) },
                                isCustom = selectedDetailModel?.let { it.source == RemoteModelSource.CUSTOM }
                                    ?: (session.inputModel?.source == "custom")) {
                                recordNavigation("model_picker", "conversation")
                                showDetailModelPicker = true
                            }
                        }},
                        hasAttachments = draftAttachments.isNotEmpty(),
                        canSend = resendJob == null && !importingDocument && detailLock == null && detailDevice?.isSyncOnly != true && sendUnavailable == null && !remoteCommandBusy && !remoteCommandStoreBlocked,
                        canStartVoiceInput = !lockedEmpty && !remoteCommandBusy,
                        onAttachment = {
                            focusManager.clearFocus(); keyboardController?.hide()
                            if (detailDevice?.isSyncOnly == true) toast(t("若要发送任务，请在电脑端开启“允许手机连接此电脑”。"))
                            else if (supportsAttachments) showRemoteDetailAttachmentMenu = true
                            else {
                                if (!remoteDetailMetadataLoading) refreshRemoteDetailMetadata()
                                attachmentFailure(if (remoteDetailMetadataLoading) "正在读取附件能力，请稍后再试"
                                    else "当前电脑暂不支持在会话中发送附件")
                            }
                        },

                        onVoice = requestVoice,
                        voiceLevel = { voiceInputInstance?.level ?: 0f },
                        voiceStartedAt = voiceRequest?.recordingStartedAt ?: 0L,
                        voicePhase = if (voicePhase != VoiceInputPhase.IDLE && voiceRequest?.target == VoiceTarget.SESSION_DETAIL &&
                            voiceRequest?.sessionId == session.id) voicePhase else VoiceInputPhase.IDLE,
                        onVoiceFinish = ::finishVoiceInput,
                        onVoiceCancel = { cancelVoiceInput(userRelease = true) },
                        onVoiceInvalidated = {
                            if (voiceRequest?.target == VoiceTarget.SESSION_DETAIL) cancelVoiceInput()
                        },
                        textFocusRequest = remoteDetailVoiceEditFocusRequest,
                        onTextFocusRequestConsumed = { request ->
                            if (remoteDetailVoiceEditFocusRequest == request) remoteDetailVoiceEditFocusRequest = 0
                        },
                        onSend = {
                            focusManager.clearFocus(); keyboardController?.hide()
                            sendRemoteCurrentMessage()
                        },
                        attachmentPreview = if (draftAttachments.isEmpty()) null else {{
                            Row(Modifier.horizontalScroll(rememberScrollState())
                                .padding(top = 8.dp, start = 16.dp, end = 16.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                draftAttachments.forEach { attachment -> AttachmentPreview(attachment) {
                                    if (remoteDetailAttachments.remove(attachment)) AppAnalytics.record(RLogAction.FILE, "operation" to "remove", "page" to "conversation", "attachment_count" to 1)
                                    releaseAttachment(attachment)
                                } }
                            }
                        }},
                        stopControl = if (showsStopControl) TaskComposerStopControl(
                            isEnabled = canStopRun,
                            isStopping = isStoppingRun,
                            action = ::cancelRemoteCurrentRun,
                        ) else null,
                    )
                    ComposerGenerationNotice()
                }
            }
        }) { padding ->
            if (canPresentPrompt && desktopWait && !waitDeferred) {
                ConversationPrompt(t("需要确认"), LobsterIconName.Shield, padding.calculateBottomPadding(),
                    later = { waitDeferred = true }, actions = { PromptAction(t("稍后"), true) { waitDeferred = true } }) {
                    Text(t("任务正在等待确认"), style = LobsterTypography.CardTitle)
                    Text(t("请在电脑端查看并处理确认事项。"), style = LobsterTypography.SecondaryBody)
                }
            }
            // Match iOS: keep the initial read centered until content or an error arrives.
            // The read baseline also covers the frame before the entry effect starts and
            // credential recovery. Existing content remains visible during background reads.
            val emptyConversation = entries.isEmpty() && remoteTools.isEmpty() &&
                pendingApprovals.isEmpty() && pendingQuestion == null && !desktopWait && continuation == null &&
                remotePendingSend?.sessionId != session.id
            val readingConversation = remoteMessagesLoading || isWaitingForProjection ||
                remotePartialReadSessionId == session.id || !hasCurrentRemoteReadBaseline()
            if (!isOptimisticCreate && emptyConversation && networkAvailable && unavailable == null &&
                remoteMessagesError == null && statusNotice == null && activityInterruption == null && readingConversation) {
                Row(Modifier.fillMaxSize().padding(padding),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center) {
                    LobsterActivityIndicator()
                    Spacer(Modifier.width(12.dp))
                    Text("正在加载对话…", color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Body)
                }
            } else if (unavailable != null && entries.isEmpty() && pendingApprovals.isEmpty() && pendingQuestion == null) {
                val lastSeen = formatDeviceLastSeen(detailDevice?.lastSeenAt, languageStore.language)
                val retired = detailDevice?.blockReason == "DEVICE_RETIRED"
                val offline = unavailable.first == "电脑已离线"
                val badge = if (retired) LobsterIconName.Close else if (offline) LobsterIconName.WifiOff else LobsterIconName.Lock
                Box(Modifier.fillMaxSize().padding(padding), contentAlignment = Alignment.Center) {
                    RemoteReadStateContent(unavailable.first, unavailable.second, LobsterIconName.Computer,
                        modifier = Modifier.verticalScroll(rememberScrollState()), badge = badge,
                        deviceLabel = listOfNotNull(detailDevice?.let { RemoteDeviceSelection.label(it, remoteSnapshot?.items.orEmpty()) } ?: session.deviceName, lastSeen.takeIf { offline }).joinToString(" · "),
                        retryEnabled = !remoteLoading && !remoteMessagesLoading, retry = if (retired) null else ({
                            refreshRemoteDevices()
                            refreshRemoteMessages()
                        }))
                }
            } else if (!isOptimisticCreate && entries.isEmpty() && remoteTools.isEmpty() &&
                pendingApprovals.isEmpty() && pendingQuestion == null &&
                (!networkAvailable || (!remoteMessagesLoading && remoteMessagesError != null))) {
                RemoteReadState("暂时无法加载消息",
                    if (!networkAvailable) "网络不可用，联网后将自动加载。" else remoteMessagesError.orEmpty(),
                    Modifier.fillMaxSize().padding(padding),
                    retry = if (networkAvailable) ::refreshRemoteMessages else null,
                    icon = if (networkAvailable) LobsterIconName.AlertCircle else LobsterIconName.WifiOff)
            } else Box(Modifier.fillMaxSize()
                .padding(bottom = padding.calculateBottomPadding()).pullToRefresh(
                isRefreshing = remoteHistoryLoading,
                state = historyPullState,
                enabled = canLoadHistory || remoteHistoryLoading,
                onRefresh = {
                    if (canLoadHistory) {
                        updateFollowingBottom(false, "load_history")
                        val visible = conversationListState.layoutInfo.visibleItemsInfo.firstOrNull { item ->
                            entries.any { it.key == item.key && it.messageIds.isNotEmpty() }
                        }
                        val entryIndex = entries.indexOfFirst { it.key == visible?.key }
                        historyAnchor = if (visible != null && entryIndex >= 0) {
                            entries[entryIndex].messageIds.firstOrNull()?.let { messageId ->
                                RemoteConversationScrollAnchor(messageId, entries[entryIndex].key,
                                    entryIndex, visible.index, (-visible.offset).coerceAtLeast(0))
                            }
                        } else null
                        if (remoteMessagesCursor.isNullOrBlank()) refreshRemoteMessages()
                        else loadOlderRemoteMessages()
                    }
                },
            )) {
            ConversationMessageList(session.id, conversationListState, padding.calculateTopPadding(), hasHistory = !isOptimisticCreate && entries.isNotEmpty()) {
                // Keep retry reachable even when a long-running task also has a generic sync warning.
                val inlineReadError = remoteMessagesError?.takeIf {
                    networkAvailable && (activityInterruption == null ||
                        (projectionWaitingMessage == null && !detailOffline))
                }
                if (activityInterruption != null && inlineReadError == null) item {
                    if (projectionWaitingMessage != null) {
                        RemoteReadRetryNotice(t(projectionWaitingMessage), enabled = !remoteMessagesLoading,
                            retry = ::refreshRemoteMessages)
                    } else RemoteConnectivityBanner(activityInterruption)
                }
                if (!isOptimisticCreate && emptyConversation && !readingConversation && !hasActiveRun &&
                    !awaitsActivityUpdate && remoteMessages.isEmpty() && remoteMessagesCursor.isNullOrBlank() &&
                    statusNotice == null && activityInterruption == null && remoteMessagesError == null) item {
                    Text("暂无消息",
                        modifier = Modifier.fillMaxWidth().padding(vertical = 48.dp),
                        textAlign = TextAlign.Center,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = LobsterTypography.Body)
                }
                items(entries, key = { it.key }) { entry ->
                    val followedByFooter = stoppedAnchor != null && entry == lastTranscriptEntry
                    when (entry) {
                        is RemoteConversationEntry.PendingUser -> ConversationUserBubble(entry.text, entry.sessionId,
                            modifier = Modifier.padding(
                                top = ConversationMessageSpacing.UserTop,
                                bottom = if (followedByFooter) MessageFooterLayout.ContentSpacing else ConversationMessageSpacing.UserBottom,
                            )) {
                            if (entry.attachmentCount > 0) {
                                if (entry.text.isEmpty()) Text("已添加 ${entry.attachmentCount} 个附件", style = LobsterTypography.Body)
                                else RemoteIconText(LobsterIconName.Paperclip, "${entry.attachmentCount} 个附件", catalogSecondaryText())
                            }
                        }
                        is RemoteConversationEntry.ModelChange -> RemoteModelChangeNotice(
                            entry.notice.previous.name, entry.notice.next.name,
                            modelChangeTipId == entry.notice.id,
                            onDismiss = { modelChangeTipId = null },
                            modifier = Modifier.padding(
                                top = ConversationMessageSpacing.ModelChangeTop,
                                bottom = ConversationMessageSpacing.ModelChangeBottom,
                            ),
                        )
                        is RemoteConversationEntry.Message -> {
                            val role = if (entry.value.isReference) null else entry.value.role
                            RemoteConversationMessage(
                                entry.value,
                                session.id,
                                modifier = Modifier.padding(
                                    top = ConversationMessageSpacing.top(role),
                                    bottom = if (followedByFooter) MessageFooterLayout.ContentSpacing else ConversationMessageSpacing.bottom(role),
                                ),
                                responseIsActive = allowsLiveActivity && RemoteActivityPresentation.isActive(
                                    listOf(entry.value), session, latestActivityUser, continuation),
                                streamMarkdown = allowsLiveActivity && RemoteActivityPresentation.shouldStreamReply(entry.value, session),
                                activityAvailable = allowsLiveActivity,
                                artifacts = RemoteConversationArtifacts.blocks(listOf(entry.value)),
                            )
                        }
                        is RemoteConversationEntry.Response -> {
                            val responseBlocks = entry.values.flatMap { owner -> owner.blocks.map { RemoteResponseBlock(owner.id, it) } }
                            val terminalNotice = entry == lastTranscriptEntry &&
                                statusNotice?.concludes(entry.values, latestActivityUser) == true
                            val inProgress = !terminalNotice && RemoteActivityPresentation.isActive(entry.values, session, latestActivityUser, continuation)
                            val live = allowsLiveActivity && inProgress
                            val sections = RemoteActivityLayout.sections(entry.values)
                            val partition = RemoteActivityLayout.partition(sections, inProgress, remoteTools, terminalNotice)
                            val artifacts = RemoteConversationArtifacts.blocks(entry.values)
                            val footerMessage = RemoteActivityLayout.footerMessage(partition.visible, inProgress)
                            val footerCopyText = footerMessage?.let(RemoteConversationTimeline::copyText).orEmpty()
                            val showsTrailingFooter = footerMessage != null && footerCopyText.isNotEmpty()
                            val trailingNonActivityKey = partition.visible.lastOrNull { !it.activity }?.key
                            Column(
                                Modifier.fillMaxWidth().padding(
                                    top = ConversationMessageSpacing.AssistantTop,
                                    bottom = if (followedByFooter) MessageFooterLayout.ContentSpacing else ConversationMessageSpacing.AssistantBottom,
                                ),
                                verticalArrangement = Arrangement.spacedBy(ConversationMessageSpacing.ResponseSectionGap),
                            ) {
                                val render: @Composable (List<RemoteResponseSection>, Boolean) -> Unit = { displayed, folded ->
                                    displayed.forEach { section ->
                                        androidx.compose.runtime.key(section.key) {
                                            if (section.activity) {
                                                RemoteActivityWindow(section, responseBlocks, entry.values, session.id,
                                                    inProgress && section.key == sections.lastOrNull()?.key, live)
                                            } else if (section.blocks.isEmpty()) {
                                                section.message?.let { RemoteConversationMessage(it, session.id, showFooter = false,
                                                    responseIsActive = live, activityAvailable = allowsLiveActivity,
                                                    streamMarkdown = !folded && RemoteActivityPresentation.shouldStreamReply(it, session)) }
                                            } else {
                                                val hasImmediateFooter = !folded && showsTrailingFooter && artifacts.isEmpty() && section.key == trailingNonActivityKey
                                                Column(
                                                    Modifier.fillMaxWidth().padding(
                                                        top = ConversationMessageSpacing.AssistantContentVertical,
                                                        bottom = if (hasImmediateFooter) 0.dp else ConversationMessageSpacing.AssistantContentVertical,
                                                    ),
                                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                                ) {
                                                    section.blocks.forEach { row ->
                                                        val owner = entry.values.first { it.id == row.messageId }
                                                        RemoteReplyBlock(owner, row.block, session.id, responseBlocks = responseBlocks,
                                                            streamMarkdown = live && !folded && RemoteActivityPresentation.shouldStreamReply(owner, session))
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                if (partition.folded.isNotEmpty()) {
                                    val processKey = "activity:${entry.key}:completed"
                                    RemoteCompletedProcess(
                                        title = RemoteActivityPresentation.completedProcessTitle(
                                            RemoteActivityPresentation.turnDates(entry.values, remoteTools, remoteMessages), languageStore.language, terminalNotice),
                                        expanded = processKey in expandedReplyBlocks,
                                        onExpansionChanged = { expanded ->
                                            preservesProcessExpansionPosition = expanded
                                            processLayoutGeneration++
                                            if (expanded) expandedReplyBlocks.add(processKey) else expandedReplyBlocks.remove(processKey)
                                        },
                                    ) { render(partition.folded, true) }
                                }
                                if (entry.key in earlierLongTurns && !inProgress) {
                                    val replyKey = "reply:${entry.key}"
                                    RemoteCompletedProcess(title = t("长回复"), expanded = replyKey in expandedReplyBlocks,
                                        onExpansionChanged = { expanded ->
                                            preservesProcessExpansionPosition = expanded
                                            processLayoutGeneration++
                                            if (expanded) expandedReplyBlocks.add(replyKey) else expandedReplyBlocks.remove(replyKey)
                                        }) { render(partition.visible, false) }
                                } else render(partition.visible, false)
                                // Reuse the original message for full-answer copy/model metadata and file actions.
                                if (artifacts.isNotEmpty() || remoteArtifacts.isNotEmpty()) {
                                    val owners = if (artifacts.isEmpty()) entry.values.filter { it.role == "assistant" } else entry.values
                                    RemoteArtifactBlockCards(session.id, artifacts, entry.values.last().body, owners.mapTo(hashSetOf()) { it.id })
                                }
                                if (showsTrailingFooter) {
                                    ConversationMessageFooter(
                                        checkNotNull(footerMessage),
                                        footerCopyText,
                                        usage = (if (stoppedNotice?.concludes(entry.values, latestActivityUser) == true)
                                            RemoteTaskCredits.responseUsage(entry.values, remoteTurnCredits) else null)
                                            ?: remoteTurnCredits[footerMessage.id],
                                        modifier = Modifier.padding(bottom = ConversationMessageSpacing.AssistantContentVertical),
                                    )
                                }
                                if (live) {
                                    val tail = sections.lastOrNull()
                                    val lastBlock = tail?.blocks?.lastOrNull()?.block
                                    val tool = lastBlock?.toolCallId?.let { id -> remoteTools.firstOrNull { it.id == id } }
                                    val liveLabel = when {
                                        tail == null || tail.blocks.lastOrNull()?.block?.type == "thinking" -> "正在思考"
                                        !tail.activity && tail.blocks.any { it.block.type in setOf("text", "markdown") } -> "正在生成回复"
                                        lastBlock?.type == "tool_input" && (lastBlock.toolName ?: tool?.name) == "ask_user_question" &&
                                            RemoteActivityPresentation.isToolActive(lastBlock, responseBlocks.firstOrNull {
                                                it.block.type == "tool_output" && it.block.toolCallId == lastBlock.toolCallId
                                            }?.block, tool, true) -> "正在准备提问"
                                        else -> RemoteActivityPresentation.header(responseBlocks.map { it.block }, entry.values,
                                            remoteTools, true, "正在处理")
                                    }
                                    RemoteActiveProcessIndicator(liveLabel)
                                }
                            }
                        }
                        is RemoteConversationEntry.Tools -> Box(
                            Modifier.padding(
                                top = ConversationMessageSpacing.DefaultTop,
                                bottom = ConversationMessageSpacing.DefaultBottom,
                            ),
                        ) { RemoteToolGroup(entry) }
                    }
                    if (followedByFooter) {
                        val anchor = checkNotNull(stoppedAnchor)
                        val copyText = if (anchor.role == "assistant") RemoteConversationTimeline.copyText(anchor) else ""
                        ConversationMessageFooter(anchor, copyText, timestamp = session.runFinishedAt ?: anchor.createdAt,
                            model = anchor.modelDisplayName ?: latestActivityUser?.modelDisplayName,
                            usage = latestActivityUser?.turnUsage,
                            modifier = Modifier.padding(bottom = ConversationMessageSpacing.NoticeVertical))
                    }
                }
                optimistic?.let { pending ->
                    if (pendingCreate && !activityPaused && remoteMessages.none { !it.isReference && it.role == "assistant" }) {
                        item(key = "optimistic-loading-${pending.sessionId}") {
                            Box(Modifier.padding(top = ConversationMessageSpacing.LoadingTop, bottom = ConversationMessageSpacing.LoadingBottom)) {
                                RemoteActiveProcessIndicator(waitingForFirstOutput = true, awaitingRunStart = pending.commandId == null,
                                    awaitingRunStartLabel = "正在创建会话…", progress = activitySignature, animating = allowsLiveActivity,
                                    statusOverride = remoteHomeSubmissionStatus?.takeIf { '%' in it } ?: deliveryLabel)
                            }
                        }
                    }
                }
                val showContinuationProgress = when {
                    isOptimisticCreate || activityPaused || !allowsLiveActivity -> false
                    continuation != null -> hasPendingContinuation && placementResponseId == null && !continuation.hasResponse(remoteMessages)
                    pendingInput -> true
                    else -> session.runStatus in setOf("starting", "queued", "running") && remoteMessages.none {
                        !it.isReference && it.role == "assistant" && it.runId == session.runId
                    }
                }
                if (showContinuationProgress) item(key = "optimistic-continuation-loading-${session.id}") {
                    Box(Modifier.padding(top = ConversationMessageSpacing.LoadingTop, bottom = ConversationMessageSpacing.LoadingBottom)) {
                        RemoteActiveProcessIndicator(waitingForFirstOutput = true, progress = activitySignature, animating = allowsLiveActivity)
                    }
                }
                // Keep control feedback below the current turn, including local
                // placeholders that have not reached the server message list yet.
                if (statusNotice != null && stoppedNotice == null && currentRun?.status != "reconciling" && !isStoppingRun) {
                    item(key = "run-status-notice") {
                        RemoteConversationStatusNotice(L10n.source(statusNotice.title),
                            L10n.source(statusNotice.detail.orEmpty()), informational = statusNotice.informational,
                            modifier = Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical))
                    }
                }
                if (!isOptimisticCreate) {
                    when {
                        currentRun?.status == "reconciling" && !isStoppingRun -> item(key = "task-control-notice") {
                            RemoteConversationStatusNotice(
                                title = L10n.source("停止结果尚未确认"),
                                detail = L10n.source("可重试停止，输入内容已保留。"),
                                actionTitle = L10n.source("重试停止"),
                                action = if (canStopRun) ::cancelRemoteCurrentRun else null,
                                modifier = Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical),
                            )
                        }
                        isStoppingRun -> item(key = "task-control-notice") {
                            RemoteConversationStatusNotice(L10n.source("正在停止当前任务"),
                                L10n.source("草稿已保留，请稍候。"), informational = true,
                                modifier = Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical))
                        }
                        // Sending and receipt reconciliation temporarily disable input; they are not failures.
                        showUnavailableControlNotice -> item(key = "task-control-notice") {
                            if (detailDevice?.isSyncOnly == true) {
                                RemoteConversationStatusNotice(t("电脑未开启手机远程控制"),
                                    t("当前仅开启云端同步，草稿已保留。请在电脑端 LobsterAI 点击左下角“连接手机”并开启“允许手机连接此电脑”，或在“设置 → 设备管理”中开启。"),
                                    actionTitle = t(if (remoteLoading) "刷新中…" else "刷新状态"),
                                    action = if (remoteLoading) null else ({ refreshRemoteDevices() }),
                                    modifier = Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical))
                            } else {
                                RemoteConversationStatusNotice(t("当前会话暂不可控制"), t("草稿已保留，请稍后重试。"),
                                    modifier = Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical))
                            }
                        }
                    }
                }
                pendingSend?.takeIf { RemoteConversationNoticePolicy.showsSendFailure(it, session, remoteMessages, decisionNow()) }
                    ?.let { pending -> item(key = "pending-${pending.id}") {
                    RemotePendingSendNotice(pending, remotePendingLabel(pending))
                } }
                if (remoteRestoreBlocked) item(key = "command-store-retry") {
                    RemoteReadRetryNotice(t("本地命令记录无法读取，为避免重复发送，已暂停续聊"),
                        enabled = !remoteCommandBusy, retry = {
                            if (selectedSession?.id == session.id && remoteRestoreBlocked) {
                                user?.userId?.let { restoreDetailEditor(it, session.id) }
                                if (!remoteCommandStoreBlocked) {
                                    reconcileRemotePendingSend()
                                    refreshRemoteMessages()
                                }
                            }
                        })
                }
                if (pendingSend != null && pendingSend.needsReceipt && remoteCommandError != null &&
                    !remoteCommandBusy && networkAvailable && !remoteCommandStoreBlocked && inlineReadError == null &&
                    projectionWaitingMessage == null) item(key = "receipt-retry") {
                    RemoteReadRetryNotice(t("正在核对提交结果"), enabled = !remoteMessagesLoading,
                        retry = ::reconcileRemotePendingSend)
                }
                if (desktopWait && waitDeferred) item(key = "reopen-wait") {
                    Box(Modifier.padding(vertical = ConversationMessageSpacing.NoticeVertical)) {
                        PromptReopenRow(t("任务正在等待确认"), LobsterIconName.Shield) { waitDeferred = false }
                    }
                }
                inlineReadError?.let { message ->
                    item(key = "detail-read-retry") {
                        RemoteReadRetryNotice(message, enabled = !remoteMessagesLoading, retry = ::refreshRemoteMessages)
                    }
                }
                // Match iOS: tool history belongs to each response's process disclosure.
                // A tools pagination cursor must not add a separate conversation footer.
                item { Spacer(Modifier.height(trailingSpacer)) }
            }
            // Fade into the composer without reserving space or intercepting scroll gestures.
            val composerBackground = conversationPageSurface()
            Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(20.dp)
                .background(Brush.verticalGradient(
                    0f to composerBackground.copy(alpha = 0f),
                    0.7f to composerBackground.copy(alpha = 0.75f),
                    1f to composerBackground,
                )))
            // The Scaffold content ends at the composer top, so this overlay follows
            // keyboard, multiline draft and attachment height changes without measuring them.
            if (showsScrollToBottom) ConversationBottomButton(Modifier.align(Alignment.BottomCenter)) {
                        historyAnchor = null
                        settlingUserScroll = false
                        userDragging = false
                        updateFollowingBottom(true, "return_button")
                        scrollToBottomRequest++
            }
            if (canLoadHistory || remoteHistoryLoading) PullToRefreshDefaults.Indicator(
                state = historyPullState,
                isRefreshing = remoteHistoryLoading,
                modifier = Modifier.align(Alignment.TopCenter),
            )
            }
        }
        }
        if (showRemoteArtifactsSheet) RemoteArtifactsSheet(session)
        if (showRemoteDetailAttachmentMenu) {
            AttachmentMenuSheet(
                onDismiss = { showRemoteDetailAttachmentMenu = false },
                onCamera = {
                    showRemoteDetailAttachmentMenu = false
                    launchDetailCamera()
                },
                onAlbum = {
                    showRemoteDetailAttachmentMenu = false
                    requestedAlbumDestination = albumDestination
                    try {
                        photos.launch(PickVisualMediaRequest(if (draftAttachments.count { it.isImage } >= 10)
                            ActivityResultContracts.PickVisualMedia.VideoOnly else ActivityResultContracts.PickVisualMedia.ImageAndVideo))
                    } catch (_: Exception) {
                        requestedAlbumDestination = null
                        attachmentFailure(t("请稍后重试或从文件入口选择。"), t("无法打开相册"))
                    }
                },
                onFile = {
                    showRemoteDetailAttachmentMenu = false
                    fileDestination = documentDestination
                    file.launch(arrayOf("*/*"))
                },
            )
        }
        remoteConversationAlert?.takeIf { it.sessionId == session.id }?.let { notice ->
            RemoteConversationOperationAlert(notice, dismiss = { remoteConversationAlert = null })
        }
        LaunchedEffect(remoteConversationAlert) {
            if (remoteConversationAlert?.sessionId == session.id) {
                focusManager.clearFocus()
                keyboardController?.hide()
                showRemoteDetailAttachmentMenu = false
            }
        }
        if (showDetailModelPicker) {
            val currentSessionModel = RemoteInputModelSelection.effectiveSessionModel(session.inputModel, availableModels)
            fun selection(key: String): RemoteLocalModelChanges.Selection? {
                if (key == "__keep_session__") return session.inputModel?.let {
                    RemoteLocalModelChanges.Selection(it.ref,
                        it.source ?: currentSessionModel?.source?.name?.lowercase().orEmpty(), it.displayName)
                }
                return availableModels.firstOrNull { it.key == key }?.let {
                    RemoteLocalModelChanges.Selection(it.ref, it.source.name.lowercase(), it.displayName)
                }
            }
            val previous = selection(selectedDetailModelKey)
            ModelPickerSheet(
                models = remoteDetailMetadata?.models.orEmpty().filter { it.isVisibleInPicker },
                initialModelKey = selectedDetailModelKey,
                initialThinking = if (selectedDetailModelKey == "__keep_session__") {
                    session.inputModel?.thinkingLevel
                } else {
                    selectedDetailThinking
                },
                aliasKey = "__keep_session__",
                aliasTitle = null,
                resolvedAliasModel = currentSessionModel,
                aliasSelectsResolvedModel = true,
                onDismiss = { showDetailModelPicker = false },
                cachedModelForSwitch = { model ->
                    val next = selection(model.key)
                    if (previous == null || next == null) null else localModelChanges.cachedModelRequiringConfirmation(
                        previous, next, RemoteActivityPresentation.latestUserMessage(remoteMessages)?.id,
                        !remoteMessagesCursor.isNullOrBlank(),
                    )?.name
                },
                onCommit = commit@{ modelKey, thinking ->
                    if (modelKey != "__keep_session__" &&
                        remoteDetailMetadata?.models.orEmpty().none { it.key == modelKey && it.available }) return@commit
                    val next = selection(modelKey)
                    val ordinal = remoteMessages.map { it.displayOrdinal ?: it.ordinal }
                        .maxWithOrNull { a, b -> RemoteLocalModelChanges.compareOrdinal(a, b) }
                    if (previous != null && next != null && ordinal != null && !previous.matches(next)) {
                        val updated = localModelChanges.record(previous, next, ordinal,
                            RemoteActivityPresentation.latestUserMessage(remoteMessages)?.id)
                        modelChangeTipId = updated.notices.lastOrNull()?.takeIf { notice ->
                            localModelChanges.notices.none { it.id == notice.id }
                        }?.id
                        localModelChanges = updated
                        updateFollowingBottom(true, "model_changed")
                        scrollToBottomRequest++
                    }
                    detailModelDraftSubmission.selectionChanged()
                    selectedDetailModelKey = modelKey
                    selectedDetailThinking = thinking
                    showDetailModelPicker = false
                },
            )
        }
        previewRemoteAttachment?.let { bitmap ->
            LobsterFullScreenDialog(
                onDismissRequest = { previewRemoteAttachment = null },
                revealBehind = true,
            ) {
                SwipeBackLayer(onBack = { previewRemoteAttachment = null }) { requestBack ->
                    Column(Modifier.fillMaxSize().background(Color.Black).windowInsetsPadding(WindowInsets.safeDrawing)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            LobsterSheetCloseButton(description = t("关闭"), onClick = requestBack)
                        }
                        RemoteZoomableImage(bitmap,
                            if (L10n.languageTag == AppLanguage.ENGLISH.languageTag) "Image preview" else "图片预览",
                            Modifier.fillMaxWidth().weight(1f))
                    }
                }
            }
        }
    }

    @Composable
    private fun conversationPageSurface() = if (isLobsterInDarkTheme()) LobsterColors.DarkSurface else Color.White

    @Composable
    private fun DesktopQuoteText(text: String) {
        val secondary = if (isLobsterInDarkTheme()) LobsterColors.DarkSecondaryText else LobsterColors.SecondaryText
        Row(Modifier.height(IntrinsicSize.Min).clearAndSetSemantics { contentDescription = text },
            horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            Spacer(Modifier.width(2.dp).fillMaxHeight().background(secondary.copy(alpha = 0.5f), CircleShape))
            androidx.compose.material3.Text(text.substringAfter('\n'), style = LobsterTypography.SecondaryBody, color = secondary)
        }
    }

    @Composable
    private fun ConversationUserBubble(
        rawText: String, messageId: String,
        modifier: Modifier = Modifier, textBlocks: List<RemoteContentBlock> = emptyList(), content: @Composable () -> Unit,
    ) {
        var menu by remember(messageId) { mutableStateOf(false) }
        val taggedText = if (LocalCloudMessageSnapshot.current) untagSchedulePrompt(rawText) else null
        val text = taggedText ?: rawText
        val bubble = if (isLobsterInDarkTheme()) Color(0xFF222635) else Color(0xFFF2F3F8)
        val copy = { copyConversationMessage(messageId, text, userMessage = true) }
        val actions = if (text.isEmpty()) Modifier else Modifier
            .pointerInput(messageId) { detectTapGestures(onLongPress = { menu = true }) }
            .semantics(mergeDescendants = true) {
                onLongClick { menu = true; true }
                customActions = listOf(CustomAccessibilityAction(t("复制消息")) { copy(); true })
            }
        Box(modifier.fillMaxWidth().padding(start = 44.dp), contentAlignment = Alignment.CenterEnd) {
            Box {
                Column(actions.background(bubble, RoundedCornerShape(20.dp)).padding(horizontal = 15.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (taggedText != null) ScheduleBubbleLabel()
                    if (textBlocks.any { it.isDesktopQuote }) {
                        textBlocks.forEach { block ->
                            block.text?.takeIf(String::isNotBlank)?.let { body ->
                                if (block.isDesktopQuote) DesktopQuoteText(body)
                                else androidx.compose.material3.Text(body, style = LobsterTypography.Body, color = conversationTextColor())
                            }
                        }
                    } else if (text.isNotEmpty()) androidx.compose.material3.Text(text, style = LobsterTypography.Body,
                        color = conversationTextColor())
                    content()
                }
                if (text.isNotEmpty()) LobsterActionMenu(menu, { menu = false }) {
                    LobsterActionMenuItem(t("复制"), LobsterIconName.Copy) {
                        menu = false
                        copy()
                    }
                }
            }
        }
    }

    @Composable
    private fun RemoteConversationMessage(
        message: RemoteMessageItem, sessionId: String, showFooter: Boolean = true,
        modifier: Modifier = Modifier,
        responseHasTerminalContent: Boolean = RemoteConversationTimeline.hasTerminalResponseContent(message),
        responseBlocks: List<RemoteResponseBlock> = message.blocks.map { RemoteResponseBlock(message.id, it) },
        suppressedBlocks: Set<RemoteResponseBlock> = emptySet(),
        responseIsActive: Boolean,
        streamMarkdown: Boolean = responseIsActive,
        artifacts: List<RemoteContentBlock> = emptyList(),
        activityAvailable: Boolean = true, desktopActions: Boolean = true,
        generatedFiles: (@Composable () -> Unit)? = null,
        userAttachments: (@Composable () -> Unit)? = null,
        onCloudShare: (() -> Unit)? = null,
        cloudCredits: TurnCreditsDisplay? = null,
        remoteUsage: RemoteTurnUsage? = null,
    ) {
        if (message.role == "user" && !message.isReference) {
            val attachments = message.blocks.filter { it.type == "attachment" || it.type == "artifact" }
            val textBlocks = message.blocks.filter { it.type == "text" || it.type == "markdown" }
            val separator = if (textBlocks.any { it.isDesktopQuote }) "\n\n" else "\n"
            val visibleText = textBlocks.mapNotNull { it.text?.takeIf(String::isNotBlank) }.joinToString(separator)
                .ifBlank { if (attachments.isEmpty()) message.body else "" }.trim()
            ConversationUserBubble(visibleText, message.id, modifier, textBlocks = if (desktopActions) textBlocks else emptyList()) {
                userAttachments?.invoke()
                UserAttachmentRows(attachments, RemoteContentBlock::canPreviewInputImage) { attachment, inGrid ->
                    RemoteUserAttachment(attachment, sessionId, message.id, inGrid)
                }
                if (activityAvailable && responseIsActive && message.status == "streaming") RemoteGeneratingLabel()
            }
            return
        }
        Column(modifier.fillMaxWidth().padding(vertical = ConversationMessageSpacing.AssistantContentVertical),
            verticalArrangement = Arrangement.spacedBy(MessageFooterLayout.ContentSpacing)) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (message.isReference) {
                    Text(message.body, color = conversationTextColor(), style = LobsterTypography.Body)
                    TextButton(onClick = { loadRemoteMessageReference(sessionId, message) }) { Text("加载完整内容", style = LobsterTypography.ButtonLabel) }
                } else if (message.contentState == "desktop_only") {
                    Text(message.preview.ifBlank { message.body }, color = conversationTextColor(), style = LobsterTypography.ButtonLabel)
                    RemoteIconText(LobsterIconName.Computer, "完整内容请在电脑查看",
                        MaterialTheme.colorScheme.onSurfaceVariant)
                } else if (message.blocks.isEmpty()) {
                    if (!activityAvailable || !responseIsActive || message.status != "streaming") {
                        Text(message.preview.ifBlank { "暂无可显示内容" }, color = conversationTextColor(), style = LobsterTypography.Body)
                        message.contentUnavailableReason?.let { reason ->
                            RemoteIconText(LobsterIconName.Computer,
                                if (reason == "CONTENT_LIMIT_EXCEEDED") "回复内容超过同步限制，请在电脑查看"
                                else "完整回复暂不可用，请在电脑查看",
                                MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                } else {
                    message.blocks.filterNot(RemoteConversationTimeline::isLegacyUpgradePlaceholder)
                        .filterNot { RemoteResponseBlock(message.id, it) in suppressedBlocks }
                        .filterNot { it.type == "artifact" }
                        .forEach { block ->
                            val pairedInputExists = block.type == "tool_output" && block.toolCallId != null &&
                                responseBlocks.any { it.block.type == "tool_input" && it.block.toolCallId == block.toolCallId }
                            if (!pairedInputExists) {
                                val pairedOutput = if (block.type == "tool_input") responseBlocks.firstOrNull {
                                    it.block.type == "tool_output" && it.block.toolCallId == block.toolCallId
                                } else null
                                RemoteReplyBlock(
                                    message, block, sessionId, pairedOutput,
                                    streamMarkdown = responseIsActive && streamMarkdown,
                                    isThinkingActive = activityAvailable && responseIsActive && !responseHasTerminalContent &&
                                        !RemoteConversationTimeline.hasTerminalResponseContent(message),
                                    toolState = block.toolCallId?.let { id -> remoteTools.firstOrNull { it.id == id } },
                                    allowsToolActivity = activityAvailable && responseIsActive,
                                    responseBlocks = responseBlocks,
                                )
                            }
                        }
                }
                generatedFiles?.invoke()
                if (artifacts.isNotEmpty()) RemoteArtifactBlockCards(sessionId, artifacts, message.body, responseBlocks.map { it.messageId }.toSet() + message.id)
                if (activityAvailable && responseIsActive && message.status == "streaming") RemoteGeneratingLabel()
            }
            if (showFooter && !responseIsActive && message.role == "assistant" && !message.isReference) {
                val copyText = RemoteConversationTimeline.copyText(message)
                if (copyText.isNotEmpty()) {
                    ConversationMessageFooter(message, copyText, desktopActions = desktopActions,
                        onCloudShare = onCloudShare, cloudCredits = cloudCredits, usage = remoteUsage ?: remoteTurnCredits[message.id])
                }
            }
        }
    }

    @Composable
    private fun ConversationMessageFooter(
        message: RemoteMessageItem, copyText: String, usage: RemoteTurnUsage?,
        timestamp: String = message.createdAt, model: String? = message.modelDisplayName,
        desktopActions: Boolean = true, onCloudShare: (() -> Unit)? = null, cloudCredits: TurnCreditsDisplay? = null,
        modifier: Modifier = Modifier,
    ) {
        Row(modifier.fillMaxWidth().padding(top = MessageFooterLayout.TopPadding), verticalAlignment = Alignment.CenterVertically) {
            if (RemoteSessionReadState.instant(timestamp) != null) {
                Text(RemoteConversationTimeline.messageTime(timestamp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Caption, maxLines = 1)
                Spacer(Modifier.width(9.dp))
            }
            val creditsEnabled = desktopActions && remoteClient?.controlCapabilities?.let {
                it.projectionVersion == 6 && "task_credits_v1" in it.capabilities
            } == true && remoteSnapshot?.items.orEmpty().any { it.id == selectedSession?.deviceId && it.hasReadAccess && "task_credits_v1" in it.capabilities }
            val copied = copiedRemoteMessageId == message.id
            IconButton(onClick = { copyConversationMessage(message.id, copyText) }, enabled = copyText.isNotEmpty(),
                modifier = Modifier.size(width = MessageFooterLayout.ButtonWidth, height = MessageFooterLayout.ButtonHeight)) {
                LobsterIcon(if (copied) LobsterIconName.Check else LobsterIconName.Copy, MessageFooterLayout.IconSize,
                    contentDescription = if (copied) "已复制" else "复制回复",
                    tint = if (copied) MaterialTheme.colorScheme.primary
                        else MaterialTheme.colorScheme.onSurfaceVariant)
            }
            val shareRows = if (desktopActions) conversationShareRows else emptyList()
            if (onCloudShare != null || (desktopActions && shareRows.any { it.eligible && it.messages.any { owner -> owner.id == message.id } })) {
                IconButton(onClick = onCloudShare ?: {
                    selectedSession?.let { session ->
                        recordNavigation("conversation_share", "conversation")
                        conversationShareRequest = ConversationShareRequest(session, shareRows,
                            ConversationShareSelection.defaults(shareRows, message.id))
                    }
                    Unit
                }, modifier = Modifier.size(width = MessageFooterLayout.ButtonWidth, height = MessageFooterLayout.ButtonHeight)) {
                    LobsterIcon(LobsterIconName.ShareForward, MessageFooterLayout.IconSize,
                        contentDescription = t("分享"), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            ConversationFooterDetails(message.id, model,
                usage = usage.takeIf { creditsEnabled },
                credits = cloudCredits)
        }
    }

    @Composable
    private fun ConversationGeneratedFiles(cards: @Composable () -> Unit) {
        Column(Modifier.padding(top = 4.dp)) { cards() }
    }

    @Composable
    private fun <T> ConversationLinks(items: List<T>, name: (T) -> String, open: (T) -> Unit, content: @Composable () -> Unit) {
        val names = items.map(name)
        CompositionLocalProvider(LocalConversationFileNames provides names, LocalConversationLinkHandler provides { raw ->
            when (val link = conversationLink(raw, names)) {
                is ConversationLink.File -> { open(items[link.index]); true }
                ConversationLink.CopyAddress -> {
                    getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(android.content.ClipData.newPlainText("URL", raw))
                    toast(t("本地服务仅可在电脑端访问，已复制地址"))
                    true
                }
                ConversationLink.Desktop -> { toast(t("该文件仅可在电脑端查看")); true }
                ConversationLink.Blocked -> true
                ConversationLink.External -> false
            }
        }, content = content)
    }

    @Composable
    internal fun RemoteArtifactBlockCards(sessionId: String, artifacts: List<RemoteContentBlock>, reply: String, messageIds: Set<String>) {
        val session = selectedSession?.takeIf { it.id == sessionId }
        val client = remoteClient
        if (artifacts.isEmpty()) {
            val capabilities = client?.controlCapabilities ?: return
            val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session?.deviceId } ?: return
            if (!RemoteArtifactPolicy.enabled(capabilities, desktop)) return
        }
        val files = RemoteArtifactPolicy.resolveForReply(artifacts, sessionId, remoteArtifacts, messageIds)
        if (files.isEmpty()) return
        ConversationGeneratedFiles {
            DeliverableRows(files, reply, { it.name.orEmpty() },
                { session != null && supportsRemoteArtifact(session, it) && inlineDeliverable(it.name, it.mimeType, it.sizeBytes?.toLongOrNull()) },
                { block -> InlineArtifactImage(listOf(client, user?.userId, sessionId, remoteReadBaselineGeneration, block), block.name.orEmpty(),
                    remoteReadable = session != null && canReadRemoteArtifactBlock(session, block, allowWhileBusy = true),
                    load = { withContext(Dispatchers.IO) { downloadConversationBlock(requireNotNull(client), sessionId, block, purpose = ArtifactPurpose.CONTENT).second.file } },
                    open = { if (session != null && canReadRemoteArtifactBlock(session, block)) gallerySelection = block },
                    share = { session?.let { openRemoteArtifactBlock(it, block, share = true) } }) }) { block ->
                RemoteArtifactBlockCard(sessionId, block)
            }
        }
    }

    private fun resolveArtifactBlock(sessionId: String, block: RemoteContentBlock, messageIds: Set<String>) =
        RemoteArtifactPolicy.resolve(block, RemoteArtifactPolicy.matchingManifest(block, sessionId, remoteArtifacts), messageIds)

    private fun artifactDisplayState(sessionId: String, block: RemoteContentBlock): RemoteArtifactPresentation.DisplayState {
        val manifest = RemoteArtifactPolicy.matchingManifest(block, sessionId, remoteArtifacts)
        return RemoteArtifactPresentation.displayState(block.availability, block.reason, manifest?.syncState)
    }

    @Composable
    private fun RemoteArtifactBlockCard(sessionId: String, block: RemoteContentBlock) {
        val selected = selectedSession?.takeIf { it.id == sessionId }
        val readable = selected?.let { canReadRemoteArtifactBlock(it, block) } == true
        val manifest = RemoteArtifactPolicy.matchingManifest(block, sessionId, remoteArtifacts)
        val display = RemoteArtifactPresentation.displayState(block.availability, block.reason, manifest?.syncState)
        val state = when {
            remoteArtifactBusyId != null && remoteArtifactBusyId == block.artifactId -> t("正在下载…")
            block.availability == "ready" && manifest != null -> RemoteArtifactPolicy.versionForBlock(block, manifest)
                ?.let { RemoteArtifactPresentation.previewStatus(it, manifest.name) }?.let { t(it) }
            display == RemoteArtifactPresentation.DisplayState.Unavailable && RemoteArtifactPresentation.temporaryFailure(block.reason) -> t("同步暂不可用")
            else -> display.subtitle?.let { t(it) }
        }
        ConversationFileCard(block.name ?: t("文件"), block.sizeBytes?.toLongOrNull(), state, mimeType = block.mimeType, remoteState = display,
            busy = remoteArtifactBusyId != null && remoteArtifactBusyId == block.artifactId,
            percent = if (remoteArtifactBusyId == block.artifactId) artifactDownloadPercent.collectAsState().value else null,
            onShare = if (readable) ({ openRemoteArtifactBlock(selected, block, share = true) }) else null) {
            if (readable) openRemoteArtifactBlock(requireNotNull(selected), block)
            else toast(t(display.feedback))
        }
    }

    @Composable
    private fun RemoteActivityWindow(
        section: RemoteResponseSection, all: List<RemoteResponseBlock>, owners: List<RemoteMessageItem>,
        sessionId: String, inProgress: Boolean, live: Boolean,
    ) {
        val rows = section.blocks
        val earlierKey = "${section.key}:earlier"
        val earlierExpanded = earlierKey in expandedReplyBlocks
        val window = RemoteActivityLayout.window(rows.map { it.block }, remoteTools)
        val pinned = rows.indices.filter { "${rows[it].messageId}:${rows[it].block.blockId ?: rows[it].block.type}" in expandedReplyBlocks }.toSet()
        val earlier = window.earlier - pinned
        val drawRow: @Composable (RemoteResponseBlock) -> Unit = { row ->
            androidx.compose.runtime.key("${row.messageId}:${row.block.blockId ?: row.block.toolCallId ?: row.block.type}") {
                CompositionLocalProvider(LocalCompactActivityRows provides true) {
                    RemoteReplyBlock(owners.first { it.id == row.messageId }, row.block, sessionId,
                        pairedToolOutput = if (row.block.type == "tool_input" && row.block.toolCallId != null) all.firstOrNull { it.block.type == "tool_output" && it.block.toolCallId == row.block.toolCallId } else null,
                        isThinkingActive = live && row == rows.lastOrNull() && row.block.type == "thinking",
                        toolState = remoteTools.firstOrNull { it.id == row.block.toolCallId },
                        isNestedThinking = true, allowsToolActivity = live, responseBlocks = all)
                }
            }
        }
        Column(Modifier.fillMaxWidth()) {
            if (inProgress) {
                if (earlier.isNotEmpty()) {
                    val count = earlier.count { rows[it].block.type != "thinking" && !RemoteActivityLayout.transient(rows[it].block) }
                    val label = if (earlierExpanded) "收起更早步骤" else if (count > 0) "显示更早的 $count 步" else "显示更早的思考"
                    RemoteProcessHeader(t(label), earlierExpanded, false, onToggle = {
                        if (earlierExpanded) expandedReplyBlocks.remove(earlierKey) else expandedReplyBlocks.add(earlierKey)
                    })
                    // Leave room for the adjacent compact row's expanded touch target.
                    Spacer(Modifier.height(8.dp))
                }
                rows.forEachIndexed { index, row -> if (earlierExpanded && index in earlier || index in window.recent || index in pinned) drawRow(row) }
            } else if (!RemoteActivityLayout.shouldFoldGroup(rows.map { it.block })) rows.forEach { drawRow(it) }
            else {
                val ordinary = rows.filterNot { RemoteActivityLayout.requiresAction(it.block, remoteTools) }
                if (!RemoteActivityLayout.shouldFoldGroup(ordinary.map { it.block })) ordinary.forEach { drawRow(it) }
                else RemoteActivityGroup(section.key + ":group",
                    RemoteActivityLayout.header(ordinary.map { it.block }, remoteTools), false,
                    icon = RemoteActivityLayout.groupKind(ordinary.map { it.block }, remoteTools).icon) {
                    ordinary.forEach { drawRow(it) }
                }
                rows.filter { RemoteActivityLayout.requiresAction(it.block, remoteTools) }.forEach { drawRow(it) }
            }
        }
    }

    @Composable
    private fun RemoteCompletedProcess(
        title: String, expanded: Boolean,
        onExpansionChanged: (Boolean) -> Unit,
        content: @Composable () -> Unit,
    ) {
        Column(Modifier.fillMaxWidth()) {
            RemoteProcessHeader(
                title = title,
                expanded = expanded,
                isLive = false,
                onToggle = { onExpansionChanged(!expanded) },
            )
            if (expanded) Column { content() }
        }
    }

    @Composable
    private fun RemoteActivityGroup(
        key: String,
        header: String,
        isLive: Boolean,
        icon: LobsterIconName? = null,
        content: @Composable () -> Unit,
    ) {
        val expanded = key in expandedReplyBlocks
        ActivityGroupContent(header, isLive, icon, expanded, {
            if (expanded) expandedReplyBlocks.remove(key) else expandedReplyBlocks.add(key)
        }, content = content)
    }

    @Composable
    private fun CloudActivitySteps(ws: CloudWorkspace, entry: CloudTimelineRow, live: Boolean) {
        val steps = entry.steps
        val blocks = steps.map { step ->
            if (step.section == "thinking") RemoteContentBlock("thinking", step.item.field("text"), null)
            else RemoteContentBlock("tool_input", step.item.field("inputSummary"), null, step.key,
                step.item.field("toolCallId"), step.item.field("name"))
        }
        val states = steps.filter { it.section == "tools" }.map { step ->
            val tool = step.item
            RemoteToolState(tool.getString("toolCallId"), tool.field("runId"), tool.field("revision") ?: "1",
                tool.field("name").orEmpty(), tool.field("status").orEmpty(), tool.field("summary").orEmpty(), null)
        }
        val window = RemoteActivityLayout.window(blocks, states)
        var expanded by rememberSaveable(ws.taskId, entry.key) { mutableStateOf(false) }
        val draw: @Composable (Int) -> Unit = { index ->
            val step = steps[index]
            androidx.compose.runtime.key(step.key) {
                CompositionLocalProvider(LocalCompactActivityRows provides true) {
                    if (step.section == "tools") CloudToolRow(ws, step.item)
                    else {
                        val thought = step.item.field("text").orEmpty()
                        if (step.item.field("displayKind") == "activity") {
                            RemoteProcessNoticeLabel(LobsterIconName.ActivityThinking, thought)
                        } else {
                            var open by rememberSaveable(ws.taskId, step.key) { mutableStateOf(false) }
                            ThinkingRow(thought, "深度思考", live && index == steps.lastIndex, true, open, onToggle = { open = !open }) { body ->
                                if (body.isNotEmpty()) SelectionContainer {
                                    Text(body, style = LobsterTypography.SecondaryBody, color = processTextColor())
                                }
                            }
                        }
                    }
                }
            }
        }
        Column {
            if (live) {
                if (window.earlier.isNotEmpty()) {
                    RemoteProcessHeader(t(if (expanded) "收起更早步骤" else "显示更早的 ${window.count} 步"), expanded, false) { expanded = !expanded }
                    Spacer(Modifier.height(8.dp))
                }
                if (expanded && window.earlier.isNotEmpty()) {
                    val maxHeight = minOf(400.dp, LocalConfiguration.current.screenHeightDp.dp / 2)
                    Column(Modifier.heightIn(max = maxHeight).verticalScroll(rememberScrollState())) {
                        for (index in steps.indices) if (index in window.earlier) draw(index)
                    }
                }
                for (index in steps.indices) if (index in window.recent) draw(index)
            } else if (RemoteActivityLayout.shouldFoldGroup(blocks)) {
                ActivityGroupContent(RemoteActivityLayout.header(blocks, states), false,
                    RemoteActivityLayout.groupKind(blocks, states).icon, expanded, { expanded = !expanded }) {
                    steps.indices.forEach { draw(it) }
                }
            } else steps.indices.forEach { draw(it) }
        }
    }

    @Composable
    private fun CloudToolRow(ws: CloudWorkspace, tool: JSONObject) {
        val runId = tool.field("runId")
        val ownerRun = ws.run?.takeIf { it.field("id") == runId } ?: ws.runs[runId]
        val title = tool.cloudToolTitle(ownerRun, ::t)
        val icon = RemoteActivityLayout.kind(tool.field("name")).icon ?: LobsterIconName.ActivityTool
        val isFailed = (tool.field("outcome") ?: tool.field("status")) in setOf("failed", "cancelled")
        val inputRef = tool.cloudToolContentRef("input")
        val outputRef = tool.cloudToolContentRef("output")
        val hasContentRef = inputRef != null || outputRef != null
        val details = tool.cloudToolDetails().ifBlank { tool.cloudToolStatus(ownerRun)?.let(::t).orEmpty() }
        if (details.isEmpty() && !hasContentRef) {
            RemoteProcessNoticeLabel(icon, title, failed = isFailed)
        } else {
            var expanded by rememberSaveable(ws.taskId, tool.field("toolCallId")) { mutableStateOf(false) }
            val live = tool.isExecutingCloudTool() && runId == ws.run?.field("id") && ws.run?.field("status") == "running"
            Column(Modifier.fillMaxWidth()) {
                RemoteProcessHeader(title, expanded, live, icon, failed = isFailed, onToggle = { expanded = !expanded })
                if (expanded) Column(Modifier.padding(bottom = 8.dp).remoteProcessContentStyle()
                    .heightIn(max = minOf(240.dp, LocalConfiguration.current.screenHeightDp.dp / 2))
                    .verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (hasContentRef) {
                        CloudToolContentPart(ws, tool, "input", tool.cloudToolInputText(), inputRef)
                        CloudToolContentPart(ws, tool, "output", tool.cloudToolOutputText(), outputRef)
                    } else {
                        SelectionContainer { Text(details, style = LobsterTypography.SecondaryBody, color = processTextColor()) }
                    }
                }
            }
        }
    }

    @Composable
    private fun CloudToolContentPart(
        ws: CloudWorkspace,
        tool: JSONObject,
        part: String,
        preview: String?,
        ref: JSONObject?,
    ) {
        val taskId = ws.taskId
        val rev = tool.field("revision")
        val callId = tool.field("toolCallId")
        val label = t(if (part == "input") "工具参数" else "执行结果")
        if (ref == null) {
            if (!preview.isNullOrBlank()) {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(label, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    SelectionContainer { Text(preview, style = LobsterTypography.SecondaryBody, color = processTextColor()) }
                }
            }
            return
        }
        var loaded by remember(taskId, callId, rev, part) { mutableStateOf<String?>(null) }
        var loading by remember(taskId, callId, rev, part) { mutableStateOf(false) }
        var failed by remember(taskId, callId, rev, part) { mutableStateOf(false) }
        var attempt by remember(taskId, callId, rev, part) { mutableStateOf(0) }
        LaunchedEffect(taskId, callId, rev, part, attempt) {
            if (taskId == null || loaded != null) return@LaunchedEffect
            loading = true
            failed = false
            try {
                loaded = ws.toolText(taskId, tool, part)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                failed = true
            } finally {
                loading = false
            }
        }
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(label, style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val body = loaded ?: preview
            if (!body.isNullOrBlank()) {
                SelectionContainer { Text(body, style = LobsterTypography.SecondaryBody, color = processTextColor()) }
            }
            if (loading && loaded == null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    LobsterActivityIndicator()
                    Text(t("正在加载完整内容"), style = LobsterTypography.Caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else if (failed && loaded == null) {
                TextButton(onClick = { cloudHistoryAction("retry", "cloud_tool"); attempt++ }, contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp)) {
                    Text(t("加载完整内容失败，点击重试"), style = LobsterTypography.Caption)
                }
            }
        }
    }

    @Composable
    private fun ActivityGroupContent(
        header: String, isLive: Boolean, icon: LobsterIconName?, expanded: Boolean,
        onToggle: () -> Unit, content: @Composable () -> Unit,
    ) {
        Column(Modifier.fillMaxWidth()) {
            RemoteProcessHeader(title = header, icon = icon, expanded = expanded, isLive = isLive, onToggle = onToggle)
            if (expanded) {
                val borderColor = MaterialTheme.colorScheme.outlineVariant
                Column(Modifier.fillMaxWidth().drawBehind {
                    drawLine(borderColor, Offset.Zero, Offset(0f, size.height), strokeWidth = 1.dp.toPx())
                }.padding(start = 12.dp)) { content() }
            }
        }
    }

    @Composable
    private fun ThinkingRow(
        text: String, title: String, active: Boolean, nested: Boolean, expanded: Boolean,
        onToggle: () -> Unit, content: @Composable (String) -> Unit,
    ) {
        val body = remember(text) { RemoteActivityPresentation.thinkingBody(text) }
        val summary = if (!expanded && !active) remember(body) { RemoteActivityPresentation.thinkingSummary(body) } else null
        Column(Modifier.fillMaxWidth()) {
            RemoteProcessHeader(title, expanded, active, icon = LobsterIconName.ActivityThinking,
                summary = summary, onToggle = onToggle)
            if (!expanded && active && nested && body.isNotBlank()) {
                Box(Modifier.fillMaxWidth().padding(start = 14.dp * LocalDensity.current.fontScale + 6.dp, bottom = 8.dp)) {
                    LiveThinkingPreview(body, Modifier.fillMaxWidth())
                }
            }
            if (expanded) Column(Modifier.padding(bottom = 8.dp).remoteProcessContentStyle(),
                verticalArrangement = Arrangement.spacedBy(8.dp)) { content(body) }
        }
    }

    @Composable
    private fun activityRowHeight() =
        if (LocalCompactActivityRows.current && LocalDensity.current.fontScale < 1.5f) 32.dp else 44.dp

    @Composable
    private fun RemoteProcessHeader(
        title: String, expanded: Boolean, isLive: Boolean, icon: LobsterIconName? = null,
        failed: Boolean = false, status: String? = null,
        diffStats: RemoteActivityPresentation.DiffStats? = null, summary: String? = null, onToggle: () -> Unit,
    ) {
        val tint = if (failed) LobsterColors.Notification else processTextColor()
        val scale = LocalDensity.current.fontScale
        Row(Modifier.fillMaxWidth().heightIn(min = activityRowHeight())
            .semantics { stateDescription = listOfNotNull(status?.let { t(it) }, t(if (expanded) "已展开" else "已收起")).joinToString(", ") }
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, role = Role.Button, onClick = onToggle), verticalAlignment = Alignment.CenterVertically) {
            if (isLive || icon != null) {
                Box(Modifier.size(14.dp * scale), contentAlignment = Alignment.Center) {
                    if (icon != null) LobsterIcon(icon, 14.dp * scale, tint = tint)
                    else LobsterActivityIndicator()
                }
                Spacer(Modifier.width(7.dp))
            }
            Text(t(title),
                modifier = (if (summary == null) Modifier.weight(1f, fill = false) else Modifier).liveStepHighlight(isLive),
                color = processTextColor(),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                style = LobsterTypography.SecondaryBody)
            if (summary != null) {
                Spacer(Modifier.width(6.dp))
                Box(Modifier.size(2.5.dp).background(processTextColor().copy(alpha = .5f), CircleShape))
                Spacer(Modifier.width(6.dp))
                androidx.compose.material3.Text(summary, modifier = Modifier.weight(1f, fill = false), maxLines = 1,
                    overflow = TextOverflow.Ellipsis, color = processTextColor().copy(alpha = .75f),
                    style = LobsterTypography.SecondaryBody)
            }
            diffStats?.let { stats ->
                Spacer(Modifier.width(7.dp))
                val counts = androidx.compose.ui.text.buildAnnotatedString {
                    pushStyle(androidx.compose.ui.text.SpanStyle(color = LobsterColors.Supporting))
                    append("+${stats.added}")
                    pop()
                    pushStyle(androidx.compose.ui.text.SpanStyle(color = LobsterColors.Notification))
                    append(" -${stats.removed}")
                    pop()
                }
                Text(counts, maxLines = 1, softWrap = false, style = LobsterTypography.SecondaryBody)
            }
            Spacer(Modifier.width(7.dp))
            LobsterIcon(LobsterIconName.ChevronRight, 14.dp * scale,
                Modifier.graphicsLayer(rotationZ = if (expanded) 90f else 0f), tint = processTextColor())
        }
    }

    private fun observeRemoteActivityTiming() {
        val session = selectedSession ?: return
        val namespace = remoteClient?.activityTimingNamespace ?: return
        remoteActivityTiming.observe(namespace, session, remoteMessages, remoteTools)
    }

    private fun remoteActivityInterval(response: List<RemoteMessageItem>): RemoteActivityTimingStore.Interval? {
        val session = selectedSession ?: return null
        val namespace = remoteClient?.activityTimingNamespace ?: return null
        return remoteActivityTiming.interval(namespace, session, response, remoteMessages, remoteTools)
    }

    @Composable
    private fun RemoteReplyBlock(
        message: RemoteMessageItem,
        block: RemoteContentBlock,
        sessionId: String,
        pairedToolOutput: RemoteResponseBlock? = null,
        isThinkingActive: Boolean = false,
        toolState: RemoteToolState? = null,
        isNestedThinking: Boolean = false,
        allowsToolActivity: Boolean = false,
        responseBlocks: List<RemoteResponseBlock> = message.blocks.map { RemoteResponseBlock(message.id, it) },
        streamMarkdown: Boolean = false,
    ) {
        val key = "${message.id}:${block.blockId ?: block.type}"
        val contentKey = remoteReplyContentKey(sessionId, block)
        val responseArtifacts = responseBlocks.map { it.block }.filter { it.type == "artifact" }
        val messageIds = responseBlocks.map { it.messageId }.toSet() + message.id
        val resolvedText = RemoteGeneratedImagePresentation.text(
            block.text ?: contentKey?.let(remoteReplyContent::get).orEmpty(),
            block.type, responseArtifacts,
        )
        LaunchedEffect(contentKey) {
            if (contentKey != null && remoteReplyContent[contentKey] == null) {
                loadRemoteReplyContent(sessionId, message.id, block, contentKey)
            }
        }
        LaunchedEffect(isThinkingActive, isNestedThinking) {
            if (block.type == "thinking") {
                if (!isNestedThinking && isThinkingActive && key !in expandedReplyBlocks) expandedReplyBlocks.add(key)
                else if (!isNestedThinking && !isThinkingActive) expandedReplyBlocks.remove(key)
            }
        }
        when (block.type) {
            "markdown" -> {
                if (resolvedText.isNotEmpty()) {
                    if (LocalConversationLinkHandler.current != null) RemoteMarkdownText(resolvedText, isStreaming = streamMarkdown)
                    else {
                        val links = RemoteArtifactPolicy.markdownLinks(
                            responseArtifacts, sessionId, remoteArtifacts, messageIds,
                            remoteMessages.asSequence().filterNot { it.isReference }.map { it.id }.toSet(),
                        )
                        val selected = selectedSession?.takeIf { it.id == sessionId }
                        fun readable(file: RemoteContentBlock): Boolean = selected != null &&
                            canReadRemoteArtifactBlock(selected, file, allowWhileBusy = true)
                        val readableNames = links.filter(::readable).mapNotNull { it.name }.toSet()
                        CompositionLocalProvider(LocalRemoteReadableFileNames provides readableNames) {
                            ConversationLinks(links, { it.name.orEmpty() }, { file ->
                                if (selected != null && readable(file) && remoteArtifactBusyId == null)
                                    openRemoteArtifactBlock(selected, file, entry = "markdown_link")
                                else toast(t(artifactDisplayState(sessionId, file).feedback))
                            }) {
                                RemoteMarkdownText(resolvedText, isStreaming = streamMarkdown,
                                    displayedFileNames = responseArtifacts.mapNotNull { it.name })
                            }
                        }
                    }
                }
                RemoteReplyContentStatus(contentKey) {
                    contentKey?.let { loadRemoteReplyContent(sessionId, message.id, block, it) }
                }
            }
            "text" -> {
                if (resolvedText.isNotEmpty()) Text(resolvedText, fontSize = 17.sp,
                    color = conversationTextColor(), style = LobsterContentTypography.bodyLarge)
                RemoteReplyContentStatus(contentKey) {
                    contentKey?.let { loadRemoteReplyContent(sessionId, message.id, block, it) }
                }
            }
            "thinking" -> {
                val expanded = key in expandedReplyBlocks
                val title = if (!isNestedThinking && isThinkingActive) "思考中" else "深度思考"
                Column(Modifier.fillMaxWidth().then(if (isNestedThinking) Modifier else
                    Modifier.background(MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp)).padding(horizontal = 12.dp))) {
                    ThinkingRow(resolvedText, title, isThinkingActive, isNestedThinking, expanded, onToggle = {
                        if (expanded) expandedReplyBlocks.remove(key) else expandedReplyBlocks.add(key)
                    }) { body ->
                        if (body.isNotBlank()) {
                            if (isNestedThinking) SelectionContainer {
                                Text(body, style = LobsterTypography.SecondaryBody, color = processTextColor())
                            } else RemoteMarkdownText(body, tone = RemoteMarkdownTone.Process, isStreaming = isThinkingActive)
                        }
                        RemoteReplyContentStatus(contentKey) {
                            contentKey?.let { loadRemoteReplyContent(sessionId, message.id, block, it) }
                        }
                    }
                }
            }
            "tool_input", "tool_output" -> RemoteToolCallBlock(
                message, block, pairedToolOutput, toolState, sessionId, key, resolvedText,
                isNestedThinking, allowsToolActivity,
            )
            "notice" -> {
                val notice = RemoteActivityLayout.notice(resolvedText, block)
                if (notice.isNotBlank()) RemoteProcessNoticeLabel(
                    if (block.displayKind == "context_compaction") LobsterIconName.Archive else LobsterIconName.InfoCircle,
                    L10n.source(notice))
            }
            "error" -> {
                val isHistoricalTurn = RemoteActivityPresentation.isSuperseded(
                    message, RemoteActivityPresentation.latestUserMessage(remoteMessages),
                ) || remoteOptimisticContinuation?.takeIf { it.sessionId == sessionId }?.isPreviousResponse(message) == true
                RemoteReplyErrorCard(resolvedText, isHistoricalTurn = isHistoricalTurn, onPurchase = {
                    purchaseReturnScreen = Screen.SESSION_DETAIL
                    requireLogin(Screen.PROFILE_PURCHASE)
                })
            }
            "attachment" -> RemoteUserAttachment(block, sessionId, message.id)
            "artifact" -> RemoteArtifactBlockCard(sessionId, resolveArtifactBlock(sessionId, block, messageIds))
            "tool" -> Unit
            else -> RemoteIconText(LobsterIconName.HelpSquare, "暂不支持的内容类型",
                MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }

    @Composable
    private fun RemoteUserAttachment(
        attachment: RemoteContentBlock,
        sessionId: String,
        messageId: String,
        inGrid: Boolean = false,
    ) {
        val directoryAttachment = isDirectoryAttachmentMimeType(attachment.mimeType)
        val imageAttachment = !directoryAttachment && attachment.mimeType?.startsWith("image/") == true
        val fallbackLabel = when {
            directoryAttachment -> "文件夹"
            imageAttachment -> "图片"
            else -> "文件"
        }
        val key = remoteAttachmentImageKey(attachment)
        val fileKey = listOf(sessionId, messageId, attachment.assetId, attachment.version).joinToString(":")
        val bitmap = key?.let(remoteAttachmentImages::get)
        LaunchedEffect(key, attachment.availability) {
            if (attachment.canPreviewInputImage() && key != null && bitmap == null) {
                loadRemoteAttachmentImage(attachment, sessionId, messageId, key)
            }
        }
        if (bitmap != null) {
            val frame = if (inGrid) {
                Modifier.heightIn(max = 260.dp).aspectRatio(bitmap.width.toFloat() / bitmap.height)
            } else Modifier.size(width = 220.dp, height = 180.dp)
            Image(
                bitmap = bitmap.asImageBitmap(),
                contentDescription = attachment.name ?: "图片",
                modifier = frame
                    .clip(RoundedCornerShape(10.dp)).clickable { AppAnalytics.record(RLogAction.FILE, "operation" to "preview", "page" to "conversation", "resource_source" to "input_attachment"); previewRemoteAttachment = bitmap },
                contentScale = ContentScale.Fit,
            )
            return
        }
        val shape = RoundedCornerShape(12.dp)
        val card = Modifier.clip(shape)
            .background(if (isLobsterInDarkTheme()) Color(0xFF383C49) else Color.White)
            .border(.5.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .heightIn(min = 44.dp)
        if (attachment.availability == "desktop_only") {
            RemoteDesktopAttachmentLabel(
                name = attachment.name ?: t(fallbackLabel),
                mimeType = attachment.mimeType,
                desktopHint = t("电脑查看"),
                modifier = card.padding(10.dp),
            )
            return
        }
        Row(
            modifier = card.clickable(
                enabled = if (imageAttachment) key != null && key in remoteAttachmentImageErrors
                    else attachment.availability == "ready" && attachment.assetId != null && attachment.version != null,
            ) {
                if (imageAttachment && key != null) loadRemoteAttachmentImage(attachment, sessionId, messageId, key, retry = true)
                else downloadRemoteInputAttachment(attachment, sessionId, messageId)
            }.padding(10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            RemoteUserAttachmentIcon(attachment.name.orEmpty(), attachment.mimeType)
            Text(attachment.name ?: t(fallbackLabel),
                modifier = Modifier.weight(1f, fill = false),
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                style = LobsterTypography.SecondaryBody)
            when {
                attachment.availability != "ready" && !attachment.reason.isNullOrBlank() -> Text(attachment.reason,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = LobsterTypography.Caption)
                key != null && key in remoteAttachmentImageLoading -> LobsterActivityIndicator()
                key != null && key in remoteAttachmentImageErrors -> Text("重试",
                    color = MaterialTheme.colorScheme.primary,
                    style = LobsterTypography.ButtonLabel)
                !imageAttachment && remoteAttachmentFileBusyKey == fileKey -> LobsterActivityIndicator()
                !imageAttachment && remoteAttachmentFileErrors[fileKey] != null -> Text("重试",
                    color = LobsterColors.Notification,
                    style = LobsterTypography.ButtonLabel)
            }
        }
    }

    private fun downloadRemoteInputAttachment(
        attachment: RemoteContentBlock, sessionId: String, messageId: String,
    ) {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val key = listOf(sessionId, messageId, attachment.assetId, attachment.version).joinToString(":")
        if (remoteAttachmentFileBusyKey != null) return
        AppAnalytics.record(RLogAction.FILE, "operation" to "preview", "page" to "conversation", "resource_source" to "input_attachment")
        remoteAttachmentFileBusyKey = key
        remoteAttachmentFileErrors = remoteAttachmentFileErrors - key
        val epoch = remoteDetailEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.downloadInputAttachment(attachment, sessionId, messageId)
            } }
            if (epoch != remoteDetailEpoch || selectedSession?.id != sessionId || user?.userId != ownerId) return@launch
            remoteAttachmentFileBusyKey = null
            result.onSuccess { downloaded ->
                presentRemoteFile(downloaded, source = "input_attachment")
            }.onFailure { remoteAttachmentFileErrors = remoteAttachmentFileErrors + (key to (it.message ?: "附件下载失败")) }
        }
    }

    @Composable
    private fun RemoteIconText(
        icon: LobsterIconName,
        text: String,
        color: Color,
    ) {
        Row(verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            LobsterIcon(icon, 14.dp, tint = color)
            Text(text, modifier = Modifier.weight(1f), color = color, style = LobsterTypography.SecondaryBody)
        }
    }

    @Composable
    private fun RemoteProcessNoticeLabel(
        icon: LobsterIconName,
        text: String,
        failed: Boolean = false,
    ) {
        val density = LocalDensity.current
        val textTint = processTextColor()
        val iconTint = if (failed) LobsterColors.Notification else textTint
        val row = if (LocalCompactActivityRows.current) Modifier.heightIn(min = activityRowHeight()).wrapContentHeight() else Modifier
        Row(row, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
            // Match the tool icon scale and align its center to the first text line.
            LobsterIcon(icon, 14.dp * density.fontScale, tint = iconTint,
                modifier = Modifier.alignBy {
                    it.measuredHeight / 2 + with(density) { 5.sp.roundToPx() }
                })
            Text(text, color = textTint, style = LobsterTypography.SecondaryBody,
                modifier = Modifier.weight(1f).alignBy(androidx.compose.ui.layout.FirstBaseline))
        }
    }

    @Composable
    private fun RemoteGeneratingLabel() {
        RemoteActiveProcessIndicator("正在生成回复")
    }

    @Composable
    private fun RemoteToolCallBlock(
        message: RemoteMessageItem,
        block: RemoteContentBlock,
        pairedOutput: RemoteResponseBlock?,
        toolState: RemoteToolState?,
        sessionId: String,
        key: String,
        inputText: String,
        isNestedThinking: Boolean,
        allowsToolActivity: Boolean,
    ) {
        val expanded = key in expandedReplyBlocks
        val outputBlock = pairedOutput?.block ?: block.takeIf { it.type == "tool_output" }
        val outputMessageId = pairedOutput?.messageId ?: message.id
        val outputKey = outputBlock?.let { remoteReplyContentKey(sessionId, it) }
        val outputText = outputBlock?.text ?: outputKey?.let(remoteReplyContent::get).orEmpty()
        LaunchedEffect(outputKey) {
            if (outputBlock != null && outputKey != null && remoteReplyContent[outputKey] == null) {
                loadRemoteReplyContent(sessionId, outputMessageId, outputBlock, outputKey)
            }
        }
        val effectiveToolName = block.toolName?.takeIf(String::isNotBlank)
            ?: toolState?.name?.takeIf(String::isNotBlank) ?: outputBlock?.toolName
        val active = RemoteActivityPresentation.isToolActive(block, outputBlock, toolState, allowsToolActivity)
        val title = RemoteActivityPresentation.toolLabel(effectiveToolName,
            if (block.type == "tool_input") inputText else "", active)
        val changes = remember(block.type, effectiveToolName, inputText) {
            if (block.type == "tool_input") RemoteActivityPresentation.fileChanges(effectiveToolName, inputText) else emptyList()
        }
        val diffStats = remember(changes) { RemoteActivityPresentation.diffStats(changes) }
        val toolFailed = toolState?.status == "failed" || toolState?.status == "cancelled"
        val icon = RemoteActivityLayout.kind(effectiveToolName, outputBlock?.displayKind ?: block.displayKind).icon
        Column(Modifier.fillMaxWidth().then(if (isNestedThinking) Modifier else
            Modifier.background(MaterialTheme.colorScheme.surface, RoundedCornerShape(10.dp)).padding(horizontal = 12.dp))) {
            RemoteProcessHeader(title, expanded, active && !isNestedThinking, icon = icon, failed = toolFailed,
                status = if (toolFailed) remoteToolStatus(checkNotNull(toolState).status) else null,
                diffStats = diffStats, onToggle = {
                    if (expanded) expandedReplyBlocks.remove(key) else expandedReplyBlocks.add(key)
                })
            if (expanded) {
                Column(Modifier.padding(bottom = 8.dp).remoteProcessContentStyle(),
                    verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    if (block.type == "tool_input" && inputText.isNotBlank()) {
                        RemoteToolSection("工具参数", RemoteActivityPresentation.toolInputDisplay(effectiveToolName, inputText), false)
                        if (changes.isNotEmpty()) RemoteFileChanges(changes)
                    }
                    RemoteReplyContentStatus(remoteReplyContentKey(sessionId, block)) {
                        remoteReplyContentKey(sessionId, block)?.let {
                            loadRemoteReplyContent(sessionId, message.id, block, it)
                        }
                    }
                    if (outputBlock != null && outputText.isNotBlank()) {
                        RemoteToolSection("执行结果", remoteToolOutputDisplay(outputText),
                            toolFailed || outputBlock.type == "error" || outputBlock.displayKind == "error")
                    } else if (!toolState?.error.isNullOrBlank()) {
                        RemoteToolSection("执行结果", checkNotNull(toolState?.error), true)
                    } else if (block.type == "tool_input") {
                        Text(toolState?.let { remoteToolStatus(it.status) } ?: "执行中…",
                            color = if (toolFailed) LobsterColors.Notification
                                else MaterialTheme.colorScheme.onSurfaceVariant,
                            style = LobsterTypography.Caption)
                    }
                    RemoteReplyContentStatus(outputKey) {
                        if (outputBlock != null && outputKey != null) {
                            loadRemoteReplyContent(sessionId, outputMessageId, outputBlock, outputKey)
                        }
                    }
                }
            }
        }
    }

    // Match iOS: each expanded execution step has a border, with its heading outside.
    @Composable
    private fun Modifier.remoteProcessContentStyle(): Modifier {
        val shape = RoundedCornerShape(8.dp)
        return fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.surface)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .padding(12.dp)
    }

    @Composable
    private fun RemoteToolSection(title: String, value: String, error: Boolean) {
        Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
            Text(title,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                style = LobsterTypography.Caption)
            // Keep terminal columns intact; scroll only the text inside the padded viewport.
            Text(value, modifier = Modifier.fillMaxWidth().background(
                if (isLobsterInDarkTheme()) LobsterColors.DarkToolContentSurface else LobsterColors.ToolContentSurface,
                RoundedCornerShape(9.dp))
                .border(0.75.dp, MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(9.dp))
                .padding(horizontal = 10.dp, vertical = 9.dp)
                .horizontalScroll(rememberScrollState()),
                fontFamily = FontFamily.Monospace, fontSize = 13.sp, softWrap = false,
                color = if (error) LobsterColors.Notification else processTextColor(), style = LobsterContentTypography.bodyLarge)
        }
    }

    private fun remoteToolDisplayName(value: String?): String = when (
        value.orEmpty().lowercase().filter(Char::isLetterOrDigit)
    ) {
        "cron" -> "Cron"
        "exec", "execcommand", "bash", "shell" -> "Bash"
        "read", "readfile" -> "Read"
        "write", "writefile" -> "Write"
        "edit", "editfile" -> "Edit"
        "multiedit" -> "MultiEdit"
        "process" -> "Process"
        "sessionsspawn" -> "Subagent"
        else -> value?.takeIf(String::isNotBlank) ?: "Tool"
    }

    private fun remoteToolOutputDisplay(text: String): String =
        RemoteActivityPresentation.toolOutputDisplay(text)

    @Composable
    private fun RemoteReplyContentStatus(key: String?, retry: () -> Unit) {
        if (key == null) return
        when {
            key in remoteReplyContentLoading -> Row(verticalAlignment = Alignment.CenterVertically) {
                LobsterActivityIndicator()
                Spacer(Modifier.width(7.dp))
                Text("正文加载中",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = LobsterTypography.Caption)
            }
            remoteReplyContentErrors[key] != null -> {
                val message = remoteReplyContentErrors.getValue(key)
                if ("电脑查看" in message) Text(message,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    style = LobsterTypography.Caption)
                else TextButton(onClick = retry) {
                    LobsterIcon(LobsterIconName.Refresh, 16.dp)
                    Spacer(Modifier.width(7.dp))
                    Text(message, style = LobsterTypography.ButtonLabel)
                }
            }
        }
    }

    private fun loadRemoteReplyContent(
        sessionId: String, messageId: String, block: RemoteContentBlock, key: String,
    ) {
        if (block.contentRef == null || key in remoteReplyContentLoading) return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val epoch = remoteDetailEpoch
        val contentEpoch = storageContentEpoch
        remoteReplyContentLoading = remoteReplyContentLoading + key
        remoteReplyContentErrors = remoteReplyContentErrors - key
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.replyContent(sessionId, messageId, block)
            } }
            if (contentEpoch != storageContentEpoch || epoch != remoteDetailEpoch || selectedSession?.id != sessionId || user?.userId != ownerId) return@launch
            remoteReplyContentLoading = remoteReplyContentLoading - key
            result.onSuccess { remoteReplyContent = remoteReplyContent + (key to it) }
                .onFailure { remoteReplyContentErrors = remoteReplyContentErrors +
                    (key to (it.message ?: "正文加载失败，请重试")) }
        }
    }

    private fun remoteReplyContentKey(sessionId: String, block: RemoteContentBlock): String? =
        block.contentRef?.let { "$sessionId:${it.contentId}:${it.version}" }

    private fun remoteAttachmentImageKey(block: RemoteContentBlock): String? =
        block.assetId?.takeIf(String::isNotBlank)?.let { "$it:${block.version ?: "1"}" }

    private fun loadRemoteAttachmentImage(
        block: RemoteContentBlock,
        sessionId: String,
        messageId: String,
        key: String,
        retry: Boolean = false,
    ) {
        val assetId = block.assetId ?: return
        if (key in remoteAttachmentImageLoading || (!retry && key in remoteAttachmentImageErrors)) return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val epoch = remoteDetailEpoch
        val contentEpoch = storageContentEpoch
        remoteAttachmentImageLoading = remoteAttachmentImageLoading + key
        remoteAttachmentImageErrors = remoteAttachmentImageErrors - key
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                val bytes = client.inputAttachmentPreview(assetId, sessionId, messageId)
                decodeRemoteAttachmentImage(bytes) ?: error("图片预览格式不受支持")
            } }
            if (contentEpoch != storageContentEpoch || epoch != remoteDetailEpoch || selectedSession?.id != sessionId || user?.userId != ownerId) return@launch
            remoteAttachmentImageLoading = remoteAttachmentImageLoading - key
            result.onSuccess { image ->
                remoteAttachmentImages = (remoteAttachmentImages + (key to image)).entries
                    .toList().takeLast(24).associate { it.toPair() }
            }.onFailure { remoteAttachmentImageErrors = remoteAttachmentImageErrors + key }
        }
    }

    private fun decodeRemoteAttachmentImage(bytes: ByteArray): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (bounds.outWidth / sample > 2_048 || bounds.outHeight / sample > 2_048) sample *= 2
        val decoded = BitmapFactory.decodeByteArray(
            bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample },
        ) ?: return null
        val largest = maxOf(decoded.width, decoded.height)
        if (largest <= 2_048) return decoded
        val scale = 2_048f / largest
        return Bitmap.createScaledBitmap(
            decoded,
            maxOf(1, (decoded.width * scale).toInt()),
            maxOf(1, (decoded.height * scale).toInt()),
            true,
        ).also { scaled -> if (scaled !== decoded) decoded.recycle() }
    }

    private fun decisionNow() = remoteClient?.serverNow() ?: java.time.Instant.now()

    private fun canRespondToApproval(session: RemoteSessionSummary, approval: RemoteApproval, now: java.time.Instant): Boolean {
        val capabilities = remoteClient?.controlCapabilities ?: return false
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return false
        return networkAvailable && remoteClient?.hasServerClock == true && decisionReadySessionId == session.id && hasCurrentRemoteReadBaseline() && !remoteControlStateStale &&
            RemoteApprovalPolicy.canRespond(approval, capabilities.capabilities, desktop, capabilities.sessionControl,
                capabilities.remoteApproval, session.runId, remoteApprovalBusyId != null || approval.id in submittedApprovalCommands, now)
    }

    @Composable
    private fun RemoteApprovalPrompt(session: RemoteSessionSummary, approval: RemoteApproval,
        now: java.time.Instant, pending: List<RemoteApproval>, select: (String) -> Unit, later: () -> Unit) {
        val details = remember(approval, remoteMessages, remoteTools, languageStore.language) {
            RemoteApprovalPresentation.build(approval, remoteMessages, remoteTools)
        }
        val title = approvalText(if (details.destructive) "headerTitle.destructive" else "headerTitle")
        val canRespond = canRespondToApproval(session, approval, now)
        ConversationPrompt(title, if (details.risk == null) LobsterIconName.Shield else LobsterIconName.AlertTriangle,
            later = later, collapseLabel = approvalText("collapse"), stacked = pending.last() != approval,
            headerTint = if (details.destructive) {
                if (isLobsterInDarkTheme()) Color(0xFFFCA5A5) else Color(0xFFB91C1C)
            } else null,
            callout = if (details.risk == null) null else ({ ApprovalWarning(details) }),
            actions = {
                if (canRespond) {
                    val approve = { submitRemoteApproval(session, approval, "approve") }
                    val deny = { submitRemoteApproval(session, approval, "deny") }
                    if (LocalDensity.current.fontScale >= 1.5f) {
                        PromptAction(approvalText("allowOnce"), true, onClick = approve)
                        PromptAction(approvalText("deny"), false, onClick = deny)
                    } else {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            PromptAction(approvalText("deny"), false, modifier = Modifier.weight(1f), onClick = deny)
                            PromptAction(approvalText("allowOnce"), true, modifier = Modifier.weight(1f), onClick = approve)
                        }
                    }
                } else {
                    val submitting = remoteApprovalBusyId == approval.id
                    val confirming = approval.id in submittedApprovalCommands
                    val ink = MaterialTheme.colorScheme.onSurfaceVariant
                    Row(Modifier.fillMaxWidth().padding(vertical = 2.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        if (submitting || confirming) CircularProgressIndicator(Modifier.size(14.dp), color = ink, strokeWidth = 2.dp)
                        else LobsterIcon(if (approval.requiresLocalAction) LobsterIconName.Computer else LobsterIconName.InfoCircle,
                            14.dp, tint = ink)
                        Text(t(if (submitting) "正在提交" else if (confirming) "正在核对处理结果"
                            else RemoteApprovalPolicy.statusLabel(approval, session.runId, now)),
                            style = LobsterTypography.Caption, color = ink)
                    }
                }
            }) {
            if (pending.size > 1) DecisionStepper(pending.indexOf(approval), pending.size, approvalText("previous"),
                approvalText("next")) { select(pending[it].id) }
            ApprovalCardDetails(details, approval.summaryTruncated)
        }
    }

    private fun questionTitle(question: RemoteQuestion): String =
        question.title.trim().takeUnless { it.isEmpty() || it.equals("ask_user_question", true) || it.equals("AskUserQuestion", true) }
            ?: t("等待你的回答")

    @Composable
    private fun DecisionReopenRow(title: String, icon: LobsterIconName, index: Int, count: Int, label: String, open: () -> Unit) {
        Surface(onClick = open, shape = RoundedCornerShape(20.dp), color = modalSurfaceColor(),
            border = BorderStroke(.75.dp, modalBorderColor()), shadowElevation = 3.dp) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                LobsterIcon(icon, 16.dp)
                Text(title, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = LobsterTypography.CardTitle)
                if (count > 1) Text("${index.coerceIn(0, count - 1) + 1} / $count", style = LobsterTypography.Caption)
                Text(label, Modifier.background(primaryActionSurface(), CircleShape).padding(horizontal = 12.dp, vertical = 6.dp),
                    color = primaryActionText(), style = LobsterTypography.Badge)
            }
        }
    }

    @Composable
    private fun PromptReopenRow(title: String, icon: LobsterIconName, open: () -> Unit) {
        Row(Modifier.fillMaxWidth().clickable(onClick = open).heightIn(min = 48.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LobsterIcon(icon, 18.dp)
            Text(title, Modifier.weight(1f), style = LobsterTypography.SecondaryBody)
            LobsterIcon(LobsterIconName.ChevronRight, 16.dp)
        }
    }

    private fun questionControlReady(session: RemoteSessionSummary): Boolean =
        decisionReadySessionId == session.id && hasCurrentRemoteReadBaseline() && !remoteControlStateStale

    private fun canRespondToQuestion(session: RemoteSessionSummary, question: RemoteQuestion, now: java.time.Instant): Boolean {
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }
        val capabilities = remoteClient?.controlCapabilities
        return networkAvailable && remoteClient?.hasServerClock == true && questionControlReady(session) &&
            desktop != null && capabilities?.sessionControl == true && RemoteQuestionPolicy.canRespond(question, capabilities.capabilities,
                capabilities.projectionVersion, desktop, session.runId, session.runStatus, remoteQuestionBusyId != null, now)
    }

    @Composable
    private fun RemoteQuestionCard(session: RemoteSessionSummary, question: RemoteQuestion,
        selected: MutableMap<String, Set<String>>, other: MutableMap<String, String>, now: java.time.Instant,
        page: Int, stepTo: (Int) -> Unit, onReplyFocus: (Boolean) -> Unit,
        stopReady: Boolean, stopping: Boolean, later: () -> Unit) {
        val canRespond = !stopping && canRespondToQuestion(session, question, now)
        val stop: (() -> Unit)? = if (stopReady && !stopping && remoteQuestionBusyId == null &&
            questionControlReady(session) && RemoteQuestionPolicy.expiredForStop(question, session.runId, now)) {
            { cancelRemoteCurrentRun(question) }
        } else null
        val status = if (stopping) "正在停止，草稿会保留" else if (canRespond) null else RemoteQuestionPolicy.statusLabel(
            question, remoteQuestionBusyId == question.id, now, remoteClient?.controlCapabilities,
            remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId },
            questionControlReady(session) && remoteQuestionBusyId == null && session.runId == question.runId, networkAvailable, canStop = stop != null,
        )
        val media = remember(question) { MediaConfirmation.from(question.items) }
        if (media != null) {
            MediaConfirmationCard(media, question, status?.let(::t), later, stop,
                answer = { label -> submitRemoteQuestion(session, question, "answer", mapOf(question.items.single().id to listOf(label))) },
                cancel = { submitRemoteQuestion(session, question, "cancel", emptyMap()) })
            return
        }
        fun currentAnswers() = question.items.associate { it.id to it.answerValues(selected[it.id].orEmpty(), other[it.id]) }
        val answers = currentAnswers()
        val index = page.coerceIn(0, question.items.lastIndex.coerceAtLeast(0))
        val item = question.items.getOrNull(index)
        val focus = androidx.compose.ui.platform.LocalFocusManager.current
        fun step(target: Int) {
            focus.clearFocus()
            stepTo(target)
        }
        val next = if (index < question.items.lastIndex) index + 1 else null
        val missing = question.items.indexOfFirst { !it.accepts(answers.getValue(it.id)) }
        val currentValid = item != null && item.accepts(answers.getValue(item.id))
        val jump = next == null && currentValid && missing >= 0
        DisposableEffect(question.id, item?.id, canRespond) { onDispose { onReplyFocus(false) } }
        val header = item?.header.orEmpty().trim()
        val showMetadata = item != null && (question.items.size > 1 || item.multiSelect ||
            header.isNotEmpty() && header != question.title && header != item.question)
        ConversationPrompt(questionTitle(question), LobsterIconName.QuestionBubble, later = later, collapseLabel = t("收起问题"), stacked = next != null,
            notice = status?.let(::t),
            stepper = if (showMetadata && item != null) ({
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (question.items.size > 1) DecisionStepper(index, question.items.size, t("上一题"), t("下一题"), ::step)
                    if (question.items.size > 1) Spacer(Modifier.weight(1f))
                    if (header.isNotEmpty() && header != question.title && header != item.question)
                        Text(header, style = LobsterTypography.Badge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (item.multiSelect) Text(t("可多选"), style = LobsterTypography.Badge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }) else null,
            reply = if (canRespond && item?.isOther == true) ({
                BasicTextField(value = other[item.id].orEmpty(), onValueChange = { value ->
                    other[item.id] = value
                    if (!item.multiSelect && value.isNotBlank()) selected.remove(item.id)
                }, enabled = canRespond, singleLine = true,
                    textStyle = LobsterTypography.Body.copy(fontSize = 15.sp, color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                    keyboardOptions = KeyboardOptions(imeAction = if (next == null) ImeAction.Done else ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focus.clearFocus() }, onDone = { focus.clearFocus() }),
                    modifier = Modifier.fillMaxWidth().onFocusChanged { onReplyFocus(it.isFocused) },
                    decorationBox = { inner ->
                        Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).border(1.dp, modalBorderColor(), RoundedCornerShape(12.dp))
                            .padding(horizontal = 14.dp, vertical = 10.dp), contentAlignment = Alignment.CenterStart) {
                            if (other[item.id].isNullOrEmpty()) Text(t("回复..."), style = LobsterTypography.SecondaryBody,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                            inner()
                        }
                    })
            }) else null, actions = {
            if (stop != null) PromptAction(t("停止本轮"), false, onClick = stop)
            if (canRespond && item != null) {
                if (item.allowSkip) PromptAction(t("跳过"), false) {
                    selected.remove(item.id)
                    other.remove(item.id)
                    val skipped = currentAnswers()
                    val unanswered = question.items.indexOfFirst { !it.accepts(skipped.getValue(it.id)) }
                    when {
                        next != null -> step(next)
                        unanswered >= 0 -> step(unanswered)
                        else -> submitRemoteQuestion(session, question, "answer", skipped)
                    }
                } else if (question.allowCancel) PromptAction(t("取消"), false) {
                    submitRemoteQuestion(session, question, "cancel", emptyMap())
                }
                val label = when {
                    next != null -> t("下一步")
                    jump -> t("去答第 %d 题").format(missing + 1)
                    else -> t("提交")
                }
                val enabled = when {
                    next != null -> currentValid && (answers.getValue(item.id).isNotEmpty() || item.options.isEmpty() && !item.isOther)
                    jump -> true
                    else -> question.accepts("answer", answers)
                }
                PromptAction(label, true, enabled) {
                    when {
                        next != null -> step(next)
                        jump -> step(missing)
                        else -> submitRemoteQuestion(session, question, "answer", currentAnswers())
                    }
                }
            }
        }) {
            if (item != null) {
                RemoteMarkdownNativeLeaf(item.question, tone = RemoteMarkdownTone.Primary)
                Column {
                    item.options.forEachIndexed { index, option ->
                        if (index > 0) HorizontalDivider(thickness = .5.dp, color = modalBorderColor())
                        val isSelected = option.label in selected[item.id].orEmpty()
                        ConversationQuestionOption(option.label, option.description, item.multiSelect, isSelected, canRespond) {
                            val current = selected[item.id].orEmpty()
                            if (!item.multiSelect) focus.clearFocus()
                            if (option.label in current) selected[item.id] = current - option.label
                            else if (!item.multiSelect) {
                                selected[item.id] = setOf(option.label)
                                other.remove(item.id)
                            } else selected[item.id] = current + option.label
                        }
                    }
                }
            }

        }
    }

    private fun submitRemoteQuestion(
        session: RemoteSessionSummary,
        question: RemoteQuestion,
        action: String,
        answers: Map<String, List<String>>,
    ) {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val currentSession = selectedSession ?: return
        if (currentSession.id != session.id || question !in remoteQuestions ||
            !canRespondToQuestion(currentSession, question, decisionNow()) || !question.accepts(action, answers)) return
        Log.i("LobsterRenderer", "Remote question submit invoked action=$action item_count=${question.items.size}")
        remoteQuestionBusyId = question.id
        val analytics = AppAnalytics.begin(RLogAction.COMMAND, "operation" to "question_response", "command_type" to "question_response", "decision" to action)
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.respondToQuestion(session, question, action, answers)
            } }
            analytics.commandResult(result)
            if (user?.userId != ownerId || selectedSession?.id != session.id) {
                if (remoteQuestionBusyId == question.id) remoteQuestionBusyId = null
                return@launch
            }
            result.onSuccess {
                Log.i("LobsterRenderer", "Remote question submit accepted status=${it.status}")
                fetchRemoteMessages(silent = true)
                if (it.status in setOf("rejected", "expired")) {
                    remoteQuestionBusyId = null
                    remoteCommandError = it.error ?: t("提交回答失败，请稍后重试")
                } else verifyRemoteQuestionResolution(session.id, question.id, ownerId)
            }.onFailure {
                if (remoteQuestionBusyId == question.id) remoteQuestionBusyId = null
                Log.w("LobsterRenderer", "Remote question submit failed type=${it.javaClass.simpleName}")
                remoteCommandError = RemoteCommandMessages.forError(it)
            }
        }
    }

    private fun verifyRemoteQuestionResolution(sessionId: String, questionId: String, ownerId: String) {
        lifecycleScope.launch {
            repeat(12) {
                delay(1_000)
                if (remoteQuestionBusyId != questionId || user?.userId != ownerId ||
                    selectedSession?.id != sessionId || screen != Screen.SESSION_DETAIL) return@launch
                fetchRemoteMessages(silent = true)
            }
            if (remoteQuestionBusyId == questionId && user?.userId == ownerId &&
                selectedSession?.id == sessionId) {
                remoteQuestionBusyId = null
                remoteCommandError = "暂未确认问题处理结果，请稍后重试"
            }
        }
    }

    private var permissionBusy by mutableStateOf<String?>(null)

    private fun permissionAvailable(session: RemoteSessionSummary): Boolean {
        val caps = remoteClient?.controlCapabilities ?: return false
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return false
        return networkAvailable && remoteClient?.hasServerClock == true && decisionReadySessionId == session.id && hasCurrentRemoteReadBaseline() &&
            !remoteControlStateStale && desktop.isOnline && desktop.remoteEnabled && desktop.blockReason == null &&
            desktop.hasControlAccess && desktop.grantActive && desktop.protocolVersion == 1 && caps.sessionControl &&
            "session.permission_preset" in desktop.capabilities && "session.permission_preset" in caps.capabilities &&
            session.controlVersion?.toLongOrNull()?.let { it >= 0 } == true && session.permissionPreset in sessionPermissionLabels
    }

    private fun submitPermission(session: RemoteSessionSummary, preset: String) {
        val client = remoteClient ?: return
        val owner = user?.userId ?: return
        if (!permissionAvailable(session) || permissionBusy != null || selectedSession?.id != session.id ||
            selectedSession?.controlVersion != session.controlVersion) return
        val epoch = remoteDetailEpoch
        permissionBusy = session.id
        lifecycleScope.launch {
            fun current() = remoteClient === client && user?.userId == owner && epoch == remoteDetailEpoch &&
                selectedSession?.id == session.id && selectedSession?.deviceId == session.deviceId
            fun reflected() = selectedSession?.reflectsPermissionChange(session, preset) == true
            try {
                var receipt = withContext(Dispatchers.IO) { client.setPermissionPreset(session, preset) }
                val id = receipt.id
                for (attempt in 0..30) {
                    if (!current() || reflected()) return@launch
                    check(receipt.id == id && receipt.sessionId == session.id && receipt.runId == null)
                    if (receipt.status == "applied") break
                    if (receipt.status == "rejected" || receipt.status == "expired" || attempt == 30) {
                        toast(if (receipt.status == "rejected") "权限切换失败，请重试" else "权限切换超时，请重试")
                        fetchRemoteMessages(silent = true)
                        return@launch
                    }
                    delay(1000)
                    if (!current() || reflected()) return@launch
                    receipt = withContext(Dispatchers.IO) { client.command(id) }
                }
                // The receipt may precede the session update. Refresh at 0, 1, 2 and 5 seconds.
                for (waitMs in listOf(1000L, 1000L, 3000L, 5000L)) {
                    if (!current() || reflected()) return@launch
                    fetchRemoteMessages(silent = true)
                    kotlinx.coroutines.withTimeoutOrNull(waitMs) {
                        snapshotFlow { !current() || reflected() }.first { it }
                    }
                }
                if (current() && !reflected()) toast("权限同步超时，请刷新会话")
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error
            } catch (_: Exception) {
                if (current() && !reflected()) {
                    toast("权限切换失败，请重试")
                    fetchRemoteMessages(silent = true)
                }
            } finally {
                permissionBusy = null
            }
        }
    }

    private fun submitRemoteApproval(session: RemoteSessionSummary, approval: RemoteApproval, decision: String) {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val currentSession = selectedSession ?: return
        if (currentSession.id != session.id || approval !in remoteApprovals ||
            !RemoteActivityPresentation.ownsPendingDecision(currentSession, approval.runId) ||
            !canRespondToApproval(currentSession, approval, decisionNow())) return
        remoteApprovalBusyId = approval.id
        val analytics = AppAnalytics.begin(RLogAction.COMMAND, "operation" to "approval_response", "command_type" to "approval_response", "decision" to decision)
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.respondToApproval(session, approval, decision)
            } }
            analytics.commandResult(result)
            if (user?.userId != ownerId || selectedSession?.id != session.id || remoteApprovalBusyId != approval.id) return@launch
            remoteApprovalBusyId = null
            result.onSuccess { receipt ->
                if (receipt.status in setOf("rejected", "expired")) {
                    remoteCommandError = receipt.error ?: t("审批提交失败，请稍后重试")
                } else if (remoteApprovals.any { it.id == approval.id && it.pendingForDisplay }) {
                    submittedApprovalCommands[approval.id] = receipt.id
                    verifyApprovalReceipt(session.id, approval.id, receipt, client)
                }
                fetchRemoteMessages(silent = true)
            }.onFailure { remoteCommandError = it.message ?: "审批提交失败，请稍后重试" }
        }
    }

    private fun verifyApprovalReceipt(sessionId: String, approvalId: String, receipt: RemoteCommandResult, client: RemoteDevicesClient) {
        lifecycleScope.launch {
            var status = receipt.status
            var interval = 1_000L
            fun current() = remoteClient === client && selectedSession?.id == sessionId &&
                screen == Screen.SESSION_DETAIL && submittedApprovalCommands[approvalId] == receipt.id
            while (current()) {
                delay(interval)
                if (!current()) return@launch
                // An accepted command can still be rejected. Its successful delivery
                // alone must never dismiss the request or allow a second decision.
                if (networkAvailable && status != "applied") {
                    val latest = withContext(Dispatchers.IO) { runCatching { client.command(receipt.id) }.getOrNull() }
                    if (!current()) return@launch
                    if (latest != null) status = latest.status
                    if (status in setOf("rejected", "expired")) {
                        submittedApprovalCommands.remove(approvalId)
                        remoteCommandError = latest?.error ?: t("审批提交失败，请稍后重试")
                    }
                }
                if (networkAvailable) fetchRemoteMessages(silent = true)
                interval = (interval * 2).coerceAtMost(15_000L)
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun RemoteArtifactsSheet(session: RemoteSessionSummary) {
        ArtifactListSheet(remoteArtifacts.filter { it.sessionId == session.id }, remoteArtifactBusyId, remoteArtifactsLoading,
            remoteArtifactError, remoteArtifactsCursor != null, { showRemoteArtifactsSheet = false }, { loadMoreRemoteArtifacts(session) }) { artifact, share ->
            downloadRemoteArtifact(session, artifact, share = share)
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun ArtifactListSheet(items: List<RemoteArtifact>, busyId: String?, loading: Boolean, error: String?, more: Boolean,
        onDismiss: () -> Unit, onMore: () -> Unit, onDownload: (RemoteArtifact, Boolean) -> Unit) {
        val density = LocalDensity.current
        val bars = WindowInsets.safeDrawing
        val verticalInsets = with(density) { (bars.getTop(this) + bars.getBottom(this)).toDp() }
        val viewport = LocalConfiguration.current.screenHeightDp.dp - verticalInsets - 54.dp
        val height = (viewport * .68f).coerceIn(120.dp, 680.dp)
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        LobsterBottomSheet(
            onDismissRequest = onDismiss,
            sheetState = sheetState,
            dragHandle = null,
            scrimColor = Color.Black.copy(alpha = if (isLobsterInDarkTheme()) .62f else .36f),
            shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        ) {
            Column(Modifier.fillMaxWidth().height(height)) {
                Row(Modifier.fillMaxWidth().height(64.dp)
                    .padding(start = 20.dp, end = 12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(t("产物"), Modifier.weight(1f), style = LobsterTypography.SectionTitle)
                    IconButton(onClick = onDismiss, modifier = Modifier.size(44.dp)) { LobsterIcon(LobsterIconName.Close, 18.dp, contentDescription = t("关闭")) }
                }
                LazyColumn(Modifier.fillMaxSize().padding(horizontal = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (items.isEmpty()) {
                        item {
                            Box(
                                modifier = if (loading) {
                                    Modifier.fillMaxWidth().padding(top = 40.dp)
                                } else {
                                    if (more || error != null) Modifier.fillMaxWidth() else Modifier.fillMaxWidth().fillParentMaxHeight()
                                },
                                contentAlignment = Alignment.Center,
                            ) {
                                if (loading) Column(horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    LobsterActivityIndicator()
                                    Text("正在加载…", color = catalogSecondaryText(), style = LobsterTypography.SecondaryBody)
                                } else if (!more && error == null) Text("暂无产物", color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Body)
                            }
                        }
                    } else items(items, key = { it.id + "/" + it.latestVersion }) { artifact ->
                        val version = artifact.latest
                        val available = version != null && RemoteArtifactPolicy.downloadable(artifact, version)
                        val status = when {
                            version == null -> t(RemoteArtifactPresentation.manifestStatus(artifact, ""))
                            !available -> t("不可用")
                            else -> RemoteArtifactPresentation.previewStatus(version, artifact.name)?.let { t(it) }
                        }
                        ConversationFileCard(version?.fileName ?: artifact.name, version?.validatedSize,
                            status = status, enabled = available && busyId == null,
                            busy = busyId == artifact.id, contextMenu = false, mimeType = version?.mimeType, shareLabel = t("下载或分享"),
                            onShare = { if (available) onDownload(artifact, true) }) {
                            if (available) onDownload(artifact, false)
                        }
                    }
                    if (more) item {
                        Box(Modifier.fillMaxWidth().padding(vertical = 10.dp),
                            contentAlignment = Alignment.Center) {
                            TextButton(onClick = onMore,
                                enabled = !loading) {
                                if (loading) LobsterActivityIndicator()
                                else Text("加载更多", style = LobsterTypography.Body)
                            }
                        }
                    }
                    error?.let { error -> item {
                        Text(error,
                            color = MaterialTheme.colorScheme.error,
                            modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
                            style = LobsterTypography.Body)
                    } }
                    if (items.isNotEmpty() || loading) {
                        item { Spacer(Modifier.height(20.dp)) }
                    }
                }
            }
        }
    }

    @Composable
    private fun RemoteArtifactCard(session: RemoteSessionSummary, artifact: RemoteArtifact) {
        val version = artifact.latest
        val sizeLabel = version?.validatedSize?.let {
            RemoteArtifactPresentation.fileSize(it, languageStore.language == AppLanguage.ENGLISH)
        } ?: RemoteArtifactPresentation.fileSize(0, languageStore.language == AppLanguage.ENGLISH)
        val downloadable = version != null && RemoteArtifactPolicy.downloadable(artifact, version)
        Card(
            Modifier.fillMaxWidth().padding(vertical = 4.dp).clickable(
                enabled = downloadable && remoteArtifactBusyId == null,
                onClick = { downloadRemoteArtifact(session, artifact) },
            ),
            shape = RoundedCornerShape(12.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
            elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                LobsterIcon(
                    LobsterIconName.DocumentText,
                    22.dp,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(artifact.name,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        style = LobsterTypography.CardTitle)
                    Text(t(RemoteArtifactPresentation.manifestStatus(artifact, sizeLabel)),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = LobsterTypography.SecondaryBody)
                }
                if (remoteArtifactBusyId == artifact.id) {
                    LobsterActivityIndicator()
                }
            }
        }
    }

    private fun refreshChangedArtifact(sessionId: String, id: String, revision: String): Boolean {
        val session = selectedSession?.takeIf { it.id == sessionId } ?: return false
        val client = remoteClient ?: return false
        val owner = user?.userId ?: return false
        val capabilities = client.controlCapabilities ?: return false
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return false
        if (!remoteSyncEnabled || screen != Screen.SESSION_DETAIL || !hasCurrentRemoteReadBaseline() ||
            remoteControlStateStale || remoteDetailStaleSessionId == sessionId ||
            !RemoteArtifactPolicy.enabled(capabilities, desktop)) return false
        val expected = revision.toBigIntegerOrNull() ?: return false
        val known = remoteArtifacts.firstOrNull { it.id == id && it.sessionId == sessionId }?.revision?.toBigIntegerOrNull()
        if (known != null && known >= expected) return true
        val epoch = remoteDetailEpoch
        val connection = client.connectionEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.artifact(sessionId, id) } }
            if (epoch != remoteDetailEpoch || selectedSession?.id != sessionId || owner != user?.userId ||
                remoteClient !== client || client.connectionEpoch != connection) return@launch
            val value = result.getOrNull()
            if (value != null && value.id == id && value.sessionId == sessionId &&
                value.revision.toBigIntegerOrNull()?.let { it >= expected } == true) {
                remoteArtifacts = RemoteArtifactPolicy.merge(remoteArtifacts, listOf(value))
            } else {
                if (result.exceptionOrNull()?.let(RemoteCachePolicy::accessRevoked) == true) {
                    remoteArtifacts = remoteArtifacts.filterNot { it.id == id && it.sessionId == sessionId }
                }
                artifactListDirty = true
                scheduleRemoteRealtimeRefresh(detail = true)
            }
        }
        return true
    }

    private fun refreshRemoteArtifacts(session: RemoteSessionSummary, client: RemoteDevicesClient, ownerId: String) {
        val capabilities = client.controlCapabilities ?: return
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return
        if (SystemClock.elapsedRealtime() < artifactRetryAt) {
            artifactListDirty = true
            return
        }
        if (!RemoteArtifactPolicy.enabled(capabilities, desktop)) {
            Log.w(
                "LobsterRemote",
                "Artifact gate rejected projection_ready=${capabilities.projectionVersion >= 4} " +
                    "server_download=${capabilities.artifactDownload} " +
                    "server_file_sync=${"file_sync_v1" in capabilities.capabilities} " +
                    "server_versions=${"artifact_versions_v1" in capabilities.capabilities} " +
                    "device_file_sync=${"file_sync_v1" in desktop.capabilities} " +
                    "device_versions=${"artifact_versions_v1" in desktop.capabilities} " +
                    "device_read_access=${desktop.hasReadAccess}",
            )
            return
        }
        if (remoteArtifactsLoading) {
            queuedArtifactRefresh = true
            return
        }
        artifactListDirty = false
        queuedArtifactRefresh = false
        remoteArtifactsLoading = true
        val epoch = remoteDetailEpoch
        val connection = client.connectionEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.artifacts(session.id) } }
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id || user?.userId != ownerId) return@launch
            remoteArtifactsLoading = false
            if (remoteClient !== client || client.connectionEpoch != connection || selectedSession?.deviceId != session.deviceId ||
                remoteSnapshot?.items?.none { it.id == session.deviceId && it.hasReadAccess } != false) return@launch
            result.onSuccess { page ->
                Log.i("LobsterRemote",
                    "Artifact list received item_count=${page.items.size} has_next=${page.nextCursor != null}")
                auditArtifactManifests(page.items)
                if (page.items.any { it.sessionId != session.id }) {
                    Log.e("LobsterRemote", "Artifact list rejected reason=session_mismatch")
                    artifactListDirty = true
                    remoteArtifactError = "产物清单校验失败，请刷新后重试。"
                } else {
                    artifactSnapshotRevision = page.snapshotRevision
                    artifactCursors.clear()
                    remoteArtifacts = RemoteArtifactPolicy.merge(remoteArtifacts, page.items)
                    remoteArtifactsCursor = page.nextCursor
                    remoteArtifactError = null
                }
            }.onFailure {
                Log.e("LobsterRemote", "Artifact list failed type=${it.javaClass.simpleName}")
                artifactListDirty = true
                if (it is RemoteApiException && it.isReadThrottled)
                    artifactRetryAt = SystemClock.elapsedRealtime() + (it.retryAfterMs ?: 2_000)
                if (RemoteCachePolicy.accessRevoked(it)) remoteArtifacts = emptyList()
                remoteArtifactError = RemoteCommandMessages.forError(it)
            }
            if (queuedArtifactRefresh) refreshRemoteArtifacts(session, client, ownerId)
        }
    }

    private fun loadMoreRemoteArtifacts(session: RemoteSessionSummary) {
        val cursor = remoteArtifactsCursor ?: return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        if (remoteArtifactsLoading || SystemClock.elapsedRealtime() < artifactRetryAt) return
        val connection = client.connectionEpoch
        remoteArtifactsLoading = true
        remoteArtifactError = null
        val epoch = remoteDetailEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.artifacts(session.id, cursor) } }
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id ||
                user?.userId != ownerId || remoteArtifactsCursor != cursor) return@launch
            remoteArtifactsLoading = false
            if (remoteClient !== client || client.connectionEpoch != connection || selectedSession?.deviceId != session.deviceId ||
                remoteSnapshot?.items?.none { it.id == session.deviceId && it.hasReadAccess } != false) return@launch
            result.onSuccess { page ->
                artifactCursors.add(cursor)
                if (page.snapshotRevision != artifactSnapshotRevision || page.nextCursor in artifactCursors ||
                    page.items.any { it.sessionId != session.id }) {
                    artifactListDirty = true
                    remoteArtifactError = "产物清单校验失败，请刷新后重试。"
                } else {
                    remoteArtifacts = RemoteArtifactPolicy.merge(remoteArtifacts, page.items)
                    remoteArtifactsCursor = page.nextCursor
                }
            }.onFailure {
                if (it is RemoteApiException && it.isReadThrottled)
                    artifactRetryAt = SystemClock.elapsedRealtime() + (it.retryAfterMs ?: 2_000)
                if (RemoteCachePolicy.accessRevoked(it)) remoteArtifacts = emptyList()
                remoteArtifactError = RemoteCommandMessages.forError(it)
            }
            if (queuedArtifactRefresh) refreshRemoteArtifacts(session, client, ownerId)
        }
    }

    private fun downloadRemoteArtifact(
        session: RemoteSessionSummary, artifact: RemoteArtifact, share: Boolean = false,
    ) {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        if (remoteArtifactBusyId != null) return
        val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to if (share) "export" else "preview",
            "page" to "artifacts", "resource_source" to "artifact", "entry" to "computer_list", "version_mode" to "latest")
        Log.i("LobsterRemote",
            "Artifact open requested source=manifest availability=${artifact.availability} " +
                "sync_state=${artifact.syncState} has_latest=${artifact.latest != null} " +
                "session_matches=${artifact.sessionId == session.id}")
        remoteArtifactBusyId = artifact.id
        remoteArtifactError = null
        val epoch = remoteDetailEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                val detail = client.artifact(session.id, artifact.id)
                require(detail.id == artifact.id && detail.sessionId == session.id)
                client.downloadArtifact(session.id, detail, requireNotNull(detail.latest),
                    if (share) ArtifactPurpose.EXPORT else ArtifactPurpose.PREVIEW)
            } }
            result.onSuccess { analytics.record("end", "ready") }.onFailure(analytics::failure)
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id || user?.userId != ownerId) return@launch
            remoteArtifactBusyId = null
            result.onSuccess { downloaded ->
                Log.i("LobsterRemote", "Artifact download completed success=true")
                if (share) shareRemoteFile(downloaded)
                else presentRemoteFile(downloaded, source = "artifact")
            }.onFailure {
                Log.e("LobsterRemote", "Artifact download completed success=false type=${it.javaClass.simpleName}")
                remoteArtifactError = it.message ?: "产物下载失败"
            }
        }
    }

    private fun shareRemoteFile(downloaded: RemoteDownloadedFile) {
        val uri = FileProvider.getUriForFile(
            this, "${BuildConfig.APPLICATION_ID}.fileprovider", downloaded.file, downloaded.exportName)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = downloaded.mimeType
            putExtra(Intent.EXTRA_STREAM, uri)
            clipData = ClipData.newUri(contentResolver, downloaded.displayName, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "present_share_sheet", "resource_source" to "download")
        runCatching { startActivity(fileShareChooser(this, send, t("分享文件"), downloaded.exportName)) }
            .onSuccess { analytics.record("end", "presented") }.onFailure(analytics::failure)
            .onFailure { toast(t("无法分享此文件")) }
    }

    private fun canReadRemoteArtifactBlock(
        session: RemoteSessionSummary,
        block: RemoteContentBlock,
        allowWhileBusy: Boolean = false,
    ): Boolean = supportsRemoteArtifact(session, block) && !remoteControlStateStale &&
        (allowWhileBusy || remoteArtifactBusyId == null)

    // A foreground refresh temporarily suspends actions, but can keep the verified grid mounted.
    private fun supportsRemoteArtifact(session: RemoteSessionSummary, block: RemoteContentBlock): Boolean {
        val capabilities = remoteClient?.controlCapabilities ?: return false
        val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return false
        return remoteDetailStaleSessionId != session.id && hasCurrentRemoteReadBaseline() &&
            block.type == "artifact" && block.availability == "ready" &&
            RemoteArtifactPresentation.metadataReadable(
                block.artifactId, block.artifactVersion, block.referenceMode,
            ) && RemoteArtifactPolicy.enabled(capabilities, desktop)
    }

    private fun downloadConversationBlock(client: RemoteDevicesClient, sessionId: String, block: RemoteContentBlock,
        purpose: ArtifactPurpose = ArtifactPurpose.PREVIEW, progress: ((Int) -> Unit)? = null): Pair<RemoteArtifact, RemoteDownloadedFile> {
        val id = requireNotNull(block.artifactId)
        val requested = RemoteArtifactPresentation.requestedVersion(block.artifactVersion, block.referenceMode)
        val artifact = client.artifact(sessionId, id, requested)
        val version = RemoteArtifactPolicy.versionForBlock(block, artifact)
        check(artifact.id == id && artifact.sessionId == sessionId && version != null &&
            (requested == null || version.version == requested)) { "文件信息校验失败，请刷新后重试。" }
        if (purpose == ArtifactPurpose.CONTENT) check((version.validatedSize ?: 0L) in 1L..10_485_760L)
        return artifact to client.downloadArtifact(sessionId, artifact, version, purpose, progress)
    }

    @OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
    @Composable
    internal fun InlineArtifactImage(identity: Any, name: String, load: suspend () -> File, open: () -> Unit,
        share: (() -> Unit)? = null, fallback: (@Composable () -> Unit)? = null, remoteReadable: Boolean? = null) {
        val grid = LocalImageGridTile.current
        val shape = RoundedCornerShape(if (grid) 12.dp else 16.dp)
        var failed by remember(identity) { mutableStateOf(false) }
        var thumbnail by remember(identity) { mutableStateOf<Bitmap?>(null) }
        var blocked by remember(identity) { mutableStateOf<RemoteThumbnailBlock?>(null) }
        val unavailable = blocked != null
        var retry by remember(identity) { mutableStateOf(0) }
        LaunchedEffect(identity, remoteReadable, retry) {
            if (remoteReadable == false) {
                thumbnail = null
                // A 403 belongs to the previous authorization. Only a fresh readable state can load again.
                if (blocked == RemoteThumbnailBlock.DENIED) {
                    blocked = null
                    failed = false
                }
                return@LaunchedEffect
            }
            if (thumbnail != null || unavailable) return@LaunchedEffect
            failed = false
            try {
                val file = if (remoteReadable == true) loadRemoteThumbnail(load) else load()
                thumbnail = withContext(Dispatchers.IO) {
                    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeFile(file.path, bounds)
                    var sample = 1
                    while (bounds.outWidth / sample > 720 || bounds.outHeight / sample > 720) sample *= 2
                    BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
                }
                failed = thumbnail == null
            } catch (e: kotlinx.coroutines.CancellationException) { throw e }
            catch (error: Exception) {
                failed = true
                blocked = RemoteThumbnailBlock.from(error)
            }
        }
        val image = thumbnail.takeUnless { remoteReadable == false }
        var menu by remember(identity, remoteReadable) { mutableStateOf(false) }
        val showMenu: (() -> Unit)? = if (share == null) null else ({ menu = true })
        if (image != null) {
            val ratio = image.width.toFloat() / image.height
            val frame = if (grid) Modifier.fillMaxSize() else Modifier.widthIn(max = 280.dp * ratio).aspectRatio(ratio)
            Box {
                Image(image.asImageBitmap(), name, frame.clip(shape)
                    .border(.5.dp, drawerPalette().separator, shape)
                    .combinedClickable(enabled = remoteReadable != false, onClick = open, onLongClick = showMenu),
                    contentScale = if (grid) ContentScale.Crop else ContentScale.Fit)
                if (name.endsWith(".gif", ignoreCase = true)) Text("GIF",
                    modifier = Modifier.align(Alignment.BottomStart).padding(6.dp)
                        .background(Color.Black.copy(alpha = .65f), RoundedCornerShape(4.dp)).padding(4.dp),
                    style = LobsterTypography.Caption, color = Color.White)
                if (share != null) ThumbnailMenu(menu, { menu = false }, open, share)
            }
        } else if (failed && fallback != null) fallback()
        else if (failed && remoteReadable == null) ConversationFileCard(name, null, onShare = share, onOpen = open)
        else Box((if (grid) Modifier.fillMaxSize() else Modifier.width(260.dp).aspectRatio(260f / 176f))
            .background(MaterialTheme.colorScheme.surfaceVariant, shape).clip(shape)
            .combinedClickable(enabled = remoteReadable != false && !unavailable,
                onClick = { if (failed) retry++ else open() }, onLongClick = showMenu),
            contentAlignment = Alignment.Center) {
            if (failed) Column(Modifier.padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (!unavailable) LobsterIcon(LobsterIconName.Refresh, 18.dp)
                Text(t(blocked?.label ?: "加载失败，点击重试"),
                    style = LobsterTypography.Caption, textAlign = TextAlign.Center)
            } else LobsterActivityIndicator(Modifier.size(18.dp))
            if (share != null && !unavailable) ThumbnailMenu(menu, { menu = false }, open, share)
        }
    }

    @Composable
    private fun ThumbnailMenu(visible: Boolean, dismiss: () -> Unit, open: () -> Unit, share: () -> Unit) {
        LobsterActionMenu(visible, dismiss) {
            LobsterActionMenuItem(t("预览文件"), LobsterIconName.DocumentText) { dismiss(); open() }
            LobsterActionMenuItem(t("分享文件"), LobsterIconName.Share) { dismiss(); share() }
        }
    }

    private fun openRemoteArtifactBlock(session: RemoteSessionSummary, block: RemoteContentBlock, share: Boolean = false, entry: String = "message") {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val artifactId = block.artifactId
        val requestedVersion = RemoteArtifactPresentation.requestedVersion(
            block.artifactVersion, block.referenceMode,
        )
        val downloadSupported = canReadRemoteArtifactBlock(session, block)
        FeedbackDiagnostics.record(RemoteArtifactDiagnostic.open(
            session.id, artifactId, block.availability, block.reason,
            remoteDetailStaleSessionId == session.id || !hasCurrentRemoteReadBaseline() || remoteControlStateStale,
            selectedSession?.id == session.id, downloadSupported,
        ))
        Log.i(
            "LobsterRemote",
            "Artifact open requested source=message latest=false " +
                "suspended=${(remoteDetailStaleSessionId == session.id || !hasCurrentRemoteReadBaseline()) || remoteControlStateStale} " +
                "type=${block.type} availability=${block.availability ?: "missing"} " +
                "reason=${block.reason ?: "missing"} has_artifact_id=${artifactId != null} " +
                "has_version=${block.artifactVersion != null} " +
                "reference_mode=${block.referenceMode ?: "missing"} " +
                "session_matches=${selectedSession?.id == session.id} download_supported=$downloadSupported",
        )
        if (!downloadSupported || artifactId == null || remoteArtifactBusyId != null) {
            Log.e("LobsterRemote", "Artifact open rejected source=message")
            return
        }
        val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to if (share) "export" else "preview",
            "page" to "conversation", "resource_source" to "artifact", "entry" to entry,
            "version_mode" to if (requestedVersion == null) "latest" else "pinned")
        artifactDownloadPercent.value = null
        remoteArtifactBusyId = artifactId
        remoteArtifactError = null
        val epoch = remoteDetailEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                downloadConversationBlock(client, session.id, block, purpose = if (share) ArtifactPurpose.EXPORT else ArtifactPurpose.PREVIEW) { artifactDownloadPercent.value = it }
            } }
            result.onSuccess { analytics.record("end", "ready") }.onFailure(analytics::failure)
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id || user?.userId != ownerId) {
                return@launch
            }
            remoteArtifactBusyId = null
            result.onSuccess { (artifact, downloaded) ->
                Log.i("LobsterRemote", "Artifact download completed success=true source=message")
                remoteArtifacts = RemoteArtifactPolicy.merge(remoteArtifacts, listOf(artifact))
                if (share) shareRemoteFile(downloaded) else presentRemoteFile(downloaded, source = "message_artifact")
            }.onFailure {
                Log.e("LobsterRemote",
                    "Artifact download completed success=false source=message type=${it.javaClass.simpleName}")
                remoteArtifactError = it.message ?: "产物下载失败"
                toast(remoteArtifactError ?: "产物下载失败")
            }
        }
    }

    private fun presentRemoteFile(
        downloaded: RemoteDownloadedFile,
        source: String,
    ) {
        val uri = FileProvider.getUriForFile(
            this, "${BuildConfig.APPLICATION_ID}.fileprovider", downloaded.file, downloaded.exportName,
        )
        val kind = if (downloaded.website != null) RemoteFilePreviewKind.HTML
            else RemoteFilePreviewKind.resolve(downloaded.displayName, downloaded.mimeType, downloaded.previewKind)
        val intent = RemoteFilePreviewActivity.intent(this, uri, downloaded.displayName, downloaded.mimeType, downloaded.website, downloaded.previewKind, downloaded.copyOnly, downloaded.original, downloaded.versionSize ?: downloaded.file.length())
        FeedbackDiagnostics.record(RemoteArtifactDiagnostic.preview(source, kind != RemoteFilePreviewKind.EXTERNAL, downloaded.file.extension.lowercase()))
        val analytics = AppAnalytics.begin(RLogAction.FILE, "operation" to "present_preview", "resource_source" to source)
        runCatching { startActivity(intent) }.onSuccess { analytics.record("end", "presented") }.onFailure {
            analytics.failure(it)
            Log.e("LobsterRemote", "Remote file preview failed source=$source type=${it.javaClass.simpleName}")
            toast("当前系统无法预览此文件格式。")
        }
    }

    private fun auditArtifactBlocks(messages: List<RemoteMessageItem>) {
        var artifactCount = 0
        messages.forEach { message ->
            message.blocks.filter { it.type == "artifact" }.forEach { block ->
                artifactCount++
                val key = listOf(message.id, block.blockId, block.availability, block.reason).joinToString("|")
                if (loggedArtifactDiagnostics.add(key)) {
                    val readable = RemoteArtifactPresentation.metadataReadable(
                        block.artifactId, block.artifactVersion, block.referenceMode)
                    val session = selectedSession
                    val capabilities = remoteClient?.controlCapabilities
                    val desktop = remoteSnapshot?.items?.firstOrNull { it.id == session?.deviceId }
                    FeedbackDiagnostics.record(RemoteArtifactDiagnostic.block(session?.id, message.id, block,
                        capabilities != null && desktop != null && RemoteArtifactPolicy.enabled(capabilities, desktop)))
                    val diagnostic = "Artifact block observed availability=${block.availability ?: "missing"} " +
                        "reason=${block.reason ?: "missing"} has_artifact_id=${block.artifactId != null} " +
                        "has_version=${block.artifactVersion != null} reference_mode=${block.referenceMode ?: "missing"} " +
                        "metadata_readable=$readable"
                    if (block.availability == "ready") Log.i("LobsterRemote", diagnostic)
                    else Log.w("LobsterRemote", diagnostic)
                }
            }
        }
        val sessionId = selectedSession?.id ?: return
        if (loggedArtifactDiagnostics.add("block-summary|$sessionId|$artifactCount")) {
            Log.i("LobsterRemote",
                "Artifact block summary artifact_count=$artifactCount message_count=${messages.size}")
        }
    }

    private fun auditArtifactManifests(artifacts: List<RemoteArtifact>) {
        artifacts.forEach { artifact ->
            val key = listOf("manifest", artifact.id, artifact.revision,
                artifact.availability, artifact.syncState).joinToString("|")
            if (!loggedArtifactDiagnostics.add(key)) return@forEach
            FeedbackDiagnostics.record(RemoteArtifactDiagnostic.manifest(artifact))
            val selected = artifact.selectedVersion ?: artifact.latest
            val diagnostic = "Artifact manifest observed availability=${artifact.availability} " +
                "sync_state=${artifact.syncState} reason=${artifact.reason ?: "missing"} " +
                "has_latest=${artifact.latest != null} has_selected=${artifact.selectedVersion != null} " +
                "has_pending=${artifact.pendingVersion != null} size_valid=${selected?.validatedSize != null} " +
                "digest_valid=${selected?.hasValidDigest == true}"
            if (artifact.availability == "ready") Log.i("LobsterRemote", diagnostic)
            else Log.w("LobsterRemote", diagnostic)
        }
    }

    @Composable
    private fun RemoteToolGroup(entry: RemoteConversationEntry.Tools) {
        val tools = entry.values
        val expanded = entry.key in expandedToolGroups
        val active = tools.count { it.status !in setOf("succeeded", "failed", "cancelled", "unavailable") }
        val failed = tools.count { it.status == "failed" }
        val title = when {
            active > 0 -> "执行记录 · $active 项进行中"
            failed > 0 -> "执行记录 · ${tools.size} 次调用，$failed 次失败"
            else -> "执行记录 · ${tools.size} 次工具调用"
        }
        Card(Modifier.fillMaxWidth().padding(vertical = 2.dp),
            colors = CardDefaults.cardColors(containerColor = if (isLobsterInDarkTheme())
                MaterialTheme.colorScheme.surfaceVariant else LobsterColors.Promotion),
            border = BorderStroke(0.75.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)),
            shape = RoundedCornerShape(12.dp)) {
            Column(Modifier.fillMaxWidth().padding(12.dp)) {
                Row(Modifier.fillMaxWidth().clickable {
                    if (expanded) expandedToolGroups.remove(entry.key) else expandedToolGroups.add(entry.key)
                }, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    LobsterIcon(LobsterIconName.Tool, 14.dp,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(title,
                        modifier = Modifier.weight(1f),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = LobsterTypography.Emphasis)
                    LobsterDisclosureIcon(expanded,
                        description = if (expanded) "收起执行记录" else "展开执行记录")
                }
                if (expanded) {
                    Spacer(Modifier.height(14.dp))
                    tools.forEach { tool ->
                        Row(Modifier.fillMaxWidth().padding(bottom = 14.dp),
                            verticalAlignment = Alignment.Top, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            val statusIcon = when (tool.status) {
                                "succeeded" -> LobsterIconName.CheckCircleFilled
                                "failed" -> LobsterIconName.AlertCircle
                                else -> LobsterIconName.Refresh
                            }
                            val statusColor = when (tool.status) {
                                "succeeded" -> Color(0xFF36A56A)
                                "failed" -> MaterialTheme.colorScheme.error
                                else -> MaterialTheme.colorScheme.onSurfaceVariant
                            }
                            LobsterIcon(statusIcon, 18.dp, tint = statusColor)
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                val name = tool.name.trim().takeUnless { it.isEmpty() || it.equals("tool", true) }
                                    ?: tool.summary.trim().ifEmpty { "任务步骤" }
                                Text(name, style = LobsterTypography.Emphasis)
                                val summary = tool.summary.trim()
                                if (summary.isNotEmpty() && !summary.equals(name, true) &&
                                    !summary.equals(tool.name, true) && summary.lowercase() !in
                                    setOf("queued", "running", "waiting_user", "succeeded", "failed", "cancelled", "unavailable")) {
                                    Text(summary,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        style = LobsterTypography.SecondaryBody)
                                }
                                Text(remoteToolStatus(tool.status),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    style = LobsterTypography.Caption)
                                tool.error?.let { Text(it,
                                    color = MaterialTheme.colorScheme.error,
                                    style = LobsterTypography.Caption) }
                            }
                        }
                    }
                }
            }
        }
    }

    private fun remoteToolStatus(status: String): String = when (status) {
        "starting", "queued", "running" -> "执行中"
        "waiting_user" -> "待回答"
        "succeeded" -> "已完成"
        "failed" -> "执行失败"
        "cancelled" -> "已取消"
        "unavailable" -> "状态不可用"
        else -> "状态更新中"
    }

    private fun copyConversationMessage(messageId: String, value: String, userMessage: Boolean = false) {
        val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("LobsterAI 回复", value))
        AppAnalytics.record(RLogAction.CONVERSATION, "operation" to if (userMessage) "copy_user_message" else "copy_reply",
            "page" to if (screen == Screen.CLOUD_DETAIL) "cloud_conversation" else "conversation")
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.Copied)
        copiedRemoteMessageId = messageId
        lifecycleScope.launch {
            delay(1_500)
            if (copiedRemoteMessageId == messageId) copiedRemoteMessageId = null
        }
    }

    private fun loadRemoteMessageReference(sessionId: String, message: RemoteMessageItem) {
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val epoch = remoteDetailEpoch
        val contentEpoch = storageContentEpoch
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.messageDetail(sessionId, message.id, message.revision) } }
            if (contentEpoch != storageContentEpoch || epoch != remoteDetailEpoch || screen != Screen.SESSION_DETAIL ||
                user?.userId != ownerId || selectedSession?.id != sessionId) return@launch
            result.onSuccess { detail ->
                if (detail.message != null) remoteMessages = RemoteMessageMerge.history(
                    remoteMessages, RemoteMessagePage(listOf(detail.message), remoteMessagesCursor))
                else remoteMessagesError = "消息已从电脑删除，请刷新会话"
                remoteTools = RemoteConversationTimeline.mergeTools(remoteTools, detail.tools)
                observeRemoteActivityTiming()
                if (detail.toolsNextCursor != null) remoteToolsCursor = detail.toolsNextCursor
            }.onFailure { remoteMessagesError = it.message ?: "正文加载失败，请重试" }
        }
    }

    private fun openRemoteSession(session: RemoteSessionSummary, from: Screen) =
        openRemoteSession(session, from, userInitiated = true)

    private fun openRemoteSession(session: RemoteSessionSummary, from: Screen, userInitiated: Boolean) {
        if (!session.id.startsWith("pending:") && visibleRemoteSessions(listOf(session)).isEmpty()) return
        if (userInitiated && (screen != Screen.SESSION_DETAIL || selectedSession?.id != session.id))
            recordNavigation("conversation", when (from) { Screen.TASK_SEARCH -> "search"; Screen.SESSIONS -> "history"; else -> "drawer" })
        if (selectedSession?.id == session.id) {
            val wasVisible = screen == Screen.SESSION_DETAIL
            sessionDetailBackScreen = from
            screen = Screen.SESSION_DETAIL
            if (!wasVisible) refreshRemoteDetailMetadata()
            return
        }
        persistCurrentRemoteDraft("switch_session")
        snapshotRetry.cancel()
        // The editor can remain at the same composition location when switching sessions.
        if (voiceRequest != null) cancelVoiceInput()
        remoteCommandGeneration++
        remoteDetailEpoch++
        decisionReadySessionId = null
        remoteReadBaselineGeneration = null
        partialReadReply = null
        displayedReadSeq = null
        remoteDetailVoiceEditFocusRequest = 0
        clearRemoteDetailAttachments()
        showRemoteDetailAttachmentMenu = false
        showDetailModelPicker = false
        remoteDetailMetadata = remoteHomeMetadata.takeIf { selectedRemoteDeviceId == session.deviceId }
        remoteDetailMetadataLoading = false
        detailModelDraftSubmission.selectionChanged()
        selectedDetailModelKey = "__keep_session__"
        selectedDetailThinking = session.inputModel?.thinkingLevel
        remoteDetailSubmissionStatus = null
        remoteOptimisticContinuation = null
        expandedReplyBlocks.clear()
        remoteReplyContent = emptyMap()
        remoteReplyContentLoading = emptySet()
        remoteReplyContentErrors = emptyMap()
        remoteAttachmentImages = emptyMap()
        remoteAttachmentImageLoading = emptySet()
        remoteAttachmentImageErrors = emptySet()
        remoteAttachmentFileBusyKey = null
        remoteAttachmentFileErrors = emptyMap()
        previewRemoteAttachment = null
        showRemoteSessionMenu = false
        showRemoteDeleteConfirmation = false
        remoteSessionDeleting = false
        remoteMessageGeneration++
        conversationShareRequest = null
        selectedSession = session
        val ownerId = user?.userId
        remoteCommandStoreBlocked = false
        remoteRestoreBlocked = false
        remoteCommandError = null
        remoteConversationAlert = null
        remoteDetailDraft = ""
        remotePendingSend = null
        if (ownerId != null) restoreDetailEditor(ownerId, session.id)
        remoteCommandBusy = false
        remoteCommandCheck = null
        sessionDetailBackScreen = from
        remoteMessages = emptyList()
        remoteApprovals = emptyList()
        submittedApprovalCommands.clear()
        remoteApprovalBusyId = null
        remoteQuestions = emptyList()
        remoteQuestionBusyId = null
        remoteArtifacts = emptyList()
        artifactListDirty = true
        queuedArtifactRefresh = false
        hydratedArtifactIds.clear()
        artifactRetryAt = 0L
        artifactSnapshotRevision = null
        artifactCursors.clear()
        remoteArtifactsCursor = null
        remoteArtifactsLoading = false
        showRemoteArtifactsSheet = false
        remoteArtifactBusyId = null
        remoteArtifactError = null
        loggedArtifactDiagnostics.clear()
        remoteMessagesCursor = null
        remoteHistoryLoaded = false
        remoteMessagesLoading = false
        remoteMessagesResolvingShortHistory = false
        remoteHistoryLoading = false
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.reset()
        remotePartialReadSessionId = null
        remoteProjectionWaitingSessionId = null
        remoteMessagesError = null
        remoteTools = emptyList()
        remoteToolsCursor = null
        remoteToolHistoryLoaded = false
        remoteToolsLoading = false
        remoteToolsError = null
        expandedToolGroups.clear()
        copiedRemoteMessageId = null
        screen = Screen.SESSION_DETAIL
        refreshRemoteDetailMetadata()
    }

    private fun remoteSessionDeletionCheck(
        session: RemoteSessionSummary, device: RemoteDesktop? = null,
    ): RemoteSessionDeletionCheck = RemoteSessionDeletionCheck.evaluate(
        networkAvailable = networkAvailable,
        capabilities = remoteClient?.controlCapabilities,
        device = device ?: remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId },
        session = session,
    )

    private fun canDeleteRemoteSession(session: RemoteSessionSummary, device: RemoteDesktop? = null): Boolean =
        remoteSessionDeletionCheck(session, device).isAvailable

    // Explicit menu/submission actions only; do not log during Compose recomposition.
    private fun recordRemoteSessionDeletionAccess(check: RemoteSessionDeletionCheck) {
        Log.i("LobsterRemote", check.diagnosticMessage)
        FeedbackDiagnostics.record(check.access.diagnosticEvent)
    }

    private fun requestRemoteSessionDeletion(displayedSession: RemoteSessionSummary, entry: String = "conversation") {
        if (remoteSessionDeletionJob?.isActive == true) return
        val session = selectedSession?.takeIf { it.id == displayedSession.id } ?: displayedSession
        val deletionCheck = remoteSessionDeletionCheck(session)
        recordRemoteSessionDeletionAccess(deletionCheck)
        if (!deletionCheck.isAvailable) {
            showRemoteDeleteConfirmation = false
            deletionCheck.access.unavailableMessage?.let(::toast)
            return
        }
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val action = session.deletionAction()
        if (action == "stop_and_delete" && displayedSession.deletionAction() != action) {
            showRemoteDeleteConfirmation = false
            toast("任务状态已变化，删除尚未完成。")
            return
        }
        val inbox = ensureDeletionInbox(client) ?: return
        val analytics = AppAnalytics.begin(RLogAction.HISTORY, "operation" to action, "entry" to entry)
        showRemoteDeleteConfirmation = false
        showRemoteSessionMenu = false
        remoteSessionDeletingId = session.id
        remoteSessionDeleting = true
        remoteSessionDeletionJob = lifecycleScope.launch {
            try {
                val result = runCatching { inbox.submit(session, action) }
                result.exceptionOrNull()?.let { if (it is kotlinx.coroutines.CancellationException) throw it }
                result.onSuccess { analytics.record("end", "accepted") }.onFailure(analytics::failure)
                if (user?.userId != ownerId || remoteClient !== client || remoteDeletionInbox !== inbox) return@launch
                remoteSessionDeleting = false
                result.onFailure { toast(RemoteCommandMessages.forError(it)) }
            } finally {
                if (remoteSessionDeletionJob === coroutineContext[Job]) {
                    remoteSessionDeletingId = null
                    remoteSessionDeleting = false
                }
            }
        }
    }

    // Missing rows alone do not prove deletion. Only an explicit tombstone, 47010
    // or a completed operation can suppress subsequent cache, page and push replays.
    private fun removeDeletedRemoteSession(id: String, deviceId: String?) {
        remoteDeletedSessionIds = remoteDeletedSessionIds + id
        remoteLocallyCreatedSessionIds = remoteLocallyCreatedSessionIds - id
        remoteRecentSessions = remoteRecentSessions.filterNot { it.id == id }
        invalidateRemoteRecentSessions(clear = false)
        remoteSessions = remoteSessions.filterNot { it.id == id }
        remoteClient?.deleteCachedSession(id, deviceId)
        if (searchReturnSession?.id == id) searchReturnSession = null
        if (selectedSession?.id != id) return
        remoteRealtime.watchSession(null, null)
        remoteMessageGeneration++
        remoteDetailEpoch++
        selectedSession = null
        remoteMessages = emptyList()
        remoteTools = emptyList()
        remoteQuestions = emptyList()
        remoteApprovals = emptyList()
        remoteArtifacts = emptyList()
        previewRemoteAttachment = null
        closeUnavailableRemoteSessionDetail()
    }

    private val hiddenRemoteSessions: Set<String>
        get() = remoteDeletedSessionIds + remoteDeletionInbox?.pending.orEmpty().keys

    private fun visibleRemoteSessions(items: List<RemoteSessionSummary>) = RemoteCatalogRows.visible(
        items, hiddenRemoteSessions, remoteSnapshot?.items)

    private fun ensureDeletionInbox(client: RemoteDevicesClient): RemoteDeletionInbox? {
        if (client !== remoteClient || !client.isReady) return null
        remoteDeletionInbox?.takeIf { it.epoch == client.connectionEpoch }?.let { return it }
        val epoch = client.connectionEpoch
        val owner = user?.ownerId ?: return null
        remoteDeletionInbox = client.deletionInbox { op ->
            if (client !== remoteClient || client.connectionEpoch != epoch || user?.ownerId != owner) return@deletionInbox
            if (op.state == "completed") {
                removeDeletedRemoteSession(op.sessionId, op.deviceId)
                toast("任务已删除")
            } else if (op.state == "cancelled") {
                scheduleRemoteRealtimeRefresh(sessions = true, detail = selectedSession?.id == op.sessionId)
                toast("删除已取消，任务已保留。")
            }
        }
        return remoteDeletionInbox
    }

    private fun releaseConfirmedAttachments(pending: RemotePendingSend, messageVisible: Boolean = false) {
        val ids = detailDraftSubmission.takeConfirmed(pending, messageVisible)
        if (ids.isEmpty()) return
        val sent = remoteDetailAttachments.filter { it.id in ids }
        remoteDetailAttachments.removeAll(sent)
        sent.forEach(::releaseAttachment)
    }

    private fun clearRemoteDetailAttachments() {
        detailDraftSubmission.clear()
        remoteDetailAttachments.forEach(::releaseAttachment)
        remoteDetailAttachments.clear()
        pendingRemoteDetailCameraUri?.let(::deleteTemporaryAttachment)
        pendingRemoteDetailCameraUri = null
    }

    private fun refreshRemoteCatalogMetadata(plan: RemoteCatalogRefreshPlan, all: Boolean) {
        if (!all && plan.agents.isEmpty() && plan.models.isEmpty()) return
        // Device/auth refresh must settle first; repeated scheduling must not repeat metadata HTTP reads.
        if (remoteLoading || remoteHomeLoading) {
            remoteCatalogPlan = remoteCatalogPlan.merged(plan)
            scheduleRemoteRealtimeRefresh(metadata = all)
            return
        }
        val client = remoteClient?.takeIf { it.isReady } ?: return
        val ownerId = user?.userId ?: return
        val epoch = client.connectionEpoch
        val followed = setOfNotNull(homeExecutionDevice?.id, selectedRemoteDeviceId, remoteSessionDeviceFilterId, selectedSession?.deviceId)
        remoteSnapshot?.items.orEmpty().filter { it.hasReadAccess && it.id in followed }.forEach { device ->
            val agents = all || device.id in plan.agents
            val models = all || device.id in plan.models
            if (!agents && !models) return@forEach
            val agentKey = device.id to "agents"
            val modelKey = device.id to "models"
            val agentGeneration = (remoteMetadataRequests[agentKey] ?: 0) + 1
            val modelGeneration = (remoteMetadataRequests[modelKey] ?: 0) + 1
            if (agents) remoteMetadataRequests[agentKey] = agentGeneration
            if (models) remoteMetadataRequests[modelKey] = modelGeneration
            lifecycleScope.launch {
                val result = runCatching { withContext(Dispatchers.IO) {
                    if (models) client.homeMetadata(device, includeAgents = agents)
                    else RemoteHomeMetadata(client.agentCatalog(device), null, emptyList())
                } }
                if (!isActive || user?.userId != ownerId || remoteClient !== client || client.connectionEpoch != epoch) return@launch
                val applyAgents = agents && remoteMetadataRequests[agentKey] == agentGeneration
                val applyModels = models && remoteMetadataRequests[modelKey] == modelGeneration
                if (!applyAgents && !applyModels) return@launch
                result.onSuccess { next ->
                    fun merge(old: RemoteHomeMetadata?): RemoteHomeMetadata = RemoteHomeMetadata(
                        if (applyAgents) next.agents else old?.agents,
                        if (applyModels) next.input ?: old?.input else old?.input,
                        if (applyModels && next.input != null) next.models else old?.models.orEmpty())
                    if (applyAgents) {
                        val previousCatalog = when {
                            selectedRemoteDeviceId == device.id -> remoteHomeMetadata?.agents
                            fallbackHomeOptions?.deviceId == device.id -> fallbackHomeOptions?.metadata?.value?.agents
                            remoteSessionDeviceFilterId == device.id -> remoteSessionAgentCatalog
                            else -> null
                        }
                        reconcileRemovedAgents(device.id, previousCatalog, next.agents)
                    }
                    if (selectedRemoteDeviceId == device.id) remoteHomeMetadata = merge(remoteHomeMetadata)
                    if (device.id != selectedRemoteDeviceId && homeExecutionDevice?.id == device.id) {
                        fallbackHomeOptions?.takeIf { it.deviceId == device.id }?.let { options ->
                            val merged = merge(options.metadata.value)
                            if (options.metadata.value == null || applyModels) restoreHomeSelections(ownerId, device.id, merged, options)
                            options.metadata.value = merged
                        }
                    }
                    if (selectedSession?.deviceId == device.id) remoteDetailMetadata = merge(remoteDetailMetadata)
                    if (applyAgents && remoteSessionDeviceFilterId == device.id) remoteSessionAgentCatalog = next.agents
                }
            }
        }
    }

    private var detailMetadataRequest: Triple<Int, String, RemoteDevicesClient>? = null

    private fun refreshRemoteDetailMetadata() {
        val session = selectedSession ?: return
        if (session.id.startsWith("pending:")) return
        val device = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return
        if (device.isSyncOnly) return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val epoch = remoteDetailEpoch
        val request = Triple(epoch, session.id, client)
        if (detailMetadataRequest == request) return
        val connection = client.connectionEpoch
        detailMetadataRequest = request
        val requiresInputMetadata = client.controlCapabilities?.projectionVersion?.let { it >= 2 } == true &&
            "input_schema_v2" in device.capabilities
        remoteDetailMetadataLoading = remoteDetailMetadata == null
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.homeMetadata(device) } }
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id || user?.userId != ownerId) return@launch
            if (detailMetadataRequest !== request) return@launch
            detailMetadataRequest = null
            remoteDetailMetadataLoading = false
            if (remoteClient !== client || connection != client.connectionEpoch) return@launch
            result.onSuccess { metadata ->
                if (!requiresInputMetadata || metadata.input != null || remoteDetailMetadata?.input == null) {
                    remoteDetailMetadata = metadata
                }
            }
                .onFailure { remoteCommandError = it.message ?: "输入能力读取失败，请稍后重试" }
        }
    }

    @Composable
    private fun rememberVoiceEntry(
        target: VoiceTarget, destination: String, draft: String, available: Boolean, onDenied: () -> Unit,
    ): (Boolean) -> Unit {
        var pendingFocus by remember(destination, draft, voiceEntryGeneration) { mutableStateOf<Boolean?>(null) }
        var granted by remember(destination, draft, voiceEntryGeneration) { mutableStateOf(false) }
        val pending = remember(destination, draft, voiceEntryGeneration) { arrayOfNulls<AnalyticsOperation>(1) }
        DisposableEffect(pending) { onDispose { pending[0]?.record("end", "cancelled") } }
        val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { accepted ->
            if (pendingFocus != null) {
                if (accepted) granted = true else {
                    pending[0]?.record("end", "failed", "reason_code" to "permission_denied")
                    pendingFocus = null
                    onDenied()
                }
            }
        }
        LaunchedEffect(granted, available) {
            val restore = pendingFocus ?: return@LaunchedEffect
            if (granted && available) lifecycle.withResumed { startVoiceInput(target, restore, pending[0]) }
            if (!available) pending[0]?.record("end", "blocked", "reason_code" to "ineligible")
            if (granted || !available) { pendingFocus = null; granted = false }
        }
        return { restore ->
            val preparation = AppAnalytics.begin(RLogAction.VOICE, "operation" to "request_dictation")
            if (available && pendingFocus == null) {
                if (user == null) {
                    preparation.record("end", "blocked", "reason_code" to "login_required")
                    screen = Screen.LOGIN_METHOD
                }
                else if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED) startVoiceInput(target, restore, preparation)
                else { pending[0] = preparation; pendingFocus = restore; permission.launch(Manifest.permission.RECORD_AUDIO) }
            } else preparation.record("end", "blocked", "reason_code" to "ineligible")
        }
    }

    private fun startVoiceInput(target: VoiceTarget, restoreFocus: Boolean, preparation: AnalyticsOperation?) {
        fun blocked(reason: String) { preparation?.record("end", "blocked", "reason_code" to reason) }
        if (!lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) return blocked("ineligible")
        if (voicePhase != VoiceInputPhase.IDLE) return blocked("busy")
        val account = user ?: run { screen = Screen.LOGIN_METHOD; return blocked("login_required") }
        if (!networkAvailable) {
            blocked("network_offline")
            Log.i("LobsterRenderer", "Voice recording blocked reason=network_unavailable target=$target")
            showVoiceFailure()
            return
        }
        val sessionId = if (target == VoiceTarget.SESSION_DETAIL) selectedSession?.id ?: return blocked("target_changed") else null
        val baseDraft = when (target) {
            VoiceTarget.HOME -> composerDraft
            VoiceTarget.SESSION_DETAIL -> remoteDetailDraft
        }
        val destination = if (target == VoiceTarget.HOME) composerDestination() else null
        val request = VoiceRequest(target, account.ownerId, sessionId, baseDraft, destination, restoreFocus = restoreFocus)
        runCatching {
            voiceInput.start {
                if (voicePhase == VoiceInputPhase.RECORDING && voiceRequest == request) {
                    finishVoiceInput("time_limit")
                }
            }
        }.onSuccess {
            preparation?.record("end", "started")
            voiceRequest = request
            LobsterHaptics.play(window.decorView, LobsterHaptics.Event.RecordingStarted)
            voicePhase = VoiceInputPhase.RECORDING
            Log.i("LobsterRenderer", "Voice recording started request=${request.id} target=$target")
        }.onFailure { error ->
            preparation?.failure(error)
            request.analytics.failure(error)
            voiceRequest = null
            voicePhase = VoiceInputPhase.IDLE
            showVoiceFailure(error)
        }
    }

    private fun finishVoiceInput() = finishVoiceInput("manual")

    private fun finishVoiceInput(release: String) {
        if (voicePhase != VoiceInputPhase.RECORDING) return
        val request = voiceRequest ?: return
        val account = user?.takeIf { it.ownerId == request.ownerId } ?: run {
            cancelVoiceInput()
            return
        }
        if (!networkAvailable) {
            cancelVoiceInput()
            showVoiceFailure()
            return
        }
        request.analytics.record("release", release)
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
        val recordingGeneration = voiceInput.captureGeneration()
        val transcribingStartedAt = SystemClock.elapsedRealtime()
        request.analytics.record("recording_end", "success", "recording_duration_ms" to
            (transcribingStartedAt - request.recordingStartedAt).coerceAtLeast(0))
        voicePhase = VoiceInputPhase.TRANSCRIBING
        voiceRecognitionTimeoutJob?.cancel()
        voiceRecognitionTimeoutJob = lifecycleScope.launch {
            delay(VOICE_RECOGNITION_TIMEOUT_MILLIS)
            if (voicePhase == VoiceInputPhase.TRANSCRIBING && voiceRequest == request) {
                Log.w("LobsterRenderer", "Voice recognition timed out target=${request.target}")
                cancelVoiceInput()
                showVoiceFailure()
            }
        }
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    voiceInput.finishAndRecognize(account, recordingGeneration) {
                        val session = runCatching { LoginGateway.currentSession(this@MainActivity) }
                            .getOrElse { error ->
                                throw MobileAsrException(MobileAsrErrorMapper.credentialFailure(error), cause = error)
                            }
                        ProfileCredentials(session.sessionCookie, session.loginCookie)
                    }
                }
            }
            result.onSuccess {
                if (it.text.isNotBlank()) request.analytics.success("has_transcript" to true)
                else request.analytics.record("end", "failed", "has_transcript" to false, "reason_code" to "noSpeechDetected")
            }.onFailure(request.analytics::failure)
            val visibleFor = SystemClock.elapsedRealtime() - transcribingStartedAt
            if (visibleFor < VOICE_TRANSCRIBING_MINIMUM_MILLIS) {
                delay(VOICE_TRANSCRIBING_MINIMUM_MILLIS - visibleFor)
            }
            if (voicePhase != VoiceInputPhase.TRANSCRIBING || voiceRequest != request ||
                user?.ownerId != request.ownerId) {
                Log.d("LobsterRenderer", "Voice result ignored reason=stale_request request=${request.id} target=${request.target}")
                return@launch
            }
            if (request.target == VoiceTarget.HOME && composerDestination() != request.inputDestination) {
                cancelVoiceInput()
                return@launch
            }
            val currentDraft = when (request.target) {
                VoiceTarget.HOME -> composerDraft
                VoiceTarget.SESSION_DETAIL -> remoteDetailDraft
            }
            if (!VoiceDraftMerge.canApply(request.baseDraft, currentDraft)) {
                Log.d("LobsterRenderer", "Voice result ignored reason=draft_changed request=${request.id} target=${request.target}")
                cancelVoiceInput()
                return@launch
            }
            voiceRecognitionTimeoutJob?.cancel()
            voiceRecognitionTimeoutJob = null
            if (result.isFailure) voiceInput.cancel()
            voicePhase = VoiceInputPhase.IDLE
            voiceRequest = null
            Log.i("LobsterRenderer", "Voice recognition completed success=${result.isSuccess} target=${request.target} phase=IDLE")
            result.onSuccess { response ->
                if (response.text.isBlank()) { showVoiceFailure(MobileAsrException(MobileAsrFailure.NO_SPEECH_DETECTED)); return@onSuccess }
                when (request.target) {
                    VoiceTarget.HOME -> {
                        if (screen !in setOf(Screen.HOME, Screen.CLOUD_DETAIL)) return@onSuccess
                        composerDraft = VoiceDraftMerge.merge(request.baseDraft, response.text)
                        dictatedDraft = java.lang.ref.WeakReference(composerDraft)
                        dictatedDestination = inputDestination()
                        if (!inCloud) user?.let { owner ->
                            runCatching { remoteCommandStore.saveDraft(owner.userId, "__new__", draft) }
                        }
                        if (request.restoreFocus) homeVoiceEditFocusRequest += 1
                    }
                    VoiceTarget.SESSION_DETAIL -> {
                        if (screen != Screen.SESSION_DETAIL || selectedSession?.id != request.sessionId) return@onSuccess
                        updateRemoteDetailDraft(VoiceDraftMerge.merge(request.baseDraft, response.text))
                        dictatedDraft = java.lang.ref.WeakReference(remoteDetailDraft)
                        dictatedDestination = inputDestination()
                        if (request.restoreFocus) remoteDetailVoiceEditFocusRequest += 1
                    }
                }
            }.onFailure { error -> showVoiceFailure(error) }
        }
    }

    private fun cancelVoiceInput(exitVoiceMode: Boolean = false, userRelease: Boolean = false) {
        if (userRelease && voicePhase == VoiceInputPhase.RECORDING) voiceRequest?.analytics?.record("release", "cancel")
        voiceEntryGeneration++
        if (voicePhase != VoiceInputPhase.IDLE) {
            Log.d("LobsterRenderer", "Voice input cancelled request=${voiceRequest?.id} phase=$voicePhase exitMode=$exitVoiceMode")
        }
        voiceRequest?.analytics?.record("end", "cancelled")
        voiceErrorMessage = null
        if (mediaPermissionNotice == MediaPermissionNotice.MICROPHONE) mediaPermissionNotice = null
        voiceRecognitionTimeoutJob?.cancel()
        voiceRecognitionTimeoutJob = null
        voiceInputInstance?.cancel()
        voiceRequest = null
        voicePhase = VoiceInputPhase.IDLE
        if (exitVoiceMode) {
            composerInputMode.selectVoiceMode(false)
        }
    }

    private fun showVoiceFailure(error: Throwable? = null) {
        val failure = (error as? MobileAsrException)?.failure ?: MobileAsrFailure.SERVICE_UNAVAILABLE
        Log.i("LobsterRenderer", "Voice error dialog displayed failure=$failure phase=$voicePhase")
        if (failure == MobileAsrFailure.NO_SPEECH_DETECTED) {
            toast(t(failure.userMessage))
            return
        }
        // Store the source key so an application language change also updates an open dialog.
        if (failure == MobileAsrFailure.MICROPHONE_PERMISSION_DENIED) {
            voiceErrorMessage = null
            mediaPermissionNotice = MediaPermissionNotice.MICROPHONE
        } else {
            voiceErrorMessage = failure.userMessage
        }
    }

    private companion object {
        const val STATE_LOGIN_CONSENT = "explicitLoginConsent"
        const val VOICE_TRANSCRIBING_MINIMUM_MILLIS = 500L
        const val VOICE_RECOGNITION_TIMEOUT_MILLIS = 60_000L
    }

    private var draftSaveJob: Job? = null
    private var pendingDraftSave: Triple<String, String, String>? = null

    private fun cancelPendingDraftSave() {
        draftSaveJob?.cancel()
        draftSaveJob = null
        pendingDraftSave = null
    }

    private fun flushPendingDraftSave() {
        val pending = pendingDraftSave
        cancelPendingDraftSave()
        if (pending == null || !::remoteCommandStore.isInitialized || user?.userId != pending.first) return
        runCatching { remoteCommandStore.saveDraft(pending.first, pending.second, pending.third) }
    }

    private fun scheduleDraftSave(ownerId: String, sessionId: String, value: String, reportError: Boolean) {
        if (!::remoteCommandStore.isInitialized) return
        draftSaveJob?.cancel()
        pendingDraftSave = Triple(ownerId, sessionId, value)
        draftSaveJob = lifecycleScope.launch(Dispatchers.IO) {
            delay(250)
            val result = withContext(Dispatchers.Main) {
                if (user?.userId != ownerId) return@withContext null
                pendingDraftSave = null
                true
            } ?: return@launch
            val saved = runCatching { remoteCommandStore.saveDraft(ownerId, sessionId, value) { isActive } }
            if (result && reportError && saved.isFailure) {
                withContext(Dispatchers.Main) { remoteCommandError = "草稿保存失败，请稍后重试" }
            }
        }
    }

    private fun restoreDetailEditor(ownerId: String, sessionId: String) {
        val restored = remoteCommandStore.restore(ownerId, sessionId)
        if (remoteDetailDraft.isEmpty()) remoteDetailDraft = restored.draft.orEmpty()
        remotePendingSend = restored.pending
        remoteRestoreBlocked = restored.blocked
        remoteCommandStoreBlocked = restored.blocked
        remoteCommandError = null
        if (restored.blocked) return
        remotePendingSend?.takeIf { it.isFailure && it.statusVersion == "0" }?.let { legacy ->
            if (runCatching { remoteCommandStore.forgetIfCurrent(ownerId, legacy) }.getOrDefault(false)) {
                remotePendingSend = null
                if (remoteDetailDraft.isEmpty()) updateRemoteDetailDraft(legacy.text)
                remoteCommandError = RemoteCommandMessages.forLegacyLocalFailure(legacy.error)
            } else {
                remoteCommandStoreBlocked = true
                remoteCommandError = "命令记录清理失败，为避免重复发送已暂停续聊"
            }
        }
    }

    private fun persistCurrentRemoteDraft(reason: String) {
        cancelPendingDraftSave()
        if (!::remoteCommandStore.isInitialized) return
        val owner = user?.userId ?: return
        val sessionId = selectedSession?.id ?: return
        if (sessionId.startsWith("pending:") || remoteRestoreBlocked ||
            remoteCommandBusy && remoteDetailDraft.isEmpty()) return
        runCatching { remoteCommandStore.saveDraft(owner, sessionId, remoteDetailDraft) }
            .onFailure {
                remoteCommandError = "草稿保存失败，请稍后重试"
                Log.w("LobsterRenderer", "Draft persistence failed reason=$reason type=${it.javaClass.simpleName}")
            }
    }

    private fun updateRemoteDetailDraft(value: String) {
        if (remoteDetailDraft != value) cancelResend()
        remoteDetailDraft = value
        val ownerId = user?.userId ?: return
        val sessionId = selectedSession?.id ?: return
        if (sessionId.startsWith("pending:")) return
        if (!remoteRestoreBlocked) scheduleDraftSave(ownerId, sessionId, value, reportError = true)
    }

    private fun showRemoteConversationAlert(title: String, message: String, expectedSessionId: String? = selectedSession?.id) {
        val sessionId = expectedSessionId ?: return
        if (screen != Screen.SESSION_DETAIL || selectedSession?.id != sessionId) return
        remoteConversationAlert = RemoteConversationOperationNotice(sessionId,
            L10n.source(title, languageStore.language), L10n.source(message, languageStore.language))
    }

    @Composable
    private fun InputSyncNotice() {
        val color = MaterialTheme.colorScheme.onSurfaceVariant
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (inputSyncPaused) {
                Text(t("会话暂未同步，可尝试发送"), Modifier.weight(1f), color = color, style = LobsterTypography.Caption)
                Text(t("重新同步"), Modifier.clickable { inputConflict?.let(::syncRejectedInput) },
                    color = color, style = LobsterTypography.Caption)
            } else {
                LobsterActivityIndicator()
                Text(t(if (resendJob == null) "会话正在同步，可继续发送" else "正在同步，完成后发送…"),
                    color = color, style = LobsterTypography.Caption)
            }
        }
    }

    private fun cancelResend() {
        resendJob?.cancel()
        resendJob = null
    }

    private fun pauseInputSync() {
        cancelResend()
        inputSyncJob?.cancel()
        inputSyncJob = null
        inputSyncPaused = inputConflict != null
    }

    private fun syncRejectedInput(conflict: RemoteInputConflict) {
        if (!conflict.matches(selectedSession)) return
        pauseInputSync()
        if (conflict.resolvedBy(selectedSession)) {
            inputConflict = null
            return
        }
        inputConflict = conflict
        inputSyncPaused = true
        if (screen != Screen.SESSION_DETAIL || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        inputSyncPaused = false
        inputSyncJob = lifecycleScope.launch {
            fetchRemoteMessages(silent = true)
            for (wait in RemoteInputConflict.retryDelays) {
                delay(wait)
                if (inputConflict != conflict || !conflict.matches(selectedSession)) return@launch
                if (networkAvailable) fetchRemoteMessages(silent = true)
            }
            inputSyncPaused = true
        }
    }

    private fun refreshBeforeResend(conflict: RemoteInputConflict) {
        val client = remoteClient ?: return
        val connection = client.connectionEpoch
        val draft = remoteDetailDraft
        val files = remoteDetailAttachments.map { it.id }
        val epoch = remoteDetailEpoch
        val owner = user?.userId
        syncRejectedInput(conflict)
        val job = lifecycleScope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            val ready = kotlinx.coroutines.withTimeoutOrNull(RemoteInputConflict.SEND_TIMEOUT_MS) {
                snapshotFlow { inputConflict == null || remoteDetailAttachments.map { it.id } != files }.first { it }
            }
            resendJob = null
            if (client !== remoteClient || client.connectionEpoch != connection ||
                epoch != remoteDetailEpoch || owner != user?.userId || screen != Screen.SESSION_DETAIL ||
                !conflict.matches(selectedSession) || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) ||
                draft != remoteDetailDraft || files != remoteDetailAttachments.map { it.id }) return@launch
            if (ready == null) toast(t("消息未发送，草稿已保留，请稍后重试。"))
            else if (inputConflict == null && conflict.resolvedBy(selectedSession)) sendRemoteCurrentMessage()
        }
        resendJob = job
        job.start()
    }

    private fun sendRemoteCurrentMessage() {
        if (resendJob != null) return
        inputConflict?.takeIf { it.matches(selectedSession) }?.let {
            refreshBeforeResend(it)
            return
        }
        val analytics = beginSubmit("conversation", "continue", remoteDetailDraft, remoteDetailAttachments.size)
        val commandStore = remoteCommandStore
        val session = selectedSession ?: return analytics.blocked("target_changed")
        if (remoteOptimisticCreate?.sessionId == session.id) return analytics.blocked("busy")
        if (remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }?.isSyncOnly == true) {
            toast(t("若要发送任务，请在电脑端开启“允许手机连接此电脑”。"))
            return analytics.blocked("sync_only")
        }
        // Voice results arrive asynchronously; recheck connectivity before attempting a send.
        if (!networkAvailable) {
            Log.d("LobsterRenderer", "Composer send blocked reason=network_unavailable draft_retained=true")
            toast("网络不可用，草稿已保留")
            return analytics.blocked("network_offline")
        }
        if ((remoteDetailStaleSessionId == session.id || !hasCurrentRemoteReadBaseline()) || remoteControlStateStale) {
            toast("正在恢复会话连接，请稍后重试")
            return analytics.blocked("connection_stale")
        }
        val ownerId = user?.userId ?: return analytics.blocked("login_required")
        val client = remoteClient ?: return analytics.blocked("unavailable")
        if (remoteCommandStoreBlocked) return analytics.blocked("busy")
        val currentRun = currentRemoteRun(session)
        val executionDevice = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }
        val reason = RemoteSendPolicy.unavailableReason(session,
            executionDevice, client.controlCapabilities, remotePendingSend, currentRun?.status)
            ?: if (!client.hasServerClock) "正在同步服务器时间" else null
        if (reason != null || remoteCommandBusy) {
            toast(reason ?: "正在提交，请稍候")
            return analytics.blocked(when {
                remoteCommandBusy || remotePendingSend != null -> "busy"
                executionDevice == null -> "no_device"
                !executionDevice.isOnline -> "device_offline"
                else -> "unavailable"
            })
        }
        val text = remoteDetailDraft.trim()
        val submittedAttachments = remoteDetailAttachments.toList()
        if (text.isEmpty() && submittedAttachments.isEmpty()) return analytics.blocked("empty_input")
        val capabilities = client.controlCapabilities ?: return analytics.blocked("unavailable")
        val input = remoteDetailMetadata?.input
        val usesV2 = RemoteSendPolicy.usesMessageInputV2(capabilities, input)
        val device = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId }
        val supportsAttachments = usesV2 && input?.fileUpload == true && capabilities.fileUpload &&
            device != null && "input_attachments_v1" in device.capabilities &&
            "input_attachments_v1" in input.capabilities && "input_attachments_v1" in capabilities.capabilities
        if (submittedAttachments.isNotEmpty() && !supportsAttachments) {
            showRemoteConversationAlert("消息未发送", if (usesV2) "当前环境尚未开启附件上传，请保留附件稍后重试。"
                else "当前电脑仅支持旧版文本输入，无法发送附件。")
            return analytics.blocked("attachments_unavailable")
        }
        if (submittedAttachments.isNotEmpty() && input != null && submittedAttachments.size > input.maxAttachments) {
            showRemoteConversationAlert("消息未发送", "当前电脑最多允许选择 ${input.maxAttachments} 个附件。")
            return analytics.blocked("count_limit")
        }
        val selection = try {
            RemoteInputModelSelection.preparation(selectedDetailModelKey, false, selectedDetailThinking,
                remoteDetailMetadata?.models.orEmpty())
        } catch (error: IllegalArgumentException) {
            showRemoteConversationAlert("消息未发送", error.message.orEmpty())
            refreshRemoteDetailMetadata()
            return analytics.blocked("model_unavailable")
        }
        val selectedModel = selection.model
        val submittedThinking = selection.thinking
        val effectiveModel = selectedModel ?: RemoteInputModelSelection.effectiveSessionModel(
            session.inputModel, remoteDetailMetadata?.models.orEmpty())
        if (submittedAttachments.any { it.isImage } && effectiveModel != null && !effectiveModel.supportsImage) {
            showRemoteConversationAlert("消息未发送", "${effectiveModel.displayName} 不支持图片输入，请更换为标有“可读图”的模型或移除图片。")
            return analytics.blocked("file_type")
        }
        val limit = if (usesV2) input?.maxTextBytes ?: 0 else capabilities.maxTextBytes
        if (text.toByteArray(Charsets.UTF_8).size > limit) {
            showRemoteConversationAlert("消息未发送", "输入内容过长，请精简后重试。")
            return analytics.blocked("input_limit")
        }
        val version = session.controlVersion ?: return analytics.blocked("target_changed")
        val submittedDraft = remoteDetailDraft
        val commandId = UUID.randomUUID().toString().lowercase()
        flushPendingDraftSave()
        if (runCatching { commandStore.saveDraft(ownerId, session.id, submittedDraft, commandId) }.isFailure) {
            showRemoteConversationAlert("消息未发送", "草稿保存失败，请稍后重试")
            return analytics.blocked("draft_save_failed")
        }
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
        analytics.record("dispatch", "started")
        val submittedAttachmentIds = submittedAttachments.map { it.id }.toSet()
        val epoch = remoteDetailEpoch
        val commandGeneration = ++remoteCommandGeneration
        val attribution = AndroidAttribution.taskAttribution(this, user?.ownerId)
        remoteCommandBusy = true
        remoteCommandError = null
        remoteDetailSubmissionStatus = when {
            !usesV2 -> null
            submittedAttachments.isEmpty() -> "正在准备输入"
            else -> "上传附件 0%"
        }
        remoteOptimisticContinuation = RemoteOptimisticContinuation(
            sessionId = session.id,
            text = text,
            attachmentIds = submittedAttachmentIds,
            baselineUserMessageIds = remoteMessages.filter { !it.isReference && it.role == "user" }.mapTo(mutableSetOf()) { it.id },
            baselineResponseMessageIds = remoteMessages.filter { !it.isReference && it.role != "user" }.mapTo(mutableSetOf()) { it.id },
            baselineRunId = session.runId,
            baselineDisplayOrdinal = RemoteOptimisticContinuation.latestOrdinal(remoteMessages),
        )
        // Keep the saved draft for recovery while the optimistic message is visible.
        remoteDetailDraft = ""
        val preparationId = UUID.randomUUID().toString().lowercase()
        if (usesV2) detailModelDraftSubmission.begin(
            session.id, preparationId, session.inputVersion ?: "0", selectedModel?.ref, submittedThinking,
        )
        val preparationStarted = CompletableDeferred<Unit>()
        val preparationFinished = AtomicBoolean(false)
        val preparationWait = RemotePreparationWait(preparationId)
        val preparationTimeoutMessage = L10n.source("电脑准备输入超时，草稿已保留，请稍后重试。")
        val preparationTimeoutJob = if (usesV2) lifecycleScope.launch {
            preparationStarted.await()
            while (true) {
                val remaining = preparationWait.remainingMillis()
                if (remaining <= 0) break
                delay(remaining)
            }
            if (preparationFinished.compareAndSet(false, true) &&
                commandGeneration == remoteCommandGeneration && epoch == remoteDetailEpoch &&
                selectedSession?.id == session.id) {
                remoteCommandGeneration++
                remoteCommandBusy = false
                remoteDetailSubmissionStatus = null
                remoteOptimisticContinuation = null
                if (remoteDetailDraft.isEmpty()) updateRemoteDetailDraft(submittedDraft)
                showRemoteConversationAlert("消息未发送", preparationTimeoutMessage)
                // Local timeout is not a terminal server result. Preserve the
                // original preparation for explicit recovery instead of cancelling it.
            }
        } else null
        lifecycleScope.launch {
            var pending: RemotePendingSend? = null
            var rejectedVersion = false
            val result = runCatching { withContext(Dispatchers.IO) {
                val body = if (usesV2) {
                    val draftId = UUID.randomUUID().toString().lowercase()
                    val uploaded = RemoteDraftFile.withUploadFiles(submittedAttachments.mapNotNull { it.draftFile }) {
                        val uploads = submittedAttachments.map(::stageHomeAttachment)
                        client.uploadInputs(
                            session.deviceId, draftId, uploads, purpose = "send_message",
                            sessionId = session.id, fixedText = text,
                        ) { completed, total ->
                            if (total > 0) runOnUiThread {
                                if (commandGeneration == remoteCommandGeneration &&
                                    epoch == remoteDetailEpoch && selectedSession?.id == session.id) {
                                    remoteDetailSubmissionStatus = "上传附件 ${minOf(100, (completed * 100 / total).toInt())}%"
                                }
                            }
                        }
                    }
                    runOnUiThread {
                        if (commandGeneration == remoteCommandGeneration &&
                            epoch == remoteDetailEpoch && selectedSession?.id == session.id) {
                            remoteDetailSubmissionStatus = "正在准备输入"
                        }
                    }
                    preparationWait.start()
                    preparationStarted.complete(Unit)
                    var receipt = client.createMessagePreparation(
                        session.deviceId, session, text, selectedModel, submittedThinking,
                        draftId, uploaded, preparationId, onReceipt = preparationWait::update,
                    )
                    runOnUiThread {
                        if (commandGeneration == remoteCommandGeneration &&
                            epoch == remoteDetailEpoch && selectedSession?.id == session.id) {
                            remoteDetailSubmissionStatus = if (receipt.status == "ready") null else "正在准备输入"
                        }
                    }
                    while (receipt.status != "ready" &&
                        receipt.status !in setOf("failed", "cancelled", "expired", "invalidated", "bound")) {
                        check(!preparationFinished.get()) { preparationTimeoutMessage }
                        Thread.sleep(1_000)
                        receipt = client.preparation(receipt.id, onReceipt = preparationWait::update)
                        val currentStatus = receipt.status
                        runOnUiThread {
                            if (commandGeneration == remoteCommandGeneration &&
                                epoch == remoteDetailEpoch && selectedSession?.id == session.id) {
                                remoteDetailSubmissionStatus = if (currentStatus == "ready") null else "正在准备输入"
                            }
                        }
                    }
                    check(preparationFinished.compareAndSet(false, true)) { preparationTimeoutMessage }
                    rejectedVersion = receipt.status != "ready" && receipt.reason == RemoteInputConflict.REASON
                    if (receipt.status != "ready" && RemoteInputConflict.refreshCatalog(null, receipt.reason))
                        throw RemoteCatalogChanged(RemoteInputPreparationFailure.message(receipt.reason))
                    check(receipt.status == "ready" && !receipt.inputDigest.isNullOrBlank()) {
                        RemoteInputPreparationFailure.message(receipt.reason)
                    }
                    client.preparedMessageRequest(session, receipt, commandId)
                } else JSONObject().apply {
                    put("commandId", commandId)
                    put("type", "send_message")
                    put("deviceId", session.deviceId)
                    put("sessionId", session.id)
                    put("expectedControlVersion", version)
                    put("expiresAt", client.sendExpiration())
                    put("payload", JSONObject().put("text", text))
                }
                check(commandGeneration == remoteCommandGeneration && epoch == remoteDetailEpoch) {
                    "会话已切换，草稿已保留。"
                }
                val send = RemotePendingSend(body.getString("commandId"), session.id, text, body.toString(),
                    scope = checkNotNull(client.commandScope))
                    .withUserSubmission(attribution)
                send.postTracked({ commandStore.recordRejection(ownerId, send, it) }) {
                    commandStore.beginContinuation(ownerId, send, session)
                    pending = send
                    analytics.record("local_result", "accepted", "command_id" to send.id)
                    client.finishInputRecoveryForCommand(send.id)
                    withContext(Dispatchers.Main) {
                        if (commandGeneration == remoteCommandGeneration &&
                            epoch == remoteDetailEpoch && selectedSession?.id == session.id) {
                            detailDraftSubmission.bind(send.id, submittedAttachmentIds)
                            detailModelDraftSubmission.bind(preparationId, send.id)
                            remoteOptimisticContinuation = remoteOptimisticContinuation?.copy(commandId = send.id)
                            remotePendingSend = send
                            reconcileDetailModelDraft()
                            remoteDetailSubmissionStatus = null
                        }
                    }
                    client.settingsConversation.navigate(session.deviceId, session.agentId ?: "main", session.id)
                    client.sendMessage(body, attribution).also {
                        commandStore.recordReceipt(ownerId, send, it)
                        analytics.commandResult(Result.success(it))
                    }
                }
            } }
            result.exceptionOrNull()?.let(analytics::failure)
            preparationTimeoutJob?.cancel()
            if (commandGeneration != remoteCommandGeneration || user?.userId != ownerId ||
                epoch != remoteDetailEpoch || selectedSession?.id != session.id) return@launch
            remoteCommandBusy = false
            remoteDetailSubmissionStatus = null
            result.onSuccess { command ->
                pending?.let { applyRemoteCommandResult(ownerId, it, command) }
            }
                .onFailure { failure ->
                    remoteOptimisticContinuation = null
                    // After journal commit a lost response is ambiguous. Only an explicit rejection restores the text.
                    if (pending == null && remoteDetailDraft.isEmpty()) updateRemoteDetailDraft(submittedDraft)
                    if (RemoteInputConflict.refreshCatalog(failure)) refreshRemoteDetailMetadata()
                    val savedPending = pending
                    val conflict = rejectedVersion || failure is RemoteApiException &&
                        (failure.code == RemoteInputConflict.CODE || failure.reason == RemoteInputConflict.REASON)
                    if (savedPending == null && conflict) {
                        syncRejectedInput(RemoteInputConflict.from(session))
                    } else if (savedPending == null) {
                        showRemoteConversationAlert("消息未发送", if (failure is RemoteApiException)
                            RemoteCommandMessages.forError(failure) else failure.message ?: "消息未发送，请检查附件和输入设置后重试。")
                    } else if (failure is RemoteApiException && failure.httpStatus in 400..499 &&
                        !RemoteCommandSubmissionPolicy.shouldReconcile(failure)) {
                        rejectRemotePending(ownerId, savedPending, RemoteCommandMessages.forError(failure), conflict)
                        if (epoch == remoteDetailEpoch && selectedSession?.id == session.id &&
                            failure.code in setOf(47004, 47005, 47007, 47014)) refreshRemoteMessages()
                    } else {
                        remoteCommandError = "提交结果尚未确认，正在查询原命令"
                        reconcileRemotePendingSend()
                    }
                }
        }
    }

    private fun currentRemoteRun(session: RemoteSessionSummary): RemoteControllableRun? =
        RemoteRunControlResolver.currentRun(session, remotePendingSend,
            remoteOptimisticCreate?.takeIf { it.sessionId == session.id }?.runId)

    private fun cancelRemoteCurrentRun() = cancelRemoteCurrentRun(null)

    private fun cancelRemoteCurrentRun(question: RemoteQuestion?) {
        val session = selectedSession ?: return
        if ((remoteDetailStaleSessionId == session.id || !hasCurrentRemoteReadBaseline()) || remoteControlStateStale) return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val device = remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId } ?: return
        val run = currentRemoteRun(session) ?: return
        if (question != null && (question !in remoteQuestions || remoteQuestionBusyId != null ||
            !questionControlReady(session) || !RemoteQuestionPolicy.expiredForStop(question, run.id, decisionNow()))) return
        if (remoteStopRequests[session.id to run.id]?.blocksRetry(run.status) == true ||
            !networkAvailable || remoteCommandBusy || !RemoteCancellationPolicy.canRequestStop(run.status, question != null) ||
            !device.hasControlAccess || "run.cancel" !in device.capabilities) return
        val commandId = UUID.randomUUID().toString().lowercase()
        val request = runCatching { JSONObject().apply {
            put("commandId", commandId)
            put("type", "cancel_run")
            put("deviceId", session.deviceId)
            put("sessionId", session.id)
            put("expiresAt", client.sendExpiration(30))
            RemoteCancellationPolicy.controlVersion(client.controlCapabilities?.capabilities.orEmpty(), session.controlVersion)?.let {
                put("expectedControlVersion", it)
            }
            put("payload", JSONObject().put("runId", run.id))
        } }.getOrElse {
            remoteCommandError = it.message ?: "停止请求创建失败，请稍后重试"
            return
        }
        LobsterHaptics.play(window.decorView, LobsterHaptics.Event.PrimaryAction)
        val analytics = AppAnalytics.begin(RLogAction.COMMAND, "operation" to "stop", "command_id" to commandId, "command_type" to "cancel_run")
        val epoch = remoteDetailEpoch
        val connectionEpoch = client.connectionEpoch
        // A newly authoritative run supersedes any settled stop record for this session.
        remoteStopRequests.keys.filter { it.first == session.id && it.second != run.id }
            .forEach(remoteStopRequests::remove)
        remoteStopRequests[session.id to run.id] = RemoteStopRequest(commandId)
        Log.i("LobsterRenderer", "Stop requested command=${commandId.take(8)} session=${session.id.take(8)} run=${run.id.take(8)} protocol=${if (request.has("expectedControlVersion")) "v4" else "v1"}")
        lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    RemoteStopRetryPolicy.send(
                        send = { client.sendMessage(request) },
                        isCurrentConnection = { withContext(Dispatchers.Main) {
                            user?.userId == ownerId && remoteClient === client && client.connectionEpoch == connectionEpoch
                        } },
                        onRetry = { attempt, wait -> Log.i("LobsterRenderer",
                            "Stop waiting for run command=${commandId.take(8)} run=${run.id.take(8)} attempt=$attempt delay_ms=$wait") },
                    )
                }.recoverCatching { original ->
                    if (original is kotlinx.coroutines.CancellationException) throw original
                    var resolved: RemoteCommandResult? = null
                    repeat(3) {
                        if (resolved == null) {
                            delay(500)
                            if (!withContext(Dispatchers.Main) {
                                user?.userId == ownerId && remoteClient === client && client.connectionEpoch == connectionEpoch
                            }) throw kotlinx.coroutines.CancellationException("Stop connection changed")
                            resolved = runCatching { client.command(commandId) }.getOrNull()
                        }
                    }
                    resolved ?: throw original
                }
            }
            analytics.commandResult(result)
            val requestKey = session.id to run.id
            val isCurrentRequest = remoteStopRequests[requestKey]?.commandId == commandId
            val isCurrentConnection = user?.userId == ownerId && remoteClient === client &&
                client.connectionEpoch == connectionEpoch
            if (isCurrentRequest) {
                val command = result.getOrNull()
                if (isCurrentConnection && command != null && command.status !in setOf("rejected", "expired")) {
                    remoteStopRequests[requestKey] = RemoteStopRequest(commandId, command.status)
                } else remoteStopRequests.remove(requestKey)
            }
            val stopError = result.exceptionOrNull()
            Log.i("LobsterRenderer", "Stop result command=${commandId.take(8)} session=${session.id.take(8)} run=${run.id.take(8)} status=${result.getOrNull()?.status ?: "failed"} code=${(stopError as? RemoteApiException)?.code} visible=${epoch == remoteDetailEpoch && selectedSession?.id == session.id}")
            if (epoch != remoteDetailEpoch || selectedSession?.id != session.id ||
                !isCurrentRequest || !isCurrentConnection) return@launch
            if (result.exceptionOrNull() is kotlinx.coroutines.CancellationException) {
                fetchRemoteMessages(silent = true)
                return@launch
            }
            result.onSuccess { command ->
                if (command.status in setOf("rejected", "expired")) {
                    remoteCommandError = command.error ?: "当前任务未能停止，请稍后重试"
                } else {
                    // A delayed acknowledgement must not roll back a completed run or
                    // overwrite the next run in this same session.
                    val currentRun = selectedSession?.let {
                        currentRemoteRun(it)
                    }
                    if (currentRun?.id == run.id && currentRun.status in setOf("queued", "running")) {
                        selectedSession = selectedSession?.copy(runId = run.id, runStatus = "cancelling")
                    }
                    fetchRemoteMessages(silent = true)
                }
            }.onFailure {
                remoteCommandError = if (RemoteStopRetryPolicy.isUnknownRun(it))
                    "暂未能停止任务，正在刷新状态，请稍后重试。"
                    else it.message ?: "停止结果尚未确认，请刷新会话状态"
                fetchRemoteMessages(silent = true)
            }
        }
    }

    private fun reconcileRemotePendingSend() {
        val pending = remotePendingSend ?: return
        if (!pending.needsReceipt || pending.isPosting || remoteCommandBusy || remoteCommandCheck != null ||
            remoteCommandStoreBlocked) return
        if (pending.scope != null && pending.scope != remoteClient?.commandScope) {
            remoteCommandError = "远程连接已变化，原命令等待核对。"
            return
        }
        val commandStore = remoteCommandStore
        val ownerId = user?.userId ?: return
        val client = remoteClient ?: return
        val epoch = remoteDetailEpoch
        val check = Any()
        remoteCommandCheck = check
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.command(pending.id).also { commandStore.recordReceipt(ownerId, pending, it) }
            } }
            if (remoteCommandCheck !== check) return@launch
            remoteCommandCheck = null
            if (ownerId != user?.userId || epoch != remoteDetailEpoch || commandStore !== remoteCommandStore ||
                client !== remoteClient || selectedSession?.id != pending.sessionId ||
                remotePendingSend?.id != pending.id) return@launch
            result.onSuccess { applyRemoteCommandResult(ownerId, pending, it) }
                .onFailure { failure ->
                    if (RemoteCommandSubmissionPolicy.isMissing(failure)) {
                        // The detail may have been reopened while the original POST was still in flight.
                        val stored = runCatching { commandStore.loadPending(ownerId, pending.sessionId) }.getOrNull()
                        if (stored == null || !pending.sameRequest(stored) || pending.isPosting) return@onFailure
                        if (stored.isFailure) {
                            rejectRemotePending(ownerId, stored, RemoteCommandMessages.forLegacyLocalFailure(stored.error))
                            return@onFailure
                        }
                        if (stored != pending) {
                            applyRemoteCommandResult(ownerId, pending, stored.receipt())
                            if (!stored.needsReceipt) return@onFailure
                        }
                        remoteCommandError = "命令状态暂不可查，保留原请求继续核对"
                    } else remoteCommandError = if (failure is RemoteApiException)
                        RemoteCommandMessages.forError(failure)
                    else "命令状态暂不可查，保留原请求继续核对"
                }
        }
    }

    private fun rejectRemotePending(ownerId: String, pending: RemotePendingSend, reason: String, versionConflict: Boolean = false) {
        if (runCatching {
                val stored = remoteCommandStore.loadPending(ownerId, pending.sessionId) ?: return
                if (!stored.isFailure || !pending.sameRequest(stored) ||
                    !remoteCommandStore.forgetIfCurrent(ownerId, stored)) return
            }.isFailure) {
            remoteCommandStoreBlocked = true
            remoteCommandError = "命令状态保存失败，为避免重复发送已暂停续聊"
            return
        }
        if (user?.userId == ownerId && selectedSession?.id == pending.sessionId &&
            remotePendingSend?.id == pending.id) {
            detailDraftSubmission.clear()
            if (remoteOptimisticContinuation?.commandId == pending.id) remoteOptimisticContinuation = null
            detailModelDraftSubmission.observe(pending.id, "rejected")
            remotePendingSend = null
            if (remoteDetailDraft.isEmpty()) updateRemoteDetailDraft(pending.text)
            val conflict = if (versionConflict) RemoteInputConflict.from(pending) else null
            if (conflict != null) syncRejectedInput(conflict)
            else showRemoteConversationAlert("消息未发送", reason)
        }
    }

    private fun matchingRemoteContinuation(session: RemoteSessionSummary): RemoteOptimisticContinuation? {
        val optimistic = remoteOptimisticContinuation?.takeIf { it.sessionId == session.id } ?: return null
        val pending = remotePendingSend?.takeIf {
            it.sessionId == session.id && optimistic.commandId == it.id
        } ?: return optimistic
        return optimistic.copy(commandId = pending.id, runId = pending.runId ?: optimistic.runId)
    }

    private fun reconcileRemoteContinuation(session: RemoteSessionSummary) {
        val optimistic = matchingRemoteContinuation(session) ?: return
        val resolved = optimistic.copy(runId = optimistic.effectiveRunId(remoteMessages))
        if (remoteOptimisticContinuation != resolved) remoteOptimisticContinuation = resolved
        if (!resolved.canRetire(session, remoteMessages)) return
        Log.i("LobsterRenderer", "Continuation placeholder cleared session=${session.id.take(8)} reason=projected_turn")
        remoteOptimisticContinuation = null
    }

    private fun reconcileDetailModelDraft() {
        val session = selectedSession ?: return
        val userCommandIds = remoteMessages.filter { it.role == "user" }.mapNotNull { it.commandId }.toSet()
        if (detailModelDraftSubmission.consumeIfSynced(session.id, session.inputVersion, session.inputModel, userCommandIds)) {
            selectedDetailModelKey = "__keep_session__"
            selectedDetailThinking = null
        }
    }

    private fun applyRemoteCommandResult(ownerId: String, pending: RemotePendingSend, result: RemoteCommandResult) {
        val updated = runCatching { remoteCommandStore.loadPending(ownerId, pending.sessionId) }.getOrElse {
            remoteCommandStoreBlocked = true
            remoteCommandError = "命令状态保存失败，为避免重复发送已暂停续聊"
            return
        }
        val previous = remotePendingSend ?: return
        if (updated == null || !pending.sameRequest(updated) || user?.userId != ownerId ||
            selectedSession?.id != pending.sessionId || previous.id != pending.id) return
        remotePendingSend = updated
        releaseConfirmedAttachments(updated)
        detailModelDraftSubmission.observe(updated.id, updated.status)
        reconcileDetailModelDraft()
        if (remoteOptimisticContinuation?.commandId == updated.id) {
            remoteOptimisticContinuation = remoteOptimisticContinuation?.copy(
                commandId = updated.id,
                runId = updated.runId ?: remoteOptimisticContinuation?.runId,
            )
        }
        when {
            updated.isFailure -> {
                remoteOptimisticContinuation = null
                if (remoteDetailDraft.isEmpty()) updateRemoteDetailDraft(updated.text)
                remoteCommandError = null
                if (RemoteConversationNoticePolicy.isNewFailure(pending, updated)) {
                    if (result.catalogConflict) refreshRemoteDetailMetadata()
                    val conflict = if (result.inputVersionConflict) RemoteInputConflict.from(pending) else null
                    if (conflict != null) syncRejectedInput(conflict)
                    else showRemoteConversationAlert("消息未发送", remotePendingLabel(updated))
                }
            }
            updated.status in setOf("accepted", "received", "applied") -> {
                remoteCommandError = null
                if (updated.status == "applied") refreshAfterApplied(ownerId, previous, updated)
            }
            else -> remoteCommandError = null
        }
    }

    private fun refreshAfterApplied(ownerId: String, previous: RemotePendingSend, updated: RemotePendingSend) {
        val client = remoteClient ?: return
        val device = selectedSession?.deviceId ?: return
        val key = RemoteSnapshotRetryCoordinator.Key(ownerId, updated.sessionId, remoteDetailEpoch, client.connectionEpoch)
        val connectivity = connectivityRevision
        val id = updated.id
        val scope = updated.scope
        fun current() = screen == Screen.SESSION_DETAIL && networkAvailable && remoteSyncEnabled &&
            remoteClient === client && client.connectionEpoch == key.connectionEpoch && connectivityRevision == connectivity &&
            user?.userId == key.ownerId && remoteDetailEpoch == key.detailEpoch && selectedSession?.id == key.sessionId &&
            selectedSession?.deviceId == device && remotePendingSend?.id == id && (scope == null || scope == client.commandScope)
        val refresh = snapshotRetry.appliedRefresh(key, previous, updated, ::current) ?: return
        if (!refresh()) return
        // Polling can receive the receipt while an older head or history read still owns the slot.
        if (messageReadInFlight) {
            queuedAppliedRefresh = refresh
            scheduleRemoteRealtimeRefresh()
        } else fetchRemoteMessages(silent = true)
    }

    private fun remotePendingLabel(pending: RemotePendingSend): String = when (pending.status) {
        "submitting" -> "正在提交"
        "accepted" -> "等待电脑接收"
        "received" -> "电脑已接收"
        "applied" -> "命令已应用，等待任务状态更新"
        "reconciling" -> "结果待核对"
        "rejected" -> pending.error?.trim()?.takeIf(String::isNotEmpty)?.let { "$it，草稿已保留" }
            ?: "未能执行，草稿已保留"
        "expired" -> "命令已过期，草稿已保留"
        else -> "正在核对发送状态"
    }

    private fun refreshRemoteMessages() {
        if (selectedSession?.id?.startsWith("pending:") == true) return
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.retry()
        remoteHistoryPagination.requestRecheck()
        snapshotRetry.resetPartial()
        // A missing/expired remote credential cannot be repaired by repeating read-view.
        if (remoteClient?.isReady != true || remoteMessagesNeedAuthentication) {
            if (remoteSessionsLoading) return
            Log.i("LobsterRenderer", "Message retry restoring remote authentication")
            refreshRemoteSessions(forceAuthentication = true)
        } else fetchRemoteMessages(silent = false)
    }

    private var storageContentEpoch = 0
    private var storageConversationCleared = false
    private var storageCleaning by mutableStateOf(false)

    private fun fetchRemoteMessages(silent: Boolean) {
        if (storageCleaning || (storageConversationCleared && screen != Screen.SESSION_DETAIL)) return
        storageConversationCleared = false
        val session = selectedSession ?: return
        if (session.id.startsWith("pending:")) return
        val client = remoteClient ?: run { remoteMessagesError = "请先刷新远程会话"; return }
        val ownerId = user?.userId ?: return
        val retryKey = RemoteSnapshotRetryCoordinator.Key(ownerId, session.id, remoteDetailEpoch, client.connectionEpoch)
        if (snapshotRetry.isWaiting(retryKey)) {
            Log.d("LobsterRenderer", "Snapshot retry coalesced")
            return
        }
        if (messageReadInFlight) return
        if (silent && snapshotRetry.requiresManualRetry(retryKey)) return
        if (!silent) snapshotRetry.resetRateLimit()
        queuedAppliedRefresh = null
        val generation = ++remoteMessageGeneration
        val subscriptionToken = remoteRealtime.snapshotToken()
        val expectedConnectivityRevision = connectivityRevision
        val connectionEpoch = client.connectionEpoch
        val deviceSnapshot = remoteSnapshot
        val resumeHistory = !hasCurrentRemoteReadBaseline()
        val needsDevices = resumeHistory || !silent || remoteControlStateStale || deviceSnapshot?.items?.none {
            it.id == session.deviceId && it.hasReadAccess && it.isOnline
        } != false
        val stopKey = currentRemoteRun(session)?.let { session.id to it.id }
        val stopRequest = stopKey?.let(remoteStopRequests::get)?.takeIf { it.needsConfirmation }
        val createRequest = remoteOptimisticCreate?.takeIf { it.sessionId == session.id && it.commandStatus != "applied" }
        if (silent && hasCurrentRemoteReadBaseline() && remoteMessages.isNotEmpty()) backgroundMessageGeneration = generation
        else remoteMessagesLoading = true
        if (!silent) remoteMessagesError = null
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                val readView = client.readView(session.id, session.deviceId)
                var page = readView.page
                if (readView.state.decisionsReady) {
                    if (readView.approvalsNextCursor != null || page.questionsNextCursor != null ||
                        needsDevices && page.items.isNotEmpty() && !silent) {
                        // Publish the verified messages without committing incomplete decisions or advancing the cursor.
                        withContext(Dispatchers.Main.immediate) {
                            if (generation == remoteMessageGeneration && user?.userId == ownerId &&
                                screen == Screen.SESSION_DETAIL && selectedSession?.id == session.id &&
                                remoteClient === client && client.connectionEpoch == connectionEpoch &&
                                client.readRouteGeneration == readView.routeGeneration &&
                                connectivityRevision == expectedConnectivityRevision &&
                                remoteHistoryPagination.acceptHead(readView.page, readView.version)) {
                                decisionReadySessionId = null
                                remoteDetailStaleSessionId = session.id
                                remotePartialReadSessionId = session.id
                                displayedReadSeq = null
                                partialReadReply = null
                                // Check overlap before provisional rows can make a gap appear continuous.
                                val sameBaseline = hasCurrentRemoteReadBaseline() && !remoteHistoryPagination.changed(readView.version)
                                remoteHistoryLoaded = !readView.isPartial && sameBaseline &&
                                    RemoteMessageMerge.hasContinuousHistory(remoteMessages, readView.page, remoteHistoryLoaded)
                                remoteMessages = RemoteMessageMerge.readView(if (sameBaseline) remoteMessages else emptyList(), readView.page)
                            }
                        }
                    }
                    var approvalsCursor = readView.approvalsNextCursor
                    val seenApprovalCursors = mutableSetOf<String>()
                    var pages = 0
                    while (approvalsCursor != null && pages < 20) {
                        val cursor = checkNotNull(approvalsCursor)
                        check(seenApprovalCursors.add(cursor)) { "审批分页游标重复" }
                        val next = client.readView(session.id, session.deviceId, approvalsCursor = cursor, expectedReadGeneration = readView.routeGeneration)
                        check(readView.acceptsDecisionPage(next)) { "审批状态正在同步，请稍后重试" }
                        page = page.copy(approvals = RemoteApprovalPolicy.merge(page.approvals, next.page.approvals))
                        approvalsCursor = next.approvalsNextCursor
                        pages++
                    }
                    check(approvalsCursor == null) { "审批分页过多，请稍后重试" }

                    val seenQuestionCursors = mutableSetOf<String>()
                    var questionsCursor = page.questionsNextCursor
                    pages = 0
                    while (questionsCursor != null && pages < 20) {
                        val cursor = checkNotNull(questionsCursor)
                        check(seenQuestionCursors.add(cursor)) { "问题分页游标重复" }
                        val next = client.readView(session.id, session.deviceId, questionsCursor = cursor, expectedReadGeneration = readView.routeGeneration)
                        check(readView.acceptsDecisionPage(next)) { "问题状态正在同步，请稍后重试" }
                        page = page.copy(questions = RemoteQuestionPolicy.merge(page.questions, next.page.questions))
                        questionsCursor = next.page.questionsNextCursor
                        pages++
                    }
                    check(questionsCursor == null) { "问题分页过多，请稍后重试" }
                    page = page.copy(questionsNextCursor = null)
                }
                // Device state is a separate projection. A session snapshot must not leave an old
                // offline value cached after the desktop reconnects.
                val stopResult = stopRequest?.let { request ->
                    runCatching { client.command(request.commandId) }.onFailure {
                        Log.i("LobsterRenderer", "Stop confirmation pending command=${request.commandId.take(8)} type=${it.javaClass.simpleName}")
                    }.getOrNull()
                }
                val createResult = createRequest?.commandId?.let { id -> runCatching { client.command(id) }.getOrNull() }
                val refreshedDevices = if (needsDevices) runCatching { client.devices() }.getOrElse {
                    if (RemoteCachePolicy.accessRevoked(it)) throw it
                    null
                } else null
                if (!readView.isPartial && page.beforeCursor != null) {
                    val device = (refreshedDevices ?: deviceSnapshot)?.items?.firstOrNull { it.id == session.deviceId }
                    if (device != null) page = page.copy(checkpoint = client.prepareHistory(device, page,
                        readView.version, resumeHistory && refreshedDevices != null))
                }
                Triple(Triple(page, refreshedDevices, readView), stopResult, createResult)
            } }
            if (generation != remoteMessageGeneration || user?.userId != ownerId || selectedSession?.id != session.id) return@launch
            backgroundMessageGeneration = null
            remoteMessagesLoading = false
            if (connectivityRevision != expectedConnectivityRevision) {
                Log.i("LobsterRenderer", "Message read reply ignored reason=connectivity_changed")
                if (networkAvailable && screen == Screen.SESSION_DETAIL) scheduleRemoteRealtimeRefresh(detail = true)
                return@launch
            }
            if (screen != Screen.SESSION_DETAIL) return@launch
            result.onSuccess { (snapshot, stopResult, createResult) ->
                val (page, latestDevices, readView) = snapshot
                if (remoteClient !== client || client.connectionEpoch != connectionEpoch) return@onSuccess
                if (createRequest != null && remoteOptimisticCreate == createRequest && createResult != null && createResult.id == createRequest.commandId) {
                    if (createResult.status in setOf("expired", "rejected")) {
                        dismissOptimisticHomeSession()
                        remoteError = createResult.error ?: "新任务未能执行，请检查电脑状态后重试。"
                        return@onSuccess
                    }
                    remoteOptimisticCreate = createRequest.copy(commandStatus = createResult.status, runId = createResult.runId ?: createRequest.runId)
                }
                if (stopKey != null && stopRequest != null && stopResult != null &&
                    remoteStopRequests[stopKey] == stopRequest) {
                    remoteStopRequests[stopKey] = stopRequest.copy(status = stopResult.status)
                    Log.i("LobsterRenderer", "Stop confirmation command=${stopRequest.commandId.take(8)} session=${session.id.take(8)} status=${stopResult.status}")
                    if (stopResult.status in setOf("rejected", "expired")) {
                        remoteStopRequests.remove(stopKey)
                        remoteCommandError = stopResult.error ?: "当前任务未能停止，请稍后重试"
                    }
                }
                if (readView.routeGeneration != client.readRouteGeneration) {
                    rebuildRemoteReadBaseline(); return@onSuccess
                }
                snapshotRetry.resetRateLimit()
                val baselineChanged = remoteReadBaselineGeneration != readView.routeGeneration ||
                    remoteHistoryPagination.changed(readView.version)
                latestDevices?.takeIf { remoteSnapshot === deviceSnapshot }?.let { authoritative ->
                    if (authoritative.items.none { it.id == session.deviceId && it.hasReadAccess }) {
                        client.deleteCachedDevice(session.deviceId)
                        selectedSession = null
                        remoteMessages = emptyList()
                        remoteArtifacts = emptyList()
                        gallerySelection = null
                        remoteRealtime.watchSession(null, null)
                        closeUnavailableRemoteSessionDetail()
                        return@onSuccess
                    }
                    remoteControlStateStale = false
                    publishRemoteDevices(RemoteDeviceSelection.refreshedSnapshot(authoritative))
                    selectRemoteDevice(RemoteDeviceSelection.homeTarget(selectedRemoteDeviceId, authoritative.items, keepHomeTarget))
                }
                if (!applyRemoteMessageSnapshot(page, readView.isPartial, baselineChanged, readView.version)) {
                    scheduleRemoteSnapshotRetry(client, retryKey, snapshotRetry.staleDelay(retryKey))
                    return@onSuccess
                }
                if (baselineChanged) {
                    remoteToolHistoryLoaded = false
                    remoteToolsCursor = null
                }
                decisionReadySessionId = session.id.takeIf { readView.state.decisionsReady }
                remoteReadBaselineGeneration = readView.routeGeneration
                remoteMessagesNeedAuthentication = false
                remoteDetailStaleSessionId = session.id.takeIf { readView.isPartial }
                remotePartialReadSessionId = session.id.takeIf { readView.isPartial }
                remoteProjectionWaitingSessionId = null
                partialReadReply = page.session?.takeIf { readView.isPartial && readView.state.session == "complete" &&
                    it.latestSeq != null && it.latestSeq == readView.version?.readSeq }?.let { summary ->
                    RemoteSessionReadState.latestReplyOnPage(page.items)?.let { summary to it }
                }
                displayedReadSeq = page.snapshotSeq.takeUnless { readView.isPartial }
                client.updateServerClock(page.serverTime)
                auditArtifactBlocks(remoteMessages)
                if (!remoteRealtime.watchSessionAfterSnapshot(session.id, page.snapshotSeq, subscriptionToken)) {
                    scheduleRemoteRealtimeRefresh(detail = true)
                }
                remoteApprovals = RemoteApprovalPolicy.merge(remoteApprovals, page.approvals, completeSnapshot = readView.state.decisionsReady)
                submittedApprovalCommands.keys.retainAll(remoteApprovals.filter { it.pendingForDisplay }.map { it.id }.toSet())
                remoteQuestions = RemoteQuestionPolicy.merge(
                    if (readView.state.decisionsReady) emptyList() else remoteQuestions, page.questions)
                remoteQuestionBusyId?.let { questionId ->
                    if (remoteQuestions.none { it.id == questionId && it.pendingForDisplay }) {
                        Log.i("LobsterRenderer", "Remote question resolution confirmed")
                        remoteQuestionBusyId = null
                    }
                }
                val pendingIds = remoteMessages.flatMap { it.blocks }.filter {
                    it.type == "artifact" && it.availability != "ready" &&
                        RemoteArtifactPolicy.matchingManifest(it, session.id, remoteArtifacts) == null
                }.mapNotNull { it.artifactId }.filter(String::isNotEmpty)
                val pollingArtifacts = remoteRealtime.needsHttpRecovery || !remoteRealtime.isWatchingSession(session.id)
                if (!silent || pollingArtifacts || artifactListDirty || !hydratedArtifactIds.containsAll(pendingIds)) {
                    hydratedArtifactIds.addAll(pendingIds)
                    refreshRemoteArtifacts(session, client, ownerId)
                }
                page.session?.let {
                    selectedSession = it.copy(
                        taskUsage = RemoteTaskCredits.newer(session.taskUsage, it.taskUsage),
                        deviceHostName = it.deviceHostName ?: session.deviceHostName,
                        agentName = it.agentName ?: session.agentName,
                        agentIcon = if (it.agentId != null) it.agentIcon else session.agentIcon,
                        agentVersion = if (it.agentId != null) it.agentVersion else session.agentVersion,
                    )
                }
                if (inputConflict?.resolvedBy(selectedSession) == true) {
                    inputSyncJob?.cancel()
                    inputConflict = null
                }
                reconcileDetailModelDraft()
                selectedSession?.let(::reconcileRemoteContinuation)
                remotePendingSend?.takeUnless { remoteRestoreBlocked }?.let { pending ->
                    val commandMessage = remoteMessages.firstOrNull {
                        it.role == "user" && it.commandId == pending.id
                    }
                    val projectedSession = selectedSession
                    if (commandMessage != null && projectedSession != null &&
                        !RemoteRunControlResolver.commandRunIsNewerThanProjection(
                            pending, commandMessage, projectedSession, remoteMessages)) {
                        if (runCatching { remoteCommandStore.forgetIfCurrent(ownerId, pending) }.getOrDefault(false)) {
                            releaseConfirmedAttachments(pending, messageVisible = true)
                            remotePendingSend = null
                            remoteCommandError = null
                        } else {
                            remoteCommandStoreBlocked = true
                            remoteCommandError = "命令记录清理失败，为避免重复发送已暂停续聊"
                        }
                    }
                }
                remoteTools = RemoteConversationTimeline.mergeTools(remoteTools, page.tools)
                observeRemoteActivityTiming()
                if (!remoteToolHistoryLoaded || page.toolsNextCursor == null) {
                    remoteToolsCursor = page.toolsNextCursor
                    if (page.toolsNextCursor == null) remoteToolHistoryLoaded = false
                }
                val projectedStatus = selectedSession?.runStatus
                val projectedStopKey = selectedSession?.runId?.let { session.id to it }
                val projectedStop = projectedStopKey?.let(remoteStopRequests::get)
                if (projectedStopKey != null && RemoteCancellationPolicy.canForgetRequest(projectedStop?.status, projectedStatus)) {
                    remoteStopRequests.remove(projectedStopKey)
                }
                Log.i("LobsterRenderer", "Detail control session=${session.id.take(8)} run=${selectedSession?.runId?.take(8)} run_status=$projectedStatus partial=${readView.isPartial} view=${readView.state} submitting=$remoteCommandBusy stop_status=${projectedStop?.status}")
                val runIsTerminal = selectedSession?.runStatus in setOf(
                    "succeeded", "failed", "cancelled", "interrupted", "timed_out") ||
                    selectedSession?.let(RemoteActivityPresentation::hasStartupFailure) == true
                if ((RemoteConversationTimeline.containsProjectedResponse(remoteMessages) || runIsTerminal) &&
                    remoteOptimisticCreate?.sessionId == session.id) {
                    remoteOptimisticCreate = null
                }
                remoteMessagesError = if (remoteHistoryPagination.blocked)
                    "历史消息暂时无法完整加载，请稍后下拉重试" else null
                if (readView.isPartial) {
                    // Share the read backoff with realtime hints and polling. History pagination
                    // must not invalidate or consume the retry for this detail lifetime.
                    scheduleRemoteSnapshotRetry(client, retryKey, snapshotRetry.partialDelay(retryKey, readView), partial = true)
                } else snapshotRetry.resetPartial()
                // Sparse/partial read views are retried by snapshotRetry; their cursors are not
                // a complete baseline. Every full snapshot resumes any remaining message history.
                if (!readView.isPartial) scheduleRemoteHistoryContinuation()
            }.onFailure {
                if (it is RemoteReadBaselineRequired) { rebuildRemoteReadBaseline(); return@onFailure }
                if (it is RemoteStaleSnapshot && remoteMessages.isNotEmpty()) {
                    scheduleRemoteSnapshotRetry(client, retryKey, snapshotRetry.staleDelay(retryKey))
                    return@onFailure
                }
                // A throttled read does not invalidate a live conversation or resubmit a task.
                val rateLimited = it is RemoteApiException && it.isReadThrottled
                if (rateLimited && (remoteClient !== client || client.connectionEpoch != connectionEpoch)) return@onFailure
                // A failed read cannot confirm that a pending approval or question is still actionable.
                decisionReadySessionId = null
                if (rateLimited) {
                    val hasLiveContent = client.isReady && hasCurrentRemoteReadBaseline() &&
                        remoteMessages.isNotEmpty() && remoteMessagesError == null &&
                        (remoteDetailStaleSessionId != session.id || remotePartialReadSessionId == session.id)
                    val delay = snapshotRetry.rateLimitDelay(retryKey, it, hasLiveContent)
                    if (delay != null) {
                        Log.i("LobsterRenderer", "Snapshot rate limited retry_after_ms=$delay")
                        scheduleRemoteSnapshotRetry(client, retryKey, delay)
                        // On a cold read, expose recovery UI and any safe cache while the timer runs.
                        if (hasLiveContent) return@onFailure
                    }
                }
                remoteMessagesNeedAuthentication = !client.isReady || it is RemoteApiException && it.httpStatus == 401
                Log.w("LobsterRenderer", "Message sync failed type=${it.javaClass.simpleName} http=${it.httpStatusForDiagnostics} code=${it.serviceCodeForDiagnostics} ready=${client.isReady}")
                remoteDetailStaleSessionId = session.id
                // A failed refresh leaves the displayed messages (and their completeness) intact.
                remoteProjectionWaitingSessionId = null
                if (it is RemoteApiException && it.code == 47010 &&
                    (remoteSessionDeletingId == session.id || remoteDeletionInbox?.tracks(session.id) == true)) {
                    return@onFailure
                }
                if (it is RemoteApiException && it.code == 47010) {
                    removeDeletedRemoteSession(session.id, session.deviceId)
                    return@onFailure
                }
                if (RemoteCachePolicy.accessRevoked(it)) {
                    client.clearCachedProjection()
                    resetRemoteHistoryAgentFilters()
                    remoteRealtime.watchSession(null, null)
                    remoteMessages = emptyList()
                    remoteTools = emptyList()
                    remoteApprovals = emptyList()
                    remoteQuestions = emptyList()
                    selectedSession = null
                    if (searchReturnSession?.id == session.id) searchReturnSession = null
                    if (screen == Screen.SESSION_DETAIL) screen = Screen.DEVICES
                    return@onFailure
                }
                if (RemoteCachePolicy.mayShowAfter(it) && remoteMessages.isEmpty()) client.cachedSnapshot(session.id)?.let { cached ->
                    if (cached.session?.id != session.id || cached.session.deviceId != session.deviceId ||
                        !remoteHistoryPagination.acceptHead(cached, null)) return@let
                    // Only full snapshots are persisted. The seq/run gates below still reject an
                    // older cached answer when the catalog already knows about a newer completion.
                    displayedReadSeq = cached.snapshotSeq.takeIf {
                        cached.session.runId == session.runId
                    }
                    remotePartialReadSessionId = null
                    remoteMessages = RemoteMessageMerge.snapshot(emptyList(), cached)
                    auditArtifactBlocks(remoteMessages)
                    remoteTools = cached.tools
                    observeRemoteActivityTiming()
                    remoteApprovals = cached.approvals
                    remoteQuestions = cached.questions
                    remoteMessagesCursor = cached.beforeCursor
                }
                if (it is RemoteStaleSnapshot) {
                    scheduleRemoteSnapshotRetry(client, retryKey, snapshotRetry.staleDelay(retryKey))
                } else if (it is RemoteApiException && it.code == 47014) {
                    // remoteDetailStaleSessionId already disables send/stop until a readable snapshot.
                    remoteProjectionWaitReason = RemoteDetailReadWait.from(it) ?: RemoteDetailReadWait.VERIFYING_STATE
                    remoteProjectionWaitingSessionId = session.id
                    remoteMessagesError = null
                    val wait = snapshotRetry.projectionDelay(retryKey, remoteProjectionWaitReason, it.retryAfterMs)
                    Log.i("LobsterRenderer", "Snapshot retry waiting retry_after_ms=$wait")
                    scheduleRemoteSnapshotRetry(client, retryKey, wait, partial = true)
                } else if (rateLimited || !silent || remoteMessages.isEmpty()) {
                    detailReadErrorCode = (it as? RemoteApiException)?.let { error -> session.id to error.code }
                    remoteMessagesError = if (it is RemoteApiException && it.code == 47001 &&
                        remoteSnapshot?.items?.firstOrNull { device -> device.id == session.deviceId }?.connectionStatus != "offline")
                        t("正在确认电脑连接状态") else RemoteCommandMessages.forError(it)
                }
            }
        }
    }

    private fun applyRemoteMessageSnapshot(page: RemoteMessagePage, partial: Boolean, baselineChanged: Boolean,
                                           version: RemoteReadViewVersion?): Boolean {
        if (!remoteHistoryPagination.acceptHead(page, version)) return false
        if (baselineChanged) {
            remoteHistoryLoaded = false
            remoteMessagesCursor = null
        }
        val previous = remoteMessages
        val continuous = !baselineChanged && RemoteMessageMerge.hasContinuousHistory(previous, page, remoteHistoryLoaded)
        remoteMessages = if (partial) RemoteMessageMerge.readView(if (baselineChanged) emptyList() else previous, page)
            else RemoteMessageMerge.snapshot(remoteMessages, page, preserveHistory = !baselineChanged, headVerified = true)
        if (partial) {
            // Provisional rows may bridge neither the old history nor the next snapshot.
            // Their presence must not certify continuous history when the full view arrives.
            remoteHistoryLoaded = false
        } else {
            val retainHistoryCursor = remoteHistoryPagination.refresh(page, version, continuous,
                previous, remoteMessages.size, SystemClock.elapsedRealtime())
            remoteMessagesCursor = remoteHistoryPagination.cursor
            if (!retainHistoryCursor) remoteHistoryLoaded = false
        }
        return true
    }

    private fun scheduleRemoteSnapshotRetry(
        client: RemoteDevicesClient, key: RemoteSnapshotRetryCoordinator.Key, retryAfterMs: Int?, partial: Boolean = false,
    ) {
        fun isCurrent() = user?.userId == key.ownerId && remoteClient === client &&
            client.connectionEpoch == key.connectionEpoch && remoteDetailEpoch == key.detailEpoch &&
            selectedSession?.id == key.sessionId && screen == Screen.SESSION_DETAIL &&
            remoteSyncEnabled && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
        if (!isCurrent()) return
        snapshotRetry.wait(key, retryAfterMs, partial) {
            if (isCurrent()) {
                if (messageReadInFlight) {
                    // Keep the retry alive while a history page owns the shared read slot.
                    scheduleRemoteSnapshotRetry(client, key, 500, partial)
                } else {
                    Log.i("LobsterRenderer", "Snapshot retry fired")
                    fetchRemoteMessages(silent = true)
                }
            }
        }
    }

    private fun hasCurrentRemoteReadBaseline(): Boolean = remoteReadBaselineGeneration != null &&
        remoteReadBaselineGeneration == remoteClient?.readRouteGeneration

    private fun installRemoteClient(client: RemoteDevicesClient): Boolean {
        if (remoteClient === client) return false
        remoteClient?.clearSession()
        remoteClient = client
        remoteDeletionInbox = null
        // Retry keys and read-route generations are local to a client instance.
        snapshotRetry.cancel()
        invalidateRemoteReadBaseline()
        if (screen == Screen.SESSION_DETAIL && selectedSession != null) fetchRemoteMessages(silent = true)
        return true
    }

    private fun rebuildRemoteReadBaseline() {
        if (selectedSession?.id?.startsWith("pending:") == true) return
        invalidateRemoteReadBaseline()
        fetchRemoteMessages(silent = true)
    }

    private fun invalidateRemoteReadBaseline() {
        decisionReadySessionId = null
        remoteReadBaselineGeneration = null
        partialReadReply = null
        displayedReadSeq = null
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.resetBaseline()
        remoteMessagesCursor = null
        remoteToolsCursor = null
        remoteHistoryLoaded = false
        remoteToolHistoryLoaded = false
        remoteDetailStaleSessionId = selectedSession?.id
        remoteProjectionWaitingSessionId = null
        remoteMessageGeneration++
        remoteMessagesLoading = false
        remoteToolsLoading = false
        remoteMessagesResolvingShortHistory = false
        remoteHistoryLoading = false
        backgroundMessageGeneration = null
    }

    private fun scheduleRemoteHistoryContinuation() {
        if (remoteHistoryContinuation?.isActive == true || remoteHistoryPagination.blocked ||
            remoteMessagesCursor.isNullOrBlank() || !networkAvailable || !remoteSyncEnabled ||
            remoteClient == null || user == null || screen != Screen.SESSION_DETAIL || remotePartialReadSessionId != null ||
            !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        val epoch = remoteDetailEpoch
        val sessionId = selectedSession?.id
        val ownerId = user?.userId
        val client = remoteClient
        val connectionEpoch = client?.connectionEpoch
        remoteHistoryContinuation = lifecycleScope.launch {
            // Release the shared read slot between pages so realtime/control refreshes can run.
            delay(maxOf(100L, remoteHistoryPagination.remainingDelay(SystemClock.elapsedRealtime())))
            remoteHistoryContinuation = null
            if (epoch != remoteDetailEpoch || selectedSession?.id != sessionId ||
                user?.userId != ownerId || remoteClient !== client ||
                client?.connectionEpoch != connectionEpoch || screen != Screen.SESSION_DETAIL) return@launch
            if (messageReadInFlight) scheduleRemoteHistoryContinuation()
            else loadOlderRemoteMessages(automatically = true)
        }
    }

    private fun recoverRemoteHistoryBaseline() {
        if (remoteHistoryPagination.recoverBaseline(SystemClock.elapsedRealtime())) rebuildRemoteReadBaseline()
        else remoteMessagesError = "历史消息暂时无法完整加载，请稍后下拉重试"
    }

    private fun loadOlderRemoteMessages(automatically: Boolean = false) {
        val session = selectedSession ?: return
        val cursor = remoteMessagesCursor?.takeIf(String::isNotBlank) ?: return
        val client = remoteClient ?: run { refreshRemoteMessages(); return }
        val ownerId = user?.userId ?: return
        if (messageReadInFlight || !networkAvailable || !remoteSyncEnabled ||
            screen != Screen.SESSION_DETAIL || remotePartialReadSessionId != null ||
            !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        if (!hasCurrentRemoteReadBaseline()) { recoverRemoteHistoryBaseline(); return }
        if (!automatically) {
            remoteHistoryContinuation?.cancel()
            remoteHistoryContinuation = null
            remoteHistoryPagination.retry()
        }
        if (remoteHistoryPagination.blocked) return
        if (remoteHistoryPagination.remainingDelay(SystemClock.elapsedRealtime()) > 0) {
            scheduleRemoteHistoryContinuation()
            return
        }
        val checkpoint = remoteHistoryPagination.checkpoint
        fun hasCheckpointGrant() = checkpoint == null || checkpoint.authorizedFor(
            remoteSnapshot?.items?.firstOrNull { it.id == session.deviceId })
        if (!hasCheckpointGrant()) { recoverRemoteHistoryBaseline(); return }
        val generation = ++remoteMessageGeneration
        val epoch = remoteDetailEpoch
        val connectionEpoch = client.connectionEpoch
        val expectedConnectivityRevision = connectivityRevision
        remoteMessagesLoading = true
        remoteMessagesResolvingShortHistory = automatically
        remoteHistoryLoading = !automatically
        remoteMessagesError = null
        val readGeneration = remoteReadBaselineGeneration
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.readHistory(session.id, session.deviceId, cursor, readGeneration, checkpoint)
            } }
            if (generation != remoteMessageGeneration || epoch != remoteDetailEpoch ||
                user?.userId != ownerId || selectedSession?.id != session.id) return@launch
            remoteMessagesLoading = false
            remoteMessagesResolvingShortHistory = false
            remoteHistoryLoading = false
            if (screen != Screen.SESSION_DETAIL || remoteClient !== client ||
                client.connectionEpoch != connectionEpoch ||
                !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return@launch
            if (connectivityRevision != expectedConnectivityRevision) {
                if (networkAvailable) scheduleRemoteRealtimeRefresh(detail = true)
                return@launch
            }
            if (readGeneration != client.readRouteGeneration || !hasCheckpointGrant()) {
                recoverRemoteHistoryBaseline(); return@launch
            }
            val readView = result.getOrElse { error ->
                if (error is kotlinx.coroutines.CancellationException) throw error
                if (error is RemoteReadBaselineRequired ||
                    error is RemoteApiException && error.code in setOf(47008, 47015)) {
                    recoverRemoteHistoryBaseline(); return@launch
                }
                if (RemoteCachePolicy.accessRevoked(error) ||
                    error is RemoteApiException && (error.httpStatus == 401 || error.code == 47010)) {
                    // Use the existing snapshot path to handle expired credentials, revocation
                    // and deletion, including clearing inaccessible cached content.
                    remoteHistoryPagination.failed(SystemClock.elapsedRealtime())
                    fetchRemoteMessages(silent = false)
                    return@launch
                }
                remoteMessagesError = RemoteCommandMessages.forError(error)
                remoteHistoryPagination.failed(SystemClock.elapsedRealtime(), (error as? RemoteApiException)?.retryAfterMs)
                scheduleRemoteHistoryContinuation()
                return@launch
            }
            if (readView.isPartial) {
                partialReadReply = null
                remotePartialReadSessionId = session.id
                val key = RemoteSnapshotRetryCoordinator.Key(ownerId, session.id, epoch, connectionEpoch)
                scheduleRemoteSnapshotRetry(client, key, snapshotRetry.partialDelay(key, readView), partial = true)
                return@launch
            }
            val page = readView.page
            if (!remoteHistoryPagination.acceptsPage(page, readView.version) ||
                !remoteHistoryPagination.page(cursor, page.beforeCursor)) {
                recoverRemoteHistoryBaseline(); return@launch
            }
            remoteMessages = remoteHistoryPagination.mergePage(remoteMessages, page)
            remoteTools = RemoteConversationTimeline.mergeTools(remoteTools, page.tools)
            observeRemoteActivityTiming()
            if (page.toolsNextCursor != null) remoteToolsCursor = page.toolsNextCursor
            remoteMessagesCursor = remoteHistoryPagination.cursor
            remoteHistoryLoaded = true
            // A visible message is not a complete turn; only an absent cursor ends history.
            // Prefer a queued realtime snapshot, whose completion will resume history.
            if (remoteRefreshDetailPending || queuedAppliedRefresh?.invoke() == true) fetchRemoteMessages(silent = true)
            scheduleRemoteHistoryContinuation()
        }
    }

    private fun loadMoreRemoteTools() {
        val session = selectedSession ?: return
        val cursor = remoteToolsCursor ?: return
        val client = remoteClient ?: return
        val ownerId = user?.userId ?: return
        val epoch = remoteDetailEpoch
        val contentEpoch = storageContentEpoch
        val readGeneration = remoteReadBaselineGeneration
        if (remoteToolsLoading) return
        remoteToolsLoading = true
        remoteToolsError = null
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                client.readView(session.id, session.deviceId, toolsCursor = cursor, expectedReadGeneration = readGeneration)
            } }
            if (contentEpoch != storageContentEpoch || epoch != remoteDetailEpoch || user?.userId != ownerId || selectedSession?.id != session.id) return@launch
            remoteToolsLoading = false
            if (screen != Screen.SESSION_DETAIL) return@launch
            if (readGeneration != client.readRouteGeneration || result.exceptionOrNull() is RemoteReadBaselineRequired) {
                if (!hasCurrentRemoteReadBaseline()) rebuildRemoteReadBaseline()
                return@launch
            }
            result.onSuccess { view ->
                if (view.isPartial || !remoteHistoryPagination.acceptsPage(view.page, view.version)) {
                    scheduleRemoteRealtimeRefresh(detail = true)
                    return@onSuccess
                }
                val page = view.page
                remoteTools = RemoteConversationTimeline.mergeTools(remoteTools, page.tools)
                observeRemoteActivityTiming()
                remoteToolsCursor = page.toolsNextCursor
                remoteToolHistoryLoaded = true
            }.onFailure { remoteToolsError = it.message ?: "工具记录加载失败，请重试" }
        }
    }

    @Composable
    private fun remoteRunStatusColor(status: String?): Color = when (status) {
        "failed", "cancelled", "interrupted" -> Color(0xFFF29900)
        "starting", "running", "waiting_approval", "waiting_local", "cancelling", "reconciling" ->
            MaterialTheme.colorScheme.primary
        "succeeded" -> LobsterColors.Supporting
        else -> MaterialTheme.colorScheme.onSurfaceVariant
    }

    private fun invalidateRemoteRecentSessions(clear: Boolean) {
        remoteRecentGeneration++
        remoteRecentJob?.cancel()
        remoteRecentJob = null
        remoteRecentClient = null
        remoteRecentRefreshQueued = false
        remoteRecentLoading = false
        remoteRecentError = null
        lastRemoteRecentRefreshMs = 0L
        if (clear) { remoteRecentSessions = emptyList(); remoteRecentHasMore = false }
    }

    private fun loadPersistedRemoteRecentSessions(owner: LoginUser) {
        val deviceId = selectedRemoteDeviceId ?: return
        val generation = remoteRecentGeneration
        val cacheClient = remoteClient ?: RemoteDevicesClient(this@MainActivity)
        lifecycleScope.launch {
            val cached = withContext(Dispatchers.IO) {
                cacheClient.openCachedScope(owner.userId)
                cacheClient.persistedRecentSessions(owner.userId, deviceId)
            }
            if (user?.userId != owner.userId || remoteRecentGeneration != generation ||
                selectedRemoteDeviceId != deviceId || remoteRecentSessions.isNotEmpty()) return@launch
            if (remoteClient == null) remoteClient = cacheClient
            remoteRecentSessions = RemoteRecentSessionPolicy.visibleSessions(visibleRemoteSessions(cached?.items.orEmpty()), deviceId)
            remoteRecentHasMore = RemoteRecentSessionPolicy.hasMore(cached?.items.orEmpty(), deviceId, cached?.nextCursor)
            Log.d("LobsterRenderer", "Recent sessions cache published count=${remoteRecentSessions.size}")
        }
    }

    private fun refreshIfInputAhead(rows: List<RemoteSessionSummary>) {
        val current = selectedSession ?: return
        if (screen != Screen.SESSION_DETAIL || !hasCurrentRemoteReadBaseline()) return
        val baseline = RemoteInputConflict.from(current)
        if (rows.any { baseline.resolvedBy(it) }) fetchRemoteMessages(silent = true)
    }

    private fun refreshRemoteRecentSessions(refreshAgentGroups: Boolean = true) {
        if (refreshAgentGroups) remoteDrawerFullRevision++
        val owner = user ?: return
        val client = remoteClient
        if (client?.isReady != true) {
            if (!remoteHomeLoading && !remoteLoading && !remoteSessionsLoading && networkAvailable) refreshRemoteSessions()
            return
        }
        val device = selectedHomeDevice?.takeIf { it.hasReadAccess }
        if (device == null) { invalidateRemoteRecentSessions(clear = true); return }
        val deviceId = device.id
        if (remoteRecentLoading && remoteRecentDeviceId == deviceId && remoteRecentClient === client) {
            remoteRecentRefreshQueued = true
            remoteRecentQueuedAgentRefresh = remoteRecentQueuedAgentRefresh || refreshAgentGroups
            Log.d("LobsterRenderer", "Recent sessions request coalesced")
            return
        }
        val changedDevice = remoteRecentDeviceId != deviceId
        invalidateRemoteRecentSessions(clear = changedDevice)
        remoteRecentDeviceId = deviceId
        remoteRecentClient = client
        val generation = remoteRecentGeneration
        val connectivity = connectivityRevision
        val connectionEpoch = client.connectionEpoch
        if (!networkAvailable) {
            loadPersistedRemoteRecentSessions(owner)
            return
        }
        remoteRecentLoading = true
        lastRemoteRecentRefreshMs = SystemClock.elapsedRealtime()
        Log.d("LobsterRenderer", "Recent sessions request started generation=$generation agent_filter=all")
        remoteRecentJob = lifecycleScope.launch {
            val (result, cached) = withContext(Dispatchers.IO) {
                val fetched = runCatching {
                    kotlinx.coroutines.runInterruptible { client.recentSessions(deviceId) }
                }
                val fallback = fetched.exceptionOrNull()?.takeIf(RemoteCachePolicy::mayShowAfter)
                    ?.let { client.cachedRecentSessions(deviceId) }
                fetched to fallback
            }
            if (!isActive || generation != remoteRecentGeneration || user?.userId != owner.userId ||
                selectedRemoteDeviceId != deviceId || remoteClient !== client || client.connectionEpoch != connectionEpoch ||
                connectivityRevision != connectivity) {
                if (generation == remoteRecentGeneration) remoteRecentLoading = false
                Log.d("LobsterRenderer", "Recent sessions response ignored generation=$generation")
                return@launch
            }
            remoteRecentLoading = false
            result.onSuccess { page ->
                val readable = remoteSnapshot?.items.orEmpty().filter { it.hasReadAccess }.map { it.id }.toSet()
                selectedSession?.takeIf { screen == Screen.SESSION_DETAIL }?.let { detail ->
                    val knownSeq = displayedReadSeq ?: detail.latestSeq.takeIf { remotePartialReadSessionId == detail.id }
                    if (page.items.any { RemoteDetailRefreshPolicy.catalogIsAhead(it, detail, knownSeq) }) {
                        snapshotRetry.resetPartial()
                        scheduleRemoteRealtimeRefresh(detail = true)
                    }
                }
                remoteRecentSessions = RemoteRecentSessionPolicy.visibleSessions(visibleRemoteSessions(page.items), deviceId, readable)
                refreshIfInputAhead(page.items)
                remoteRecentHasMore = RemoteRecentSessionPolicy.hasMore(page.items, deviceId, page.nextCursor, readable)
                Log.i("LobsterRenderer", "Recent sessions published generation=$generation count=${remoteRecentSessions.size}")
            }.onFailure { error ->
                if (RemoteCachePolicy.accessRevoked(error)) { remoteRecentSessions = emptyList(); remoteRecentHasMore = false }
                else if (RemoteCachePolicy.mayShowAfter(error)) cached?.let {
                    remoteRecentSessions = RemoteRecentSessionPolicy.visibleSessions(visibleRemoteSessions(it.items), deviceId)
                    remoteRecentHasMore = RemoteRecentSessionPolicy.hasMore(it.items, deviceId, it.nextCursor)
                }
                remoteRecentError = RemoteCommandMessages.forError(error)
                Log.w("LobsterRenderer", "Recent sessions request failed generation=$generation type=${error.javaClass.simpleName}")
            }
            if (remoteRecentRefreshQueued) {
                val refreshAgents = remoteRecentQueuedAgentRefresh
                remoteRecentQueuedAgentRefresh = false
                refreshRemoteRecentSessions(refreshAgentGroups = refreshAgents)
            }
        }
    }

    private fun loadPersistedRemoteSessions(owner: LoginUser) {
        val generation = remoteHistoryFilterGeneration
        val ownerId = owner.userId
        val expectedDeviceId = remoteSessionDeviceFilterId
        val expectedAgentId = remoteSessionAgentFilterId
        val cacheClient = remoteClient ?: RemoteDevicesClient(this@MainActivity)
        lifecycleScope.launch {
            val cached = withContext(Dispatchers.IO) {
                cacheClient.openCachedScope(ownerId)
                cacheClient.persistedSessions(
                    ownerId, expectedDeviceId, expectedAgentId,
                )
            }
            if (generation != remoteHistoryFilterGeneration || user?.userId != ownerId || remoteSessionDeviceFilterId != expectedDeviceId ||
                remoteSessionAgentFilterId != expectedAgentId || remoteSessionsLoaded || remoteSessions.isNotEmpty()) return@launch
            if (remoteClient == null) remoteClient = cacheClient
            cached?.items?.takeIf { it.isNotEmpty() }?.let {
                val visible = visibleRemoteSessions(it)
                remoteHistoryAgentFilters = remoteHistoryAgentFilters.observe(visible)
                remoteSessions = visible
            }
        }
    }

    private fun refreshRemoteSessions() = refreshRemoteSessions(forceAuthentication = false)

    private fun refreshRemoteSessions(forceAuthentication: Boolean, catalogOnly: Boolean = false, refreshAgentGroups: Boolean = true) {
        if (!remoteSyncEnabled) return
        val owner = user ?: return
        remoteHistoryCatalogDirty = false
        val expectedConnectivityRevision = connectivityRevision
        val generation = ++remoteGeneration
        remoteSessionsLoadingGeneration = generation
        val requestedDeviceId = remoteSessionDeviceFilterId
        val requestedAgentId = remoteSessionAgentFilterId
        val existingClient = remoteClient
        val existingSnapshot = remoteSnapshot
        val existingCatalog = remoteSessionAgentCatalog
        val onlyCatalog = catalogOnly && !forceAuthentication && existingClient?.isReady == true && existingSnapshot != null
        remoteSessionsLoading = true
        remoteSessionsError = null
        remoteSessionsCursor = null
        lifecycleScope.launch {
            val result = runCatching {
                val session = LoginGateway.currentSession(this@MainActivity)
                withContext(Dispatchers.IO) {
                    val client = existingClient ?: RemoteDevicesClient(this@MainActivity)
                    val devices = if (onlyCatalog) checkNotNull(existingSnapshot) else if (client.isReady && !forceAuthentication) {
                        try { client.devicesWithAutoAccess() } catch (error: RemoteApiException) {
                            if (error.httpStatus != 401) throw error
                            client.clearSession()
                            client.load(owner, session)
                        }
                    } else client.load(owner, session)
                    val deviceId = requestedDeviceId?.takeIf { id ->
                        devices.items.any { it.id == id && it.hasReadAccess }
                    }
                    val selectedDevice = devices.items.firstOrNull { it.id == deviceId }
                    val agentFilterAvailable = selectedDevice?.let {
                        supportsRemoteSessionAgentFilter(it, client.controlCapabilities)
                    } == true
                    val agentId = requestedAgentId.takeIf { agentFilterAvailable }
                    val page = kotlinx.coroutines.runInterruptible { client.sessions(deviceId = deviceId, agentId = agentId) }
                    val catalog = if (onlyCatalog) existingCatalog else selectedDevice?.let { client.agentCatalog(it) }
                    Triple(devices, page, client) to Triple(deviceId, catalog, agentFilterAvailable)
                }
            }
            if (generation != remoteGeneration || user?.userId != owner.userId ||
                connectivityRevision != expectedConnectivityRevision) {
                if (remoteSessionsLoadingGeneration == generation) remoteSessionsLoading = false
                return@launch
            }
            remoteSessionsLoading = false
            result.onSuccess { (loaded, filter) ->
                if (!onlyCatalog) remoteControlStateStale = false
                val (devices, page, client) = loaded
                val (deviceId, catalog, agentFilterAvailable) = filter
                val clientChanged = installRemoteClient(client)
                if (!onlyCatalog) activateRemoteRealtime(client)
                publishRemoteDevices(devices)
                val globalDeviceId = RemoteDeviceSelection.homeTarget(selectedRemoteDeviceId, devices.items, keepHomeTarget)
                if (globalDeviceId != selectedRemoteDeviceId) selectRemoteDevice(globalDeviceId)
                selectedSession?.let { selected ->
                    if (devices.items.none { it.id == selected.deviceId && it.hasReadAccess }) {
                        client.deleteCachedDevice(selected.deviceId)
                        remoteRealtime.watchSession(null, null)
                        selectedSession = null
                        closeUnavailableRemoteSessionDetail()
                    }
                }
                remoteSessionDeviceFilterId = deviceId
                remoteSessionAgentFilterAvailable = agentFilterAvailable
                if (!agentFilterAvailable) remoteSessionAgentFilterId = null
                remoteSessionAgentCatalog = catalog
                // Empty results are loaded too; background refreshes keep the empty state visible.
                remoteSessionsLoaded = true
                if (onlyCatalog) refreshIfInputAhead(page.items)
                val previousSessions = remoteSessions
                remoteHistoryAgentFilters = remoteHistoryAgentFilters.observe(page.items).retainDevices(
                    devices.items.filter { it.hasReadAccess }.map { it.id }.toSet(),
                )
                if (requestedAgentId == null) {
                    val currentIds = page.items.mapTo(mutableSetOf()) { it.id }
                    val remainingAgentsByDevice = page.items.groupBy { it.deviceId }
                        .mapValues { (_, rows) -> rows.mapNotNull { it.agentId }.toSet() }
                    val disappeared = previousSessions.filter { it.id !in currentIds && it.agentId != null }
                    for ((devId, rows) in disappeared.groupBy { it.deviceId }) {
                        val readyCatalog = when {
                            selectedRemoteDeviceId == devId -> remoteHomeMetadata?.agents
                            remoteSessionDeviceFilterId == devId -> catalog
                            else -> null
                        }?.takeIf { it.syncStatus == "ready" } ?: continue
                        val catalogIds = readyCatalog.items.mapTo(mutableSetOf()) { it.id }
                        val remainingIds = remainingAgentsByDevice[devId].orEmpty()
                        val staleAgents = rows.mapNotNull { it.agentId }
                            .filter { it !in catalogIds && it !in remainingIds }
                            .toSet()
                        if (staleAgents.isNotEmpty()) {
                            remoteHistoryAgentFilters = remoteHistoryAgentFilters.removeAgents(devId, staleAgents)
                        }
                    }
                }
                remoteSessions = visibleRemoteSessions(page.items).distinctBy { it.id }
                remoteSessionCursors.clear()
                remoteSessionsCursor = page.nextCursor
                if (remoteSessions.isEmpty() && remoteSessionsCursor != null) loadMoreRemoteSessions()
                Log.i("LobsterRenderer", "History sessions refreshed count=${remoteSessions.size}")
                refreshRemoteRecentSessions(refreshAgentGroups = refreshAgentGroups)
                if (!onlyCatalog && screen == Screen.SESSION_DETAIL && selectedSession != null) {
                    remoteMessagesNeedAuthentication = false
                    if (!clientChanged) rebuildRemoteReadBaseline()
                    refreshRemoteDetailMetadata()
                }
            }.onFailure {
                remoteHistoryCatalogDirty = true
                val catalogLimited = onlyCatalog && it is RemoteApiException && it.isReadThrottled
                if (!catalogLimited) remoteControlStateStale = true
                val cachedClient = remoteClient ?: RemoteDevicesClient(this@MainActivity).also {
                    remoteClient = it
                }
                cachedClient.openCachedScope(owner.userId)
                if (RemoteCachePolicy.accessRevoked(it)) {
                    cachedClient.clearCachedProjection()
                    resetRemoteHistoryAgentFilters()
                    remoteSessionsLoaded = false
                    remoteSessions = emptyList()
                    invalidateRemoteRecentSessions(clear = true)
                } else if (RemoteCachePolicy.mayShowAfter(it)) {
                    cachedClient.cachedSessions(requestedDeviceId, requestedAgentId)?.let { cached ->
                        remoteHistoryAgentFilters = remoteHistoryAgentFilters.observe(cached.items)
                        remoteSessions = visibleRemoteSessions(cached.items)
                    }
                }
                remoteSessionsError = RemoteCommandMessages.forError(it)
                Log.w("LobsterRenderer", "Session refresh failed type=${it.javaClass.simpleName} http=${it.httpStatusForDiagnostics}")
                if (!catalogLimited && screen == Screen.SESSION_DETAIL) remoteMessagesError = remoteSessionsError
            }
        }
    }

    private fun loadMoreRemoteSessions() {
        if (remoteSessionsLoading || !networkAvailable) return
        val cursor = remoteSessionsCursor ?: return
        val client = remoteClient ?: run { refreshRemoteSessions(); return }
        val ownerId = user?.userId ?: return
        val generation = remoteGeneration
        val connection = client.connectionEpoch
        val deviceId = remoteSessionDeviceFilterId
        val agentId = remoteSessionAgentFilterId
        remoteSessionsLoading = true
        remoteSessionsError = null
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) {
                kotlinx.coroutines.runInterruptible { client.sessions(deviceId = deviceId, agentId = agentId, cursor = cursor) }
            } }
            if (generation != remoteGeneration || user?.userId != ownerId) return@launch
            remoteSessionsLoading = false
            if (client !== remoteClient || client.connectionEpoch != connection || deviceId != remoteSessionDeviceFilterId ||
                agentId != remoteSessionAgentFilterId || cursor != remoteSessionsCursor) return@launch
            result.onSuccess { page ->
                remoteHistoryAgentFilters = remoteHistoryAgentFilters.observe(page.items)
                remoteSessions = visibleRemoteSessions(remoteSessions + page.items).distinctBy { it.id }
                remoteSessionCursors.add(cursor)
                if (page.nextCursor in remoteSessionCursors) {
                    remoteSessionsError = "历史分页已变化，请下拉刷新。"
                    remoteSessionsCursor = null
                } else {
                    remoteSessionsCursor = page.nextCursor
                    if (remoteSessions.isEmpty() && remoteSessionsCursor != null) loadMoreRemoteSessions()
                }
            }.onFailure { remoteSessionsError = it.message ?: "加载更多失败，请重试" }
        }
    }

    private fun refreshSelectedHomeMetadata() {
        val ownerId = user?.userId ?: return
        val device = selectedHomeDevice?.takeIf { it.hasReadAccess } ?: return
        val client = remoteClient?.takeIf { it.isReady && it.hasDrawerOwner(ownerId) } ?: return
        if (!networkAvailable) return
        val epoch = client.connectionEpoch
        val connectivity = connectivityRevision
        remoteDeviceMetadataJob?.cancel()
        remoteDeviceMetadataLoading = true
        remoteHomeError = null
        remoteDeviceMetadataJob = lifecycleScope.launch {
            try {
                remoteDeviceMetadataLoader.load(
                    fetch = { withContext(Dispatchers.IO) { client.homeMetadata(device) } },
                    isCurrent = { user?.userId == ownerId && selectedRemoteDeviceId == device.id &&
                        remoteClient === client && client.connectionEpoch == epoch && connectivityRevision == connectivity &&
                        selectedHomeDevice?.hasReadAccess == true },
                    publish = { result -> result.onSuccess { metadata ->
                        reconcileRemovedAgents(device.id, remoteHomeMetadata?.agents, metadata.agents)
                        remoteHomeMetadata = metadata
                        restoreHomeSelections(ownerId, device.id, metadata)
                    }.onFailure { remoteHomeError = RemoteCommandMessages.forError(it) } },
                )
            } finally {
                if (remoteDeviceMetadataJob === coroutineContext[Job]) {
                    remoteDeviceMetadataLoading = false
                    remoteDeviceMetadataJob = null
                }
            }
        }
    }

    private fun selectRemoteDevice(deviceId: String?, entry: String? = null) {
        if (entry != null && deviceId != null) {
            explicitHistoryTarget = deviceId
            explicitHistoryRevision++
            historyCloud = false
            remoteHistoryVisited = true
            selectRemoteSessionDeviceFilter(deviceId, fromHome = true)
        }
        if (selectedRemoteDeviceId == deviceId) return
        if (entry != null) AppAnalytics.record(RLogAction.DEVICE, "operation" to "select", "entry" to entry, "connection_status" to
            RLogContract.connectionStatus(remoteSnapshot?.items?.firstOrNull { it.id == deviceId }?.connectionStatus))
        user?.let { resetHomeAgentForComputerSwitch(it.userId, selectedRemoteDeviceId, deviceId) }
        selectedRemoteDeviceId = deviceId
        remoteHomeMetadata = null
        remoteDeviceMetadataJob?.cancel()
        remoteDeviceMetadataLoader.invalidate()
        remoteDeviceMetadataLoading = false
        selectedHomeAgentId = null
        selectedHomeModelKey = "__inherit_agent__"
        selectedHomeThinking = null
        if (deviceId != null) user?.let { owner ->
            val name = remoteSnapshot?.items?.firstOrNull { it.id == deviceId }?.displayName
            preferredRemoteDeviceName = name ?: preferredRemoteDeviceName
            savePreferredRemoteDevice(owner.userId, deviceId, name)
        }
        showHomeModelPicker = false
        remoteGeneration++
        invalidateRemoteRecentSessions(clear = true)
        refreshRemoteRecentSessions()
        refreshSelectedHomeMetadata()
        Log.i("LobsterRenderer", "Global computer selected explicit=${entry != null}")
    }

    private fun selectRemoteSessionDeviceFilter(deviceId: String?, fromHome: Boolean = false) {
        if (remoteSessionDeviceFilterId == deviceId && (!fromHome || remoteSessionAgentFilterId == null)) return
        if (fromHome) remoteGeneration++
        AppAnalytics.record(RLogAction.HISTORY, "operation" to "filter_device",
            "outcome" to if (deviceId == null) "all" else "selected")
        remoteHistoryFilterGeneration++
        Log.i("LobsterRenderer", "History computer filter selected; global_target_unchanged=true")
        remoteSessionFilterInitialized = true
        remoteSessionDeviceFilterId = deviceId
        remoteSessionAgentFilterId = null
        remoteSessionAgentCatalog = null
        remoteSessionAgentFilterAvailable = remoteSnapshot?.items?.firstOrNull { it.id == deviceId }?.let {
            supportsRemoteSessionAgentFilter(it, remoteClient?.controlCapabilities)
        } == true
        remoteSessionsLoaded = false
        remoteSessions = emptyList()
        remoteSessionsCursor = null
        remoteSessionsError = null
        remoteSessionsLoading = false
        if (!fromHome) refreshRemoteSessions()
    }

    private fun selectRemoteSessionAgentFilter(agentId: String?) {
        if (remoteSessionDeviceFilterId == null || remoteSessionAgentFilterId == agentId) return
        AppAnalytics.record(RLogAction.HISTORY, "operation" to "filter_agent",
            "outcome" to if (agentId == null) "all" else "selected")
        remoteHistoryFilterGeneration++
        Log.i("LobsterRenderer", "History agent filter selected; global_target_unchanged=true")
        remoteSessionAgentFilterId = agentId
        remoteSessionsLoaded = false
        remoteSessions = emptyList()
        remoteSessionsCursor = null
        remoteSessionsError = null
        remoteSessionsLoading = false
        refreshRemoteSessions()
    }

    private fun supportsRemoteSessionAgentFilter(
        device: RemoteDesktop,
        capabilities: RemoteControlCapabilities? = remoteClient?.controlCapabilities,
    ): Boolean {
        capabilities ?: return false
        return device.hasReadAccess && "session_agent_v1" in capabilities.capabilities &&
            "session_agent_v1" in device.capabilities
    }

    private fun resetRemoteHistoryAgentFilters() {
        remoteHistoryFilterGeneration++
        remoteHistoryAgentFilters = RemoteHistoryAgentFilters()
    }

    private fun reconcileRemovedAgents(
        deviceId: String,
        previous: RemoteAgentCatalog?,
        updated: RemoteAgentCatalog?,
    ) {
        if (updated == null || updated.syncStatus != "ready") return
        val currentIds = updated.items.mapTo(mutableSetOf()) { it.id }
        val removedIds = previous?.items?.map { it.id }?.filter { it !in currentIds }?.toSet().orEmpty()
        if (removedIds.isNotEmpty()) {
            remoteHistoryAgentFilters = remoteHistoryAgentFilters.removeAgents(deviceId, removedIds)
            if (remoteSessionDeviceFilterId == deviceId && remoteSessionAgentFilterId in removedIds) {
                remoteSessionAgentFilterId = null
            }
            if (selectedRemoteDeviceId == deviceId && selectedHomeAgentId in removedIds) {
                selectedHomeAgentId = updated.defaultAgentId
                saveHomeSelections(deviceId)
            }
        }
    }

    private fun remoteSessionAgentOptions(): List<Pair<String, String>> {
        val names = remoteHistoryAgentFilters.names(remoteSessionDeviceFilterId).toMutableMap()
        remoteSessionAgentCatalog?.items.orEmpty().forEach { names[it.id] = it.name }
        remoteSessionAgentFilterId?.let { if (it !in names) names[it] = "当前 Agent" }
        return names.entries.map { it.key to it.value }.sortedBy { it.second.lowercase() }
    }

    private fun homeDevicePickerStatus(device: RemoteDesktop): String {
        val state = remoteDevicePresentation(device)
        if (!device.hasReadAccess) return state.title
        return when {
            state == RemoteDesktopVisualState.SYNC_ERROR -> "在线 · 记录同步异常"
            state == RemoteDesktopVisualState.STALE || state == RemoteDesktopVisualState.SYNC_UNKNOWN -> state.title
            device.availableForHomeTask -> "在线"
            device.isOnline && device.isSyncOnly -> "仅云端同步 · 可查看历史"
            state == RemoteDesktopVisualState.REMOTE_DISABLED -> "远控已关闭 · 可查看历史"
            state == RemoteDesktopVisualState.OFFLINE_AUTHORIZED -> "电脑离线 · 可查看历史"
            else -> "仅查看历史"
        }
    }

    private fun dismissHomeDevicePicker() {
        showHomeDevicePicker = false
        resetRemotePresenceDisplay()
    }

    private fun refreshHomeDevicePickerManually() {
        val now = SystemClock.elapsedRealtime()
        if (remoteLoading || !networkAvailable || now < homeDevicePickerManualRefreshUntil) return
        AppAnalytics.record(RLogAction.DEVICE, "operation" to "refresh", "entry" to "device_switcher")
        homeDevicePickerManualRefreshUntil = now + 3_000
        refreshHomeDevicePicker()
    }

    private fun refreshHomeDevicePicker() {
        if (showHomeDevicePicker && networkAvailable && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
            refreshRemoteDevices(refreshRecent = false)
        }
    }

    private fun resetRemotePresenceDisplay() {
        remotePresenceConfirmationJob?.cancel()
        remotePresenceConfirmationJob = null
        remotePresenceDisplay = RemoteDesktopPresenceDisplay()
        remoteSyncDisplay = RemoteDesktopPresenceDisplay.forSync()
        remoteDevicesSnapshotLoaded = false
        remoteDevicesRefreshPending = false
    }

    private fun scheduleRemotePresenceConfirmation() {
        if (!remotePresenceDisplay.needsConfirmation && !remoteSyncDisplay.needsConfirmation) {
            remotePresenceConfirmationJob?.cancel()
            remotePresenceConfirmationJob = null
            return
        }
        if (remotePresenceConfirmationJob != null || (screen != Screen.DEVICES && !showHomeDevicePicker) ||
            !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
        remotePresenceConfirmationJob = lifecycleScope.launch {
            delay(RemoteDesktopPresenceDisplay.CONFIRMATION_DELAY_MS)
            remotePresenceConfirmationJob = null
            remoteSyncDisplay = remoteSyncDisplay.expire(SystemClock.elapsedRealtime())
            remotePresenceDisplay = remotePresenceDisplay.expire(SystemClock.elapsedRealtime())
            scheduleRemotePresenceConfirmation()
            if (showHomeDevicePicker) refreshHomeDevicePicker()
            else if (screen == Screen.DEVICES) refreshRemoteDevices()
        }
    }

    private fun finishRemoteDevicesRefresh(generation: Int) {
        if (remoteDevicesLoadingGeneration != generation) return
        remoteLoading = false
        if (remoteDevicesRefreshPending) {
            remoteDevicesRefreshPending = false
            if (showHomeDevicePicker) refreshHomeDevicePicker()
            else if (screen == Screen.DEVICES && lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                refreshRemoteDevices()
            }
        }
    }

    private fun refreshRemoteDevices() = refreshRemoteDevices(refreshRecent = true)

    private fun refreshRemoteDevices(refreshRecent: Boolean) {
        if (!remoteSyncEnabled) return
        val owner = user ?: return
        if (remoteLoading) {
            remoteDevicesRefreshPending = true
            return
        }
        val expectedConnectivityRevision = connectivityRevision
        val generation = ++remoteGeneration
        remoteDevicesLoadingGeneration = generation
        val loadingStartedAt = SystemClock.elapsedRealtime()
        remoteLoading = true
        remoteError = null
        lifecycleScope.launch {
            val result = runCatching {
                val session = LoginGateway.currentSession(this@MainActivity)
                withContext(Dispatchers.IO) {
                    val client = remoteClient ?: RemoteDevicesClient(this@MainActivity)
                    val devices = if (client.isReady) {
                        try { client.devicesWithAutoAccess(remoteAutoAccessSuppressedDeviceIds) }
                        catch (error: RemoteApiException) {
                            if (error.httpStatus != 401) throw error
                            client.clearSession()
                            client.load(owner, session, remoteAutoAccessSuppressedDeviceIds)
                        }
                    } else client.load(owner, session, remoteAutoAccessSuppressedDeviceIds)
                    val connections = if (client.controlCapabilities?.deviceConnectionPolicy?.version == 2) {
                        runCatching { client.deviceConnections() }
                            .onFailure { Log.w("LobsterRenderer", "Connection snapshot refresh failed type=${it.javaClass.simpleName}") }
                            .getOrNull()
                    } else null
                    val mobileConnections = if (client.controlCapabilities?.let { capabilities ->
                            "mobile_connection_management_v1" in capabilities.capabilities &&
                                capabilities.mobileConnectionPolicy?.managementAvailable == true
                        } == true) {
                        runCatching { client.mobileConnections() }
                    } else null
                    Triple(devices, client, connections to mobileConnections)
                }
            }
            // Keep loading visible through the page entry animation, even with a fast response.
            delay(maxOf(0L, 400L - (SystemClock.elapsedRealtime() - loadingStartedAt)))
            if (remoteDevicesLoadingGeneration != generation) return@launch
            // A banner retry may have joined this device refresh while it was in flight.
            val requestedStatusId = retryDesktopId
            retryDesktopId = null
            if (generation != remoteGeneration || user?.userId != owner.userId ||
                connectivityRevision != expectedConnectivityRevision) {
                if (showHomeDevicePicker &&
                    networkAvailable && user?.userId == owner.userId) {
                    remoteDevicesRefreshPending = true
                }
                finishRemoteDevicesRefresh(generation)
                return@launch
            }
            result.onSuccess { (snapshot, client, connectionResults) ->
                val (connections, mobileConnections) = connectionResults
                remoteControlStateStale = false
                val clientChanged = installRemoteClient(client)
                activateRemoteRealtime(client)
                if ((screen == Screen.DEVICES || showHomeDevicePicker) &&
                    lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) {
                    remoteSyncDisplay = remoteSyncDisplay.update(snapshot.items, SystemClock.elapsedRealtime())
                    remotePresenceDisplay = remotePresenceDisplay.update(snapshot.items, SystemClock.elapsedRealtime())
                    remoteDevicesSnapshotLoaded = screen == Screen.DEVICES
                    scheduleRemotePresenceConfirmation()
                }
                val previousDetailDevice = remoteSnapshot?.items?.firstOrNull { it.id == selectedSession?.deviceId }
                publishRemoteDevices(snapshot)
                requestedStatusId?.let { id ->
                    val target = if (id.isEmpty()) selectedHomeDevice else snapshot.items.firstOrNull { it.id == id }
                    toast(t(when {
                        target == null && id.isNotEmpty() -> "设备已移除"
                        target?.availableForHomeTask == true && client.controlCapabilities?.canSendText == true -> "电脑已上线"
                        target?.isSyncOnly == true -> "电脑端仍未开启手机远程控制"
                        target?.connectionStatus == "offline" -> "电脑仍处于离线状态"
                        else -> "电脑暂未就绪，请稍后重试"
                    }))
                }
                selectedSession?.takeIf { screen == Screen.SESSION_DETAIL && !it.id.startsWith("pending:") }?.let { session ->
                    val updated = snapshot.items.firstOrNull { it.id == session.deviceId && it.hasReadAccess }
                    val controlsRestored = updated?.isOnline == true && !updated.isSyncOnly &&
                        (previousDetailDevice?.isSyncOnly == true || previousDetailDevice?.isOnline != true)
                    if (controlsRestored) refreshRemoteDetailMetadata()
                    val readError = detailReadErrorCode?.takeIf { remoteMessagesError != null && it.first == session.id }?.second
                    val needsSnapshot = !hasCurrentRemoteReadBaseline() || remoteDetailStaleSessionId == session.id || remoteMessagesError != null
                    if (!clientChanged && (shouldRecoverDesktopRead(previousDetailDevice, updated, readError, needsSnapshot) ||
                        controlsRestored && previousDetailDevice?.isSyncOnly == true)) {
                        refreshRemoteMessages()
                    }
                }
                confirmedDisconnections = reconcileDisconnectedDevices(confirmedDisconnections, connections)
                remoteConnectionSnapshot = connections
                mobileConnections?.fold(
                    onSuccess = {
                        remoteMobileConnectionSnapshot = it
                        remoteMobileConnectionError = null
                        Log.d("LobsterRenderer", "Mobile connection snapshot refreshed count=${it.items.size} " +
                            "presence=${it.presenceAvailable} used=${it.used ?: -1} limit=${it.limit} " +
                            "currentSlot=${it.currentDevice.occupiesSlot}")
                    },
                    onFailure = {
                        remoteMobileConnectionError = it.message ?: "App 连接加载失败，请稍后重试"
                        if (it is RemoteApiException && it.httpStatus == 429) {
                            // Only dismiss the presentation; do not retry or alter request timing.
                            remoteMobileConnectionErrorDismissJob = lifecycleScope.launch {
                                delay(4_000L)
                                remoteMobileConnectionError = null
                            }
                        }
                        Log.w("LobsterRenderer", "Mobile connection snapshot refresh failed type=${it.javaClass.simpleName}")
                    },
                ) ?: run {
                    remoteMobileConnectionSnapshot = null
                    remoteMobileConnectionError = null
                }
                val readableIds = snapshot.items.filter { it.hasReadAccess }.map { it.id }.toSet()
                remoteHistoryAgentFilters = remoteHistoryAgentFilters.retainDevices(readableIds)
                remoteSessions = remoteSessions.filter { it.deviceId in readableIds }
                remoteRecentSessions = remoteRecentSessions.filter { it.deviceId in readableIds }
                selectedSession?.let { selected ->
                    if (snapshot.items.none { it.id == selected.deviceId && it.hasReadAccess }) {
                        client.deleteCachedDevice(selected.deviceId)
                        remoteRealtime.watchSession(null, null)
                        selectedSession = null
                        closeUnavailableRemoteSessionDetail()
                    }
                }
                val resolved = RemoteDeviceSelection.homeTarget(selectedRemoteDeviceId, snapshot.items, keepHomeTarget)
                if (selectedRemoteDeviceId != resolved) {
                    selectRemoteDevice(resolved)
                } else if (refreshRecent) refreshRemoteRecentSessions()
                if (remoteSessionDeviceFilterId != null && snapshot.items.none {
                        it.id == remoteSessionDeviceFilterId && it.hasReadAccess
                    }) {
                    remoteSessionDeviceFilterId = null
                    remoteSessionAgentFilterId = null
                    remoteSessionAgentCatalog = null
                    remoteSessionAgentFilterAvailable = false
                    remoteSessionsLoaded = false
                    remoteSessions = emptyList()
                    remoteSessionsCursor = null
                }
                resolved?.let { id ->
                    val name = snapshot.items.firstOrNull { it.id == id }?.displayName
                    preferredRemoteDeviceName = name
                    savePreferredRemoteDevice(owner.userId, id, name)
                }
            }.onFailure {
                if (requestedStatusId != null) toast(t(RemoteCommandMessages.forError(it)))
                remoteSyncDisplay = remoteSyncDisplay.confirmationFailed()
                remotePresenceDisplay = remotePresenceDisplay.confirmationFailed()
                scheduleRemotePresenceConfirmation()
                remoteControlStateStale = true
                if (RemoteCachePolicy.accessRevoked(it)) {
                    remoteClient?.clearCachedProjection()
                    resetRemoteHistoryAgentFilters()
                    remoteRealtime.stop()
                    resetRemotePresenceDisplay()
                    remoteSnapshot = null
                    remoteSessionsLoaded = false
                    remoteSessions = emptyList()
                    invalidateRemoteRecentSessions(clear = true)
                    selectedSession = null
                    if (screen == Screen.SESSION_DETAIL) screen = Screen.DEVICES
                }
                remoteError = RemoteCommandMessages.forError(it)
            }
            finishRemoteDevicesRefresh(generation)
        }
    }

    private fun requestRemoteAccess(device: RemoteDesktop) {
        val client = remoteClient ?: run { refreshRemoteDevices(); return }
        val ownerId = user?.userId ?: return
        val generation = remoteGeneration
        remoteBusyDeviceId = device.id
        remoteError = null
        val analytics = AppAnalytics.begin(RLogAction.DEVICE, "operation" to "request_access",
            "connection_status" to RLogContract.connectionStatus(device.connectionStatus))
        lifecycleScope.launch {
            val result = runCatching {
                withContext(Dispatchers.IO) {
                    var request = client.submitAccess(device.id)
                    if (request.status == "pending") withContext(Dispatchers.Main.immediate) {
                        if (generation == remoteGeneration && user?.userId == ownerId) remoteApprovalPendingDeviceId = device.id
                    }
                    repeat(20) {
                        if (request.status != "pending") return@withContext request
                        delay(3_000)
                        request = client.accessStatus(request.id)
                    }
                    request
                }
            }
            result.onSuccess { analytics.record("end", if (it.status == "approved") "success" else if (it.status == "pending") "pending" else "rejected", "grant_status" to it.status) }.onFailure(analytics::failure)
            if (generation != remoteGeneration || user?.userId != ownerId) return@launch
            remoteBusyDeviceId = null
            remoteApprovalPendingDeviceId = null
            result.onSuccess { request ->
                when (request.status) {
                    "approved" -> { refreshRemoteDevices() }
                    "pending" -> remoteError = "等待电脑确认，请稍后刷新"
                    else -> remoteError = "连接申请未获批准（${request.status}）"
                }
            }.onFailure { remoteError = it.message ?: "连接申请失败，请稍后重试" }
        }
    }

    private fun retireRemoteDevice(device: RemoteDesktop) {
        val client = remoteClient ?: run { refreshRemoteDevices(); return }
        val ownerId = user?.userId ?: return
        val generation = remoteGeneration
        remoteBusyDeviceId = device.id
        remoteError = null
        val analytics = AppAnalytics.begin(RLogAction.DEVICE, "operation" to "remove_device",
            "connection_status" to RLogContract.connectionStatus(device.connectionStatus))
        lifecycleScope.launch {
            val result = runCatching { withContext(Dispatchers.IO) { client.retireDevice(device.id) } }
            analytics.result(result)
            if (generation != remoteGeneration || user?.userId != ownerId) return@launch
            remoteBusyDeviceId = null
            result.onSuccess {
                remoteAutoAccessSuppressedDeviceIds += device.id
                if (selectedRemoteDeviceId == device.id && !keepHomeTarget) selectedRemoteDeviceId = null
                refreshRemoteDevices()
            }.onFailure { remoteError = it.message ?: "移除设备失败，请稍后重试" }
        }
    }

    private fun disconnectRemoteMobileConnection(connection: RemoteMobileConnection) {
        val client = remoteClient ?: run { refreshRemoteDevices(); return }
        val ownerId = user?.userId ?: return
        val generation = remoteGeneration
        remoteBusyMobileDeviceId = connection.deviceId
        remoteMobileConnectionError = null
        val analytics = AppAnalytics.begin(RLogAction.DEVICE, "operation" to "disconnect_mobile")
        lifecycleScope.launch {
            val result = runCatching {
                withContext(Dispatchers.IO) { client.disconnectMobileConnection(connection) }
            }
            analytics.result(result)
            if (generation != remoteGeneration || user?.userId != ownerId) return@launch
            remoteBusyMobileDeviceId = null
            result.onSuccess { refreshRemoteDevices() }
                .onFailure {
                    remoteMobileConnectionError = it.message ?: "断开连接失败，请稍后重试"
                }
        }
    }

    private fun clearRemoteDevices(projectionDetached: Boolean = false) {
        completedUnreadSessionIDs = emptySet()
        partialReadReply = null
        displayedReadSeq = null
        remoteHistoryVisited = false
        explicitHistoryTarget = null
        explicitHistoryRevision++
        snapshotRetry.cancel()
        resetRemotePresenceDisplay()
        resetRemoteHistoryAgentFilters()
        remoteStopRequests.clear()
        remoteGeneration++
        remoteHomeSubmissionGeneration++
        remoteCommandGeneration++
        remoteRealtime.stop()
        remoteRefreshRunnable?.let(remoteRefreshHandler::removeCallbacks)
        remoteRefreshRunnable = null
        remoteCatalogPlan = RemoteCatalogRefreshPlan()
        remoteMetadataRequests.clear()
        remoteRefreshMetadataPending = false
        remoteRefreshDevicesPending = false
        remoteRefreshSessionsPending = false
        remoteRefreshDetailPending = false
        queuedAppliedRefresh = null
        if (!projectionDetached) remoteClient?.clearCachedProjection()
        remoteClient?.clearSession()
        remoteClient = null
        remoteSnapshot = null
        remoteConnectionSnapshot = null
        confirmedDisconnections = emptyMap()
        remoteMobileConnectionSnapshot = null
        remoteMobileConnectionError = null
        remoteBusyMobileDeviceId = null
        remoteMobileConnectionConfirmation = null
        remoteError = null
        remoteLoading = false
        remoteBusyDeviceId = null
        remoteApprovalPendingDeviceId = null
        remoteDeviceConfirmation = null
        remoteAutoAccessSuppressedDeviceIds.clear()
        selectedRemoteDeviceId = null
        preferredRemoteDeviceName = null
        fallbackHomeOptions = null
        remoteHomeMetadata = null
        remoteDeviceMetadataJob?.cancel()
        remoteDeviceMetadataLoader.invalidate()
        remoteDeviceMetadataLoading = false
        remoteHomeLoading = false
        remoteHomeError = null
        remoteHomeSubmitting = false
        remoteHomeSubmissionStatus = null
        selectedHomeAgentId = null
        selectedHomeModelKey = "__inherit_agent__"
        selectedHomeThinking = null
        showHomeModelPicker = false
        showHomeDevicePicker = false
        homeDevicePickerManualRefreshUntil = 0L
        dismissHomeAlert()
        remoteSessionDeviceFilterId = null
        remoteSessionAgentFilterId = null
        remoteSessionAgentCatalog = null
        remoteSessionAgentFilterAvailable = false
        remoteSessionFilterInitialized = false
        invalidateRemoteRecentSessions(clear = true)
        remoteSessionsLoaded = false
        remoteSessions = emptyList()
        remoteSessionsCursor = null
        remoteSessionsLoading = false
        remoteSessionsError = null
        selectedSession = null
        remoteConversationAlert = null
        showRemoteSessionMenu = false
        showRemoteDeleteConfirmation = false
        remoteSessionDeleting = false
        remoteSessionDeletionJob?.cancel()
        remoteSessionDeletionJob = null
        remoteSessionDeletingId = null
        remoteDeletionInbox = null
        remoteDeletedSessionIds = emptySet()
        openHistoryDrawer = false
        retryDesktopId = null
        remoteLocallyCreatedSessionIds = emptySet()
        remoteDetailDraft = ""
        clearRemoteDetailAttachments()
        showRemoteDetailAttachmentMenu = false
        pendingRemoteDetailCameraUri = null
        remoteDetailMetadata = null
        remoteDetailMetadataLoading = false
        detailModelDraftSubmission.selectionChanged()
        selectedDetailModelKey = "__keep_session__"
        selectedDetailThinking = null
        showDetailModelPicker = false
        remoteDetailSubmissionStatus = null
        remoteOptimisticContinuation = null
        remotePendingSend = null
        remoteCommandBusy = false
        remoteCommandCheck = null
        remoteCommandStoreBlocked = false
        remoteRestoreBlocked = false
        remoteCommandError = null
        remoteMessageGeneration++
        decisionReadySessionId = null
        remoteDetailStaleSessionId = null
        remotePartialReadSessionId = null
        remoteProjectionWaitingSessionId = null
        remoteControlStateStale = false
        remoteMessages = emptyList()
        remoteArtifacts = emptyList()
        artifactListDirty = true
        queuedArtifactRefresh = false
        hydratedArtifactIds.clear()
        artifactRetryAt = 0L
        artifactSnapshotRevision = null
        artifactCursors.clear()
        remoteArtifactsCursor = null
        remoteArtifactsLoading = false
        showRemoteArtifactsSheet = false
        loggedArtifactDiagnostics.clear()
        remoteApprovals = emptyList()
        submittedApprovalCommands.clear()
        remoteApprovalBusyId = null
        remoteQuestions = emptyList()
        remoteQuestionBusyId = null
        remoteMessagesCursor = null
        remoteHistoryLoaded = false
        remoteMessagesLoading = false
        remoteMessagesResolvingShortHistory = false
        remoteHistoryLoading = false
        remoteHistoryContinuation?.cancel()
        remoteHistoryContinuation = null
        remoteHistoryPagination.reset()
        remoteMessagesError = null
        remoteTools = emptyList()
        remoteToolsCursor = null
        remoteToolHistoryLoaded = false
        remoteToolsLoading = false
        remoteToolsError = null
        expandedToolGroups.clear()
        remoteAttachmentImages = emptyMap()
        remoteAttachmentImageLoading = emptySet()
        remoteAttachmentImageErrors = emptySet()
        remoteAttachmentFileBusyKey = null
        remoteAttachmentFileErrors = emptyMap()
        previewRemoteAttachment = null
        gallerySelection = null
        copiedRemoteMessageId = null
    }

    @Composable
    private fun UnavailableScreen(title: String, message: String) {
        PageScaffold(title, onBack = { screen = Screen.HOME }, centered = true) { modifier ->
            Column(modifier.navigationContentInset().padding(20.dp)) {
                Spacer(Modifier.height(40.dp))
                Card(colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
                    Column(Modifier.fillMaxWidth().padding(20.dp)) {
                        Text(title, style = LobsterTypography.CardTitle)
                        Spacer(Modifier.height(8.dp))
                        Text(message, color = MaterialTheme.colorScheme.onSurfaceVariant, style = LobsterTypography.Body)
                    }
                }
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun PageScaffold(title: String, onBack: () -> Unit,
                             onOpenDrawer: (() -> Unit)? = null,
                             centered: Boolean = false,
                             compactProfileHeader: Boolean = false,
                             headerHeight: androidx.compose.ui.unit.Dp = 64.dp,
                             backEnabled: Boolean = true,
                             closeNavigation: Boolean = false,
                             actions: @Composable () -> Unit = {},
                             scrollBehindNavigation: Boolean = true,
                             navigationGlass: Boolean = true,
                             secondaryHeader: @Composable () -> Unit = {},
                             containerColor: Color = MaterialTheme.colorScheme.background,
                             content: @Composable (Modifier) -> Unit) {
        NavigationGlassScaffold(
            containerColor = containerColor,
            glassEnabled = navigationGlass,
            topBar = {
                val navigation: @Composable () -> Unit = {
                    if (onOpenDrawer == null && closeNavigation) {
                        LobsterSheetCloseButton(t("关闭"), onBack, enabled = backEnabled)
                    } else Box(if (onOpenDrawer != null) Modifier.padding(start = 8.dp) else Modifier) {
                        IconButton(onClick = onOpenDrawer ?: onBack, enabled = backEnabled, modifier = Modifier.size(48.dp)) {
                            if (onOpenDrawer != null) DrawerMenuIcon(t("打开菜单"))
                            else if (compactProfileHeader) ProfileNavigationIcon(LobsterIconName.ChevronLeft, t("返回"))
                            else LobsterBackIcon()
                        }
                    }
                }
                Column {
                if (centered) CenterAlignedTopAppBar(
                    expandedHeight = if (compactProfileHeader) 56.dp else headerHeight,
                    title = {
                        if (compactProfileHeader) Text(t(title),
                            color = titleTextColor(),
                            style = LobsterTypography.NavigationTitle)
                        else Text(t(title), color = titleTextColor(), style = LobsterTypography.NavigationTitle)
                    },
                    navigationIcon = navigation, actions = { actions() },
                    colors = TopAppBarDefaults.centerAlignedTopAppBarColors(
                        containerColor = Color.Transparent),
                ) else TopAppBar(
                    title = { Text(t(title), style = LobsterTypography.NavigationTitle) },
                    navigationIcon = navigation, actions = { actions() },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.Transparent),
                )
                secondaryHeader()
                }
            },
        ) { padding ->
            androidx.compose.runtime.CompositionLocalProvider(
                LocalNavigationContentTop provides if (scrollBehindNavigation) padding.calculateTopPadding() else 0.dp
            ) {
                content(Modifier.fillMaxSize().padding(
                    top = if (scrollBehindNavigation) 0.dp else padding.calculateTopPadding(),
                    bottom = padding.calculateBottomPadding()))
            }
        }
    }

    @Composable
    private fun Avatar(letter: String, size: Int) {
        Box(Modifier.size(size.dp).background(Color.Black, CircleShape), contentAlignment = Alignment.Center) {
            if (letter == "人") LobsterIcon(LobsterIconName.UserFilled, (size * 0.45f).dp,
                tint = Color.White)
            else Text(letter, color = Color.White, fontSize = (size * 0.4f).sp)
        }
    }

    private fun requestCode(openCodePage: Boolean) {
        if (busy) return
        if (!agreed) { loginCodeError = "请先阅读并同意服务协议和个人信息处理规则。"; return }
        val requestedPhone = loginNumber ?: return
        val remaining = codeCooldowns.remaining(requestedPhone)
        if (remaining > 0) {
            if (openCodePage) {
                loginCodeError = null
                startCountdown(remaining)
                screen = Screen.LOGIN_CODE
            }
            return
        }
        busy = true
        loginCodeError = null
        upstreamSms = null
        upstreamSmsPhone = null
        upstreamSmsError = null
        val analytics = AppAnalytics.begin(RLogAction.AUTH, "operation" to "send_code")
        val requestedScreen = screen
        Log.i("LobsterRenderer", "SMS request invoked")
        runCatching {
            LoginGateway.sendCode(this, requestedPhone) { result ->
                analytics.result(result)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    busy = false
                    Log.i("LobsterRenderer", "SMS request completed success=${result.isSuccess}")
                    if (screen != requestedScreen || loginNumber != requestedPhone) return@runOnUiThread
                    result.onSuccess {
                        codeCooldowns.record(requestedPhone)
                        code = ""
                        if (openCodePage) screen = Screen.LOGIN_CODE
                        startCountdown(codeCooldowns.remaining(requestedPhone))
                    }.onFailure {
                        if (it is com.youdao.lobsterai.auth.AuthSmsRequired) {
                            upstreamSmsPhone = requestedPhone
                            upstreamSms = it
                            Log.i("LobsterRenderer", "Upstream SMS instructions shown")
                        } else loginCodeError = it.message?.trim()?.takeIf(String::isNotEmpty) ?: "发送验证码失败，请重试"
                    }
                }
            }
        }.onFailure {
            analytics.failure(it)
            busy = false
            loginCodeError = it.message?.trim()?.takeIf(String::isNotEmpty) ?: "登录服务不可用，请重试"
            Log.w("LobsterRenderer", "SMS request failed before callback type=${it.javaClass.simpleName}")
        }
    }

    private fun verifyUpstreamSms() {
        if (busy) return
        val challenge = upstreamSms ?: return
        val requestedPhone = upstreamSmsPhone ?: return
        if (loginNumber != requestedPhone) { upstreamSms = null; upstreamSmsPhone = null; return }
        val analytics = AppAnalytics.begin(RLogAction.AUTH, "operation" to "verify_sent_sms")
        busy = true
        upstreamSmsError = null
        Log.i("LobsterRenderer", "Upstream SMS confirmation invoked")
        runCatching {
            LoginGateway.verifySentSms(this, requestedPhone) { result ->
                analytics.result(result)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (upstreamSms !== challenge || loginNumber != requestedPhone ||
                        screen !in setOf(Screen.LOGIN_PHONE, Screen.LOGIN_CODE)) {
                        busy = false
                        return@runOnUiThread
                    }
                    Log.i("LobsterRenderer", "Upstream SMS confirmation completed success=${result.isSuccess}")
                    result.onSuccess {
                        upstreamSms = null
                        upstreamSmsPhone = null
                        exchangePhoneLogin()
                    }.onFailure {
                        busy = false
                        upstreamSmsError = it.message?.takeIf(String::isNotBlank) ?: "短信验证未完成，请稍候重试。"
                    }
                }
            }
        }.onFailure {
            analytics.failure(it)
            busy = false
            upstreamSmsError = it.message?.takeIf(String::isNotBlank) ?: "短信验证服务暂不可用，请重试。"
        }
    }

    private fun verify(value: String) {
        val requestedPhone = loginNumber ?: return
        val analytics = AppAnalytics.begin(RLogAction.AUTH, "operation" to "verify_code")
        busy = true
        runCatching {
            LoginGateway.verifyCode(this, requestedPhone, value) { result ->
                analytics.result(result)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    result.onSuccess { exchangePhoneLogin() }
                        .onFailure { busy = false; code = ""; loginCodeError = it.message?.takeIf(String::isNotBlank) ?: "验证码校验失败" }
                }
            }
        }.onFailure { analytics.failure(it); busy = false; code = ""; toast(it.message ?: "登录失败") }
    }

    private fun exchangePhoneLogin() {
        val analytics = AppAnalytics.begin(RLogAction.AUTH, "operation" to "login")
        runCatching {
            LoginGateway.exchangePhoneLogin(this) { result ->
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    result.onSuccess {
                        code = ""
                        upstreamSms = null
                        screen = Screen.LOGIN_METHOD
                        discoverWorkspaces(analytics)
                    }.onFailure { analytics.failure(it); busy = false; code = ""; toast(it.message ?: "登录失败") }
                }
            }
        }.onFailure { analytics.failure(it); busy = false; code = ""; toast(it.message ?: "登录失败") }
    }

    private fun discoverWorkspaces() {
        if (workspaceStage == WorkspaceStage.FAILED) discoverWorkspaces(AppAnalytics.begin(RLogAction.AUTH, "operation" to "login"))
    }

    private fun discoverWorkspaces(analytics: AnalyticsOperation) {
        val generation = LoginGateway.sessionGeneration()
        val environment = AppConfiguration.capture()
        fun current() = generation == LoginGateway.sessionGeneration() && environment === AppConfiguration.capture()
        fun failed(error: Exception) {
            if (!current()) return
            analytics.failure(error)
            workspaceStage = WorkspaceStage.FAILED
            workspaceOffer = null
            workspaceChoice = null
        }
        workspaceStage = WorkspaceStage.LOADING
        lifecycleScope.launch {
            try {
                val session = LoginGateway.currentSession(this@MainActivity)
                val offer = withContext(Dispatchers.IO) { LoginGateway.discover(applicationContext, session) }
                if (!current()) return@launch
                workspaceOffer = offer
                workspaceChoice = choose@{ team ->
                    if (!current() || workspaceOffer !== offer || workspaceChoice == null) return@choose
                    workspaceChoice = null
                    if (offer.teams.isNotEmpty()) workspaceStage = WorkspaceStage.ENTERING
                    lifecycleScope.launch select@{
                        try {
                            val tokens = withContext(Dispatchers.IO) { LoginGateway.select(applicationContext, offer, team) }
                            if (!current() || workspaceOffer !== offer) return@select
                            val identity = LoginGateway.currentSession(this@MainActivity).identity
                            require(identity.accountId == session.identity.accountId && identity.ydUserId == session.identity.ydUserId)
                            completeLogin(LoginGateway.installWorkspace(applicationContext, identity, team, tokens), analytics)
                        } catch (error: Exception) { failed(error) }
                    }
                }
                if (offer.teams.isEmpty()) workspaceChoice?.invoke(null)
                else workspaceStage = WorkspaceStage.CHOOSING
            } catch (error: Exception) { failed(error) }
        }
    }

    private fun completeLogin(account: LoginUser, analytics: AnalyticsOperation) {
        workspaceStage = null
        workspaceChoice = null
        workspaceOffer = null
        code = ""
        agreed = false
        user = account
        busy = false
        AndroidAttribution.loggedIn(this@MainActivity, account.ownerId)
        analytics.loginSucceeded()
        feedbackState.configure(account.ownerId)
        FeedbackDiagnostics.configure(applicationContext, account.ownerId)
        screen = if (scheduleAfterLogin) Screen.SCHEDULES
            else profileLoginReturn?.takeIf { target -> target.first == account.ownerId }?.second ?: Screen.HOME
        scheduleAfterLogin = false
        profileLoginReturn = null
        if (checkInLoginEnvironment === AppConfiguration.capture()) checkInLoginReturnRevision++
        checkInLoginEnvironment = null
    }

    private fun clearSignedInState(logoutProvider: Boolean = true, manualLogout: Boolean = false) {
        workspaceStage = null
        workspaceChoice = null
        workspaceOffer = null
        busy = false
        workspace?.resetSchedules(deleted = !logoutProvider)
        scheduleAfterLogin = false
        code = ""
        agreed = false
        searchReturnSession = null
        searchReturnScreen = Screen.HOME
        taskSearchState = TaskSearchState()
        searchEntry++
        checkInLoginEnvironment = null
        mediaPermissionNotice = null
        AppAnalytics.record(RLogAction.AUTH, "operation" to "clear_session")
        cancelVoiceInput()
        cancelPendingDraftSave()
        val owner = user?.userId
        val client = remoteClient
        val commands = remoteCommandStore
        user = null
        if (logoutProvider) runCatching { LoginGateway.logout(this@MainActivity) }
        accounts.clear()
        val deleteProjection = if (manualLogout && owner != null) client?.detachCachedProjection() else null
        clearHomeAttachments()
        feedbackState.configure(null)
        FeedbackDiagnostics.configure(applicationContext, null)
        resetProfile()
        clearRemoteDevices(projectionDetached = deleteProjection != null)
        if (owner != null) {
            val cleanup: () -> Unit = {
                runCatching { commands.clearOwner(owner) }
                runCatching { client?.clearInputRecovery(owner) }
                runCatching { client?.clearProtectedDownloads(owner) }
                deleteProjection?.invoke()
            }
            if (manualLogout) LogoutCleanup.start(cleanup) else cleanup()
        }
    }

    private fun drawerPlanName(): String? {
        if (profileOwnerId != user?.userId) return null
        if (user?.enterpriseId != null) return profileContent?.team?.team?.name
        val subscription = profileContent?.subscription ?: return null
        return if (subscription.isTrial) t("免费版")
        else subscription.displayName(languageStore.language) ?: t("查看套餐")
    }

    private fun profilePlanName(): String {
        val subscription = profileContent?.subscription ?: return "—"
        return if (subscription.isTrial) t("免费版") else subscription.displayName(languageStore.language) ?: "—"
    }

    private suspend fun loadProfileIfNeeded(account: LoginUser, force: Boolean = false) {
        if (user?.userId != account.userId) return
        if (profileOwnerId != account.userId) {
            profileLoadGeneration += 1
            profileOwnerId = account.userId
            profileRefreshRequested = false
            profileContent = null
            profileError = null
            profileLoading = false
        }
        if (profileLoading) {
            if (force) profileRefreshRequested = true
            return
        }
        if (profileContent != null && !force) return
        loadProfile(account)
    }

    private fun reloadProfile(account: LoginUser) {
        lifecycleScope.launch { loadProfileIfNeeded(account, force = true) }
    }

    private suspend fun loadProfile(account: LoginUser) {
        if (profileLoading || user?.userId != account.userId) return
        profileLoading = true
        profileError = null
        profileLoadGeneration += 1
        val generation = profileLoadGeneration
        val provider = profileProvider
        val result = withContext(Dispatchers.IO) {
            runCatching {
                val session = LoginGateway.currentSession(this@MainActivity)
                provider.fetch(account, ProfileCredentials(session.sessionCookie, session.loginCookie))
            }
        }
        if (generation != profileLoadGeneration || user?.userId != account.userId) return
        profileLoading = false
        result.onSuccess { content ->
            profileContent = content
            Log.i("LobsterProfile", "Profile refreshed subscription_available=${content.subscription != null}")
            val updated = accounts.updateProfileNickname(account, content.nickname)
            if (user?.ownerId == account.ownerId) user = updated
        }
            .onFailure {
                profileError = it.message ?: "个人资料加载失败"
                Log.w("LobsterProfile", "Profile refresh failed")
            }
        if (profileRefreshRequested) {
            profileRefreshRequested = false
            Log.d("LobsterProfile", "Coalesced profile refresh started")
            reloadProfile(account)
        }
    }

    private fun resetProfile() {
        usageOwner = null
        usagePages.clear()
        profileLoadGeneration += 1
        profileOwnerId = null
        profileRefreshRequested = false
        profileContent = null
        profileLoading = false
        profileError = null
    }

    private fun startCountdown(durationMs: Long) {
        timer?.cancel()
        secondsRemaining = ((durationMs + 999) / 1000).toInt()
        timer = object : CountDownTimer(durationMs, 1_000) {
            override fun onTick(millisUntilFinished: Long) { secondsRemaining = ((millisUntilFinished + 999) / 1000).toInt() }
            override fun onFinish() { secondsRemaining = 0 }
        }.start()
    }

    private fun confirmLeaveCode() { if (!busy) { loginCodeError = null; screen = Screen.LOGIN_PHONE } }
    private fun remoteDevicePreferenceKey(ownerId: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest("${AppConfiguration.environment.name}|$ownerId".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun loadPreferredRemoteDevice(ownerId: String): String? =
        getSharedPreferences("remote_device_preferences_v1", MODE_PRIVATE)
            .getString(remoteDevicePreferenceKey(ownerId), null)

    private fun loadPreferredRemoteDeviceName(ownerId: String): String? =
        getSharedPreferences("remote_device_preferences_v1", MODE_PRIVATE)
            .getString("${remoteDevicePreferenceKey(ownerId)}_name", null)

    private fun savePreferredRemoteDevice(ownerId: String, deviceId: String, deviceName: String?) {
        if (deviceId.isBlank()) return
        getSharedPreferences("remote_device_preferences_v1", MODE_PRIVATE).edit()
            .putString(remoteDevicePreferenceKey(ownerId), deviceId)
            .apply { if (!deviceName.isNullOrBlank()) putString("${remoteDevicePreferenceKey(ownerId)}_name", deviceName) }
            .apply()
    }

    private fun homeSelectionKey(ownerId: String, deviceId: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest("${AppConfiguration.environment.name}|$ownerId|$deviceId".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun resetHomeAgentForComputerSwitch(ownerId: String, previous: String?, next: String?) {
        if (!HomeAgentPolicy.switched(previous, next) || next == null) return
        getSharedPreferences("remote_home_selection_v1", MODE_PRIVATE).edit()
            .remove("${homeSelectionKey(ownerId, next)}_agent").apply()
    }

    private fun restoreHomeSelections(ownerId: String, deviceId: String, metadata: RemoteHomeMetadata?, options: HomeDeviceOptions = preferredHomeOptions) {
        val prefs = getSharedPreferences("remote_home_selection_v1", MODE_PRIVATE)
        val key = homeSelectionKey(ownerId, deviceId)
        val savedAgent = prefs.getString("${key}_agent", null)
        options.agentId.value = HomeAgentPolicy.restored(savedAgent)
        val savedModel = prefs.getString("${key}_model", "__inherit_agent__") ?: "__inherit_agent__"
        options.modelKey.value = savedModel.takeIf { value ->
            value == "__inherit_agent__" || metadata?.models.orEmpty().any { it.key == value && it.available }
        } ?: "__inherit_agent__"
        val model = metadata?.models.orEmpty().firstOrNull { it.key == options.modelKey.value }
        val savedThinking = prefs.getString("${key}_thinking", null)
        options.thinking.value = savedThinking?.takeIf { it in model?.thinkingOptions.orEmpty() }
            ?: model?.defaultThinking
    }

    private fun saveHomeSelections(deviceId: String?, options: HomeDeviceOptions = preferredHomeOptions) {
        val ownerId = user?.userId ?: return
        if (deviceId.isNullOrBlank()) return
        val key = homeSelectionKey(ownerId, deviceId)
        getSharedPreferences("remote_home_selection_v1", MODE_PRIVATE).edit()
            .putString("${key}_agent", options.agentId.value)
            .putString("${key}_model", options.modelKey.value)
            .apply {
                if (options.thinking.value.isNullOrBlank()) remove("${key}_thinking")
                else putString("${key}_thinking", options.thinking.value)
            }
            .apply()
    }

    private fun recordNavigation(page: String, entry: String) {
        AppAnalytics.record(RLogAction.NAVIGATION, "page" to page, "entry" to entry)
    }

    private fun prepareComputerHistory() {
        if (remoteHistoryVisited) return
        remoteHistoryVisited = true
        resetRemoteHistoryAgentFilters()
        remoteGeneration++
        remoteSessionFilterInitialized = true
        remoteSessionDeviceFilterId = null
        remoteSessionAgentFilterId = null
        remoteSessionAgentCatalog = null
        remoteSessionAgentFilterAvailable = false
        remoteSessionsLoaded = false
        remoteSessions = emptyList()
        remoteSessionsCursor = null
        remoteSessionsLoading = false
        remoteSessionsError = null
        Log.i("LobsterRenderer", "History opened; computer_filter=all agent_filter=all")
    }

    private fun openPromotion(promotions: MobilePromotions, link: String) {
        when (link) {
            MobileRoute.TRIAL -> {
                if (!promotions.openTrial()) return
                purchaseReturnScreen = screen
                requireLogin(Screen.PROFILE_TRIAL)
            }
            MobileRoute.PURCHASE -> { purchaseReturnScreen = screen; requireLogin(Screen.PROFILE_PURCHASE) }
            MobileRoute.PROFILE -> { profileReturnScreen = screen; requireLogin(Screen.PROFILE) }
            MobileRoute.USAGE -> { usageReturnScreen = screen; requireLogin(Screen.PROFILE_USAGE) }
            else -> if (MobileRoute.web(link)) runCatching {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link).normalizeScheme()).addCategory(Intent.CATEGORY_BROWSABLE))
            }.onFailure { toast(promotionText("无法打开链接", "Unable to open link")) }
        }
    }

    private fun requireLogin(target: Screen) {
        if (user == null) screen = Screen.LOGIN_METHOD
        else {
            if (screen == target) return
            // Start before composition so cached device rows cannot flash on entry.
            if (target == Screen.DEVICES && remoteSyncEnabled) refreshRemoteDevices()
            if (target == Screen.SESSIONS && workspace?.cloud != true && screen != Screen.CLOUD_DETAIL)
                prepareComputerHistory()
            recordNavigation(RLogContract.page(target.name), analyticsNavigationEntry ?: RLogContract.page(screen.name))
            screen = target
        }
    }

    private fun validPolicyUrl(raw: String): Boolean = LegalDocumentUrl.isAllowed(raw)

    private fun openPolicy(title: String, raw: String) {
        if (!validPolicyUrl(raw)) { toast("政策页面尚未配置"); return }
        val category = when (raw) {
            BuildConfig.TERMS_URL -> "terms"
            BuildConfig.PRIVACY_URL -> "privacy"
            BuildConfig.PERSONAL_INFORMATION_URL -> "personal_information"
            BuildConfig.THIRD_PARTY_SHARING_URL -> "third_party_sharing"
            CLOSURE_NOTICE_URL -> "closure_notice"
            CLOSURE_MANUAL_URL -> "closure_manual"
            else -> null
        }
        category?.let { AppAnalytics.record(RLogAction.HELP, "operation" to "open_document", "page" to RLogContract.page(screen.name), "category" to it) }
        legalDocument = LegalDocument(title, raw.trim(), screen)
        screen = Screen.LEGAL_DOCUMENT
    }

    private fun closeLegalDocument() {
        screen = legalDocument?.returnScreen?.takeUnless { it == Screen.LEGAL_DOCUMENT } ?: Screen.HOME
        legalDocument = null
    }

    private fun pageVisualKey(page: Screen): String = when (page) {
        Screen.AGENT_SETTINGS -> "agent-settings:${agentSettingsRequest?.entryId}"
        Screen.CLOUD_DETAIL -> "cloud:${workspace?.taskId}"
        Screen.SESSION_DETAIL -> "detail:${selectedSession?.id}"
        Screen.SESSIONS -> "history:$remoteHistoryFilterGeneration"
        Screen.TASK_SEARCH -> "search:$searchEntry"
        else -> page.name
    }

    // Preview destination only. back() remains the sole owner of navigation and guards.
    private fun backPreviewScreen(): Screen? = when (screen) {
        Screen.PROFILE -> profileReturnScreen.takeUnless { it == Screen.SESSION_DETAIL && selectedSession == null } ?: Screen.HOME
        Screen.AGENT_SETTINGS -> agentSettingsReturnScreen.takeUnless { it == Screen.SESSION_DETAIL && selectedSession == null } ?: Screen.HOME
        Screen.PROFILE_PURCHASE, Screen.PROFILE_TRIAL -> purchaseReturnScreen.takeUnless { it == Screen.SESSION_DETAIL && selectedSession == null } ?: Screen.HOME
        Screen.PROFILE_USAGE -> usageReturnScreen.takeUnless { it == Screen.SESSION_DETAIL && selectedSession == null } ?: Screen.HOME
        Screen.PROFILE_PRICING, Screen.PROFILE_BILLING, Screen.PROFILE_LANGUAGE, Screen.PROFILE_FONT_SIZE,
        Screen.PROFILE_STORAGE, Screen.PROFILE_PRIVACY, Screen.PROFILE_HELP, Screen.PROFILE_ABOUT -> Screen.PROFILE
        Screen.SESSIONS -> historyReturnScreen
        Screen.PROFILE_USAGE_ACTIVITY -> Screen.PROFILE_USAGE
        Screen.PROFILE_FEEDBACK -> Screen.PROFILE_HELP
        Screen.DEVICES -> Screen.HOME
        Screen.LOGIN_METHOD -> if (requiresLogin) null else Screen.HOME
        Screen.LOGIN_PHONE -> Screen.LOGIN_METHOD
        Screen.ACCOUNT_CLOSURE -> if (user == null) Screen.HOME else Screen.PROFILE
        Screen.LEGAL_DOCUMENT -> legalDocument?.returnScreen
        Screen.CLOUD_DETAIL -> cloudOrigin
        Screen.SESSION_DETAIL -> sessionDetailBackScreen
        else -> null
    }

    private fun back() {
        if (screen == Screen.PROFILE_STORAGE && storageCleaning) return
        when (screen) {
            Screen.AGENT_SETTINGS -> closeAgentSettings()
            Screen.ACCOUNT_CLOSURE -> if (accountClosure.phase != ClosurePhase.SUBMITTING)
                screen = if (user == null) Screen.HOME else Screen.PROFILE
            Screen.HOME -> finish()
            Screen.PROFILE -> screen = profileReturnScreen.takeUnless {
                it == Screen.SESSION_DETAIL && selectedSession == null
            } ?: Screen.HOME
            Screen.DEVICES -> screen = Screen.HOME
            Screen.SESSIONS -> {
                if (profileReturnScreen == Screen.SESSIONS) profileReturnScreen = Screen.HOME
                screen = historyReturnScreen
            }
            Screen.TASK_SEARCH -> {
                val previous = searchReturnSession
                if (searchReturnScreen == Screen.CLOUD_DETAIL && searchReturnCloudTask != null)
                    openCloudTask(checkNotNull(searchReturnCloudTask), searchReturnCloudOrigin)
                else if (searchReturnScreen == Screen.SESSION_DETAIL && previous != null)
                    openRemoteSession(previous, searchReturnDetailOrigin, userInitiated = false)
                else screen = searchReturnScreen.takeUnless {
                    it == Screen.TASK_SEARCH || it == Screen.SESSION_DETAIL || it == Screen.CLOUD_DETAIL
                } ?: Screen.HOME
            }
            Screen.CLOUD_DETAIL -> {
                resetCloudInput(clearHome = false)
                workspace?.scheduleNavigation?.runTarget = null
                screen = cloudOrigin
            }
            Screen.SCHEDULES -> screen = Screen.HOME
            Screen.SESSION_DETAIL -> leaveRemoteSessionDetail()
            Screen.PROFILE_PURCHASE, Screen.PROFILE_TRIAL -> screen = purchaseReturnScreen.takeUnless {
                it == Screen.SESSION_DETAIL && selectedSession == null
            } ?: Screen.HOME
            Screen.PROFILE_USAGE -> screen = backPreviewScreen() ?: Screen.PROFILE
            Screen.PROFILE_PRICING, Screen.PROFILE_BILLING, Screen.PROFILE_LANGUAGE, Screen.PROFILE_FONT_SIZE, Screen.PROFILE_STORAGE, Screen.PROFILE_PRIVACY, Screen.PROFILE_HELP, Screen.PROFILE_ABOUT -> screen = Screen.PROFILE
            Screen.PROFILE_USAGE_ACTIVITY -> screen = Screen.PROFILE_USAGE
            Screen.PROFILE_FEEDBACK -> if (!feedbackState.busy) {
                if (!feedbackState.success && (feedbackState.hasContent || feedbackState.importing)) feedbackState.confirmDiscard = true
                else { feedbackState.reset(); screen = Screen.PROFILE_HELP }
            }
            Screen.LEGAL_DOCUMENT -> closeLegalDocument()
            Screen.LOGIN_METHOD -> closeLogin()
            Screen.LOGIN_PHONE -> screen = Screen.LOGIN_METHOD
            Screen.LOGIN_CODE -> confirmLeaveCode()
        }
    }

    private fun t(source: String): String = L10n.source(source, languageStore.language)

    /** Localizes legacy source strings at the UI boundary while semantic resource keys migrate. */
    @Composable
    private fun Text(
        text: String,
        modifier: Modifier = Modifier,
        color: Color = Color.Unspecified,
        fontSize: androidx.compose.ui.unit.TextUnit = androidx.compose.ui.unit.TextUnit.Unspecified,
        fontWeight: FontWeight? = null,
        fontFamily: FontFamily? = null,
        textAlign: TextAlign? = null,
        overflow: TextOverflow = TextOverflow.Clip,
        softWrap: Boolean = true,
        maxLines: Int = Int.MAX_VALUE,
        minLines: Int = 1,
        style: androidx.compose.ui.text.TextStyle = androidx.compose.material3.LocalTextStyle.current,
    ) = androidx.compose.material3.Text(
        text = t(text), modifier = modifier, color = color, fontSize = fontSize,
        fontWeight = fontWeight, fontFamily = fontFamily, textAlign = textAlign,
        overflow = overflow, softWrap = softWrap, maxLines = maxLines, minLines = minLines,
        style = style,
    )

    @Composable
    private fun Text(
        text: androidx.compose.ui.text.AnnotatedString,
        modifier: Modifier = Modifier,
        color: Color = Color.Unspecified,
        fontSize: androidx.compose.ui.unit.TextUnit = androidx.compose.ui.unit.TextUnit.Unspecified,
        fontWeight: FontWeight? = null,
        fontFamily: FontFamily? = null,
        textAlign: TextAlign? = null,
        overflow: TextOverflow = TextOverflow.Clip,
        softWrap: Boolean = true,
        maxLines: Int = Int.MAX_VALUE,
        minLines: Int = 1,
        style: androidx.compose.ui.text.TextStyle = androidx.compose.material3.LocalTextStyle.current,
    ) = androidx.compose.material3.Text(
        text = text, modifier = modifier, color = color, fontSize = fontSize,
        fontWeight = fontWeight, fontFamily = fontFamily, textAlign = textAlign,
        overflow = overflow, softWrap = softWrap, maxLines = maxLines, minLines = minLines,
        style = style,
    )

    private fun toast(message: String) {
        val text = t(message)
        runOnUiThread {
            inAppToastMessage = text
            inAppToastToken++
        }
    }
}

private object MessageFooterLayout {
    val ContentSpacing = 2.dp
    val TextSize = 12.sp
    val IconSize = 14.dp
    val ButtonWidth = 32.dp
    val ButtonHeight = 48.dp
    // Match timestamp-to-icon whitespace to the gap between centered icons.
    val TimestampTrailingPadding = (ButtonWidth - IconSize) / 2
    val TopPadding = 2.dp
}

@Composable
internal fun PolicyWebContent(url: String, modifier: Modifier = Modifier, enableScript: Boolean = false) {
    var progress by remember(url) { mutableIntStateOf(0) }
    Box(modifier) {
        AndroidView(
            factory = { context ->
                WebView(context).apply {
                    // This page computes its rem layout from the viewport in JavaScript.
                    settings.javaScriptEnabled = enableScript
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    webChromeClient = object : WebChromeClient() {
                        override fun onProgressChanged(view: WebView?, newProgress: Int) {
                            progress = newProgress.coerceIn(0, 100)
                        }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean =
                            !LegalDocumentUrl.isAllowed(request?.url?.toString().orEmpty())

                        @Suppress("DEPRECATION")
                        override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean =
                            !LegalDocumentUrl.isAllowed(url.orEmpty())
                    }
                    loadUrl(url)
                }
            },
            modifier = Modifier.fillMaxSize(),
            onRelease = { webView ->
                webView.stopLoading()
                webView.webChromeClient = null
                webView.webViewClient = WebViewClient()
                webView.destroy()
            },
        )
        if (progress < 100) {
            LinearProgressIndicator(Modifier.fillMaxWidth().align(Alignment.TopCenter))
        }
    }
}
