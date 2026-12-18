package com.youdao.lobsterai
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class HomeDevicePickerTest {
 @get:org.junit.Rule val installation = ComposerAcceptedInstallationRule()
 @Test fun readableComputersCanBeSelectedIncludingOfflineDevices() {
  val inst=InstrumentationRegistry.getInstrumentation()
  val activity=foregroundUiTestActivity()
  val automation=inst.uiAutomation
  var selected:String?=null; val dismissed=mutableStateOf(false); var refreshed=0
  fun device(id:String, online:Boolean=true, readable:Boolean=true)=RemoteDesktop(id,id,null,null,if(online) "online" else "offline",null,true,true,readable,hasControlAccess=true,protocolVersion=1,capabilities=setOf("session.create"))
  fun find(n:AccessibilityNodeInfo?,label:String):AccessibilityNodeInfo? {
   if(n==null)return null
   if(n.text?.toString()==label || n.contentDescription?.toString()==label)return n
   for(i in 0 until n.childCount) find(n.getChild(i),label)?.let{return it}
   return null
  }
  fun node(label:String):AccessibilityNodeInfo? { val end=SystemClock.uptimeMillis()+3000
   while(SystemClock.uptimeMillis()<end){find(automation.rootInActiveWindow,label)?.let{return it};SystemClock.sleep(100)};return null }
  fun click(label:String){var n=node(label)?:error("Missing $label");while(!n.isClickable)n=n.parent?:error("Not clickable $label");assertTrue(n.performAction(AccessibilityNodeInfo.ACTION_CLICK));inst.waitForIdleSync();SystemClock.sleep(250)}
  try {
   inst.runOnMainSync { activity.setContent { LobsterTheme {
    if (!dismissed.value) HomeDevicePickerSheet(
      devices = listOf(device("liuzhq"), device("offline", false), device("locked", readable = false)),
      selectedDeviceId = "liuzhq",
      loading = false,
      error = null,
      networkAvailable = true,
      manualRefreshUntil = 0L,
      text = { it },
      statusText = { if (!it.hasReadAccess) "未连接" else if (it.isOnline) "在线" else "电脑离线" },
      onDismiss = { dismissed.value = true },
      onRefresh = {},
      onManualRefresh = { refreshed++ },
      onSelect = { selected = it.id; true },
    )
   } } }
   assertNotNull(node("liuzhq")); assertNotNull(node("offline"));assertNotNull(node("未连接"))
   var locked=node("locked")!!;while(!locked.isClickable && locked.parent!=null)locked=locked.parent
   assertFalse(locked.isEnabled && locked.isClickable)
   val screenshot=automation.takeScreenshot()
   java.io.File(inst.targetContext.cacheDir,"device-picker-parity.png").outputStream().use {screenshot.compress(android.graphics.Bitmap.CompressFormat.PNG,100,it)};screenshot.recycle()
   click("刷新电脑列表");assertEquals(1,refreshed)
   click("关闭");assertTrue(dismissed.value)
   inst.runOnMainSync { dismissed.value = false }
   click("offline");assertEquals("offline",selected);assertTrue(dismissed.value)
   inst.runOnMainSync { dismissed.value = false }
   click("liuzhq");assertEquals("liuzhq",selected);assertTrue(dismissed.value)
  } finally {inst.runOnMainSync{activity.finish()}}
 }

 @Test fun cloudPickerHeaderActionsHaveEqualBoundsInBothThemes() {
    val inst = InstrumentationRegistry.getInstrumentation()
    val activity = foregroundUiTestActivity()
    val automation = inst.uiAutomation
    val devices = listOf("Workstation-MacBook-Pro-3.local", "BIH-L-X18687.local").mapIndexed { index, name ->
        RemoteDesktop(name, name, null, null, if (index == 0) "offline" else "online",
            null, true, true, true, capabilities = emptySet())
    }
    try {
        for (dark in listOf(false, true)) {
            inst.runOnMainSync {
                activity.setContent {
                    val config = android.content.res.Configuration(androidx.compose.ui.platform.LocalConfiguration.current).apply {
                        uiMode = (uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or
                            if (dark) android.content.res.Configuration.UI_MODE_NIGHT_YES else android.content.res.Configuration.UI_MODE_NIGHT_NO
                    }
                    CompositionLocalProvider(androidx.compose.ui.platform.LocalConfiguration provides config) {
                        LobsterTheme {
                            HomeDevicePickerSheet(devices, null, false, null, true, 0L, { it },
                                { if (it.isOnline) "已连接" else "电脑离线" }, {}, {}, {},
                                cloudSelected = true, cloudSubtitle = "无需连接电脑", onCloud = {},
                                onManageComputers = {}, onSelect = { false })
                        }
                    }
                }
            }
            automation.waitForIdle(300, 5000)
            fun bounds(node: AccessibilityNodeInfo?, label: String): android.graphics.Rect? {
                if (node == null) return null
                if (node.contentDescription?.toString() == label)
                    return android.graphics.Rect().also(node::getBoundsInScreen)
                for (index in 0 until node.childCount) bounds(node.getChild(index), label)?.let { return it }
                return null
            }
            // Measure both buttons in one accessibility snapshot after the sheet finishes sliding.
            val deadline = SystemClock.uptimeMillis() + 5000
            var previous: Pair<android.graphics.Rect, android.graphics.Rect>? = null
            var stableSince = SystemClock.uptimeMillis()
            do {
                val root = automation.rootInActiveWindow
                val refresh = bounds(root, "刷新运行位置")
                val close = bounds(root, "关闭")
                val current = if (refresh != null && close != null) refresh to close else null
                if (current != previous) stableSince = SystemClock.uptimeMillis()
                previous = current
                if (current != null && SystemClock.uptimeMillis() - stableSince >= 350) break
                SystemClock.sleep(60)
            } while (SystemClock.uptimeMillis() < deadline)
            val (refresh, close) = checkNotNull(previous) { "Missing picker header actions" }
            assertEquals(refresh.width(), close.width())
            assertEquals(refresh.height(), close.height())
            assertEquals(refresh.centerY(), close.centerY())
            val bitmap = automation.takeScreenshot()
            java.io.File(inst.targetContext.cacheDir, "cloud-picker-${if (dark) "dark" else "light"}.png")
                .outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
    } finally { inst.runOnMainSync { activity.finish() } }
 }

}
