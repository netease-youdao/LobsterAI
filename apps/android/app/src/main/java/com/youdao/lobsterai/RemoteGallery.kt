package com.youdao.lobsterai

import android.content.Context
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

internal object RemoteGallery {
    fun images(entries: List<RemoteConversationEntry>, sessionId: String, files: List<RemoteArtifact>): List<RemoteContentBlock> =
        entries.filterIsInstance<RemoteConversationEntry.Response>().flatMap { turn ->
            RemoteArtifactPolicy.resolveForReply(RemoteConversationArtifacts.blocks(turn.values), sessionId,
                files, turn.messageIds.toSet())
        }.filter { block ->
            block.availability == "ready" && !block.artifactId.isNullOrBlank() &&
                inlineDeliverable(block.name, block.mimeType, block.sizeBytes?.toLongOrNull())
        }.distinctBy { it.artifactId to it.artifactVersion }

    private val legacyGifLock = Mutex()
    // A cancelled download can still occupy a blocking HTTP call while a new image is selected.
    private val imageSlots = Semaphore(2)

    suspend fun loadImage(context: Context, load: () -> RemoteDownloadedFile): Drawable = imageSlots.withPermit {
        withContext(Dispatchers.IO) {
            currentCoroutineContext().ensureActive()
            val file = load()
            currentCoroutineContext().ensureActive()
            val uri = FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.fileprovider", file.file)
            decode(context, uri)
        }
    }

    // Only the foreground image may consume the legacy animation decode budget.
    suspend fun decode(context: Context, uri: Uri): Drawable {
        currentCoroutineContext().ensureActive()
        val resolver = context.contentResolver
        if (Build.VERSION.SDK_INT >= 28) {
            return ImageDecoder.decodeDrawable(ImageDecoder.createSource(resolver, uri)) { decoder, info, _ ->
                decoder.setTargetSampleSize(RemoteImageDecodePolicy.sampleSize(info.size.width, info.size.height))
            }
        }
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        resolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        val options = BitmapFactory.Options().apply {
            inSampleSize = RemoteImageDecodePolicy.sampleSize(bounds.outWidth, bounds.outHeight)
        }
        if (bounds.outMimeType == "image/gif" && options.inSampleSize == 1) {
            val task = currentCoroutineContext()
            legacyGifLock.withLock {
                task.ensureActive()
                try {
                    resolver.openInputStream(uri)?.use {
                        RemoteLegacyGif.decode(context.resources, it) { task.ensureActive() }
                    }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    null
                }
            }?.let { return it }
            task.ensureActive()
        }
        return BitmapDrawable(context.resources, checkNotNull(resolver.openInputStream(uri)?.use {
            BitmapFactory.decodeStream(it, null, options)
        }))
    }
}

@Composable
internal fun RemoteGalleryViewer(images: List<RemoteContentBlock>, selected: RemoteContentBlock,
                                load: (RemoteContentBlock) -> RemoteDownloadedFile,
                                select: (RemoteContentBlock?) -> Unit,
                                open: (RemoteContentBlock) -> Unit) {
    val index = images.indexOfFirst { it.artifactId == selected.artifactId && it.artifactVersion == selected.artifactVersion }
    if (index < 0) {
        LaunchedEffect(selected) { select(null) }
        return
    }
    fun move(delta: Int) { images.getOrNull(index + delta)?.let(select) }
    val context = LocalContext.current
    val image = images[index]
    LobsterFullScreenDialog(onDismissRequest = { select(null) }, revealBehind = true) {
        Column(Modifier.fillMaxSize().background(Color.Black).windowInsetsPadding(WindowInsets.safeDrawing)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(image.name.orEmpty(), color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f))
                TextButton(onClick = { select(null); open(image) }) { Text(L10n.source("打开文件"), color = Color.White) }
                LobsterSheetCloseButton(description = L10n.source("关闭"), onClick = { select(null) })
            }
            Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
                key(image) {
                    val picture by produceState<Result<Drawable>?>(null) {
                        value = try {
                            Result.success(RemoteGallery.loadImage(context) { load(image) })
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            Result.failure(failure)
                        }
                    }
                    val loaded = picture?.getOrNull()
                    if (loaded != null) RemoteZoomableDrawable(loaded, image.name.orEmpty(), Modifier.fillMaxSize(), ::move)
                    else if (picture == null) LobsterActivityIndicator()
                    else Text(L10n.source("文件已不可用"), color = Color.White)
                }
            }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceEvenly) {
                TextButton(enabled = index > 0, onClick = { move(-1) }) { Text(L10n.source("上一张"),
                    color = if (index > 0) Color.White else Color.Gray) }
                Text("${index + 1} / ${images.size}", color = Color.White)
                TextButton(enabled = index < images.lastIndex, onClick = { move(1) }) { Text(L10n.source("下一张"),
                    color = if (index < images.lastIndex) Color.White else Color.Gray) }
            }
        }
    }
}
