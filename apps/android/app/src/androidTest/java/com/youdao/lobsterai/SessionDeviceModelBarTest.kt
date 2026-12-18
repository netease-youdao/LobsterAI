package com.youdao.lobsterai
import android.content.res.Configuration
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.runtime.mutableStateOf
import java.util.concurrent.atomic.AtomicInteger
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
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
@RunWith(AndroidJUnit4::class)
class SessionDeviceModelBarTest {
 @get:org.junit.Rule val installation=ComposerAcceptedInstallationRule()
 @Test fun readOnlyDeviceTracksConnectionAndKeepsModelAccessibleAtLargeFont() {
  val inst=InstrumentationRegistry.getInstrumentation()
  val activity=foregroundUiTestActivity()
  val name="liuzhq-MacBook-Pro-with-a-very-long-device-name";val model="Claude-Sonnet-with-a-very-long-model-name"
  val status=mutableStateOf("online"); val clicks=AtomicInteger()
  try {
   inst.runOnMainSync {activity.setContent {
    val config=Configuration(LocalConfiguration.current).apply {uiMode=Configuration.UI_MODE_NIGHT_YES}
    CompositionLocalProvider(LocalConfiguration provides config,LocalDensity provides Density(LocalDensity.current.density,1.5f)) {
     LobsterTheme {Box(Modifier.width(320.dp)) {
      Row(Modifier.fillMaxWidth(), horizontalArrangement=Arrangement.spacedBy(16.dp), verticalAlignment=Alignment.CenterVertically) {
       SessionDeviceLabel(RemoteDesktop("a",name,null,null,status.value,null,true,true,true,capabilities=emptySet()),name,AppLanguage.SIMPLIFIED_CHINESE,Modifier.weight(1f))
       Box(Modifier.weight(1f).heightIn(min=48.dp),contentAlignment=Alignment.CenterEnd) {
        HomeOptionButton(model,LobsterIconName.Waveform,{clicks.incrementAndGet()},emphasized=true)
       }
      }
     }}
    }
   }}
   inst.waitForIdleSync();SystemClock.sleep(500)
   fun find(n:AccessibilityNodeInfo?,label:String):AccessibilityNodeInfo? {
    if(n==null)return null
    if(n.text?.toString()==label||n.contentDescription?.toString()==label)return n
    for(i in 0 until n.childCount)find(n.getChild(i),label)?.let{return it};return null
   }
   fun root():AccessibilityNodeInfo? { inst.uiAutomation.clearCache(); return inst.uiAutomation.rootInActiveWindow }
   val deadline=SystemClock.uptimeMillis()+5000
   while((find(root(),name)==null||find(root(),model)==null)&&SystemClock.uptimeMillis()<deadline) SystemClock.sleep(100)
   val root=root()
   val deviceNode=find(root,name);val modelNode=find(root,model)
   assertNotNull(deviceNode);assertNotNull(modelNode)
   val deviceBounds=Rect();val modelBounds=Rect()
   deviceNode!!.getBoundsInScreen(deviceBounds);modelNode!!.getBoundsInScreen(modelBounds)
   assertTrue("Name controls must not overlap",modelBounds.left>deviceBounds.right)
   assertTrue("Model text must remain visible",modelBounds.width()>20)
   assertFalse("Computer must remain display-only",deviceNode.isClickable)
   assertFalse("Computer must not expose a switch action",deviceNode.actionList.any { it.id==AccessibilityNodeInfo.ACTION_CLICK })
   fun dump(n:AccessibilityNodeInfo?):String {
    if(n==null)return ""
    return "[${n.className} text=${n.text} desc=${n.contentDescription} state=${n.stateDescription}]"+(0 until n.childCount).joinToString { dump(n.getChild(it)) }
   }
   assertEquals(dump(root),"在线",deviceNode.stateDescription?.toString())
   for((value,label) in listOf("offline" to "电脑离线","unknown" to "状态未知","online" to "在线")) {
    inst.runOnMainSync { status.value=value }
    inst.waitForIdleSync();SystemClock.sleep(300)
    val updated=find(root(),name)
    assertNotNull(updated)
    assertEquals(label,updated!!.stateDescription?.toString())
    assertFalse(updated.isClickable)
   }
   var actionNode=find(root(),model)
   while(actionNode!=null && !actionNode.isClickable) actionNode=actionNode.parent
   assertNotNull("Model picker remains clickable",actionNode)
   assertTrue(actionNode!!.performAction(AccessibilityNodeInfo.ACTION_CLICK))
   inst.waitForIdleSync();SystemClock.sleep(300)
   assertEquals(1,clicks.get())
  } finally {inst.runOnMainSync{activity.finish()}}
 }
}
