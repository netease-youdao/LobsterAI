package com.youdao.lobsterai

internal object VoiceDraftMerge {
    // Re-check at result delivery even if the composition has not observed the new draft yet.
    fun canApply(baseDraft: String, currentDraft: String): Boolean = baseDraft == currentDraft

    fun merge(baseDraft: String, transcript: String): String {
        val base = baseDraft.trim()
        val spoken = transcript.trim()
        return when {
            base.isEmpty() -> spoken
            spoken.isEmpty() -> base
            else -> "$base $spoken"
        }
    }
}
