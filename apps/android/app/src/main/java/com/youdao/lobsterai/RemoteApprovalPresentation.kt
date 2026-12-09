package com.youdao.lobsterai

import org.json.JSONObject

internal data class ApprovalDetails(
    val title: String,
    val subtitle: String,
    val metadata: List<Pair<String, String>> = emptyList(),
    val preview: String? = null,
    val previewLabel: String = "commandLabel",
    val diff: Boolean = false,
    val risk: ApprovalRisk? = null,
    val warning: String? = null,
    val finding: ApprovalFinding? = null,
    val note: String? = null,
    val destructiveOverride: Boolean = false,
) { val destructive: Boolean get() = destructiveOverride || risk?.destructive == true }

internal object RemoteApprovalPresentation {
    private enum class Kind(val suffix: String, val label: String) {
        COMMAND("shellCommand", "commandLabel"), WRITE("fileWrite", "fileContentLabel"),
        EDIT("fileEdit", "diffPreviewLabel"), PATCH("applyPatch", "patchPreviewLabel")
    }

    private val nativeHeaders = mapOf(
        "仅本次允许在以下目录运行所列完整命令。" to Kind.COMMAND,
        "仅本次允许放宽沙箱限制，在以下目录运行所列完整命令。" to Kind.COMMAND,
        "Allow the full command below to run once in this directory." to Kind.COMMAND,
        "Allow the full command below to run once with relaxed sandbox restrictions in this directory." to Kind.COMMAND,
        "仅本次允许创建或覆盖以下文件。" to Kind.WRITE, "仅本次允许放宽沙箱限制，创建或覆盖以下文件。" to Kind.WRITE,
        "Allow creating or overwriting the file below once." to Kind.WRITE,
        "Allow creating or overwriting the file below once with relaxed sandbox restrictions." to Kind.WRITE,
        "仅本次允许修改以下文件。" to Kind.EDIT, "仅本次允许放宽沙箱限制，修改以下文件。" to Kind.EDIT,
        "Allow editing the file below once." to Kind.EDIT, "Allow editing the file below once with relaxed sandbox restrictions." to Kind.EDIT,
        "仅本次允许应用以下文件补丁。" to Kind.PATCH, "仅本次允许放宽沙箱限制，应用以下文件补丁。" to Kind.PATCH,
        "Allow applying the file patch below once." to Kind.PATCH,
        "Allow applying the file patch below once with relaxed sandbox restrictions." to Kind.PATCH,
    )

