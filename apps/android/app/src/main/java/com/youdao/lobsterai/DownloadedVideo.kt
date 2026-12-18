package com.youdao.lobsterai

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri

/** Some download providers wrap the original filename in .download.txt. */
internal object DownloadedVideo {
    private val wrapped = Regex("""^(.+\.(?:mp4|mov|m4v|webm|3gp))(?:\.download)?\.txt$""", RegexOption.IGNORE_CASE)

    fun candidate(name: String): String? = wrapped.matchEntire(name)?.groupValues?.get(1)

    fun mime(name: String): String = if (name.endsWith(".3gp", ignoreCase = true)) "video/3gpp"
        else AlbumMediaPolicy.mimeType(null, name)

    fun verify(context: Context, uri: Uri, name: String): String? {
        val candidate = candidate(name) ?: return null
        val extractor = MediaExtractor()
        return try {
            extractor.setDataSource(context, uri, null)
            AlbumMediaPolicy.videoName(candidate, mime(candidate)).takeIf {
                (0 until extractor.trackCount).any { track ->
                    extractor.getTrackFormat(track).getString(MediaFormat.KEY_MIME)?.startsWith("video/") == true
                }
            }
        } catch (_: Exception) {
            null
        } finally {
            extractor.release()
        }
    }
}
