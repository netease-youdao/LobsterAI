package com.youdao.lobsterai

import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test

class RemoteLegacyGifTest {
    private fun gif(frames: Int = 2, width: Int = 1, height: Int = 1,
                    flags: Int = 4, left: Int = 0, loop: Boolean = true): ByteArray {
        val out = ByteArrayOutputStream()
        fun bytes(vararg values: Int) = values.forEach { out.write(it) }
        fun word(value: Int) = bytes(value, value ushr 8)
        out.write("GIF89a".toByteArray())
        word(width); word(height)
        bytes(128, 0, 0, 0, 0, 0, 255, 255, 255)
        if (loop) {
            bytes(33, 255, 11)
            out.write("NETSCAPE2.0".toByteArray())
            bytes(3, 1, 0, 0, 0)
        }
        repeat(frames) { index ->
            bytes(33, 249, 4, flags)
            word(index * 10)
            bytes(0, 0, 44)
            word(left); word(0); word(width); word(height)
            bytes(0, 2, 2, if (index % 2 == 0) 68 else 76, 1, 0)
        }
        bytes(59)
        return out.toByteArray()
    }

    @Test fun opaqueFramesPreserveTimingAndDoNotCarryAppExtensionsIntoPixelDecoder() {
        val data = gif()
        val plan = checkNotNull(RemoteLegacyGif.inspect(data))
        assertEquals(listOf(40, 100), plan.frames.map { it.delayMs })
        assertTrue(plan.loop)
        assertEquals(19, plan.header)
        plan.frames.forEach { assertEquals(44, data[it.start].toInt()) }
        assertFalse(checkNotNull(RemoteLegacyGif.inspect(gif(loop = false))).loop)
    }

    @Test fun ambiguousCompositionAndInvalidInputsUseStaticFallback() {
        assertNull(RemoteLegacyGif.inspect(gif(1)))
        assertNull(RemoteLegacyGif.inspect(gif(left = 1)))
        listOf(1, 2, 8, 12, 16, 255).forEach { assertNull(RemoteLegacyGif.inspect(gif(flags = it))) }
        val full = gif()
        for (size in 0 until full.size) assertNull(RemoteLegacyGif.inspect(full, size))
        assertNull(RemoteLegacyGif.inspect(full + byteArrayOf(0)))
        assertNull(RemoteLegacyGif.inspect(full.clone().apply { this[0] = 0 }))
        assertNull(RemoteLegacyGif.inspect(full.clone().apply { this[lastIndex - 4] = -1 }))
        assertNull(RemoteLegacyGif.inspect(full.clone().apply { this[lastIndex - 5] = 12 }))
    }

    @Test fun fileDimensionsFramesAndTotalBudgetAreCheckedBeforeAllocatingPixels() {
        assertNull(RemoteLegacyGif.inspect(gif().copyOf(RemoteLegacyGif.FILE_LIMIT + 1)))
        assertNull(RemoteLegacyGif.inspect(gif(width = 0)))
        assertNull(RemoteLegacyGif.inspect(gif(height = 769)))
        assertNull(RemoteLegacyGif.inspect(gif(width = 65535, height = 65535)))
        assertNull(RemoteLegacyGif.inspect(gif(frames = RemoteLegacyGif.FRAME_LIMIT + 1)))
        assertNotNull(RemoteLegacyGif.inspect(gif(frames = RemoteLegacyGif.FRAME_LIMIT)))
        assertNull(RemoteLegacyGif.inspect(gif(12, 640, 480)))
        assertNull(RemoteLegacyGif.inspect(gif(), budget = 64 * 1024))
    }

    @Test fun playbackNeedsAResumedVisibleAttachedHost() {
        assertTrue(RemoteImageDecodePolicy.playAnimation(true, true, true, true))
        assertFalse(RemoteImageDecodePolicy.playAnimation(false, true, true, true))
        assertFalse(RemoteImageDecodePolicy.playAnimation(true, false, true, true))
        assertFalse(RemoteImageDecodePolicy.playAnimation(true, true, false, true))
        assertFalse(RemoteImageDecodePolicy.playAnimation(true, true, true, false))
    }
}
