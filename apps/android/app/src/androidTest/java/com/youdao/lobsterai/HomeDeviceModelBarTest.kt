package com.youdao.lobsterai
import android.content.res.Configuration
import android.graphics.Rect
import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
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
class HomeDeviceModelBarTest {
 @get:org.junit.Rule val installation=ComposerAcceptedInstallationRule()
 @Test fun longNamesRemainSeparatedAtLargeFontInDarkMode() {
  val inst=InstrumentationRegistry.getInstrumentation()
  val activity=foregroundUiTestActivity()
  val name="liuzhq-MacBook-Pro-with-a-very-long-device-name";val model="Claude-Sonnet-with-a-very-long-model-name"
  try {
   inst.runOnMainSync {activity.setContent {
    val config=Configuration(LocalConfiguration.current).apply {uiMode=Configuration.UI_MODE_NIGHT_YES}
    CompositionLocalProvider(LocalConfiguration provides config,LocalDensity provides Density(LocalDensity.current.density,1.5f)) {
     LobsterTheme {Box(Modifier.width(320.dp)) {
      HomeDeviceModelBar(RemoteDesktop("a",name,null,null,"online",null,true,true,true,capabilities=emptySet()),model,AppLanguage.SIMPLIFIED_CHINESE,false,null,{},{})
     }}
    }
   }}
   inst.waitForIdleSync();SystemClock.sleep(500)
   fun find(n:AccessibilityNodeInfo?,label:String):AccessibilityNodeInfo? {
    if(n==null)return null
    if(n.text?.toString()==label||n.contentDescription?.toString()==label)return n
    for(i in 0 until n.childCount)find(n.getChild(i),label)?.let{return it};return null
   }
   val root=inst.uiAutomation.rootInActiveWindow
   val deviceNode=find(root,name);val modelNode=find(root,model)
   assertNotNull(deviceNode);assertNotNull(modelNode)
   val deviceBounds=Rect();val modelBounds=Rect()
   deviceNode!!.getBoundsInScreen(deviceBounds);modelNode!!.getBoundsInScreen(modelBounds)
   assertTrue("Name controls must not overlap",modelBounds.left>deviceBounds.right)
   assertTrue("Model text must remain visible",modelBounds.width()>20)
  } finally {inst.runOnMainSync{activity.finish()}}
 }
}
