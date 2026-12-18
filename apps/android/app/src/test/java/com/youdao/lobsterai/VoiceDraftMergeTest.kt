package com.youdao.lobsterai

import org.junit.Assert.assertEquals
import org.junit.Test

class VoiceDraftMergeTest {
    @Test fun transcriptIsUsedWhenBaseDraftIsEmpty() {
        assertEquals("继续分析", VoiceDraftMerge.merge("  ", " 继续分析 "))
    }

    @Test fun baseDraftIsKeptWhenTranscriptIsEmpty() {
        assertEquals("先总结", VoiceDraftMerge.merge(" 先总结 ", "  "))
    }

    @Test fun transcriptIsAppendedToTheVoiceStartDraft() {
        assertEquals("先总结 再列出风险", VoiceDraftMerge.merge(" 先总结 ", " 再列出风险 "))
    }
    @Test fun lateRecognitionCannotReplaceANewerDraft() {
        org.junit.Assert.assertTrue(VoiceDraftMerge.canApply("", ""))
        org.junit.Assert.assertTrue(VoiceDraftMerge.canApply("原稿", "原稿"))
        for (current in listOf("新任务", " ", "\n")) {
            org.junit.Assert.assertFalse(VoiceDraftMerge.canApply("", current))
        }
        org.junit.Assert.assertFalse(VoiceDraftMerge.canApply("原稿", ""))
        org.junit.Assert.assertFalse(VoiceDraftMerge.canApply("原稿", "原稿 "))
    }

}
