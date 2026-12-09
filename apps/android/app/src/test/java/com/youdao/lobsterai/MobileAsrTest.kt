package com.youdao.lobsterai

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MobileAsrTest {
    @Test fun tokenNetworkFailuresDoNotPretendTheUserLoggedOut() {
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE,
            MobileAsrErrorMapper.tokenFailure(java.net.UnknownHostException("private host")))
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE,
            MobileAsrErrorMapper.tokenFailure(java.net.SocketTimeoutException()))
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE,
            MobileAsrErrorMapper.credentialFailure(IllegalStateException("wrapped", java.io.IOException())))
    }

    @Test fun actualAuthenticationFailuresStillRequireLogin() {
        assertEquals(MobileAsrFailure.AUTHENTICATION_REQUIRED,
            MobileAsrErrorMapper.tokenFailure(ProfileHttpException(401, "expired")))
        assertEquals(MobileAsrFailure.ACCOUNT_UNAVAILABLE,
            MobileAsrErrorMapper.tokenFailure(ProfileHttpException(403, "blocked")))
        assertEquals(MobileAsrFailure.AUTHENTICATION_REQUIRED,
            MobileAsrErrorMapper.credentialFailure(IllegalStateException("missing cookies")))
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE,
            MobileAsrErrorMapper.tokenFailure(ProfileHttpException(503, "service")))
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE,
            MobileAsrErrorMapper.tokenFailure(BusinessAuthException(500, 500, "service")))
        assertEquals(MobileAsrFailure.AUTHENTICATION_REQUIRED,
            MobileAsrErrorMapper.tokenFailure(BusinessAuthException(200, 40101, "expired")))
        assertEquals(MobileAsrFailure.AUTHENTICATION_REQUIRED,
            MobileAsrErrorMapper.tokenFailure(com.youdao.lobsterai.auth.AuthSessionExpired()))
    }

    @Test fun interruptedRecognitionKeepsItsCancellationReason() {
        assertEquals(MobileAsrFailure.INTERRUPTED,
            MobileAsrErrorMapper.tokenFailure(MobileAsrException(MobileAsrFailure.INTERRUPTED)))
    }

    @Test fun networkVoiceHintMatchesIosEnglishCopy() {
        assertEquals("Voice Input Unavailable", L10n.source("语音输入不可用", AppLanguage.ENGLISH))
        assertEquals("Speech recognition is unavailable. Check your connection and try again.",
            L10n.source(MobileAsrFailure.SERVICE_UNAVAILABLE.userMessage, AppLanguage.ENGLISH))
    }

    @Test fun wavEncoderWritesCanonicalPcm16MonoHeader() {
        val pcm = byteArrayOf(0x34, 0x12, 0x78, 0x56)
        val wav = Pcm16WavEncoder.encode(pcm)!!

        assertEquals(48, wav.size)
        assertEquals("RIFF", wav.copyOfRange(0, 4).toString(Charsets.US_ASCII))
        assertEquals(40, littleEndian(wav, 4, 4))
        assertEquals("WAVEfmt ", wav.copyOfRange(8, 16).toString(Charsets.US_ASCII))
        assertEquals(1, littleEndian(wav, 20, 2))
        assertEquals(1, littleEndian(wav, 22, 2))
        assertEquals(16_000, littleEndian(wav, 24, 4))
        assertEquals(32_000, littleEndian(wav, 28, 4))
        assertEquals(2, littleEndian(wav, 32, 2))
        assertEquals(16, littleEndian(wav, 34, 2))
        assertEquals("data", wav.copyOfRange(36, 40).toString(Charsets.US_ASCII))
        assertEquals(pcm.size, littleEndian(wav, 40, 4))
        assertArrayEquals(pcm, wav.copyOfRange(44, wav.size))
    }

    @Test fun wavEncoderRejectsEmptyOddAndOversizedPcm() {
        assertNull(Pcm16WavEncoder.encode(ByteArray(0)))
        assertNull(Pcm16WavEncoder.encode(ByteArray(3)))
        assertNull(Pcm16WavEncoder.encode(ByteArray(Pcm16WavEncoder.MAXIMUM_FRAMES * 2 + 2)))
    }

    @Test fun serverErrorsMapToStableVoiceFailures() {
        assertEquals(MobileAsrFailure.AUTHENTICATION_REQUIRED, MobileAsrErrorMapper.map(401, 0))
        assertEquals(MobileAsrFailure.ACCOUNT_UNAVAILABLE, MobileAsrErrorMapper.map(200, 40302))
        assertEquals(MobileAsrFailure.INVALID_AUDIO, MobileAsrErrorMapper.map(200, 41403))
        assertEquals(MobileAsrFailure.QUOTA_EXCEEDED, MobileAsrErrorMapper.map(200, 41404))
        assertEquals(MobileAsrFailure.NO_SPEECH_DETECTED, MobileAsrErrorMapper.map(200, 41407))
        assertEquals(MobileAsrFailure.SERVICE_UNAVAILABLE, MobileAsrErrorMapper.map(502, 50201))
    }

    @Test fun voiceDragMatchesIosCancelEditAndSendZones() {
        val overlay = Rect(0f, 500f, 390f, 840f)
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(0f, 740f), overlay, 1f))
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(390f, 740f), overlay, 1f))
        assertEquals(VoiceReleaseAction.CANCEL, voiceReleaseAction(Offset(182f, 630f), overlay, 1f))
        assertEquals(VoiceReleaseAction.EDIT, voiceReleaseAction(Offset(208f, 630f), overlay, 1f))
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(195f, 630f), overlay, 1f))
    }

    private fun littleEndian(bytes: ByteArray, offset: Int, count: Int): Int =
        (0 until count).fold(0) { value, index ->
            value or ((bytes[offset + index].toInt() and 0xff) shl (index * 8))
        }
}
