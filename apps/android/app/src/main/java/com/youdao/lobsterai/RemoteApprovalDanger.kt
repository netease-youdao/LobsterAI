package com.youdao.lobsterai

/** Display hints from a redacted command. Nothing here authorizes or runs an operation. */
internal enum class ApprovalRisk(val key: String, val destructive: Boolean = false) {
    RECURSIVE("recursiveDelete", true), FORCE_PUSH("gitForcePush", true), RESET("gitResetHard", true),
    DISK_WRITE("diskOverwrite", true), FORMAT("diskFormat", true), PRIVILEGE("privilegeEscalation"),
    DELETE("fileDelete"), PUSH("gitPush"), KILL("processKill"), PERMISSIONS("permissionChange"),
    SANDBOX("sandboxEscalation"), TRASH("moveToTrash"),
}

internal data class ApprovalFinding(val risk: ApprovalRisk, val snippet: String, val line: Int, val embedded: Boolean)

internal object RemoteApprovalDanger {
    // Keep quoted data in one token so examples, comments and paths cannot introduce a command.
    private val token = Regex("""'(?:[^']*)'|"(?:\\.|[^"\\])*"|\\.|[;&|]+|#[^\n]*|[^\s'"#;&|\\]+""")
    private val heredoc = Regex("""<<-?\s*['"]?([\w]+)['"]?""")
    private val substitution = Regex("""\$\(([^()]*)\)""")
    private val commandWrappers = setOf("sudo", "command", "env", "exec", "nohup")
    private val scriptCommands = setOf("node", "nodejs", "bun", "deno", "python", "python2", "python3", "pythonw")
    private val shellCommands = setOf("bash", "sh", "dash", "zsh", "ksh", "pwsh", "powershell")
    private val scriptToken = Regex("""'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|#[^\n]*|//[^\n]*""")

    fun analyze(command: String): ApprovalFinding? = analyze(command, 1, false, 0)

    private fun analyze(command: String, firstLine: Int, embedded: Boolean, depth: Int): ApprovalFinding? {
        if (depth > 12) return null
        val findings = mutableListOf<ApprovalFinding>()
        var segments = 0
        var terminator: String? = null
        var interpreter = ""
        command.lines().forEachIndexed { index, line ->
            val number = firstLine + index
            if (terminator != null) {
                if (line.trim() == terminator) terminator = null
                else if (interpreter in scriptCommands) scriptFinding(interpreter, line, number)?.let(findings::add)
                else if (interpreter in shellCommands) analyze(line, number, true, depth + 1)?.let(findings::add)
                return@forEachIndexed
            }
            val words = mutableListOf<String>()
            var start = 0
            fun segment(end: Int) {
                if (words.isEmpty()) return
                val raw = line.substring(start, end).trim()
                val shellWords = words.toList()
                words.clear()
                val nameIndex = shellWords.indexOfFirst { it.substringAfterLast('/') !in commandWrappers &&
                    !it.startsWith("-") && !it.matches(Regex("""[A-Za-z_]\w*=.*""")) }
                val name = shellWords.getOrNull(nameIndex)?.substringAfterLast('/')?.lowercase().orEmpty()
                val args = if (nameIndex >= 0) shellWords.drop(nameIndex + 1) else emptyList()
                segments++
                if ("sudo" in shellWords.take(if (nameIndex >= 0) nameIndex else shellWords.size))
                    findings += ApprovalFinding(ApprovalRisk.PRIVILEGE, raw, number, embedded)
                val marker = heredoc.find(raw)
                if (marker != null) {
                    terminator = marker.groupValues[1]
                    interpreter = name
                }
                if (name in scriptCommands || name in shellCommands) {
                    val flag = args.indexOfFirst { it in setOf("-c", "-e", "--eval", "-Command") }
                    if (flag >= 0) args.getOrNull(flag + 1)?.let { code ->
                        if (name in shellCommands) analyze(code, number, true, depth + 1)?.let(findings::add)
                        else scriptFinding(name, code, number)?.let(findings::add)
                    }
                }
                commandRisk(name, args)?.let { findings += ApprovalFinding(it, raw, number, embedded) }
            }
            for (match in token.findAll(line)) {
                val word = match.value
                if (word.startsWith('#')) { segment(match.range.first); break }
                if (word.first() in ";&|") { segment(match.range.first); start = match.range.last + 1; continue }
                if (words.isEmpty()) start = match.range.first
                if (!word.startsWith("'")) substitution.findAll(word).forEach {
                    analyze(it.groupValues[1], number, true, depth + 1)?.let(findings::add)
                }
                words += word.removeSurrounding("\"").removeSurrounding("'")
            }
            segment(line.length)
        }
        val strongest = findings.minByOrNull { it.risk.ordinal } ?: return null
        return strongest.copy(embedded = strongest.embedded || segments > 1)
    }

