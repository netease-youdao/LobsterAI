package com.youdao.lobsterai

import android.content.Context
import android.content.Intent
import android.content.ClipData
import android.graphics.*
import androidx.core.content.FileProvider
import java.io.File
import java.util.UUID

/** Same canvas dimensions, recent 26 columns, palette and year metrics as Portal/iOS. */
internal object UsageShare {
    val colors = intArrayOf(0xFFEBEDF0.toInt(), 0xFFC6DBEF.toInt(), 0xFF6BAED6.toInt(), 0xFF2171B5.toInt(), 0xFF08519C.toInt())
    fun render(context: Context, days: List<UsageDay>, mode: UsageMode, name: String, language: AppLanguage): File {
        val bitmap = Bitmap.createBitmap(2136, 1120, Bitmap.Config.ARGB_8888)
        try {
            val canvas = Canvas(bitmap); canvas.scale(2f, 2f)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG)
            fun rect(x: Float, y: Float, w: Float, h: Float, radius: Float, color: Int) {
                paint.color = color; canvas.drawRoundRect(x, y, x+w, y+h, radius, radius, paint)
            }
            fun text(value: String, x: Float, baseline: Float, width: Float, size: Float, typography: androidx.compose.ui.text.TextStyle = LobsterTypography.Body, center: Boolean = false, muted: Boolean = false) {
                paint.textSize = size; paint.typeface = LobsterTypography.typeface(typography)
                paint.color = if (muted) 0xFF87867F.toInt() else 0xFF34312C.toInt()
                paint.textAlign = if (center) Paint.Align.CENTER else Paint.Align.LEFT
                val label = android.text.TextUtils.ellipsize(value, android.text.TextPaint(paint), width, android.text.TextUtils.TruncateAt.END).toString()
                canvas.drawText(label, if (center) x+width/2 else x, baseline, paint)
            }
            rect(0f,0f,1068f,560f,56f,Color.WHITE)
            val cells = UsageCalendar.cells(days, mode)
            val maximum = cells.maxOfOrNull { it.value } ?: 0
            val last = cells.lastOrNull()?.column ?: 25
            val columns = minOf(26, last + 1); val start = last - columns + 1
            val width = columns * 25f + (columns-1) * 6f; val left = (1068-width)/2
            val logo = BitmapFactory.decodeResource(context.resources, R.drawable.launch_logo)
            logo?.let { canvas.drawBitmap(it, null, RectF(left,57f,left+60f,117f), paint); it.recycle() }
            text(usageText("share_brand",language),left+76,90f,width-76,36f,LobsterTypography.PageTitle)
            text("@$name",left+76,120f,width-76,24f,muted=true)
            cells.filter { it.column >= start }.forEach {
                rect(left+(it.column-start)*31,148f+it.row*31,25f,25f,7f,colors[UsageCalendar.level(it.colorValue,maximum)])
            }
            val metrics = UsageMetrics.from(days)
            val items = listOf(UsageFormat.compact(metrics.total,language) to usageText("share_total",language),
                UsageFormat.compact(metrics.peak,language) to usageText("share_peak",language),
                usageText("days",language,metrics.current) to usageText("current_streak",language),
                usageText("days",language,metrics.longest) to usageText("longest_streak",language))
            items.forEachIndexed { index,item ->
                val x = left+index*width/4
                if(index>0) rect(x,415f,1f,62f,0f,0xFFECEAE2.toInt())
                text(item.first,x+8,437f,width/4-16,30f,LobsterTypography.CardTitle,true)
                text(item.second,x+8,473f,width/4-16,18f,center=true,muted=true)
            }
            val folder = File(context.cacheDir,"usage-shares").apply { check(exists() || mkdirs()) }
            // Do not delete fresh files while another app may still be reading a granted URI.
            folder.listFiles()?.filter { System.currentTimeMillis()-it.lastModified()>86_400_000 }?.forEach { it.delete() }
            val target = File(folder,"token-activity-${UUID.randomUUID()}.png")
            StorageFileMaintenance.protect(target)
            try { target.outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it)) } }
            catch(error: Exception) { target.delete(); throw error }
            return target
        } finally { bitmap.recycle() }
    }
    fun send(context: Context, file: File) {
        val uri = FileProvider.getUriForFile(context,"${context.packageName}.fileprovider",file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type="image/png"; putExtra(Intent.EXTRA_STREAM,uri)
            clipData=ClipData.newUri(context.contentResolver,"Token activity",uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        AppAnalytics.record(RLogAction.USAGE, "operation" to "open_share_sheet")
        context.startActivity(fileShareChooser(context, send, null))
    }
}
