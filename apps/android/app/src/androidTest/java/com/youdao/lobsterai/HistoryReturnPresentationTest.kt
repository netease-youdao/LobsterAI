package com.youdao.lobsterai

import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import androidx.compose.runtime.MutableState
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Observe the production history semantics on every draw, including the 220ms return transition. */
@RunWith(AndroidJUnit4::class)
class HistoryReturnPresentationTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()

    @Test fun cachedHistoryNeverFlashesLoadingOnSystemOrToolbarBack() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        fun main(action: () -> Unit) = inst.runOnMainSync(action)
        // Infinite loading indicators keep drawing; wait for a main-thread barrier, not global idleness.
        fun settle() { SystemClock.sleep(500); main {} }
        fun route(name: String) = state(activity, "screen")!!.javaClass.enumConstants!!
            .first { (it as Enum<*>).name == name }
        fun nodes(): List<SemanticsNode> = roots(activity.window.decorView).flatMap {
            descendants(it.semanticsOwner.unmergedRootSemanticsNode)
        }
        fun texts() = nodes().flatMap { it.config.getOrNull(SemanticsProperties.Text).orEmpty() }
            .map { it.text }.toSet()
        fun click(matching: (SemanticsNode) -> Boolean) {
            var node: SemanticsNode? = nodes().first(matching)
            while (node != null) {
                val action = node.config.getOrNull(SemanticsActions.OnClick)?.action
                if (action != null) { assertTrue(action()); return }
                node = node.parent
            }
            error("No clickable parent")
        }
        val session = RemoteSessionSummary("history-return-fixture", "fixture-device", "Computer",
            "Cached history fixture", "", "2026-10-28T00:00:00Z", null)
        val frames = mutableListOf<Set<String>>()
        var observing = false
        val listener = ViewTreeObserver.OnDrawListener {
            if (observing) {
                val text = texts()
                if (L10n.source("会话历史") in text) frames.add(text)
            }
        }
        try {
            settle()
            main {
                // Local identities only: no authenticated client or desktop commands.
                field("profileOwnerId").set(activity, "history-return-fixture")
                set(activity, "profileLoading", true)
                set(activity, "remoteHomeLoading", true)
                set(activity, "remoteClient", null)
                set(activity, "user", LoginUser("history-return-fixture", null, null, null))
                set(activity, "showLaunchScreen", false)
                set(activity, "remoteSessions", listOf(session))
                set(activity, "remoteSessionsLoaded", true)
                set(activity, "selectedSession", session)
                set(activity, "sessionDetailBackScreen", route("SESSIONS"))
                set(activity, "screen", route("SESSION_DETAIL"))
                activity.window.decorView.viewTreeObserver.addOnDrawListener(listener)
            }
            settle()
            repeat(2) { pass ->
                main {
                    frames.clear()
                    observing = true
                    if (pass == 0) activity.onBackPressedDispatcher.onBackPressed()
                    else click { L10n.source("返回") in it.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty() }
                }
                settle()
                main {
                    observing = false
                    assertEquals("SESSIONS", (state(activity, "screen") as Enum<*>).name)
                    assertTrue("Must observe actual history frames", frames.isNotEmpty())
                    assertTrue("Cached rows must be present from the first return frame", frames.all { session.title in it })
                    assertFalse("Returning must never flash loading", frames.any { L10n.source("正在同步会话…") in it })
                    if (pass == 0) click { node ->
                        node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == session.title }
                    }
                }
                settle()
            }
            main {
                set(activity, "networkAvailable", true)
                set(activity, "remoteSessionsError", null)
                set(activity, "remoteSessions", emptyList<RemoteSessionSummary>())
                set(activity, "remoteSessionsLoaded", false)
                set(activity, "remoteSessionsLoading", true)
            }
            settle()
            main { assertTrue("A real initial load still needs feedback", L10n.source("正在同步会话…") in texts()) }
            main { set(activity, "remoteSessionsLoaded", true) }
            settle()
            main {
                assertTrue("A known empty result survives background refresh", L10n.source("暂无远程会话") in texts())
                assertFalse(L10n.source("正在同步会话…") in texts())
                set(activity, "remoteSessionsLoading", false)
                set(activity, "remoteSessionsLoaded", false)
                set(activity, "remoteSessionsError", "fixture error")
            }
            settle()
            main {
                assertTrue("Failed loads retain retry", L10n.source("重新加载") in texts())
                assertFalse(L10n.source("正在同步会话…") in texts())
                set(activity, "networkAvailable", false)
            }
            settle()
            main {
                assertTrue("Offline empty history shows its offline state", L10n.source("网络不可用，联网后将自动加载。") in texts())
                assertFalse(L10n.source("正在同步会话…") in texts())
                set(activity, "remoteSessions", listOf(session))
            }
            settle()
            main {
                assertTrue("Offline cache stays readable", session.title in texts())
                set(activity, "networkAvailable", true)
                set(activity, "remoteSessionsLoading", true)
            }
            settle()
            main {
                assertTrue("Refreshing never replaces existing rows", session.title in texts())
                assertFalse(L10n.source("正在同步会话…") in texts())
                set(activity, "remoteSessionsLoading", false)
            }
            settle()
            val view = activity.window.decorView
            val downTime = SystemClock.uptimeMillis()
            fun touch(action: Int, y: Float) {
                main {
                    val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action,
                        view.width / 2f, view.height * y, 0)
                    try { view.dispatchTouchEvent(event) } finally { event.recycle() }
                }
            }
            touch(MotionEvent.ACTION_DOWN, 0.45f)
            repeat(12) { step ->
                SystemClock.sleep(16)
                touch(MotionEvent.ACTION_MOVE, 0.45f + (step + 1) * 0.035f)
            }
            val generation = field("remoteGeneration").get(activity)
            touch(MotionEvent.ACTION_UP, 0.87f)
            settle()
            main {
                assertNotEquals("Pulling the computer history list must request a refresh",
                    generation, field("remoteGeneration").get(activity))
            }
        } finally {
            main {
                activity.window.decorView.viewTreeObserver.removeOnDrawListener(listener)
                activity.finish()
            }
        }
    }

    private fun roots(view: View): List<ViewRootForTest> = when (view) {
        is ViewRootForTest -> listOf(view)
        is ViewGroup -> (0 until view.childCount).flatMap { roots(view.getChildAt(it)) }
        else -> emptyList()
    }
    private fun descendants(node: SemanticsNode): List<SemanticsNode> = listOf(node) + node.children.flatMap(::descendants)
    private fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
    private fun state(activity: MainActivity, name: String): Any? = (field("${name}\$delegate").get(activity) as MutableState<*>).value
    @Suppress("UNCHECKED_CAST") private fun set(activity: MainActivity, name: String, value: Any?) {
        (field("${name}\$delegate").get(activity) as MutableState<Any?>).value = value
    }
}
