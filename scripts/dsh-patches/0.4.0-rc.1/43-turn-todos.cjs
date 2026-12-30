'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Change only the dock projection. Keep todo/write events intact for tool
// history and never infer completion of individual items from turn success.
function settleTurnTodos(todos, reason) {
  if (!todos?.some(todo => todo.status !== 'completed')) return todos;
  if (reason.kind === 'completed') return null;
  return todos.map(todo => todo.status === 'in_progress' ? { ...todo, status: 'pending' } : todo);
}

// In rc.1 the reminder tracks the last write even after the dock has reset.
// Invalidate both checkpoints so reopening existing sessions replays turn/end.
const edits = [
  ['async function installTodoReminder(ctx, config) {',
    settleTurnTodos.toString() + '\nasync function installTodoReminder(ctx, config) {'],
  ['key: "todoReminder",\n\t\tstateVersion: 1,',
    'key: "todoReminder",\n\t\tstateVersion: 2,'],
  ['if (event.type === "todo/write") {',
    'if (event.type === "turn/start" || event.type === "turn/end") return { unfinishedTodos: null, assistantMessagesSinceAnchor: 0 };\n\t\t\tif (event.type === "todo/write") {'],
  ['if (event.type === "turn/start") return null;',
    'if (event.type === "turn/start") return null;\n\t\t\tif (event.type === "turn/end") return settleTurnTodos(state, event.data.reason);'],
  ['stateVersion: 2\n\t});', 'stateVersion: 3\n\t});'],
];

module.exports = {
  description: 'settle the todo dock and limit native reminders to the active turn',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-tool-todo/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    if (edits.every(([, after]) => source.split(after).length === 2)) return 'already applied';
    if (edits.some(([before, after]) => source.split(before).length !== 2 || source.includes(after))) {
      throw new Error('Unexpected DSH todo projection or reminder definition');
    }
    fs.writeFileSync(file, edits.reduce((text, [before, after]) => text.replace(before, () => after), source));
  },
};
