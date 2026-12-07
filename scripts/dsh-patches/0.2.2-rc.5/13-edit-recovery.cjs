const fs = require('node:fs');
const path = require('node:path');

// Only suggest an exact line from a bounded local window. The write still uses
// DSH's original unique literal match and its version and permission checks.
function editMismatchHint(content, oldText) {
  const guidance = ' Read the relevant lines again. Copy file text without the displayed line numbers and check whether the replacement is already present.';
  const snippet = oldText.slice(0, 1500).split('\n').map(line => line.trim()).find(line => line.length >= 8);
  if (!snippet) return guidance;
  const anchor = snippet.replace(/^\d+:\s*/, '').slice(0, 12);
  if (anchor.length < 5) return guidance;
  const window = content.slice(0, 96 * 1024);
  const at = window.indexOf(anchor);
  if (at < 0 || window.indexOf(anchor, at + 1) >= 0) return guidance;
  const start = window.lastIndexOf('\n', at - 1) + 1;
  const end = window.indexOf('\n', at);
  const line = window.slice(start, Math.min(end < 0 ? window.length : end, start + 180));
  return guidance + ' Possible match near line ' + (window.slice(0, start).split('\n').length) + ': ' + JSON.stringify(line);
}

function replaceOnce(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error('Pinned DSH edit implementation changed: ' + before.slice(0, 75));
  return source.replace(before, () => after);
}

module.exports = {
  description: 'report unchanged literal edits and give bounded exact-match recovery hints',
  apply(root) {
    const entry = name => path.join(root, 'node_modules', '@deepseek-ai', name, 'lib', 'index.js');
    const backend = entry('dsh-fs-local');
    const tool = entry('dsh-tool-fs');
    let source = fs.readFileSync(backend, 'utf8');
    const signature = 'function applyLiteralEdit(content, oldString, newString, replaceAll, displayPath) {';
    source = replaceOnce(source, signature, editMismatchHint.toString() + '\n' + signature);
    source = replaceOnce(source, 'new FsError(`old_string was not found in "${displayPath}"`, "FS_EDIT_NOT_FOUND")',
      'new FsError(`old_string was not found in "${displayPath}".` + editMismatchHint(content, oldNorm), "FS_EDIT_NOT_FOUND")');
    const restore = 'const content = restoreLineEndings(edited.content, original.lineEndings);';
    source = replaceOnce(source, restore, 'if (edited.content === original.content) return { version: existing.version, before: original.content, after: edited.content };\n\t\t\t' + restore);
    let definition = fs.readFileSync(tool, 'utf8');
    const success = 'text: formatEditOutput(value.path, args.replace_all ?? false)';
    definition = replaceOnce(definition, success, 'text: value.before === value.after ? `No content changed in ${value.path}. Check the intended state before editing again.` : formatEditOutput(value.path, args.replace_all ?? false)');
    definition = replaceOnce(definition, 'description: "Literal text to replace."', 'description: "Literal text to replace. Copy a unique excerpt without read line-number prefixes or truncation markers."');
    fs.writeFileSync(backend, source);
    fs.writeFileSync(tool, definition);
    return 'literal edit recovery installed';
  },
};
