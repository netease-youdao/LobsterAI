package com.youdao.lobsterai

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.time.Instant
import java.text.DateFormat
import java.util.Date

internal class CloudImageOperation(val data: JSONObject) {
    val id = cloudId(data.getString("operationId"))
    val version = data.getString("version")
    val state = data.getString("state")
    val delivery = data.getString("deliveryStatus")
    val quote = data.optJSONObject("quote")
    val expiry = quote?.field("expiresAt")?.let { runCatching { Instant.parse(it) }.getOrNull() }
    val refunded = data.field("billingStatus") == "refunded"
    val pending get() = state in setOf("awaiting_confirmation", "queued", "processing", "verifying") ||
        state == "succeeded" && delivery == "pending"
    val visible get() = visibleAt(Instant.now())
    fun visibleAt(now: Instant): Boolean {
        if (refunded || permits("claim") || permits("cancel")) return true
        if (state == "expired" || state == "awaiting_confirmation" && expiry?.isAfter(now) == false) return false
        return state != "succeeded" || delivery != "ready"
    }

    fun permits(action: String, now: Instant = Instant.now()) = when (action) {
        "approve", "decline" -> state == "awaiting_confirmation" && expiry?.isAfter(now) == true
        "claim" -> data.optBoolean("canClaim")
        "cancel" -> data.optBoolean("canCancel")
        else -> false
    }

    fun label(): String = when (state) {
        "awaiting_confirmation" -> "等待确认报价"
        "declined" -> "已拒绝"
        "expired" -> "报价已过期"
        "queued" -> "已排队"
        "processing" -> "正在生成"
        "verifying" -> "正在核对提交结果"
        "succeeded" -> when (delivery) { "pending" -> "已生成，正在交付"; "failed" -> "图片交付失败"; else -> "已生成" }
        "failed" -> "图片生成失败"
        "timeout" -> "生成超时"
        "cancelled" -> "已取消"
        else -> "状态待更新"
    }
}

