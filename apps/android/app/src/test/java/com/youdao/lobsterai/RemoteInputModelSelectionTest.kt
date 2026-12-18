package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteInputModelSelectionTest {
    private val model = RemoteModelCatalogItem("ref", "12", RemoteModelSource.SUBSCRIPTION,
        "快速模型", null, true, true, true, listOf("off", "high"), "off")
    private val input = RemoteInputModel("ref", "9", "快速模型", "high", "subscription")

    @Test fun keepSessionUsesSameIdentityAtCurrentOrNewerVersion() {
        assertEquals(model, RemoteInputModelSelection.effectiveSessionModel(input, listOf(model)))
        assertEquals(model, RemoteInputModelSelection.effectiveSessionModel(input.copy(version="12"), listOf(model)))
        assertEquals(model, RemoteInputModelSelection.effectiveSessionModel(input.copy(displayName="旧名称"), listOf(model)))
    }
    @Test fun identityNeverComesFromDisplayNameOrOlderCatalog() {
        listOf(model.copy(ref="other"), model.copy(source=RemoteModelSource.CUSTOM),
            model.copy(version="8"), model.copy(available=false), model.copy(version="invalid")).forEach {
            assertNull(RemoteInputModelSelection.effectiveSessionModel(input, listOf(it)))
        }
        assertNull(RemoteInputModelSelection.effectiveSessionModel(input.copy(source=null), listOf(model)))
        assertNull(RemoteInputModelSelection.effectiveSessionModel(input.copy(version=""), listOf(model)))
        assertNull(RemoteInputModelSelection.effectiveSessionModel(null, listOf(model)))
    }
    @Test fun aliasesRetainServerDefaultAndDoNotSendStaleThinking() {
        assertEquals(RemoteInputModelSelection.Preparation(null,null),
            RemoteInputModelSelection.preparation("__inherit_agent__",true,"retired",emptyList()))
        assertEquals(RemoteInputModelSelection.Preparation(null,null),
            RemoteInputModelSelection.preparation("__keep_session__",false,"retired",emptyList()))
    }
    @Test fun obsoleteExplicitSelectionCannotSilentlyInheritAnotherModel() {
        listOf("ref@9", "missing", "__keep_session__", "").forEach { key ->
            assertThrows(IllegalArgumentException::class.java) {
                RemoteInputModelSelection.preparation(key,true,"high",listOf(model))
            }
        }
        assertThrows(IllegalArgumentException::class.java) {
            RemoteInputModelSelection.preparation(model.key,false,null,listOf(model.copy(available=false)))
        }
    }
    @Test fun thinkingMustRemainSupportedWithoutSilentFallback() {
        assertThrows(IllegalArgumentException::class.java) {
            RemoteInputModelSelection.preparation(model.key,false,"retired",listOf(model))
        }
        assertEquals(RemoteInputModelSelection.Preparation(model,"high"),
            RemoteInputModelSelection.preparation(model.key,false,"high",listOf(model)))
        assertNull(RemoteInputModelSelection.preparation(model.key,false,null,listOf(model)).thinking)
    }
    @Test fun visibleLockedModelsCannotBecomeDefaultsOrBeSubmitted() {
        val locked = model.copy(available = false, unavailableReason = "PERMISSION_DENIED")
        assertTrue(locked.isVisibleInPicker)
        assertNull(RemoteInputModelSelection.effectiveSessionModel(input, listOf(locked)))
        for (create in listOf(true, false)) {
            assertThrows(IllegalArgumentException::class.java) {
                RemoteInputModelSelection.preparation(locked.key, create, "high", listOf(locked))
            }
            assertEquals(model, RemoteInputModelSelection.preparation(model.key, create, "high", listOf(model)).model)
        }
    }
}
