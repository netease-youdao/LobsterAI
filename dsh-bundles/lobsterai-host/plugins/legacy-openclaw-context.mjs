import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const boundaries = new Set(['compaction', 'reset']);
const safeSegment = /^[\w-]+$/;

function ownedFile(root, filename) {
  if (!existsSync(filename)) return;
  const actual = realpathSync(filename);
  const relative = path.relative(root, actual);
  if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return actual;
}

function readDatabase(filename, read) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('BEGIN');
    return read(db);
  } finally {
    db.close();
  }
}

// Bind by desktop session and original agent key. A title, timestamp, or
// another session of the same agent is not sufficient provenance.
function legacyBinding(userData, nativeId) {
  const app = ownedFile(userData, path.join(userData, 'lobsterai.sqlite'));
  if (!app) return;
  return readDatabase(app, db => {
    const row = db.prepare('SELECT id, agent_id FROM cowork_sessions WHERE claude_session_id = ?').get('dsh:' + nativeId);
    if (!row) return;
    let key = 'agent:' + (row.agent_id || 'main') + ':lobsterai:' + row.id;
    const states = [path.join(userData, 'openclaw', 'state')];
    const marker = db.prepare("SELECT value FROM kv WHERE key = 'engine.migration.v2.completed'").get();
    let backup;
    try { backup = JSON.parse(marker?.value ?? 'null')?.backupDir; } catch { /* Older boolean marker. */ }
    const directory = typeof backup === 'string' && path.isAbsolute(backup) ? ownedFile(userData, backup) : undefined;
    if (directory && path.dirname(directory) === path.join(userData, 'legacy-openclaw-backup')) {
      const cached = ownedFile(directory, path.join(directory, 'openclaw-transcripts', 'openclaw-state'));
      if (cached) states.push(cached);
      const snapshot = ownedFile(directory, path.join(directory, 'lobsterai.pre-v2.sqlite'));
      if (snapshot) {
        const original = readDatabase(snapshot, archive =>
          archive.prepare('SELECT claude_session_id FROM cowork_sessions WHERE id = ?').get(row.id)?.claude_session_id);
        if (typeof original === 'string' && original.startsWith('agent:')) key = original;
      }
    }
    return { key, states };
  });
}

function summaryText(summary, branch = false) {
  return branch
    ? 'The following is a summary of a branch that this conversation came back from:\n\n<summary>\n' + summary + '</summary>'
    : 'The conversation history before this point was compacted into the following summary:\n\n<summary>\n' + summary + '\n</summary>';
}

function project(entry) {
  if (entry.type === 'custom_message') return { role: 'user', content: entry.content };
  if (entry.type === 'branch_summary' && entry.summary) return { role: 'user', content: summaryText(entry.summary, true) };
  const msg = entry.message;
  if (entry.type !== 'message' || !msg || msg.excludeFromContext) return;
  switch (msg.role) {
    case 'user':
    case 'assistant':
    case 'toolResult':
      return msg;
    case 'custom':
      return { role: 'user', content: msg.content };
    case 'branchSummary':
    case 'compactionSummary':
      return { role: 'user', content: summaryText(msg.summary, msg.role === 'branchSummary') };
    case 'bashExecution': {
      const quote = '`';
      const fence = quote.repeat(3);
      let content = 'Ran ' + quote + msg.command + quote + '\n' + (msg.output ? fence + '\n' + msg.output + '\n' + fence : '(no output)');
      if (msg.cancelled) content += '\n\n(command cancelled)';
      else if (msg.exitCode != null && msg.exitCode !== 0) content += '\n\nCommand exited with code ' + msg.exitCode;
      if (msg.truncated && msg.fullOutputPath) content += '\n\n[Output truncated. Full output: ' + msg.fullOutputPath + ']';
      return { role: 'user', content };
    }
  }
}

// OpenClaw retained normal messages across a reset and only tool results
// paired with a retained assistant call. Custom notices belonged to the old prefix.
function resetPrelude(entries) {
  const pending = new Set();
  return entries.filter(entry => {
    if (entry.type !== 'message' || !entry.message) return false;
    const { role, content, toolCallId } = entry.message;
    if (role === 'assistant') {
      const calls = Array.isArray(content) ? content.filter(block => block.type === 'toolCall') : [];
      if (calls.length) {
        pending.clear();
        for (const call of calls) pending.add(call.id);
      }
      return true;
    }
    return role === 'user' || (role === 'toolResult' && pending.delete(toolCallId));
  });
}

