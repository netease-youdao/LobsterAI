package com.youdao.lobsterai

import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

@RunWith(AndroidJUnit4::class)
class ExpertAvatarDeviceTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private val url = "https://ydhardwarecommon.nosdn.127.net/8525b055a1e60bf11a73722ade9fb764.webp"
    private val second = "https://shared.ydstatic.com/second.webp"
    private val key get() = ExpertAvatarReference.key(url)
    private val bytes get() = inst.context.assets.open("expert-content-writer.webp").use { it.readBytes() }
    private fun main(block: () -> Unit) = inst.runOnMainSync(block)
    private fun await(timeout: Long = 5000, condition: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + timeout
        while (SystemClock.uptimeMillis() < end) {
            var result = false; main { result = condition() }
            if (result) return
            SystemClock.sleep(25)
        }
        fail("Avatar condition timed out")
    }
    private inner class Fixture : ExpertAvatarTransport {
        val manifests = AtomicInteger(); val images = AtomicInteger(); val discarded = AtomicInteger()
        @Volatile var fail = false
        @Volatile var corrupt = false
        @Volatile var gate: CountDownLatch? = null
        val catalog = """{"schemaVersion":1,"version":"fixture","experts":[{"icon":"$url"},{"icon":"$second"}]}""".toByteArray()
        val manifest = JSONObject().put("data", JSONObject().put("value", JSONObject().put("schemaVersion", 1)
            .put("version", "fixture").put("sha256", ExpertAvatarReference.digest(catalog))
            .put("catalogUrl", "https://shared.ydstatic.com/catalog.json"))).toString().toByteArray()
        override fun get(url: String, limit: Int, image: Boolean): ByteArray {
            if (image) images.incrementAndGet() else if (url.endsWith("expert-store")) manifests.incrementAndGet()
            gate?.await(5, TimeUnit.SECONDS)
            if (fail) throw IOException("offline fixture")
            return if (image) { if (corrupt) byteArrayOf(1, 2, 3) else bytes }
                else if (url.endsWith("expert-store")) manifest else catalog
        }
        override fun discardImage(url: String) { discarded.incrementAndGet() }
        override fun cancel() {} // Deliberately allow late responses to exercise scope rejection.
        override fun close() {}
    }
    @Test fun dedupBackoffCacheRestoreAndBitmapEviction() {
        val dir = File(inst.targetContext.cacheDir, "expert-test-${UUID.randomUUID()}")
        val fixture = Fixture(); val time = AtomicLong(1000); val scope = EnvironmentScope(AppEnvironment.PRODUCTION)
        lateinit var store: ExpertAvatarStore
        main { store = ExpertAvatarStore(dir, { scope }, time::get) { fixture } }
        try {
            await { store.catalogRevision > 0 }
            main { repeat(20) { store.load(key) } }
            await { store.imageUrl(key) != null }
            main { repeat(20) { store.load(key) } }
            await { store.image(key) != null }
            assertEquals(1, fixture.manifests.get()); assertEquals(1, fixture.images.get())
            var held: Bitmap? = null; var catalogRevision = 0
            main { held = store.image(key); catalogRevision = store.catalogRevision; store.evictImages(); store.load(ExpertAvatarReference.key(second)) }
            await { store.image(ExpertAvatarReference.key(second)) != null }
            main {
                assertNull(store.image(key)); assertFalse(held!!.isRecycled)
                assertTrue(maxOf(held!!.width, held!!.height) <= 256)
                assertEquals(catalogRevision, store.catalogRevision)
            }
            assertEquals(2, fixture.images.get())
            fixture.corrupt = true
            main { store.load(key) }
            await { fixture.discarded.get() == 1 }
            main { repeat(10) { store.load(key) } }
            assertEquals(3, fixture.images.get())
            fixture.corrupt = false; time.addAndGet(30_001)
            main { store.load(key) }
            await { store.image(key) != null }
            assertEquals(4, fixture.images.get())
            val cache = File(dir, "production/catalog.json")
            await { cache.exists() && ExpertAvatarCatalog.restore(cache.readBytes()) != null }
            runBlocking { store.close() }
            main { store = ExpertAvatarStore(dir, { scope }, time::get) { fixture } }
            await { store.imageUrl(key) != null }
            fixture.fail = true
            main { repeat(10) { store.load(key) } }
            await { fixture.manifests.get() == 2 }
            SystemClock.sleep(150)
            main { assertNotNull(store.imageUrl(key)); repeat(10) { store.load("expert_url_v1_" + "b".repeat(64)) } }
            assertEquals(2, fixture.manifests.get())
        } finally { runBlocking { store.close() }; dir.deleteRecursively() }
    }
    @Test fun environmentRoundTripRejectsLateRequests() {
        val dir = File(inst.targetContext.cacheDir, "expert-test-${UUID.randomUUID()}")
        val fixture = Fixture(); fixture.gate = CountDownLatch(1)
        var scope = EnvironmentScope(AppEnvironment.PRODUCTION)
        lateinit var store: ExpertAvatarStore
        main { store = ExpertAvatarStore(dir, { scope }) { fixture } }
        try {
            await { store.catalogRevision > 0 }
            main { store.load(key) }
            await { fixture.manifests.get() == 1 }
            main {
                scope = EnvironmentScope(AppEnvironment.TEST); store.synchronizeEnvironment()
                scope = EnvironmentScope(AppEnvironment.PRODUCTION); store.synchronizeEnvironment()
            }
            fixture.gate!!.countDown(); fixture.gate = null
            SystemClock.sleep(200)
            main { assertNull(store.imageUrl(key)); assertNull(store.image(key)) }
            main { store.load(key) }
            await { store.imageUrl(key) != null }
            fixture.gate = CountDownLatch(1)
            main { store.load(key) }
            await { fixture.images.get() == 1 }
            main { scope = EnvironmentScope(AppEnvironment.TEST); store.synchronizeEnvironment() }
            fixture.fail = true
            fixture.gate!!.countDown(); fixture.gate = null
            SystemClock.sleep(200)
            main { assertNull(store.imageUrl(key)); assertNull(store.image(key)) }
            assertEquals("Cancelled old image must not discard current disk entries", 0, fixture.discarded.get())
        } finally { fixture.gate?.countDown(); runBlocking { store.close() }; dir.deleteRecursively() }
    }
    @Test fun cancelledCatalogWriteCannotRaceEnvironmentRestore() {
        val dir = File(inst.targetContext.cacheDir, "expert-test-${UUID.randomUUID()}")
        val cached = ExpertAvatarCatalog("offline", "a".repeat(64), mapOf(ExpertAvatarReference.key(second) to second))
        val cache = File(dir, "production/catalog.json")
        cache.parentFile!!.mkdirs(); cache.writeBytes(cached.encode())
        val io = Mutex()
        val fixture = Fixture()
        var scope = EnvironmentScope(AppEnvironment.PRODUCTION)
        lateinit var store: ExpertAvatarStore
        main { store = ExpertAvatarStore(dir, { scope }, catalogIO = io) { fixture } }
        var locked = false
        try {
            await { store.imageUrl(ExpertAvatarReference.key(second)) != null }
            runBlocking { io.lock() }; locked = true
            main { store.load(key) }
            await { store.imageUrl(key) != null }
            // The new mapping is visible but persistence is waiting for the IO lock.
            var revision = 0
            main {
                scope = EnvironmentScope(AppEnvironment.TEST); store.synchronizeEnvironment()
                scope = EnvironmentScope(AppEnvironment.PRODUCTION); store.synchronizeEnvironment()
                revision = store.catalogRevision
            }
            io.unlock(); locked = false
            await { store.catalogRevision > revision }
            main { assertNull(store.imageUrl(key)); assertNotNull(store.imageUrl(ExpertAvatarReference.key(second))) }
            assertEquals(cached, ExpertAvatarCatalog.restore(cache.readBytes()))
            main { store.load(key) }
            await { store.imageUrl(key) != null }
            runBlocking { store.close() }
            assertNotNull(ExpertAvatarCatalog.restore(cache.readBytes()))
        } finally { if (locked) io.unlock(); runBlocking { store.close() }; dir.deleteRecursively() }
    }
    @Test fun realComponentsRetainImageAcrossEvictionAndRenderBothThemes() {
        val dir = File(inst.targetContext.cacheDir, "expert-test-${UUID.randomUUID()}")
        val fixture = Fixture(); var scope = EnvironmentScope(AppEnvironment.PRODUCTION)
        lateinit var store: ExpertAvatarStore
        main { store = ExpertAvatarStore(dir, { scope }) { fixture } }
        val activity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val icon = mutableStateOf(key)
        val dark = mutableStateOf(false)
        try {
            main { activity.setContent {
                val config = Configuration(LocalConfiguration.current).apply {
                    uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                        if (dark.value) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                }
                CompositionLocalProvider(LocalConfiguration provides config,
                    LocalDensity provides Density(LocalDensity.current.density, if (dark.value) 1.8f else 1f)) {
                    LobsterTheme { Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.padding(24.dp).statusBarsPadding(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            Text("专家头像 / Expert avatars")
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                ExpertAvatarView(icon.value, 52.dp, store); Text("内容创作")
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                ExpertAvatarView(ExpertAvatarReference.DEFAULT, 40.dp, store); Text("默认专家")
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                AgentAvatarIcon("agent-avatar-svg:lobster", 40.dp)
                                AgentAvatarIcon("agent-avatar-svg_code", 40.dp)
                                AgentAvatarIcon("🤖", 40.dp)
                                AgentAvatarIcon("agent-avatar-svg:lobster", 40.dp, true)
                            }
                        }
                    } }
                }
            } }
            await { store.image(key) != null }
            SystemClock.sleep(500); inst.waitForIdleSync()
            // Capture only the app content, excluding time/battery changes in system bars.
            fun capture(): Bitmap {
                lateinit var image: Bitmap
                main { val view = activity.window.decorView; image = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888); view.draw(android.graphics.Canvas(image)) }
                return image
            }
            val before = capture()
            main { store.evictImages(); store.load(ExpertAvatarReference.key(second)) }
            await { store.image(ExpertAvatarReference.key(second)) != null }
            SystemClock.sleep(200); inst.waitForIdleSync()
            val after = capture()
            assertTrue("Visible image changed after unrelated image completion", before.sameAs(after))
            assertEquals(2, fixture.images.get())
            before.recycle(); after.recycle()
            fun screenshot(name: String) {
                inst.waitForIdleSync(); SystemClock.sleep(300)
                val bitmap = requireNotNull(inst.uiAutomation.takeScreenshot())
                File(inst.targetContext.getExternalFilesDir(null), "expert-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
                bitmap.recycle()
            }
            screenshot("light")
            main { dark.value = true }; screenshot("dark-large")
            main { icon.value = "expert_url_v1_" + "b".repeat(64) }; screenshot("missing")
            main { icon.value = key; scope = EnvironmentScope(AppEnvironment.TEST); store.synchronizeEnvironment(); fixture.fail = true }
            screenshot("environment")
        } finally { main { activity.finish() }; runBlocking { store.close() }; dir.deleteRecursively() }
    }
    @Test fun backgroundEnvironmentNotificationsRemainCompatible() {
        lateinit var store: ExpertAvatarStore
        main { AppConfiguration.initialize(inst.targetContext); store = ExpertAvatarStore.get(inst.targetContext) }
        val original = AppConfiguration.environment
        try {
            AppConfiguration.select(if (original == AppEnvironment.PRODUCTION) AppEnvironment.TEST else AppEnvironment.PRODUCTION)
            await { store.scope === AppConfiguration.capture() }
            AppConfiguration.select(original)
            await { store.scope === AppConfiguration.capture() }
        } finally { AppConfiguration.select(original) }
    }
    @Test fun productionCatalogResolvesContentWriterOnDevice() {
        val dir = File(inst.targetContext.cacheDir, "expert-live-${UUID.randomUUID()}")
        val scope = EnvironmentScope(AppEnvironment.PRODUCTION)
        lateinit var store: ExpertAvatarStore
        main { store = ExpertAvatarStore(dir, { scope }) }
        try {
            await { store.catalogRevision > 0 }
            main { store.load(key) }
            await(40_000) { store.imageUrl(key) == url }
            main { store.load(key) }
            await(30_000) { store.image(key) != null }
        } finally { runBlocking { store.close() }; dir.deleteRecursively() }
    }
}
