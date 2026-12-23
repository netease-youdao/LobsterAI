import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { LibraryRelationKind } from '../../shared/library/constants';
import type { LibraryArtifactCandidate } from '../../shared/library/types';
import { type RemoteOwner, RemoteRunStatus } from '../../shared/remote/constants';
import type { RemoteFilePolicy } from '../../shared/remote/files';
import type { LibraryIndexedFile } from '../library/libraryLocalStore';
import { initializeLibraryTables } from '../library/libraryMigrations';
import { REMOTE_DELIVERY_BASELINE_BUDGET_MS } from './remoteDeliveredFiles';
import { RemoteDeliveredFileSync } from './remoteDeliveredFileSync';
import type { RemoteFileSnapshot } from './remoteFileSnapshots';
import { RemoteStore } from './remoteStore';

const owner: RemoteOwner = { userId: 'A', scopeKey: 'personal' };
const otherOwner: RemoteOwner = { userId: 'B', scopeKey: 'personal' };
const disposables: Array<() => void> = [];
const policy: RemoteFilePolicy = {
  policyVersion: '1',
  features: { inputUpload: true, desktopInputSync: true, artifactPublish: true, artifactDownload: true },
  types: [{ category: 'text', extensions: ['md', 'txt'], maxFileBytes: '5242880', inputAllowed: true, artifactAutoSync: true }],
  limits: { partBytes: '4194304', maxInputCount: 10, maxInputBytes: '104857600', maxImageBytes: '20971520',
    maxTaskArtifactCount: 20, maxTaskArtifactBytes: '209715200' },
};

afterEach(() => {
  for (const dispose of disposables.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});

function fixture(baselineBudgetMs = 10_000) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'delivered-files-test-'));
  disposables.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const workspace = path.join(directory, 'workspace');
  const desktop = path.join(directory, 'Desktop');
  const cacheRoot = path.join(directory, 'cache');
  fs.mkdirSync(workspace);
  fs.mkdirSync(desktop);
  const source = path.join(workspace, 'report.md');
  const db = new Database(':memory:');
  disposables.push(() => db.close());
  db.exec(`
    CREATE TABLE cowork_sessions (
      id TEXT PRIMARY KEY, title TEXT, cwd TEXT, agent_id TEXT,
      created_at INTEGER, updated_at INTEGER, status TEXT
    );
    CREATE TABLE cowork_messages (
      id TEXT PRIMARY KEY, session_id TEXT, type TEXT, content TEXT,
      metadata TEXT, created_at INTEGER, sequence INTEGER
    );
  `);
  initializeLibraryTables(db);
  const store = new RemoteStore(db, { restoreRuns: false });
  store.transaction(() => {
    db.prepare("INSERT INTO cowork_sessions VALUES ('s','Task',?,'main',?,?, 'running')")
      .run(workspace, Date.now(), Date.now());
    store.assignNew('s', owner, 'local_create');
  });
  store.beginRun('s', 'run1');
  let actor = owner;
  let epoch = 1;
  let permitted = true;
  let accessAllowed = true;
  const events: string[] = [];
  const access = vi.fn((_filePath: string) => ({
    assertAllowed: () => {
      if (!accessAllowed) throw new Error('Access revoked');
    },
  }));
  const recordArtifact = vi.fn(async (candidate: LibraryArtifactCandidate, _owner: RemoteOwner, assertCurrent: () => void, validateIndexed: (file: LibraryIndexedFile) => void) => {
    assertCurrent();
    const stat = fs.statSync(candidate.filePath);
    validateIndexed({ filePath: candidate.filePath, fileIdentity: `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`,
      sizeBytes: stat.size, fileMtimeMs: Math.trunc(stat.mtimeMs) } as LibraryIndexedFile);
    events.push('record');
    return true;
  });
  const sync = new RemoteDeliveredFileSync({ store, cacheRoot, access, recordArtifact, baselineBudgetMs });
  const accept = vi.fn((_sessionId: string, _messageId: string, _runId: string, _filePath: string, _snapshot: RemoteFileSnapshot) => {
    events.push('accept');
    return true;
  });
  const prepare = async (scannedAt?: number) => {
    const preparedEpoch = epoch;
    const now = scannedAt === undefined ? undefined : vi.spyOn(Date, 'now').mockReturnValue(scannedAt);
    try {
      await sync.prepare('s', [workspace, desktop], actor, () => epoch === preparedEpoch && permitted);
    } finally {
      now?.mockRestore();
    }
  };
  const collect = (rules = policy) => sync.collect(actor, rules, sessionId => sessionId === 's' && permitted, accept);
  let sequence = 0;
  const message = (id: string, type: string, content: string, metadata: Record<string, unknown>) => {
    store.transaction(() => {
      db.prepare('INSERT INTO cowork_messages VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, 's', type, content, JSON.stringify({ remoteRunId: 'run1', ...metadata }), Date.now(), ++sequence);
    });
  };
  const finish = (options: {
    linkedPath?: string;
    exitCode?: number | null;
    resultFinal?: boolean;
    resultError?: boolean;
    resultRunId?: string;
    toolName?: string;
    toolResult?: string;
    withoutTools?: boolean;
    assistantText?: string;
    status?: 'succeeded' | 'failed';
  } = {}) => {
    const exitCode = options.exitCode === undefined ? 0 : options.exitCode;
    if (!options.withoutTools) {
      message('tool-use', 'tool_use', 'Using tool: exec', {
        toolName: options.toolName ?? 'exec', toolUseId: 'exec-1', toolInput: { command: 'python generate_report.py' },
      });
      message('tool-result', 'tool_result', options.toolResult ?? 'Finished', {
        toolUseId: 'exec-1', isFinal: options.resultFinal ?? true, isStreaming: false, isError: options.resultError ?? false,
        remoteRunId: options.resultRunId ?? 'run1',
        toolResultDetails: exitCode === null ? {} : { exitCode },
      });
    }
    message('final', 'assistant', options.assistantText ?? `Created [report](${options.linkedPath ?? source})`, { isFinal: true, isStreaming: false });
    // Filesystem timestamps retain sub-millisecond precision; run ISO timestamps do not.
    const finishedAt = Date.now() + 2;
    const now = vi.spyOn(Date, 'now').mockReturnValue(finishedAt);
    try { store.updateRun('s', options.status ?? 'succeeded'); } finally { now.mockRestore(); }
    return finishedAt;
  };
  return { db, store, sync, source, workspace, desktop, directory, cacheRoot, access, recordArtifact, accept, events, prepare, collect, finish, message,
    write: (value = 'New delivered content', filePath = source) => fs.writeFileSync(filePath, value),
    setPermitted: (value: boolean) => { permitted = value; },
    revokeAccess: () => { accessAllowed = false; },
    switchAccount: (value: RemoteOwner) => { actor = value; epoch++; },
  };
}

