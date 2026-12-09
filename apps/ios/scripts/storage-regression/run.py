#!/usr/bin/env python3
"""Exercise production cleanup against isolated fixtures, without an iOS runtime."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix='lobster-storage-') as temporary:
    root = Path(temporary)
    (root / 'main.swift').write_text(r'''
import Foundation
let root = URL(fileURLWithPath: CommandLine.arguments[1]).resolvingSymlinksInPath()
let fm = FileManager.default
let support = root.appendingPathComponent("support")
let temp = root.appendingPathComponent("tmp")
try fm.createDirectory(at: temp, withIntermediateDirectories: true)
let cleaner = StorageMaintenance(support: support, temporary: temp)
func put(_ url: URL, _ data: Data = Data("keep".utf8)) throws {
    try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url)
}
func cache(_ name: String, _ id: Character, complete: Bool = true) throws -> URL {
    var url = support.appendingPathComponent("LobsterAI/Remote/" + name)
    for _ in 0..<(name == "ArtifactCache" ? 4 : 5) { url.appendPathComponent(String(repeating: String(id), count: 64)) }
    try put(url.appendingPathComponent("metadata.json"), Data("{\"complete\":\(complete)}".utf8))
    try put(url.appendingPathComponent(complete ? "content.pdf" : "content.part"))
    return url
}
let artifact = try cache("ArtifactCache", "a")
let preview = try cache("ArtifactCache", "3")
try fm.moveItem(at: preview.appendingPathComponent("content.pdf"), to: preview.appendingPathComponent("content.zip"))
try put(preview.appendingPathComponent("metadata.json"), Data(#"{"complete":true,"mimeType":"application/zip","fileName":"preview.zip"}"#.utf8))
try put(preview.appendingPathComponent(StorageMaintenance.htmlPreviewDirectory + "/assets/style.css"))
let attachment = try cache("InputAttachmentCache", "b")
let active = try cache("ArtifactCache", "c")
cleaner.protect(active)
let partial = try cache("ArtifactCache", "d", complete: false)
let unknown = try cache("ArtifactCache", "e")
try put(unknown.appendingPathComponent("draft.json"))
let orphan = try cache("ArtifactCache", "2")
try fm.removeItem(at: orphan.appendingPathComponent("metadata.json"))
let linked = try cache("ArtifactCache", "f")
try fm.removeItem(at: linked.appendingPathComponent("content.pdf"))
let outside = root.appendingPathComponent("outside.pdf")
try put(outside)
try fm.createSymbolicLink(at: linked.appendingPathComponent("content.pdf"), withDestinationURL: outside)
let preserved = ["LobsterAI/Remote/remote-v1.sqlite", "LobsterAI/Remote/remote-v1.sqlite-wal",
 "LobsterAI/Remote/InputStaging/pending.pdf", "AppleIAP/recovery-v1.json", "Analytics/installation.json"]
for path in preserved { try put(support.appendingPathComponent(path)) }
let old = temp.appendingPathComponent("feedback-\(UUID())")
let current = temp.appendingPathComponent("photo-video-\(UUID())")
let inUse = temp.appendingPathComponent("artifact-export-\(UUID())")
let arbitrary = temp.appendingPathComponent(UUID().uuidString)
for dir in [old, current, inUse, arbitrary] {
    try put(dir.appendingPathComponent("content"))
    if dir != current { try fm.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -172800)], ofItemAtPath: dir.path) }
}
cleaner.protect(inUse)
let scan = cleaner.perform(.caches, remove: false)
precondition(scan.bytes > 0 && scan.failures == 0)
let removed = cleaner.perform(.caches, remove: true)
precondition(removed.bytes == scan.bytes && removed.failures == 0 && removed.skipped >= 4)
for dir in [artifact, preview, attachment, old] { precondition(!fm.fileExists(atPath: dir.path)) }
for dir in [active, partial, unknown, orphan, linked, current, inUse, arbitrary, outside] { precondition(fm.fileExists(atPath: dir.path)) }
for path in preserved { precondition(try Data(contentsOf: support.appendingPathComponent(path)) == Data("keep".utf8)) }
precondition(cleaner.perform(.caches, remove: true).bytes == 0)
// Protected admission after a scan must still win over a later clear.
let race = try cache("ArtifactCache", "1")
precondition(cleaner.perform(.files, remove: false).bytes > 0)
cleaner.protect(race)
precondition(cleaner.perform(.files, remove: true).bytes == 0)
// A symlinked cache root must never traverse into another directory.
let aliasSupport = root.appendingPathComponent("alias-support")
let aliasRoot = aliasSupport.appendingPathComponent("LobsterAI/Remote/ArtifactCache")
try fm.createDirectory(at: aliasRoot.deletingLastPathComponent(), withIntermediateDirectories: true)
try fm.createSymbolicLink(at: aliasRoot, withDestinationURL: support.appendingPathComponent("LobsterAI/Remote/ArtifactCache"))
precondition(StorageMaintenance(support: aliasSupport, temporary: temp).perform(.files, remove: true).bytes == 0)

func maintain(_ log: DiagnosticLogStore, remove: Bool) -> Result<Int64, Error> {
    let done = DispatchSemaphore(value: 0)
    var result: Result<Int64, Error>!
    log.maintain(remove: remove) { result = $0; done.signal() }
    precondition(done.wait(timeout: .now() + 5) == .success)
    return result
}
func export(_ log: DiagnosticLogStore) throws -> DiagnosticArchive {
    let done = DispatchSemaphore(value: 0)
    var result: Result<DiagnosticArchive, Error>!
    log.export(metadata: [:], temporaryRoot: temp) { result = $0; done.signal() }
    precondition(done.wait(timeout: .now() + 5) == .success)
    return try result.get()
}
let logDir = support.appendingPathComponent("Diagnostics")
let log = DiagnosticLogStore(directory: logDir, requiresAccountScope: true)
log.configureAccount("owner-a")
log.record("before_clear", category: .app)
let archive = try export(log)
switch maintain(log, remove: true) {
case .failure(DiagnosticExportError.busy): break
 default: fatalError("must not clear during feedback/export")
}
try archive.remove()
let marker = try Data(contentsOf: logDir.appendingPathComponent("scope.json"))
precondition(try maintain(log, remove: true).get() > 0)
precondition(try maintain(log, remove: false).get() == 0)
precondition(try Data(contentsOf: logDir.appendingPathComponent("scope.json")) == marker)
log.record("after_clear", category: .app)
precondition(try maintain(log, remove: false).get() > 0)
try export(log).remove()
// A failed export releases its lease too.
_ = maintain(log, remove: true)
do { _ = try export(log); fatalError("empty export should fail") } catch DiagnosticExportError.noLogs { }
precondition(try maintain(log, remove: true).get() == 0)
print("PASS: cache allowlist, drafts/recovery protection, active/partial files, symlinks, temp expiry, repeat cleanup, scan/clear admission, log export leases and post-clear writes")
'''.replace('precondition(try ', 'precondition(try! '))
    subprocess.run(['xcrun', 'swiftc', '-module-cache-path', str(root / 'modules'),
                    str(repo / 'LobsterAI/App/StorageMaintenance.swift'),
                    str(repo / 'LobsterAI/App/DiagnosticLogStore.swift'),
                    str(root / 'main.swift'), '-o', str(root / 'verify')], check=True)
    subprocess.run([str(root / 'verify'), str(root)], check=True)
