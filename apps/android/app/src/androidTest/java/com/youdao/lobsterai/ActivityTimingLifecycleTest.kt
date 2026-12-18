package com.youdao.lobsterai

import android.content.Intent
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Production processing status stays visible without elapsed time; no backend/account calls. */
@RunWith(AndroidJUnit4::class)
class ActivityTimingLifecycleTest {
    @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
    private val inst get() = InstrumentationRegistry.getInstrumentation()
    private fun launch(): MainActivity = inst.startActivitySync(Intent(inst.targetContext, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
    private val timePattern = Regex("^(?:耗时 )?(?:[0-9]+时)?(?:[0-9]+分)?[0-9]+秒$")
    private fun texts(): List<String> {
        if (android.os.Build.VERSION.SDK_INT >= 33) inst.uiAutomation.clearCache()
        fun collect(node: AccessibilityNodeInfo?): List<String> {
            if (node == null) return emptyList()
            return listOfNotNull(node.text?.toString()) +
                (0 until node.childCount).flatMap { collect(node.getChild(it)) }
        }
        return collect(inst.uiAutomation.rootInActiveWindow)
    }
    private fun awaitStatus(expected: String) {
        val end = SystemClock.uptimeMillis() + 5000
        while (SystemClock.uptimeMillis() < end) {
            val labels = texts()
            assertFalse("Elapsed time should not be displayed: $labels", labels.any(timePattern::matches))
            if (expected in labels) return
            SystemClock.sleep(50)
        }
        error("Status missing: $expected")
    }

    @Test fun processingStatusHasNoElapsedTimeDuringContinuousParentRecomposition() {
        val activity = launch()
        val revision = mutableStateOf(0)
        try {
            inst.runOnMainSync { activity.setContent {
                MaterialTheme { Column {
                    Text("revision ${revision.value}")
                    RemoteActiveProcessIndicator()
                } }
            } }
            awaitStatus("正在处理")
            repeat(50) {
                inst.runOnMainSync { revision.value++ }
                SystemClock.sleep(40)
            }
            awaitStatus("revision 50")
            awaitStatus("正在处理")
        } finally { inst.runOnMainSync { activity.finish() } }
    }

    @Test fun rowReplacementCompletionAndNewRunPreserveStatusWithoutElapsedTime() {
        val activity = launch()
        val finished = mutableStateOf(false)
        val run = mutableStateOf("run1")
        try {
            inst.runOnMainSync { activity.setContent { MaterialTheme { Column {
                Text(run.value)
                key(run.value) {
                    if (!finished.value) RemoteActiveProcessIndicator() else Text("Completed")
                }
            } } } }
            awaitStatus("正在处理")
            inst.runOnMainSync { run.value = "reconnected" }
            awaitStatus("reconnected")
            awaitStatus("正在处理")
            inst.runOnMainSync { finished.value = true }
            awaitStatus("Completed")
            assertFalse("正在处理" in texts())
            inst.runOnMainSync { run.value = "run2"; finished.value = false }
            awaitStatus("run2")
            awaitStatus("正在处理")
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
