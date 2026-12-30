package com.youdao.lobsterai

import org.json.JSONObject

/** Display evidence only. Never infer a Run or a command precondition from localStatus. */
internal enum class RemoteRunPresence {
    MISSING, EXPLICIT_NULL, PRESENT;

    companion object {
        fun parse(session: JSONObject): RemoteRunPresence {
            if (!session.has("run")) return MISSING
            if (session.isNull("run")) return EXPLICIT_NULL
            val run = session.opt("run") as? JSONObject ?: error("会话运行状态无效，请刷新重试。")
            val id = run.opt("runId") as? String
            val status = run.opt("status") as? String
            val version = run.opt("statusVersion") as? String
            check(!id.isNullOrBlank() && status != null && !version.isNullOrEmpty() &&
                version.all { it in '0'..'9' }) { "会话运行状态无效，请刷新重试。" }
            return PRESENT
        }
    }
}

internal data class RemoteSessionStatusPresentation(val title: String, val tone: Tone) {
    enum class Tone { NEUTRAL, ACTIVE, SUCCESS, WARNING }

    companion object {
        fun forSession(session: RemoteSessionSummary): RemoteSessionStatusPresentation? {
            if (session.runId != null || session.runStatus != null || session.runPresence == RemoteRunPresence.PRESENT) {
                return when (session.runStatus) {
                    "starting" -> status("正在启动")
                    "running" -> status("执行中", Tone.ACTIVE)
                    "waiting_approval", "waiting_local" -> status("待确认")
                    "cancelling" -> status("正在停止")
                    "reconciling" -> status("等待电脑确认")
                    "succeeded" -> status("已完成", Tone.SUCCESS)
                    "failed", "timed_out" -> status("执行失败", Tone.WARNING)
                    "cancelled" -> status("已停止")
                    "interrupted" -> status("已中断")
                    else -> status("未知状态")
                }
            }
            if (session.runPresence != RemoteRunPresence.EXPLICIT_NULL) return null
            return when (session.localStatus) {
                "completed" -> status("已完成", Tone.SUCCESS)
                "error" -> status("执行失败", Tone.WARNING)
                "idle" -> status("空闲")
                "running" -> status("状态待确认")
                else -> status("未知状态")
            }
        }

        private fun status(title: String, tone: Tone = Tone.NEUTRAL) = RemoteSessionStatusPresentation(title, tone)
    }
}

/** Display repair stays silent. Other read waits share the delayed task-status notice. */
internal enum class RemoteDetailReadWait {
    INITIAL_IMPORT, INPUT_CONTEXT, DISPLAY_REPAIR, VERIFYING_STATE;

    fun message(networkAvailable: Boolean, noProgressSeconds: Long, desktopOffline: Boolean): String? {
        val fallback = RemoteActivityPresentation.projectionWaitingMessage(
            this != DISPLAY_REPAIR, networkAvailable, noProgressSeconds, desktopOffline) ?: return null
        return when (this) {
            INITIAL_IMPORT -> "电脑正在同步历史消息，草稿已保留。"
            INPUT_CONTEXT -> "正在核对输入设置，草稿已保留。"
            else -> fallback
        }
    }

    companion object {
        fun from(error: RemoteApiException): RemoteDetailReadWait? {
            if (error.code != 47014) return null
            if (error.reason != "SYNC_IN_PROGRESS") return VERIFYING_STATE
            return when (error.reasonDetail) {
                "INITIAL_IMPORT" -> INITIAL_IMPORT
                "INPUT_CONTEXT_UNAVAILABLE" -> INPUT_CONTEXT
                "DISPLAY_REPAIR_DEFERRED" -> DISPLAY_REPAIR
                else -> VERIFYING_STATE
            }
        }
    }
}
