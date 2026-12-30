'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Record only an id and producer, at the native creation site. A command, a tool
// result or an external inbox message cannot acquire ownership by choosing a kind.
const record = 'plugin:lobsterai/passive-context';
const producers = [
  ['dsh-tool-skill', 'const catalog = history.published ? renderCatalogUpdate(entries, incomplete) : renderCatalogMessage(entries, incomplete);',
    'agent.session', 'catalog'],
  ['dsh-agent', 'return {\n\t\t\t...decision,\n\t\t\tmessages: [\n\t\t\t\t...admitted.slice(0, at),\n\t\t\t\tmodelSwitchNotice(previous, modelSelection),\n\t\t\t\t...admitted.slice(at)\n\t\t\t]\n\t\t};',
    'agent.session', 'notice'],
  ['dsh-working-directory', 'try {\n\t\t\tagent.inject(notice);', 'agent.session', 'notice'],
  ['dsh-repeat-tool-reminder', 'if (!reminder) return downstream;', 'exec.agent.session', 'reminder'],
  ['dsh-tool-todo', 'const text = renderReminder(todos, maxReminderChars);\n\t\treturn {\n\t\t\t...decision,\n\t\t\tmessages: [...decision.messages, createUserMessage({',
    'agent.session', 'reminder'],
  ['dsh-cua-macos', 'text: activityText(rows)\n\t\t\t}]\n\t\t});', 'agent.session', 'notice'],
  // Only the pre-step reset notice. Deferred tool output shares its ptc-mode source kind.
  ['dsh-tool-registry-ptc', 'const message = stateResetMessage(agent, toolName);', 'agent.session', 'message'],
];

module.exports = {
  description: 'attest native passive context messages for exact desktop turn ownership',
  apply(runtimeRoot) {
    for (const [pkg, anchor, session, message] of producers) {
      const file = path.join(runtimeRoot, 'node_modules/@deepseek-ai', pkg, 'lib/index.js');
      // Optional on non-Mac targets. The builder requires this producer for both Mac targets.
      if (pkg === 'dsh-cua-macos' && !fs.existsSync(file)) continue;
      const source = fs.readFileSync(file, 'utf8');
      if (source.includes(record)) continue;
      if (source.split(anchor).length !== 2) throw new Error('Pinned passive context producer changed in ' + pkg);
      const attest = 'appendLobsterContextRecord(' + session + ', "' + record + '", { id: ' + message + '.id, kind: ' + message + '.source.kind });';
      let replacement = anchor + '\n\t\t' + attest;
      if (pkg === 'dsh-agent') {
        replacement = 'const notice = modelSwitchNotice(previous, modelSelection);\n\t\t' + attest + '\n\t\t' + anchor.replace('modelSwitchNotice(previous, modelSelection)', 'notice');
      } else if (pkg === 'dsh-tool-todo') {
        // Only the native pre-step message, never the other inputs in decision.messages.
        replacement = 'const createTodoReminder = input => {\n\t\t\tconst reminder = createUserMessage(input);\n\t\t\t'
          + attest + '\n\t\t\treturn reminder;\n\t\t};\n\t\t' + anchor.replace('createUserMessage(', 'createTodoReminder(');
      } else if (pkg === 'dsh-working-directory') {
        replacement = attest + '\n\t\t' + anchor;
      }
      fs.writeFileSync(file, 'import { appendPluginRecord as appendLobsterContextRecord } from "@deepseek-ai/dsh-session-store";\n' + source.replace(anchor, () => replacement));
    }
    return 'native passive context attestations installed';
  },
};
