package com.youdao.lobsterai

import android.content.ContentValues
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Local action inside the native chooser; never asks for broad storage/photo access. */
class ConversationShareSaveActivity : ComponentActivity() {
    private val document = registerForActivityResult(ActivityResultContracts.CreateDocument("image/png")) { uri ->
        if (uri == null) finish() else save { target ->
            contentResolver.openOutputStream(uri)?.use { output -> contentResolver.openInputStream(target)!!.use { it.copyTo(output) } }
                ?: error("image")
        }
    }
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.data?.scheme != "content" || intent.data?.authority != "$packageName.fileprovider") { finish();return }
        if (savedInstanceState != null) {
            // MediaStore work belongs to the previous Activity; do not strand an empty save screen.
            // The older document-picker flow instead waits for its restored ActivityResult callback.
            if (Build.VERSION.SDK_INT >= 29) finish()
            return
        }
        if (Build.VERSION.SDK_INT >= 29) save { source ->
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, "LobsterAI-${System.currentTimeMillis()}.png")
                put(MediaStore.Images.Media.MIME_TYPE,"image/png")
                put(MediaStore.Images.Media.RELATIVE_PATH,"Pictures/LobsterAI")
                put(MediaStore.Images.Media.IS_PENDING,1)
            }
            val uri=checkNotNull(contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values))
            try {
                contentResolver.openOutputStream(uri)!!.use { output -> contentResolver.openInputStream(source)!!.use { it.copyTo(output) } }
                check(contentResolver.update(uri,ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING,0) },null,null)==1)
            } catch(e: Exception) { contentResolver.delete(uri,null,null);throw e }
        } else document.launch("LobsterAI-${System.currentTimeMillis()}.png")
    }
    private fun save(write: (Uri) -> Unit) {
        lifecycleScope.launch {
            val success=runCatching { withContext(Dispatchers.IO) { write(checkNotNull(intent.data)) } }.isSuccess
            Toast.makeText(this@ConversationShareSaveActivity,
                if(success) shareText("图片已保存","Image saved") else shareText("保存失败，请重试","Could not save. Please retry."),Toast.LENGTH_SHORT).show()
            finish()
        }
    }
}
