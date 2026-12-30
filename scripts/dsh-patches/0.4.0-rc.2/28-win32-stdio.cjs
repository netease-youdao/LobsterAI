'use strict';

const fs = require('node:fs');
const path = require('node:path');

const entry = 'lobster-stdio.cjs';
const helper = 'windows-stdio.mjs';

function prepareNodeOptions(env, preload) {
  const flag = '--require="' + preload.replaceAll('\\', '/') + '"';
  if (!env.NODE_OPTIONS) env.NODE_OPTIONS = flag;
  else if (!env.NODE_OPTIONS.includes(flag)) env.NODE_OPTIONS = flag + ' ' + env.NODE_OPTIONS;
}

// An ordinary, single GUI launch only. This check can decline an unsupported
// request. It cannot change the policy, execute, or grant an approval.
function electronLaunch(command) {
  if (/[\r\n;|&<>]/.test(command.trim().replace(/^&\s*/, ''))) return false;
  const token = /"([^"]+)"|'([^']+)'|(\S+)/g;
  const argv = Array.from(command.trim().replace(/^&\s*/, '').matchAll(token),
    m => (m[1] ?? m[2] ?? m[3]).replaceAll('\\', '/').toLowerCase());
  if (!argv.length || argv.some(arg => ['--version', '-v', '--help', '-h', '--abi'].includes(arg))) return false;
  const program = argv.shift().split('/').pop().replace(/\.(exe|cmd|ps1)$/, '');
  if (program === 'electron') return true;
  if (program === 'node') return /(?:^|\/)(?:electron\/cli\.js|\.bin\/electron)$/.test(argv[0] ?? '');
  if (!['npm', 'pnpm', 'yarn', 'npx'].includes(program)) return false;
  if (program !== 'npx' && argv[0] === 'run') argv.shift();
  return argv[0] === 'electron' || argv[0] === 'electron:dev' || argv[0] === 'electron:dev:dsh';
}

function replace(source, anchor, value) {
  if (source.includes(value)) return source;
  if (source.split(anchor).length !== 2) throw new Error('Unexpected Windows stdio patch site: ' + anchor);
  return source.replace(anchor, () => value);
}

module.exports = {
  description: 'use anonymous stdio for confined Node 24 and route Windows Electron previews to one-shot approval',
  prepareNodeOptions,
  electronLaunch,
  apply(root) {
    const scope = path.join(root, 'node_modules/@deepseek-ai');
    const lib = path.join(scope, 'dsh-sandbox-windows-acl/lib');
    const runner = path.join(lib, 'runner.js');
    const spawn = 'const child = sandbox.spawn({';
    const setup = [
      prepareNodeOptions.toString(),
      "if (process.platform === 'win32' && process.arch === 'x64') {",
      "  const file = join(import.meta.dirname, '" + entry + "').replace(/\\\\app\\.asar\\\\/i, '\\\\app.asar.unpacked\\\\');",
      "  if (!existsSync(file)) throw new Error('Windows stdio preload is missing');",
      "  prepareNodeOptions(process.env, file);",
      '}',
      spawn,
    ].join('\n\t\t');
    fs.writeFileSync(runner, replace(fs.readFileSync(runner, 'utf8'), spawn, setup));
    // The native dependency and the ACL package are both shipped unpacked.
    // Older Node and Electron GUI processes must not load a Node 24 adapter.
    fs.copyFileSync(path.join(__dirname, helper), path.join(lib, helper));
    fs.writeFileSync(path.join(lib, entry), [
      "'use strict';",
      "if (process.platform === 'win32' && process.versions.node.startsWith('24.')",
      "    && (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1')",
      "    && !process.permission && !process.execArgv.includes('--no-addons')) {",
      "  const adapter = require('./" + helper + "');",
      '  adapter.installPipes();',
      '  adapter.installSync();',
      '}',
      '',
    ].join('\n'));

    const tool = path.join(scope, 'dsh-tool-pwsh/lib/index.js');
    let source = fs.readFileSync(tool, 'utf8');
    const boundary = 'In both confined modes, programs cannot open named pipes,';
    const guidance = 'On Windows, confined Node 24 can capture standard streams through anonymous pipes. '
      + 'Native applications that require writable named pipes, including the Electron GUI, can still fail during startup. '
      + 'For an Electron preview in workspace-write, request one-shot approval for just the GUI launch with sandbox_permissions '
      + 'and a justification in the user’s language. Keep the same workspace and Chromium sandbox. '
      + 'Do not repeat commands that may already have had side effects.';
    if (!source.includes(guidance)) {
      const start = source.indexOf(boundary);
      const end = source.indexOf('avoid capturing output."', start);
      if (start < 0 || end < start || start !== source.lastIndexOf(boundary)) throw new Error('Unexpected pwsh pipe guidance');
      source = source.slice(0, start) + guidance + source.slice(end + 'avoid capturing output.'.length);
    }
    const policy = [
      'const standingPolicy = sandboxPolicy?.resolve({',
      '\t\t\t\t\t...exec.agent === void 0 ? {} : { session: exec.agent.session },',
      '\t\t\t\t\t...exec.parent === void 0 ? {} : { parent: exec.parent.token }',
      '\t\t\t\t});',
    ].join('\n');
    source = replace(source, policy, [
      policy, electronLaunch.toString(),
      'if (process.platform === "win32" && standingPolicy?.mode === "workspace-write"',
      '    && args.sandbox_permissions === void 0 && electronLaunch(args.command)) {',
      '  throw new ToolArgsError(["Windows ACL sandbox cannot reliably launch the Electron GUI. Nothing ran. Request one-shot approval for this exact command with sandbox_permissions=danger-full-access and a localized justification explaining that the preview needs interprocess communication. If declined, stop."]);',
      '}',
    ].join('\n'));
    fs.writeFileSync(tool, source);
  },
};
