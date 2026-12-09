package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.content.ClipboardManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

@RunWith(AndroidJUnit4::class)
class RemoteCodeActionsTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    @Test fun lightCodeActions() = exercise(false)
    @Test fun darkLargeCodeActions() = exercise(true)

    private fun find(node: AccessibilityNodeInfo?, label: String): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.contentDescription?.toString() == label) return node
        for (i in 0 until node.childCount) find(node.getChild(i), label)?.let { return it }
        return null
    }
    private fun codeView(view: View, code: String): TextView? {
        if (view is TextView && view.text.toString() == code) return view
        if (view is ViewGroup) for (i in 0 until view.childCount) codeView(view.getChildAt(i), code)?.let { return it }
        return null
    }
    private fun exercise(dark: Boolean) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
        val code = "const html = \"<script>neverRun()</script>\"; // 中文 👨‍👩‍👧‍👦\n" +
            "const long = \"" + "word ".repeat(32) + "\";\n"
        val markdown = "```js\n" + code + "```"
        val source = mutableStateOf(markdown)
        val mounted = AtomicInteger()
        val disposed = AtomicInteger()
        fun click(label: String) {
            val localized = L10n.source(label)
            var node: AccessibilityNodeInfo? = null
            repeat(30) {
                if (node == null) { node = find(instrumentation.uiAutomation.rootInActiveWindow, localized); if(node == null) SystemClock.sleep(100) }
            }
            var target = checkNotNull(node) { "Missing action: $localized" }
            while (!target.isClickable && target.parent != null) target = target.parent
            assertTrue(target.performAction(AccessibilityNodeInfo.ACTION_CLICK))
            instrumentation.waitForIdleSync()
            SystemClock.sleep(600)
        }
        fun snapshot(name: String) {
            val bitmap = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(context.getExternalFilesDir(null), "code-actions-$name.png").outputStream().use {
                bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            bitmap.recycle()
        }
        try {
            instrumentation.runOnMainSync { activity.setContent {
                val configuration = Configuration(LocalConfiguration.current).apply {
                    uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                        if(dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
                }
                CompositionLocalProvider(LocalConfiguration provides configuration,
                    LocalDensity provides Density(LocalDensity.current.density, if(dark) 1.6f else 1f)) {
                    LobsterTheme {
                        DisposableEffect(Unit) { mounted.incrementAndGet(); onDispose { disposed.incrementAndGet() } }
                        Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp)) {
                            RemoteMarkdownText(source.value)
                        }
                    }
                }
            } }
            SystemClock.sleep(800)
            click("复制代码")
            instrumentation.runOnMainSync {
                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                assertEquals(code, clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            }
            click("自动换行")
            click("收起代码")
            instrumentation.runOnMainSync { source.value = markdown + "\n\n后续输出" }
            SystemClock.sleep(300)
            assertNotNull(find(instrumentation.uiAutomation.rootInActiveWindow, L10n.source("展开代码")))
            click("展开代码")
            var original: TextView? = null
            instrumentation.runOnMainSync { original = codeView(activity.window.decorView, code) }
            assertNotNull(original)
            snapshot(if(dark) "dark-large" else "light")
            repeat(2) { cycle ->
                click("全屏阅读")
                assertEquals(1, mounted.get()); assertEquals(0, disposed.get())
                if (android.os.Build.VERSION.SDK_INT >= 29) instrumentation.runOnMainSync {
                    val reader = android.view.inspector.WindowInspector.getGlobalWindowViews()
                        .mapNotNull { codeView(it, code) as? NumberedCodeTextView }
                        .firstOrNull { it.logicalLineCount > 0 }
                    assertNotNull(reader)
                    assertEquals(2, reader?.logicalLineCount)
                    assertEquals(code, reader?.text?.toString())
                }
                snapshot(if(dark) "reader-dark-large" else "reader-light")
                if(cycle == 0) click("关闭") else {
                    instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
                    instrumentation.waitForIdleSync(); SystemClock.sleep(600)
                }
                assertEquals(1, mounted.get()); assertEquals(0, disposed.get())
                instrumentation.runOnMainSync { assertSame(original, codeView(activity.window.decorView, code)) }
            }
        } finally {
            instrumentation.runOnMainSync { activity.setContent {}; activity.finish() }
        }
    }
}
