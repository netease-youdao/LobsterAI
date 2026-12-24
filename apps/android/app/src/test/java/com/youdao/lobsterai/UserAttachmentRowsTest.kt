package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class UserAttachmentRowsTest {
    @Test fun onlyReadyInputImagesShareRowsEvenWhenNamesMatch() {
        val image = RemoteContentBlock(type = "attachment", text = null, name = "image.jpg",
            availability = "ready", mimeType = "image/jpeg", assetId = "a")
        val items = listOf(image, image.copy(assetId = "b"), image.copy(availability = "desktop_only"),
            image.copy(type = "artifact"), image.copy(assetId = " "), image.copy(mimeType = null), image)
        val rows = userAttachmentRows(items, RemoteContentBlock::canPreviewInputImage)
        assertEquals(listOf(2, 1, 1, 1, 1, 1), rows.map { it.columns })
        assertEquals(items, rows.flatMap { it.items })
    }

    @Test fun imagesWrapWithinEachRunAndKeepTheLastRowAligned() {
        val items = listOf("a", "b", "file", "c", "d", "e", "f", "file", "g", "h", "i", "j", "k")
        val rows = userAttachmentRows(items) { it != "file" }
        assertEquals(listOf(2, 1, 2, 2, 1, 3, 3), rows.map { it.columns })
        assertEquals(listOf(2, 1, 2, 2, 1, 3, 2), rows.map { it.items.size })
        assertEquals(items, rows.flatMap { it.items })
    }
}
