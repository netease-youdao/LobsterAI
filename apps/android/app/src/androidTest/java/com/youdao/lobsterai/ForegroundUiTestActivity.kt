package com.youdao.lobsterai

import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage

/** Some OEMs defer startActivitySync's background launch even under instrumentation.
 * Use the normal shell foreground launch; do not alter app permissions or settings. */
internal fun foregroundUiTestActivity(separateTask: Boolean = false): MainActivity {
    val inst = InstrumentationRegistry.getInstrumentation()
    val component = "${inst.targetContext.packageName}/${MainActivity::class.java.name}"
    val flags = if (separateTask) "-f 0x18000000" else "" // NEW_TASK | MULTIPLE_TASK
    ParcelFileDescriptor.AutoCloseInputStream(inst.uiAutomation.executeShellCommand(
        "am start -W $flags -n $component -a android.intent.action.MAIN -c android.intent.category.LAUNCHER"
    )).use { it.readBytes() }
    repeat(100) {
        var activity: MainActivity? = null
        inst.runOnMainSync {
            activity = ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(Stage.RESUMED).filterIsInstance<MainActivity>().firstOrNull()
        }
        activity?.let { return it }
        SystemClock.sleep(50)
    }
    error("Home test activity did not reach the foreground")
}
