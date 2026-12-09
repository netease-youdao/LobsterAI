#!/usr/bin/env python3
"""Verify production ZIP output with an independent decoder. Requires macOS/Xcode."""
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile

repo = Path(__file__).resolve().parents[2]
with tempfile.TemporaryDirectory(prefix='lobster-diagnostic-zip-') as temporary:
    root = Path(temporary)
    (root / 'main.swift').write_text(r'''
import Foundation
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try DiagnosticZIP.write(entries: [
    ("中文.log", Data("diagnostic 你好\n".utf8)),
    ("empty.log", Data()),
    ("binary.log", Data((0..<256).map(UInt8.init)))
], to: root.appendingPathComponent("fixture.zip"))
let store = DiagnosticLogStore(directory: root.appendingPathComponent("logs"))
store.record("before_export marker=1", category: .app)
store.record("before_export marker=2", category: .remote)
let finished = DispatchSemaphore(value: 0)
store.export(metadata: ["build": "regression"], temporaryRoot: root) { result in
    do {
        let archive = try result.get()
        try FileManager.default.copyItem(at: archive.url, to: root.appendingPathComponent("export.zip"))
        try archive.remove()
    } catch { fatalError("Export failed: \(error)") }
    finished.signal()
}
precondition(finished.wait(timeout: .now() + 10) == .success)
''')
    subprocess.run([
        'xcrun', 'swiftc', '-module-cache-path', str(root / 'module-cache'),
        str(repo / 'LobsterAI/App/DiagnosticLogStore.swift'), str(root / 'main.swift'),
        '-o', str(root / 'verify')
    ], check=True)
    subprocess.run([str(root / 'verify'), str(root)], check=True)
    with zipfile.ZipFile(root / 'fixture.zip') as archive:
        assert archive.testzip() is None
        assert archive.read('中文.log') == 'diagnostic 你好\n'.encode()
        assert archive.read('empty.log') == b''
        assert archive.read('binary.log') == bytes(range(256))
    with zipfile.ZipFile(root / 'export.zip') as archive:
        assert archive.testzip() is None
        assert set(archive.namelist()) == {'app-current.log', 'remote-list-current.log', 'manifest.json'}
        assert b'marker=1' in archive.read('app-current.log')
        assert b'marker=2' in archive.read('remote-list-current.log')
        manifest = json.loads(archive.read('manifest.json'))
        assert manifest['environment']['build'] == 'regression'
        assert manifest['writeFailuresThisRun'] == 0
        assert manifest['unavailableFiles'] == []
        assert len(manifest['files']) == 2
    print('PASS: ZIP central directory, CRC, UTF-8 filenames, empty/binary entries, real export and cleanup')
