import Database from 'better-sqlite3';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { payloadHash } from './canonical';
import {
  DesktopDeliveryRollout,
  DesktopDeliveryTool,
  desktopOutputTargets,
  desktopRun,
  desktopRunOrigin,
  MOBILE_DELIVERY_EVIDENCE_ENV,
  receiptCurrent,
} from './desktopDeliveryEvidence';
import { LocalDispatchOrigin, RemoteStore } from './remoteStore';

describe('select only literal destinations for live desktop observation', () => {
  const cwd = path.resolve('project');
  const desktop = path.resolve('Desktop');
  const roots = [cwd, desktop];
  const sha = 'd'.repeat(64);
  const command = 'node "/tools/SKILLs/pptx/dist/presentation.cjs" deliver "draft.pptx" ';
  it('recognizes an exact digest inside a compound command and retains the user path', () => {
    const file = path.join(desktop, '季度 报告.pptx');
    expect(desktopOutputTargets('cd "' + cwd + '" && ' + command + '"' + file + '" --sha256 "' + sha + '" && echo done',
      cwd, roots)).toEqual([{ file, expected: sha }]);
  });
  it('recognizes a presentation deliver command followed by a stderr redirect and pipe', () => {
    const file = path.join(cwd, '哆啦A梦_来自22世纪的蓝胖子.pptx');
    expect(desktopOutputTargets(
      `cd "${cwd}" && ls "哆啦A梦_来自22世纪的蓝胖子.pptx" 2>/dev/null; ${command}"${file}" --sha256 "${sha}" 2>/dev/null | python3 -c "import json,sys; print(sys.stdin.read())"`,
      cwd, roots,
    )).toEqual([{ file, expected: sha }]);
  });
  it('tracks a fresh delivery without inferring a version from its printed text', () => {
    expect(desktopOutputTargets('& ' + command + '"final.pptx" --fresh --preview "tmp"', cwd, roots))
      .toEqual([{ file: path.join(cwd, 'final.pptx') }]);
  });
  it.each(['python3 render.py --output "out/a b.png"', 'node render.js --output="out/a b.png"',
    'python render.py -o "out/a b.png"', 'ffmpeg -i input.mp4 "out/a b.png"'])('tracks the output of %s', value => {
    expect(desktopOutputTargets(value, cwd, roots)).toEqual([{ file: path.join(cwd, 'out/a b.png') }]);
  });
  it('recognizes a deliver command on the right side of a pipe and ignores pipes inside quotes', () => {
    const file = path.join(cwd, 'piped.pptx');
    expect(desktopOutputTargets(
      `echo "alpha | beta" | ${command}"${file}" --sha256 "${sha}"`,
      cwd, roots,
    )).toEqual([{ file, expected: sha }]);
    expect(desktopOutputTargets(
      `echo 'node "/tools/SKILLs/pptx/dist/presentation.cjs" deliver "d.pptx" "${file}" --fresh'`,
      cwd, roots,
    )).toEqual([]);
  });
  it.each(['cat draft.pptx', 'echo "out/doc.docx"', 'python tool.py --output ../private.docx',
    'python tool.py -o .hidden/result.txt', 'node a.js --out "$DIR/summary.txt"', 'python tool.py --out file.exe',
    command + 'out.pptx --sha256 unknown', 'node presentation.cjs deliver d.pptx out.pptx --fresh',
    'python a.py --output "' + path.join(cwd + '-other', 'a.pdf') + '"'])('ignores ambiguous targets %s', value => {
    expect(desktopOutputTargets(value, cwd, roots)).toEqual([]);
  });
});

