package com.youdao.lobsterai

import android.content.res.Configuration
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicIntegerArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PurchaseAppearanceTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun subscriptionOnlyPagePreservesAgreementAndPurchaseGuard() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val automation = instrumentation.uiAutomation
        val activity = foregroundUiTestActivity()
        val clicks = AtomicIntegerArray(6)
        val previousLanguage=if (L10n.languageTag.startsWith("zh")) AppLanguage.SIMPLIFIED_CHINESE else AppLanguage.ENGLISH
        try {
            listOf(false, true).forEachIndexed { iteration, dark ->
                instrumentation.runOnMainSync {
                    L10n.configure(if (dark) AppLanguage.ENGLISH else AppLanguage.SIMPLIFIED_CHINESE)
                    activity.setContent {
                        val density = LocalDensity.current
                        val configuration = Configuration(LocalConfiguration.current).apply {
                            uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                                if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                        }
                        CompositionLocalProvider(LocalConfiguration provides configuration,
                            LocalDensity provides Density(density.density, if (dark) 1.3f else 1f)) {
                            LobsterTheme {
                                Surface(color = androidx.compose.material3.MaterialTheme.colorScheme.background) {
                                    Box(Modifier.width(320.dp).fillMaxHeight()) {
                                        Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                                            // Each theme case starts with a fresh agreement state.
                                            androidx.compose.runtime.key(dark) {
                                                PurchaseContent("12345", "体验版", catalog = PurchasePlanLoading {
                                                    HttpPurchasePlanCatalog.parse(org.json.JSONArray().apply {
                                                        listOf("标准版", "进阶版", "专业版", "卓越版").forEachIndexed { index, name ->
                                                            put(PurchasePresentationFixture.plan(index.toString(), L10n.source(name), index))
                                                        }
                                                    }, L10n.languageTag)
                                                }) { title, url ->
                                                    when (title) {
                                                        "《订阅服务条款》" -> {
                                                            assertEquals("https://c.youdao.com/dict/hardware/law/service_terms.html", url)
                                                            clicks.incrementAndGet(0)
                                                        }
                                                        "《会员自动续费规则》" -> {
                                                            assertEquals("https://c.youdao.com/dict/hardware/law/auto_penewal.html", url)
                                                            clicks.incrementAndGet(1)
                                                        }
                                                        else -> throw AssertionError("Unexpected legal document: $title")
                                                    }
                                                }
                                            }
                                        }
                                        PurchaseNavigationBarBackground(Modifier.align(androidx.compose.ui.Alignment.BottomCenter)
                                            .fillMaxWidth())
                                    }
                                }
                            }
                        }
                    }
                }
                instrumentation.waitForIdleSync()
                fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString()?.startsWith(label) == true || node.contentDescription?.toString() == label) {
                        var target: AccessibilityNodeInfo = node
                        while (!target.isClickable) target = target.parent ?: return null
                        return target
                    }
                    // Compose exposes inline URL links as clickable children; their text can be
                    // carried by the parent AnnotatedString instead of each virtual link node.
                    val legalIndex = listOf(L10n.source("《订阅服务条款》"), L10n.source("《会员自动续费规则》")).indexOf(label)
                    if (legalIndex >= 0 && node.text?.toString()?.contains(label) == true) {
                        val links = (0 until node.childCount).mapNotNull(node::getChild).filter { it.isClickable }
                        if (links.size == 2) return links[legalIndex]
                    }
                    for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
                    return null
                }
                fun textNode(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
                    if (node == null) return null
                    if (node.text?.toString() == label) return node
                    for (i in 0 until node.childCount) textNode(node.getChild(i), label)?.let { return it }
                    return null
                }
                SystemClock.sleep(150)
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                assertTrue(textNode(automation.rootInActiveWindow, L10n.source("加油包")) == null)
                assertTrue(textNode(automation.rootInActiveWindow, "Should not appear") == null)
                // Before agreement acceptance, the subscribe action cannot open the dialog.
                find(automation.rootInActiveWindow, L10n.source("订阅套餐"))?.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                instrumentation.waitForIdleSync()
                SystemClock.sleep(150)
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                assertTrue(textNode(automation.rootInActiveWindow, L10n.source("购买暂未开放")) == null)
                fun scrollNode(root: AccessibilityNodeInfo?, action: Int): AccessibilityNodeInfo? {
                    if (root == null) return null
                    if (root.actionList.any { it.id == action }) return root
                    for (i in 0 until root.childCount) scrollNode(root.getChild(i), action)?.let { return it }
                    return null
                }
                val right = AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
                val left = AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
                val loadedDeadline = SystemClock.uptimeMillis() + 5000
                var selector = scrollNode(automation.rootInActiveWindow, right)
                while (selector == null && SystemClock.uptimeMillis() < loadedDeadline) {
                    SystemClock.sleep(50)
                    automation.clearCache()
                    selector = scrollNode(automation.rootInActiveWindow, right)
                }
                assertTrue("Plan selector should support horizontal scrolling on a narrow screen", selector != null)
                assertTrue(selector!!.performAction(right))
                instrumentation.waitForIdleSync()
                SystemClock.sleep(150)
                if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                val backwards = scrollNode(automation.rootInActiveWindow, left)
                assertTrue("Plan selector should scroll back", backwards != null)
                assertTrue(backwards!!.performAction(left))
                instrumentation.waitForIdleSync()
                SystemClock.sleep(150)
                listOf(L10n.source("标准版"), L10n.source("《订阅服务条款》"), L10n.source("《会员自动续费规则》"), L10n.source("已阅读并同意")).forEach { label ->
                    val deadline = SystemClock.uptimeMillis() + 3000
                    var node: AccessibilityNodeInfo? = null
                    while (node == null && SystemClock.uptimeMillis() < deadline) {
                        if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                        node = find(automation.rootInActiveWindow, label)
                        if (node == null) SystemClock.sleep(50)
                    }
                    fun dump(root: AccessibilityNodeInfo?): String {
                        if (root == null) return ""
                        return "[${root.text}|${root.contentDescription}|click=${root.isClickable}]" +
                            (0 until root.childCount).joinToString("") { dump(root.getChild(it)) }
                    }
                    assertTrue("Missing purchase action: $label tree=${if (node == null) dump(automation.rootInActiveWindow) else ""}", node != null)
                    assertTrue(node!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    instrumentation.waitForIdleSync()
                    SystemClock.sleep(80)
                }
                instrumentation.waitForIdleSync()
                // Android has no payment channel: accepting terms must still not create a purchase action.
                val purchaseAction = find(automation.rootInActiveWindow, L10n.source("订阅套餐"))
                assertTrue(purchaseAction == null || !purchaseAction.isEnabled)
                assertTrue(textNode(automation.rootInActiveWindow, L10n.source("购买暂未开放")) == null)
                assertEquals(iteration + 1, clicks.get(0))
                assertEquals(iteration + 1, clicks.get(1))
                if (InstrumentationRegistry.getArguments().getString("capturePurchase") == "true") {
                    scrollNode(automation.rootInActiveWindow, AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                        ?.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                    instrumentation.waitForIdleSync()
                    SystemClock.sleep(250)
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    val description = if (L10n.languageTag.startsWith("en"))
                        "View details: 100 file shares (valid while subscribed)" else "查看说明：100个文件分享（订阅期内有效）"
                    val tip = find(automation.rootInActiveWindow, description)
                    assertTrue("Missing inline benefit explanation", tip != null)
                    assertTrue(tip!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                    instrumentation.waitForIdleSync()
                    SystemClock.sleep(150)
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    val tipText=if (L10n.languageTag.startsWith("en"))
                        "Share static files including Word, Excel, PowerPoint, images, videos, Markdown, and HTML." else "支持 Word、Excel、PPT、图片、视频、Markdown、HTML 等静态文件分享。"
                    assertTrue("Tip should display the Portal explanation",textNode(automation.rootInActiveWindow,tipText) != null)
                    assertTrue(textNode(automation.rootInActiveWindow,L10n.source("完成")) == null)
                    val tipScreenshot=automation.takeScreenshot()
                    try {
                        java.io.File(instrumentation.targetContext.cacheDir,"purchase-tip-${if (dark) "dark" else "light"}.png")
                            .outputStream().use { tipScreenshot.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it) }
                    } finally { tipScreenshot.recycle() }
                    val now=SystemClock.uptimeMillis()
                    val outsideY=instrumentation.targetContext.resources.displayMetrics.heightPixels / 2f
                    val down=android.view.MotionEvent.obtain(now,now,android.view.MotionEvent.ACTION_DOWN,8f,outsideY,0)
                    val up=android.view.MotionEvent.obtain(now,now+30,android.view.MotionEvent.ACTION_UP,8f,outsideY,0)
                    automation.injectInputEvent(down,true);automation.injectInputEvent(up,true)
                    down.recycle();up.recycle()
                    instrumentation.waitForIdleSync();SystemClock.sleep(150)
                    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
                    assertTrue("Outside tap should close tip",textNode(automation.rootInActiveWindow,tipText) == null)
                    val screenshot = automation.takeScreenshot()
                    try {
                        java.io.File(instrumentation.targetContext.cacheDir, "purchase-${if (dark) "dark" else "light"}.png")
                            .outputStream().use { screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                    } finally { screenshot.recycle() }
                }
            }
        } finally { instrumentation.runOnMainSync { L10n.configure(previousLanguage); activity.finish() } }
    }
}
