package com.youdao.lobsterai

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow

@Composable
internal fun RemoteDeletionDialog(
    inbox: RemoteDeletionInbox,
    t: (String) -> String,
    decide: (RemoteSessionDeletionOperation, Boolean) -> Unit,
) {
    val id = inbox.selectedId ?: return
    val op = inbox.pending[id]
    val close = { inbox.selectedId = null }
    if (op == null) {
        if (inbox.pending.isEmpty()) return
        LobsterAlertDialog(onDismissRequest = close,
            title = { Text(t("待处理的删除请求")) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    inbox.pending.values.forEach { item ->
                        TextButton(onClick = { inbox.selectedId = item.sessionId }, modifier = Modifier.fillMaxWidth()) {
                            Text(item.label(), maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = close) { Text(t("稍后查看")) } })
        return
    }
    val action = op.confirmAction(inbox.now())
    val status = when {
        op.reconciling || op.reason == "RECEIPT_PENDING" -> "电脑正在核对执行结果，暂不能确认或撤回删除。"
        action == "stop_and_delete" -> "任务状态已变化。是否停止当前运行并永久删除任务？"
        action == "delete" -> "任务状态已变化。是否仍要永久删除任务？"
        op.state == "blocked" -> "删除暂时受阻，尚未完成。"
        op.state == "needs_confirmation" -> "确认已过期，请刷新后重试。"
        op.reason == "DEVICE_OFFLINE" -> "电脑离线，等待上线后处理删除。"
        else -> "任务正在删除"
    }
    LobsterAlertDialog(
        onDismissRequest = close,
        title = { Text(op.label(), maxLines = 2, overflow = TextOverflow.Ellipsis) },
        text = { Text(t(status)) },
        dismissButton = {
            if (op.withdrawable) TextButton(enabled = !inbox.deciding, onClick = { decide(op, true) }) {
                Text(t("撤回删除并保留任务"))
            }
            TextButton(onClick = close) { Text(t("稍后查看")) }
        },
        confirmButton = {
            if (action != null) TextButton(enabled = !inbox.deciding, onClick = { decide(op, false) }) {
                Text(t(if (action == "stop_and_delete") "停止并删除" else "确认删除"),
                    color = MaterialTheme.colorScheme.error)
            } else TextButton(enabled = !inbox.deciding, onClick = inbox::refreshSoon) { Text(t("刷新")) }
        },
    )
}

private fun RemoteSessionDeletionOperation.label() =
    listOfNotNull(deviceName, displayTitle ?: "#${operationId.takeLast(8)}").joinToString(" · ")
