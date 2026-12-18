package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteModelCatalogItemTest {
    private val model = RemoteModelCatalogItem(
        ref = "model_ref",
        version = "3",
        source = RemoteModelSource.SUBSCRIPTION,
        displayName = "对话模型",
        providerLabel = "服务商",
        available = true,
        supportsImage = true,
        supportsToolCalling = true,
        thinkingOptions = listOf("off", "high"),
        defaultThinking = "off",
    )

    @Test
    fun thinkingOptionsExposeToggleAndPreferredEnabledLevel() {
        assertEquals(listOf("high"), model.enabledThinkingOptions)
        assertTrue(model.supportsThinkingToggle)
        assertEquals("off", model.effectiveThinkingLevel(null))
        assertEquals("high", model.preferredEnabledThinkingLevel)
    }

    @Test
    fun effectiveThinkingFallsBackWhenSelectionIsUnsupported() {
        assertEquals("off", model.effectiveThinkingLevel("unsupported"))
        assertFalse(model.copy(thinkingOptions = listOf("high")).supportsThinkingToggle)
    }
    @Test fun onlyPermissionDeniedSubscriptionModelsRemainVisibleWhenUnavailable() {
        val locked = model.copy(available = false, unavailableReason = "PERMISSION_DENIED")
        assertTrue(locked.isSubscriptionLocked)
        assertTrue(locked.isVisibleInPicker)
        assertFalse(locked.available)
        listOf(null, "MODEL_NOT_FOUND", "MODEL_DISABLED", "UNSUPPORTED", "DEVICE_OFFLINE").forEach { reason ->
            assertFalse(locked.copy(unavailableReason = reason).isVisibleInPicker)
        }
        assertFalse(locked.copy(source = RemoteModelSource.CUSTOM).isVisibleInPicker)
        assertTrue(model.copy(source = RemoteModelSource.CUSTOM).isVisibleInPicker)
        assertTrue(locked.copy(available = true).isVisibleInPicker)
        assertFalse(locked.copy(available = true).isSubscriptionLocked)
    }

}
