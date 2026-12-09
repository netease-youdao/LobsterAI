package com.youdao.lobsterai

import kotlinx.coroutines.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelPickerPricingStateTest {
    private val model = RemoteModelCatalogItem("ref", "1", RemoteModelSource.SUBSCRIPTION, "m", null, true, false, false, emptyList(), null, "m")
    private fun catalog() = PricingRecord(JSONObject("""{"textModels":[{"modelId":"m","costMultiplier":1.2}]}"""))
    @Test fun presetFailureDoesNotRemoveOrdinaryPrices() = runBlocking {
        val state = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, { catalog() }, { error("offline") })
        state.refresh()
        assertEquals("x1.20", state.metadata(model)?.label)
        state.clear()
        assertNull(state.metadata(model))
    }
    @Test fun lateResponsesAfterDismissalOrAccountChangeDoNotRestorePrices() = runBlocking {
        val response = CompletableDeferred<PricingRecord>()
        var current = true
        val state = ModelPickerPricingState(AppConfiguration.capture(), null, { current }, { response.await() }, { emptyList() })
        val work = launch { state.refresh() }
        yield(); state.clear(); current = false
        response.complete(catalog()); work.join()
        assertNull(state.metadata(model))
        current = true
        assertNull(state.metadata(model))
    }
    @Test fun publicFailureDoesNotBlockPresetRates() = runBlocking {
        val state = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, { error("offline") }, {
            listOf(PricingRecord(JSONObject("""{"modelId":"yd-fast","presetId":"balanced","costMultiplier":0.2}""")))
        })
        state.refresh()
        assertEquals("x0.20", state.metadata(model.copy(modelId = "yd-fast"))?.label)
        assertNull(state.metadata(model.copy(modelId = "yd-fast", source = RemoteModelSource.CUSTOM)))
    }

    @Test fun cancelledRefreshCannotPublishEvenIfLoaderIgnoresCancellation() = runBlocking {
        val started = CompletableDeferred<Unit>(); val response = CompletableDeferred<PricingRecord>()
        val state = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, {
            started.complete(Unit)
            withContext(NonCancellable) { response.await() }
        }, { emptyList() })
        val job = launch { state.refresh() }
        started.await(); job.cancel(); response.complete(catalog()); job.join()
        assertNull(state.metadata(model))
    }

    @Test fun olderRefreshCannotOverwriteNewerCatalog() = runBlocking {
        val started = CompletableDeferred<Unit>(); val old = CompletableDeferred<PricingRecord>()
        var calls = 0
        val state = ModelPickerPricingState(AppConfiguration.capture(), null, { true }, {
            if (++calls == 1) { started.complete(Unit); old.await() }
            else PricingRecord(JSONObject("""{"textModels":[{"modelId":"m","costMultiplier":3}]}"""))
        }, { emptyList() })
        val first = launch { state.refresh() }
        started.await(); state.refresh()
        assertEquals("x3.00", state.metadata(model)?.label)
        old.complete(catalog()); first.join()
        assertEquals("x3.00", state.metadata(model)?.label)
    }
}