internal class CloudImageRun(private val api: CloudApi, private val runId: String, private val refreshTask: suspend () -> Unit,
    private val errorMessage: (Exception) -> String) {
    private val identity = api.identity
    private val environment = api.environment
    private val path get() = "runs/" + cloudId(runId) + "/media-operations"

    private fun checkScope() {
        api.checkScope()
        if (api.identity != identity || api.environment != environment) throw CancellationException("Cloud scope changed")
    }
    private val mutex = Mutex()
    private val commands = mutableMapOf<Triple<String, String, String>, String>()
    var items by mutableStateOf(emptyList<CloudImageOperation>()); private set
    var sending by mutableStateOf(false); private set
    var readFailed by mutableStateOf(false); private set
    var loaded by mutableStateOf(false); private set
    var error by mutableStateOf<String?>(null); private set
    private var refreshNeeded = false

    suspend fun observe(active: Boolean) {
        refresh()
        while (true) {
            snapshotFlow { !readFailed && (active || items.any { it.pending }) }.first { it }
            delay(4000)
            if (!readFailed && (active || items.any { it.pending })) refresh()
        }
    }

    suspend fun refresh() = mutex.withLock { read() }

    private suspend fun read() {
        try {
            checkScope()
            val next = api.json(path).getJSONArray("items").let { rows ->
                (0 until rows.length()).map { CloudImageOperation(rows.getJSONObject(it)) }
            }
            val ready = items.filter { it.delivery == "ready" }.map { it.id }.toSet()
            if (next.any { it.delivery == "ready" && it.id !in ready }) refreshNeeded = true
            if (refreshNeeded) { refreshTask(); refreshNeeded = false }
            items = next
            if (readFailed) error = null
            loaded = true
            readFailed = false
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { readFailed = true; error = errorMessage(e) }
    }

    suspend fun submit(item: CloudImageOperation, action: String) {
        if (sending || readFailed || !item.permits(action)) return
        sending = true
        try {
            mutex.withLock {
                if (readFailed || items.none { it.id == item.id && it.version == item.version && it.permits(action) }) return
                val command = commands.getOrPut(Triple(item.id, item.version, action)) { cloudUuid() }
                val claim = action == "claim"
                error = null
                try {
                    checkScope()
                    val route = path + "/" + item.id + if (claim) "/deliveries" else "/decisions"
                    val receipt = api.json(route, cloudObject("commandId" to command, "expectedVersion" to item.version,
                        "decision" to action.takeUnless { claim }))
                    require(receipt.field("commandId") == command && receipt.field("operationId") == item.id)
                } catch (e: CancellationException) { throw e }
                catch (e: Exception) {
                    error = when {
                        e is CloudFailure && e.reason == "IMAGE_CREDITS_INSUFFICIENT" -> L10n.source("积分不足，可在报价到期前补充积分并重新确认。")
                        e is CloudFailure && e.reason == "BILLING_CONTEXT_CHANGED" -> L10n.source("资金账户已变更，请使用当前账户重新发起请求。")
                        e is CloudFailure && e.status == 409 && e.code == 48014 -> L10n.source("报价或操作状态已变更，请核对最新信息。")
                        else -> errorMessage(e)
                    }
                }
                refreshNeeded = true
                read()
            }
        } finally { sending = false }
    }
}

@Composable
internal fun CloudImagePanel(run: CloudImageRun, active: Boolean, online: Boolean, submit: (CloudImageOperation, String) -> Unit, retry: () -> Unit) {
    var clock by remember(run) { mutableStateOf(Instant.now()) }
    val now = maxOf(clock, Instant.now())
    val nextDeadline = run.items.filter { it.state == "awaiting_confirmation" }.mapNotNull { it.expiry }.filter { it > now }.minOrNull()
    LaunchedEffect(nextDeadline) {
        nextDeadline?.let {
            delay(java.time.Duration.between(Instant.now(), it).toMillis().coerceAtLeast(0) + 1)
            clock = Instant.now()
        }
    }
    val visible = run.items.filter { it.visibleAt(now) }
    if (visible.isEmpty() && run.error == null && (run.loaded && (!active || run.items.isNotEmpty()))) return
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (visible.isEmpty() && run.error == null) LobsterActivityIndicator()
        val view = LocalView.current
        for (item in visible) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                CloudImageStatusLabel(listOfNotNull(L10n.source(item.label()),
                    L10n.source("积分已退回").takeIf { item.refunded }).joinToString(" · "))
                val action: @Composable (String, String, Boolean, Modifier) -> Unit = { key, label, primary, modifier ->
                    PromptAction(L10n.source(label), primary, online && !run.sending && !run.readFailed, modifier) {
                        LobsterHaptics.play(view, if (primary) LobsterHaptics.Event.PrimaryAction else LobsterHaptics.Event.SelectionChanged)
                        submit(item, key)
                    }
                }
                if (item.state == "awaiting_confirmation") item.quote?.let { quote ->
                    Text(quote.optString("prompt"), style = LobsterTypography.Body)
                    val params = quote.optJSONObject("params")
                    Text(listOfNotNull(quote.field("modelDisplayName"), params?.field("size"), params?.field("output_format")?.uppercase()).joinToString(" · "), style = LobsterTypography.Caption)
                    item.expiry?.let {
                        val credits = quote.optString("maxCredits")
                        val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date.from(it))
                        Text(L10n.source("最多扣除 %@ 积分，报价有效至 %@").replaceFirst("%@", credits).replaceFirst("%@", date), style = LobsterTypography.SecondaryBody)
                    }
                    if (item.permits("approve", now)) {
                        if (LocalDensity.current.fontScale >= 1.5f) {
                            action("approve", "确认生成", true, Modifier.fillMaxWidth())
                            action("decline", "拒绝", false, Modifier.fillMaxWidth())
                        } else Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            action("decline", "拒绝", false, Modifier.weight(1f))
                            action("approve", "确认生成", true, Modifier.weight(1f))
                        }
                    }
                }
                if (item.permits("cancel")) action("cancel", "取消生成", false, Modifier)
                if (item.permits("claim")) action("claim", "领取图片", true, Modifier)
            }
        }
        run.error?.let { CloudImageStatusLabel(it) }
        if (run.readFailed) PromptAction(L10n.source("重新查询"), false, enabled = online, onClick = retry)
    }
}

@Composable
private fun CloudImageStatusLabel(label: String) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    val style = LobsterTypography.SecondaryBody
    val halfCapHeight = with(LocalDensity.current) { (style.fontSize.toPx() * .36f).toInt() }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        LobsterIcon(LobsterIconName.Photo, 15.dp, tint = secondary,
            modifier = Modifier.alignBy { it.measuredHeight / 2 })
        Text(label, style = style, color = secondary,
            modifier = Modifier.alignBy { it[androidx.compose.ui.layout.FirstBaseline] - halfCapHeight })
    }
}
