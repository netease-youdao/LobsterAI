package com.youdao.lobsterai

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.LabeledIntent
import android.os.Build
import android.service.chooser.ChooserResult
import android.widget.Toast

internal fun fileShareChooser(
    context: Context,
    send: Intent,
    title: String?,
    documentName: String? = null,
): Intent {
    val chooser = if (Build.VERSION.SDK_INT >= 35) {
        // All sheets can reuse this stateless callback. Android fills in the result for each action.
        val callback = PendingIntent.getBroadcast(
            context, 0, Intent(context, ShareCopyReceiver::class.java),
            PendingIntent.FLAG_MUTABLE
        )
        Intent.createChooser(send, title, callback.intentSender)
    } else {
        Intent.createChooser(send, title)
    }
    val uri = send.clipData?.getItemAt(0)?.uri ?: return chooser
    if (uri.scheme != "content" || uri.authority != "${context.packageName}.fileprovider") return chooser
    val save = Intent(context, ConversationShareSaveActivity::class.java).apply {
        setDataAndType(uri, send.type)
        if (documentName != null) putExtra(Intent.EXTRA_TITLE, documentName)
    }
    val label = if (documentName == null) shareText("保存图片", "Save image")
        else shareText("保存到“文件”", "Save to Files")
    val action = LabeledIntent(save, context.packageName, label, android.R.drawable.ic_menu_save)
    return chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(action))
}

internal fun showShareSuccess(context: Context) {
    Toast.makeText(context, shareText("操作成功", "Operation successful"), Toast.LENGTH_SHORT).show()
}

class ShareCopyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (Build.VERSION.SDK_INT < 35) return
        // Selecting a target only identifies the receiving app. Local saves report their own result.
        val result = intent.getParcelableExtra(Intent.EXTRA_CHOOSER_RESULT, ChooserResult::class.java)
        if (result?.type == ChooserResult.CHOOSER_RESULT_COPY) showShareSuccess(context)
    }
}
