package com.youdao.lobsterai

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.*
import org.junit.Test

class VoiceRecordingGeometryTest {
    @Test fun sidewaysMotionInLowerSendAreaNeverSelectsAnAction() {
        for (density in listOf(1f, 2f, 3f)) for (width in listOf(320f, 390f, 430f, 1024f)) {
            val overlay = Rect(15f * density, 500f * density, (15f + width) * density, 840f * density)
            for (x in 0..width.toInt() step 5) {
                assertEquals(VoiceReleaseAction.SEND,
                    voiceReleaseAction(Offset((x + 15f) * density, 710f * density), overlay, density))
            }
        }
    }

    @Test fun approachingPassingAndLeavingTargetsMatchesIos() {
        val overlay = Rect(20f, 500f, 410f, 840f)
        for (y in listOf(450f, 630f, 685f)) {
            assertEquals(VoiceReleaseAction.CANCEL, voiceReleaseAction(Offset(0f, y), overlay, 1f))
            assertEquals(VoiceReleaseAction.EDIT, voiceReleaseAction(Offset(430f, y), overlay, 1f))
        }
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(0f, 700f), overlay, 1f))
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(430f, 700f), overlay, 1f))
        for (dx in -11..11) {
            assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(overlay.center.x + dx, 630f), overlay, 1f))
        }
        assertEquals(VoiceReleaseAction.CANCEL, voiceReleaseAction(Offset(overlay.center.x - 13f, 630f), overlay, 1f))
        assertEquals(VoiceReleaseAction.EDIT, voiceReleaseAction(Offset(overlay.center.x + 13f, 630f), overlay, 1f))
    }

    @Test fun missingOverlayCannotAccidentallyCancelOrEdit() {
        assertEquals(VoiceReleaseAction.SEND, voiceReleaseAction(Offset(-100f, -100f), Rect.Zero, 3f))
        val regions = VoiceRecordingRegions()
        assertEquals(VoiceReleaseAction.SEND, regions.actionAt(Offset(-100f, -100f)))
    }

    @Test fun arcLabelsStayMirroredAndCenteredAfterRotationAndScaling() {
        for (width in listOf(168f, 203f, 223f)) for (scale in listOf(1f, 1.04f)) {
            val left = VoiceArcGeometry(width, 72f, 1f, false)
            val right = VoiceArcGeometry(width, 72f, 1f, true)
            // A symmetric pair of visible path bounds after opposite rotations.
            val leftBounds = Rect(-30f, -20f, width + 2f, 90f)
            val rightBounds = Rect(-2f, -20f, width + 30f, 90f)
            val l = left.labelPose(leftBounds, -8f, scale)
            val r = right.labelPose(rightBounds, 8f, scale)
            assertEquals(width, l.center.x + r.center.x, 0.001f)
            assertEquals(l.center.y, r.center.y, 0.001f)
            assertEquals(l.angle, -r.angle, 0.001f)
            assertEquals((20f + leftBounds.right) / 2f, left.transformed(l.center, -8f, scale).x, 0.001f)
            assertEquals((rightBounds.left + width - 20f) / 2f, right.transformed(r.center, 8f, scale).x, 0.001f)
        }
    }

    @Test fun newPromptsRemainLocalized() {
        assertEquals("Release to Cancel", L10n.source(voiceReleasePrompt(VoiceReleaseAction.CANCEL), AppLanguage.ENGLISH))
        assertEquals("Release to Edit", L10n.source(voiceReleasePrompt(VoiceReleaseAction.EDIT), AppLanguage.ENGLISH))
        assertEquals("Release to Send", L10n.source(voiceReleasePrompt(VoiceReleaseAction.SEND), AppLanguage.ENGLISH))
    }
}
