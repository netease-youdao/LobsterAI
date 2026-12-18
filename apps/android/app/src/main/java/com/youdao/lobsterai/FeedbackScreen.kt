package com.youdao.lobsterai

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.result.PickVisualMediaRequest
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

// iOS Color.gray resolves to systemGray in both appearances.
private val FeedbackRemoveColor = Color(0xFF8E8E93)

internal fun feedbackText(zh: String, en: String, language: AppLanguage) = if (language == AppLanguage.ENGLISH) en else zh

@Composable
internal fun FeedbackScreen(state: FeedbackState, language: AppLanguage, modifier: Modifier = Modifier,
    onSubmit: () -> Unit, onPolicy: () -> Unit, onDiscard: () -> Unit, onLogin: () -> Unit, onSuccess: () -> Unit) {
    fun t(zh: String, en: String) = feedbackText(zh, en, language)
    val dark = isLobsterInDarkTheme()
    val surface = profileCanvas()
    val elevated = if (dark) LobsterColors.DarkElevatedSurface else LobsterColors.ElevatedSurface
    val primary = if (dark) LobsterColors.DarkPrimaryText else LobsterColors.PrimaryText
    val secondary = if (dark) LobsterColors.DarkCatalogSecondaryText else LobsterColors.CatalogSecondaryText
    val border = if (dark) LobsterColors.DarkSubtleBorder else LobsterColors.SubtleBorder
    val action = if (dark) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface
    val onAction = if (dark) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText
    val context = LocalContext.current
    val fontScale = LocalDensity.current.fontScale
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    fun dismissKeyboard() { focus.clearFocus(); keyboard?.hide(); state.commitEditor() }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia((FeedbackLimits.IMAGES - state.draft.images.size).coerceAtLeast(2))) { uris -> state.importImages(context, uris) }
    val singlePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) state.importImages(context, listOf(uri)) }
    var preview by remember { mutableStateOf<FeedbackImage?>(null) }
    var showImport by remember { mutableStateOf(false) }
    LaunchedEffect(state.importing) { showImport = false; if (state.importing) { delay(250); showImport = true } }
    LaunchedEffect(state.notice?.first) { state.notice?.first?.let { id -> delay(3500); state.dismissNotice(id) } }
    // Close a preview if an account change/reset removed its source image.
    LaunchedEffect(state.draft.images) { if (preview != null && state.draft.images.none { it.id == preview?.id }) preview = null }
    Column(modifier.fillMaxSize().background(surface)) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().align(Alignment.TopCenter)
                .verticalScroll(rememberScrollState()).navigationContentInset().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(18.dp)) {
                if (state.success) {
                    Column(Modifier.fillMaxWidth().padding(vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(18.dp)) {
                        LobsterIcon(LobsterIconName.CheckCircleFilled, 52.dp,
                            tint = if (dark) LobsterColors.DarkCatalogSuccess else LobsterColors.CatalogSuccess)
                        Text(t("反馈已提交", "Feedback submitted"),
                            color = primary,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                            style = LobsterTypography.SectionTitle)
                        Text(t("感谢你的反馈，我们会认真查看。", "Thank you for your feedback. We will review it carefully."), color = secondary, textAlign = TextAlign.Center, style = LobsterTypography.Body)
                        Text(t("反馈编号：${state.submittedID}", "Reference: ${state.submittedID}"), color = secondary, style = LobsterTypography.SecondaryBody)
                        FeedbackAction(onClick = onSuccess, modifier = Modifier.clip(RoundedCornerShape(12.dp)).background(action)
                            .padding(horizontal = 32.dp).heightIn(min = 48.dp)) {
                            Text(t("完成", "Done"), color = onAction, style = LobsterTypography.CardTitle)
                        }
                    }
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(t("反馈类型", "Feedback type"),
                            color = primary,
                            modifier = Modifier.semantics { heading() },
                            style = LobsterTypography.CardTitle)
                        FeedbackCategories(state, language, secondary, action, onAction)
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(t("反馈内容", "Description"),
                                color = primary,
                                modifier = Modifier.weight(1f).alignByBaseline().semantics { heading() },
                                style = LobsterTypography.CardTitle)
                            Text("${state.draft.content.length} / 10,000",
                                color = secondary,
                                modifier = Modifier.alignByBaseline().semantics { contentDescription = t("已输入 ${state.draft.content.length}，共可输入 10,000 个字符", "${state.draft.content.length} of 10,000 characters") },
                                style = LobsterTypography.Caption)
                        }
                        Column(Modifier.fillMaxWidth().profileCard()) {
                            BasicTextField(value = state.editor, onValueChange = state::setText, enabled = !state.busy,
                                modifier = Modifier.fillMaxWidth().height((180 * fontScale).dp).padding(16.dp)
                                    .semantics { contentDescription = t("反馈内容", "Description") },
                                textStyle = LobsterContentTypography.bodyLarge.copy(color = primary, fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp),
                                cursorBrush = SolidColor(primary), decorationBox = { input ->
                                    Box {
                                        if (state.editor.text.isEmpty()) Text(
                                            if (state.draft.category == FeedbackCategory.AI_REPORT)
                                                t("请描述需要举报的 AI 内容及原因，并提供相关截图，便于我们核查。", "Describe the AI content you are reporting and why. Include relevant screenshots to help us review it.")
                                            else t("请描述遇到的问题或建议。提供操作步骤、预期结果或截图，有助于我们更快定位。", "Describe your issue or suggestion. Include steps, the expected result, or screenshots to help us investigate."),
                                            color = drawerPalette().secondary, fontSize = 16.sp, lineHeight = 24.sp, letterSpacing = 0.sp, style = LobsterContentTypography.bodyLarge)
                                        input()
                                    }
                                })
                            if (state.draft.images.isNotEmpty()) {
                                BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
                                    val columns = ((maxWidth + 12.dp) / 106.dp).toInt().coerceAtLeast(1)
                                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        state.draft.images.withIndex().toList().chunked(columns).forEach { row ->
                                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                                row.forEach { (index, image) ->
                                                    key(image.id) {
                                                        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                                                            FeedbackThumbnail(image, index, language, enabled = !state.busy,
                                                                preview = { dismissKeyboard(); preview = image }, remove = { state.remove(image.id) })
                                                        }
                                                    }
                                                }
                                                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
                                            }
                                        }
                                    }
                                }
                            }
                            HorizontalDivider(Modifier.padding(horizontal = 16.dp), thickness = 0.5.dp, color = border)
                            Row(Modifier.fillMaxWidth().padding(end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                                val canAdd = !state.busy && !state.importing && state.draft.images.size < FeedbackLimits.IMAGES
                                FeedbackAction(onClick = {
                                    dismissKeyboard()
                                    try {
                                        val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                        if (state.draft.images.size == FeedbackLimits.IMAGES - 1) singlePicker.launch(request) else picker.launch(request)
                                    }
                                    catch (_: Exception) { state.report(FeedbackError.PICKER) }
                                }, enabled = canAdd, modifier = Modifier.heightIn(min = 48.dp).padding(horizontal = 16.dp)
                                    .alpha(if (state.busy || showImport && state.importing || state.draft.images.size >= FeedbackLimits.IMAGES) 0.45f else 1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        ProfileSymbol(R.drawable.profile_photo, 16.dp, primary)
                                        Text(t("添加图片", "Add images"), color = primary, style = LobsterTypography.SecondaryBody)
                                    }
                                }
                                Spacer(Modifier.weight(1f))
                                if (showImport && state.importing) {
                                    LobsterActivityIndicator(Modifier.semantics { contentDescription = t("正在读取图片…", "Reading images…") }, color = secondary)
                                    FeedbackAction(onClick = state::cancelImport, modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)) {
                                        Text(t("取消", "Cancel"), color = primary, style = LobsterTypography.SecondaryBody)
                                    }
                                } else Text("${state.draft.images.size}/10", color = secondary, style = LobsterTypography.Caption)
                            }
                        }
                        Text(t("最多 10 张，单张 5 MB 以内", "Up to 10 images, no more than 5 MB each"), color = secondary, style = LobsterTypography.SecondaryBody)
                    }
                    Column(Modifier.profileCard().padding(horizontal = 18.dp, vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).toggleable(state.draft.includeLogs,
                            enabled = !state.busy, role = Role.Switch, onValueChange = state::setLogs), verticalAlignment = Alignment.CenterVertically) {
                            Text(t("附上诊断日志", "Include diagnostic logs"),
                                color = primary,
                                modifier = Modifier.weight(1f),
                                style = LobsterTypography.CardTitle)
                            Spacer(Modifier.width(8.dp))
                            LobsterSwitchTrack(state.draft.includeLogs, enabled = !state.busy)
                        }
                        val policy = buildAnnotatedString {
                            append(t("日志包含运行状态、设备信息及订阅诊断信息，仅用于排查问题，最大 50 MB。详见 ", "Logs include app status, device information and subscription diagnostics for troubleshooting (up to 50 MB). See "))
                            withLink(LinkAnnotation.Clickable("privacy", TextLinkStyles(SpanStyle(color = secondary,
                                textDecoration = TextDecoration.Underline)), linkInteractionListener = { if (!state.busy) { dismissKeyboard(); onPolicy() } })) {
                                append(t("《个人信息处理规则》", "Personal Information Processing Rules"))
                            }
                        }
                        Text(policy, color = secondary, style = LobsterTypography.SecondaryBody)
                    }
                    if (state.notice?.second == FeedbackError.LOGIN) TextButton(onClick = onLogin, enabled = !state.busy) { Text(t("重新登录", "Sign in again"), style = LobsterTypography.ButtonLabel) }
                }
            }
            state.notice?.second?.let { error ->
                Surface(color = action, contentColor = onAction, shape = RoundedCornerShape(12.dp),
                    modifier = Modifier.align(Alignment.BottomCenter).padding(horizontal = 24.dp).padding(bottom = 16.dp)
                        .widthIn(max = 520.dp).semantics { liveRegion = LiveRegionMode.Polite }) {
                    Text(t(error.zh, error.en),
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 12.dp),
                        textAlign = TextAlign.Center,
                        style = LobsterTypography.Body)
                }
            }
        }
        if (!state.success) {
            HorizontalDivider(thickness = 0.5.dp, color = border)
            val hasContent = state.busy || (!(showImport && state.importing) && state.editor.text.isNotBlank())
            Box(Modifier.widthIn(max = 720.dp).fillMaxWidth().align(Alignment.CenterHorizontally).padding(horizontal = 16.dp, vertical = 12.dp)) {
                FeedbackAction(onClick = { dismissKeyboard(); onSubmit() },
                    enabled = !state.busy && !state.importing && state.editor.text.isNotBlank(),
                    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(if (hasContent) action else border).heightIn(min = 56.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        if (state.busy) LobsterActivityIndicator(color = onAction)
                        Text(when(state.stage) {
                            "logs" -> t("正在打包诊断日志…", "Preparing diagnostic logs…")
                            "uploading" -> t("正在提交反馈…", "Submitting feedback…")
                            "preparing" -> t("正在准备…", "Preparing…")
                            else -> t("提交反馈", "Submit feedback")
                        },
                            color = if (hasContent) onAction else secondary,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(vertical = 4.dp),
                            style = LobsterTypography.CardTitle)
                    }
                }
            }
        }
    }
    preview?.let { FeedbackImagePreview(it, language) { preview = null } }
    if (state.confirmDiscard) LobsterConfirmationDialog(
        title = t("放弃这次反馈？", "Discard this feedback?"),
        message = t("返回后，已填写的内容和图片不会保存。", "Your description and selected images will not be saved."),
        cancelTitle = t("继续编辑", "Keep editing"), confirmTitle = t("放弃反馈", "Discard"),
        onCancel = { state.confirmDiscard = false }, onConfirm = onDiscard)
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FeedbackCategories(state: FeedbackState, language: AppLanguage, secondary: Color, action: Color, onAction: Color) {
    val option: @Composable (FeedbackCategory, Modifier) -> Unit = { category, modifier ->
        val selected = state.draft.category == category
        Box(modifier.heightIn(min = 44.dp).clip(RoundedCornerShape(10.dp))
            .background(if (selected) action else Color.Transparent)
            .selectable(selected, enabled = !state.busy, role = Role.Tab, onClick = { state.setCategory(category) })
            .padding(horizontal = 6.dp, vertical = 8.dp), contentAlignment = Alignment.Center) {
            Text(feedbackText(category.zh, category.en, language), textAlign = TextAlign.Center,
                color = if (selected) onAction else secondary, style = LobsterTypography.Emphasis)
        }
    }
    val modifier = Modifier.fillMaxWidth().profileCard(14).selectableGroup().padding(4.dp)
        .semantics { contentDescription = feedbackText("反馈类型", "Feedback type", language) }
    if (LocalDensity.current.fontScale >= 1.35f) Column(modifier) {
        FeedbackCategory.entries.forEach { option(it, Modifier.fillMaxWidth()) }
    } else Row(modifier) {
        FeedbackCategory.entries.forEach { option(it, Modifier.weight(1f)) }
    }
}

