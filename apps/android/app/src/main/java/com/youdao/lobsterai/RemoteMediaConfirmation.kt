package com.youdao.lobsterai

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.sp
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal data class MediaConfirmation(val video: Boolean, val body: String, val cost: String?, val prompt: String?, val specs: List<String>) {
    companion object {
        fun from(items: List<RemoteQuestionItem>): MediaConfirmation? {
            val item = items.singleOrNull() ?: return null
            if (item.options.firstOrNull()?.label.isNullOrBlank()) return null
            val video = when (item.id) {
                "media_confirm_image" -> false
                "media_confirm_video" -> true
                else -> return null
            }
            val paragraphs = item.question.split(Regex("""\r?\n\s*\n""")).map(String::trim).filter(String::isNotEmpty)
            val prefix = Regex("""^(生成描述|Description)\s*[:：]\s*""", RegexOption.IGNORE_CASE)
            val promptAt = if (video) paragraphs.indexOfFirst { prefix.containsMatchIn(it) } else -1
            val prompt = if (promptAt >= 0) paragraphs.drop(promptAt).joinToString("\n\n").replaceFirst(prefix, "").trim() else null
            val details = paragraphs.take(if (promptAt >= 0) promptAt else paragraphs.size).toMutableList()
            val spec = Regex("""^(模型|清晰度|时长|画面比例|含音频|参考素材|model|resolution|duration|aspect ratio|with audio|references)(?:\s*[:：].*|$)""", RegexOption.IGNORE_CASE)
            val specAt = if (video) details.indexOfFirst { p -> p.lines().all { spec.matches(it.trim()) } } else -1
            val specs = if (specAt >= 0) details.removeAt(specAt).lines() else emptyList()
            val cost = when {
                (prompt != null || specs.isNotEmpty()) && details.isNotEmpty() -> details.removeAt(0)
                details.size > 1 -> details.removeAt(details.lastIndex)
                else -> null
            }
            return MediaConfirmation(video, details.joinToString("\n\n"), cost, prompt, specs)
        }
    }
    val icon get() = if (video) LobsterIconName.Film else LobsterIconName.Photo
    fun title(question: RemoteQuestion) = question.title.ifBlank { L10n.source(if (video) "确认生成视频？" else "继续生成图片？") }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MediaConfirmationCard(media: MediaConfirmation, question: RemoteQuestion, status: String?, collapse: () -> Unit, stop: (() -> Unit)?,
    answer: (String) -> Unit, cancel: () -> Unit) {
    val item = question.items.single()
    fun recordDecision(value: String) {
        AppAnalytics.record(RLogAction.CONVERSATION, "operation" to "media_confirm", "page" to "conversation",
            "entry" to if (media.video) "video" else "image", "decision" to value)
    }
    var expanded by remember(question.id) { mutableStateOf(false) }
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    ConversationPrompt(media.title(question), media.icon, later = collapse, collapseLabel = L10n.source("收起确认"), notice = status, header = {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(Modifier.size(36.dp).background(LobsterColors.SwitchOn.copy(alpha = .12f), RoundedCornerShape(11.dp)),
                contentAlignment = Alignment.Center) { LobsterIcon(media.icon, 17.dp, tint = LobsterColors.SwitchOn) }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(media.title(question), style = LobsterTypography.NavigationTitle)
                Text(L10n.source("确认后开始生成，切换会话不影响生成，完成后结果会出现在对话中。"), style = LobsterTypography.Caption, color = secondary)
            }
        }
    }, actions = {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            HorizontalDivider(thickness = .5.dp, color = drawerPalette().separator)
            media.cost?.let { Text(it, style = LobsterTypography.SecondaryBody, color = if (media.video) titleTextColor() else secondary) }
            if (stop != null) PromptAction(L10n.source("停止本轮"), false, onClick = stop)
            if (status == null) FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (question.allowCancel) PromptAction(L10n.source("取消"), false) { recordDecision("cancel"); cancel() }
                item.options.take(2).reversed().forEach { option ->
                    PromptAction(option.label, option == item.options.first()) {
                        recordDecision(if (option == item.options.first()) "accept_once" else "allow_turn")
                        answer(option.label)
                    }
                }
            }
            val hint = item.options.getOrNull(1)?.description?.takeIf { it.isNotBlank() }
            (hint ?: L10n.source("生成开始后通常无法取消，结果也可在个人主页查看。").takeIf { media.video })?.let {
                Text(it, style = LobsterTypography.Caption, color = secondary)
            }
        }
    }) {
        if (item.header.isNotBlank()) Surface(shape = RoundedCornerShape(12.dp),
            color = LobsterColors.CreditNoticeSurface, border = BorderStroke(.75.dp, LobsterColors.CreditGoldSurface)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LobsterIcon(LobsterIconName.AlertTriangle, 14.dp, tint = androidx.compose.ui.graphics.Color(0xFFA2630A))
                Text(item.header, style = LobsterTypography.Emphasis, color = androidx.compose.ui.graphics.Color(0xFF71450A))
            }
        }
        if (media.body.isNotBlank()) Text(media.body, style = LobsterTypography.Body.copy(fontSize = 15.sp))
        media.prompt?.takeIf { it.isNotEmpty() }?.let { prompt ->
            var truncated by remember(question.id, prompt) { mutableStateOf(false) }
            val caption = LobsterTypography.Caption.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium)
            Column(
                Modifier.fillMaxWidth()
                    .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(14.dp))
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Text(L10n.source("生成描述"), style = caption, color = secondary)
                Text(
                    prompt, Modifier.fillMaxWidth().animateContentSize(tween(160, easing = LinearOutSlowInEasing)),
                    style = LobsterTypography.SecondaryBody,
                    maxLines = if (expanded) Int.MAX_VALUE else 3,
                    overflow = TextOverflow.Ellipsis,
                    onTextLayout = { if (!expanded) truncated = it.hasVisualOverflow },
                )
                if (truncated || prompt.length > 90 || prompt.lines().size > 3) {
                    Row(
                        Modifier.fillMaxWidth().clickable(role = Role.Button) { expanded = !expanded }
                            .padding(top = 2.dp),
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(L10n.source(if (expanded) "收起" else "展开"), style = caption, color = secondary)
                        LobsterIcon(LobsterIconName.ChevronDown, 10.dp,
                            modifier = Modifier.rotate(if (expanded) 180f else 0f), tint = secondary)
                    }
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            media.specs.forEach { Surface(shape = RoundedCornerShape(8.dp), border = BorderStroke(.5.dp, drawerPalette().separator), color = MaterialTheme.colorScheme.surfaceVariant) {
                Text(it, Modifier.padding(horizontal = 9.dp, vertical = 5.dp), style = LobsterTypography.Caption)
            } }
        }
    }
}
