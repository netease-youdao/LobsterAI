package com.youdao.lobsterai

import android.content.Context
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject

internal val scheduleDeviceModel get() = cloudObject("modelRef" to "quick", "displayName" to "Quick", "version" to "1")

/** All cloud traffic in these tests ends at the interceptor. No fixture can mutate a real plan. */
internal fun withScheduleWorkspace(
    respond: (String, JSONObject?) -> JSONObject, verify: (MainActivity, CloudWorkspace) -> Unit,
) {
    val inst = InstrumentationRegistry.getInstrumentation()
    val activity = foregroundUiTestActivity()
    val prefs = inst.targetContext.getSharedPreferences("schedule-fixture-" + cloudUuid(), Context.MODE_PRIVATE)
    val client = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val data = when (val path = request.url.encodedPath.substringAfter("/api/cloud/v1/")) {
            "capabilities" -> cloudObject("environmentId" to "fixture", "protocolVersions" to JSONArray().put(1),
                "admission" to cloudObject("available" to true),
                "features" to cloudObject("mainAgent" to true, "scheduledTasks" to true),
                "schedulePolicy" to cloudObject("version" to 1, "supportsAgentTools" to true,
                    "supportsResultFeed" to true, "canActivate" to true, "dispatchEnabled" to true))
            "main-agent" -> cloudObject("catalogVersion" to "1", "executionModes" to JSONArray().put(
                cloudObject("executionMode" to "standard", "models" to JSONArray().put(scheduleDeviceModel))))
            else -> respond(path, request.body?.let { body ->
                val buffer = Buffer()
                body.writeTo(buffer)
                JSONObject(buffer.readUtf8())
            })
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
            .body(cloudObject("code" to 0, "data" to data).toString().toResponseBody()).build()
    }.build()
    val api = CloudApi(AppConfiguration.capture(), { true }, { _, _ -> "mock.eyJzdWIiOiJmaXQifQ.mock" }, client)
    val ws = CloudWorkspace(api, prefs, "fixture")
    try {
        runBlocking { ws.discover(false) }
        check(ws.canCreate && ws.supportsScheduleAgent)
        verify(activity, ws)
    } finally {
        inst.runOnMainSync { ws.close(); activity.finish() }
        prefs.edit().clear().commit()
    }
}

internal fun scheduleDeviceNodes(): Sequence<AccessibilityNodeInfo> {
    val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache()
    fun nodes(node: AccessibilityNodeInfo?): Sequence<AccessibilityNodeInfo> = sequence {
        if (node == null || android.os.Build.VERSION.SDK_INT < 33 && !node.refresh()) return@sequence
        yield(node)
        for (i in 0 until node.childCount) yieldAll(nodes(node.getChild(i)))
    }
    return nodes(automation.rootInActiveWindow)
}

internal fun scheduleDeviceLabel(label: String, click: Boolean = false) {
    val inst = InstrumentationRegistry.getInstrumentation()
    val deadline = SystemClock.elapsedRealtime() + 10_000
    do {
        var node = scheduleDeviceNodes().firstOrNull {
            it.contentDescription?.toString() == label || it.text?.toString()?.lineSequence()?.contains(label) == true
        }
        if (node != null && !click) return
        while (node != null && !node.isClickable) node = node.parent
        if (node != null && node.isEnabled && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            inst.waitForIdleSync()
            return
        }
        SystemClock.sleep(100)
    } while (SystemClock.elapsedRealtime() < deadline)
    error("Missing schedule control $label")
}
