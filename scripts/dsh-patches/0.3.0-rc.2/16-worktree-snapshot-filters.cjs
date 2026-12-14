const fs = require('node:fs');
const path = require('node:path');

// Workspace history compares the files the tool sees on disk. Git clean and
// process drivers are staging transformations, and can block on external I/O.
async function addWorkspaceFiles(git, workspace, env, pathspec, signal) {
  const options = { cwd: workspace.root, env, signal };
  const add = ['add', '--all', '--ignore-errors', ...pathspec];
  const config = await git.run(['config', '--null', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$'], options);
  if (config.exitCode === 1 || config.truncated) return git.run(add, options);
  ok(config, 'git config filter drivers');
  const drivers = [...new Set(config.stdout.split('\0').filter(Boolean).map(key => key.slice(7, key.lastIndexOf('.'))))];
  // write-tree can refresh a racily-clean index entry and invoke its driver
  // too. Scope these settings to this scratch index for both operations.
  const settings = drivers.flatMap(name => [
    ['filter.' + name + '.clean', ''],
    ['filter.' + name + '.process', ''],
    ['filter.' + name + '.required', 'false'],
  ]);
  env.GIT_CONFIG_COUNT = String(settings.length);
  settings.forEach(([key, value], index) => {
    env['GIT_CONFIG_KEY_' + index] = key;
    env['GIT_CONFIG_VALUE_' + index] = value;
  });
  const added = await git.run(add, options);
  if (added.exitCode !== 0 && added.exitCode !== 1) return added;

  // An unchanged tracked entry copied from the real index may still contain
  // a pointer or transformed blob. Refresh those entries from the worktree
  // so both sides of the diff use the same representation. List after add
  // to exclude deleted paths. Literal NUL pathspecs handle unusual names.
  const simpleNames = drivers.every(name => /^[a-zA-Z0-9_.-]+$/.test(name));
  const selected = simpleNames && await git.run(['ls-files', '--cached', '-t', '-z', '--', ...drivers.map(name => ':(attr:filter=' + name + ')')], options);
  if (selected) ok(selected, 'git ls-files for workspace filters');
  const subset = selected && !selected.truncated && !selected.stdout.includes('\uFFFD');
  // ls-files also lists skip-worktree entries outside a sparse checkout.
  // Passing them to add can abort the refresh of paths that are present.
  const files = subset && selected.stdout.split('\0')
    .filter(entry => entry && !entry.startsWith('S '))
    .map(entry => entry.slice(2));
  if (files && files.length === 0) return added;
  const refresh = await git.run(['--literal-pathspecs', 'add', '--renormalize', '--ignore-errors',
    ...(subset ? ['--pathspec-from-file=-', '--pathspec-file-nul'] : ['--', '.'])], subset ? { ...options, stdin: files.join('\0') + '\0' } : options);
  return refresh.exitCode === 0 ? added : refresh;
}

module.exports = {
  description: 'keep external Git filters off the workspace snapshot path',
  apply(root) {
    const file = path.join(root, 'node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js');
    const source = fs.readFileSync(file, 'utf8');
    const call = 'const added = await addWorkspaceFiles(git, workspace, env, pathspec, signal);';
    if (source.includes(call)) return;
    const before = /const added = await git\.run\(\[\s*"add",\s*"--all",\s*"--ignore-errors",\s*\.\.\.pathspec\s*\], \{\s*cwd: workspace\.root,\s*env,\s*signal\s*\}\);/g;
    if ([...source.matchAll(before)].length !== 1) throw new Error('Pinned workspace snapshot add changed');
    fs.writeFileSync(file, source.replace(before, call) + '\n' + addWorkspaceFiles.toString() + '\n');
    return 'snapshot external filters disabled';
  },
};
