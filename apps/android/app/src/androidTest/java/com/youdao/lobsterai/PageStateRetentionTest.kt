package com.youdao.lobsterai

import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.Text
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class PageStateRetentionTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    @Test fun historyScrollAndPageStateSurviveNavigationButNeverCrossAccounts() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val route = mutableStateOf("SESSIONS")
        val owner = mutableStateOf<String?>("owner-a")
        val rendered = AtomicReference<Triple<String, String?, Int>>()
        val listRef = AtomicReference<LazyListState>()
        val valueRef = AtomicReference<androidx.compose.runtime.MutableState<Int>>()
        fun main(action: () -> Unit) = inst.runOnMainSync(action)
        fun await(routeName: String, value: Int) {
            val end = SystemClock.uptimeMillis() + 4000
            while (rendered.get() != Triple(routeName, owner.value, value) && SystemClock.uptimeMillis() < end) SystemClock.sleep(20)
            assertEquals(Triple(routeName, owner.value, value), rendered.get())
        }
        try {
            main {
                activity.setContent { LobsterTheme {
                    PageTransitionHost(route.value, owner.value) {
                        val saved = rememberSaveable { mutableStateOf(0) }
                        val list = rememberLazyListState()
                        val displayedValue = saved.value
                        SideEffect { valueRef.set(saved); listRef.set(list); rendered.set(Triple(route.value, owner.value, displayedValue)) }
                        LazyColumn(Modifier.fillMaxSize(), state = list) { items(200) { Text("Item $it") } }
                    }
                } }
            }
            await("SESSIONS", 0)
            main { valueRef.get().value = 42; runBlocking { listRef.get().scrollToItem(60) } }
            await("SESSIONS", 42)
            assertEquals(60, listRef.get().firstVisibleItemIndex)
            main { route.value = "SESSION_DETAIL" }; await("SESSION_DETAIL", 0)
            main { route.value = "SESSIONS" }; await("SESSIONS", 42)
            assertEquals(60, listRef.get().firstVisibleItemIndex)
            main { owner.value = "owner-b" }; await("SESSIONS", 0)
            assertEquals(0, listRef.get().firstVisibleItemIndex)
            main { route.value = "HOME" }; await("HOME", 0)
            main { owner.value = "owner-a"; route.value = "SESSIONS" }; await("SESSIONS", 0)
            assertEquals(0, listRef.get().firstVisibleItemIndex)
        } finally { main { activity.finish() } }
    }
}
