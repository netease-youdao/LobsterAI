#!/usr/bin/env python3
"""Check drawer inactivity fallback policy without iOS services."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
models = (repo / 'LobsterAI/Remote/RemoteSessionModels.swift').read_text()
policy = models[models.index('enum RemoteSessionLoadingPolicy {'):models.index('struct RemoteSessionStatusPresentation:')]
tests = '''
let now = Date(timeIntervalSince1970: 10000)
func loading(_ status: String?, age: TimeInterval = 0, finished: String? = nil) -> Bool {
    RemoteSessionLoadingPolicy.isLoading(status: status, finishedAt: finished,
        updatedAt: now.addingTimeInterval(-age), now: now)
}
for status in ["starting", "queued", "running", "cancelling", "reconciling"] {
    precondition(loading(status))
}
for status in ["failed", "cancelled", "interrupted", "timed_out", "succeeded",
               "waiting_approval", "waiting_local", "unknown"] {
    precondition(!loading(status))
}
precondition(loading("running", age: 599))
precondition(!loading("running", age: 600))
precondition(!loading("running", age: 900))
precondition(loading("running", age: 1)) // Fresh progress resumes the indicator.
precondition(!loading("running", finished: "finished"))
precondition(!loading(nil))
precondition(!loading("running", age: -3600))
precondition(!RemoteSessionLoadingPolicy.isLoading(status: "running", finishedAt: nil,
    updatedAt: nil, now: now))
print("PASS: active/terminal/waiting states, inactivity boundary, recovery, missing/future timestamps")
'''
with tempfile.TemporaryDirectory(prefix='drawer-activity-regression-') as temp:
    root = Path(temp)
    (root / 'main.swift').write_text('import Foundation\n' + policy + tests)
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(root / 'main.swift'), '-o', str(root / 'tests')], check=True)
    subprocess.run([str(root / 'tests')], check=True)