describe('mobile delivery evidence origin and rollout guards', () => {
  const owner = { userId: 'u1', scopeKey: 'personal' };
  const disposers: Array<() => void> = [];
  afterEach(() => {
    for (const dispose of disposers.splice(0).reverse()) dispose();
    vi.unstubAllEnvs();
  });

  function setup(origin: typeof LocalDispatchOrigin[keyof typeof LocalDispatchOrigin] | null, ownerOverride = owner) {
    const db = new Database(':memory:');
    disposers.push(() => db.close());
    db.exec(`
      CREATE TABLE cowork_sessions(id TEXT PRIMARY KEY,title TEXT,created_at INTEGER,updated_at INTEGER,status TEXT,model_override TEXT,thinking_level TEXT);
      CREATE TABLE cowork_messages(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,content TEXT,metadata TEXT,created_at INTEGER,sequence INTEGER);
    `);
    const store = new RemoteStore(db);
    store.setEnabledOwner(owner);
    store.transaction(() => {
      db.exec("INSERT INTO cowork_sessions VALUES('s','Task',1,1,'running',NULL,NULL)");
      store.assignNew('s', owner, 'local_create');
    });
    store.beginRun('s', 'run1', origin === LocalDispatchOrigin.Mobile ? 'cmd1' : null);
    if (origin !== null) {
      db.prepare('INSERT INTO local_execution_origin VALUES (?,?,?,?,?)')
        .run('s', 'run1', origin, payloadHash(ownerOverride), '{}');
    }
    const callMeta = { remoteRunId: 'run1', toolName: DesktopDeliveryTool.Bash };
    const resultMeta = { remoteRunId: 'run1', isFinal: true };
    db.prepare("INSERT INTO cowork_messages VALUES('c1','s',?,'',?,1,1)")
      .run(DesktopDeliveryTool.Call, JSON.stringify(callMeta));
    db.prepare("INSERT INTO cowork_messages VALUES('r1','s',?,'',?,1,2)")
      .run(DesktopDeliveryTool.Result, JSON.stringify(resultMeta));
    const receipt = {
      file: path.resolve('out.pptx'),
      identity: '1:2:3:4:5',
      sha256: 'a'.repeat(64),
      call: 'c1',
      result: 'r1',
      callHash: payloadHash(callMeta),
      resultHash: payloadHash(resultMeta),
    };
    return { store, receipt };
  }

  it('allows local and mobile origins and excludes im, cron, unknown, missing, and mismatched owner', () => {
    expect(desktopRunOrigin(setup(LocalDispatchOrigin.Local).store, owner, 's', 'run1')).toBe(LocalDispatchOrigin.Local);
    expect(desktopRunOrigin(setup(LocalDispatchOrigin.Mobile).store, owner, 's', 'run1')).toBe(LocalDispatchOrigin.Mobile);
    for (const origin of [LocalDispatchOrigin.Im, LocalDispatchOrigin.Cron, LocalDispatchOrigin.Unknown, null]) {
      expect(desktopRun(setup(origin).store, owner, 's', 'run1')).toBe(false);
    }
    expect(desktopRun(setup(LocalDispatchOrigin.Mobile, { userId: 'u2', scopeKey: 'personal' }).store, owner, 's', 'run1')).toBe(false);
  });

  it('applies LOBSTERAI_MOBILE_DELIVERY_EVIDENCE=off only to mobile runs', () => {
    vi.stubEnv(MOBILE_DELIVERY_EVIDENCE_ENV, DesktopDeliveryRollout.Off);
    expect(desktopRun(setup(LocalDispatchOrigin.Mobile).store, owner, 's', 'run1')).toBe(false);
    expect(desktopRun(setup(LocalDispatchOrigin.Local).store, owner, 's', 'run1')).toBe(true);
  });

  it('applies LOBSTERAI_MOBILE_DELIVERY_EVIDENCE=observe to block receiptCurrent for mobile only', () => {
    vi.stubEnv(MOBILE_DELIVERY_EVIDENCE_ENV, DesktopDeliveryRollout.Observe);
    const mobile = setup(LocalDispatchOrigin.Mobile);
    const local = setup(LocalDispatchOrigin.Local);
    expect(desktopRun(mobile.store, owner, 's', 'run1')).toBe(true);
    expect(receiptCurrent(mobile.store, 's', 'run1', mobile.receipt)).toBe(false);
    expect(receiptCurrent(local.store, 's', 'run1', local.receipt)).toBe(true);
  });
});
