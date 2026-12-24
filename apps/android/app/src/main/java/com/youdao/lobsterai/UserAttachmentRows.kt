package com.youdao.lobsterai

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

internal fun RemoteContentBlock.canPreviewInputImage(): Boolean =
    type == "attachment" && availability == "ready" && !assetId.isNullOrBlank() &&
        mimeType?.startsWith("image/") == true

internal data class UserAttachmentRow<T>(val items: List<T>, val columns: Int)

internal fun <T> userAttachmentRows(items: List<T>, isImage: (T) -> Boolean): List<UserAttachmentRow<T>> = buildList {
    var start = 0
    while (start < items.size) {
        var end = start + 1
        if (isImage(items[start])) {
            while (end < items.size && isImage(items[end])) end++
        }
        val columns = when (end - start) {
            1 -> 1
            2, 4 -> 2
            else -> 3
        }
        items.subList(start, end).chunked(columns).forEach { add(UserAttachmentRow(it, columns)) }
        start = end
    }
}

@Composable
internal fun <T> UserAttachmentRows(
    items: List<T>,
    isImage: (T) -> Boolean,
    content: @Composable (T, Boolean) -> Unit,
) {
    userAttachmentRows(items, isImage).forEach { row ->
        if (row.columns == 1) {
            content(row.items.single(), false)
        } else {
            Row(
                Modifier.widthIn(max = 260.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                row.items.forEach { item ->
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { content(item, true) }
                }
                repeat(row.columns - row.items.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}
