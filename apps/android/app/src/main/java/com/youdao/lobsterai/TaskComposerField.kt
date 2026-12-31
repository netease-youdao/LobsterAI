package com.youdao.lobsterai

import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.android.awaitFrame
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.font.FontWeight
import android.util.Log
import androidx.compose.animation.core.tween
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class TaskComposerStopControl(
    val isEnabled: Boolean,
    val isStopping: Boolean,
    val action: () -> Unit,
    val onQueueSend: (() -> Unit)? = null,
)

/** The same compact task input is used by Home and remote conversation detail. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TaskComposerField(
    modifier: Modifier = Modifier,
    compactHomeLayout: Boolean = false,
    text: String,
    onTextChange: (String) -> Unit,
    placeholder: String,
    hasAttachments: Boolean = false,
    inputLocked: Boolean = false,
    onLockedTap: () -> Unit = {},
    canSend: Boolean = true,
    // Dictation may remain available while the remote computer cannot accept messages.
    canStartVoiceInput: Boolean = canSend,
    onAttachment: () -> Unit,
    onVoice: (restoreFocus: Boolean) -> Unit,
    voiceLevel: () -> Float = { 0f },
    voiceStartedAt: Long = 0L,
    voicePhase: VoiceInputPhase = VoiceInputPhase.IDLE,
    onVoiceFinish: () -> Unit = {},
    onVoiceCancel: () -> Unit = {},
    onVoiceInvalidated: () -> Unit = {},
    textFocusRequest: Int = 0,
    onTextFocusRequestConsumed: (Int) -> Unit = {},
    onEditingChanged: ((Boolean) -> Unit)? = null,
    onSend: () -> Unit,
    attachmentPreview: (@Composable () -> Unit)? = null,
    stopControl: TaskComposerStopControl? = null,
    attachmentEnabled: Boolean = true,
    selectedSkills: List<CloudSkill> = emptyList(),
    skillsEditable: Boolean = false,
    onRemoveSkill: (CloudSkill) -> Unit = {},
    contextHeader: (@Composable () -> Unit)? = null,
    openSkills: (() -> Unit)? = null,
    inlineModel: (@Composable () -> Unit)? = null,
    permissionControl: (@Composable () -> Unit)? = null,
) {
    val hasContent = text.isNotBlank() || hasAttachments
    val actions = TaskComposerActionPolicy.resolve(hasContent, canSend, stopControl != null, canStartVoiceInput)
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val textFocusRequester = remember { FocusRequester() }
    // Keep selection and IME composition locally; callers still own the plain draft.
    var fieldValueState by remember { mutableStateOf(TextFieldValue(text)) }
    val fieldValue = ComposerEditorPolicy.reconcileDraft(fieldValueState, text)
    var lastTextValue by remember(text) { mutableStateOf(text) }
    SideEffect {
        if (fieldValue != fieldValueState) {
            fieldValueState = fieldValue
        }
    }
    val dark = isLobsterInDarkTheme()
    val inputTextStyle = LobsterTypography.Body.copy(
        fontSize = 16.sp, lineHeight = 23.sp, fontWeight = FontWeight.Normal,
        letterSpacing = 0.sp, color = if (dark) LobsterColors.DarkComposerText else LobsterColors.ComposerText,
    )
    val showsVoiceInput = voicePhase != VoiceInputPhase.IDLE && stopControl == null
    // The editor leaves composition in voice mode. Its focus/layout state must
    // not survive that removal and briefly expand the next, unfocused editor.
    var textFocused by remember(showsVoiceInput) { mutableStateOf(false) }
    val surfaceFocused = textFocused || showsVoiceInput
    val shadowFocus = androidx.compose.animation.core.animateFloatAsState(
        if (surfaceFocused) 1f else 0f,
        androidx.compose.animation.core.tween(180), label = "composerShadowFocus")

    var editorTouchActive by remember(showsVoiceInput) { mutableStateOf(false) }
    var editorLayoutExpanded by remember(showsVoiceInput) { mutableStateOf(false) }
    var expanded by remember { mutableStateOf(false) }
    var restoreFocusRequest by remember { mutableStateOf(0) }
    if (onEditingChanged != null) LaunchedEffect(textFocused, expanded, restoreFocusRequest) {
        onEditingChanged(textFocused || expanded || restoreFocusRequest > 0)
    }
    var contentHeightPx by remember { mutableStateOf(0) }
    val localDensity = LocalDensity.current
    val imeBottom = WindowInsets.ime.getBottom(localDensity)
    val imeTargetBottom = WindowInsets.imeAnimationTarget.getBottom(localDensity)
    // Keep the toolbar in place between blur and IME dismissal. Switch layout at
    // the system's dismissal start, not on a separate timer or at animation end.
    LaunchedEffect(textFocused, editorTouchActive, imeTargetBottom) {
        editorLayoutExpanded = ComposerEditorPolicy.expandedLayout(
            wasExpanded = editorLayoutExpanded,
            focused = textFocused,
            touchActive = editorTouchActive,
            imeTargetBottom = imeTargetBottom,
        )
    }
    // Window bounds stay independent of adjustResize, so the IME is subtracted once.
    val view = LocalView.current
    val configuration = LocalConfiguration.current
    val windowHeightPx = remember(view, configuration.screenHeightDp, configuration.screenWidthDp) {
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            view.context.getSystemService(android.view.WindowManager::class.java).currentWindowMetrics.bounds.height()
        } else view.resources.displayMetrics.heightPixels
    }
    val bottomInset = if (imeBottom > 0) imeBottom else WindowInsets.safeDrawing.getBottom(localDensity)
    val visibleHeight = (windowHeightPx - bottomInset - WindowInsets.safeDrawing.getTop(localDensity)) / localDensity.density
    // Match the compact home editor while retaining space for scaled text.
    val editorBottomPadding = if (compactHomeLayout) 9.dp else 12.dp
    val editorVerticalPadding = 12.dp + editorBottomPadding
    val minimumEditorHeight = with(localDensity) { 23.sp.toDp() + editorVerticalPadding }.coerceAtLeast(44.dp)
    val skillRowHeight = if (selectedSkills.isEmpty()) 0.dp else composerSkillRowHeight
    val maximumEditorHeight = ComposerEditorPolicy.maximumHeight(visibleHeight - skillRowHeight.value, hasAttachments).dp
        .coerceAtLeast(minimumEditorHeight)
    var voiceDraftPreview by remember { mutableStateOf(false) }
    var previousVoicePhase by remember { mutableStateOf(voicePhase) }
    LaunchedEffect(voicePhase, text) {
        if (text.isEmpty()) voiceDraftPreview = false
        if (previousVoicePhase == VoiceInputPhase.TRANSCRIBING && voicePhase == VoiceInputPhase.IDLE && text.isNotEmpty()) {
            voiceDraftPreview = true
        }
        previousVoicePhase = voicePhase
    }
    val multilineEditor = editorLayoutExpanded || voiceDraftPreview
    val reachesMaximum = multilineEditor && contentHeightPx >= with(localDensity) { maximumEditorHeight.roundToPx() }

    fun updateValue(value: TextFieldValue) {
        fieldValueState = value
        if (lastTextValue != value.text) {
            lastTextValue = value.text
            onTextChange(value.text)
        }
    }
    fun submit(endEditing: () -> Unit) {
        if (!hasContent || !canSend) return
        // Commit local composing text and close the active input session before
        // the page can clear its draft. Late IME edits must not restore that text.
        updateValue(fieldValueState.copy(composition = null))
        endEditing()
        expanded = false
        onSend()
    }
    val currentValue by rememberUpdatedState(fieldValue)
    val currentUpdate by rememberUpdatedState<(TextFieldValue) -> Unit>(::updateValue)
    val platformToolbar = LocalTextToolbar.current
    val toolbar = remember(view, platformToolbar) { ComposerTextToolbar(view, platformToolbar) }
    SideEffect {
        toolbar.onSelect = if (text.isEmpty()) null else ({ currentUpdate(ComposerEditorPolicy.selectWord(currentValue)) })
        toolbar.onNewline = {
            Log.d("LobsterRenderer", "Composer menu newline requested")
            currentUpdate(ComposerEditorPolicy.insertNewline(currentValue))
        }
    }
    DisposableEffect(toolbar) { onDispose { toolbar.dispose() } }
    LaunchedEffect(restoreFocusRequest, inputLocked) {
        if (restoreFocusRequest > 0 && !inputLocked && !showsVoiceInput) {
            awaitFrame()
            textFocusRequester.requestFocus()
            keyboardController?.show()
        }
        restoreFocusRequest = 0
    }
    LaunchedEffect(showsVoiceInput) {
        if (showsVoiceInput) {
            expanded = false
            toolbar.hide()
            focusManager.clearFocus()
            keyboardController?.hide()
        }
    }

    val currentVoicePhase by rememberUpdatedState(voicePhase)
    val currentVoiceInvalidated by rememberUpdatedState(onVoiceInvalidated)
    var voiceDraftAtStart by remember { mutableStateOf<String?>(null) }
    DisposableEffect(Unit) {
        onDispose {
            if (currentVoicePhase != VoiceInputPhase.IDLE) {
                Log.d("LobsterRenderer", "Composer voice invalidated reason=detached phase=$currentVoicePhase")
            }
            currentVoiceInvalidated()
        }
    }
    LaunchedEffect(text, voicePhase, canStartVoiceInput, stopControl != null) {
        if (voicePhase != VoiceInputPhase.IDLE &&
            (!canStartVoiceInput || stopControl != null || voiceDraftAtStart?.let { it != text } == true)) {
            val reason = when {
                stopControl != null -> "stop_control"
                !canStartVoiceInput -> "voice_input_unavailable"
                else -> "draft_changed"
            }
            Log.d("LobsterRenderer", "Composer voice invalidated reason=$reason phase=$voicePhase")
            currentVoiceInvalidated()
        }
    }
    LaunchedEffect(textFocusRequest, showsVoiceInput, inputLocked) {
        if (textFocusRequest > 0 && !inputLocked && !showsVoiceInput) {
            fieldValueState = fieldValue.copy(selection = TextRange(text.length), composition = null)
            textFocusRequester.requestFocus()
            keyboardController?.show()
            // The page owns the pending request. A component-local marker is lost on navigation.
            onTextFocusRequestConsumed(textFocusRequest)
            Log.d("LobsterRenderer", "Composer edit focus request consumed chars=${text.length} request=$textFocusRequest")
        }
    }
    @Composable fun composerActions() {
        val home = contextHeader != null
        val actionSize = Modifier.size(width = 40.dp, height = 44.dp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            permissionControl?.invoke()
            if (actions.showVoice) {
                IconButton(
                    onClick = {
                        updateValue(fieldValue.copy(composition = null))
                        voiceDraftAtStart = text
                        onVoice(textFocused)
                    },
                    enabled = actions.voiceEnabled,
                    modifier = actionSize.alpha(if (actions.voiceEnabled) 1f else if (home) .38f else .42f).semantics {
                        contentDescription = L10n.source("语音输入")
                    },
                ) { LobsterIcon(LobsterIconName.Microphone, 20.dp, Modifier.offset(x = if (permissionControl != null) (-3).dp else 0.dp)) }
            }

            if (stopControl != null) {
                val queueSend = stopControl.onQueueSend
                val showQueueSend = hasContent && queueSend != null && stopControl.isEnabled && !stopControl.isStopping
                if (showQueueSend) {
                    IconButton(
                        onClick = {
                            updateValue(fieldValueState.copy(composition = null))
                            focusManager.clearFocus(); keyboardController?.hide()
                            expanded = false
                            queueSend()
                        },
                        modifier = actionSize.semantics {
                            contentDescription = L10n.source("加入待发队列")
                        },
                    ) {
                        Box(
                            Modifier.size(32.dp).background(
                                if (dark) LobsterColors.DarkComposerSendBackground else LobsterColors.ComposerSendBackground,
                                CircleShape,
                            ),
                            contentAlignment = Alignment.Center,
                        ) {
                            LobsterIcon(
                                LobsterIconName.SendArrow,
                                16.dp,
                                tint = if (dark) LobsterColors.DarkComposerSendForeground else LobsterColors.ComposerSendForeground,
                            )
                        }
                    }
                }
                IconButton(
                    onClick = {
                        focusManager.clearFocus(); keyboardController?.hide()
                        stopControl.action()
                    },
                    enabled = stopControl.isEnabled && !stopControl.isStopping,
                    modifier = actionSize.semantics {
                        contentDescription = L10n.source(if (stopControl.isStopping) "正在停止当前任务" else "停止当前任务")
                    },
                ) {
                    val subtleStop = showQueueSend
                    val stopBg = when {
                        subtleStop && dark -> Color(0xFF272B3A)
                        subtleStop -> Color(0xFFF3F4F6)
                        !stopControl.isEnabled && !stopControl.isStopping && dark -> LobsterColors.DarkComposerSendDisabledBackground
                        !stopControl.isEnabled && !stopControl.isStopping -> LobsterColors.ComposerSendDisabledBackground
                        dark -> LobsterColors.DarkComposerSendBackground
                        else -> LobsterColors.ComposerSendBackground
                    }
                    val stopIconColor = when {
                        subtleStop && dark -> Color.White
                        subtleStop -> Color(0xFF111827)
                        dark -> LobsterColors.DarkComposerSendForeground
                        else -> LobsterColors.ComposerSendForeground
                    }
                    val stopModifier = Modifier.size(32.dp)
                        .alpha(if (stopControl.isStopping) 0.62f else 1f)
                        .background(stopBg, CircleShape)
                        .then(if (subtleStop) Modifier.border(.5.dp, modalBorderColor(), CircleShape) else Modifier)
                    Box(stopModifier, contentAlignment = Alignment.Center) {
                        Box(Modifier.size(10.dp).background(stopIconColor, RoundedCornerShape(2.5.dp)))
                    }
                }
            } else if (actions.showSend) {
                IconButton(onClick = {
                    submit { focusManager.clearFocus(); keyboardController?.hide() }
                }, enabled = actions.sendEnabled,
                    modifier = actionSize.semantics {
                        contentDescription = L10n.source(if (actions.sendEnabled) "发送" else "暂不可发送")
                    }) {
                    Box(Modifier.size(32.dp).background(
                        when {
                            !actions.sendEnabled && dark -> LobsterColors.DarkComposerSendDisabledBackground
                            !actions.sendEnabled -> LobsterColors.ComposerSendDisabledBackground
                            dark -> LobsterColors.DarkComposerSendBackground
                            else -> LobsterColors.ComposerSendBackground
                        }, CircleShape), contentAlignment = Alignment.Center) {
                        LobsterIcon(LobsterIconName.SendArrow, 16.dp, tint = when {
                            !actions.sendEnabled && dark -> LobsterColors.DarkComposerSendDisabledForeground
                            !actions.sendEnabled -> LobsterColors.ComposerSendDisabledForeground
                            dark -> LobsterColors.DarkComposerSendForeground
                            else -> LobsterColors.ComposerSendForeground
                        })
                    }
                }
            }
        }
    }
    @Composable fun editor(requester: FocusRequester, fullscreen: Boolean = false) {
        val editorToolbar = if (fullscreen) LocalTextToolbar.current else toolbar
        CompositionLocalProvider(LocalTextToolbar provides editorToolbar) {
            if (inputLocked) {
                Box(Modifier.fillMaxWidth().heightIn(min = minimumEditorHeight)
                    .clickable(onClick = onLockedTap).padding(vertical = 12.dp)) {
                    Text(L10n.source(placeholder), style = inputTextStyle, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            } else BasicTextField(
                value = fieldValue, onValueChange = ::updateValue,
                modifier = Modifier.fillMaxWidth().focusRequester(requester)
                    .onFocusChanged {
                        if (!fullscreen && textFocused != it.isFocused) {
                            textFocused = it.isFocused
                            if (!it.isFocused) toolbar.hide()
                            Log.d("LobsterRenderer", "Composer focus changed focused=${it.isFocused}")
                        }
                    }
                    .then(if (fullscreen) Modifier else Modifier.pointerInput(Unit) {
                        // Observe before BasicTextField handles focus; never consume events.
                        try {
                            awaitPointerEventScope {
                                while (true) {
                                    val event = awaitPointerEvent(PointerEventPass.Initial)
                                    editorTouchActive = event.changes.any { it.pressed }
                                }
                            }
                        } finally {
                            editorTouchActive = false
                        }
                    })
                    .then(if (fullscreen) Modifier.fillMaxSize() else Modifier.heightIn(min = minimumEditorHeight,
                        max = if (multilineEditor) maximumEditorHeight else minimumEditorHeight))
                    .padding(top = 12.dp, bottom = if (fullscreen) 12.dp else editorBottomPadding,
                        end = if (!fullscreen && reachesMaximum) 44.dp else 0.dp),
                readOnly = expanded && !fullscreen,
                singleLine = false,
                textStyle = inputTextStyle, cursorBrush = SolidColor(LobsterColors.Accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Default),
                onTextLayout = { layout ->
                    if (!fullscreen) {
                        val height = layout.size.height + with(localDensity) { editorVerticalPadding.roundToPx() }
                        if (contentHeightPx != height) contentHeightPx = height
                    }
                },
                decorationBox = { innerField ->
                    Box(contentAlignment = Alignment.TopStart) {
                        if (text.isEmpty()) Text(L10n.source(placeholder), style = inputTextStyle,
                            color = if (dark) LobsterColors.DarkPlaceholderText else LobsterColors.PlaceholderText,
                            maxLines = 1)
                        innerField()
                    }
                },
            )
        }
    }
    @Composable fun resizeButton(fullscreen: Boolean, onClick: () -> Unit) {
        IconButton(onClick = onClick, modifier = Modifier.size(44.dp).semantics {
            contentDescription = L10n.source(if (fullscreen) "缩小输入框" else "放大输入框")
        }) {
            Box(Modifier.size(32.dp).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape),
                contentAlignment = Alignment.Center) {
                LobsterIcon(if (fullscreen) LobsterIconName.ComposerCollapse else LobsterIconName.ComposerExpand,
                    18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    val homeContext = contextHeader != null
    val radius = 24.dp
    val shape = HomePanelShape(radius)
    val elevated = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val outerBorder by androidx.compose.animation.animateColorAsState(
        when {
            surfaceFocused && dark -> LobsterColors.DarkComposerFocusedBorder
            surfaceFocused -> LobsterColors.ComposerFocusedBorder
            dark -> LobsterColors.DarkComposerBorder
            else -> LobsterColors.ComposerBorder
        }, label = "composerBorder")
    Surface(
        modifier = modifier.fillMaxWidth().homeSoftShadow(radius,
            if (dark) LobsterColors.DarkComposerShadow else LobsterColors.ComposerShadow,
            8.dp, 2.dp, focusedRadius = 10.dp, focusedOffsetY = 3.dp,
            focusedColor = Color.Black.copy(alpha = if (dark) .28f else .06f),
            focusProgress = { shadowFocus.value })
            .homePanelBorder(shape, .75.dp, outerBorder),
        shape = shape,
        color = if (!homeContext) elevated else if (dark) Color(0xFF12151E) else Color(0xFFF3F4F8),
    ) {
        Column {
            contextHeader?.invoke()
            val nested = if (homeContext) Modifier.clip(shape).background(elevated) else Modifier
            Column(nested.padding(vertical = 4.dp)) {
                if (selectedSkills.isNotEmpty()) {
                    val editorHeight = if (editorLayoutExpanded) with(localDensity) { contentHeightPx.toDp() }
                        .coerceIn(minimumEditorHeight, maximumEditorHeight) else minimumEditorHeight
                    val remaining = visibleHeight.dp - 220.dp - editorHeight - if (hasAttachments) 80.dp else 0.dp
                    val limit = minOf(visibleHeight.dp / 3, remaining).coerceAtLeast(skillRowHeight)
                    SelectedSkillChips(selectedSkills, skillsEditable, limit, onRemoveSkill)
                }
                attachmentPreview?.invoke()
                if (showsVoiceInput) {
                    if (text.isNotBlank()) Text(text, modifier = Modifier.fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp), style = inputTextStyle,
                        maxLines = 4, overflow = TextOverflow.Ellipsis)
                    VoiceDictationBar(voicePhase, voiceStartedAt, voiceLevel, text.isBlank(), onVoiceCancel, onVoiceFinish)
                } else Box(Modifier.fillMaxWidth()
                    .padding(top = 4.dp, bottom = 4.dp)) {
                    // Keep the editor and toolbar at stable positions across focus changes.
                    Column(Modifier.fillMaxWidth()) {
                        Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                            editor(textFocusRequester)
                            if (reachesMaximum) Box(Modifier.align(Alignment.TopEnd)) {
                                resizeButton(false) {
                                    toolbar.hide()
                                    expanded = true
                                    Log.d("LobsterRenderer", "Composer expanded editor opened")
                                }
                            }
                        }
                        Spacer(Modifier.height(if (homeContext) 46.dp else 48.dp))
                    }
                    Row(Modifier.fillMaxWidth().align(Alignment.BottomCenter).padding(start = 6.dp, end = if (homeContext) 8.dp else 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(if (homeContext) 4.dp else 8.dp)) {
                        if (attachmentEnabled) IconButton(onClick = onAttachment, enabled = !inputLocked, modifier = Modifier.size(44.dp).semantics {
                            contentDescription = L10n.source("添加附件")
                        }) { LobsterIcon(LobsterIconName.ComposerAdd, 24.dp, tint = titleTextColor().copy(alpha = if (inputLocked) .35f else 1f)) }
                        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.weight(1f, fill = false)) { inlineModel?.invoke() }
                            if (openSkills != null) Box(Modifier.clickable(enabled = skillsEditable, onClick = openSkills)
                                .heightIn(min = 44.dp).alpha(if (skillsEditable) 1f else .45f), contentAlignment = Alignment.Center) {
                                val active = selectedSkills.isNotEmpty()
                                val accent = MaterialTheme.colorScheme.primary
                                Row(Modifier.heightIn(min = 30.dp).background(if (active) accent.copy(alpha = .1f) else Color.Transparent,
                                    CircleShape).padding(horizontal = if (active) 10.dp else 6.dp),
                                    horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                                    LobsterIcon(LobsterIconName.Puzzle, 15.dp, tint = if (active) accent else MaterialTheme.colorScheme.onSurfaceVariant)
                                    Text(L10n.source("技能") + if (active) " · ${selectedSkills.size}" else "",
                                        fontSize = 13.5.sp, fontWeight = FontWeight.Medium, maxLines = 1,
                                        color = if (active) accent else MaterialTheme.colorScheme.onSurface)
                                }
                            }
                        }
                        composerActions()
                    }
                }
            }
        }
    }
    if (expanded && !showsVoiceInput) {
        LobsterDialog(onDismissRequest = { toolbar.hide(); expanded = false; restoreFocusRequest++ },
            properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
            val expandedRequester = remember { FocusRequester() }
            val dialogKeyboard = LocalSoftwareKeyboardController.current
            val dialogView = LocalView.current
            val dialogPlatformToolbar = LocalTextToolbar.current
            val dialogToolbar = remember(dialogView, dialogPlatformToolbar) {
                ComposerTextToolbar(dialogView, dialogPlatformToolbar)
            }
            SideEffect {
                dialogToolbar.onSelect = toolbar.onSelect
                dialogToolbar.onNewline = toolbar.onNewline
            }
            DisposableEffect(dialogToolbar) { onDispose { dialogToolbar.dispose() } }
            LaunchedEffect(inputLocked) { if (inputLocked) expanded = false else { awaitFrame(); expandedRequester.requestFocus(); dialogKeyboard?.show() } }
            Surface(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.union(WindowInsets(top = 48.dp))), shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                color = modalSurfaceColor(), border = BorderStroke(1.dp, modalBorderColor())) {
                Column(Modifier.fillMaxSize().padding(16.dp)) {
                    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.TopEnd) {
                        resizeButton(true) {
                            toolbar.hide(); expanded = false; restoreFocusRequest++
                            Log.d("LobsterRenderer", "Composer expanded editor collapsed")
                        }
                    }
                    Box(Modifier.weight(1f)) {
                        CompositionLocalProvider(LocalTextToolbar provides dialogToolbar) {
                            editor(expandedRequester, fullscreen = true)
                        }
                    }
                }
            }
        }
    }
}

/** Shared footer metrics. System/navigation insets remain owned by the page. */
@Composable
internal fun ComposerGenerationNotice(modifier: Modifier = Modifier) {
    // Use actual bottom IME coverage, not editor focus (hardware keyboards keep the footer).
    // Read raw insets: ancestors may already consume them for keyboard avoidance.
    if (WindowInsets.ime.getBottom(LocalDensity.current) > 0) {
        Spacer(modifier.fillMaxWidth().height(12.dp))
        return
    }

    Text(
        L10n.source("内容由 AI 生成，仅供参考"),
        modifier = modifier.fillMaxWidth().padding(top = 8.dp),
        textAlign = TextAlign.Center,
        maxLines = 1,
        color = if (isLobsterInDarkTheme()) LobsterColors.DarkGenerationNoticeText else LobsterColors.GenerationNoticeText,
        style = LobsterTypography.GenerationNotice,
    )
}

/** Presentation only: the host places this outside its safe/IME insets.
 * No pointer handlers are installed, so the composer's ongoing drag keeps ownership.
 */
