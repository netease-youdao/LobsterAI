'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Context and Fleet build their tree from sessions.list.byId. Walk only
// DSH's parent-owned subagent catalogs and direct parent headers. A denied
// row must not become a bridge to another branch. Only the Remote receiver
// carries the current invocation. ApiSessionList.ctx belongs to Host startup.
async function lobsterContextRows(controller, signal, selected) {
  const allowed = id => typeof id === 'string' && id.length > 0 && id.length <= 256
    && controller.ctx.remoteAccess.allows({ kind: 'session', id });
  const rows = [];
  const pending = new Set([selected]);
  for (const id of pending) {
    signal?.throwIfAborted();
    if (!allowed(id)) continue;
    const [row] = await controller.listState.list(signal, id);
    signal?.throwIfAborted();
    if (!row || row.sessionId !== id || !allowed(id)) continue;
    if (row.origin === 'subagent' && row.parentSessionId) pending.add(row.parentSessionId);
    const catalog = row.projections?.values?.subagentCatalog;
    if (catalog?.length) {
      // DSH also synthesizes child rows directly from the parent's projection.
      // Filter a copy so one Peer's scope cannot change the Host's cache.
      const visible = catalog.filter(child => child.mode === 'external' || allowed(child.id));
      for (const child of visible) if (child.mode !== 'external') pending.add(child.id);
      if (visible.length !== catalog.length) {
        const values = { ...row.projections.values, subagentCatalog: visible };
        rows.push({ ...row, projections: { ...row.projections, values } });
        continue;
      }
    }
    rows.push(row);
  }
  return rows;
}

// The preview only needs the summary of its bound task. RC.1's public
// filterSessions id filter reads a single stored header. Use the native
// summary builders and keep the controller's remoteAccess check at delivery.
const edits = [
  [
    'await this.listState.list(signal)).filter',
    'await (_request?.lobsterIncludeSubagents === true ? (' + lobsterContextRows.toString()
      + ')(this, signal, _request.lobsterSessionId) : this.listState.list(signal, _request?.lobsterSessionId))).filter',
  ],
  [
    [
      'async list(signal) {',
      '\t\tsignal?.throwIfAborted();',
      '\t\tconst records = await this.ctx.sessionQuery.listSessions(signal);',
    ].join('\n'),
    [
      'async list(signal, lobsterSessionId) {',
      '\t\tsignal?.throwIfAborted();',
      '\t\tif (lobsterSessionId !== undefined) {',
      '\t\t\tif (typeof lobsterSessionId !== "string" || !lobsterSessionId || lobsterSessionId.length > 256) return [];',
      '\t\t\tconst attached = this.ctx.sessions.get(lobsterSessionId);',
      '\t\t\tif (attached) return [this.summaryFor(attached)];',
      '\t\t}',
      '\t\tconst records = lobsterSessionId === undefined',
      '\t\t\t? await this.ctx.sessionQuery.listSessions(signal)',
      '\t\t\t: await this.ctx.sessionQuery.filterSessions([{ kind: "id", values: [lobsterSessionId] }], signal);',
    ].join('\n'),
  ],
  [
    'const live = this.ctx.sessions.get(record.header.id);',
    'if (lobsterSessionId !== undefined && record.header.id !== lobsterSessionId) continue;\n\t\t\tconst live = this.ctx.sessions.get(record.header.id);',
  ],
];

// Typert strips unknown object keys before calling the controller. Align
// both Host decoders and their published request descriptions.
const schemas = [
  ["  'cursor': z.string().readonly().optional(),", "  'lobsterSessionId': z.string().min(1).max(256).readonly().optional(),\n  'lobsterIncludeSubagents': z.boolean().readonly().optional(),\n"],
  ['"cursor":{"type":"string"}', '"lobsterSessionId":{"type":"string","minLength":1,"maxLength":256},"lobsterIncludeSubagents":{"type":"boolean"},'],
];

function updateCodec(source) {
  const start = source.indexOf('let _deepseek_ai_dsh_api_session_controller_session_list_parameter_0$schema$value');
  const end = source.indexOf("    'session/observeEvent':", start);
  if (start < 0 || end < 0) throw new Error('Unexpected Typert session/list boundary');
  let section = source.slice(start, end);
  for (const [cursor, field] of schemas) {
    if (section.split(cursor).length !== 3) throw new Error('Unexpected Typert session/list codec');
    const fields = field + cursor;
    if (section.split(fields).length === 3) continue;
    if (section.includes(field)) throw new Error('Partial session/list codec patch');
    section = section.replaceAll(cursor, fields);
  }
  return source.slice(0, start) + section + source.slice(end);
}

module.exports = {
  description: 'limit workbench session/list projection work to the selected task',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js');
    const original = fs.readFileSync(file, 'utf8');
    let source = original;
    for (const [before, after] of edits) {
      if (source.split(after).length === 2) continue;
      if (source.split(before).length !== 2) throw new Error('Unexpected DSH session/list implementation');
      source = source.replace(before, after);
    }
    const codec = path.join(path.dirname(file), 'typert.host.js');
    const schema = fs.readFileSync(codec, 'utf8');
    const patchedSchema = updateCodec(schema);
    if (source === original && patchedSchema === schema) return 'already applied';
    fs.writeFileSync(codec, patchedSchema);
    fs.writeFileSync(file, source);
  },
};
