package com.youdao.lobsterai

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import android.content.Intent
import android.view.View
import android.os.SystemClock
import android.text.Selection
import android.text.Spannable
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.Editable
import android.text.style.ClickableSpan
import android.text.style.ReplacementSpan
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.Markwon
import io.noties.markwon.core.spans.CodeBlockSpan
import io.noties.markwon.core.spans.CodeSpan
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.tables.TableSpan
import io.noties.markwon.ext.latex.JLatexMathPlugin
import io.noties.markwon.inlineparser.MarkwonInlineParserPlugin
import org.commonmark.node.Node
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RemoteMarkdownStreamTest {
    @get:org.junit.Rule val consent = ComposerAcceptedInstallationRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private fun main(action: () -> Unit) = instrumentation.runOnMainSync(action)
    private fun await(condition: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 4000
        while (SystemClock.uptimeMillis() < end) {
            var result = false
            main { result = condition() }
            if (result) return
            SystemClock.sleep(20)
        }
        main { assertTrue("Timed out waiting for rendered content", condition()) }
    }
    private fun renderer(plugin: AbstractMarkwonPlugin? = null): Markwon {
        val context = instrumentation.targetContext
        val builder = Markwon.builder(context).usePlugin(MarkwonInlineParserPlugin.create())
            .usePlugin(RemoteCodeBackgroundPlugin(context.resources.displayMetrics.density, false))
            .usePlugin(RemoteCodeHighlightPlugin(false))
            .usePlugin(TablePlugin.create(context))
            .usePlugin(JLatexMathPlugin.create(17f, JLatexMathPlugin.BuilderConfigure { it.inlinesEnabled(true) }))
        plugin?.let(builder::usePlugin)
        return builder.build()
    }
    private fun fixture(onLaunch: ((Intent) -> Unit)? = null, test: (RemoteStreamingTextView, Markwon) -> Unit) {
        lateinit var view: RemoteStreamingTextView
        lateinit var markwon: Markwon
        val activity = foregroundUiTestActivity()
        main {
            val context = if (onLaunch == null) activity else object : android.content.ContextWrapper(activity) {
                override fun startActivity(intent: Intent) = onLaunch(intent)
            }
            view = RemoteStreamingTextView(context)
            view.setTextIsSelectable(true)
            markwon = renderer()
            activity.setContentView(view)
        }
        try {
            await { view.isAttachedToWindow && view.windowVisibility == View.VISIBLE }
            test(view, markwon)
        } finally { main { view.streaming.dispose(); activity.finish() } }
    }

    @Test fun restoredReplyAndCompletionBypassPendingAnimation() = fixture { view, markwon ->
        val initial = "已收到的正文".repeat(200)
        val final = initial + "新增的正文".repeat(200)
        main {
            view.streaming.submit(initial, "style", markwon, true, showInitialSnapshot = true)
            assertEquals(initial, view.text.toString())
            view.streaming.submit(initial + "新增", "style", markwon, true, showInitialSnapshot = true)
            view.streaming.submit(final, "style", markwon, false, showInitialSnapshot = true)
            assertEquals(final, view.text.toString())
        }
    }

    @Test fun scrollingBackToLiveCloudReplyShowsOffscreenDeltasOnFirstFrame() {
        val activity = foregroundUiTestActivity()
        val original = "云端回复".repeat(45)
        val source = mutableStateOf(original)
        var scrollTo: (Int) -> Unit = {}
        var mounted = false
        var firstFrame: String? = null
        var latestFrame = ""
        fun findText(view: View): RemoteStreamingTextView? {
            if (view is RemoteStreamingTextView) return view
            if (view is android.view.ViewGroup) for (i in 0 until view.childCount) {
                findText(view.getChildAt(i))?.let { return it }
            }
            return null
        }
        val root = activity.window.decorView
        val listener = android.view.ViewTreeObserver.OnPreDrawListener {
            findText(root)?.let { text ->
                latestFrame = text.text.toString()
                if (firstFrame == null) firstFrame = latestFrame
            }
            true
        }
        try {
            main {
                activity.setContent {
                    LobsterTheme {
                        val list = rememberLazyListState()
                        val scope = rememberCoroutineScope()
                        SideEffect { scrollTo = { index -> scope.launch { list.scrollToItem(index) } } }
                        LazyColumn(Modifier.fillMaxSize(), state = list) {
                            item(key = "reply") {
                                DisposableEffect(Unit) { mounted = true; onDispose { mounted = false } }
                                CompositionLocalProvider(LocalCloudMessageSnapshot provides true) {
                                    RemoteMarkdownText(source.value, isStreaming = true)
                                }
                            }
                            items(80) { Spacer(Modifier.fillMaxWidth().height(90.dp)) }
                        }
                    }
                }
                root.viewTreeObserver.addOnPreDrawListener(listener)
            }
            await { mounted && latestFrame == original }
            main { scrollTo(60) }
            await { !mounted }
            val updated = original + "离屏期间追加的正文"
            main { source.value = updated; firstFrame = null; scrollTo(0) }
            await { mounted && firstFrame != null }
            main { assertEquals(updated, firstFrame); source.value += "继续输出" }
            await { latestFrame == updated + "继续输出" }
        } finally {
            main { root.viewTreeObserver.removeOnPreDrawListener(listener); activity.finish() }
        }
    }

    @Test fun replyLinkTapOpensOnlyItsWebAddress() {
        val launches = mutableListOf<Intent>()
        fixture(onLaunch = { launches.add(it) }) { view, _ ->
            main {
                val renderer = remoteMarkdownRenderer(view.context, 18f, RemoteMarkdownTone.Primary, 0, false)
                view.streaming.submit("参考：[网页](https://example.com/docs) · [本机](file:///tmp/ignored)", "style", renderer, false)
            }
            await { view.layout != null && view.text.contains("本机") }
            fun tap(label: String, fraction: Float = 0.5f) = main {
                val at = view.text.indexOf(label)
                val layout = view.layout
                val line = layout.getLineForOffset(at)
                val left = layout.getPrimaryHorizontal(at)
                val x = left + (layout.getPrimaryHorizontal(at + 1) - left) * fraction + view.totalPaddingLeft
                val y = (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f + view.totalPaddingTop
                val now = SystemClock.uptimeMillis()
                for (action in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP)) {
                    val event = android.view.MotionEvent.obtain(now, now, action, x, y, 0)
                    view.dispatchTouchEvent(event)
                    event.recycle()
                }
            }
            tap(" ·", fraction = 0.15f)
            assertTrue("Whitespace next to a link must not open it", launches.isEmpty())
            SystemClock.sleep(android.view.ViewConfiguration.getDoubleTapTimeout().toLong())
            tap("本机")
            assertTrue(launches.isEmpty())
            SystemClock.sleep(android.view.ViewConfiguration.getDoubleTapTimeout().toLong())
            val handled = mutableListOf<String>()
            main { view.conversationLinkHandler = { url ->
                (conversationLink(url, listOf("ignored")) is ConversationLink.File).also { if (it) handled += url }
            } }
            tap("本机")
            assertEquals(listOf("file:///tmp/ignored"), handled)
            SystemClock.sleep(android.view.ViewConfiguration.getDoubleTapTimeout().toLong())
            tap("网页")
            assertEquals(Intent.ACTION_VIEW, launches.single().action)
            assertEquals("https://example.com/docs", launches.single().dataString)
        }
    }

    @Test fun pressingOrDraggingAcrossALinkDoesNotOpenIt() {
        val launches = mutableListOf<Intent>()
        fixture(onLaunch = { launches.add(it) }) { view, _ ->
            main {
                val renderer = remoteMarkdownRenderer(view.context, 18f, RemoteMarkdownTone.Primary, 0, false)
                view.streaming.submit("参考：[Release notes](https://example.com/docs)", "style", renderer, false)
            }
            await { view.layout != null && view.text.contains("Release") }
            var down = 0L
            fun touch(action: Int, dx: Float = 0f) = main {
                val now = SystemClock.uptimeMillis()
                if (action == android.view.MotionEvent.ACTION_DOWN) down = now
                val layout = view.layout
                val at = view.text.indexOf("lease")
                val line = layout.getLineForOffset(at)
                val x = view.totalPaddingLeft + layout.getPrimaryHorizontal(at) + dx
                val y = view.totalPaddingTop + (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f
                val event = android.view.MotionEvent.obtain(down, now, action, x, y, 0)
                view.dispatchTouchEvent(event)
                event.recycle()
            }
            val slop = android.view.ViewConfiguration.get(view.context).scaledTouchSlop.toFloat()
            touch(android.view.MotionEvent.ACTION_DOWN)
            touch(android.view.MotionEvent.ACTION_MOVE, slop * 3)
            touch(android.view.MotionEvent.ACTION_UP)
            assertTrue(launches.isEmpty())
            SystemClock.sleep(android.view.ViewConfiguration.getDoubleTapTimeout().toLong() + 50)
            touch(android.view.MotionEvent.ACTION_DOWN)
            SystemClock.sleep(android.view.ViewConfiguration.getLongPressTimeout().toLong() + 250)
            touch(android.view.MotionEvent.ACTION_UP)
            main {
                assertTrue("Long press must select text", view.hasSelection())
                assertTrue("Long press must not open the URL", launches.isEmpty())
            }
        }
    }

    @Test fun graphemeBoundariesKeepEmojiAndCombiningCharactersWhole() {
        listOf("👨‍👩‍👧‍👦", "👍🏽", "🇨🇳", "e\u0301", "✈️", "\r\n").forEach { cluster ->
            assertArrayEquals(cluster, intArrayOf(0, cluster.length), RemoteMarkdownReveal.ends(SpannableStringBuilder(cluster)))
        }
    }

    @Test fun parsedStreamingKeepsAtomicSpansAndFinalFormatting() = fixture { view, markwon ->
        val source = "正文👨‍👩‍👧‍👦".repeat(20) + "\n\n# 标题\n\n**粗体** [链接](https://example.com) `code`\n\n" +
            "```swift\nlet x = 1\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n\$E=mc^2\$\n\n> 引用\n\n- 列表"
        lateinit var complete: Spanned
        val lengths = mutableListOf<Int>()
        main {
            complete = markwon.toMarkdown(RemoteMarkdown.normalize(source))
            val ranges = complete.getSpans(0, complete.length, Any::class.java).filter {
                it is ReplacementSpan || it is ClickableSpan || it is CodeBlockSpan || it is CodeSpan || it is TableSpan
            }.map { complete.getSpanStart(it) to complete.getSpanEnd(it) }
            assertTrue(ranges.isNotEmpty())
            view.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    val end = s?.length ?: 0
                    lengths += end
                    assertFalse("No atomic span may be clipped at $end", ranges.any { end > it.first && end < it.second })
                }
                override fun afterTextChanged(s: Editable?) {}
            })
            view.streaming.submit(source, "style", markwon, true)
        }
        await { view.text.toString() == complete.toString() }
        main {
            val accessibility = view.context.getSystemService(android.content.Context.ACCESSIBILITY_SERVICE) as android.view.accessibility.AccessibilityManager
            assertTrue("Must produce intermediate text; lengths=$lengths visible=${view.windowVisibility} " +
                "animators=${android.animation.ValueAnimator.areAnimatorsEnabled()} exploration=${accessibility.isTouchExplorationEnabled}",
                lengths.any { it > 0 && it < complete.length })
            assertTrue(view.movementMethod.canSelectArbitrarily())
            assertTrue((view.text as Spanned).getSpans(0, view.length(), CodeBlockSpan::class.java).isNotEmpty())
        }
    }

    @Test fun burstUpdatesAreCoalescedAndCompletionIsNotLost() = fixture { view, _ ->
        var parses = 0
        lateinit var markwon: Markwon
        main {
            markwon = renderer(object : AbstractMarkwonPlugin() { override fun beforeRender(node: Node) { parses++ } })
            repeat(30) { view.streaming.submit("逐步".repeat(it + 1), "style", markwon, true) }
            view.streaming.submit("逐步".repeat(30) + "完成", "style", markwon, false)
        }
        await { view.text.toString() == "逐步".repeat(30) + "完成" }
        main { assertEquals(1, parses) }
    }

    @Test fun selectingTextDefersUpdatesUntilSelectionEnds() = fixture { view, markwon ->
        main {
            view.streaming.submit("保留选择文本", "style", markwon, false)
            Selection.setSelection(view.text as Spannable, 1, 4)
            view.streaming.submit("保留选择文本，新的内容", "style", markwon, true)
            view.streaming.submit("保留选择文本，最终内容", "style", markwon, false)
        }
        SystemClock.sleep(180)
        main {
            assertEquals("保留选择文本", view.text.toString())
            assertEquals(1, view.selectionStart)
            assertEquals(4, view.selectionEnd)
            Selection.removeSelection(view.text as Spannable)
        }
        await { view.text.toString() == "保留选择文本，最终内容" }
    }

    @Test fun historyReducedMotionAndCorrectionsShowFullContent() = fixture { view, markwon ->
        main {
            view.streaming.submit("历史内容", "style", markwon, false)
            assertEquals("历史内容", view.text.toString())
            view.streaming.submit("完整无动画".repeat(80), "style", markwon, true, allowAnimation = false)
        }
        await { view.text.toString() == "完整无动画".repeat(80) }
        main { view.streaming.submit("权威修正", "style", markwon, true) }
        await { view.text.toString() == "权威修正" }
    }

    @Test fun detachingCancelsPendingWorkAndReattachDoesNotReplay() = fixture { view, markwon ->
        main {
            view.streaming.submit("首次", "style", markwon, true)
            view.streaming.detach()
            view.streaming.submit("最新完成", "style", markwon, false)
        }
        SystemClock.sleep(180)
        main {
            assertEquals("", view.text.toString())
            view.streaming.attach()
        }
        await { view.text.toString() == "最新完成" }
    }

    @Test fun highlightedCodeSurvivesStreamingSelectionAndThemeChange() = fixture { view, markwon ->
        val source = "行内 `inline code`。\n\n```js\nconst value = 42; // 中文\n```"
        main { view.streaming.submit(source, "light", markwon, true) }
        await { view.text.toString().contains("中文") }
        fun keywordColor(): Int? {
            val text = view.text as Spanned
            val start = text.toString().indexOf("const")
            return text.getSpans(start, start + 5, android.text.style.ForegroundColorSpan::class.java)
                .firstOrNull()?.foregroundColor
        }
        main {
            assertEquals(0xffa626a4.toInt(), keywordColor())
            val text = view.text as Spannable
            val start = text.toString().indexOf("const")
            Selection.setSelection(text, start, start + 5)
            view.streaming.submit(source + "\n\n追加正文", "light", markwon, false)
        }
        SystemClock.sleep(120)
        main {
            assertEquals("const", view.text.subSequence(view.selectionStart, view.selectionEnd).toString())
            assertTrue(view.onTextContextMenuItem(android.R.id.copy))
            val clipboard = view.context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            assertEquals("const", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            Selection.removeSelection(view.text as Spannable)
        }
        await { view.text.toString().contains("追加正文") }
        main {
            val dark = remoteMarkdownRenderer(view.context, 17f, RemoteMarkdownTone.Primary,
                android.graphics.Color.BLUE, true)
            view.streaming.submit(source + "\n\n追加正文", "dark", dark, false)
        }
        await { keywordColor() == 0xffc678dd.toInt() }
        main {
            assertTrue((view.text as Spanned).getSpans(0, view.length(), CodeBlockSpan::class.java).isNotEmpty())
            val start = view.text.toString().indexOf("inline code")
            Selection.setSelection(view.text as Spannable, start, start + "inline code".length)
            assertTrue(view.onTextContextMenuItem(android.R.id.copy))
            val clipboard = view.context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            assertEquals("inline code", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            Selection.removeSelection(view.text as Spannable)
        }
    }

    @Test fun growingVisibleCodeBlockDoesNotDisappearBetweenUpdates() = fixture { view, markwon ->
        main { view.streaming.submit("```text\noriginal", "style", markwon, true) }
        await { view.text.toString().contains("original") }
        val lengths = mutableListOf<Int>()
        main {
            view.addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { lengths += s?.length ?: 0 }
                override fun afterTextChanged(s: Editable?) {}
            })
            view.streaming.submit("```text\noriginal next", "style", markwon, true)
        }
        await { view.text.toString().contains("next") }
        main { view.streaming.submit("```text\noriginal next line", "style", markwon, true) }
        await { view.text.toString().contains("next line") }
        main { assertFalse(lengths.any { it < "original".length }) }
    }

    @Test fun laterAnimationFrameFailureFallsBackAndNextMessageRecovers() = fixture { view, markwon ->
        val source = "**完整原文**".repeat(60)
        var failedFrames = 0
        main {
            val broken = renderer(object : AbstractMarkwonPlugin() {
                override fun beforeSetText(textView: android.widget.TextView, markdown: Spanned) {
                    if (markdown.isNotEmpty()) {
                        failedFrames++
                        throw IllegalStateException("frame fixture")
                    }
                }
            })
            view.streaming.submit(source, "style", broken, true)
        }
        await { view.text.toString() == source }
        main {
            assertEquals(1, failedFrames)
            assertTrue(view.movementMethod.canSelectArbitrarily())
            view.streaming.submit("恢复后的正文", "style", markwon, false)
        }
        await { view.text.toString() == "恢复后的正文" }
    }

    @Test fun disposedViewRejectsLateUpdatesAndAttachCallbacks() = fixture { view, markwon ->
        main {
            view.streaming.submit("保留已有内容", "style", markwon, false)
            view.streaming.submit("等待刷新", "style", markwon, true)
            view.streaming.dispose()
            view.streaming.submit("不应出现", "style", markwon, false)
            view.streaming.attach()
            view.streaming.finish()
        }
        SystemClock.sleep(200)
        main { assertEquals("保留已有内容", view.text.toString()) }
    }

    @Test fun detachFreezesPartialContentUntilReattached() = fixture { view, markwon ->
        val source = "渐进显示".repeat(120)
        main { view.streaming.submit(source, "style", markwon, true) }
        await { view.length() in 1 until source.length }
        var before = ""
        main {
            before = view.text.toString()
            view.streaming.detach()
            view.streaming.finish()
        }
        SystemClock.sleep(160)
        main {
            assertEquals(before, view.text.toString())
            view.streaming.attach()
        }
        await { view.text.toString() == source }
    }

    @Test fun systemCopyUsesSelectedTextAndUpdatesResumeAfterDismissal() = fixture { view, markwon ->
        main {
            view.streaming.submit("保留选择文本", "style", markwon, false)
            Selection.setSelection(view.text as Spannable, 1, 4)
            view.streaming.submit("保留选择文本，最新内容", "style", markwon, true)
            assertTrue(view.onTextContextMenuItem(android.R.id.copy))
            val clipboard = view.context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            assertEquals("留选择", clipboard.primaryClip?.getItemAt(0)?.text?.toString())
            // Android may keep the selection after copy; dismiss it like a tap.
            Selection.removeSelection(view.text as Spannable)
        }
        await { view.text.toString() == "保留选择文本，最新内容" }
    }

    @Test fun styleChangeAndHistoryKeepCompleteSpansWithoutReplay() = fixture { view, markwon ->
        val source = "# 标题\n\n**粗体** `代码`\n\n| A | B |\n| --- | --- |\n| 1 | 2 |"
        main {
            val complete = markwon.toMarkdown(RemoteMarkdown.normalize(source))
            view.streaming.submit(source, "original", markwon, false)
            assertEquals(complete.toString(), view.text.toString())
            view.streaming.submit(source, "large-dark", markwon, false)
            assertEquals(complete.toString(), view.text.toString())
            val result = view.text as Spanned
            listOf(CodeSpan::class.java, TableSpan::class.java).forEach { type ->
                val expected = complete.getSpans(0, complete.length, type)
                val actual = result.getSpans(0, result.length, type)
                assertEquals(expected.size, actual.size)
                expected.zip(actual).forEach { (first, second) ->
                    assertEquals(complete.getSpanStart(first), result.getSpanStart(second))
                    assertEquals(complete.getSpanEnd(first), result.getSpanEnd(second))
                }
            }
        }
    }

    @Test fun parserFailureFallsBackToReadableSource() = fixture { view, _ ->
        main {
            val broken = renderer(object : AbstractMarkwonPlugin() {
                override fun beforeRender(node: Node) { throw IllegalStateException("fixture") }
            })
            view.streaming.submit("**可读原文**", "style", broken, false)
            assertEquals("**可读原文**", view.text.toString())
            assertTrue(view.movementMethod.canSelectArbitrarily())
        }
    }
}
