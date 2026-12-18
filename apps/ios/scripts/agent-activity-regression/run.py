#!/usr/bin/env python3
"""Exercise production avatar phase precedence and run-bound animation transitions."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
source = (repo / 'LobsterAI/Remote/RemoteAgentActivityAvatar.swift').read_text()
source = source[:source.index('struct RemoteAgentActivityAvatar: View')].replace('import SwiftUI', 'import Foundation')
checks = r'''
func phase(_ status: String?, pending: Bool = false, interrupted: Bool = false,
           block: String? = nil, tools: [String] = [], streaming: Bool = false) -> RemoteAgentActivityPhase {
    .resolve(status: status, pendingProjection: pending, interrupted: interrupted,
             latestBlock: block, toolStatuses: tools, streaming: streaming)
}
precondition(phase(nil) == .idle)
precondition(phase("queued") == .queued)
precondition(phase("running", block: "thinking") == .thinking)
precondition(phase("running", block: "thinking", tools: ["running"]) == .executing)
precondition(phase("running", block: "thinking", tools: ["running"], streaming: true) == .thinking)
precondition(phase("running", block: "thinking", tools: ["waiting_approval"], streaming: true) == .waiting)
precondition(phase("running", block: "text", streaming: true) == .responding)
precondition(phase("running", tools: ["waiting_approval"]) == .waiting)
precondition(phase("waiting_local") == .waiting)
precondition(phase("running", interrupted: true) == .waiting)
precondition(phase("reconciling") == .waiting)
precondition(phase("cancelling", tools: ["running"]) == .stopping)
for status in ["failed", "interrupted", "timed_out"] {
    precondition(phase(status, tools: ["running"], streaming: true) == .failed)
}
precondition(phase("succeeded", tools: ["running"], streaming: true) == .succeeded)
precondition(phase("cancelled", streaming: true) == .cancelled)
precondition(phase("succeeded", pending: true) == .queued)
precondition(phase("succeeded", pending: true, interrupted: true) == .waiting)
var tracker = RemoteAgentActivityTransition()
func update(_ phase: RemoteAgentActivityPhase, _ run: String? = "a") -> (start: Bool, complete: Bool) {
    tracker.update(.init(runID: run, phase: phase))
}
precondition(!update(.succeeded).complete, "Opening history must not celebrate")
precondition(update(.queued, nil).start)
precondition(!update(.thinking, "b").start, "Pending-to-run binding must not restart")
precondition(!update(.executing, "b").start)
precondition(!update(.thinking, "b").start)
precondition(update(.succeeded, "b").complete)
precondition(!update(.succeeded, "b").complete, "Completion only once")
_ = update(.executing, "c")
precondition(!update(.succeeded, "d").complete, "Different run cannot celebrate")
_ = update(.executing, "e")
precondition(!update(.failed, "e").complete)
_ = update(.executing, "f")
precondition(!update(.cancelled, "f").complete)
_ = update(.executing, "g")
_ = update(.queued, nil)
precondition(!update(.succeeded, "g").complete, "New pending input retires previous completion")
tracker = RemoteAgentActivityTransition()
precondition(!update(.executing, "h").start, "Opening active history only loops")
_ = update(.waiting, "h")
precondition(!update(.executing, "h").start, "Reconnect does not restart")
precondition(update(.succeeded, "h").complete)
let semantic = RemoteAgentActivitySnapshot(runID: "h", phase: .executing, detailLabel: "正在搜索网页")
precondition(semantic.headerSubtitle(completedHighlight: false, idleFallback: "Mac") == "正在搜索网页")
let done = RemoteAgentActivitySnapshot(runID: "h", phase: .succeeded)
precondition(done.headerSubtitle(completedHighlight: false, idleFallback: "Mac") == "Mac")
precondition(done.headerSubtitle(completedHighlight: true, idleFallback: "Mac") == "已完成")
let failedSnap = RemoteAgentActivitySnapshot(runID: "h", phase: .failed)
precondition(failedSnap.headerSubtitle(completedHighlight: false, idleFallback: "Mac") == "执行失败")
print("PASS: phase precedence, stale terminals, pending input, same-run completion, history, cancellation, reconnect, semantic header subtitles")
'''
with tempfile.TemporaryDirectory(prefix='agent-activity-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text(source + '\nenum L10n { static func source(_ text: String) -> String { text } }\n' + checks)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'), str(root / 'main.swift'), '-o', str(root / 'test')], check=True)
    subprocess.run([str(root / 'test')], check=True)
