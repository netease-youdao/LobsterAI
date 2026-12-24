package com.youdao.lobsterai

import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Local action inside the native chooser; never asks for broad storage/photo access. */
class ConversationShareSaveActivity : AdaptiveOrientationActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (intent.data?.scheme != "content" || intent.data?.authority != "$packageName.fileprovider") { finish();return }
        val documentName = intent.getStringExtra(Intent.EXTRA_TITLE)
        if (documentName != null || Build.VERSION.SDK_INT < 29) {
            val document = registerForActivityResult(ActivityResultContracts.CreateDocument(intent.type ?: "application/octet-stream")) { uri ->
                if (uri == null) finish() else save { source -> copy(source, uri) }
            }
            if (savedInstanceState == null) {
                try {
                    document.launch(documentName ?: "LobsterAI-${System.currentTimeMillis()}.png")
                } catch (_: ActivityNotFoundException) {
                    Toast.makeText(this, shareText("无法打开文件选择器", "No file picker available"), Toast.LENGTH_SHORT).show()
                    finish()
                }
            }
            return
        }
        if (savedInstanceState != null) {
            finish()
            return
        }
        save { source ->
            val values = ContentValues().apply {
                put(MediaStore.Images.Media.DISPLAY_NAME, "LobsterAI-${System.currentTimeMillis()}.png")
                put(MediaStore.Images.Media.MIME_TYPE,"image/png")
                put(MediaStore.Images.Media.RELATIVE_PATH,"Pictures/LobsterAI")
                put(MediaStore.Images.Media.IS_PENDING,1)
            }
            val uri=checkNotNull(contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values))
            try {
                copy(source, uri)
                check(contentResolver.update(uri,ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING,0) },null,null)==1)
            } catch(e: Exception) { contentResolver.delete(uri,null,null);throw e }
        }
    }
    private fun copy(source: Uri, destination: Uri) {
        checkNotNull(contentResolver.openInputStream(source)).use { input ->
            checkNotNull(contentResolver.openOutputStream(destination, "wt")).use { output -> input.copyTo(output) }
        }
    }
    private fun save(write: (Uri) -> Unit) {
        lifecycleScope.launch {
            val success = runCatching { withContext(Dispatchers.IO) { write(checkNotNull(intent.data)) } }.isSuccess
            ensureActive()
            if (success) showShareSuccess(this@ConversationShareSaveActivity)
            else Toast.makeText(this@ConversationShareSaveActivity,
                shareText("保存失败，请重试","Could not save. Please retry."),Toast.LENGTH_SHORT).show()
            finish()
        }
    }
}
