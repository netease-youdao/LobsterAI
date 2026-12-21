package com.youdao.lobsterai
import android.graphics.Bitmap
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
@RunWith(AndroidJUnit4::class)
class ModelPickerParityTest {
 @get:org.junit.Rule val consent=ComposerAcceptedInstallationRule()
 @Test fun rowCommitsImmediatelyAndParametersCommitOnDone() {
  val inst=InstrumentationRegistry.getInstrumentation();val context=inst.targetContext
  val activity=foregroundUiTestActivity()
  val models=listOf("快速","旗舰").map {RemoteModelCatalogItem(it,"1",RemoteModelSource.SUBSCRIPTION,it,null,true,true,true,listOf("off","high","max"),"high")}
  val automation=inst.uiAutomation
  var committed:String?=null
  var committedThinking:String?=null
  fun nodes(n:AccessibilityNodeInfo?):List<AccessibilityNodeInfo> = if(n==null || android.os.Build.VERSION.SDK_INT < 33 && !n.refresh()) emptyList() else listOf(n)+(0 until n.childCount).flatMap {nodes(n.getChild(it))}
  fun all():List<AccessibilityNodeInfo> {if (android.os.Build.VERSION.SDK_INT >= 33) automation.clearCache();return nodes(automation.rootInActiveWindow)}
  fun matches(node: AccessibilityNodeInfo, label: String) =
   node.text?.lines()?.any { it.trim() == label } == true || node.contentDescription?.toString() == label
  fun click(label: String, beforeClick: (AccessibilityNodeInfo) -> Unit = {}) {
   val deadline = SystemClock.uptimeMillis() + 5000
   var match = all().firstOrNull { matches(it, label) }
   while (match == null && SystemClock.uptimeMillis() < deadline) {
    SystemClock.sleep(50)
    match = all().firstOrNull { matches(it, label) }
   }
   var node = requireNotNull(match) { "Missing '$label' in: " + all().mapNotNull { it.contentDescription ?: it.text } }
   while (!node.isClickable) node = node.parent ?: error(label)
   beforeClick(node)
   assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
   inst.waitForIdleSync()
   SystemClock.sleep(350)
  }
  try {
   inst.runOnMainSync { activity.setContent { LobsterTheme {
    activity.ModelPickerSheet(
     models = models.reversed(), initialModelKey = "__inherit_agent__", initialThinking = "off",
     aliasKey = "__inherit_agent__", aliasTitle = null, resolvedAliasModel = models.first(),
     aliasSelectsResolvedModel = true, onDismiss = {},
     onCommit = { key, level -> committed = key; committedThinking = level },
    )
   } } }
   inst.waitForIdleSync();SystemClock.sleep(700)
   val deadline=SystemClock.uptimeMillis()+5000
   val switchLabel = L10n.text("modelPicker.params.thinkingToggle")
   fun switches() = all().filter { it.text?.toString() == switchLabel || it.contentDescription?.toString() == switchLabel }.map { label ->
    generateSequence(label) { it.parent }.first { it.refresh() && it.isCheckable && it.isClickable }
   }
   while(all().none { it.text?.toString() == "旗舰" } && SystemClock.uptimeMillis()<deadline) SystemClock.sleep(100)
   assertTrue(all().any { matches(it, L10n.source("更多")) })
   val initialImage=automation.takeScreenshot()
   File(context.cacheDir,"model-picker-initial.png").outputStream().use {initialImage.compress(Bitmap.CompressFormat.PNG,100,it)};initialImage.recycle()
   assertTrue(switches().isEmpty())
   assertNull(committed)
   assertTrue(all().none { matches(it, "跟随 Agent 默认配置") })
   assertTrue(all().any { matches(it, L10n.source("当前使用")) })
   val current = all().first { matches(it, "快速") }
   assertTrue(generateSequence(current) { it.parent }.any { it.isSelected || it.isChecked })
   click("快速")
   assertEquals(models.first().key, committed)
   assertEquals("off", committedThinking)
   click(L10n.source("配置参数") + " · 旗舰")
   click(L10n.source("关闭"))
   assertEquals(models.first().key, committed)
   assertEquals("off", committedThinking)
   click("旗舰")
   assertEquals(models.last().key, committed)
   click(L10n.source("配置参数") + " · 旗舰")
   val strength = L10n.text("modelPicker.params.effort")
   val high = L10n.source("高")
   val off = L10n.source("关闭")
   val maximum = L10n.source("最大")
   fun awaitSwitch(checked: Boolean, effort: String): AccessibilityNodeInfo {
    val end = SystemClock.uptimeMillis() + 5000
    var observed: Boolean? = null
    while (SystemClock.uptimeMillis() < end) {
     inst.waitForIdleSync()
     val toggle = switches().singleOrNull()
     observed = toggle?.isChecked
     val effortRow = all().firstOrNull { matches(it, strength) }?.let { label ->
      generateSequence(label) { it.parent }.firstOrNull { it.isClickable }
     }
     if (toggle != null && observed == checked && effortRow != null &&
        nodes(effortRow).any { matches(it, effort) }) return toggle
     SystemClock.sleep(50)
    }
    error("Expected reasoning switch checked=$checked with effort '$effort', observed checked=$observed")
   }
   // The whole sheet slides in. Wait for its window position to settle before comparing states.
   fun settledSwitch(checked: Boolean, effort: String): AccessibilityNodeInfo {
    val end = SystemClock.uptimeMillis() + 5000
    var previous = android.graphics.Rect()
    var stillSince = SystemClock.uptimeMillis()
    while (SystemClock.uptimeMillis() < end) {
     val node = awaitSwitch(checked, effort)
     val rect = android.graphics.Rect().also(node::getBoundsInScreen)
     if (rect != previous) {
      previous = rect
      stillSince = SystemClock.uptimeMillis()
     } else if (SystemClock.uptimeMillis() - stillSince >= 300) return node
     SystemClock.sleep(50)
    }
    error("Reasoning switch did not settle")
   }
   val enabled = settledSwitch(true, high)
   val initialBounds = android.graphics.Rect().also(enabled::getBoundsInScreen)
   assertTrue(enabled.performAction(AccessibilityNodeInfo.ACTION_CLICK))
   val disabled = settledSwitch(false, off)
   val disabledBounds = android.graphics.Rect().also(disabled::getBoundsInScreen)
   assertEquals(initialBounds.width(), disabledBounds.width())
   assertEquals(initialBounds.height(), disabledBounds.height())
   assertEquals(initialBounds.left, disabledBounds.left)
   // Sampled accessibility bounds may differ by a fraction of a dp while the sheet settles.
   assertTrue("Changing reasoning mode moved the switch: $initialBounds → $disabledBounds",
       kotlin.math.abs(initialBounds.top - disabledBounds.top) <= context.resources.displayMetrics.density)
   assertTrue(disabled.performAction(AccessibilityNodeInfo.ACTION_CLICK))
   awaitSwitch(true, high)
   click(strength)
   inst.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
   awaitSwitch(true, high)
   val beforeSelection = committedThinking
   click(strength)
   click(maximum) { option ->
    val bounds = android.graphics.Rect().also(option::getBoundsInScreen)
    val density = activity.resources.displayMetrics.density
    assertTrue("Effort options must align with the value side of the row: $initialBounds, $bounds",
        kotlin.math.abs(bounds.right - initialBounds.right) <= density * 2)
    if (activity.resources.configuration.smallestScreenWidthDp < 600) {
     assertEquals("Phone effort menu width", 240f, bounds.width() / density, 2f)
    }
   }
   val afterSelection = settledSwitch(true, maximum)
   assertEquals(beforeSelection, committedThinking)
   val afterBounds = android.graphics.Rect().also(afterSelection::getBoundsInScreen)
   assertTrue(kotlin.math.abs(initialBounds.top - afterBounds.top) <= context.resources.displayMetrics.density)
   val image=inst.uiAutomation.takeScreenshot()
   File(context.cacheDir,"model-picker-parity.png").outputStream().use {image.compress(Bitmap.CompressFormat.PNG,100,it)};image.recycle()
   click(L10n.source("完成"));assertEquals(models.last().key,committed)
   assertEquals("max", committedThinking)
  } finally {inst.runOnMainSync {activity.finish()}}
 }
}
