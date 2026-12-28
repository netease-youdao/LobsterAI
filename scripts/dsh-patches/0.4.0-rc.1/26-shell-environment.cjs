'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Windows confinement inserts a second Node program *between* the subprocess
// runner and the user's command. Starting that program in Electron GUI mode
// can produce the command's output and then crash instead of returning its code.
// These two functions are injected into the launcher and the ACL runner.
function lobsterPrepareAclRunner(argv, env) {
  if (process.platform !== 'win32' || !process.versions.electron || argv[0] !== process.execPath
    || !argv[1]?.replaceAll('\\', '/').endsWith('/@deepseek-ai/dsh-sandbox-windows-acl/lib/runner.js')
    || argv[2] !== '--workspace') return;
  const key = Object.keys(env).find(name => name.toUpperCase() === 'ELECTRON_RUN_AS_NODE');
  env.LOBSTERAI_ACL_CHILD_NODE_MODE = JSON.stringify(key === undefined ? null : env[key]);
  if (key !== undefined) delete env[key];
  env.ELECTRON_RUN_AS_NODE = '1';
}

function lobsterRestoreChildMode(env) {
  if (!process.versions.electron || env.LOBSTERAI_ACL_CHILD_NODE_MODE === undefined) return;
  const mode = JSON.parse(env.LOBSTERAI_ACL_CHILD_NODE_MODE);
  delete env.LOBSTERAI_ACL_CHILD_NODE_MODE;
  if (mode === null) delete env.ELECTRON_RUN_AS_NODE;
  else env.ELECTRON_RUN_AS_NODE = mode;
}

function replaceOnce(source, before, after) {
  if (source.includes(after)) return source;
  if (source.split(before).length !== 2) throw new Error('Unexpected shell launch site: ' + before);
  return source.replace(before, after);
}

module.exports = {
  description: 'isolate Electron Node mode from user Bash, PowerShell and terminal commands',
  apply(root) {
    // childEnv treats undefined as a tombstone. Explicit overrides win.
    for (const pkg of ['dsh-bash-local', 'dsh-pwsh-local']) {
      const file = path.join(root, 'node_modules/@deepseek-ai', pkg, 'lib/index.js');
      const source = fs.readFileSync(file, 'utf8');
      const before = '...ENV_OVERRIDES,';
      const after = before + '\n\t\t\t\t...process.versions.electron ? { ELECTRON_RUN_AS_NODE: void 0 } : {},';
      fs.writeFileSync(file, replaceOnce(source, before, after));
    }

    const scope = path.join(root, 'node_modules/@deepseek-ai');
    const launcher = path.join(scope, 'dsh-subprocess-local/lib/index.js');
    const runner = path.join(scope, 'dsh-sandbox-windows-acl/lib/runner.js');
    const ordinary = 'const containmentMode = this.selectContainmentMode("ordinary");';
    const terminal = 'const activity = prepareShellActivity(spec, env, platform);';
    const child = 'const child = sandbox.spawn({';
    const prepare = 'lobsterPrepareAclRunner(spec.argv, env);\n\t\t';
    let source = fs.readFileSync(launcher, 'utf8');
    source = replaceOnce(source, ordinary, prepare + ordinary);
    source = replaceOnce(source, terminal,
      'if (process.versions.electron && !Object.keys(spec.env ?? {}).some(key => key.toUpperCase() === "ELECTRON_RUN_AS_NODE")) delete env.ELECTRON_RUN_AS_NODE;\n\t\t' + prepare + terminal);
    if (!source.includes(lobsterPrepareAclRunner.toString())) source += '\n' + lobsterPrepareAclRunner.toString() + '\n';
    fs.writeFileSync(launcher, source);
    const wrapper = replaceOnce(fs.readFileSync(runner, 'utf8'), child,
      lobsterRestoreChildMode.toString() + '\n\t\tlobsterRestoreChildMode(process.env);\n\t\t' + child);
    fs.writeFileSync(runner, wrapper);
  },
};
