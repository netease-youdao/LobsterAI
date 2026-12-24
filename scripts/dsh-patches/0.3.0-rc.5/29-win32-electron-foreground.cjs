'use strict';

const fs = require('node:fs');
const path = require('node:path');

// PowerShell backgrounds a GUI executable at the end of a pipeline. DSH then
// sees pwsh exit even though the preview is still alive in the Windows Job.
// Keep pwsh as its foreground owner, preserving the native output and status.
function lobsterPwshCommand(spec) {
  const { command } = spec;
  if (process.platform !== 'win32' || spec.sandboxPolicy?.mode !== 'danger-full-access') return command;

  // Match only a standalone literal invocation. Never parse and reconstruct
  // approved arguments or change explicit pipelines, scripts or backgrounding.
  if (/[\r\n‘’“”]/.test(command)) return command;
  const line = command.trim();
  if (/^['"]/.test(line)) return command;
  const invocation = line.replace(/^&[ \t]*/, '');
  if (!invocation) return command;
  const literal = /[ \t]*(?:'((?:''|[^'])*)'|"([^"$`]*)"|([\p{L}\p{N}_.:/\\=+-]+))(?=[ \t]|$)/uy;
  while (literal.lastIndex < invocation.length) {
    const first = literal.lastIndex === 0;
    const match = literal.exec(invocation);
    if (!match) return command;
    const word = match[1] ?? match[2] ?? match[3];
    if (first && !/(?:^|[\\/])electron\.exe$/i.test(word)) return command;
    if (/^(?:--version|-v|--help|-h|--abi)$/i.test(word)) return command;
  }
  return command + ' | Microsoft.PowerShell.Core\\Out-Default; if ($null -eq $LASTEXITCODE) { exit 1 }; exit $LASTEXITCODE';
}

module.exports = {
  description: 'keep direct Windows Electron previews attached to the owning PowerShell command',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-pwsh-local/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const before = '`${ENCODING_PREAMBLE}${spec.command}`';
    const after = '`${ENCODING_PREAMBLE}${lobsterPwshCommand(spec)}`';
    const helper = lobsterPwshCommand.toString();
    if (source.includes(helper) && source.includes(after) && !source.includes(before)) return;
    if (source.split(before).length !== 2 || source.includes('lobsterPwshCommand')) {
      throw new Error('Unexpected PowerShell command construction in dsh-pwsh-local');
    }
    fs.writeFileSync(file, source.replace(before, () => after) + '\n' + helper + '\n');
  },
};