function buildWindow(boundary, kept, newer) {
  if (!boundary || !boundaries.has(boundary.type)) return;
  if (boundary.type === 'compaction' && (typeof boundary.summary !== 'string' || !boundary.summary.trim())) return;
  return {
    summary: boundary.type === 'compaction' ? summaryText(boundary.summary) : '',
    messages: [...(boundary.type === 'reset' ? resetPrelude(kept) : kept), ...newer].map(project).filter(Boolean),
  };
}

// Older stores can lack a current active-branch index. A single verified
// parent chain can be recovered directly from the immutable events. Branch
// controls or broken ancestry need the authoritative OpenClaw projection.
function linearSqliteWindow(db, id) {
  const positions = new Map();
  let previous = null, cut, anchor;
  const records = db.prepare("SELECT seq, json_extract(event_json,'$.id') AS id, json_extract(event_json,'$.type') AS type,"
    + " json_extract(event_json,'$.parentId') AS parent, json_extract(event_json,'$.appendMode') AS mode,"
    + " json_extract(event_json,'$.firstKeptEntryId') AS anchor FROM transcript_events WHERE session_id = ? ORDER BY seq");
  for (const row of records.iterate(id)) {
    if (row.type === 'session') continue;
    if (typeof row.id !== 'string' || positions.has(row.id) || row.type === 'leaf' || row.mode === 'side' || row.parent !== previous) return;
    positions.set(row.id, row.seq);
    previous = row.id;
    if (boundaries.has(row.type)) {
      cut = row.seq;
      anchor = row.anchor ? positions.get(row.anchor) : cut;
    }
  }
  if (cut == null || anchor == null) return;
  let boundary;
  const kept = [], newer = [];
  for (const row of db.prepare('SELECT seq, event_json FROM transcript_events WHERE session_id = ? AND seq >= ? ORDER BY seq').iterate(id, anchor)) {
    const entry = JSON.parse(row.event_json);
    if (row.seq === cut) boundary = entry;
    else (row.seq < cut ? kept : newer).push(entry);
  }
  return buildWindow(boundary, kept, newer);
}

// null means the key is absent in this store. undefined means it owns the
// session but supplies no verified boundary. Do not fall back to a stale copy.
function sqliteWindow(file, key) {
  return readDatabase(file, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_nodes'").get()) return null;
    const binding = db.prepare('SELECT current_session_id AS id FROM session_nodes WHERE session_key = ?').get(key);
    if (!binding) return null;
    const id = binding.id;
    const tables = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN"
      + " ('session_transcript_index_state','session_transcript_active_events','transcript_event_identities')").get();
    if (tables.n !== 3) return linearSqliteWindow(db, id);
    const state = db.prepare('SELECT indexed_seq, needs_rebuild FROM session_transcript_index_state WHERE session_id = ?').get(id);
    const latest = db.prepare('SELECT MAX(seq) AS seq FROM transcript_events WHERE session_id = ?').get(id);
    if (!state || state.needs_rebuild || state.indexed_seq !== latest.seq) return linearSqliteWindow(db, id);
    const active = ' FROM session_transcript_active_events a JOIN transcript_events e'
      + ' ON e.session_id = a.session_id AND e.seq = a.event_seq';
    const cut = db.prepare('SELECT a.active_position AS pos, e.event_json AS json' + active
      + ' JOIN transcript_event_identities i ON i.session_id = a.session_id AND i.seq = a.event_seq'
      + " WHERE a.session_id = ? AND i.event_type IN ('compaction','reset') ORDER BY a.active_position DESC LIMIT 1").get(id);
    if (!cut) return;
    const boundary = JSON.parse(cut.json);
    const anchor = typeof boundary.firstKeptEntryId === 'string' && db.prepare(
      'SELECT a.active_position AS pos FROM transcript_event_identities i JOIN session_transcript_active_events a'
      + ' ON a.session_id = i.session_id AND a.event_seq = i.seq WHERE i.session_id = ? AND i.event_id = ?',
    ).get(id, boundary.firstKeptEntryId);
    if (boundary.firstKeptEntryId && (!anchor || anchor.pos > cut.pos)) return;
    const kept = [], newer = [];
    const rows = db.prepare('SELECT a.active_position AS pos, e.event_json AS json' + active
      + ' WHERE a.session_id = ? AND a.active_position >= ? AND a.active_position != ? ORDER BY a.active_position');
    for (const row of rows.iterate(id, anchor?.pos ?? cut.pos + 1, cut.pos)) {
      (row.pos < cut.pos ? kept : newer).push(JSON.parse(row.json));
    }
    return buildWindow(boundary, kept, newer);
  });
}

