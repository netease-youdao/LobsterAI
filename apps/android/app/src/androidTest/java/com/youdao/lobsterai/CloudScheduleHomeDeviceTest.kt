package com.youdao.lobsterai

import androidx.compose.runtime.MutableState
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/** Exercise the real home composer, not a second copy of its tag UI. */
class CloudScheduleHomeDeviceTest {
    @get:Rule val accepted = ComposerAcceptedInstallationRule()

    @Test fun tagKeepsTheOriginalDraftAndExampleOnlyFillsTheComposer() {
        val inst = InstrumentationRegistry.getInstrumentation()
        withScheduleWorkspace({ path, _ -> error("Unexpected request before sending: $path") }) { activity, ws ->
            @Suppress("UNCHECKED_CAST")
            fun state(name: String) = MainActivity::class.java.getDeclaredField(name + "\$delegate")
                .apply { isAccessible = true }.get(activity) as MutableState<Any?>
            fun click(label: String) = scheduleDeviceLabel(label, click = true)
            inst.runOnMainSync {
                state("networkAvailable").value = false
                state("showLaunchScreen").value = false
                state("workspace").value = ws
            }
            scheduleDeviceLabel("Quick")
            click(L10n.source("添加附件"))
            click(scheduleTitle)
            click(scheduleExamples.first())
            assertEquals(scheduleExamples.first(), ws.scheduleDraft)
            val remove = scheduleText("移除定时任务标签", "Remove schedule tag")
            click(remove)
            assertNull(ws.scheduleDraft)
            assertEquals(scheduleExamples.first(), state("cloudDraft").value)
            click(L10n.source("添加附件"))
            click(scheduleTitle)
            assertEquals(scheduleExamples.first(), ws.scheduleDraft)
            inst.runOnMainSync { ws.scheduleDraft = "separate draft" }
            click(remove)
            assertEquals(scheduleExamples.first(), state("cloudDraft").value)
            assertNull(ws.scheduleDraft)
        }
    }
}
