'use strict';

const fs = require('node:fs');
const path = require('node:path');

// RC.1 disables filter drivers and refreshes selected paths itself. In a
// sparse checkout, skip-worktree paths are absent, and passing even one to
// git add --renormalize aborts the whole snapshot. Keep the native policy
// and pass only materialized paths to its check-attr and renormalize steps.
const edits = [
  ['"ls-files",\n\t\t"-z",\n\t\t"--",\n\t\t":(exclude,attr:!filter)"',
    '"ls-files",\n\t\t"-t",\n\t\t"-z",\n\t\t"--",\n\t\t":(exclude,attr:!filter)"'],
  ['if (!files.stdout) return true;\n\tconst attrs = await filterCommand', [
    'const tagged = files.stdout.split("\\0");',
    'if (tagged.pop() !== "") return false;',
    'const visibleFiles = tagged.filter(entry => !entry.startsWith("S ")).map(entry => entry.slice(2));',
    'if (!visibleFiles.length) return true;',
    'const attrs = await filterCommand',
  ].join('\n\t')],
  ['stdin: files.stdout', 'stdin: visibleFiles.join("\\0") + "\\0"'],
  ['const listed = files.stdout.split("\\0");\n\tconst fields = attrs.stdout.split("\\0");\n\tif (listed.pop() !== "" || fields.pop()',
    'const listed = visibleFiles;\n\tconst fields = attrs.stdout.split("\\0");\n\tif (fields.pop()'],
];

module.exports = {
  description: 'skip sparse entries when DSH refreshes filtered paths in a private Git index',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    let patched = source;
    for (const [before, after] of edits) {
      if (patched.split(after).length === 2) continue;
      if (patched.split(before).length !== 2) throw new Error('Unexpected DSH snapshot filter policy');
      patched = patched.replace(before, after);
    }
    if (patched === source) return 'already applied';
    fs.writeFileSync(file, patched);
  },
};