    private fun commandRisk(name: String, args: List<String>): ApprovalRisk? = when (name) {
        "rm", "remove-item", "rmdir", "rd" -> if (args.any { it.equals("--recursive", true) ||
            it.equals("-recurse", true) || it.equals("/s", true) || it.matches(Regex("""-[A-Za-z]*[rR][A-Za-z]*""")) })
            ApprovalRisk.RECURSIVE else ApprovalRisk.DELETE
        "unlink", "del", "erase" -> ApprovalRisk.DELETE
        "git" -> {
            var i = 0
            while (i < args.size && args[i].startsWith("-"))
                i += if (args[i] in setOf("-c", "-C", "--git-dir", "--work-tree", "--namespace")) 2 else 1
            when (args.getOrNull(i)) {
                "push" -> if (args.drop(i + 1).any { it == "-f" || it == "--force" ||
                    it.startsWith("--force-with-lease") || it == "--force-if-includes" }) ApprovalRisk.FORCE_PUSH else ApprovalRisk.PUSH
                "reset" -> ApprovalRisk.RESET.takeIf { "--hard" in args.drop(i + 1) }
                "clean" -> ApprovalRisk.DELETE
                else -> null
            }
        }
        "dd" -> ApprovalRisk.DISK_WRITE.takeIf { args.any { it.startsWith("/dev/") ||
            it.substringBefore('=') in setOf("if", "of", "bs", "ibs", "obs", "count", "seek", "skip", "conv", "status") && '=' in it } }
        "kill", "killall", "pkill", "taskkill", "stop-process" -> ApprovalRisk.KILL
        "chown", "chgrp" -> ApprovalRisk.PERMISSIONS
        "chmod" -> ApprovalRisk.PERMISSIONS.takeUnless { ownerOnlyPermissionChange(args) }
        "find" -> ApprovalRisk.DELETE.takeIf { "-delete" in args || args.zipWithNext().any { (flag, verb) ->
            flag in setOf("-exec", "-execdir") && verb.substringAfterLast('/') in setOf("rm", "unlink", "rmdir") } }
        "osascript" -> ApprovalRisk.DELETE.takeIf { args.any { Regex("""\bdelete\b""").containsMatchIn(it) } }
        else -> ApprovalRisk.FORMAT.takeIf { name == "mkfs" || name.startsWith("mkfs.") }
    }

    private fun ownerOnlyPermissionChange(args: List<String>): Boolean {
        val values = args.filterNot { it.startsWith('-') }
        if (values.size < 2 || values.first() !in setOf("600", "0600") || args.any {
            it == "--recursive" || it.startsWith("--reference") || it.startsWith('-') && 'R' in it
        }) return false
        val system = setOf("etc", "usr", "system", "bin", "sbin", "var", "library", "opt", "boot", "root", "dev", "proc", "sys")
        return values.drop(1).all { path ->
            !path.endsWith('/') && !path.endsWith('\\') && (!path.startsWith('/') ||
                path.drop(1).substringBefore('/').lowercase() !in system)
        }
    }

    private fun scriptFinding(interpreter: String, source: String, line: Int): ApprovalFinding? {
        val code = scriptToken.replace(source, " ")
        val risk = when {
            interpreter.startsWith("python") -> when {
                Regex("""\bshutil\.rmtree\s*\(""").containsMatchIn(code) -> ApprovalRisk.RECURSIVE
                Regex("""(?:\bos\.(?:remove|unlink|rmdir)|\.unlink|\.rmdir)\s*\(""").containsMatchIn(code) -> ApprovalRisk.DELETE
                Regex("""\b(?:os\.)?(?:chown|chmod)\s*\(""").containsMatchIn(code) -> ApprovalRisk.PERMISSIONS
                else -> null
            }
            else -> when {
                Regex("""\.(?:rm|rmdir)(?:Sync)?\s*\(""").containsMatchIn(code) &&
                    Regex("""\brecursive\s*:\s*true""").containsMatchIn(code) -> ApprovalRisk.RECURSIVE
                Regex("""\.(?:rm|rmdir|unlink)(?:Sync)?\s*\(""").containsMatchIn(code) -> ApprovalRisk.DELETE
                Regex("""\.(?:chmod|chown)(?:Sync)?\s*\(""").containsMatchIn(code) -> ApprovalRisk.PERMISSIONS
                else -> null
            }
        }
        return risk?.let { ApprovalFinding(it, source.trim(), line, true) }
    }
}
