package com.youdao.lobsterai

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.compose.runtime.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream
import java.util.UUID

internal class FeedbackState : ViewModel() {
    var draft by mutableStateOf(FeedbackDraft()); private set
    var editor by mutableStateOf(TextFieldValue()); private set
    var stage by mutableStateOf(""); private set
    var importing by mutableStateOf(false); private set
    var notice by mutableStateOf<Pair<String, FeedbackError>?>(null); private set
    var success by mutableStateOf(false); private set
    var submittedID by mutableStateOf<Long?>(null); private set
    var confirmDiscard by mutableStateOf(false)
    private var owner: String? = null
    private var generation = 0L
    private var job: Job? = null
    private var importJob: Job? = null
    val busy: Boolean get() = stage.isNotEmpty()
    val canSubmit: Boolean get() = !busy && !importing && !success && draft.content.isNotBlank()
    val hasContent: Boolean get() = editor.text.isNotBlank() || draft.images.isNotEmpty()
    fun configure(newOwner: String?) {
        if (owner != newOwner) { reset(); owner = newOwner }
    }
    fun reset() {
        generation++
        job?.cancel(); importJob?.cancel(); job = null; importJob = null
        draft = FeedbackDraft(); editor = TextFieldValue(); stage = ""; importing = false
        notice = null; success = false; submittedID = null; confirmDiscard = false
    }
    fun report(error: FeedbackError) { notice = UUID.randomUUID().toString() to error }
    fun dismissNotice(id: String) { if (notice?.first == id) notice = null }
    private fun edit(next: FeedbackDraft) {
        if (busy || success || next == draft) return
        draft = next.copy(requestId = UUID.randomUUID().toString())
        notice = null
    }
    fun setCategory(value: FeedbackCategory) = edit(draft.copy(category = value))
    fun setLogs(value: Boolean) = edit(draft.copy(includeLogs = value))
    fun remove(id: String) { edit(draft.copy(images = draft.images.filterNot { it.id == id })) }
    fun cancelImport() {
        importJob?.cancel(); importJob = null; importing = false
    }
    fun setText(value: TextFieldValue) {
        if (busy || success) return
        // Keep the composing range intact while an IME is building a character.
        if (value.composition != null) { editor = value; return }
        val text = feedbackTrimText(value.text)
        editor = if (text == value.text) value else TextFieldValue(text, TextRange(text.length))
        edit(draft.copy(content = text))
        if (text != value.text) report(FeedbackError.TEXT)
    }
    fun commitEditor() { setText(editor.copy(composition = null)) }
    fun importImages(context: Context, uris: List<Uri>) {
        if (busy || importing || success || uris.isEmpty()) return
        if (uris.size + draft.images.size > FeedbackLimits.IMAGES) { report(FeedbackError.IMAGE_COUNT); return }
        importing = true; notice = null
        val stamp = generation
        importJob = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val task = currentCoroutineContext()[Job]
            try {
                val imported = withContext(Dispatchers.IO) {
                    val result = mutableListOf<FeedbackImage>()
                    for (uri in uris) {
                        ensureActive()
                        val image = readFeedbackImage(context.applicationContext, uri)
                        result.add(image)
                        FeedbackDraft.validateImages(result)
                    }
                    result
                }
                if (generation != stamp || importJob !== task) return@launch
                FeedbackDraft.validateImages(draft.images + imported)
                edit(draft.copy(images = draft.images + imported))
                FeedbackDiagnostics.record(DiagnosticEvent.IMAGE_IMPORT_OK)
            } catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                if (generation != stamp || importJob !== task) return@launch
                report((error as? FeedbackException)?.reason ?: FeedbackError.IMAGE_READ)
                FeedbackDiagnostics.record(DiagnosticEvent.IMAGE_IMPORT_FAILED)
            } finally { if (generation == stamp && importJob === task) { importing = false; importJob = null } }
        }
        importJob?.start()
    }
    fun submit(api: FeedbackSubmitting) {
        commitEditor()
        if (!canSubmit) return
        try { draft.validate() } catch (error: FeedbackException) { report(error.reason); return }
        val snapshot = draft
        val analytics = AppAnalytics.begin(RLogAction.FEEDBACK, "category" to snapshot.category.name.lowercase(java.util.Locale.ROOT),
            "image_count" to snapshot.images.size, "include_logs" to snapshot.includeLogs)
        val stamp = generation
        stage = "preparing"; notice = null
        job = viewModelScope.launch(start = CoroutineStart.LAZY) {
            val task = currentCoroutineContext()[Job]
            try {
                val receipt = api.submit(snapshot) { step -> viewModelScope.launch { if (job === task && task?.isActive == true) stage = step } }
                analytics.success()
                if (stamp == generation) { submittedID = receipt; success = true }
            } catch (error: CancellationException) { analytics.failure(error); throw error }
            catch (error: Exception) { analytics.failure(error); if (stamp != generation) return@launch; report(feedbackFailure(error)); FeedbackDiagnostics.record(DiagnosticEvent.FEEDBACK_FAILED) }
            finally { if (job === task) stage = "" }
        }
        job?.start()
    }
}
internal fun readFeedbackImage(context: Context, uri: Uri): FeedbackImage {
    if (uri.scheme != "content") throw FeedbackException(FeedbackError.IMAGE_READ)
    val bytes = context.contentResolver.openInputStream(uri)?.use {
        readFeedbackBytes(it, FeedbackLimits.IMAGE_BYTES, FeedbackError.IMAGE_SIZE)
    } ?: throw FeedbackException(FeedbackError.IMAGE_READ)
    val mime = feedbackMime(bytes) ?: throw FeedbackException(FeedbackError.IMAGE_TYPE)
    val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
    if (options.outWidth <= 0 || options.outHeight <= 0 || options.outWidth.toLong() * options.outHeight > 100_000_000) throw FeedbackException(FeedbackError.IMAGE_READ)
    options.inJustDecodeBounds = false
    options.inSampleSize = 1
    while (maxOf(options.outWidth, options.outHeight) / options.inSampleSize > 384) options.inSampleSize *= 2
    val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: throw FeedbackException(FeedbackError.IMAGE_READ)
    val thumbnail = try { ByteArrayOutputStream().use { out ->
        if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 80, out)) throw FeedbackException(FeedbackError.IMAGE_READ)
        out.toByteArray()
    } } finally { bitmap.recycle() }
    return FeedbackImage(bytes, mime, thumbnail)
}