@Composable
private fun FeedbackAction(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, content: @Composable BoxScope.() -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    Box(modifier.clickable(enabled = enabled, role = Role.Button, interactionSource = interaction, indication = null, onClick = onClick)
        .alpha(if (pressed) 0.65f else 1f), contentAlignment = Alignment.Center, content = content)
}

@Composable
private fun FeedbackThumbnail(image: FeedbackImage, index: Int, language: AppLanguage, enabled: Boolean, preview: () -> Unit, remove: () -> Unit) {
    val thumbnail = remember(image.id) { BitmapFactory.decodeByteArray(image.thumbnail, 0, image.thumbnail.size)?.asImageBitmap() }
    Box(Modifier.size(94.dp)) {
        Box(Modifier.padding(top = 6.dp, end = 6.dp)) {
            FeedbackAction(preview, enabled = enabled, modifier = Modifier.size(88.dp).clip(RoundedCornerShape(8.dp))
                .semantics { contentDescription = feedbackText("预览第 ${index+1} 张图片", "Preview image ${index+1}", language) }) {
                if (thumbnail != null) Image(thumbnail, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            }
        }
        FeedbackAction(remove, enabled = enabled, modifier = Modifier.align(Alignment.TopEnd).size(48.dp)
            .semantics { contentDescription = feedbackText("移除第 ${index+1} 张图片", "Remove image ${index+1}", language) }) {
            LobsterIcon(LobsterIconName.CloseCircleFilled, 18.dp, tint = FeedbackRemoveColor,
                modifier = Modifier.align(Alignment.TopEnd).background(Color.White, CircleShape))
        }
    }
}

@Composable
private fun FeedbackImagePreview(image: FeedbackImage, language: AppLanguage, close: () -> Unit) {
    var loaded by remember(image.id) { mutableStateOf(false) }
    val bitmap by produceState<android.graphics.Bitmap?>(null, image.id) {
        value = withContext(Dispatchers.Default) {
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size, options)
            options.inSampleSize = 1
            while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 1600) options.inSampleSize *= 2
            options.inJustDecodeBounds = false
            BitmapFactory.decodeByteArray(image.bytes, 0, image.bytes.size, options)
        }
        loaded = true
    }
    LobsterFullScreenDialog(onDismissRequest = close, revealBehind = true) {
        SwipeBackLayer(onBack = close) { requestBack ->
            Surface(color = MaterialTheme.colorScheme.background, modifier = Modifier.fillMaxSize()) {
                Column(Modifier.safeDrawingPadding()) {
                    Box(Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                        Text(feedbackText("图片预览", "Image preview", language),
                            modifier = Modifier.align(Alignment.Center).padding(horizontal = 64.dp),
                            style = LobsterTypography.NavigationTitle)
                        FeedbackAction(requestBack, modifier = Modifier.align(Alignment.CenterEnd).sizeIn(minWidth = 64.dp, minHeight = 48.dp)) {
                            Text(feedbackText("完成", "Done", language), color = MaterialTheme.colorScheme.onSurface, style = LobsterTypography.Body)
                        }
                    }
                    Box(Modifier.weight(1f).fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                        val displayed = bitmap
                        if (displayed != null) Image(displayed.asImageBitmap(), feedbackText("图片预览", "Image preview", language), Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                        else if (loaded) Text(feedbackText("图片读取失败，请更换图片或稍后重试。", "Couldn't read the image. Please choose another image or try again later.", language), style = LobsterTypography.Body)
                        else LobsterActivityIndicator()
                    }
                }
            }
        }
    }
}
