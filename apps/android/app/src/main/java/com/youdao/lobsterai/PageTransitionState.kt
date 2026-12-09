package com.youdao.lobsterai

import android.graphics.Bitmap
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.layer.GraphicsLayer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Bounded in-memory page previews, scoped to the signed-in account by the host.
 * No inactive business page or effects are kept alive. */
@Stable
internal class PageTransitionState {
    internal var currentLayer: GraphicsLayer? = null
    internal var currentKey: String? = null
    private val pages = mutableStateMapOf<String, ImageBitmap>()
    private val order = ArrayDeque<String>()
    private var epoch = 0
    private var capturing = false

    internal fun preview(key: String?): ImageBitmap? = key?.let(pages::get)

    internal fun clearPages() {
        epoch++
        pages.clear()
        order.clear()
    }

    // Capture at settled entry and touch-down, never every animation frame. Keep
    // only small immutable drawings; disposed business pages remain disposed.
    internal suspend fun capturePage(key: String) {
        if (capturing || currentKey != key) return
        val layer = currentLayer ?: return
        val generation = epoch
        capturing = true
        try {
            val full = layer.toImageBitmap()
            if (currentKey != key || epoch != generation) return
            val width = minOf(full.width, 720)
            val height = (full.height.toLong() * width / full.width).toInt().coerceAtLeast(1)
            val image = withContext(Dispatchers.Default) {
                Bitmap.createScaledBitmap(full.asAndroidBitmap(), width, height, true).asImageBitmap()
            }
            if (currentKey != key || epoch != generation) return
            pages[key] = image
            order.remove(key)
            order.addLast(key)
            while (order.size > 6 || pages.values.sumOf { it.width.toLong() * it.height } > 7_000_000L) {
                pages.remove(order.removeFirst())
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            // A missing preview keeps ordinary navigation available.
        } finally { capturing = false }
    }
    var searchSource by mutableStateOf<ImageBitmap?>(null)
        private set
    fun releaseSearchSource() { searchSource = null }
    suspend fun captureSearchSource() {
        searchSource = try { currentLayer?.toImageBitmap() }
        catch (cancelled: CancellationException) { throw cancelled }
        catch (_: Exception) { null }
    }
}
