package com.youdao.lobsterai

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/** Usage hints use the same informational alert as permissions and conversation notices. */
@Composable
internal fun UsagePeakDialog(language: AppLanguage, onDismiss: () -> Unit) {
    UsageInfoDialog(language,"overview.peak","overview.peak_hint",onDismiss)
}

@Composable
internal fun UsageInfoDialog(language: AppLanguage, titleKey: String, messageKey: String, onDismiss: () -> Unit) {
    LobsterNoticeDialog(title = usageText(titleKey,language), message = usageText(messageKey,language),
        dismiss = onDismiss, confirmTitle = usageText("done",language), dismissOnClickOutside = false)
}

/** iOS-style sheet: navigation header, scrollable preview, fixed bottom action. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun UsageSharePreview(file: File, language: AppLanguage, onDismiss: () -> Unit) {
    val context=LocalContext.current
    val colors=drawerPalette()
    val dark=isLobsterInDarkTheme()
    var image by remember(file) { mutableStateOf<ImageBitmap?>(null) }
    var failed by remember(file) { mutableStateOf(false) }
    LaunchedEffect(file) {
        try {
            image=withContext(Dispatchers.IO) { BitmapFactory.decodeFile(file.absolutePath)?.asImageBitmap() }
            if(image==null) failed=true
        } catch(cancelled: CancellationException) { throw cancelled }
        catch(_: Exception) { failed=true }
    }
    LobsterBottomSheet(onDismissRequest=onDismiss,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true),
        dragHandle=null,
        shape=RoundedCornerShape(topStart=20.dp,topEnd=20.dp)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.94f)) {
            Box(Modifier.fillMaxWidth().heightIn(min=56.dp)) {
                Text(usageText("share_preview",language),
                    textAlign=TextAlign.Center,
                    modifier=Modifier.align(Alignment.Center).padding(horizontal=88.dp),
                    style = LobsterTypography.NavigationTitle)
                TextButton(onClick=onDismiss,modifier=Modifier.align(Alignment.CenterStart).padding(start=8.dp),
                    colors=ButtonDefaults.textButtonColors(contentColor=colors.primary)) {
                    Text(usageText("done",language), style = LobsterTypography.ButtonLabel)
                }
            }
            Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
                horizontalAlignment=Alignment.CenterHorizontally) {
                image?.let { Image(it,usageText("share_preview",language),Modifier.fillMaxWidth().aspectRatio(1068f/560)) }
                if(image==null && !failed) LobsterActivityIndicator(color=colors.secondary)
                if(failed) Text(usageText("share_failed",language), color=colors.secondary, style = LobsterTypography.SecondaryBody)
            }
            Button(enabled=image!=null,onClick={
                try { UsageShare.send(context,file) } catch(_: Exception) { failed=true }
            },modifier=Modifier.padding(horizontal=20.dp).padding(bottom=16.dp).fillMaxWidth().heightIn(min=50.dp),
                shape=RoundedCornerShape(12.dp),colors=ButtonDefaults.buttonColors(
                    containerColor=if(dark) LobsterColors.DarkPrimaryActionSurface else LobsterColors.PrimaryActionSurface,
                    contentColor=if(dark) LobsterColors.DarkPrimaryActionText else LobsterColors.PrimaryActionText)) {
                LobsterIcon(LobsterIconName.Share,18.dp,tint=LocalContentColor.current)
                Spacer(Modifier.width(8.dp))
                Text(usageText("share_image",language), style = LobsterTypography.ButtonLabel)
            }
        }
    }
}