describe('delivered files require live preparation and current successful-run evidence', () => {
  test.each([256, 257, 10000])('retains named new outputs in a root of %i entries without admitting pre-existing files or aliases', async count => {
    const f = fixture();
    for (const root of [f.workspace, f.desktop]) {
      for (let i = 0; i < count - (root === f.workspace ? 2 : 0); i++) fs.writeFileSync(path.join(root, `other-${i}`), '');
    }
    f.write('old');
    const old = path.join(f.workspace, 'previous.md');
    f.write('old', old);
    await f.prepare(Math.ceil(fs.statSync(old).birthtimeMs) + 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    const folder = path.join(f.workspace, '财报');
    fs.mkdirSync(path.join(folder, 'charts'), { recursive: true });
    const files = [1, 2, 3, 4].map(i => path.join(folder, 'charts', `${i}.png`)).concat(path.join(folder, 'report.md'));
    for (const name of files.slice(0, 4)) f.write('new bytes', name);
    const content = [1, 2, 3, 4, 5].map(i => `![chart](charts/${i}.png)`).join('\n');
    f.write('unmentioned', path.join(folder, 'charts', '5.png'));
    f.write(content, files[4]);
    f.message('write-use', 'tool_use', '', { toolName: 'write', toolUseId: 'w', toolInput: { file_path: files[4], content } });
    f.message('write-result', 'tool_result', '', { toolUseId: 'w', isFinal: true });
    const moved = path.join(folder, 'previous.md');
    fs.renameSync(old, moved);
    const hidden = path.join(folder, '.hidden.md'), alias = path.join(folder, 'alias.md');
    f.write('private', hidden);
    fs.linkSync(f.source, alias);
    const other = path.join(folder, 'other.md');
    const named = [...files, f.source, hidden, alias, moved];
    if (count > 256) { f.write('from another task', other); named.push(other); }
    f.finish({ assistantText: named.map(name => `[file](${name})`).join(' ') });
    await f.collect({ ...policy, types: [...policy.types, { ...policy.types[0], category: 'image', extensions: ['png'] }] });
    expect(f.accept.mock.calls.map(call => call[3]).sort()).toEqual([...files].sort());
  });

  test.each(['changed report', 'old folder', 'failed script', 'unrelated image'] as const)(
    'requires both a verified report and fresh linked output for partial scans (%s)', async scenario => {
      const f = fixture(), folder = path.join(f.workspace, 'report');
      for (let i = 0; i < 257; i++) fs.writeFileSync(path.join(f.workspace, String(i)), '');
      if (scenario === 'old folder') fs.mkdirSync(folder);
      await f.prepare();
      await new Promise(resolve => setTimeout(resolve, 20));
      fs.mkdirSync(folder, { recursive: true });
      const note = path.join(folder, 'summary.md'), chart = path.join(folder, 'plot.png');
      const content = scenario === 'unrelated image' ? '# Report' : '![chart](plot.png)';
      f.message('write', 'tool_use', '', { toolName: 'write', toolUseId: 'w', toolInput: { file_path: note, content } });
      f.message('written', 'tool_result', '', { toolUseId: 'w', isFinal: true });
      f.write(scenario === 'changed report' ? 'changed' : content, note);
      f.write('plot', chart);
      f.finish({ exitCode: scenario === 'failed script' ? 1 : 0, assistantText: `[report](${note}) ![chart](${chart})` });
      await f.collect({ ...policy, types: [...policy.types, { ...policy.types[0], category: 'image', extensions: ['png'] }] });
      expect(f.accept.mock.calls.map(call => call[3])).toEqual(scenario === 'changed report' ? [] : [note]);
    });

  describe.each([1, 2])('with %i unsuccessful turns', turns => {
    test.each(['deliver', 'changed', 'no producer', 'later turn', 'reset', 'unrelated file', 'owner changed', 'damaged history'] as const)(
      'handles a presentation linked after an unsuccessful turn (%s)', async scenario => {
        const f = fixture();
        const deck = path.join(f.workspace, '自我介绍.pptx');
        const original = path.join(f.workspace, 'existing.pptx');
        f.write('pre-existing', original);
        // Capture the baseline ahead of Linux CLOCK_REALTIME_COARSE file birthtimes so a
        // presentation written immediately afterward never falls behind scannedAt.
        await f.prepare(Date.now() - 50);
        f.write('generated slides', deck);
        f.write('draft slides', path.join(f.workspace, 'draft.pptx'));
        f.finish({ status: 'failed', withoutTools: scenario === 'no producer', assistantText: '',
          toolResult: scenario === 'unrelated file' ? 'saved other-自我介绍.pptx' : 'saved 自我介绍.pptx' });
        await f.collect();
        expect(f.accept).not.toHaveBeenCalled();
        if (scenario === 'damaged history') f.db.prepare("UPDATE remote_state SET value='{' WHERE key='runHistory:s:run1'").run();
        if (scenario === 'owner changed') { f.switchAccount(otherOwner); f.switchAccount(owner); }
        if (scenario === 'reset') f.sync.clear();
        f.store.beginRun('s', 'next');
        await f.prepare();
        if (turns === 2 || scenario === 'later turn') {
          f.store.updateRun('s', scenario === 'later turn' ? 'succeeded' : 'cancelled');
          await f.collect();
          f.store.beginRun('s', 'third');
          await f.prepare();
        }
        if (scenario === 'changed') {
          await new Promise(resolve => setTimeout(resolve, 25));
          f.write('replaced slides', deck);
        }
        const runId = f.store.run('s')!.runId;
        f.message('reply', 'assistant', `[slides](${deck}) [existing](${original})`, { remoteRunId: runId });
        f.store.updateRun('s', 'succeeded');
        await f.collect({ ...policy, types: [{ ...policy.types[0], category: 'document', extensions: ['pptx'] }] });
        expect(f.accept.mock.calls.map(call => call.slice(1, 4))).toEqual(scenario === 'deliver' ? [['reply', runId, deck]] : []);
      });
  });

  test.each([8, 9])('limits presentation recovery after %i interrupted runs to the retained window', async turns => {
    const f = fixture();
    const deck = path.join(f.workspace, 'slides.pptx');
    await f.prepare(Date.now() - 50);
    f.write('slides', deck);
    f.write();
    f.finish({ status: 'failed', assistantText: '', toolResult: 'saved slides.pptx and report.md' });
    for (let turn = 1; turn < turns; turn++) {
      f.store.beginRun('s', `interruption-${turn}`);
      await f.prepare();
      f.store.updateRun('s', 'cancelled');
    }
    f.store.beginRun('s', 'delivery');
    await f.prepare();
    f.message('reply', 'assistant', '[deck](slides.pptx) [notes](report.md)', { remoteRunId: 'delivery' });
    f.store.updateRun('s', 'succeeded');
    await f.collect({ ...policy, types: [...policy.types, { ...policy.types[0], category: 'document', extensions: ['pptx'] }] });
    expect(f.accept.mock.calls.map(call => call[3])).toEqual(turns === 8 ? [deck] : []);
  });

  test.each([RemoteRunStatus.Failed, RemoteRunStatus.Interrupted, RemoteRunStatus.Cancelled])(
    'does not recover a write whose only failure signal is status=%s', async status => {
      const f = fixture();
      await f.prepare();
      f.write('draft');
      f.message('call', 'tool_use', '', { toolName: 'write', toolUseId: 'w', toolInput: { file_path: f.source, content: 'draft' } });
      f.message('result', 'tool_result', '', { toolUseId: 'w', isFinal: true, status });
      f.store.updateRun('s', RemoteRunStatus.Cancelled);
      await f.collect();
      f.store.beginRun('s', 'next');
      await f.prepare();
      f.message('reply', 'assistant', '[report](report.md)', { remoteRunId: 'next' });
      f.store.updateRun('s', RemoteRunStatus.Succeeded);
      await f.collect();
      expect(f.accept).not.toHaveBeenCalled();
    });

  test('a damaged previous run cannot interrupt ordinary current-run deliveries', async () => {
    const f = fixture();
    await f.prepare();
    f.finish({ status: 'failed', assistantText: '' });
    await f.collect();
    f.store.beginRun('s', 'next');
    await f.prepare();
    f.db.prepare("UPDATE remote_state SET value='{' WHERE key='runHistory:s:run1'").run();
    const deck = path.join(f.workspace, 'current.pptx');
    f.write('current slides', deck);
    f.write();
    f.message('call2', 'tool_use', '', { remoteRunId: 'next', toolName: 'exec', toolUseId: 'build' });
    f.message('result2', 'tool_result', '', { remoteRunId: 'next', toolUseId: 'build', isFinal: true, toolResultDetails: { exitCode: 0 } });
    f.message('reply2', 'assistant', `[deck](${deck}) [notes](${f.source})`, { remoteRunId: 'next' });
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 2);
    try { f.store.updateRun('s', 'succeeded'); } finally { now.mockRestore(); }
    await f.collect({ ...policy, types: [...policy.types, { ...policy.types[0], category: 'document', extensions: ['pptx'] }] });
    expect(f.accept.mock.calls.map(call => call[3])).toEqual([deck, f.source]);
  });

  test('collects only the linked image saved by the successful generation tool in this run', async () => {
    const f = fixture();
    await f.prepare();
    const image = path.join(f.workspace, 'kitten.png');
    f.write('image bytes', image);
    f.write();
    f.message('image-call', 'tool_use', '', { toolName: 'lobsterai_image_generate', toolUseId: 'img' });
    f.message('image-result', 'tool_result', '', { toolUseId: 'img', isFinal: true,
      toolResultDetails: { status: 'succeeded', deliveryStatus: 'saved', assets: [{ type: 'image', filePath: image }] } });
    f.finish({ withoutTools: true, assistantText: `[kitten](file://${image}) [other](file://${f.source})` });
    await f.collect({ ...policy, types: [...policy.types, { ...policy.types[0], category: 'image', extensions: ['png'] }] });
    expect(f.accept.mock.calls.map(call => call[3])).toEqual([image]);
  });

  test.each([
    { status: 'pending', deliveryStatus: 'saved' },
    { status: 'succeeded', deliveryStatus: 'failed' },
    { status: 'succeeded', deliveryStatus: 'saved', remoteRunId: 'older-run' },
  ])('requires completed local image delivery in the current run: %j', async evidence => {
    const f = fixture();
    await f.prepare();
    const image = path.join(f.workspace, 'kitten.png');
    f.write('image bytes', image);
    f.message('call', 'tool_use', '', { toolName: 'lobsterai_image_generate', toolUseId: 'img' });
    f.message('result', 'tool_result', '', { toolUseId: 'img', isFinal: true, remoteRunId: evidence.remoteRunId ?? 'run1',
      toolResultDetails: { ...evidence, assets: [{ type: 'image', filePath: image }] } });
    f.finish({ withoutTools: true, linkedPath: image });
    await f.collect({ ...policy, types: [{ ...policy.types[0], category: 'image', extensions: ['png'] }] });
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('optional preparation never waits for a stuck directory scan or publishes unverified output', async () => {
    const f = fixture(REMOTE_DELIVERY_BASELINE_BUDGET_MS);
    vi.spyOn(fs.promises,'lstat').mockImplementation(() => new Promise<fs.Stats>(() => {}));
    f.sync.startPreparation('s',[f.workspace,f.desktop],owner,() => true);
    // The engine can immediately finish its run even though optional directory IO never returns.
    f.write(); f.finish(); await f.collect();
    expect(f.store.run('s')?.status).toBe('succeeded'); expect(f.recordArtifact).not.toHaveBeenCalled();
    await new Promise(resolve => setTimeout(resolve,100));
    await f.collect(); expect(f.accept).not.toHaveBeenCalled();
  });

  test.each(['index.html', 'report.md', 'wrong target', 'cancelled', 'unchanged', 'changed result'])(
    'rechecks an edit of an existing nested delivery (%s)', async scenario => {
      const f = fixture(), folder = path.join(f.workspace, 'output');
      const name = scenario === 'index.html' ? scenario : 'report.md';
      const file = path.join(folder, name);
      fs.mkdirSync(folder);
      f.write('draft', file);
      const baseline = Math.ceil(fs.statSync(file).mtimeMs) + 1;
      await f.prepare(baseline);
      const target = scenario === 'wrong target' ? 'other.md' : name;
      f.message('call', 'tool_use', '', { toolName: 'edit', toolUseId: 'e',
        toolInput: { file_path: path.join('output', target), old_string: 'draft', new_string: 'final' } });
      if (scenario !== 'unchanged') {
        await new Promise(resolve => setTimeout(resolve, 20));
        f.write('final', file);
      }
      f.message('result', 'tool_result', '', { toolUseId: 'e', isFinal: true, isCancelled: scenario === 'cancelled' });
      f.finish({ withoutTools: true, linkedPath: file });
      if (scenario === 'changed result') f.recordArtifact.mockImplementationOnce(async () => {
        f.store.transaction(() => { f.db.prepare("UPDATE cowork_messages SET metadata='{}' WHERE id='result'").run(); });
        return true;
      });
      await f.collect({ ...policy, features: { ...policy.features, htmlPreviewBundle: true },
        types: [...policy.types, { ...policy.types[0], extensions: ['html'] }] });
      expect(f.accept).toHaveBeenCalledTimes(scenario === name ? 1 : 0);
    });

  test.each([true, false])('continued website requires the exact bytes written by this run (matches=%s)', async matches => {
    const f = fixture(), folder = path.join(f.workspace, 'site'), entry = path.join(folder, 'index.html');
    fs.mkdirSync(folder);
    f.write('old site', entry);
    await f.prepare();
    const html = '<link rel="stylesheet" href="theme.css">';
    f.message('write-use', 'tool_use', '', { toolName: 'write', toolUseId: 'w', toolInput: { file_path: entry, content: html } });
    f.message('write-result', 'tool_result', '', { toolUseId: 'w', isFinal: true });
    f.write(matches ? html : 'different bytes', entry);
    f.write('body{color:green}', path.join(folder, 'theme.css'));
    f.finish({ withoutTools: true, linkedPath: entry });
    await f.collect({ ...policy, features: { ...policy.features, htmlPreviewBundle: true },
      types: [...policy.types, { ...policy.types[0], extensions: ['html'] }] });
    if (matches) expect(f.accept).toHaveBeenCalledWith('s', 'final', 'run1', entry,
      expect.objectContaining({ sizeBytes: String(Buffer.byteLength(html)), sha256: expect.any(String) }), expect.any(Function));
    else expect(f.accept).not.toHaveBeenCalled();
  });

  test('skips a plain output folder without retrying its missing website index', async () => {
    const f = fixture(), folder = path.join(f.workspace, 'reports');
    await f.prepare();
    fs.mkdirSync(folder);
    f.write('Report content');
    f.finish({ assistantText: `[folder](${folder}) [report](${f.source})` });
    await f.collect({ ...policy, features: { ...policy.features, htmlPreviewBundle: true } });
    expect(f.access).not.toHaveBeenCalledWith(path.join(folder, 'index.html'));
    expect(f.accept).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])('accepts a new or overwritten explicit deliverable (overwrite=%s)', async overwrite => {
    const f = fixture();
    if (overwrite) f.write('Old content');
    await f.prepare();
    f.write('New delivered content');
    f.finish();

    await f.collect();

    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({
      sessionId: 's', messageId: 'final', filePath: f.source, relationKind: LibraryRelationKind.Modified,
    });
    expect(f.accept).toHaveBeenCalledOnce();
    const [sessionId, messageId, runId, filePath, snapshot] = f.accept.mock.calls[0];
    expect([sessionId, messageId, runId, filePath]).toEqual(['s', 'final', 'run1', f.source]);
    expect(snapshot.path).not.toBe(f.source);
    expect(snapshot.identity).toBeTruthy();
    expect(snapshot.cacheIdentity).toBeTruthy();
    expect(fs.readFileSync(snapshot.path, 'utf8')).toBe('New delivered content');
    expect(f.events).toEqual(['record', 'accept']);
  });

  test.each(['png', 'jpg', 'jpeg', 'webp', 'gif'])('registers a changed local .%s image returned inline in the final reply', async extension => {
    const f = fixture(), target = path.join(f.workspace, `result.${extension}`);
    const rules = structuredClone(policy);
    rules.types.push({ category: 'image', extensions: [extension], maxFileBytes: '10485760', inputAllowed: true, artifactAutoSync: true });
    await f.prepare();
    // Discovery seals bytes; format validation remains the server inspection stage.
    f.write('generated image bytes', target);
    f.finish({ assistantText: `Generated ![result](${target}) [download](${target})` });
    await f.collect(rules);
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ filePath: target, detectedType: 'image' });
    expect(f.accept).toHaveBeenCalledOnce();
    expect(fs.readFileSync(f.accept.mock.calls[0][4].path, 'utf8')).toBe('generated image bytes');
  });

  test('keeps an existing inline image reference local and obeys server image restrictions', async () => {
    const f = fixture(), target = path.join(f.workspace, 'existing.png');
    f.write('existing image', target);
    await f.prepare();
    f.finish({ assistantText: `![reference](${target})` });
    const rules = structuredClone(policy);
    rules.types.push({ category: 'image', extensions: ['png'], maxFileBytes: '10485760', inputAllowed: true, artifactAutoSync: true });
    await f.collect(rules);
    expect(f.accept).not.toHaveBeenCalled();
    const next = fixture(), output = path.join(next.workspace, 'output.png');
    await next.prepare(); next.write('generated', output); next.finish({ assistantText: `![image](${output})` });
    await next.collect(); // This server policy has no image admission.
    expect(next.accept).not.toHaveBeenCalled();
  });

  test.each(['json', 'yaml', 'yml', 'xml', 'js', 'ts', 'py', 'java', 'c', 'cpp', 'h', 'hpp', 'go', 'rs', 'sh', 'sql'])
    ('registers delivered .%s text/source with the existing server policy', async extension => {
      const f = fixture(), target = path.join(f.workspace, `result.${extension}`);
      const rules = structuredClone(policy);
      rules.types[0].extensions.push(extension);
      await f.prepare(); f.write('text/source bytes', target); f.finish({ linkedPath: target });
      await f.collect(rules);
      expect(f.recordArtifact).toHaveBeenCalledOnce();
      expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ filePath: target, detectedType: 'code' });
      expect(f.accept).toHaveBeenCalledOnce();
    });

  test('includes the explicit deliverable directly in the Desktop root', async () => {
    const f = fixture();
    const target = path.join(f.desktop, 'report.md');
    await f.prepare();
    f.write('Desktop deliverable', target);
    f.finish({ linkedPath: target });
    await f.collect();
    expect(f.accept).toHaveBeenCalledOnce();
    expect(f.accept.mock.calls[0][3]).toBe(target);
  });

  test('does not treat an unchanged reference as a newly delivered artifact', async () => {
    const f = fixture();
    f.write('Existing referenced content');
    await f.prepare();
    f.finish();
    await f.collect();
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('requires a baseline collected before the terminal event', async () => {
    const f = fixture();
    f.write();
    f.finish();
    await f.prepare();
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test.each([
    { exitCode: 1 },
    { exitCode: null },
    { exitCode: Number.NaN },
    { exitCode: 0.5 },
    { resultFinal: false },
    { resultError: true },
    { resultRunId: 'another-run' },
    { toolName: 'read' },
    { status: 'failed' as const },
  ])('rejects non-successful execution evidence %j', async evidence => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish(evidence);
    await f.collect();
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('requires the final assistant to explicitly link the delivered file', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish({ assistantText: 'The task is done. Read the previous reference.' });
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('clears all prepared work when file synchronization is paused', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.sync.clear();
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('honors a permission or synchronization pause during collection', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.setPermitted(false);
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('does not revive an old baseline after switching accounts A to B to A', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.switchAccount(otherOwner);
    f.switchAccount(owner);
    await f.collect();
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('does not attribute the next run bytes to the completed run', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.store.beginRun('s', 'run2');
    f.write('Next run content');
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('rejects a replaced run ordinal even when the run identifier is reused', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.store.put('fileRunOrdinal:s', '2');
    f.store.put('fileRunOrdinal:s:run1', '2');
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('rejects a file rewritten after the successful terminal event', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    const finishedAt = f.finish();
    f.write('Later unrelated rewrite');
    const later = new Date(finishedAt + 1000);
    fs.utimesSync(f.source, later, later);
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test.each([
    (rules: RemoteFilePolicy) => { rules.features.artifactPublish = false; },
    (rules: RemoteFilePolicy) => { rules.types[0].artifactAutoSync = false; },
    (rules: RemoteFilePolicy) => { rules.types[0].maxFileBytes = '1'; },
  ])('rechecks the current file policy after preparation', async restrict => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    const restricted = structuredClone(policy);
    restrict(restricted);
    await f.collect(restricted);
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('does not read or accept files outside the two prepared roots', async () => {
    const f = fixture();
    const outside = path.join(f.directory, 'private.md');
    await f.prepare();
    f.write('Unrelated file', outside);
    f.finish({ linkedPath: outside });
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
    expect(f.recordArtifact).not.toHaveBeenCalled();
  });

  test('revalidates the file access lease before snapshot capture', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.revokeAccess();
    await f.collect();
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test.each([false, true])('does not accept a snapshot if local registration fails (throws=%s)', async throws => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    if (throws) f.recordArtifact.mockRejectedValueOnce(new Error('Local registration failed'));
    else f.recordArtifact.mockResolvedValueOnce(false);
    await f.collect();
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('revalidates the epoch after asynchronous local registration', async () => {
    const f = fixture();
    await f.prepare();
    f.write();
    f.finish();
    f.recordArtifact.mockImplementationOnce(async () => {
      f.switchAccount(otherOwner);
      f.switchAccount(owner);
      return true;
    });
    await f.collect();
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.accept).not.toHaveBeenCalled();
  });
});

describe('MEDIA explicitly delivers existing files without a producer tool', () => {
  test.each(['symlink', 'parent-symlink', 'outside', 'revoked', 'changed', 'new-run'])('rejects unsafe nested delivery: %s', async rejection => {
    const f = fixture(), nested = path.join(f.workspace, 'nested');
    fs.mkdirSync(nested);
    const target = path.join(nested, 'report.md');
    f.write('existing nested bytes', target);
    await f.prepare();
    let delivered = target;
    if (rejection === 'symlink') {
      delivered = path.join(nested, 'alias.md'); fs.symlinkSync(target, delivered);
    } else if (rejection === 'parent-symlink') {
      const alias = path.join(f.workspace, 'alias'); fs.symlinkSync(nested, alias, 'dir');
      delivered = path.join(alias, 'report.md');
    } else if (rejection === 'outside') {
      const outside = `${f.workspace}-other`; fs.mkdirSync(outside);
      delivered = path.join(outside, 'report.md'); f.write('outside bytes', delivered);
    }
    const finishedAt = f.finish({ withoutTools: true, assistantText: `MEDIA:${delivered}` });
    if (rejection === 'revoked') f.revokeAccess();
    if (rejection === 'changed') fs.utimesSync(target, new Date(finishedAt + 1000), new Date(finishedAt + 1000));
    if (rejection === 'new-run') f.store.beginRun('s', 'run2');
    await f.collect();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('rejects a nested directory replaced between snapshot capture and library registration', async () => {
    const f = fixture(), nested = path.join(f.workspace, 'nested'), moved = path.join(f.workspace, 'moved');
    fs.mkdirSync(nested);
    const target = path.join(nested, 'report.md'); f.write('original bytes', target);
    await f.prepare();
    f.finish({ withoutTools: true, assistantText: `MEDIA:${target}` });
    f.recordArtifact.mockImplementationOnce(async (_candidate, _owner, assertCurrent, validateIndexed) => {
      assertCurrent();
      fs.renameSync(nested, moved); fs.mkdirSync(nested);
      fs.renameSync(path.join(moved, 'report.md'), target);
      const stat = fs.statSync(target);
      validateIndexed({ filePath: target, fileIdentity: `${stat.dev}:${stat.ino}:${Math.trunc(stat.birthtimeMs)}`,
        sizeBytes: stat.size, fileMtimeMs: Math.trunc(stat.mtimeMs) } as LibraryIndexedFile);
      return true;
    });
    await f.collect();
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test.each([false, true])('delivers an explicitly named nested image (existing=%s)', async existing => {
    const f = fixture(), filePath = path.join(f.workspace, 'sealion06', 'official.jpg');
    const rules = structuredClone(policy);
    rules.types.push({ category: 'image', extensions: ['jpg'], maxFileBytes: '20971520', inputAllowed: true, artifactAutoSync: true });
    const write = () => { fs.mkdirSync(path.dirname(filePath), { recursive: true }); f.write('image bytes', filePath); };
    if (existing) write();
    await f.prepare();
    if (!existing) write();
    f.finish({ withoutTools: true, assistantText: `原图在这里：\nMEDIA:${filePath}` });
    await f.collect(rules);
    expect(f.accept).toHaveBeenCalledOnce();
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ filePath, relationKind: LibraryRelationKind.Referenced });
    expect(fs.readFileSync(f.accept.mock.calls[0][4].path, 'utf8')).toBe('image bytes');
    await f.collect(rules);
    expect(f.accept).toHaveBeenCalledOnce();
  });

  test('seals an unchanged DOCX explicitly resent by inline MEDIA without a producer tool', async () => {
    const f = fixture(), filePath = path.join(f.workspace, '工作简报.docx');
    const rules = structuredClone(policy);
    rules.types.push({ category: 'document', extensions: ['docx'], maxFileBytes: '31457280', inputAllowed: true, artifactAutoSync: true });
    f.write('existing Word document', filePath);
    await f.prepare();
    f.finish({ withoutTools: true, assistantText: `文件在下面，点开就能下载。 MEDIA:${filePath}` });
    await f.collect(rules);
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ filePath, detectedType: 'document', relationKind: LibraryRelationKind.Referenced });
    expect(f.accept).toHaveBeenCalledOnce();
    expect(fs.readFileSync(f.accept.mock.calls[0][4].path, 'utf8')).toBe('existing Word document');
    expect(f.events).toEqual(['record', 'accept']);
  });

  test.each(['示例 MEDIA:', '示例。 MEDIA:', '> 已发送。 MEDIA:', '- 已发送。 MEDIA:', '`example` 已发送。 MEDIA:'])
    ('does not resend an unchanged file from an inline example: %s', async prefix => {
      const f = fixture();
      f.write('existing document');
      await f.prepare();
      f.finish({ withoutTools: true, assistantText: `${prefix}${f.source}` });
      await f.collect();
      expect(f.recordArtifact).not.toHaveBeenCalled();
      expect(f.accept).not.toHaveBeenCalled();
    });

  test.each([false, true])('seals two unchanged files only as explicit references (readOnlyTool=%s)', async readOnlyTool => {
    const f = fixture(), desktopFile = path.join(f.desktop, 'existing answer.txt');
    f.write('existing question'); f.write('existing answer', desktopFile);
    await f.prepare();
    f.finish({ toolName: 'read', withoutTools: !readOnlyTool, assistantText: `Files sent.\nMEDIA: ${f.source}\nMEDIA: ${desktopFile}\nMEDIA: ${f.source}\n[ref](${f.source})` });
    await f.collect();
    expect(f.recordArtifact).toHaveBeenCalledTimes(2);
    expect(f.recordArtifact.mock.calls.map(([candidate]) => [candidate.filePath, candidate.relationKind]))
      .toEqual([[f.source, LibraryRelationKind.Referenced], [desktopFile, LibraryRelationKind.Referenced]]);
    expect(f.accept.mock.calls.map(call => fs.readFileSync(call[4].path, 'utf8'))).toEqual(['existing question', 'existing answer']);
    await f.collect(); expect(f.accept).toHaveBeenCalledTimes(2);
  });

  test('does not use MEDIA as evidence for unchanged ordinary Markdown files', async () => {
    const f = fixture(), reference = path.join(f.desktop, 'reference.md');
    f.write('existing delivery'); f.write('ordinary reference', reference);
    await f.prepare();
    f.finish({ assistantText: `MEDIA: ${f.source}\n[reference](${reference})` });
    await f.collect();
    expect(f.accept).toHaveBeenCalledOnce(); expect(f.accept.mock.calls[0][3]).toBe(f.source);
  });

  test.each(['outside', 'symlink', 'access', 'epoch', 'finished', 'failed', 'policy'])('retains %s protections for an existing MEDIA file', async rejection => {
    const f = fixture(), outside = path.join(f.directory, 'private.md'), symlink = path.join(f.workspace, 'alias.md');
    f.write('existing'); f.write('outside', outside);
    fs.symlinkSync(outside, symlink);
    await f.prepare();
    const target = rejection === 'outside' ? outside : rejection === 'symlink' ? symlink : f.source;
    const boundary = f.finish({ assistantText: `MEDIA: ${target}`, status: rejection === 'failed' ? 'failed' : 'succeeded' });
    if (rejection === 'access') f.revokeAccess();
    if (rejection === 'epoch') { f.switchAccount(otherOwner); f.switchAccount(owner); }
    if (rejection === 'finished') fs.utimesSync(f.source, new Date(boundary + 1000), new Date(boundary + 1000));
    const rules = structuredClone(policy);
    if (rejection === 'policy') rules.types[0].artifactAutoSync = false;
    await f.collect(rules);
    expect(f.recordArtifact).not.toHaveBeenCalled(); expect(f.accept).not.toHaveBeenCalled();
  });

  test.each(['<think>', '<thinking>', '<!--', '```', '> ', '    '])('does not publish an existing file from %s examples or thinking in the latest reply', async prefix => {
    const f = fixture(); f.write('existing'); await f.prepare();
    const content = prefix === '> ' || prefix === '    ' ? `${prefix}MEDIA: ${f.source}` : `${prefix}\nMEDIA: ${f.source}`;
    f.finish({ assistantText: content });
    await f.collect(); expect(f.accept).not.toHaveBeenCalled();
  });

  test('rejects an oversized latest reply without truncating its last line or replaying an older reply', async () => {
    const f = fixture(); f.write('existing'); await f.prepare();
    f.finish({ assistantText: `MEDIA: ${f.source}` });
    const marker = `MEDIA: ${f.source}`;
    const oversized = `${'x'.repeat(65536 - marker.length - 1)}\n${marker} extra text beyond the truncation boundary`;
    expect(oversized.slice(0, 65536).endsWith(marker)).toBe(true);
    f.message('latest', 'assistant', oversized, { isFinal: true, isStreaming: false });
    await f.collect(); expect(f.recordArtifact).not.toHaveBeenCalled(); expect(f.accept).not.toHaveBeenCalled();
  });

  test('rechecks MEDIA content before local registration after asynchronous filesystem work', async () => {
    const f = fixture(); f.write('existing'); await f.prepare(); f.finish({ assistantText: `MEDIA: ${f.source}` });
    const lstat = fs.promises.lstat.bind(fs.promises);
    vi.spyOn(fs.promises, 'lstat').mockImplementationOnce(async target => {
      const stat = await lstat(target);
      f.db.prepare("UPDATE cowork_messages SET content='Delivery cancelled' WHERE id='final'").run();
      return stat;
    });
    await f.collect(); expect(f.recordArtifact).not.toHaveBeenCalled(); expect(f.accept).not.toHaveBeenCalled();
  });

  test.each(['edit', 'delete', 'run', 'thinking', 'streaming', 'oversized', 'malformed'])('rechecks %s changes to the original MEDIA reply after asynchronous registration', async change => {
    const f = fixture(); f.write('existing'); await f.prepare(); f.finish({ assistantText: `MEDIA: ${f.source}` });
    f.recordArtifact.mockImplementationOnce(async () => {
      if (change === 'delete') f.db.prepare("DELETE FROM cowork_messages WHERE id='final'").run();
      else if (change === 'edit' || change === 'oversized') f.db.prepare("UPDATE cowork_messages SET content=? WHERE id='final'")
        .run(change === 'edit' ? 'Delivery cancelled' : 'x'.repeat(65537));
      else f.db.prepare("UPDATE cowork_messages SET metadata=? WHERE id='final'").run(change === 'malformed' ? '{' : JSON.stringify({
        remoteRunId: change === 'run' ? 'another-run' : 'run1', isThinking: change === 'thinking', isStreaming: change === 'streaming',
      }));
      return true;
    });
    await f.collect(); expect(f.recordArtifact).toHaveBeenCalledOnce(); expect(f.accept).not.toHaveBeenCalled();
  });
});


describe('relative final Word deliveries retain run and directory evidence', () => {
  const rules = structuredClone(policy);
  rules.types.push({ category: 'document', extensions: ['docx'], maxFileBytes: '31457280', inputAllowed: true, artifactAutoSync: true });

  test('seals a new relative DOCX after a successful producer', async () => {
    const f = fixture(), filePath = path.join(f.workspace, '工作简报.docx');
    await f.prepare();
    f.write('new Word document', filePath);
    f.finish({ assistantText: 'Word 文件已经生成：[工作简报.docx](./工作简报.docx)' });
    await f.collect(rules);
    expect(f.recordArtifact).toHaveBeenCalledOnce();
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ filePath, detectedType: 'document', relationKind: LibraryRelationKind.Modified });
    expect(f.accept).toHaveBeenCalledOnce();
    expect(f.accept.mock.calls[0][3]).toBe(filePath);
    expect(f.accept.mock.calls[0][4].path).not.toBe(filePath);
    expect(fs.readFileSync(f.accept.mock.calls[0][4].path, 'utf8')).toBe('new Word document');
  });

  test('does not upload an unchanged relative link merely because another producer succeeded', async () => {
    const f = fixture(), filePath = path.join(f.workspace, '工作简报.docx');
    f.write('existing Word document', filePath);
    await f.prepare();
    f.finish({ assistantText: '[工作简报](工作简报.docx)' });
    await f.collect(rules);
    expect(f.recordArtifact).not.toHaveBeenCalled();
    expect(f.accept).not.toHaveBeenCalled();
  });

  test.each(['absent', 'failed'])('requires successful producer evidence (%s)', async producer => {
    const f = fixture(), filePath = path.join(f.workspace, '工作简报.docx');
    await f.prepare();
    f.write('new Word document', filePath);
    f.finish({ withoutTools: producer === 'absent', exitCode: 1, assistantText: '[工作简报](工作简报.docx)' });
    await f.collect(rules);
    expect(f.accept).not.toHaveBeenCalled();
  });

  test('does not reinterpret a relative link against Desktop when cwd baseline is unavailable', async () => {
    const f = fixture();
    fs.rmdirSync(f.workspace);
    await f.prepare();
    const relativeName = '工作简报.docx', control = path.join(f.desktop, '对照文档.docx');
    f.write('must not fall back to Desktop', path.join(f.desktop, relativeName));
    f.write('absolute Desktop control', control);
    f.finish({ assistantText: `[工作简报](${relativeName}) [对照文档](${control})` });
    await f.collect(rules);
    expect(f.accept).toHaveBeenCalledOnce();
    expect(f.accept.mock.calls[0][3]).toBe(control);
  });

  test('delivers a new file in an existing project directory while leaving old and outside references local', async () => {
    const f = fixture(), folder = path.join(f.workspace, 'nested');
    fs.mkdirSync(folder);
    const old = path.join(folder, '历史.docx'), fresh = path.join(folder, '工作简报.docx');
    f.write('old document', old);
    await f.prepare(Math.ceil(fs.statSync(old).birthtimeMs) + 1);
    // In an existing directory, the birth time must fall unambiguously after the baseline.
    await new Promise(resolve => setTimeout(resolve, 25));
    f.write('new document', fresh);
    f.write('outside document', path.resolve(f.workspace, '../外部.docx'));
    f.finish({ assistantText: '[工作简报](nested/工作简报.docx) [历史](nested/历史.docx) [外部](../外部.docx)' });
    await f.collect(rules);
    expect(f.accept.mock.calls.map(call => call[3])).toEqual([fresh]);
  });

  test('ignores old files moved into a new folder, aliases and hidden or unmentioned files alongside the deliverable', async () => {
    const f = fixture(), folder = path.join(f.workspace, '项目'), old = path.join(f.workspace, '历史.docx');
    f.write('old document', old);
    await f.prepare(Math.ceil(fs.statSync(old).birthtimeMs) + 1);
    await new Promise(resolve => setTimeout(resolve, 25));
    fs.mkdirSync(path.join(folder, '.private'), { recursive: true });
    const fresh = path.join(folder, '汇报.docx'), moved = path.join(folder, '历史.docx');
    f.write('final', fresh);
    fs.renameSync(old, moved);
    const draft = path.join(folder, '草稿.docx');
    f.write('draft', draft);
    fs.linkSync(draft, path.join(folder, '副本.docx'));
    fs.symlinkSync(fresh, path.join(folder, '别名.docx'));
    f.write('hidden', path.join(folder, '.private', '秘密.docx'));
    f.finish({ assistantText: '[交付](项目/汇报.docx) [旧稿](项目/历史.docx) [副本](项目/副本.docx) [别名](项目/别名.docx) [引用](项目/.private/秘密.docx)' });
    await f.collect(rules);
    expect(f.accept.mock.calls.map(call => call[3])).toEqual([fresh]);
  });
});

describe('generated media delivery', () => {
  const rules = { ...policy, types: [...policy.types, { ...policy.types[0], category: 'image', extensions: ['png'] }] };

  test.each([true, false])('publishes exactly the saved output of a successful media tool (linked=%s)', async linked => {
    const f = fixture(), png = path.join(f.workspace, '海报.png'), other = path.join(f.workspace, '参考.png');
    await f.prepare();
    f.write('generated image', png); f.write('unrelated', other);
    for (const action of ['generate', 'status']) {
      f.message(action, 'tool_use', '', { toolUseId: action, toolName: 'lobsterai_image_generate', toolInput: { action } });
      f.message(action + '-result', 'tool_result', '', { toolUseId: action, isFinal: true,
        toolResultDetails: { status: 'succeeded', ...(action === 'status' ? { deliveryStatus: 'saved', mediaType: 'image' } : {}),
          assets: [{ type: 'image', filePath: png }] } });
    }
    f.finish({ withoutTools: true, assistantText: linked ? '![海报](海报.png) [参考](参考.png)' : '海报已生成。' });
    await f.collect(rules);
    expect(f.accept.mock.calls.map(call => [call[1], call[3]])).toEqual([['final', png]]);
  });

  test('accepts the default video generate action and a saved localPath without a Markdown link', async () => {
    const f = fixture(), video = path.join(f.workspace, '成片.mp4');
    await f.prepare();
    f.write('video bytes', video);
    f.message('call', 'tool_use', '', { toolUseId: 'video', toolName: 'lobsterai_video_generate', toolInput: { prompt: 'clip' } });
    f.message('result', 'tool_result', '', { toolUseId: 'video', isFinal: true, toolResultDetails: { status: 'succeeded',
      deliveryStatus: 'saved', mediaType: 'video', assets: [{ type: 'video', localPath: video }] } });
    f.finish({ withoutTools: true, assistantText: '视频生成完成。' });
    await f.collect({ ...rules, artifactPreview: { version: '1',
      types: [{ previewKind: 'video', extensions: ['mp4'], maxFileBytes: '10485760' }] } });
    expect(f.accept.mock.calls.map(call => call[3])).toEqual([video]);
  });

  test.each(['rendered', 'wrong-output', 'edited-result'])('admits an overwritten screenshot only with its exact render result (%s)', async scenario => {
    const f = fixture(), folder = path.join(f.workspace, '_work');
    fs.mkdirSync(folder);
    const png = path.join(folder, 'final.png'), draft = path.join(folder, 'draft.png');
    f.write('old screenshot', png);
    await f.prepare(Math.ceil(fs.statSync(png).mtimeMs) + 1);
    await new Promise(resolve => setTimeout(resolve, 25));
    f.write('rendered screenshot', png); f.write('draft screenshot', draft);
    f.message('call', 'tool_use', '', { toolUseId: 'render', toolName: 'lobsterai_render_html_to_image',
      toolInput: { items: [{ outputPath: png }, { outputPath: draft }] } });
    const results = (scenario === 'wrong-output' ? [draft] : [png, draft]).map(outputPath => ({ outputPath }));
    f.message('result', 'tool_result', JSON.stringify({ ok: true, results }), { toolUseId: 'render', isFinal: true });
    f.finish({ withoutTools: true, assistantText: '![最终效果](_work/final.png)' });
    if (scenario === 'edited-result') f.recordArtifact.mockImplementationOnce(async () => {
      f.db.prepare("UPDATE cowork_messages SET content='{}' WHERE id='result'").run();
      return true;
    });
    await f.collect(rules);
    expect(f.accept.mock.calls.map(call => call[3])).toEqual(scenario === 'rendered' ? [png] : []);
  });

  test.each(['failed', 'unsaved', 'other-run', 'other-tool', 'other-call', 'list', 'url-only', 'wrong-type', 'old-file', 'revoked'])(
    'requires a current successful local media output (%s)', async reason => {
      const f = fixture(), png = path.join(f.workspace, 'result.png');
      if (reason === 'old-file') f.write('earlier output', png);
      await f.prepare();
      if (reason !== 'old-file') f.write('fresh file', png);
      f.message('call', 'tool_use', '', { toolName: reason === 'other-tool' ? 'read_image' : 'lobsterai_image_generate',
        toolUseId: 'native', toolInput: { action: reason === 'list' ? 'list' : 'status' } });
      f.message('result', 'tool_result', '', { toolUseId: reason === 'other-call' ? 'different' : 'native',
        remoteRunId: reason === 'other-run' ? 'previous' : 'run1', isFinal: true, isError: reason === 'failed',
        toolResultDetails: { status: 'succeeded', deliveryStatus: reason === 'unsaved' ? 'pending' : 'saved',
          assets: [{ type: reason === 'wrong-type' ? 'video' : 'image', ...(reason === 'url-only' ? { url: png } : { localPath: png }) }] } });
      f.finish({ withoutTools: true, assistantText: '![result](result.png)' });
      if (reason === 'revoked') f.recordArtifact.mockImplementationOnce(async () => {
        f.db.prepare("DELETE FROM cowork_messages WHERE id='result'").run();
        return true;
      });
      await f.collect(rules);
      expect(f.accept).not.toHaveBeenCalled();
    });
});

describe('negotiated UTF-8 artifact discovery', () => {
  const rules: RemoteFilePolicy = { ...policy, artifactPreview: {
    version: '1', types: [], utf8TextFallback: { previewKind: 'text', maxFileBytes: '209715200', excludedExtensions: ['zip'] },
  } };
  test('classifies explicitly delivered .env.html as inert code even with active formats available', async () => {
    const f = fixture(); await f.prepare();
    const target = path.join(f.workspace, '.env.html');
    fs.writeFileSync(target, 'DISPLAY_NAME=example');
    f.finish({ linkedPath: target });
    await f.collect({ ...rules, artifactPreview: { ...rules.artifactPreview!, codeFileNamePrefixes: ['.env.'],
      types: [{ previewKind: 'html', extensions: ['html'], maxFileBytes: '209715200' }] } });
    expect(f.recordArtifact.mock.calls[0][0].detectedType).toBe('code');
    expect(f.accept.mock.calls[0][4].validatedUtf8).toBe(true);
  });

  test.each([Buffer.from([0]), Buffer.from([0xc2, 0x80]), Buffer.from([0xc0, 0xaf]), Buffer.from([0xe2, 0x82])])(
    'rejects invalid bytes beyond the first 64 KiB chunk', async invalid => {
      const f = fixture(); await f.prepare();
      const target = path.join(f.workspace, 'notes.custom');
      fs.writeFileSync(target, Buffer.concat([Buffer.alloc(65535, 65), invalid]));
      f.finish({ linkedPath: target });
      await f.collect(rules);
      expect(f.recordArtifact).not.toHaveBeenCalled();
      expect(f.accept).not.toHaveBeenCalled();
    },
  );
  test('preserves UTF-8 scalars split across chunks and respects the negotiated byte limit', async () => {
    const f = fixture(); await f.prepare();
    const target = path.join(f.workspace, 'README');
    fs.writeFileSync(target, Buffer.concat([Buffer.alloc(65535, 65), Buffer.from('中文')]));
    f.finish({ linkedPath: target }); await f.collect(rules);
    expect(f.recordArtifact.mock.calls[0][0]).toMatchObject({ detectedType: 'text' });
    expect(f.accept.mock.calls[0][4]).toMatchObject({ sizeBytes: '65541', validatedUtf8: true });
  });
});
