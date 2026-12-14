package com.youdao.lobsterai

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import cn.jingzhuan.lib.office.OfficePreviewView
import cn.jingzhuan.lib.office.widget.OfficeSheetTabs

/** JZOfficeKit infers CSV from the provider's filename, which can be extensionless for MIME-only attachments. */
internal fun officeViewerUri(uri: Uri, isCsv: Boolean): Uri {
    if (!isCsv || uri.authority != "${BuildConfig.APPLICATION_ID}.fileprovider" ||
        uri.lastPathSegment.orEmpty().endsWith(".csv", ignoreCase = true)) return uri
    // Override only the AndroidX FileProvider display name for the viewer. Export keeps the original URI.
    return uri.buildUpon().clearQuery().appendQueryParameter("displayName", "preview.csv").build()
}

@Composable
internal fun OfficeFilePreview(uri: Uri, onFailure: () -> Unit) = key(uri) {
    var loaded by remember { mutableStateOf(false) }
    var warning by remember { mutableStateOf(false) }
    var workbook by remember { mutableStateOf<OfficePreviewView?>(null) }
    Column(Modifier.fillMaxSize()) {
        if (warning) {
            Text(
                L10n.source("部分内容或格式可能与原文件不同。"),
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                style = LobsterTypography.Caption,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { context ->
                    val viewer = OfficePreviewView(context)
                    viewer.open(uri, object : OfficePreviewView.Listener {
                        override fun onLoaded(info: OfficePreviewView.Info) {
                            loaded = true
                            warning = info.warnings.isNotEmpty()
                            if (info.sheetNames.size > 1) workbook = viewer
                        }

                        override fun onError(error: Exception) {
                            // Image decoding can fail after the document has opened.
                            if (loaded) warning = true else onFailure()
                        }
                    })
                    viewer
                },
                onRelease = { it.clear() },
            )
            if (!loaded) {
                Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
                    contentAlignment = Alignment.Center) { LobsterActivityIndicator() }
            }
        }
        workbook?.let { viewer ->
            AndroidView(
                modifier = Modifier.fillMaxWidth(),
                factory = { OfficeSheetTabs(it).apply { attachTo(viewer) } },
                onRelease = { it.detach() },
            )
        }
    }
}