async function* lines(file) {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try { yield* reader; } finally { reader.close(); stream.destroy(); }
}

// Keep only tree metadata in the first pass. Very large retired tool outputs
// never accumulate in memory. Hydrate the selected branch's retained rows only.
async function readJsonlBranch(file, id) {
  const initial = statSync(file);
  const tree = new Map();
  let leaf = null, reset = null;
  let lineNumber = 0;
  for await (const line of lines(file)) {
    lineNumber++;
    if (!line.trim()) continue;
    const entry = JSON.parse(line);
    if (lineNumber === 1) {
      if (entry.type !== 'session' || entry.id !== id) return;
      continue;
    }
    if (typeof entry.id !== 'string' || tree.has(entry.id)) return;
    let parent = entry.type === 'leaf' ? entry.targetId : entry.parentId;
    if (parent != null && !tree.has(parent)) return;
    if (tree.get(parent)?.type === 'leaf') parent = tree.get(parent).parent;
    // OpenClaw prevents a navigation marker or stale append parent from
    // crossing back over the latest reset on the main branch.
    if (reset && entry.appendMode !== 'side' && tree.get(parent)?.reset !== reset) parent = leaf;
    if (entry.type === 'reset' && entry.appendMode !== 'side') reset = entry.id;
    tree.set(entry.id, { id: entry.id, type: entry.type, parent, lineNumber, anchor: entry.firstKeptEntryId,
      reset: entry.type === 'reset' ? entry.id : tree.get(parent)?.reset });
    if (entry.appendMode !== 'side') leaf = entry.type === 'leaf' ? parent : entry.id;
  }
  const retained = new Set();
  let cut, foundAnchor = false;
  for (let node = tree.get(leaf); node; node = tree.get(node.parent)) {
    if (!cut && boundaries.has(node.type)) {
      cut = node;
      if (!cut.anchor || cut.anchor === node.id) { foundAnchor = true; break; }
    } else if (node.type !== 'leaf') {
      retained.add(node.lineNumber);
    }
    if (cut && cut.anchor === node.id) { foundAnchor = true; break; }
  }
  if (!cut || !foundAnchor) return;
  let boundary;
  const kept = [], newer = [];
  lineNumber = 0;
  for await (const line of lines(file)) {
    lineNumber++;
    if (lineNumber === cut.lineNumber) boundary = JSON.parse(line);
    else if (retained.has(lineNumber)) (lineNumber < cut.lineNumber ? kept : newer).push(JSON.parse(line));
  }
  const final = statSync(file);
  if (initial.size !== final.size || initial.mtimeMs !== final.mtimeMs) return;
  return buildWindow(boundary, kept, newer);
}

async function jsonlWindow(root, directory, key) {
  const index = ownedFile(root, path.join(directory, 'sessions.json'));
  if (!index) return null;
  const ref = JSON.parse(readFileSync(index, 'utf8'))[key];
  if (!ref) return null;
  if (typeof ref.sessionId !== 'string' || !safeSegment.test(ref.sessionId)) return;
  for (const name of [ref.sessionFile, ref.sessionId + '.jsonl']) {
    if (typeof name !== 'string' || !name.endsWith('.jsonl')) continue;
    const file = ownedFile(path.dirname(index), path.resolve(directory, name));
    if (file) return readJsonlBranch(file, ref.sessionId);
  }
}

/** Read only the selected branch of the OpenClaw session bound to this desktop chat. */
export async function readLegacyContext(userDataDir, nativeId) {
  const userData = realpathSync(userDataDir);
  const binding = legacyBinding(userData, nativeId);
  const agent = binding && /^agent:([\w-]+):/.exec(binding.key)?.[1];
  if (!agent) return;
  for (const state of binding.states) {
    const agentDir = path.join(state, 'agents', agent);
    const db = ownedFile(userData, path.join(agentDir, 'agent', 'openclaw-agent.sqlite'));
    if (db) {
      const context = sqliteWindow(db, binding.key);
      if (context !== null) return context;
    }
    for (const dir of [path.join(agentDir, 'sessions'), path.join(state, 'sessions')]) {
      const context = await jsonlWindow(userData, dir, binding.key);
      if (context !== null) return context;
    }
  }
}
