package com.youdao.lobsterai

import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import java.io.File
import java.nio.ByteBuffer
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Dolby Vision profile 8.4 has a backwards-compatible HEVC/HLG base layer. */
internal suspend fun writeHlgVideoPreview(context: Context, uri: Uri, output: File): Boolean {
    if (Build.VERSION.SDK_INT < 28) return false
    val extractor = MediaExtractor()
    try {
        extractor.setDataSource(context, uri, null)
        val tracks = (0 until extractor.trackCount).map(extractor::getTrackFormat)
        val dolby = tracks.firstOrNull { it.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_VIDEO_DOLBY_VISION }
            ?: return false
        if (!dolby.containsKey(MediaFormat.KEY_PROFILE) ||
            dolby.getInteger(MediaFormat.KEY_PROFILE) != MediaCodecInfo.CodecProfileLevel.DolbyVisionProfileDvheSt ||
            !dolby.containsKey(MediaFormat.KEY_TRACK_ID)) return false
        val video = tracks.firstOrNull { format ->
            format.getString(MediaFormat.KEY_MIME) == MediaFormat.MIMETYPE_VIDEO_HEVC &&
                format.containsKey(MediaFormat.KEY_TRACK_ID) &&
                format.getInteger(MediaFormat.KEY_TRACK_ID) == dolby.getInteger(MediaFormat.KEY_TRACK_ID) &&
                format.containsKey(MediaFormat.KEY_COLOR_TRANSFER) &&
                format.getInteger(MediaFormat.KEY_COLOR_TRANSFER) == MediaFormat.COLOR_TRANSFER_HLG
        } ?: return false
        val muxer = MediaMuxer(output.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        try {
            if (video.containsKey(MediaFormat.KEY_ROTATION)) muxer.setOrientationHint(video.getInteger(MediaFormat.KEY_ROTATION))
            val outputTracks = IntArray(tracks.size)
            for ((index, format) in tracks.withIndex()) {
                if (format !== video && format.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") != true) continue
                outputTracks[index] = muxer.addTrack(format)
                extractor.selectTrack(index)
            }
            muxer.start()
            val info = MediaCodec.BufferInfo()
            var buffer = ByteBuffer.allocateDirect(256 * 1024)
            while (extractor.sampleTrackIndex >= 0) {
                currentCoroutineContext().ensureActive()
                val size = extractor.sampleSize
                require(size in 0..32L * 1024 * 1024)
                if (buffer.capacity() < size) buffer = ByteBuffer.allocateDirect(size.toInt())
                buffer.clear()
                val bytes = extractor.readSampleData(buffer, 0)
                check(bytes.toLong() == size)
                val sync = extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0
                info.set(0, bytes, extractor.sampleTime, if (sync) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
                muxer.writeSampleData(outputTracks[extractor.sampleTrackIndex], buffer, info)
                extractor.advance()
            }
            muxer.stop()
            return true
        } finally { muxer.release() }
    } finally { extractor.release() }
}
