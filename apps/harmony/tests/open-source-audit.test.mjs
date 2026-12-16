import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('audit scopes checks to this app and reads staged content even after a local edit', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'harmony-audit-'));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, {cwd, env});
  const script = 'apps/harmony/scripts/audit-open-source.mjs';
  const audit = (...args) => spawnSync(process.execPath, [script, ...args], {cwd, env, encoding:'utf8'});
  mkdirSync(join(cwd, 'apps/harmony/scripts'), {recursive:true});
  copyFileSync(new URL('../scripts/audit-open-source.mjs', import.meta.url), join(cwd, script));
  git('init', '-q');
  writeFileSync(join(cwd, 'other.dat'), 'unrelated');
  git('add', '.');
  assert.equal(audit('--staged').status, 0);

  const file = 'apps/harmony/oh-package.json5';
  writeFileSync(join(cwd, file), JSON.stringify({dependencies:{['@' + 'umeng/example']:'1.0.0'}}));
  assert.match(audit().stderr, /oh-package\.json5/);
  git('add', file);
  writeFileSync(join(cwd, file), '{}');
  assert.equal(audit().status, 0);
  assert.match(audit('--staged').stderr, /oh-package\.json5/);
  git('add', file);
  const config = 'apps/harmony/.local/build.json';
  mkdirSync(join(cwd, 'apps/harmony/.local'));
  writeFileSync(join(cwd, config), '{}');
  git('add', '-f', config);
  assert.match(audit('--staged').stderr, /\.local\/build\.json/);
  git('rm', '-q', '-f', config);
  writeFileSync(join(cwd, 'apps/harmony/test.dat'), 'fixture');
  git('add', '-f', 'apps/harmony/test.dat');
  assert.match(audit('--staged').stderr, /test\.dat/);
});

test('the public manifest and entry point work without an account extension', () => {
  const read = name => JSON.parse(readFileSync(new URL('../' + name, import.meta.url), 'utf8'));
  const { app } = read('AppScope/app.json5');
  assert.equal(app.bundleName, 'com.example.lobsterai');
  const { module } = read('entry/src/main/module.json5');
  assert.equal(module.pages, '$profile:main_pages');
  assert.equal(module.abilities.find(item => item.name === module.mainElement).srcEntry,
    './ets/entryability/EntryAbility.ets');
  assert.deepEqual(read('oh-package.json5').dependencies, {});
  assert.deepEqual(read('entry/oh-package.json5').dependencies, {
    'libdesktop_websocket.so': 'file:./src/main/cpp/types/libdesktop_websocket'
  });
});
