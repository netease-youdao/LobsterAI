package com.youdao.lobsterai

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.AnimationDrawable
import android.graphics.drawable.BitmapDrawable
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** API 24–27 only. Hand the platform one independent, opaque full-canvas frame at a time.
 * Delta rectangles, transparency, restore modes and unsupported extensions stay static. */
internal object RemoteLegacyGif {
    const val FILE_LIMIT = 512 * 1024
    const val FRAME_LIMIT = 48
    const val MEMORY_LIMIT = 16L * 1024 * 1024
    data class Frame(val start: Int, val end: Int, val delayMs: Int)
    data class Plan(val width: Int, val height: Int, val header: Int, val frames: List<Frame>, val loop: Boolean)

    // Validate the entire container before allocating pixels. Never interpret compressed pixel data here.
    fun inspect(bytes: ByteArray, size: Int = bytes.size, budget: Long = MEMORY_LIMIT): Plan? = try {
        require(size in 13..minOf(FILE_LIMIT, bytes.size))
        val data = ByteBuffer.wrap(bytes, 0, size).order(ByteOrder.LITTLE_ENDIAN)
        fun byte() = data.get().toInt() and 255
        fun word() = data.short.toInt() and 65535
        fun skip(n: Int) { data.position(data.position() + n) }
        fun palette(flags: Int) {
            if (flags and 128 != 0) skip(6 shl (flags and 7))
        }
        require(String(bytes, 0, 6, Charsets.US_ASCII) in setOf("GIF87a", "GIF89a"))
        skip(6)
        val width = word()
        val height = word()
        require(width in 1..768 && height in 1..768)
        val global = byte()
        skip(2)
        palette(global)
        val header = data.position()
        val frames = mutableListOf<Frame>()
        var delay: Int? = null
        var loop = false
        while (true) {
            val start = data.position()
            when (byte()) {
                0x3b -> break
                0x21 -> when (byte()) {
                    0xf9 -> {
                        require(delay == null && byte() == 4)
                        require(byte() in setOf(0, 4)) // no transparency/user input, disposal 0 or 1
                        delay = (word() * 10).coerceAtLeast(40)
                        skip(1)
                        require(byte() == 0)
                    }
                    0xff -> {
                        require(!loop && frames.isEmpty() && byte() == 11)
                        val name = ByteArray(11).also { data.get(it) }
                        require(String(name, Charsets.US_ASCII) == "NETSCAPE2.0")
                        require(byte() == 3 && byte() == 1 && word() == 0 && byte() == 0)
                        loop = true
                    }
                    else -> error("Unsupported GIF extension")
                }
                0x2c -> {
                    require(frames.size < FRAME_LIMIT)
                    // Input, scratch, metadata, all retained ARGB frames and four working surfaces.
                    val reserve = 3L * FILE_LIMIT + (frames.size + 5L) * width * height * 4
                    require(reserve <= minOf(MEMORY_LIMIT, budget))
                    require(word() == 0 && word() == 0 && word() == width && word() == height)
                    val local = byte()
                    require((local or global) and 128 != 0 && local and 24 == 0)
                    palette(local)
                    require(byte() in 2..8)
                    val first = byte()
                    require(first > 0)
                    skip(first)
                    while (true) {
                        val length = byte()
                        if (length == 0) break
                        skip(length)
                    }
                    frames += Frame(start, data.position(), delay ?: 100)
                    delay = null
                }
                else -> error("Invalid GIF block")
            }
        }
        require(delay == null && !data.hasRemaining() && frames.size >= 2)
        Plan(width, height, header, frames, loop)
    } catch (_: RuntimeException) {
        null
    }

    fun decode(resources: Resources, stream: InputStream, checkActive: () -> Unit = {}): AnimationDrawable? {
        val input = ByteArray(FILE_LIMIT + 1)
        var size = 0
        while (size < input.size) {
            checkActive()
            val read = stream.read(input, size, input.size - size)
            if (read < 0) break
            if (read == 0) return null
            size += read
        }
        val free = Runtime.getRuntime().run { maxMemory() - totalMemory() + freeMemory() }
        val plan = inspect(input, size, free / 3) ?: return null
        val scratch = ByteArray(size)
        input.copyInto(scratch, endIndex = plan.header)
        val animation = AnimationDrawable().apply { isOneShot = !plan.loop }
        val options = BitmapFactory.Options().apply { inPreferredConfig = Bitmap.Config.ARGB_8888 }
        var ready = false
        try {
            for (frame in plan.frames) {
                checkActive()
                input.copyInto(scratch, plan.header, frame.start, frame.end)
                val end = plan.header + frame.end - frame.start
                scratch[end] = 0x3b
                val bitmap = BitmapFactory.decodeByteArray(scratch, 0, end + 1, options) ?: return null
                if (bitmap.width != plan.width || bitmap.height != plan.height ||
                    bitmap.allocationByteCount > plan.width * plan.height * 4) {
                    bitmap.recycle()
                    return null
                }
                animation.addFrame(BitmapDrawable(resources, bitmap), frame.delayMs)
            }
            checkActive()
            ready = true
            return animation
        } finally {
            // The view never saw these private frames. Release them before static fallback.
            if (!ready) repeat(animation.numberOfFrames) {
                (animation.getFrame(it) as? BitmapDrawable)?.bitmap?.recycle()
            }
        }
    }
}
