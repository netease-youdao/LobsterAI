package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.CompositionLocalProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class ModelPricingLifecycleTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun failureCanRetryAndEnvironmentSwitchCancelsOldRequest() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val original = AppConfiguration.environment
        val activity = instrumentation.startActivitySync(Intent(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val scope = mutableStateOf(AppConfiguration.capture())
        val visible = mutableStateOf(true)
        val calls = AtomicInteger()
        val cancellations = AtomicInteger()
        val oldResponse = CompletableDeferred<PricingRecord>()
        val newResponse = CompletableDeferred<PricingRecord>()
        val pendingAtExit = CompletableDeferred<PricingRecord>()
        val owner = object : LifecycleOwner {
            val registry = LifecycleRegistry(this)
            override val lifecycle: Lifecycle get() = registry
        }
        fun awaitCondition(message: String, condition: () -> Boolean) {
            val deadline = SystemClock.uptimeMillis() + 5000
            while (!condition() && SystemClock.uptimeMillis() < deadline) SystemClock.sleep(40)
            assertTrue(message, condition())
        }
        fun find(node: AccessibilityNodeInfo?, text: String): AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == text) return node
            for (i in 0 until node.childCount) find(node.getChild(i), text)?.let { return it }
            return null
        }
        fun node(text: String): AccessibilityNodeInfo? {
            if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
            return find(automation.rootInActiveWindow, text)
        }
        fun catalog(name: String) = parsePricingCatalog(JSONObject("""{"textModels":[{"modelId":"test","modelName":"$name"}],"imageModels":[],"videoModels":[]}"""))
        try {
            instrumentation.runOnMainSync {
                owner.registry.currentState = Lifecycle.State.RESUMED
                activity.setContent {
                    CompositionLocalProvider(LocalLifecycleOwner provides owner) { LobsterTheme {
                        if (visible.value) ModelPricingScreen(AppLanguage.SIMPLIFIED_CHINESE, scope.value,
                            loadCatalog = {
                                when (calls.incrementAndGet()) {
                                    1 -> throw java.io.IOException("Test failure")
                                    2 -> try { oldResponse.await() } catch (e: CancellationException) { cancellations.incrementAndGet(); throw e }
                                    3 -> newResponse.await()
                                    else -> try { pendingAtExit.await() } catch (e: CancellationException) { cancellations.incrementAndGet(); throw e }
                                }
                            }) else Text("已离开")
                    } }
                }
            }
            awaitCondition("Failure exposes retry", { node("重新加载") != null })
            assertEquals("Initial resume must not duplicate loading", 1, calls.get())
            var retry = node("重新加载")!!
            while (!retry.isClickable) retry = retry.parent ?: error("Missing retry action")
            assertTrue(retry.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            awaitCondition("Retry starts request", { calls.get() == 2 })
            instrumentation.runOnMainSync {
                AppConfiguration.select(if (original == AppEnvironment.PRODUCTION) AppEnvironment.TEST else AppEnvironment.PRODUCTION)
                scope.value = AppConfiguration.capture()
            }
            awaitCondition("New environment reloads", { calls.get() == 3 })
            assertEquals("Old request cancelled", 1, cancellations.get())
            oldResponse.complete(catalog("旧环境数据"))
            newResponse.complete(catalog("新环境数据"))
            awaitCondition("New response displayed", { node("新环境数据") != null })
            assertNull("Late old response must not replace new data", node("旧环境数据"))
            instrumentation.runOnMainSync {
                owner.registry.currentState = Lifecycle.State.STARTED
                owner.registry.currentState = Lifecycle.State.RESUMED
            }
            awaitCondition("Real foreground return refreshes", { calls.get() == 4 })
            instrumentation.runOnMainSync { visible.value = false }
            awaitCondition("Page can leave safely", { node("已离开") != null })
            awaitCondition("Leaving cancels pending refresh", { cancellations.get() == 2 })
        } finally {
            instrumentation.runOnMainSync { activity.finish(); AppConfiguration.select(original) }
        }
    }
}
