package com.youdao.lobsterai

import org.junit.Assert.*
import org.junit.Test

class RemoteApprovalPresentationTest {
    private val approval = RemoteApproval("a", "run", "1", "Confirm", "", "digest", true, false,
        null, "pending", RemoteApprovalResolution("idle", null, null, null))

    @Test fun commandHintsRecognizeCommandPositionsAndKeepExactTriggerLines() {
        val commands = mapOf("rm -rf ./cache" to ApprovalRisk.RECURSIVE, "git -C repo push --force origin main" to ApprovalRisk.FORCE_PUSH,
            "git reset --hard HEAD" to ApprovalRisk.RESET, "dd if=source of=dest" to ApprovalRisk.DISK_WRITE,
            "mkfs.ext4 dev" to ApprovalRisk.FORMAT, "git push origin main" to ApprovalRisk.PUSH,
            "kill -9 1234" to ApprovalRisk.KILL, "chmod 777 run.sh" to ApprovalRisk.PERMISSIONS, "sudo whoami" to ApprovalRisk.PRIVILEGE)
        for ((text, risk) in commands) assertEquals(text, risk, RemoteApprovalDanger.analyze(text)?.risk)
        assertNull(RemoteApprovalDanger.analyze("echo \"rm -rf /\"\n# rm ./cache\nchmod 600 key"))
        assertNull(RemoteApprovalDanger.analyze("cat <<'DATA' > note\nrm -rf ./cache\nDATA"))
        val python = RemoteApprovalDanger.analyze("cd work\npython3 - <<'END'\nimport shutil\nshutil.rmtree('scratch')\nEND")
        assertEquals(ApprovalRisk.RECURSIVE, python?.risk)
        assertEquals(4, python?.line)
        assertEquals(ApprovalRisk.RECURSIVE, RemoteApprovalDanger.analyze("node -e \"require('fs').rmSync('cache', {recursive: true})\"")?.risk)
        val deletion = RemoteApprovalDanger.analyze("cd 'example' && rm -f \"temporary file\" && ls")
        assertEquals("rm -f \"temporary file\"", deletion?.snippet)
        assertTrue(deletion?.embedded == true)
    }

    @Test fun structuredSummariesPreserveTargetsAndReadOnlyPreviews() {
        fun details(summary: String) = RemoteApprovalPresentation.build(approval.copy(summary = summary))
        val cmd = details("Allow the full command below to run once with relaxed sandbox restrictions in this directory.\n/work\n\nls")
        assertEquals(ApprovalRisk.SANDBOX, cmd.risk)
        assertEquals(listOf("targetDir" to "/work"), cmd.metadata)
        assertEquals("ls", cmd.preview)
        val file = details("仅本次允许放宽沙箱限制，应用以下文件补丁。\n/a.md\n\n*** Begin Patch\n*** Delete File: /a.md\n*** End Patch")
        assertTrue(file.destructive)
        assertTrue(file.diff)
        val folder = details("工作区：Docs\n删除目标：old\n包含目录及其全部子项。仅允许本次执行。")
        assertTrue(folder.destructive)
        assertEquals("old", folder.metadata.last().second)
        assertFalse(folder.warning!!.contains("仅允许本次执行"))
        assertEquals("api.example", details("Codex requests access to api.example.\nAllowed once.").metadata.single().second)
        assertEquals("− old\n+ new", details("助手记忆将发生以下变更（− 删除，+ 新增）：\n− old\n+ new\n仅允许本次修改。").preview)
        assertEquals("raw text", details("raw text").subtitle)
    }

    @Test fun legacyCacheCanOmitNullsButNetworkAndBothDecodersRequirePhase() {
        val legacy = org.json.JSONObject().put("phase", "idle")
        assertTrue(runCatching { RemoteApprovalResolution.decode(legacy) }.isFailure)
        assertEquals("idle", RemoteApprovalResolution.decode(legacy, legacyCache = true).phase)
        assertTrue(runCatching { RemoteApprovalResolution.decode(org.json.JSONObject(), legacyCache = true) }.isFailure)
        for (key in listOf("source", "confirmedDecision", "confirmedAt")) legacy.put(key, org.json.JSONObject.NULL)
        assertEquals(RemoteApprovalResolution("idle", null, null, null), RemoteApprovalResolution.decode(legacy))
        legacy.put("confirmedDecision", "approve")
        assertTrue(runCatching { RemoteApprovalResolution.decode(legacy) }.isFailure)
    }

    @Test fun unknownResolutionIsReadableButCannotBeApproved() {
        val unknown = RemoteApprovalResolution("awaiting_attestation", "future_source", null, null)
        assertTrue(unknown.isStructurallyValid)
        val desktop = RemoteDesktop("desktop", "Mac", null, null, "online", null, true, true, true, true,
            capabilities = setOf("approval_dual_control_v1", "approval.respond"))
        assertFalse(RemoteApprovalPolicy.canRespond(approval.copy(resolution = unknown, expiresAt = "2099-01-01T00:00:00Z"),
            desktop.capabilities, desktop, true, true, "run", false))
    }
}
