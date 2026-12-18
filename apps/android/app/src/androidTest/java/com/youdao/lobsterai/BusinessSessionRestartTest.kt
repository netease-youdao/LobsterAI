package com.youdao.lobsterai

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class BusinessSessionRestartTest {
    @Test fun persistedJWTDoesNotNeedNewExchangeAfterProcessRestart() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val store = BusinessSessionStore(instrumentation.targetContext, "https://business-process-restart.example")
        val stage = InstrumentationRegistry.getArguments().getString("sessionRestartStage")
        if (stage != "restore") {
            store.save("fixture-owner", BusinessTokens("fixture-access", "fixture-refresh"))
            assertNotNull(store.load("fixture-owner"))
            if (stage == "seed") return
        }
        try {
            val auth = BusinessSessionService(store, object : BusinessSessionRefreshing {
                override fun refresh(refreshToken: String): BusinessTokens = error("Unexpected HTTP refresh")
            }, ::isBusinessAuthenticationRejected)
            assertEquals("fixture-access", auth.accessToken("fixture-owner") { error("Unexpected callback/exchange") })
            android.util.Log.i("LobsterAuthTest", "Business session restart verified pid=${android.os.Process.myPid()}")
        } finally { store.clear() }
    }
}