    fun build(approval: RemoteApproval, messages: List<RemoteMessageItem> = emptyList(), tools: List<RemoteToolState> = emptyList()): ApprovalDetails {
        val title = approval.title.trim().ifEmpty { approvalText("headerTitle") }
        val summary = approval.summary.replace("\r\n", "\n").replace('\r', '\n').trim()
        val first = summary.substringBefore('\n')
        val rest = summary.substringAfter('\n', "")
        val kind = nativeHeaders[first.trim()]
        if (kind != null && rest.isNotEmpty()) {
            val target = rest.substringBefore("\n\n").trim()
            val body = rest.substringAfter("\n\n", "").trim('\n').takeIf { it.isNotBlank() }
            if (kind != Kind.COMMAND && target.isNotEmpty() || kind == Kind.COMMAND && body != null) {
                val escalated = first.contains("放宽沙箱限制") || first.contains("relaxed sandbox restrictions")
                val finding = if (kind == Kind.COMMAND && body != null) RemoteApprovalDanger.analyze(body) else null
                val deletesFile = kind == Kind.PATCH && body?.lineSequence()?.any { it.startsWith("*** Delete File:") } == true
                val risk = finding?.risk ?: when {
                    deletesFile -> ApprovalRisk.DELETE
                    escalated -> ApprovalRisk.SANDBOX
                    else -> null
                }
                val reason = risk?.let { approvalText("dangerReason." + it.key) }
                val subject = if (finding?.risk in setOf(ApprovalRisk.FORMAT, ApprovalRisk.DISK_WRITE)) "diskOp" else finding?.risk?.key
                val name = when {
                    finding?.embedded == true -> approvalText("title.scriptWithDanger", requireNotNull(reason))
                    subject != null -> approvalText("title.$subject")
                    escalated -> approvalText("title.sandboxEscalation")
                    else -> approvalText("title." + kind.suffix)
                }
                val subtitle = when {
                    finding?.embedded == true -> approvalText("summary.scriptWithDanger", requireNotNull(reason))
                    subject != null -> approvalText("summary.$subject")
                    kind == Kind.COMMAND && escalated -> approvalText("summary.sandboxEscalation")
                    else -> approvalText("summary." + kind.suffix)
                } + if (escalated && (finding != null || kind != Kind.COMMAND)) " " + approvalText("summary.alsoSandboxEscalation") else ""
                val warning = risk?.let {
                    if (it == ApprovalRisk.SANDBOX && kind != Kind.COMMAND) approvalText("risk.fileSandboxEscalation")
                    else approvalText("risk." + it.key)
                }
                return ApprovalDetails(name, subtitle, listOf((if (kind == Kind.COMMAND) "targetDir" else "targetFile") to target)
                    .filter { it.second.isNotBlank() }, body, kind.label, kind in setOf(Kind.EDIT, Kind.PATCH),
                    risk, warning, finding, pendingNote(kind, target, body, approval.runId, messages, tools), destructiveOverride = deletesFile)
            }
        }
        val lines = summary.lines()
        if (lines.size >= 3 && (first.startsWith("工作区：") && lines[1].startsWith("删除目标：") ||
                first.startsWith("Workspace: ") && lines[1].startsWith("Delete: "))) {
            val warning = stripOnce(lines.drop(2).joinToString("\n"))
            val risk = if (warning.contains("包含目录及其全部子项") || warning.contains("Includes folders and their contents")) ApprovalRisk.RECURSIVE else ApprovalRisk.DELETE
            return ApprovalDetails(title, approvalText("summary." + risk.key), listOf(
                "targetWorkspace" to first.removePrefix("工作区：").removePrefix("Workspace: ").trim(),
                "deleteTargets" to lines[1].removePrefix("删除目标：").removePrefix("Delete: ").trim()),
                risk = risk, warning = warning.ifEmpty { approvalText("risk." + risk.key) })
        }
        val deletion = listOf("永久删除桌面文件 " to "，不移入废纸篓", "Permanently delete the desktop file " to ". This bypasses Trash")
            .firstOrNull { (a, b) -> summary.startsWith(a) && b in summary }
        if (deletion != null) {
            val file = summary.removePrefix(deletion.first).substringBefore(deletion.second).trim()
            val warning = stripOnce(summary.substring(summary.indexOf(deletion.second)).trimStart('，', '.', ' '))
            return ApprovalDetails(title, approvalText("summary.desktopFileDelete"), listOf("targetFile" to file), risk = ApprovalRisk.DELETE, warning = warning)
        }
        val trash = listOf("仅本次允许 Bash 在工作区外操作，将 " to " 移入废纸篓。", "Allow Bash to operate outside the workspace once and move " to " to Trash.",
            "将 " to " 移入废纸篓。", "Move " to " to Trash once.").firstOrNull { (a,b) -> summary.startsWith(a) && b in summary }
        if (trash != null) {
            val escalated = trash.first.contains("Bash")
            return ApprovalDetails(title, approvalText(if (escalated) "summary.trashEscalation" else "summary.trashMove"),
                listOf("targetFile" to summary.removePrefix(trash.first).substringBefore(trash.second)),
                risk = if (escalated) ApprovalRisk.SANDBOX else ApprovalRisk.TRASH,
                warning = stripOnce(summary.substringAfter(trash.second)).ifEmpty { approvalText("risk.trashOverwrite") })
        }
        if (first.startsWith("Codex 请求本次访问 ") && first.endsWith("。") || first.startsWith("Codex requests access to ") && first.endsWith(".")) {
            val host = first.removePrefix("Codex 请求本次访问 ").removePrefix("Codex requests access to ").dropLast(1)
            return ApprovalDetails(title, stripOnce(rest).ifEmpty { first }, listOf("targetHost" to host))
        }
        if (first.endsWith("将发生以下变更（− 删除，+ 新增）：") || first.startsWith("Changes to ") && first.endsWith(" (− removed, + added):")) {
            val section = first.removeSuffix("将发生以下变更（− 删除，+ 新增）：").removePrefix("Changes to ").removeSuffix(" (− removed, + added):")
            val body = rest.removeSuffix("仅允许本次修改。").removeSuffix("Allow this change only.").trim('\n')
            if (body.isNotBlank()) return ApprovalDetails(title, approvalText("summary.agentSettings"), listOf("targetSection" to section), body, "diffPreviewLabel", true)
        }
        if (summary.startsWith("显示工作区「") && summary.endsWith("」的当前目录。") || summary.startsWith("Show the current directory for workspace “") && summary.endsWith("”.")) {
            val path = summary.removePrefix("显示工作区「").removeSuffix("」的当前目录。").removePrefix("Show the current directory for workspace “").removeSuffix("”.")
            return ApprovalDetails(title, summary, listOf("targetWorkspace" to path))
        }
        return ApprovalDetails(title, summary)
    }

    private fun stripOnce(text: String): String = text.trim().removeSuffix("仅允许本次执行。").removeSuffix("仅允许本次访问。")
        .removeSuffix("仅本次有效。").removeSuffix("Approval applies once.").trim()

    private fun pendingNote(kind: Kind, target: String, command: String?, run: String, messages: List<RemoteMessageItem>, tools: List<RemoteToolState>): String? {
        val done = tools.filter { it.status in setOf("succeeded","failed","cancelled") }.mapTo(mutableSetOf()) { it.id }
        messages.flatMap { it.blocks }.filter { it.type == "tool_output" }.mapNotNullTo(done) { it.toolCallId }
        for (message in messages.asReversed()) {
            if (message.isReference || message.runId != null && message.runId != run) continue
            for (block in message.blocks.asReversed()) {
                if (block.type != "tool_input" || block.toolCallId in done) continue
                val json = runCatching { JSONObject(block.text ?: "") }.getOrNull() ?: continue
                fun value(vararg keys: String) = keys.firstNotNullOfOrNull { (json.opt(it) as? String)?.trim()?.takeIf(String::isNotEmpty) }
                val matches = when (kind) {
                    Kind.COMMAND -> value("command","cmd","script")?.replace("\r\n","\n") == command?.trim()
                    Kind.PATCH -> target.substringBefore(',').substringAfterLast('/').let { it.isNotEmpty() && value("input")?.contains(it) == true }
                    else -> value("file_path","filePath","path","target_path") == target
                }
                if (matches) value("justification","description")?.let { return it }
            }
        }
        return null
    }
}
