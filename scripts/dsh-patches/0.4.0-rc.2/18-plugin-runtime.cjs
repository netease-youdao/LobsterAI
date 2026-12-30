'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Remove when the registry exposes its registering Cordis entry and session/prompt
// checks intent on receipt replay. Registration metadata stays off the model wire.
const edits = {
  'dsh-tools': [
    // Keep the exact definition object for DSH's dispatch identity checks.
    // A separate record per registration also invalidates cached verification on reload.
    ['var ToolLayer = class {', 'var ToolLayer = class {\n\tlobsterRegistrations = new WeakMap();'],
    ['const guidance = tool.guidance;', [
      'const insert = (layer) => {',
      '\t\t\tconst registration = { lobsterOwner: this.ctx.fiber?.entry?.options?.name };',
      '\t\t\tconst undo = layer.tools.insert(tool.name, tool);',
      '\t\t\tlayer.lobsterRegistrations.set(tool, registration);',
      '\t\t\treturn undo;',
      '\t\t};',
      '\t\tconst guidance = tool.guidance;',
    ].join('\n')],
    ['(layer) => layer.tools.insert(tool.name, tool), { label: "tools.register()" })', 'insert, { label: "tools.register()" })', 2],
    ['getRegistration(name, scope) {', [
      'lobsterRegistration(name, scope) {',
      '\t\treturn this.read(() => {',
      '\t\t\tconst layers = [this.layers.global, ...this.layers.chainLayers(scope)];',
      '\t\t\tfor (const layer of layers.reverse()) {',
      '\t\t\t\tconst tool = layer.tools.get(name);',
      '\t\t\t\tif (tool) return layer.lobsterRegistrations.get(tool);',
      '\t\t\t\t// An included tool shadows an ancestor but has no verified owner.',
      '\t\t\t\tif (layer.candidate(name, scope) !== void 0) return {};',
      '\t\t\t}',
      '\t\t});',
      '\t}',
      '\tgetRegistration(name, scope) {',
    ].join('\n')],
  ],
  'dsh-api-session-controller': [
    ['import { randomUUID } from "node:crypto";', 'import { randomUUID, createHash as lobsterHash } from "node:crypto";'],
    ['async prompt(request, source) {', [
      'async prompt(request, source) {',
      '\t\t// Store only an intent digest alongside the original message, never in diagnostics.',
      '\t\tconst intent = JSON.stringify([request.sessionId, request.requestId, source.principal, request.mode, request.content],',
      '\t\t\t(_, value) => value && typeof value === "object" && !Array.isArray(value)',
      '\t\t\t\t? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);',
      '\t\tsource = { ...source, lobsterIntent: lobsterHash("sha256").update(intent).digest("hex") };',
    ].join('\n')],
    ['this.hasPromptRequest(agent.session, request.requestId)', 'this.hasPromptRequest(agent.session, request.requestId, source.lobsterIntent)', 4],
    ['hasPromptRequest(session, requestId) {', 'hasPromptRequest(session, requestId, intent) {'],
    ['requests: /* @__PURE__ */ new Set()', 'requests: /* @__PURE__ */ new Map()'],
    ['receipts.requests.add(source.rpcId);', 'receipts.requests.set(source.rpcId, source.lobsterIntent);'],
    ['return receipts.requests.has(requestId);', [
      'const accepted = receipts.requests.get(requestId);',
      '\t\tif (accepted && accepted !== intent) throw new RemoteError("gateway/bad-request", "Conflicting session request ID", { reason: "LOBSTER_REQUEST_ID_CONFLICT" });',
      '\t\treturn receipts.requests.has(requestId);',
    ].join('\n')],
  ],
};

module.exports = {
  description: 'attribute registered tools and reject conflicting session prompt retries',
  apply(runtimeRoot) {
    for (const [pkg, replacements] of Object.entries(edits)) {
      const file = path.join(runtimeRoot, 'node_modules', '@deepseek-ai', pkg, 'lib', 'index.js');
      let source = fs.readFileSync(file, 'utf8');
      if (source.includes(replacements[0][1])) {
        if (replacements.some(([, after, count = 1]) => source.split(after).length !== count + 1)) {
          throw new Error('Incomplete plugin runtime patch in ' + pkg);
        }
        continue;
      }
      for (const [before, after, count = 1] of replacements) {
        if (source.split(before).length !== count + 1) throw new Error('Missing plugin runtime anchor in ' + pkg + ' ' + before);
        source = source.replaceAll(before, () => after);
      }
      fs.writeFileSync(file, source);
    }
    return 'verified tool attribution and prompt replay checks';
  },
};
