package com.youdao.lobsterai

import android.os.SystemClock
import android.view.accessibility.AccessibilityNodeInfo
import androidx.activity.compose.setContent
import androidx.compose.runtime.MutableState
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test

class RemoteArtifactCardTest {
    @get:Rule val consent = ComposerAcceptedInstallationRule()

    @Test fun manifestMakesTheDisplayedCardShareableWithoutAnotherMessageUpdate() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val activity = foregroundUiTestActivity()
        val client = RemoteDevicesClient(inst.targetContext)
        val session = RemoteSessionSummary("session", "device", "Computer", "Artifacts", "", "", null)
        val device = RemoteDesktop("device", "Computer", null, null, "online", null, true, true, true,
            capabilities = setOf("file_sync_v1"))
        val capabilities = RemoteControlCapabilities(true, 16384, 4,
            setOf("file_sync_v1", "artifact_versions_v1"), artifactDownload = true)
        val block = RemoteContentBlock("artifact", null, "draft.pdf", artifactId = "local",
            availability = "desktop_only", reason = "upload_pending")
        val version = RemoteArtifactVersion("1", "asset", "1", "report.pdf", "application/pdf",
            "3", "1".repeat(64), "", messageId = "previous")
        val manifest = RemoteArtifact("canonical", session.id, "report.pdf", "2", "1", "ready",
            "ready", null, version, null, null, localArtifactId = "local")

        @Suppress("UNCHECKED_CAST")
        fun setState(name: String, value: Any?) {
            val field = MainActivity::class.java.getDeclaredField(name + "\$delegate").apply { isAccessible = true }
            (field.get(activity) as MutableState<Any?>).value = value
        }
        fun contains(node: AccessibilityNodeInfo?, label: String): Boolean =
            node != null && (node.text?.toString() == label || node.contentDescription?.toString() == label ||
                (0 until node.childCount).any { contains(node.getChild(it), label) })
        fun visible(label: String) = contains(inst.uiAutomation.rootInActiveWindow, label)
        fun awaitLabel(label: String) {
            val deadline = SystemClock.uptimeMillis() + 8_000
            while (!visible(label)) {
                check(SystemClock.uptimeMillis() < deadline) { "Missing card label: $label" }
                SystemClock.sleep(100)
            }
        }
        try {
            inst.runOnMainSync {
                RemoteDevicesClient::class.java.getDeclaredField("controlCapabilities").apply { isAccessible = true }
                    .set(client, capabilities)
                setState("remoteClient", client)
                setState("selectedSession", session)
                setState("remoteSnapshot", RemoteDesktopSnapshot(listOf(device), 1))
                setState("remoteArtifacts", listOf(manifest))
                MainActivity::class.java.getDeclaredField("remoteReadBaselineGeneration").apply { isAccessible = true }
                    .set(activity, client.readRouteGeneration)
                activity.setContent {
                    activity.RemoteArtifactBlockCards(session.id, listOf(block), "", setOf("reply"))
                }
            }
            awaitLabel("draft.pdf")
            val share = L10n.source("分享文件")
            assertFalse(visible(share))
            inst.runOnMainSync {
                setState("remoteArtifacts", listOf(manifest.copy(latest = version.copy(messageId = "reply"))))
            }
            awaitLabel("report.pdf")
            awaitLabel(share)
        } finally { inst.runOnMainSync { activity.finish() } }
    }
}
